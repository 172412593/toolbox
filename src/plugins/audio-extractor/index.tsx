import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AudioLines,
  Check,
  FolderOpen,
  Music,
  Play,
  Plus,
  Square,
  Trash2,
  Upload
} from 'lucide-react'
import type { AudioExtractRequest, VideoProbeInfo } from '@shared/types'
import { SplitPane } from '@renderer/components/SplitPane'
import {
  Button,
  Card,
  DropdownSelect,
  Input,
  SegmentedControl,
  ToggleSwitch
} from '@renderer/components/ui'
import { cn } from '@renderer/lib/cn'

type AudioFormat = AudioExtractRequest['format']

interface QueueItem {
  id: string
  filePath: string
  fileName: string
  probe: VideoProbeInfo | null
  trackIndex: number
  status: 'probing' | 'ready' | 'running' | 'done' | 'error'
  progress: number
  outputPath?: string
  outputSize?: number
  error?: string
}

const MEDIA_EXTS = [
  'mp4', 'mkv', 'mov', 'webm', 'avi', 'flv', 'm4v', 'ts',
  'mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'wma'
]

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '--:--'
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

export default function AudioExtractorPlugin() {
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [previewUrl, setPreviewUrl] = useState<{ title: string; url: string } | null>(null)

  // Extraction Settings
  const [format, setFormat] = useState<AudioFormat>('mp3')
  const [bitrate, setBitrate] = useState<'128' | '192' | '320'>('192')
  const [sampleRate, setSampleRate] = useState<'0' | '44100' | '48000' | '16000'>('0')
  const [channels, setChannels] = useState<'0' | '2' | '1'>('0')
  const [normalize, setNormalize] = useState(false)
  const [trimSilence, setTrimSilence] = useState(false)
  const [fadeSeconds, setFadeSeconds] = useState<'0' | '0.5' | '1.5' | '3'>('0')
  const [startSec, setStartSec] = useState('')
  const [endSec, setEndSec] = useState('')
  const [outputDir, setOutputDir] = useState('')

  // Run state
  const [batchRunning, setBatchRunning] = useState(false)
  const [dragActive, setDragActive] = useState(false)
  const activeRunIdRef = useRef<string | null>(null)
  const activeItemIdRef = useRef<string | null>(null)
  const stopBatchRef = useRef(false)
  const dragDepthRef = useRef(0)

  useEffect(() => {
    const off = window.toolbox.media.onProgress((ev) => {
      if (ev.runId === activeRunIdRef.current && activeItemIdRef.current) {
        const targetId = activeItemIdRef.current
        setQueue((prev) =>
          prev.map((item) => (item.id === targetId ? { ...item, progress: ev.percent } : item))
        )
      }
    })
    return off
  }, [])

  const addFilePaths = useCallback(async (paths: string[]) => {
    const unique = paths.filter((p) => p.trim().length > 0)
    if (unique.length === 0) return

    const newItems: QueueItem[] = unique.map((fp) => {
      const norm = fp.replace(/\\/g, '/')
      const fileName = norm.slice(norm.lastIndexOf('/') + 1)
      return {
        id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        filePath: fp,
        fileName,
        probe: null,
        trackIndex: 0,
        status: 'probing',
        progress: 0
      }
    })

    setQueue((prev) => [...prev, ...newItems])
    setSelectedId((prev) => prev || newItems[0].id)

    for (const item of newItems) {
      const info = await window.toolbox.media.probeVideo(item.filePath)
      setQueue((prev) =>
        prev.map((curr) => {
          if (curr.id !== item.id) return curr
          if (!info.available) {
            return { ...curr, probe: info, status: 'error', error: info.error || '无法解析媒体信息' }
          }
          if (info.audioTracks.length === 0) {
            return { ...curr, probe: info, status: 'error', error: '该文件不包含音频轨道' }
          }
          return { ...curr, probe: info, status: 'ready' }
        })
      )
    }
  }, [])

  const handlePickFiles = async () => {
    const picked = await window.toolbox.app.pickPath({
      title: '选择视频或音频文件',
      mode: 'file',
      filters: [{ name: '音视频文件', extensions: MEDIA_EXTS }]
    })
    if (picked) {
      await addFilePaths([picked])
    }
  }

  const handlePickOutputDir = async () => {
    const dir = await window.toolbox.app.pickPath({
      title: '选择批量导出目录',
      mode: 'directory'
    })
    if (dir) setOutputDir(dir)
  }

  const applyPreset = (preset: 'copy' | 'mp3_320' | 'whisper' | 'podcast') => {
    if (preset === 'copy') {
      setFormat('copy')
      setSampleRate('0')
      setChannels('0')
      setNormalize(false)
      setTrimSilence(false)
      setFadeSeconds('0')
    } else if (preset === 'mp3_320') {
      setFormat('mp3')
      setBitrate('320')
      setSampleRate('0')
      setChannels('0')
      setNormalize(false)
      setTrimSilence(false)
    } else if (preset === 'whisper') {
      setFormat('wav')
      setSampleRate('16000')
      setChannels('1')
      setNormalize(false)
      setTrimSilence(false)
      setFadeSeconds('0')
    } else if (preset === 'podcast') {
      setFormat('mp3')
      setBitrate('192')
      setSampleRate('48000')
      setChannels('2')
      setNormalize(true)
      setTrimSilence(true)
      setFadeSeconds('0.5')
    }
  }

  const runSingleExtract = async (item: QueueItem, silent: boolean) => {
    const runId = `aud_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`
    activeRunIdRef.current = runId
    activeItemIdRef.current = item.id

    setQueue((prev) =>
      prev.map((q) =>
        q.id === item.id ? { ...q, status: 'running', progress: 0, error: undefined } : q
      )
    )

    const parsedStart = startSec.trim() ? Number(startSec) : undefined
    const parsedEnd = endSec.trim() ? Number(endSec) : undefined

    const res = await window.toolbox.media.extractAudio({
      runId,
      filePath: item.filePath,
      outputDir: outputDir || undefined,
      silent,
      trackIndex: item.trackIndex,
      format,
      bitrateKbps: Number(bitrate),
      sampleRate: Number(sampleRate),
      channels: Number(channels),
      startTime: Number.isFinite(parsedStart) ? parsedStart : undefined,
      endTime: Number.isFinite(parsedEnd) ? parsedEnd : undefined,
      normalize,
      trimSilence,
      fadeSeconds: Number(fadeSeconds)
    })

    setQueue((prev) =>
      prev.map((q) => {
        if (q.id !== item.id) return q
        if (res.ok && res.outputPath) {
          return {
            ...q,
            status: 'done',
            progress: 100,
            outputPath: res.outputPath,
            outputSize: res.sizeBytes
          }
        }
        if (res.canceled) {
          return { ...q, status: 'ready', progress: 0 }
        }
        return {
          ...q,
          status: 'error',
          error: res.cancelled ? '已中止' : res.error || '提取失败'
        }
      })
    )

    if (res.ok && res.outputPath) {
      setPreviewUrl({
        title: `${item.fileName} · 提取成品`,
        url: `toolbox-media://local?path=${encodeURIComponent(res.outputPath)}&t=${Date.now()}`
      })
    }

    activeRunIdRef.current = null
    activeItemIdRef.current = null
  }

  const handleRunBatch = async () => {
    const runnable = queue.filter((q) => q.status === 'ready' || q.status === 'done' || q.status === 'error')
    const valid = runnable.filter((q) => (q.probe?.audioTracks.length ?? 0) > 0)
    if (valid.length === 0) return

    setBatchRunning(true)
    stopBatchRef.current = false
    const isSingle = valid.length === 1 && !outputDir

    try {
      for (const item of valid) {
        if (stopBatchRef.current) break
        await runSingleExtract(item, !isSingle)
      }
    } finally {
      setBatchRunning(false)
    }
  }

  const handleCancelBatch = async () => {
    stopBatchRef.current = true
    if (activeRunIdRef.current) {
      await window.toolbox.media.cancelJob(activeRunIdRef.current)
    }
  }

  const selectedItem = useMemo(
    () => queue.find((q) => q.id === selectedId) ?? null,
    [queue, selectedId]
  )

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
    if (dragDepthRef.current === 0) setDragActive(false)
  }
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current = 0
    setDragActive(false)
    const files = Array.from(e.dataTransfer.files ?? [])
    const paths = files.map((f) => window.toolbox.app.getFilePath(f)).filter(Boolean)
    if (paths.length > 0) {
      addFilePaths(paths)
    }
  }

  const isCopyMode = format === 'copy'

  return (
    <div
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className="relative flex h-full min-h-0 flex-col"
    >
      {dragActive && (
        <div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center rounded-xl border-2 border-dashed border-[var(--text-1)] bg-[var(--canvas-bg)]/85 backdrop-blur-xs">
          <div className="flex flex-col items-center gap-2">
            <Upload className="h-6 w-6 text-[var(--text-1)]" />
            <span className="text-sm font-semibold">松开添加到音频提取队列（支持批量多文件）</span>
          </div>
        </div>
      )}

      <SplitPane
        direction="horizontal"
        initialRatio={0.58}
        minFirstPx={340}
        minSecondPx={310}
        first={
          <Card className="flex h-full min-h-0 flex-col overflow-hidden">
            <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4">
              <div className="flex items-baseline gap-2">
                <span className="text-[13px] font-semibold">待处理队列</span>
                <span className="font-mono text-[11px] tabular-nums text-[var(--text-3)]">
                  {queue.length} 个文件
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {queue.length > 0 && (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      setQueue([])
                      setSelectedId(null)
                      setPreviewUrl(null)
                    }}
                    disabled={batchRunning}
                  >
                    清空
                  </Button>
                )}
                <Button size="xs" variant="secondary" onClick={handlePickFiles}>
                  <Plus className="h-3 w-3" />
                  添加文件
                </Button>
              </div>
            </div>

            {/* Queue Items or Empty Drop Zone */}
            <div className="flex-1 overflow-y-auto p-3.5">
              {queue.length === 0 ? (
                <div
                  onClick={handlePickFiles}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') handlePickFiles()
                  }}
                  className="flex h-full min-h-[260px] flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--code-bg)] px-6 text-center transition-colors hover:border-[var(--border-focus)] cursor-pointer"
                >
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-2)]">
                    <AudioLines className="h-5 w-5" strokeWidth={1.6} />
                  </div>
                  <div className="mt-4 text-sm font-semibold text-[var(--text-1)]">
                    拖拽一个或多个视频 / 音频文件到此
                  </div>
                  <p className="mt-1 max-w-xs text-xs text-[var(--text-3)]">
                    支持批量无损分离音轨、多音轨选择，以及一键转为 Whisper 16kHz 单声道 WAV 或播客标准 MP3。
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {queue.map((item) => {
                    const selected = item.id === selectedId
                    const tracks = item.probe?.audioTracks ?? []
                    const currTrack = tracks[item.trackIndex] ?? tracks[0]

                    return (
                      <div
                        key={item.id}
                        onClick={() => setSelectedId(item.id)}
                        className={cn(
                          'rounded-xl border p-3 transition-colors cursor-pointer',
                          selected
                            ? 'border-[var(--text-1)] bg-[var(--surface-2)]'
                            : 'border-[var(--border-hairline)] bg-[var(--code-bg)] hover:border-[var(--border-strong)]'
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-1)] text-[var(--text-2)]">
                              <Music className="h-4 w-4" strokeWidth={1.6} />
                            </div>
                            <div className="min-w-0">
                              <div className="truncate text-xs font-semibold text-[var(--text-1)]">
                                {item.fileName}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[10.5px] tabular-nums text-[var(--text-3)]">
                                <span>{formatDuration(item.probe?.durationSeconds ?? 0)}</span>
                                {currTrack && (
                                  <>
                                    <span>·</span>
                                    <span>
                                      {currTrack.codec} ·{' '}
                                      {currTrack.sampleRate
                                        ? `${(currTrack.sampleRate / 1000).toFixed(1)}kHz`
                                        : ''}{' '}
                                      · {currTrack.channelLayout}
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {item.status === 'done' && item.outputPath && (
                              <>
                                <Button
                                  size="xs"
                                  variant="secondary"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    setPreviewUrl({
                                      title: `${item.fileName} · 成品试听`,
                                      url: `toolbox-media://local?path=${encodeURIComponent(item.outputPath!)}&t=${Date.now()}`
                                    })
                                  }}
                                >
                                  <Play className="h-3 w-3 fill-current" />
                                  试听
                                </Button>
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    window.toolbox.app.showInFolder(item.outputPath!)
                                  }}
                                >
                                  定位
                                </Button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                setQueue((prev) => prev.filter((q) => q.id !== item.id))
                                if (selectedId === item.id) setSelectedId(null)
                              }}
                              disabled={batchRunning}
                              className="rounded p-1 text-[var(--text-3)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)] cursor-pointer disabled:opacity-40"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        {/* Multi-track selector if >1 audio track */}
                        {tracks.length > 1 && (
                          <div
                            className="mt-2.5 flex items-center gap-2 border-t border-[var(--border-hairline)] pt-2"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <span className="text-[11px] text-[var(--text-3)]">音轨:</span>
                            <DropdownSelect
                              value={String(item.trackIndex)}
                              onChange={(val) =>
                                setQueue((prev) =>
                                  prev.map((q) =>
                                    q.id === item.id ? { ...q, trackIndex: Number(val) } : q
                                  )
                                )
                              }
                              options={tracks.map((tr) => ({
                                value: String(tr.index),
                                label: `#${tr.index + 1} ${tr.codec} (${tr.channelLayout})${tr.language ? ` · ${tr.language}` : ''}`
                              }))}
                            />
                          </div>
                        )}

                        {/* Status / Progress line */}
                        {item.status === 'running' && (
                          <div className="mt-2.5 space-y-1">
                            <div className="flex justify-between font-mono text-[10.5px] tabular-nums text-[var(--text-2)]">
                              <span>正在提取...</span>
                              <span>{item.progress}%</span>
                            </div>
                            <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--surface-3)]">
                              <div
                                className="h-full rounded-full bg-[var(--text-1)] transition-all duration-150"
                                style={{ width: `${Math.max(5, item.progress)}%` }}
                              />
                            </div>
                          </div>
                        )}

                        {item.status === 'done' && (
                          <div className="mt-2 flex items-center gap-1.5 font-mono text-[10.5px] text-emerald-500">
                            <Check className="h-3 w-3" />
                            <span>
                              提取完成 · {formatBytes(item.outputSize ?? 0)}
                            </span>
                          </div>
                        )}

                        {item.status === 'error' && (
                          <div className="mt-2 font-mono text-[11px] text-red-500 dark:text-red-400">
                            {item.error}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {/* Built-in Audio Preview Footer */}
            {previewUrl && (
              <div className="shrink-0 space-y-1.5 border-t border-[var(--border-hairline)] bg-[var(--surface-1)] px-4 py-2.5">
                <div className="flex items-center justify-between text-[11px] text-[var(--text-2)]">
                  <span className="truncate font-medium">{previewUrl.title}</span>
                  <button
                    type="button"
                    onClick={() => setPreviewUrl(null)}
                    className="text-[var(--text-3)] hover:text-[var(--text-1)] cursor-pointer"
                  >
                    收起
                  </button>
                </div>
                <audio key={previewUrl.url} src={previewUrl.url} controls autoPlay className="h-8 w-full" />
              </div>
            )}
          </Card>
        }
        second={
          <Card className="flex h-full min-h-0 flex-col overflow-hidden">
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-4">
              <span className="text-[13px] font-semibold">提取参数与预设</span>
              {selectedItem && (
                <span className="max-w-[140px] truncate font-mono text-[10.5px] text-[var(--text-3)]">
                  {selectedItem.fileName}
                </span>
              )}
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-4">
              {/* Quick Smart Presets */}
              <div className="space-y-1.5">
                <label className="block font-mono text-[10.5px] uppercase tracking-wider text-[var(--text-3)]">
                  快捷场景预设
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  <Button size="xs" variant="secondary" onClick={() => applyPreset('copy')}>
                    极速无损直出
                  </Button>
                  <Button size="xs" variant="secondary" onClick={() => applyPreset('mp3_320')}>
                    高清 MP3 320k
                  </Button>
                  <Button size="xs" variant="secondary" onClick={() => applyPreset('whisper')}>
                    Whisper 16k WAV
                  </Button>
                  <Button size="xs" variant="secondary" onClick={() => applyPreset('podcast')}>
                    播客响度优化
                  </Button>
                </div>
              </div>

              {/* Output Format */}
              <div className="space-y-1.5 border-t border-[var(--border-hairline)] pt-3.5">
                <label className="block text-xs font-medium text-[var(--text-2)]">输出格式</label>
                <DropdownSelect<AudioFormat>
                  className="w-full"
                  value={format}
                  onChange={setFormat}
                  options={[
                    { value: 'copy', label: '无损直出 (Stream Copy)', hint: '0 损极速' },
                    { value: 'mp3', label: 'MP3 (通用兼容)' },
                    { value: 'wav', label: 'WAV (无损 PCM)', hint: '剪辑/ASR' },
                    { value: 'flac', label: 'FLAC (无损压缩)' },
                    { value: 'm4a', label: 'M4A (AAC)' },
                    { value: 'ogg', label: 'OGG (Opus 极小体积)' }
                  ]}
                />
              </div>

              {!isCopyMode && (
                <>
                  {(format === 'mp3' || format === 'm4a' || format === 'ogg') && (
                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-[var(--text-2)]">
                        比特率
                      </label>
                      <SegmentedControl<'128' | '192' | '320'>
                        className="w-full justify-between"
                        value={bitrate}
                        onChange={setBitrate}
                        options={[
                          { value: '128', label: '128k' },
                          { value: '192', label: '192k' },
                          { value: '320', label: '320k' }
                        ]}
                      />
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-[var(--text-2)]">
                        采样率
                      </label>
                      <DropdownSelect<'0' | '44100' | '48000' | '16000'>
                        className="w-full"
                        value={sampleRate}
                        onChange={setSampleRate}
                        options={[
                          { value: '0', label: '保持原始' },
                          { value: '48000', label: '48 kHz' },
                          { value: '44100', label: '44.1 kHz' },
                          { value: '16000', label: '16 kHz (ASR)' }
                        ]}
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-[var(--text-2)]">声道</label>
                      <DropdownSelect<'0' | '2' | '1'>
                        className="w-full"
                        value={channels}
                        onChange={setChannels}
                        options={[
                          { value: '0', label: '保持原始' },
                          { value: '2', label: '立体声 (2ch)' },
                          { value: '1', label: '单声道 (Mono)' }
                        ]}
                      />
                    </div>
                  </div>

                  {/* Audio Enhancement Filters */}
                  <div className="space-y-1.5">
                    <ToggleSwitch
                      checked={normalize}
                      onChange={setNormalize}
                      label="响度标准化 (-14 LUFS 播客标准)"
                    />
                    <ToggleSwitch
                      checked={trimSilence}
                      onChange={setTrimSilence}
                      label="自动裁除首尾静音"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[var(--text-2)]">
                      首尾淡入淡出
                    </label>
                    <SegmentedControl<'0' | '0.5' | '1.5' | '3'>
                      className="w-full justify-between"
                      value={fadeSeconds}
                      onChange={setFadeSeconds}
                      options={[
                        { value: '0', label: '关闭' },
                        { value: '0.5', label: '0.5s' },
                        { value: '1.5', label: '1.5s' },
                        { value: '3', label: '3s' }
                      ]}
                    />
                  </div>
                </>
              )}

              {/* Optional Time Trim */}
              <div className="space-y-1.5 border-t border-[var(--border-hairline)] pt-3.5">
                <label className="block text-xs font-medium text-[var(--text-2)]">
                  可选时间区间截取（秒，留空提取全片）
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <Input
                    type="number"
                    min={0}
                    step={0.5}
                    value={startSec}
                    onChange={(e) => setStartSec(e.target.value)}
                    placeholder="起始秒 (如 10)"
                    className="font-mono text-xs tabular-nums"
                  />
                  <Input
                    type="number"
                    min={0}
                    step={0.5}
                    value={endSec}
                    onChange={(e) => setEndSec(e.target.value)}
                    placeholder="结束秒 (如 60)"
                    className="font-mono text-xs tabular-nums"
                  />
                </div>
              </div>

              {/* Output Directory */}
              <div className="space-y-1.5 border-t border-[var(--border-hairline)] pt-3.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[var(--text-2)]">批量输出目录（可选）</span>
                  {outputDir && (
                    <button
                      type="button"
                      onClick={() => setOutputDir('')}
                      className="text-[11px] text-[var(--text-3)] hover:text-[var(--text-1)] cursor-pointer"
                    >
                      重置默认
                    </button>
                  )}
                </div>
                <div className="flex gap-2">
                  <Input
                    value={outputDir}
                    onChange={(e) => setOutputDir(e.target.value)}
                    placeholder="留空：单文件弹窗另存，多文件存至原目录"
                    className="font-mono text-xs"
                  />
                  <Button size="sm" variant="secondary" onClick={handlePickOutputDir}>
                    <FolderOpen className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            </div>

            {/* Bottom Primary CTA */}
            <div className="shrink-0 border-t border-[var(--border-hairline)] bg-[var(--code-bg)] p-4">
              {batchRunning ? (
                <Button variant="danger" className="w-full" onClick={handleCancelBatch}>
                  <Square className="h-3.5 w-3.5 fill-current" />
                  中止提取任务
                </Button>
              ) : (
                <Button
                  variant="primary"
                  className="w-full"
                  onClick={handleRunBatch}
                  disabled={queue.filter((q) => (q.probe?.audioTracks.length ?? 0) > 0).length === 0}
                >
                  <AudioLines className="h-3.5 w-3.5" />
                  {queue.length > 1
                    ? `批量提取全部 (${queue.filter((q) => (q.probe?.audioTracks.length ?? 0) > 0).length} 个文件)`
                    : '开始提取音频'}
                </Button>
              )}
            </div>
          </Card>
        }
      />
    </div>
  )
}
