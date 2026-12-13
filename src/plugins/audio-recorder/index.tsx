import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  Circle,
  Download,
  Mic,
  Pause,
  Play,
  RefreshCw,
  Square,
  Trash2
} from 'lucide-react'
import { SplitPane } from '@renderer/components/SplitPane'
import type { BuiltinPluginComponentProps } from '@renderer/lib/plugin-registry'
import {
  Button,
  Card,
  DropdownSelect,
  SegmentedControl,
  ToggleSwitch
} from '@renderer/components/ui'
import { cn } from '@renderer/lib/cn'

type InputMode = 'mic' | 'system' | 'both'
type VisualMode = 'bars' | 'wave'
type AudioFormat = 'wav' | 'mp3' | 'm4a' | 'flac' | 'ogg'

interface AudioTake {
  id: string
  name: string
  sourceLabel: string
  createdAt: string
  durationSec: number
  sizeBytes: number
  blob: Blob
  url: string
}

function formatClock(sec: number): string {
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  const t = Math.floor((sec % 1) * 10)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${t}`
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

export default function AudioRecorderPlugin({ actionTrigger }: BuiltinPluginComponentProps) {
  const [inputMode, setInputMode] = useState<InputMode>('mic')
  const [visualMode, setVisualMode] = useState<VisualMode>('bars')
  const [mics, setMics] = useState<{ deviceId: string; label: string }[]>([])
  const [selectedMicId, setSelectedMicId] = useState('')

  // Input DSP toggles
  const [noiseSuppression, setNoiseSuppression] = useState(true)
  const [echoCancellation, setEchoCancellation] = useState(true)
  const [autoGain, setAutoGain] = useState(true)

  // Live state
  const [status, setStatus] = useState<'idle' | 'recording' | 'paused'>('idle')
  const [elapsedSec, setElapsedSec] = useState(0)
  const [peakDb, setPeakDb] = useState(-60)

  // Takes & Export
  const [takes, setTakes] = useState<AudioTake[]>([])
  const [selectedTakeId, setSelectedTakeId] = useState<string | null>(null)
  const [format, setFormat] = useState<AudioFormat>('wav')
  const [bitrate, setBitrate] = useState<'128' | '192' | '320'>('192')
  const [normalize, setNormalize] = useState(false)
  const [trimSilence, setTrimSilence] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [progress, setProgress] = useState(0)
  const [feedback, setFeedback] = useState<{
    kind: 'ok' | 'err'
    text: string
    filePath?: string
  } | null>(null)

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const streamsRef = useRef<MediaStream[]>([])
  const audioCtxRef = useRef<AudioContext | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const rafRef = useRef<number | null>(null)
  const timerRef = useRef<number | null>(null)
  const elapsedRef = useRef(0)
  const visualModeRef = useRef<VisualMode>(visualMode)
  const exportRunIdRef = useRef<string | null>(null)

  visualModeRef.current = visualMode

  const refreshMics = useCallback(async () => {
    try {
      const list = await navigator.mediaDevices.enumerateDevices()
      const inputs = list
        .filter((d) => d.kind === 'audioinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `麦克风设备 ${idx + 1}`
        }))
      setMics(inputs)
      setSelectedMicId((prev) => prev || inputs[0]?.deviceId || '')
    } catch {
      // Ignore before permission
    }
  }, [])

  const drawIdleCanvas = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const dpr = window.devicePixelRatio || 1
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    if (w <= 0 || h <= 0) return
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr
      canvas.height = h * dpr
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)

    // Quiet center guide line
    ctx.strokeStyle = 'rgba(161, 161, 170, 0.18)'
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(0, h / 2)
    ctx.lineTo(w, h / 2)
    ctx.stroke()
  }, [])

  const cleanupAudio = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    if (timerRef.current) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
    streamsRef.current.forEach((s) => s.getTracks().forEach((t) => t.stop()))
    streamsRef.current = []
    analyserRef.current = null
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => undefined)
      audioCtxRef.current = null
    }
    setPeakDb(-60)
    drawIdleCanvas()
  }, [drawIdleCanvas])

  useEffect(() => {
    refreshMics()
    drawIdleCanvas()
    const off = window.toolbox.media.onProgress((ev) => {
      if (ev.runId === exportRunIdRef.current) {
        setProgress(ev.percent)
      }
    })
    return () => {
      off()
      cleanupAudio()
    }
  }, [refreshMics, drawIdleCanvas, cleanupAudio])

  const startVisualizerLoop = () => {
    const draw = () => {
      const canvas = canvasRef.current
      const analyser = analyserRef.current
      if (!canvas || !analyser) return
      const ctx = canvas.getContext('2d')
      if (!ctx) return

      const dpr = window.devicePixelRatio || 1
      const w = canvas.clientWidth
      const h = canvas.clientHeight
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr
        canvas.height = h * dpr
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)

      const timeData = new Float32Array(analyser.fftSize)
      analyser.getFloatTimeDomainData(timeData)
      let peak = 0
      for (let i = 0; i < timeData.length; i++) {
        const abs = Math.abs(timeData[i])
        if (abs > peak) peak = abs
      }
      const db = peak > 0.0001 ? Math.max(-60, Math.round(20 * Math.log10(peak) * 10) / 10) : -60
      setPeakDb(db)

      const isDark = document.documentElement.classList.contains('dark')
      const primaryColor = isDark ? '#f4f4f6' : '#18181b'
      const mutedColor = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(9,9,11,0.1)'

      // Subtle center rail
      ctx.strokeStyle = mutedColor
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(0, h / 2)
      ctx.lineTo(w, h / 2)
      ctx.stroke()

      if (visualModeRef.current === 'bars') {
        const freq = new Uint8Array(analyser.frequencyBinCount)
        analyser.getByteFrequencyData(freq)
        const barCount = Math.min(64, Math.floor(w / 9))
        const step = Math.max(1, Math.floor(freq.length / barCount))
        const barWidth = Math.max(3, (w - barCount * 3) / barCount)

        ctx.fillStyle = primaryColor
        for (let i = 0; i < barCount; i++) {
          const val = freq[i * step] / 255
          const barH = Math.max(3, val * (h - 24))
          const x = i * (barWidth + 3) + 2
          const y = (h - barH) / 2
          ctx.globalAlpha = 0.25 + val * 0.75
          ctx.beginPath()
          ctx.roundRect(x, y, barWidth, barH, 2)
          ctx.fill()
        }
        ctx.globalAlpha = 1
      } else {
        ctx.strokeStyle = primaryColor
        ctx.lineWidth = 1.75
        ctx.beginPath()
        const sliceW = w / timeData.length
        for (let i = 0; i < timeData.length; i++) {
          const x = i * sliceW
          const y = h / 2 + timeData[i] * (h * 0.44)
          if (i === 0) ctx.moveTo(x, y)
          else ctx.lineTo(x, y)
        }
        ctx.stroke()
      }

      rafRef.current = requestAnimationFrame(draw)
    }

    rafRef.current = requestAnimationFrame(draw)
  }

  const handleStartRecording = async () => {
    setFeedback(null)
    try {
      const ctx = new AudioContext()
      audioCtxRef.current = ctx
      const dest = ctx.createMediaStreamDestination()
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 1024
      analyser.smoothingTimeConstant = 0.78
      analyserRef.current = analyser

      let trackCount = 0

      if (inputMode === 'mic' || inputMode === 'both') {
        const micStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            deviceId: selectedMicId ? { exact: selectedMicId } : undefined,
            noiseSuppression,
            echoCancellation,
            autoGainControl: autoGain
          },
          video: false
        })
        streamsRef.current.push(micStream)
        const micNode = ctx.createMediaStreamSource(micStream)
        micNode.connect(dest)
        micNode.connect(analyser)
        trackCount += micStream.getAudioTracks().length
        refreshMics()
      }

      if (inputMode === 'system' || inputMode === 'both') {
        const sources = await window.toolbox.media.listDesktopSources()
        const screen = sources.find((s) => s.kind === 'screen') ?? sources[0]
        if (!screen) throw new Error('未找到可用于内录的桌面音频源')
        await window.toolbox.media.selectCaptureSource({
          sourceId: screen.id,
          includeSystemAudio: true
        })
        const sysStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: true
        })
        // Immediately drop the video track; only the system audio is needed.
        sysStream.getVideoTracks().forEach((t) => t.stop())
        streamsRef.current.push(sysStream)

        const sysAudio = sysStream.getAudioTracks().filter((track) => track.readyState === 'live')
        if (sysAudio.length === 0) {
          throw new Error('未能获取系统声音，请检查系统音频录制权限')
        }
        const sysNode = ctx.createMediaStreamSource(new MediaStream(sysAudio))
        sysNode.connect(dest)
        sysNode.connect(analyser)
        trackCount += sysAudio.length
      }

      if (trackCount === 0) {
        throw new Error('没有可用的音频输入源')
      }

      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm'

      const recorder = new MediaRecorder(dest.stream, {
        mimeType,
        audioBitsPerSecond: 192000
      })

      chunksRef.current = []
      elapsedRef.current = 0
      setElapsedSec(0)

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data)
      }

      const modeLabel =
        inputMode === 'mic' ? '麦克风' : inputMode === 'system' ? '系统内录' : '双轨混音'

      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: mimeType })
        const url = URL.createObjectURL(blob)
        const now = new Date()
        const tag = `${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`
        const take: AudioTake = {
          id: `take_${Date.now()}`,
          name: `录音_${tag}`,
          sourceLabel: modeLabel,
          createdAt: now.toLocaleTimeString('zh-CN', { hour12: false }),
          durationSec: elapsedRef.current,
          sizeBytes: blob.size,
          blob,
          url
        }
        setTakes((prev) => [take, ...prev])
        setSelectedTakeId(take.id)
        setStatus('idle')
        cleanupAudio()
      }

      recorderRef.current = recorder
      recorder.start(250)
      setStatus('recording')
      startVisualizerLoop()

      timerRef.current = window.setInterval(() => {
        if (recorderRef.current?.state === 'recording') {
          elapsedRef.current += 0.1
          setElapsedSec(elapsedRef.current)
        }
      }, 100)
    } catch (err) {
      cleanupAudio()
      setStatus('idle')
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : '启动录音失败'
      })
    }
  }

  const handlePauseResume = () => {
    const rec = recorderRef.current
    if (!rec) return
    if (rec.state === 'recording') {
      rec.pause()
      setStatus('paused')
    } else if (rec.state === 'paused') {
      rec.resume()
      setStatus('recording')
    }
  }

  const handleStop = () => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop()
    }
  }

  const lastActionSeqRef = useRef(0)
  const actionHandlerRef = useRef<(actionId: string) => void>(() => undefined)
  actionHandlerRef.current = (actionId: string) => {
    if (actionId === 'toggle-recording') {
      if (status !== 'idle') handleStop()
      else void handleStartRecording()
    } else if (actionId === 'toggle-pause') {
      handlePauseResume()
    }
  }

  useEffect(() => {
    if (!actionTrigger || actionTrigger.seq === lastActionSeqRef.current) return
    lastActionSeqRef.current = actionTrigger.seq
    actionHandlerRef.current(actionTrigger.actionId)
  }, [actionTrigger])

  const activeTake = useMemo(
    () => takes.find((t) => t.id === selectedTakeId) ?? null,
    [takes, selectedTakeId]
  )

  const handleExportTake = async () => {
    if (!activeTake) return
    const runId = `aud_exp_${Date.now()}`
    exportRunIdRef.current = runId
    setExporting(true)
    setProgress(0)
    setFeedback(null)

    try {
      const buf = await activeTake.blob.arrayBuffer()
      const res = await window.toolbox.media.transcodeRecording({
        runId,
        data: new Uint8Array(buf),
        inputExt: 'webm',
        outputFormat: format,
        defaultName: activeTake.name,
        bitrateKbps: Number(bitrate),
        normalize,
        trimSilence
      })
      if (res.ok && res.filePath) {
        setFeedback({
          kind: 'ok',
          text: `已导出 ${format.toUpperCase()} (${formatBytes(res.sizeBytes ?? 0)})`,
          filePath: res.filePath
        })
      } else if (!res.canceled) {
        setFeedback({ kind: 'err', text: res.error || '导出失败' })
      }
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : '导出失败' })
    } finally {
      setExporting(false)
      exportRunIdRef.current = null
    }
  }

  const meterPct = Math.max(0, Math.min(100, Math.round(((peakDb + 60) / 60) * 100)))

  return (
    <div className="h-full min-h-0">
      <SplitPane
        direction="horizontal"
        initialRatio={0.6}
        minFirstPx={340}
        minSecondPx={290}
        first={
          <Card className="flex h-full min-h-0 flex-col overflow-hidden">
            {/* Visualizer Header */}
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-4">
              <div className="flex items-center gap-2.5">
                <span
                  className={cn(
                    'h-2 w-2 rounded-full',
                    status === 'recording'
                      ? 'animate-pulse bg-red-500'
                      : status === 'paused'
                        ? 'bg-amber-500'
                        : 'bg-[var(--text-3)]'
                  )}
                />
                <span className="font-mono text-xs font-medium text-[var(--text-2)]">
                  {status === 'recording' ? 'LIVE INPUT' : status === 'paused' ? 'PAUSED' : 'STANDBY'}
                </span>
              </div>

              <SegmentedControl<VisualMode>
                value={visualMode}
                onChange={setVisualMode}
                options={[
                  { value: 'bars', label: '频谱' },
                  { value: 'wave', label: '波形' }
                ]}
              />
            </div>

            {/* Real-time 60fps Audio Canvas + Transport */}
            <div className="flex shrink-0 flex-col border-b border-[var(--border-hairline)] bg-[var(--code-bg)] px-5 py-5">
              <div className="relative h-44 w-full">
                <canvas ref={canvasRef} className="h-full w-full" />
              </div>

              {/* Peak dB Meter */}
              <div className="mt-3 flex items-center gap-3">
                <span className="w-12 font-mono text-[10.5px] uppercase text-[var(--text-3)]">
                  PEAK
                </span>
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-3)]">
                  <div
                    className={cn(
                      'h-full rounded-full transition-all duration-75',
                      peakDb > -2
                        ? 'bg-red-500'
                        : peakDb > -8
                          ? 'bg-amber-500'
                          : 'bg-[var(--text-1)]'
                    )}
                    style={{ width: `${meterPct}%` }}
                  />
                </div>
                <span className="w-16 text-right font-mono text-[11px] tabular-nums text-[var(--text-2)]">
                  {peakDb <= -59 ? '-∞ dB' : `${peakDb.toFixed(1)} dB`}
                </span>
              </div>

              {/* Clock & Record Buttons */}
              <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
                <div className="font-mono text-3xl font-semibold tracking-tight tabular-nums text-[var(--text-1)]">
                  {formatClock(elapsedSec)}
                </div>

                <div className="flex items-center gap-2">
                  {status === 'idle' ? (
                    <Button variant="primary" onClick={handleStartRecording}>
                      <Circle className="h-3.5 w-3.5 fill-red-500 text-red-500" />
                      开始录音
                    </Button>
                  ) : (
                    <>
                      <Button variant="secondary" onClick={handlePauseResume}>
                        {status === 'recording' ? (
                          <>
                            <Pause className="h-3.5 w-3.5" />
                            暂停
                          </>
                        ) : (
                          <>
                            <Play className="h-3.5 w-3.5 fill-current" />
                            继续
                          </>
                        )}
                      </Button>
                      <Button variant="danger" onClick={handleStop}>
                        <Square className="h-3.5 w-3.5 fill-current" />
                        停止并保存片段
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Recorded Takes List */}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-4">
                <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-3)]">
                  录音片段 ({takes.length})
                </span>
                {takes.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      takes.forEach((t) => URL.revokeObjectURL(t.url))
                      setTakes([])
                      setSelectedTakeId(null)
                    }}
                    className="text-[11px] text-[var(--text-3)] hover:text-[var(--text-1)] cursor-pointer"
                  >
                    清空全部
                  </button>
                )}
              </div>

              <div className="flex-1 space-y-2 overflow-y-auto p-3.5">
                {takes.length === 0 ? (
                  <div className="flex h-full min-h-[120px] items-center justify-center text-xs text-[var(--text-3)]">
                    点击“开始录音”后，录制的音频片段将在此试听与管理
                  </div>
                ) : (
                  takes.map((take) => {
                    const selected = take.id === selectedTakeId
                    return (
                      <div
                        key={take.id}
                        onClick={() => setSelectedTakeId(take.id)}
                        className={cn(
                          'space-y-2 rounded-xl border p-3 transition-colors cursor-pointer',
                          selected
                            ? 'border-[var(--text-1)] bg-[var(--surface-2)]'
                            : 'border-[var(--border-hairline)] bg-[var(--code-bg)] hover:border-[var(--border-strong)]'
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="truncate text-xs font-semibold text-[var(--text-1)]">
                              {take.name}
                            </span>
                            <span className="rounded border border-[var(--border-hairline)] bg-[var(--surface-1)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-3)]">
                              {take.sourceLabel}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <span className="font-mono text-[11px] tabular-nums text-[var(--text-3)]">
                              {formatClock(take.durationSec)} · {formatBytes(take.sizeBytes)}
                            </span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                URL.revokeObjectURL(take.url)
                                setTakes((prev) => prev.filter((t) => t.id !== take.id))
                                if (selectedTakeId === take.id) setSelectedTakeId(null)
                              }}
                              className="rounded p-1 text-[var(--text-3)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)] cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                        <audio src={take.url} controls className="h-8 w-full" />
                      </div>
                    )
                  })
                )}
              </div>
            </div>
          </Card>
        }
        second={
          <Card className="flex h-full min-h-0 flex-col overflow-hidden">
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-4">
              <span className="text-[13px] font-semibold">采集与后期导出</span>
              <Button size="xs" variant="ghost" onClick={refreshMics} title="刷新音频设备">
                <RefreshCw className="h-3 w-3" />
              </Button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-4">
              {/* Input Source */}
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[var(--text-2)]">录制声源</label>
                <SegmentedControl<InputMode>
                  className="w-full justify-between"
                  value={inputMode}
                  onChange={setInputMode}
                  options={[
                    { value: 'mic', label: '麦克风' },
                    { value: 'system', label: '系统内录' },
                    { value: 'both', label: '双轨混音' }
                  ]}
                />
              </div>

              {(inputMode === 'mic' || inputMode === 'both') && (
                <div className="space-y-2">
                  <label className="block text-xs font-medium text-[var(--text-2)]">
                    麦克风设备
                  </label>
                  <div className="flex items-center gap-2">
                    <Mic className="h-3.5 w-3.5 shrink-0 text-[var(--text-3)]" />
                    <DropdownSelect
                      className="flex-1"
                      value={selectedMicId}
                      onChange={setSelectedMicId}
                      placeholder="默认麦克风"
                      options={
                        mics.length > 0
                          ? mics.map((m) => ({ value: m.deviceId, label: m.label }))
                          : [{ value: '', label: '默认麦克风' }]
                      }
                    />
                  </div>

                  <div className="space-y-1.5 pt-1">
                    <ToggleSwitch
                      checked={noiseSuppression}
                      onChange={setNoiseSuppression}
                      label="麦克风降噪 (Noise Suppression)"
                    />
                    <ToggleSwitch
                      checked={echoCancellation}
                      onChange={setEchoCancellation}
                      label="回声消除 (Echo Cancellation)"
                    />
                    <ToggleSwitch
                      checked={autoGain}
                      onChange={setAutoGain}
                      label="自动增益控制 (AGC)"
                    />
                  </div>
                </div>
              )}

              {/* Post-process & Export */}
              <div className="space-y-3 border-t border-[var(--border-hairline)] pt-4">
                <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--text-3)]">
                  后期处理与格式导出
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--text-2)]">导出格式</label>
                  <SegmentedControl<AudioFormat>
                    className="w-full justify-between"
                    value={format}
                    onChange={setFormat}
                    options={[
                      { value: 'wav', label: 'WAV' },
                      { value: 'mp3', label: 'MP3' },
                      { value: 'm4a', label: 'M4A' },
                      { value: 'flac', label: 'FLAC' },
                      { value: 'ogg', label: 'OGG' }
                    ]}
                  />
                </div>

                {(format === 'mp3' || format === 'm4a' || format === 'ogg') && (
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[var(--text-2)]">比特率</label>
                    <SegmentedControl<'128' | '192' | '320'>
                      className="w-full justify-between"
                      value={bitrate}
                      onChange={setBitrate}
                      options={[
                        { value: '128', label: '128 kbps' },
                        { value: '192', label: '192 kbps' },
                        { value: '320', label: '320 kbps' }
                      ]}
                    />
                  </div>
                )}

                <div className="space-y-1.5">
                  <ToggleSwitch
                    checked={normalize}
                    onChange={setNormalize}
                    label="响度标准化 (-14 LUFS 播客标准)"
                  />
                  <ToggleSwitch
                    checked={trimSilence}
                    onChange={setTrimSilence}
                    label="自动裁除首尾静音片段"
                  />
                </div>

                <Button
                  variant="primary"
                  className="w-full"
                  onClick={handleExportTake}
                  disabled={!activeTake || exporting}
                >
                  <Download className="h-3.5 w-3.5" />
                  {exporting
                    ? `正在转码 ${progress}%...`
                    : activeTake
                      ? `导出「${activeTake.name}」为 ${format.toUpperCase()}`
                      : '请先录制并选择一个片段'}
                </Button>

                {exporting && (
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-3)]">
                    <div
                      className="h-full rounded-full bg-[var(--text-1)] transition-all duration-150"
                      style={{ width: `${Math.max(5, progress)}%` }}
                    />
                  </div>
                )}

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
                    {feedback.filePath && (
                      <button
                        type="button"
                        onClick={() => window.toolbox.app.showInFolder(feedback.filePath!)}
                        className="shrink-0 underline cursor-pointer"
                      >
                        定位文件
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </Card>
        }
      />
    </div>
  )
}
