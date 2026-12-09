import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const STORE_DIR = process.env.TB_VIRTUAL_MIC_DIR
  ? path.resolve(process.env.TB_VIRTUAL_MIC_DIR)
  : path.join(os.homedir(), '.toolbox-virtual-mic')
const CLIPS_DIR = path.join(STORE_DIR, 'clips')
const INDEX_FILE = path.join(STORE_DIR, 'index.json')

const SUPPORTED_EXTS = new Set([
  'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wma', 'amr', 'aiff', 'aif',
  'webm', 'mp4', 'mov', 'mkv', 'avi', 'flv', 'm4v', 'ts', 'caf', 'mka'
])

const WAVEFORM_BARS = 160
const SAMPLE_RATE = 48000
const CHANNELS = 2
const BYTES_PER_SAMPLE = 2

function ensureDirs() {
  mkdirSync(STORE_DIR, { recursive: true })
  mkdirSync(CLIPS_DIR, { recursive: true })
}

function loadStore() {
  ensureDirs()
  if (!existsSync(INDEX_FILE)) {
    const init = { version: 1, clips: [] }
    writeFileSync(INDEX_FILE, JSON.stringify(init, null, 2), 'utf-8')
    return init
  }
  try {
    const parsed = JSON.parse(readFileSync(INDEX_FILE, 'utf-8'))
    return {
      version: 1,
      clips: Array.isArray(parsed.clips) ? parsed.clips : []
    }
  } catch {
    return { version: 1, clips: [] }
  }
}

function saveStore(store) {
  ensureDirs()
  writeFileSync(INDEX_FILE, JSON.stringify(store, null, 2), 'utf-8')
}

function checkFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { windowsHide: true, stdio: 'pipe', timeout: 5000 })
    return true
  } catch {
    return false
  }
}

function transcodeToWav(inputPath, outputWavPath) {
  const args = [
    '-y',
    '-hide_banner',
    '-loglevel', 'error',
    '-i', inputPath,
    '-vn',
    '-ac', String(CHANNELS),
    '-ar', String(SAMPLE_RATE),
    '-c:a', 'pcm_s16le',
    '-f', 'wav',
    outputWavPath
  ]
  try {
    execFileSync('ffmpeg', args, {
      windowsHide: true,
      stdio: 'pipe',
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024
    })
  } catch (err) {
    const stderr = err?.stderr ? String(err.stderr).trim() : ''
    throw new Error(stderr || (err instanceof Error ? err.message : 'FFmpeg 音频转码失败'))
  }
}

/**
 * Parses a standard 16-bit PCM WAV file (scanning RIFF chunks safely so LIST/INFO chunks never break offsets),
 * returning exact duration in seconds and normalized 0..1 waveform bar amplitudes.
 */
function analyzeWavFile(wavPath, barCount = WAVEFORM_BARS) {
  const buf = readFileSync(wavPath)
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('生成的 WAV 文件格式异常')
  }

  let sampleRate = SAMPLE_RATE
  let channels = CHANNELS
  let bitsPerSample = 16
  let dataOffset = -1
  let dataSize = 0

  let offset = 12
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4)
    const chunkSize = buf.readUInt32LE(offset + 4)
    const bodyStart = offset + 8
    if (chunkId === 'fmt ' && bodyStart + 16 <= buf.length) {
      channels = buf.readUInt16LE(bodyStart + 2) || CHANNELS
      sampleRate = buf.readUInt32LE(bodyStart + 4) || SAMPLE_RATE
      bitsPerSample = buf.readUInt16LE(bodyStart + 14) || 16
    } else if (chunkId === 'data') {
      dataOffset = bodyStart
      dataSize = Math.min(chunkSize, buf.length - bodyStart)
      break
    }
    offset = bodyStart + chunkSize + (chunkSize % 2)
  }

  if (dataOffset === -1 || dataSize <= 0) {
    throw new Error('音频文件不包含有效音轨数据（可能是静音或无音轨视频）')
  }

  const bytesPerFrame = Math.max(1, channels * Math.floor(bitsPerSample / 8))
  const totalFrames = Math.floor(dataSize / bytesPerFrame)
  const durationSec = Math.max(0.05, Number((totalFrames / sampleRate).toFixed(3)))

  const peaks = new Array(barCount).fill(0)
  const framesPerBar = Math.max(1, Math.floor(totalFrames / barCount))
  // Stride sampling for fast peak calculation even on long clips
  const stride = Math.max(1, Math.floor(framesPerBar / 240))
  let maxPeak = 0.001

  for (let b = 0; b < barCount; b++) {
    const startFrame = b * framesPerBar
    const endFrame = b === barCount - 1 ? totalFrames : Math.min(totalFrames, startFrame + framesPerBar)
    let peak = 0
    for (let f = startFrame; f < endFrame; f += stride) {
      const bytePos = dataOffset + f * bytesPerFrame
      if (bytePos + 2 > buf.length) break
      const s = Math.abs(buf.readInt16LE(bytePos)) / 32768
      if (s > peak) peak = s
    }
    peaks[b] = peak
    if (peak > maxPeak) maxPeak = peak
  }

  const normalized = peaks.map((p) => Number(Math.max(0.04, Math.min(1, p / maxPeak)).toFixed(3)))
  return { durationSec, peaks: normalized, sizeBytes: buf.length }
}

function enrichClips(store) {
  const clips = store.clips.map((c) => {
    const ready = Boolean(c.wavPath && existsSync(c.wavPath))
    return { ...c, ready }
  })
  return {
    storeDir: STORE_DIR,
    ffmpegAvailable: checkFfmpeg(),
    clips
  }
}

function importSingleFile(store, sourcePath, customName) {
  const resolved = path.resolve(String(sourcePath || '').trim())
  if (!existsSync(resolved)) {
    throw new Error(`找不到文件: ${resolved}`)
  }
  const st = statSync(resolved)
  if (!st.isFile()) {
    throw new Error(`路径不是文件: ${resolved}`)
  }

  const ext = path.extname(resolved).replace(/^\./, '').toLowerCase()
  if (ext && !SUPPORTED_EXTS.has(ext)) {
    throw new Error(`暂不支持 .${ext} 格式，请导入常见音频或视频文件（MP3/WAV/M4A/FLAC/OGG/MP4 等）`)
  }

  ensureDirs()
  const id = `vm_${crypto.randomBytes(6).toString('hex')}`
  const wavPath = path.join(CLIPS_DIR, `${id}.wav`)
  console.log(`正在转码并提取波形: ${path.basename(resolved)} ...`)
  transcodeToWav(resolved, wavPath)
  const meta = analyzeWavFile(wavPath)

  const baseName = customName
    ? String(customName).trim()
    : path.basename(resolved, path.extname(resolved))

  const clip = {
    id,
    name: baseName.slice(0, 64) || '未命名语音',
    sourceName: path.basename(resolved),
    sourcePath: resolved,
    wavPath,
    durationSec: meta.durationSec,
    sizeBytes: meta.sizeBytes,
    peaks: meta.peaks,
    trimStart: 0,
    trimEnd: meta.durationSec,
    volume: 1.0,
    speed: 1.0,
    fx: 'normal',
    favorite: false,
    note: '',
    playCount: 0,
    addedAt: Date.now(),
    lastPlayedAt: null
  }
  store.clips.unshift(clip)
  return clip
}

function detectWindowsVirtualAudio() {
  if (process.platform !== 'win32') {
    return { supported: false, endpoints: [], hasVbCable: false, hasAnyVirtual: false }
  }
  try {
    const ps =
      'Get-PnpDevice -Class AudioEndpoint -Status OK | Select-Object FriendlyName, InstanceId | ConvertTo-Json -Compress'
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      windowsHide: true,
      encoding: 'utf-8',
      timeout: 8000
    }).trim()
    if (!out) return { supported: true, endpoints: [], hasVbCable: false, hasAnyVirtual: false }
    const parsed = JSON.parse(out)
    const list = Array.isArray(parsed) ? parsed : [parsed]
    const endpoints = list.map((item) => {
      const name = String(item.FriendlyName || '')
      const id = String(item.InstanceId || '')
      const kind = id.includes('{0.0.1.00000000}') ? 'input' : 'output'
      const isVbCable = /vb-audio|cable\s*(input|output)/i.test(name)
      const isVirtual = isVbCable || /virtual|虚拟|voicemeeter|blackhole|soundflower|loopback/i.test(name)
      return { name, kind, isVbCable, isVirtual }
    })
    return {
      supported: true,
      endpoints,
      hasVbCable: endpoints.some((e) => e.isVbCable),
      hasAnyVirtual: endpoints.some((e) => e.isVirtual)
    }
  } catch {
    return { supported: true, endpoints: [], hasVbCable: false, hasAnyVirtual: false }
  }
}

async function main() {
  let raw = ''
  for await (const chunk of process.stdin) raw += chunk
  const payload = raw.trim() ? JSON.parse(raw) : {}
  const action = String(payload.action || 'list')
  const store = loadStore()

  switch (action) {
    case 'list': {
      emit(enrichClips(store))
      return
    }

    case 'detect_audio': {
      emit({
        ...detectWindowsVirtualAudio(),
        ffmpegAvailable: checkFfmpeg()
      })
      return
    }

    case 'import_paths': {
      const paths = Array.isArray(payload.paths) ? payload.paths : []
      if (paths.length === 0) throw new Error('未提供要导入的音频/视频文件路径')
      const created = []
      const errors = []
      for (const p of paths) {
        try {
          created.push(importSingleFile(store, p))
        } catch (err) {
          errors.push({ path: p, error: err instanceof Error ? err.message : String(err) })
        }
      }
      saveStore(store)
      if (created.length === 0 && errors.length > 0) {
        throw new Error(errors.map((e) => e.error).join('\n'))
      }
      emit({
        ...enrichClips(store),
        createdIds: created.map((c) => c.id),
        importedCount: created.length,
        errors
      })
      return
    }

    case 'import_base64': {
      const b64 = String(payload.dataBase64 || '').trim()
      if (!b64) throw new Error('音频数据为空')
      const fileName = String(payload.fileName || 'recording.webm').replace(/[<>:"/\\|?*]/g, '_')
      ensureDirs()
      const tmpPath = path.join(CLIPS_DIR, `_tmp_${Date.now()}_${fileName}`)
      try {
        writeFileSync(tmpPath, Buffer.from(b64, 'base64'))
        const clip = importSingleFile(store, tmpPath, payload.name || path.basename(fileName, path.extname(fileName)))
        clip.sourcePath = ''
        saveStore(store)
        emit({ ...enrichClips(store), createdId: clip.id })
      } finally {
        try {
          if (existsSync(tmpPath)) rmSync(tmpPath, { force: true })
        } catch {
          // ignore
        }
      }
      return
    }

    case 'update_clip': {
      const id = String(payload.id || '')
      const target = store.clips.find((c) => c.id === id)
      if (!target) throw new Error('未找到目标语音片段')
      if (typeof payload.name === 'string' && payload.name.trim()) {
        target.name = payload.name.trim().slice(0, 64)
      }
      if (typeof payload.note === 'string') {
        target.note = payload.note.trim().slice(0, 160)
      }
      if (typeof payload.favorite === 'boolean') target.favorite = payload.favorite
      if (typeof payload.trimStart === 'number' && Number.isFinite(payload.trimStart)) {
        target.trimStart = Math.max(0, Math.min(payload.trimStart, target.durationSec - 0.1))
      }
      if (typeof payload.trimEnd === 'number' && Number.isFinite(payload.trimEnd)) {
        target.trimEnd = Math.max(target.trimStart + 0.1, Math.min(payload.trimEnd, target.durationSec))
      }
      if (typeof payload.volume === 'number' && Number.isFinite(payload.volume)) {
        target.volume = Math.max(0, Math.min(2.5, Number(payload.volume.toFixed(2))))
      }
      if (typeof payload.speed === 'number' && Number.isFinite(payload.speed)) {
        target.speed = Math.max(0.5, Math.min(2.0, Number(payload.speed.toFixed(2))))
      }
      if (typeof payload.fx === 'string') {
        target.fx = payload.fx
      }
      saveStore(store)
      emit(enrichClips(store))
      return
    }

    case 'record_play': {
      const id = String(payload.id || '')
      const target = store.clips.find((c) => c.id === id)
      if (target) {
        target.playCount = (target.playCount || 0) + 1
        target.lastPlayedAt = Date.now()
        saveStore(store)
      }
      emit(enrichClips(store))
      return
    }

    case 'remove_clip': {
      const id = String(payload.id || '')
      const normalizedClipsBase = path.resolve(CLIPS_DIR) + path.sep
      store.clips = store.clips.filter((c) => {
        if (c.id !== id) return true
        if (c.wavPath) {
          const resolved = path.resolve(c.wavPath)
          if (resolved.startsWith(normalizedClipsBase) && existsSync(resolved)) {
            try {
              rmSync(resolved, { force: true })
            } catch {
              // ignore
            }
          }
        }
        return false
      })
      saveStore(store)
      emit(enrichClips(store))
      return
    }

    case 'open_sound_settings': {
      if (process.platform === 'win32') {
        const tab = payload.tab === 'playback' ? '0' : '1'
        const child = spawn('control.exe', [`mmsys.cpl,,${tab}`], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true
        })
        child.unref()
      }
      emit({ ok: true })
      return
    }

    default:
      throw new Error(`未知操作: ${action}`)
  }
}

function emit(obj) {
  console.log('__TOOLBOX_RESULT__:' + JSON.stringify(obj))
}

main().catch((err) => {
  console.error(err instanceof Error ? `${err.name}: ${err.message}` : String(err))
  process.exit(1)
})
