import { desktopCapturer } from 'electron'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, stat, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type {
  AudioExtractRequest,
  AudioExtractResult,
  AudioTrackInfo,
  DesktopSourceInfo,
  FfmpegFrameRequest,
  FfmpegFrameResult,
  MediaProgressEvent,
  TranscodeRecordingRequest,
  TranscodeRecordingResult,
  VideoProbeInfo,
  VideoToGifRequest,
  VideoToGifResult
} from '@shared/types'
import { resolveManagedBinary } from './bin-resolver'
import {
  completeBackgroundJob,
  createBackgroundJob,
  failBackgroundJob,
  registerBackgroundJobCanceler,
  updateBackgroundJob
} from './job-service'

const execFileAsync = promisify(execFile)

interface ActiveMediaJob {
  child: ChildProcess
  cancelled: boolean
}

const activeJobs = new Map<string, ActiveMediaJob>()

let pendingCaptureSelection: { sourceId: string; includeSystemAudio: boolean } | null = null

export function setPendingCaptureSource(selection: {
  sourceId: string
  includeSystemAudio: boolean
}): void {
  pendingCaptureSelection = selection
}

export function consumePendingCaptureSource(): {
  sourceId: string
  includeSystemAudio: boolean
} | null {
  const current = pendingCaptureSelection
  pendingCaptureSelection = null
  return current
}

export async function listDesktopSources(): Promise<DesktopSourceInfo[]> {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 420, height: 240 },
    fetchWindowIcons: true
  })

  const items: DesktopSourceInfo[] = sources
    .filter((s) => s.name.trim().length > 0)
    .map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.id.startsWith('screen:') ? 'screen' : 'window',
      thumbnailDataUrl: s.thumbnail.toDataURL(),
      appIconDataUrl: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null
    }))

  return items.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'screen' ? -1 : 1
    return a.name.localeCompare(b.name, 'zh-CN')
  })
}

function killJobProcess(child: ChildProcess): void {
  if (!child.pid) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
  } else {
    child.kill('SIGTERM')
  }
}

export function cancelMediaJob(runId: string): boolean {
  const job = activeJobs.get(runId)
  if (!job) return false
  job.cancelled = true
  killJobProcess(job.child)
  return true
}

export function disposeAllMediaJobs(): void {
  for (const [runId, job] of Array.from(activeJobs.entries())) {
    job.cancelled = true
    killJobProcess(job.child)
    activeJobs.delete(runId)
  }
}

function parseFraction(rate?: string): number {
  if (!rate) return 0
  const [numStr, denStr] = rate.split('/')
  const num = Number(numStr)
  const den = denStr ? Number(denStr) : 1
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return 0
  return Math.round((num / den) * 100) / 100
}

export async function checkFfmpeg(): Promise<{
  available: boolean
  bundled: boolean
  version: string | null
  path: string | null
}> {
  const ff = resolveManagedBinary('ffmpeg')
  try {
    const { stdout } = await execFileAsync(ff.command, ['-version'], {
      timeout: 5000,
      windowsHide: true
    })
    const firstLine = stdout.split(/\r?\n/)[0]?.trim() || null
    let resolvedPath = ff.bundledPath
    if (!resolvedPath) {
      try {
        const locator = process.platform === 'win32' ? 'where' : 'which'
        const loc = await execFileAsync(locator, ['ffmpeg'], { timeout: 3000, windowsHide: true })
        resolvedPath = loc.stdout.split(/\r?\n/)[0]?.trim() || null
      } catch {
        resolvedPath = null
      }
    }
    return { available: true, bundled: ff.bundled, version: firstLine, path: resolvedPath }
  } catch {
    return { available: false, bundled: false, version: null, path: null }
  }
}

export async function probeVideo(filePath: string): Promise<VideoProbeInfo> {
  const fileName = path.basename(filePath)
  let fileSizeBytes = 0

  try {
    const st = await stat(filePath)
    fileSizeBytes = st.size
  } catch {
    return {
      available: false,
      filePath,
      fileName,
      fileSizeBytes: 0,
      durationSeconds: 0,
      width: 0,
      height: 0,
      fps: 0,
      videoCodec: '',
      audioCodec: null,
      bitrateKbps: null,
      hasAttachedPic: false,
      audioTracks: [],
      error: '文件不存在或无法读取'
    }
  }

  try {
    const ffprobeBin = resolveManagedBinary('ffprobe')
    const { stdout } = await execFileAsync(
      ffprobeBin.command,
      [
        '-v',
        'quiet',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        filePath
      ],
      {
        timeout: 15_000,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024
      }
    )

    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string; bit_rate?: string }
      streams?: {
        codec_type?: string
        codec_name?: string
        pix_fmt?: string
        width?: number
        height?: number
        avg_frame_rate?: string
        r_frame_rate?: string
        sample_rate?: string
        channels?: number
        channel_layout?: string
        bit_rate?: string
        disposition?: { attached_pic?: number }
        tags?: { language?: string; title?: string; alpha_mode?: string }
      }[]
    }

    const streams = parsed.streams ?? []
    const attachedPicStream = streams.find(
      (s) => s.codec_type === 'video' && s.disposition?.attached_pic === 1
    )
    const videoStream = streams.find(
      (s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1
    )
    const audioStreams = streams.filter((s) => s.codec_type === 'audio')

    const audioTracks: AudioTrackInfo[] = audioStreams.map((s, idx) => {
      const br = Number(s.bit_rate ?? 0)
      return {
        index: idx,
        codec: (s.codec_name || 'unknown').toUpperCase(),
        sampleRate: Number(s.sample_rate ?? 0) || 0,
        channels: s.channels ?? 0,
        channelLayout: s.channel_layout || (s.channels === 1 ? 'mono' : s.channels === 2 ? 'stereo' : `${s.channels ?? 0}ch`),
        bitrateKbps: br > 0 ? Math.round(br / 1000) : null,
        language: s.tags?.language || null,
        title: s.tags?.title || null
      }
    })

    const durationSeconds = Number(parsed.format?.duration ?? 0) || 0
    const bitrateRaw = Number(parsed.format?.bit_rate ?? 0)
    const fps =
      parseFraction(videoStream?.avg_frame_rate) ||
      parseFraction(videoStream?.r_frame_rate) ||
      30

    const pixFmt = videoStream?.pix_fmt || undefined
    const hasAlpha =
      videoStream?.tags?.alpha_mode === '1' ||
      /(^|_)y?uva|^rgba|^bgra|^argb|^abgr|^ya/i.test(pixFmt || '')

    return {
      available: true,
      filePath,
      fileName,
      fileSizeBytes,
      durationSeconds,
      width: videoStream?.width ?? 0,
      height: videoStream?.height ?? 0,
      fps,
      videoCodec: videoStream?.codec_name ? videoStream.codec_name.toUpperCase() : '',
      pixFmt,
      hasAlpha,
      audioCodec: audioTracks[0]?.codec ?? null,
      bitrateKbps: bitrateRaw > 0 ? Math.round(bitrateRaw / 1000) : null,
      hasAttachedPic: Boolean(attachedPicStream),
      audioTracks
    }
  } catch (err) {
    return {
      available: false,
      filePath,
      fileName,
      fileSizeBytes,
      durationSeconds: 0,
      width: 0,
      height: 0,
      fps: 0,
      videoCodec: '',
      audioCodec: null,
      bitrateKbps: null,
      hasAttachedPic: false,
      audioTracks: [],
      error: err instanceof Error ? err.message : 'ffprobe 探测失败'
    }
  }
}

function runFfmpegToBuffer(args: string[], timeoutMs = 30_000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const ffmpegBin = resolveManagedBinary('ffmpeg')
    const child = spawn(ffmpegBin.command, args, { windowsHide: true })
    const chunks: Buffer[] = []
    let stderr = ''

    const timer = setTimeout(() => {
      killJobProcess(child)
      reject(new Error('FFmpeg 抽帧超时'))
    }, timeoutMs)

    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    child.stderr.setEncoding('utf-8')
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })

    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })

    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0 && chunks.length > 0) {
        resolve(Buffer.concat(chunks))
      } else {
        reject(
          new Error(stderr.trim().split(/\r?\n/).slice(-3).join('\n') || `FFmpeg 退出码 ${code}`)
        )
      }
    })
  })
}

function runFfmpegWithProgress(
  runId: string,
  args: string[],
  expectedDurationSec: number,
  onProgress: (event: MediaProgressEvent) => void
): Promise<{ ok: boolean; cancelled: boolean; error?: string }> {
  return new Promise((resolve) => {
    const ffmpegBin = resolveManagedBinary('ffmpeg')
    const fullArgs = ['-hide_banner', '-loglevel', 'error', '-progress', 'pipe:1', '-nostats', ...args]
    const child = spawn(ffmpegBin.command, fullArgs, { windowsHide: true })
    const job: ActiveMediaJob = { child, cancelled: false }
    activeJobs.set(runId, job)

    let stderr = ''
    let progressBuf = ''

    child.stdout.setEncoding('utf-8')
    child.stdout.on('data', (chunk: string) => {
      progressBuf += chunk
      const lines = progressBuf.split(/\r?\n/)
      progressBuf = lines.pop() ?? ''

      for (const line of lines) {
        if (line.startsWith('out_time_us=')) {
          const us = Number(line.slice('out_time_us='.length))
          if (Number.isFinite(us) && us >= 0 && expectedDurationSec > 0) {
            const pct = Math.min(99, Math.round((us / 1_000_000 / expectedDurationSec) * 100))
            onProgress({ runId, percent: pct })
          }
        } else if (line === 'progress=end') {
          onProgress({ runId, percent: 100 })
        }
      }
    })

    child.stderr.setEncoding('utf-8')
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })

    child.on('error', (err) => {
      activeJobs.delete(runId)
      resolve({ ok: false, cancelled: false, error: err.message })
    })

    child.on('close', (code) => {
      activeJobs.delete(runId)
      if (job.cancelled) {
        resolve({ ok: false, cancelled: true, error: '任务已中止' })
        return
      }
      if (code === 0) {
        onProgress({ runId, percent: 100 })
        resolve({ ok: true, cancelled: false })
      } else {
        resolve({
          ok: false,
          cancelled: false,
          error: stderr.trim().split(/\r?\n/).slice(-4).join('\n') || `FFmpeg 退出码 ${code}`
        })
      }
    })
  })
}

export async function extractFrameFfmpeg(
  request: FfmpegFrameRequest
): Promise<FfmpegFrameResult> {
  if (!existsSync(request.filePath)) {
    return { ok: false, error: '找不到视频文件' }
  }

  const format = request.format ?? 'png'
  const quality = Math.max(1, Math.min(100, request.quality ?? 92))
  const args: string[] = ['-hide_banner', '-loglevel', 'error']

  if (!request.attachedPic && typeof request.timeSeconds === 'number' && request.timeSeconds > 0) {
    args.push('-ss', request.timeSeconds.toFixed(3))
  }

  args.push('-i', request.filePath)

  if (request.attachedPic) {
    args.push('-map', '0:v:m:attached_pic')
  } else {
    args.push('-map', '0:v:0')
  }

  args.push('-frames:v', '1', '-an')

  if (request.maxWidth && request.maxWidth > 0) {
    args.push('-vf', `scale='min(${Math.round(request.maxWidth)},iw)':-2`)
  }

  let mime = 'image/png'
  if (format === 'jpeg') {
    mime = 'image/jpeg'
    const qscale = Math.max(2, Math.min(31, Math.round(31 - (quality / 100) * 29)))
    args.push('-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', String(qscale))
  } else if (format === 'webp') {
    mime = 'image/webp'
    args.push('-f', 'image2pipe', '-vcodec', 'libwebp', '-quality', String(quality))
  } else {
    mime = 'image/png'
    args.push('-f', 'image2pipe', '-vcodec', 'png')
  }

  args.push('pipe:1')

  try {
    const buf = await runFfmpegToBuffer(args)
    const dataUrl = `data:${mime};base64,${buf.toString('base64')}`
    return { ok: true, dataUrl }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export async function extractFilmstripFfmpeg(
  filePath: string,
  count = 8
): Promise<{ ok: boolean; frames: { time: number; dataUrl: string }[]; error?: string }> {
  const probe = await probeVideo(filePath)
  if (!probe.available || probe.durationSeconds <= 0) {
    return { ok: false, frames: [], error: probe.error || '无法读取视频时长' }
  }

  const safeCount = Math.max(2, Math.min(12, count))
  const duration = probe.durationSeconds
  const timestamps: number[] = []
  for (let i = 0; i < safeCount; i++) {
    const ratio = (i + 0.5) / safeCount
    timestamps.push(Number((duration * ratio).toFixed(2)))
  }

  try {
    const results = await Promise.all(
      timestamps.map(async (time) => {
        const res = await extractFrameFfmpeg({
          filePath,
          timeSeconds: time,
          format: 'jpeg',
          quality: 72,
          maxWidth: 260
        })
        return res.ok && res.dataUrl ? { time, dataUrl: res.dataUrl } : null
      })
    )

    const frames = results.filter((f): f is { time: number; dataUrl: string } => f !== null)
    return { ok: frames.length > 0, frames }
  } catch (err) {
    return {
      ok: false,
      frames: [],
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

function resolveNonCollidingPath(dir: string, fileName: string): string {
  const parsed = path.parse(fileName)
  let candidate = path.join(dir, fileName)
  let counter = 1
  while (existsSync(candidate)) {
    candidate = path.join(dir, `${parsed.name}_${counter}${parsed.ext}`)
    counter += 1
  }
  return candidate
}

function buildGifFilterComplex(opts: {
  fps: number
  width: number
  speed: number
  quality: 'high' | 'balanced' | 'compact'
  pingpong: boolean
  transparent?: boolean
}): string {
  const steps: string[] = []
  if (opts.speed !== 1 && opts.speed > 0) {
    steps.push(`setpts=PTS/${opts.speed}`)
  }
  steps.push(`fps=${opts.fps}`)
  if (opts.width > 0) {
    steps.push(`scale='min(${opts.width},iw)':-1:flags=lanczos`)
  }
  if (opts.transparent) {
    steps.push('format=rgba')
  }

  const pre = steps.join(',')

  if (opts.transparent) {
    const maxColors = opts.quality === 'high' ? 255 : opts.quality === 'balanced' ? 191 : 95
    const paletteGen = `palettegen=max_colors=${maxColors}:reserve_transparent=1:stats_mode=diff`
    const paletteUse =
      opts.quality === 'high'
        ? 'paletteuse=alpha_threshold=128:dither=floyd_steinberg'
        : opts.quality === 'balanced'
          ? 'paletteuse=alpha_threshold=128:dither=bayer:bayer_scale=3'
          : 'paletteuse=alpha_threshold=128:dither=none'

    if (opts.pingpong) {
      return `[0:v]${pre},split[fwd][rev0];[rev0]reverse[rev];[fwd][rev]concat=n=2:v=1:a=0,split[s0][s1];[s0]${paletteGen}[p];[s1][p]${paletteUse}`
    }
    return `[0:v]${pre},split[s0][s1];[s0]${paletteGen}[p];[s1][p]${paletteUse}`
  }

  const paletteGen =
    opts.quality === 'high'
      ? 'palettegen=max_colors=256:stats_mode=diff'
      : opts.quality === 'balanced'
        ? 'palettegen=max_colors=192:stats_mode=diff'
        : 'palettegen=max_colors=96:stats_mode=diff'

  const paletteUse =
    opts.quality === 'high'
      ? 'paletteuse=dither=floyd_steinberg:diff_mode=rectangle'
      : opts.quality === 'balanced'
        ? 'paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle'
        : 'paletteuse=dither=none:diff_mode=rectangle'

  if (opts.pingpong) {
    return `[0:v]${pre},split[fwd][rev0];[rev0]reverse[rev];[fwd][rev]concat=n=2:v=1:a=0,split[s0][s1];[s0]${paletteGen}[p];[s1][p]${paletteUse}`
  }
  return `[0:v]${pre},split[s0][s1];[s0]${paletteGen}[p];[s1][p]${paletteUse}`
}

export async function videoToGif(
  request: VideoToGifRequest,
  onProgress: (event: MediaProgressEvent) => void
): Promise<VideoToGifResult> {
  const startClock = Date.now()
  if (!existsSync(request.filePath)) {
    return { ok: false, error: '找不到源视频文件' }
  }

  const outDir = path.join(os.tmpdir(), 'toolbox-media-out')
  await mkdir(outDir, { recursive: true })
  const safeId = request.runId.replace(/[^a-zA-Z0-9_-]/g, '') || String(Date.now())
  const outputPath = path.join(outDir, `gif_${safeId}.gif`)

  // Probe input codec/alpha so VP8/VP9 WebM alpha streams use libvpx decoder (native vp9 decoder strips alpha!)
  const probe = await probeVideo(request.filePath)
  const useTransparent = request.transparent ?? Boolean(probe.hasAlpha)

  const filterComplex = buildGifFilterComplex({
    fps: Math.max(5, Math.min(30, request.fps)),
    width: Math.max(0, request.width),
    speed: request.speed || 1,
    quality: request.quality,
    pingpong: request.loopMode === 'pingpong',
    transparent: useTransparent
  })

  const args: string[] = ['-y']
  if (request.startTime > 0) {
    args.push('-ss', request.startTime.toFixed(3))
  }
  if (request.duration > 0) {
    args.push('-t', request.duration.toFixed(3))
  }
  if (useTransparent) {
    if (probe.videoCodec === 'VP9') {
      args.push('-c:v', 'libvpx-vp9')
    } else if (probe.videoCodec === 'VP8') {
      args.push('-c:v', 'libvpx')
    }
  }
  args.push(
    '-i',
    request.filePath,
    '-filter_complex',
    filterComplex,
    '-an',
    ...(useTransparent ? ['-gifflags', '-offsetting'] : []),
    '-loop',
    request.loopMode === 'once' ? '-1' : '0',
    outputPath
  )

  const expectedOutSec =
    (request.duration / (request.speed || 1)) * (request.loopMode === 'pingpong' ? 2 : 1)

  const job = createBackgroundJob({
    title: `视频转 GIF · ${path.basename(request.filePath)}`,
    pluginId: 'video-to-gif',
    kind: 'media',
    stage: 'FFmpeg 调色板与帧渲染中...',
    cancelable: true
  })
  registerBackgroundJobCanceler(job.id, () => {
    cancelMediaJob(request.runId)
  })

  const res = await runFfmpegWithProgress(request.runId, args, expectedOutSec, (ev) => {
    onProgress(ev)
    updateBackgroundJob(job.id, { progress: ev.percent, stage: ev.message })
  })
  if (!res.ok) {
    unlink(outputPath).catch(() => undefined)
    if (!res.cancelled) {
      failBackgroundJob(job.id, res.error || 'GIF 导出失败')
    }
    return {
      ok: false,
      cancelled: res.cancelled,
      durationMs: Date.now() - startClock,
      error: res.error
    }
  }

  const st = await stat(outputPath)
  completeBackgroundJob(job.id, {
    summary: `已生成 ${(st.size / 1024 / 1024).toFixed(2)} MB GIF`,
    artifacts: [{ kind: 'file', label: path.basename(outputPath), value: outputPath }]
  })
  return {
    ok: true,
    outputPath,
    sizeBytes: st.size,
    durationMs: Date.now() - startClock
  }
}

function guessCopyExtension(codec: string): string {
  const c = codec.toLowerCase()
  if (c.includes('aac')) return 'm4a'
  if (c.includes('mp3')) return 'mp3'
  if (c.includes('opus') || c.includes('vorbis')) return 'ogg'
  if (c.includes('flac')) return 'flac'
  if (c.includes('pcm')) return 'wav'
  if (c.includes('ac3')) return 'ac3'
  return 'mka'
}

function buildAudioCodecArgs(
  format: 'mp3' | 'wav' | 'flac' | 'm4a' | 'ogg',
  bitrateKbps = 192
): string[] {
  switch (format) {
    case 'mp3':
      return ['-c:a', 'libmp3lame', '-b:a', `${bitrateKbps}k`]
    case 'wav':
      return ['-c:a', 'pcm_s16le']
    case 'flac':
      return ['-c:a', 'flac', '-compression_level', '5']
    case 'm4a':
      return ['-c:a', 'aac', '-b:a', `${bitrateKbps}k`, '-movflags', '+faststart']
    case 'ogg':
      return ['-c:a', 'libopus', '-b:a', `${bitrateKbps}k`]
  }
}

export async function extractAudio(
  request: AudioExtractRequest,
  targetPath: string,
  onProgress: (event: MediaProgressEvent) => void
): Promise<AudioExtractResult> {
  const startClock = Date.now()
  if (!existsSync(request.filePath)) {
    return { ok: false, error: '找不到输入文件' }
  }

  const probe = await probeVideo(request.filePath)
  const trackIndex = request.trackIndex ?? 0

  const start = request.startTime && request.startTime > 0 ? request.startTime : 0
  const end =
    request.endTime && request.endTime > start
      ? request.endTime
      : probe.durationSeconds > 0
        ? probe.durationSeconds
        : 0
  const expectedDuration = end > start ? end - start : probe.durationSeconds || 30

  const args: string[] = ['-y']
  if (start > 0) {
    args.push('-ss', start.toFixed(3))
  }
  args.push('-i', request.filePath)
  if (request.endTime && request.endTime > start) {
    args.push('-t', (request.endTime - start).toFixed(3))
  }

  args.push('-vn', '-map', `0:a:${trackIndex}?`)

  if (request.format === 'copy') {
    args.push('-c:a', 'copy')
  } else {
    const filters: string[] = []
    if (request.trimSilence) {
      filters.push(
        'silenceremove=start_periods=1:start_silence=0.1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_silence=0.1:start_threshold=-45dB,areverse'
      )
    }
    if (request.normalize) {
      filters.push('loudnorm=I=-14:TP=-1.5:LRA=11')
    }
    if (request.fadeSeconds && request.fadeSeconds > 0) {
      const fade = request.fadeSeconds.toFixed(2)
      filters.push(`afade=t=in:st=0:d=${fade}`)
      if (expectedDuration > request.fadeSeconds * 2) {
        const outStart = (expectedDuration - request.fadeSeconds).toFixed(2)
        filters.push(`afade=t=out:st=${outStart}:d=${fade}`)
      }
    }

    if (filters.length > 0) {
      args.push('-af', filters.join(','))
    }
    if (request.sampleRate && request.sampleRate > 0) {
      args.push('-ar', String(request.sampleRate))
    }
    if (request.channels && request.channels > 0) {
      args.push('-ac', String(request.channels))
    }
    args.push(...buildAudioCodecArgs(request.format, request.bitrateKbps ?? 192))
  }

  args.push(targetPath)

  const job = createBackgroundJob({
    title: `音频提取 · ${path.basename(request.filePath)}`,
    pluginId: 'audio-extractor',
    kind: 'media',
    stage: `提取 ${request.format.toUpperCase()} 音轨中...`,
    cancelable: true
  })
  registerBackgroundJobCanceler(job.id, () => {
    cancelMediaJob(request.runId)
  })

  const res = await runFfmpegWithProgress(request.runId, args, expectedDuration, (ev) => {
    onProgress(ev)
    updateBackgroundJob(job.id, { progress: ev.percent, stage: ev.message })
  })
  if (!res.ok) {
    unlink(targetPath).catch(() => undefined)
    if (!res.cancelled) {
      failBackgroundJob(job.id, res.error || '音频提取失败')
    }
    return {
      ok: false,
      cancelled: res.cancelled,
      durationMs: Date.now() - startClock,
      error: res.error
    }
  }

  const st = await stat(targetPath)
  completeBackgroundJob(job.id, {
    summary: `已提取 ${(st.size / 1024 / 1024).toFixed(2)} MB 音频`,
    artifacts: [{ kind: 'file', label: path.basename(targetPath), value: targetPath }]
  })
  return {
    ok: true,
    outputPath: targetPath,
    sizeBytes: st.size,
    durationMs: Date.now() - startClock
  }
}

export async function resolveAudioExtractExt(
  filePath: string,
  format: AudioExtractRequest['format'],
  trackIndex = 0
): Promise<string> {
  if (format !== 'copy') return format
  const probe = await probeVideo(filePath)
  const track = probe.audioTracks[trackIndex] ?? probe.audioTracks[0]
  return guessCopyExtension(track?.codec || 'aac')
}

export async function transcodeRecordingToPath(
  request: TranscodeRecordingRequest,
  targetPath: string,
  onProgress: (event: MediaProgressEvent) => void
): Promise<TranscodeRecordingResult> {
  const startClock = Date.now()
  const tempDir = path.join(os.tmpdir(), 'toolbox-recordings')
  await mkdir(tempDir, { recursive: true })
  const safeId = request.runId.replace(/[^a-zA-Z0-9_-]/g, '') || String(Date.now())
  const tempInput = path.join(tempDir, `rec_${safeId}.${request.inputExt || 'webm'}`)

  try {
    await writeFile(tempInput, Buffer.from(request.data))

    const needsAudioFilters = Boolean(request.normalize || request.trimSilence)
    if (request.outputFormat === 'webm' && !needsAudioFilters) {
      await copyFile(tempInput, targetPath)
      const st = await stat(targetPath)
      onProgress({ runId: request.runId, percent: 100 })
      return {
        ok: true,
        filePath: targetPath,
        sizeBytes: st.size,
        durationMs: Date.now() - startClock
      }
    }

    const probe = await probeVideo(tempInput)
    const expectedSec = probe.durationSeconds > 0 ? probe.durationSeconds : 15

    if (request.outputFormat === 'gif') {
      const filterComplex = buildGifFilterComplex({
        fps: request.fps ?? 15,
        width: request.gifWidth ?? 800,
        speed: 1,
        quality: 'balanced',
        pingpong: false
      })
      const args = [
        '-y',
        '-i',
        tempInput,
        '-filter_complex',
        filterComplex,
        '-an',
        '-loop',
        '0',
        targetPath
      ]
      const res = await runFfmpegWithProgress(request.runId, args, expectedSec, onProgress)
      if (!res.ok) {
        return { ok: false, cancelled: res.cancelled, error: res.error }
      }
    } else if (request.outputFormat === 'mp4') {
      const args = [
        '-y',
        '-i',
        tempInput,
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '20',
        '-pix_fmt',
        'yuv420p',
        '-vf',
        'scale=trunc(iw/2)*2:trunc(ih/2)*2',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-movflags',
        '+faststart',
        targetPath
      ]
      const res = await runFfmpegWithProgress(request.runId, args, expectedSec, onProgress)
      if (!res.ok) {
        return { ok: false, cancelled: res.cancelled, error: res.error }
      }
    } else if (request.outputFormat !== 'webm') {
      const filters: string[] = []
      if (request.trimSilence) {
        filters.push(
          'silenceremove=start_periods=1:start_silence=0.1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_silence=0.1:start_threshold=-45dB,areverse'
        )
      }
      if (request.normalize) {
        filters.push('loudnorm=I=-14:TP=-1.5:LRA=11')
      }
      const args = ['-y', '-i', tempInput, '-vn']
      if (filters.length > 0) {
        args.push('-af', filters.join(','))
      }
      args.push(...buildAudioCodecArgs(request.outputFormat, request.bitrateKbps ?? 192), targetPath)
      const res = await runFfmpegWithProgress(request.runId, args, expectedSec, onProgress)
      if (!res.ok) {
        return { ok: false, cancelled: res.cancelled, error: res.error }
      }
    } else {
      await copyFile(tempInput, targetPath)
    }

    const st = await stat(targetPath)
    return {
      ok: true,
      filePath: targetPath,
      sizeBytes: st.size,
      durationMs: Date.now() - startClock
    }
  } catch (err) {
    return {
      ok: false,
      durationMs: Date.now() - startClock,
      error: err instanceof Error ? err.message : String(err)
    }
  } finally {
    unlink(tempInput).catch(() => undefined)
  }
}

export { resolveNonCollidingPath }
