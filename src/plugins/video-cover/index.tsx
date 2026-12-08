import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  Download,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Pause,
  Play,
  RotateCcw,
  Save,
  SkipBack,
  SkipForward,
  Trash2,
  Upload
} from 'lucide-react'
import type { VideoProbeInfo } from '@shared/types'
import { SplitPane } from '@renderer/components/SplitPane'
import {
  Button,
  Card,
  DropdownSelect,
  Kbd,
  SegmentedControl
} from '@renderer/components/ui'
import { cn } from '@renderer/lib/cn'

type OutputFormat = 'png' | 'jpeg' | 'webp'
type AspectPreset = 'original' | '16:9' | '9:16' | '4:3' | '1:1'
type ScalePreset = 'original' | '1920' | '1280' | '800'
type EngineMode = 'auto' | 'native' | 'ffmpeg'

interface FilmstripItem {
  time: number
  dataUrl: string
}

interface CapturedCover {
  id: string
  time: number
  label: string
  dataUrl: string
  width: number
  height: number
  format: OutputFormat
  sizeBytes: number
}

const VIDEO_EXTS = ['mp4', 'mov', 'webm', 'mkv', 'avi', 'flv', 'm4v', 'ts', 'ogv', 'wmv']

function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00.000'
  const hrs = Math.floor(seconds / 3600)
  const mins = Math.floor((seconds % 3600) / 60)
  const secs = Math.floor(seconds % 60)
  const ms = Math.floor((seconds % 1) * 1000)
  const base = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`
  return hrs > 0 ? `${String(hrs).padStart(2, '0')}:${base}` : base
}

function formatShortTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00'
  const hrs = Math.floor(seconds / 3600)
  const mins = Math.floor((seconds % 3600) / 60)
  const secs = Math.floor(seconds % 60)
  const base = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  return hrs > 0 ? `${String(hrs).padStart(2, '0')}:${base}` : base
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

function estimateBase64Bytes(dataUrl: string): number {
  const b64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl
  return Math.round((b64.length * 3) / 4)
}

function getAspectRatioValue(preset: AspectPreset): number | null {
  switch (preset) {
    case '16:9':
      return 16 / 9
    case '9:16':
      return 9 / 16
    case '4:3':
      return 4 / 3
    case '1:1':
      return 1
    default:
      return null
  }
}

function computeCropRect(srcW: number, srcH: number, aspect: AspectPreset) {
  const targetRatio = getAspectRatioValue(aspect)
  if (!targetRatio || srcW <= 0 || srcH <= 0) {
    return { sx: 0, sy: 0, sw: srcW, sh: srcH }
  }
  const srcRatio = srcW / srcH
  if (srcRatio > targetRatio) {
    const sw = Math.round(srcH * targetRatio)
    const sx = Math.round((srcW - sw) / 2)
    return { sx, sy: 0, sw, sh: srcH }
  }
  const sh = Math.round(srcW / targetRatio)
  const sy = Math.round((srcH - sh) / 2)
  return { sx: 0, sy, sw: srcW, sh }
}

function computeOutputSize(
  srcW: number,
  srcH: number,
  aspect: AspectPreset,
  scale: ScalePreset
) {
  const { sw, sh } = computeCropRect(srcW, srcH, aspect)
  if (sw <= 0 || sh <= 0) return { width: 0, height: 0 }
  if (scale === 'original') return { width: sw, height: sh }
  const maxW = Number(scale)
  if (sw <= maxW) return { width: sw, height: sh }
  const ratio = maxW / sw
  return { width: Math.round(maxW), height: Math.max(1, Math.round(sh * ratio)) }
}

function renderSourceToDataUrl(
  source: HTMLVideoElement | HTMLImageElement,
  srcW: number,
  srcH: number,
  aspect: AspectPreset,
  scale: ScalePreset,
  format: OutputFormat,
  quality: number
): { dataUrl: string; width: number; height: number } {
  const { sx, sy, sw, sh } = computeCropRect(srcW, srcH, aspect)
  const { width, height } = computeOutputSize(srcW, srcH, aspect, scale)

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法初始化 Canvas 渲染上下文')

  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, width, height)

  const mime =
    format === 'jpeg' ? 'image/jpeg' : format === 'webp' ? 'image/webp' : 'image/png'
  const dataUrl =
    format === 'png' ? canvas.toDataURL(mime) : canvas.toDataURL(mime, quality / 100)
  return { dataUrl, width, height }
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new window.Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('图片解码失败'))
    img.src = dataUrl
  })
}

function extractDirAndStem(filePath: string, fallbackName: string) {
  const normalized = filePath.replace(/\\/g, '/')
  const lastSlash = normalized.lastIndexOf('/')
  const dir = lastSlash > 0 ? filePath.slice(0, lastSlash) : ''
  const fullName = lastSlash >= 0 ? normalized.slice(lastSlash + 1) : fallbackName
  const dot = fullName.lastIndexOf('.')
  const stem = dot > 0 ? fullName.slice(0, dot) : fullName
  return { dir, stem, fullName }
}

export default function VideoCoverPlugin() {
  const [videoUrl, setVideoUrl] = useState<string | null>(null)
  const [filePath, setFilePath] = useState<string>('')
  const [fileName, setFileName] = useState<string>('')
  const [fileSize, setFileSize] = useState<number>(0)
  const [probe, setProbe] = useState<VideoProbeInfo | null>(null)
  const [ffmpegAvailable, setFfmpegAvailable] = useState(false)

  // Playback & timeline state
  const [nativeFailed, setNativeFailed] = useState(false)
  const [ffmpegPreviewUrl, setFfmpegPreviewUrl] = useState<string | null>(null)
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [duration, setDuration] = useState(0)
  const [currentTime, setCurrentTime] = useState(0)
  const [videoDims, setVideoDims] = useState({ width: 0, height: 0 })
  const [playing, setPlaying] = useState(false)

  // Filmstrip & candidates
  const [filmstrip, setFilmstrip] = useState<FilmstripItem[]>([])
  const [loadingFilmstrip, setLoadingFilmstrip] = useState(false)
  const [captures, setCaptures] = useState<CapturedCover[]>([])
  const [selectedCaptureId, setSelectedCaptureId] = useState<string | null>(null)

  // Export settings
  const [format, setFormat] = useState<OutputFormat>('png')
  const [quality, setQuality] = useState(92)
  const [aspect, setAspect] = useState<AspectPreset>('original')
  const [scale, setScale] = useState<ScalePreset>('original')
  const [engine, setEngine] = useState<EngineMode>('auto')

  // UI feedback
  const [dragActive, setDragActive] = useState(false)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<{
    kind: 'ok' | 'err'
    text: string
    savedPath?: string
  } | null>(null)

  const videoRef = useRef<HTMLVideoElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const blobUrlRef = useRef<string | null>(null)
  const dragDepthRef = useRef(0)
  const ffmpegSeekTimerRef = useRef<number | null>(null)
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 })

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const update = () => {
      setStageSize({ width: el.clientWidth, height: el.clientHeight })
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [videoUrl])

  useEffect(() => {
    window.toolbox.media
      .checkFfmpeg()
      .then((res) => setFfmpegAvailable(res.available))
      .catch(() => setFfmpegAvailable(false))

    return () => {
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current)
      }
      if (ffmpegSeekTimerRef.current) {
        window.clearTimeout(ffmpegSeekTimerRef.current)
      }
    }
  }, [])

  const showFeedback = useCallback(
    (kind: 'ok' | 'err', text: string, savedPath?: string) => {
      setFeedback({ kind, text, savedPath })
    },
    []
  )

  const fetchFfmpegPreviewAt = useCallback(
    async (targetPath: string, timeSeconds: number) => {
      if (!targetPath) return
      setLoadingPreview(true)
      try {
        const res = await window.toolbox.media.extractFrame({
          filePath: targetPath,
          timeSeconds,
          format: 'jpeg',
          quality: 86,
          maxWidth: 1280
        })
        if (res.ok && res.dataUrl) {
          setFfmpegPreviewUrl(res.dataUrl)
        }
      } finally {
        setLoadingPreview(false)
      }
    },
    []
  )

  const generateNativeFilmstrip = useCallback(async (srcUrl: string, totalDuration: number) => {
    if (!srcUrl || totalDuration <= 0) return
    setLoadingFilmstrip(true)
    const count = 8
    const tempVideo = document.createElement('video')
    tempVideo.muted = true
    tempVideo.preload = 'auto'
    tempVideo.crossOrigin = 'anonymous'
    tempVideo.src = srcUrl

    try {
      await new Promise<void>((resolve, reject) => {
        tempVideo.onloadeddata = () => resolve()
        tempVideo.onerror = () => reject(new Error('无法加载视频'))
      })

      const frames: FilmstripItem[] = []
      const w = Math.min(260, tempVideo.videoWidth || 260)
      const h = Math.max(
        1,
        Math.round(w * ((tempVideo.videoHeight || 146) / (tempVideo.videoWidth || 260)))
      )
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')

      for (let i = 0; i < count; i++) {
        const t = Number((((i + 0.5) / count) * totalDuration).toFixed(2))
        await new Promise<void>((resolve) => {
          const onSeeked = () => {
            tempVideo.removeEventListener('seeked', onSeeked)
            resolve()
          }
          tempVideo.addEventListener('seeked', onSeeked)
          tempVideo.currentTime = t
        })
        if (ctx) {
          ctx.drawImage(tempVideo, 0, 0, w, h)
          frames.push({ time: t, dataUrl: canvas.toDataURL('image/jpeg', 0.72) })
        }
      }
      setFilmstrip(frames)
    } catch {
      // Ignore native filmstrip failures when ffmpeg handles it
    } finally {
      tempVideo.src = ''
      setLoadingFilmstrip(false)
    }
  }, [])

  const loadVideoSource = useCallback(
    async (opts: { file?: File; path?: string }) => {
      const resolvedPath =
        opts.path || (opts.file ? window.toolbox.app.getFilePath(opts.file) : '')
      const resolvedName =
        opts.file?.name ||
        (resolvedPath ? extractDirAndStem(resolvedPath, 'video').fullName : 'video')

      if (!opts.file && !resolvedPath) return

      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current)
        blobUrlRef.current = null
      }

      let nextUrl: string
      if (opts.file) {
        nextUrl = URL.createObjectURL(opts.file)
        blobUrlRef.current = nextUrl
      } else {
        nextUrl = `toolbox-media://local?path=${encodeURIComponent(resolvedPath)}`
      }

      setVideoUrl(nextUrl)
      setFilePath(resolvedPath)
      setFileName(resolvedName)
      setFileSize(opts.file?.size ?? 0)
      setProbe(null)
      setNativeFailed(false)
      setFfmpegPreviewUrl(null)
      setDuration(0)
      setCurrentTime(0)
      setVideoDims({ width: 0, height: 0 })
      setPlaying(false)
      setFilmstrip([])
      setCaptures([])
      setSelectedCaptureId(null)
      setFeedback(null)

      if (resolvedPath) {
        const probeRes = await window.toolbox.media.probeVideo(resolvedPath)
        if (probeRes.available) {
          setProbe(probeRes)
          setFileSize(probeRes.fileSizeBytes)
          if (probeRes.durationSeconds > 0) setDuration(probeRes.durationSeconds)
          if (probeRes.width > 0 && probeRes.height > 0) {
            setVideoDims({ width: probeRes.width, height: probeRes.height })
          }

          setLoadingFilmstrip(true)
          window.toolbox.media
            .extractFilmstrip(resolvedPath, 8)
            .then((strip) => {
              if (strip.ok && strip.frames.length > 0) {
                setFilmstrip(strip.frames)
              }
            })
            .finally(() => setLoadingFilmstrip(false))
        }
      }
    },
    []
  )

  const handlePickFile = async () => {
    const picked = await window.toolbox.app.pickPath({
      title: '选择视频文件',
      mode: 'file',
      filters: [{ name: '视频文件', extensions: VIDEO_EXTS }]
    })
    if (picked) {
      await loadVideoSource({ path: picked })
    }
  }

  const seekTo = useCallback(
    (nextTime: number) => {
      const clamped = Math.max(0, Math.min(duration || 0, nextTime))
      setCurrentTime(clamped)
      setSelectedCaptureId(null)

      if (!nativeFailed && videoRef.current) {
        videoRef.current.currentTime = clamped
      } else if (filePath && ffmpegAvailable) {
        if (ffmpegSeekTimerRef.current) {
          window.clearTimeout(ffmpegSeekTimerRef.current)
        }
        ffmpegSeekTimerRef.current = window.setTimeout(() => {
          fetchFfmpegPreviewAt(filePath, clamped)
        }, 120)
      }
    },
    [duration, nativeFailed, filePath, ffmpegAvailable, fetchFfmpegPreviewAt]
  )

  const togglePlay = useCallback(() => {
    if (nativeFailed || !videoRef.current) return
    if (videoRef.current.paused) {
      videoRef.current.play().catch(() => undefined)
    } else {
      videoRef.current.pause()
    }
  }, [nativeFailed])

  const fps = probe?.fps && probe.fps > 0 ? probe.fps : 30
  const frameStep = 1 / fps

  const captureCurrentFrameData = useCallback(async (): Promise<{
    dataUrl: string
    width: number
    height: number
  }> => {
    const useFfmpeg =
      (engine === 'ffmpeg' && Boolean(filePath) && ffmpegAvailable) ||
      (nativeFailed && Boolean(filePath) && ffmpegAvailable)

    if (useFfmpeg) {
      const raw = await window.toolbox.media.extractFrame({
        filePath,
        timeSeconds: currentTime,
        format: 'png'
      })
      if (!raw.ok || !raw.dataUrl) {
        throw new Error(raw.error || 'FFmpeg 抽帧失败')
      }
      const img = await loadImage(raw.dataUrl)
      return renderSourceToDataUrl(
        img,
        img.naturalWidth,
        img.naturalHeight,
        aspect,
        scale,
        format,
        quality
      )
    }

    const video = videoRef.current
    if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) {
      if (filePath && ffmpegAvailable) {
        const raw = await window.toolbox.media.extractFrame({
          filePath,
          timeSeconds: currentTime,
          format: 'png'
        })
        if (!raw.ok || !raw.dataUrl) {
          throw new Error(raw.error || '无法解码当前帧')
        }
        const img = await loadImage(raw.dataUrl)
        return renderSourceToDataUrl(
          img,
          img.naturalWidth,
          img.naturalHeight,
          aspect,
          scale,
          format,
          quality
        )
      }
      throw new Error('视频尚未加载完成，无法捕获画面')
    }

    return renderSourceToDataUrl(
      video,
      video.videoWidth,
      video.videoHeight,
      aspect,
      scale,
      format,
      quality
    )
  }, [engine, filePath, ffmpegAvailable, nativeFailed, currentTime, aspect, scale, format, quality])

  const handleAddCapture = useCallback(async () => {
    if (!videoUrl) return
    setBusyAction('capture')
    try {
      const rendered = await captureCurrentFrameData()
      const item: CapturedCover = {
        id: `cap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        time: currentTime,
        label: formatTimecode(currentTime),
        dataUrl: rendered.dataUrl,
        width: rendered.width,
        height: rendered.height,
        format,
        sizeBytes: estimateBase64Bytes(rendered.dataUrl)
      }
      setCaptures((prev) => [item, ...prev])
      setSelectedCaptureId(item.id)
      showFeedback('ok', `已捕获 ${item.label} (${item.width}×${item.height})`)
    } catch (err) {
      showFeedback('err', err instanceof Error ? err.message : '捕获失败')
    } finally {
      setBusyAction(null)
    }
  }, [videoUrl, captureCurrentFrameData, currentTime, format, showFeedback])

  const handleExtractAttachedCover = async () => {
    if (!filePath || !ffmpegAvailable) return
    setBusyAction('attached')
    try {
      const raw = await window.toolbox.media.extractFrame({
        filePath,
        attachedPic: true,
        format: 'png'
      })
      if (!raw.ok || !raw.dataUrl) {
        throw new Error(raw.error || '提取内嵌封面失败')
      }
      const img = await loadImage(raw.dataUrl)
      const rendered = renderSourceToDataUrl(
        img,
        img.naturalWidth,
        img.naturalHeight,
        aspect,
        scale,
        format,
        quality
      )
      const item: CapturedCover = {
        id: `attached_${Date.now()}`,
        time: -1,
        label: '内嵌原封面',
        dataUrl: rendered.dataUrl,
        width: rendered.width,
        height: rendered.height,
        format,
        sizeBytes: estimateBase64Bytes(rendered.dataUrl)
      }
      setCaptures((prev) => [item, ...prev])
      setSelectedCaptureId(item.id)
      showFeedback('ok', `已提取内嵌封面 (${item.width}×${item.height})`)
    } catch (err) {
      showFeedback('err', err instanceof Error ? err.message : '提取内嵌封面失败')
    } finally {
      setBusyAction(null)
    }
  }

  const selectedCapture = useMemo(
    () => captures.find((c) => c.id === selectedCaptureId) ?? null,
    [captures, selectedCaptureId]
  )

  const getExportData = async (): Promise<{
    dataUrl: string
    ext: string
    timeTag: string
  }> => {
    if (selectedCapture) {
      const ext = selectedCapture.format === 'jpeg' ? 'jpg' : selectedCapture.format
      const timeTag =
        selectedCapture.time >= 0
          ? formatShortTime(selectedCapture.time).replace(/:/g, '-')
          : 'embedded'
      return { dataUrl: selectedCapture.dataUrl, ext, timeTag }
    }
    const rendered = await captureCurrentFrameData()
    const ext = format === 'jpeg' ? 'jpg' : format
    const timeTag = formatShortTime(currentTime).replace(/:/g, '-')
    return { dataUrl: rendered.dataUrl, ext, timeTag }
  }

  const handleSaveCover = async (silentSameDir: boolean) => {
    if (!videoUrl) return
    setBusyAction(silentSameDir ? 'quick-save' : 'save')
    try {
      const { dataUrl, ext, timeTag } = await getExportData()
      const { dir, stem } = extractDirAndStem(filePath, fileName)
      const defaultName = `${stem}_cover_${timeTag}.${ext}`

      const res = await window.toolbox.app.saveBinaryFile({
        dataBase64: dataUrl,
        defaultName,
        defaultDir: dir || undefined,
        silent: silentSameDir && Boolean(dir),
        filters: [{ name: `${ext.toUpperCase()} 图片`, extensions: [ext] }]
      })

      if (res.ok && res.filePath) {
        showFeedback(
          'ok',
          silentSameDir ? `已保存至视频同目录` : `封面已保存`,
          res.filePath
        )
      } else if (!res.canceled) {
        showFeedback('err', res.error || '保存失败')
      }
    } catch (err) {
      showFeedback('err', err instanceof Error ? err.message : '导出失败')
    } finally {
      setBusyAction(null)
    }
  }

  const handleCopyImage = async () => {
    if (!videoUrl) return
    setBusyAction('copy')
    try {
      const { dataUrl } = await getExportData()
      const ok = await window.toolbox.app.copyImageDataUrl(dataUrl)
      if (ok) {
        showFeedback('ok', '已复制封面图片到剪贴板，可直接 Ctrl+V 粘贴')
      } else {
        showFeedback('err', '写入图片剪贴板失败')
      }
    } catch (err) {
      showFeedback('err', err instanceof Error ? err.message : '复制失败')
    } finally {
      setBusyAction(null)
    }
  }

  // Keyboard shortcuts when video is active
  useEffect(() => {
    if (!videoUrl) return
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement)?.isContentEditable) {
        return
      }
      if (e.code === 'Space') {
        e.preventDefault()
        togglePlay()
      } else if (e.key === 'ArrowLeft' || e.key === ',') {
        e.preventDefault()
        seekTo(currentTime - (e.shiftKey ? 5 : frameStep))
      } else if (e.key === 'ArrowRight' || e.key === '.') {
        e.preventDefault()
        seekTo(currentTime + (e.shiftKey ? 5 : frameStep))
      } else if (e.key.toLowerCase() === 'c' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault()
        handleAddCapture()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [videoUrl, togglePlay, seekTo, currentTime, frameStep, handleAddCapture])

  // Global drag & drop handlers on the tool container
  const onDragEnter = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current += 1
    setDragActive(true)
  }

  const onDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
  }

  const onDragLeave = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) {
      setDragActive(false)
    }
  }

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current = 0
    setDragActive(false)
    const dropped = e.dataTransfer.files?.[0]
    if (dropped) {
      loadVideoSource({ file: dropped })
    }
  }

  const outputSize = useMemo(
    () => computeOutputSize(videoDims.width, videoDims.height, aspect, scale),
    [videoDims, aspect, scale]
  )

  const cropOverlayStyle = useMemo(() => {
    if (aspect === 'original' || videoDims.width <= 0 || videoDims.height <= 0) return null
    const { sx, sy, sw, sh } = computeCropRect(videoDims.width, videoDims.height, aspect)
    return {
      left: `${(sx / videoDims.width) * 100}%`,
      top: `${(sy / videoDims.height) * 100}%`,
      width: `${(sw / videoDims.width) * 100}%`,
      height: `${(sh / videoDims.height) * 100}%`
    }
  }, [aspect, videoDims])

  const fittedVideoBox = useMemo(() => {
    const availW = Math.max(0, stageSize.width - 24)
    const availH = Math.max(0, stageSize.height - 24)
    if (availW <= 0 || availH <= 0 || videoDims.width <= 0 || videoDims.height <= 0) {
      return null
    }
    const ratio = Math.min(availW / videoDims.width, availH / videoDims.height)
    return {
      width: Math.max(1, Math.floor(videoDims.width * ratio)),
      height: Math.max(1, Math.floor(videoDims.height * ratio))
    }
  }, [stageSize, videoDims])

  return (
    <div
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className="relative flex h-full min-h-0 flex-col gap-3"
    >
      {/* Full-canvas Drag Overlay */}
      {dragActive && (
        <div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center rounded-xl border-2 border-dashed border-[var(--text-1)] bg-[var(--canvas-bg)]/85 backdrop-blur-xs">
          <div className="flex flex-col items-center gap-2 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)]">
              <Upload className="h-5 w-5 text-[var(--text-1)]" />
            </div>
            <div className="text-sm font-semibold text-[var(--text-1)]">松开鼠标加载视频</div>
            <div className="font-mono text-xs text-[var(--text-3)]">
              MP4 · MOV · WebM · MKV · AVI · FLV
            </div>
          </div>
        </div>
      )}

      {/* Empty Drop Zone */}
      {!videoUrl ? (
        <div className="flex h-full min-h-0 items-center justify-center">
          <div
            onClick={handlePickFile}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') handlePickFile()
            }}
            className="group flex w-full max-w-xl flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-1)]/60 px-8 py-16 text-center transition-all hover:border-[var(--border-focus)] hover:bg-[var(--surface-1)] cursor-pointer"
          >
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-2)] shadow-[var(--specular-top)] transition-transform duration-150 group-hover:-translate-y-0.5 group-hover:text-[var(--text-1)]">
              <Film className="h-6 w-6" strokeWidth={1.6} />
            </div>

            <h3 className="mt-5 text-[15px] font-semibold tracking-[-0.01em] text-[var(--text-1)]">
              拖拽视频文件到此处，或点击选择
            </h3>
            <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-[var(--text-3)]">
              支持逐帧精准定位、自动生成时间轴缩略图、16:9 / 9:16 封面比例裁剪、直接复制图片到剪贴板及导出原画封面。
            </p>

            <div className="mt-5 flex items-center gap-2">
              <Button variant="primary" size="sm" type="button">
                <FolderOpen className="h-3.5 w-3.5" />
                选择本地视频
              </Button>
            </div>

            <div className="mt-6 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 font-mono text-[10.5px] text-[var(--text-3)]">
              <span>MP4 · MOV · WebM · MKV · AVI · FLV</span>
              <span>·</span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    ffmpegAvailable ? 'bg-emerald-500' : 'bg-amber-500'
                  )}
                />
                {ffmpegAvailable ? 'FFmpeg 双引擎就绪' : 'Chromium 原生引擎'}
              </span>
            </div>
          </div>
        </div>
      ) : (
        /* Active Studio Workbench */
        <SplitPane
          direction="horizontal"
          initialRatio={0.64}
          minFirstPx={360}
          minSecondPx={290}
          first={
            <Card className="flex h-full min-h-0 flex-col overflow-hidden">
              {/* Top File Bar */}
              <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-3.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <Film className="h-3.5 w-3.5 shrink-0 text-[var(--text-3)]" />
                  <span className="truncate text-xs font-medium text-[var(--text-1)]">
                    {fileName}
                  </span>
                  {videoDims.width > 0 && (
                    <span className="hidden shrink-0 font-mono text-[11px] tabular-nums text-[var(--text-3)] sm:inline">
                      {videoDims.width}×{videoDims.height}
                    </span>
                  )}
                  {probe?.videoCodec && (
                    <span className="hidden shrink-0 rounded border border-[var(--border-hairline)] bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-2)] md:inline">
                      {probe.videoCodec}
                    </span>
                  )}
                  {fileSize > 0 && (
                    <span className="hidden shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--text-3)] lg:inline">
                      {formatBytes(fileSize)}
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {probe?.hasAttachedPic && (
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={handleExtractAttachedCover}
                      disabled={busyAction !== null}
                    >
                      <ImageIcon className="h-3 w-3" />
                      提取内嵌封面
                    </Button>
                  )}
                  <Button size="xs" variant="secondary" onClick={handlePickFile}>
                    <FolderOpen className="h-3 w-3" />
                    更换视频
                  </Button>
                </div>
              </div>

              {/* Cinema Preview Stage */}
              <div
                ref={stageRef}
                className="relative flex min-h-[240px] flex-1 items-center justify-center overflow-hidden bg-[#060608] p-3"
              >
                {selectedCapture ? (
                  <div className="relative flex h-full w-full items-center justify-center">
                    <img
                      src={selectedCapture.dataUrl}
                      alt={selectedCapture.label}
                      className="max-h-full max-w-full rounded border border-white/10 object-contain shadow-2xl"
                    />
                    <div className="absolute left-2 top-2 flex items-center gap-2 rounded-md border border-white/15 bg-black/75 px-2.5 py-1 font-mono text-[11px] text-white backdrop-blur-xs">
                      <span>预览候选帧 · {selectedCapture.label}</span>
                      <button
                        type="button"
                        onClick={() => setSelectedCaptureId(null)}
                        className="ml-1 inline-flex items-center gap-1 text-zinc-300 underline hover:text-white cursor-pointer"
                      >
                        <RotateCcw className="h-3 w-3" />
                        回到视频
                      </button>
                    </div>
                  </div>
                ) : (
                  <div
                    className="relative flex items-center justify-center overflow-hidden rounded-sm bg-black"
                    style={
                      fittedVideoBox
                        ? { width: fittedVideoBox.width, height: fittedVideoBox.height }
                        : { width: '100%', height: '100%' }
                    }
                  >
                    {!nativeFailed ? (
                      <video
                        ref={videoRef}
                        src={videoUrl}
                        playsInline
                        preload="auto"
                        onLoadedMetadata={(e) => {
                          const v = e.currentTarget
                          if (v.duration && Number.isFinite(v.duration)) {
                            setDuration(v.duration)
                          }
                          if (v.videoWidth > 0 && v.videoHeight > 0) {
                            setVideoDims({ width: v.videoWidth, height: v.videoHeight })
                          }
                          if (!filePath && v.duration > 0) {
                            generateNativeFilmstrip(videoUrl, v.duration)
                          }
                        }}
                        onTimeUpdate={(e) => {
                          setCurrentTime(e.currentTarget.currentTime)
                        }}
                        onPlay={() => setPlaying(true)}
                        onPause={() => setPlaying(false)}
                        onError={() => {
                          setNativeFailed(true)
                          if (filePath && ffmpegAvailable) {
                            fetchFfmpegPreviewAt(filePath, currentTime)
                          }
                        }}
                        onClick={togglePlay}
                        className="block h-full w-full cursor-pointer object-contain"
                      />
                    ) : ffmpegPreviewUrl ? (
                      <img
                        src={ffmpegPreviewUrl}
                        alt="FFmpeg Frame Preview"
                        className="block h-full w-full object-contain"
                      />
                    ) : (
                      <div className="px-6 py-10 text-center text-xs text-zinc-400">
                        {loadingPreview
                          ? '正在通过 FFmpeg 解码当前帧...'
                          : '浏览器无法原生播放该编码，已切换 FFmpeg 抽帧预览模式'}
                      </div>
                    )}

                    {/* Center-Crop Aspect Guide Overlay */}
                    {cropOverlayStyle && (
                      <div className="pointer-events-none absolute inset-0 overflow-hidden">
                        <div
                          style={cropOverlayStyle}
                          className="absolute border border-dashed border-white/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.52)]"
                        >
                          <span className="absolute right-1.5 top-1.5 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white/90">
                            {aspect}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {nativeFailed && (
                  <div className="absolute right-3 top-3 rounded-md border border-white/15 bg-black/70 px-2 py-0.5 font-mono text-[10.5px] text-amber-300 backdrop-blur-xs">
                    FFmpeg 兼容解码模式
                  </div>
                )}
              </div>

              {/* Scrubber & Precision Frame Controls */}
              <div className="shrink-0 space-y-2.5 border-t border-[var(--border-hairline)] bg-[var(--surface-1)] px-4 py-3">
                {/* Timeline Slider */}
                <div className="flex items-center gap-3">
                  <span className="w-[74px] shrink-0 font-mono text-[11px] tabular-nums text-[var(--text-1)]">
                    {formatTimecode(currentTime)}
                  </span>

                  <input
                    type="range"
                    min={0}
                    max={duration || 1}
                    step={Math.min(0.01, frameStep)}
                    value={Math.min(currentTime, duration || 1)}
                    onChange={(e) => seekTo(Number(e.target.value))}
                    className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full bg-[var(--surface-3)] accent-[var(--text-1)]"
                  />

                  <span className="w-[74px] shrink-0 text-right font-mono text-[11px] tabular-nums text-[var(--text-3)]">
                    {formatTimecode(duration)}
                  </span>
                </div>

                {/* Transport & Frame Step Buttons */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1">
                    {!nativeFailed && (
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={togglePlay}
                        title="播放 / 暂停 (Space)"
                      >
                        {playing ? (
                          <Pause className="h-3 w-3" />
                        ) : (
                          <Play className="h-3 w-3 fill-current" />
                        )}
                      </Button>
                    )}

                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => seekTo(currentTime - 5)}
                      title="后退 5 秒 (Shift + ←)"
                    >
                      <SkipBack className="h-3 w-3" />
                      -5s
                    </Button>
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => seekTo(currentTime - frameStep)}
                      title="上一帧 (←)"
                    >
                      <ChevronLeft className="h-3 w-3" />
                      -1F
                    </Button>
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => seekTo(currentTime + frameStep)}
                      title="下一帧 (→)"
                    >
                      +1F
                      <ChevronRight className="h-3 w-3" />
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => seekTo(currentTime + 5)}
                      title="前进 5 秒 (Shift + →)"
                    >
                      +5s
                      <SkipForward className="h-3 w-3" />
                    </Button>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="hidden items-center gap-1 text-[10.5px] text-[var(--text-3)] xl:flex">
                      <Kbd>←</Kbd>
                      <Kbd>→</Kbd>
                      逐帧 · <Kbd>C</Kbd> 捕获
                    </span>
                    <Button
                      size="xs"
                      variant="primary"
                      onClick={handleAddCapture}
                      disabled={busyAction !== null}
                    >
                      <Camera className="h-3 w-3" />
                      捕获到候选区
                    </Button>
                  </div>
                </div>

                {/* 8-Frame Compact Single-Row Filmstrip */}
                <div className="pt-0.5">
                  <div className="mb-1.5 flex items-center justify-between text-[10.5px] text-[var(--text-3)]">
                    <span className="font-mono uppercase tracking-wider">Keyframes Filmstrip</span>
                    <span>
                      {loadingFilmstrip ? '正在生成时间轴缩略图...' : '点击任意缩略图快速跳转'}
                    </span>
                  </div>
                  <div className="flex gap-1.5 overflow-x-auto pb-1">
                    {filmstrip.length > 0
                      ? filmstrip.map((frame, idx) => {
                          const near =
                            Math.abs(frame.time - currentTime) < Math.max(0.8, duration / 16)
                          return (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => seekTo(frame.time)}
                              className={cn(
                                'group relative h-[52px] w-[92px] shrink-0 overflow-hidden rounded-md border bg-black transition-all cursor-pointer',
                                near
                                  ? 'border-[var(--text-1)] ring-1 ring-[var(--text-1)]/40'
                                  : 'border-[var(--border-hairline)] opacity-80 hover:border-[var(--border-strong)] hover:opacity-100'
                              )}
                            >
                              <img
                                src={frame.dataUrl}
                                alt={formatShortTime(frame.time)}
                                className="h-full w-full object-cover"
                              />
                              <span className="absolute bottom-0.5 right-0.5 rounded bg-black/75 px-1 font-mono text-[9px] tabular-nums text-white/90">
                                {formatShortTime(frame.time)}
                              </span>
                            </button>
                          )
                        })
                      : Array.from({ length: 8 }).map((_, idx) => (
                          <div
                            key={idx}
                            className="h-[52px] w-[92px] shrink-0 animate-pulse rounded-md border border-[var(--border-hairline)] bg-[var(--surface-2)]"
                          />
                        ))}
                  </div>
                </div>
              </div>
            </Card>
          }
          second={
            <Card className="flex h-full min-h-0 flex-col overflow-hidden">
              <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-4">
                <span className="text-[13px] font-semibold">导出配置</span>
                {outputSize.width > 0 && (
                  <span className="font-mono text-[11px] tabular-nums text-[var(--text-3)]">
                    输出 {outputSize.width}×{outputSize.height}
                  </span>
                )}
              </div>

              <div className="flex-1 space-y-4 overflow-y-auto p-4">
                {/* Format */}
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--text-2)]">
                    输出格式
                  </label>
                  <SegmentedControl<OutputFormat>
                    className="w-full justify-between"
                    value={format}
                    onChange={setFormat}
                    options={[
                      { value: 'png', label: 'PNG 无损' },
                      { value: 'jpeg', label: 'JPG' },
                      { value: 'webp', label: 'WebP' }
                    ]}
                  />
                </div>

                {/* Quality slider (for JPG/WebP) */}
                {format !== 'png' && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[var(--text-2)]">画面质量</span>
                      <span className="font-mono text-[11px] tabular-nums text-[var(--text-1)]">
                        {quality}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={60}
                      max={100}
                      value={quality}
                      onChange={(e) => setQuality(Number(e.target.value))}
                      className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[var(--surface-3)] accent-[var(--text-1)]"
                    />
                  </div>
                )}

                {/* Aspect Ratio Crop */}
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--text-2)]">
                    封面比例裁剪（居中）
                  </label>
                  <DropdownSelect<AspectPreset>
                    className="w-full"
                    value={aspect}
                    onChange={setAspect}
                    options={[
                      { value: 'original', label: '保持原始比例' },
                      { value: '16:9', label: '16:9 横屏封面', hint: 'B站 / YouTube' },
                      { value: '9:16', label: '9:16 竖屏封面', hint: '抖音 / Shorts' },
                      { value: '4:3', label: '4:3 标准比例' },
                      { value: '1:1', label: '1:1 正方形封面' }
                    ]}
                  />
                </div>

                {/* Scale */}
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--text-2)]">
                    分辨率缩放
                  </label>
                  <DropdownSelect<ScalePreset>
                    className="w-full"
                    value={scale}
                    onChange={setScale}
                    options={[
                      { value: 'original', label: '原画分辨率', hint: '推荐' },
                      { value: '1920', label: '最大宽度 1920px', hint: '1080p' },
                      { value: '1280', label: '最大宽度 1280px', hint: '720p' },
                      { value: '800', label: '最大宽度 800px', hint: '轻量缩略图' }
                    ]}
                  />
                </div>

                {/* Decode Engine */}
                {ffmpegAvailable && filePath && (
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[var(--text-2)]">
                      抽帧引擎
                    </label>
                    <DropdownSelect<EngineMode>
                      className="w-full"
                      value={engine}
                      onChange={setEngine}
                      options={[
                        { value: 'auto', label: '自动选择', hint: '原生优先' },
                        { value: 'native', label: 'Chromium 原生', hint: '毫秒级' },
                        { value: 'ffmpeg', label: 'FFmpeg 精确抽帧', hint: '全格式兼容' }
                      ]}
                    />
                  </div>
                )}

                {/* Export Actions */}
                <div className="space-y-2 border-t border-[var(--border-hairline)] pt-4">
                  <Button
                    variant="primary"
                    className="w-full"
                    onClick={() => handleSaveCover(false)}
                    disabled={busyAction !== null}
                  >
                    <Download className="h-3.5 w-3.5" />
                    {selectedCapture ? '另存所选候选封面' : '另存当前帧为封面'}
                  </Button>

                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => handleSaveCover(true)}
                      disabled={busyAction !== null || !filePath}
                      title="直接保存到原视频所在文件夹"
                    >
                      <Save className="h-3.5 w-3.5" />
                      存至视频同目录
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={handleCopyImage}
                      disabled={busyAction !== null}
                    >
                      <ClipboardCopy className="h-3.5 w-3.5" />
                      复制图片
                    </Button>
                  </div>

                  {feedback && (
                    <div
                      className={cn(
                        'flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs',
                        feedback.kind === 'ok'
                          ? 'border-emerald-500/25 bg-emerald-500/[0.06] text-emerald-600 dark:text-emerald-400'
                          : 'border-red-500/25 bg-red-500/[0.06] text-red-500 dark:text-red-400'
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-1.5 truncate">
                        {feedback.kind === 'ok' && <Check className="h-3.5 w-3.5 shrink-0" />}
                        <span className="truncate">{feedback.text}</span>
                      </span>
                      {feedback.savedPath && (
                        <button
                          type="button"
                          onClick={() => window.toolbox.app.showInFolder(feedback.savedPath!)}
                          className="shrink-0 font-medium underline cursor-pointer"
                        >
                          定位文件
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Captured Candidates Tray */}
                <div className="space-y-2 border-t border-[var(--border-hairline)] pt-4">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-3)]">
                      候选封面 ({captures.length})
                    </span>
                    {captures.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setCaptures([])
                          setSelectedCaptureId(null)
                        }}
                        className="text-[11px] text-[var(--text-3)] hover:text-[var(--text-1)] cursor-pointer"
                      >
                        清空
                      </button>
                    )}
                  </div>

                  {captures.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-[var(--border-hairline)] bg-[var(--code-bg)] px-3 py-5 text-center text-[11.5px] text-[var(--text-3)]">
                      按 <Kbd>C</Kbd> 或点击“捕获到候选区”可收集多帧对比
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-2">
                      {captures.map((cap) => {
                        const isSelected = cap.id === selectedCaptureId
                        return (
                          <div
                            key={cap.id}
                            onClick={() =>
                              setSelectedCaptureId(isSelected ? null : cap.id)
                            }
                            className={cn(
                              'group relative overflow-hidden rounded-lg border bg-[var(--code-bg)] transition-all cursor-pointer',
                              isSelected
                                ? 'border-[var(--text-1)] ring-1 ring-[var(--text-1)]/40'
                                : 'border-[var(--border-hairline)] hover:border-[var(--border-strong)]'
                            )}
                          >
                            <img
                              src={cap.dataUrl}
                              alt={cap.label}
                              className="aspect-video w-full object-cover"
                            />
                            <div className="flex items-center justify-between px-2 py-1 font-mono text-[10px] text-[var(--text-2)]">
                              <span className="truncate">{cap.label}</span>
                              <span className="shrink-0 tabular-nums text-[var(--text-3)]">
                                {formatBytes(cap.sizeBytes)}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                setCaptures((prev) => prev.filter((item) => item.id !== cap.id))
                                if (selectedCaptureId === cap.id) setSelectedCaptureId(null)
                              }}
                              title="移除该候选帧"
                              className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded bg-black/70 text-white/80 opacity-0 transition-opacity hover:text-white group-hover:opacity-100 cursor-pointer"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              </div>
            </Card>
          }
        />
      )}
    </div>
  )
}
