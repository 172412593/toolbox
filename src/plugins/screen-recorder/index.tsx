import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  Circle,
  Download,
  ExternalLink,
  Mic,
  Monitor,
  Pause,
  Play,
  RefreshCw,
  Square,
  Trash2,
  Volume2
} from 'lucide-react'
import type { DesktopSourceInfo } from '@shared/types'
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
import { acquireRecordingStreams, describeCaptureError, getSystemAudioTracks } from './capture-streams'

type SourceFilter = 'all' | 'screen' | 'window'
type FpsOption = '30' | '60'
type QualityOption = '4000000' | '8000000' | '16000000'
type ExportFormat = 'mp4' | 'webm' | 'gif'

interface RecordedClip {
  id: string
  name: string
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

function pickSupportedMime(): string {
  const candidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=h264,opus',
    'video/webm'
  ]
  return candidates.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm'
}

export default function ScreenRecorderPlugin({ actionTrigger }: BuiltinPluginComponentProps) {
  const [sources, setSources] = useState<DesktopSourceInfo[]>([])
  const [loadingSources, setLoadingSources] = useState(false)
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all')
  const [selectedSourceId, setSelectedSourceId] = useState<string>('')

  // Audio options
  const systemAudioSupported = window.toolbox.media.systemAudioSupported
  const [includeSystemAudio, setIncludeSystemAudio] = useState(systemAudioSupported)
  const [includeMic, setIncludeMic] = useState(false)
  const [mics, setMics] = useState<{ deviceId: string; label: string }[]>([])
  const [selectedMicId, setSelectedMicId] = useState<string>('')

  // Video options
  const [fps, setFps] = useState<FpsOption>('30')
  const [bitrate, setBitrate] = useState<QualityOption>('8000000')
  const [useCountdown, setUseCountdown] = useState(true)
  const [countdown, setCountdown] = useState<number | null>(null)

  // Recording state
  const [status, setStatus] = useState<'idle' | 'recording' | 'paused'>('idle')
  const [liveStream, setLiveStream] = useState<MediaStream | null>(null)
  const [elapsedSec, setElapsedSec] = useState(0)
  const [liveBytes, setLiveBytes] = useState(0)
  const [audioLevel, setAudioLevel] = useState(0)

  // Clips & Export
  const [clips, setClips] = useState<RecordedClip[]>([])
  const [activeClipId, setActiveClipId] = useState<string | null>(null)
  const [exportFormat, setExportFormat] = useState<ExportFormat>('mp4')
  const [exporting, setExporting] = useState(false)
  const [exportProgress, setExportProgress] = useState(0)
  const [feedback, setFeedback] = useState<{
    kind: 'ok' | 'err'
    text: string
    filePath?: string
  } | null>(null)

  const liveVideoRef = useRef<HTMLVideoElement>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const streamsToStopRef = useRef<MediaStream[]>([])
  const audioCtxRef = useRef<AudioContext | null>(null)
  const rafRef = useRef<number | null>(null)
  const timerRef = useRef<number | null>(null)
  const countdownTimerRef = useRef<number | null>(null)
  const countdownTokenRef = useRef(0)
  const preparedCaptureRef = useRef<PreparedCapture | null>(null)
  const elapsedRef = useRef(0)
  const exportRunIdRef = useRef<string | null>(null)

  const refreshSources = useCallback(async () => {
    setLoadingSources(true)
    try {
      const list = await window.toolbox.media.listDesktopSources()
      setSources(list)
      setSelectedSourceId((prev) =>
        prev && list.some((s) => s.id === prev) ? prev : list[0]?.id || ''
      )
    } finally {
      setLoadingSources(false)
    }
  }, [])

  const refreshMics = useCallback(async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      const audioInputs = devices
        .filter((d) => d.kind === 'audioinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `麦克风 ${idx + 1}`
        }))
      setMics(audioInputs)
      setSelectedMicId((prev) => prev || audioInputs[0]?.deviceId || '')
    } catch {
      // Ignore permission restrictions before capture
    }
  }, [])

  useEffect(() => {
    refreshSources()
    refreshMics()
    const off = window.toolbox.media.onProgress((ev) => {
      if (ev.runId === exportRunIdRef.current) {
        setExportProgress(ev.percent)
      }
    })
    return () => {
      off()
      countdownTokenRef.current += 1
      if (countdownTimerRef.current) {
        window.clearInterval(countdownTimerRef.current)
        countdownTimerRef.current = null
      }
      if (preparedCaptureRef.current) {
        disposePrepared(preparedCaptureRef.current)
        preparedCaptureRef.current = null
      }
      cleanupStreams()
      clips.forEach((c) => URL.revokeObjectURL(c.url))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const cleanupStreams = () => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    if (timerRef.current) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
    streamsToStopRef.current.forEach((s) => s.getTracks().forEach((t) => t.stop()))
    streamsToStopRef.current = []
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => undefined)
      audioCtxRef.current = null
    }
    if (liveVideoRef.current) {
      liveVideoRef.current.srcObject = null
    }
    setLiveStream(null)
    setAudioLevel(0)
  }

  useEffect(() => {
    if (status !== 'idle' && liveStream && liveVideoRef.current) {
      liveVideoRef.current.srcObject = liveStream
      liveVideoRef.current.play().catch(() => undefined)
    }
  }, [status, liveStream])

  interface PreparedCapture {
    displayStream: MediaStream
    streamsToStop: MediaStream[]
    audioCtx: AudioContext | null
    analyser: AnalyserNode | null
    recorder: MediaRecorder
    mimeType: string
    micFailed: boolean
    systemAudioTracks: MediaStreamTrack[]
  }

  const disposePrepared = (prep: PreparedCapture) => {
    prep.streamsToStop.forEach((s) => s.getTracks().forEach((t) => t.stop()))
    if (prep.audioCtx) {
      prep.audioCtx.close().catch(() => undefined)
    }
  }

  const prepareCaptureSession = async (targetSourceId: string): Promise<PreparedCapture> => {
    const localStreams: MediaStream[] = []
    let audioCtx: AudioContext | null = null

    try {
      const displayPromise = window.toolbox.media
        .selectCaptureSource({
          sourceId: targetSourceId,
          includeSystemAudio
        })
        .then(() =>
          navigator.mediaDevices.getDisplayMedia({
            video: {
              frameRate: { ideal: Number(fps), max: Number(fps) }
            },
            audio: includeSystemAudio
          })
        )

      const micPromise: Promise<MediaStream> | null = includeMic
        ? navigator.mediaDevices
            .getUserMedia({
              audio: {
                deviceId: selectedMicId ? { exact: selectedMicId } : undefined,
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true
              },
              video: false
            })
        : null

      const { displayStream, micStream, micFailed } = await acquireRecordingStreams(displayPromise, micPromise)
      localStreams.push(displayStream)
      if (micStream) {
        localStreams.push(micStream)
        refreshMics()
      }

      const combinedTracks: MediaStreamTrack[] = [...displayStream.getVideoTracks()]
      const sysAudioTracks = getSystemAudioTracks(displayStream, includeSystemAudio)
      const micAudioTracks = micStream ? micStream.getAudioTracks() : []
      let analyser: AnalyserNode | null = null

      if (sysAudioTracks.length > 0 || micAudioTracks.length > 0) {
        audioCtx = new AudioContext()
        const dest = audioCtx.createMediaStreamDestination()
        analyser = audioCtx.createAnalyser()
        analyser.fftSize = 256

        if (sysAudioTracks.length > 0) {
          const sysNode = audioCtx.createMediaStreamSource(new MediaStream(sysAudioTracks))
          sysNode.connect(dest)
          sysNode.connect(analyser)
        }
        if (micAudioTracks.length > 0) {
          const micNode = audioCtx.createMediaStreamSource(new MediaStream(micAudioTracks))
          micNode.connect(dest)
          micNode.connect(analyser)
        }

        combinedTracks.push(...dest.stream.getAudioTracks())
      }

      const finalStream = new MediaStream(combinedTracks)
      const mimeType = pickSupportedMime()
      const recorder = new MediaRecorder(finalStream, {
        mimeType,
        videoBitsPerSecond: Number(bitrate)
      })

      return {
        displayStream,
        streamsToStop: localStreams,
        audioCtx,
        analyser,
        recorder,
        mimeType,
        micFailed,
        systemAudioTracks: sysAudioTracks
      }
    } catch (err) {
      localStreams.forEach((s) => s.getTracks().forEach((t) => t.stop()))
      if (audioCtx) audioCtx.close().catch(() => undefined)
      throw err
    }
  }

  const activatePreparedCapture = (prep: PreparedCapture) => {
    streamsToStopRef.current = prep.streamsToStop
    audioCtxRef.current = prep.audioCtx

    if (prep.micFailed) {
      setFeedback({ kind: 'err', text: '麦克风权限获取失败，本次录制不包含麦克风声音' })
    }

    prep.systemAudioTracks.forEach((track) => {
      track.addEventListener('ended', () => {
        setFeedback({ kind: 'err', text: '系统声音采集已中断，请检查系统音频录制权限' })
      }, { once: true })
    })

    if (prep.analyser) {
      const analyser = prep.analyser
      const data = new Uint8Array(analyser.frequencyBinCount)
      const tickMeter = () => {
        analyser.getByteFrequencyData(data)
        let sum = 0
        for (let i = 0; i < data.length; i++) sum += data[i]
        setAudioLevel(Math.min(100, Math.round((sum / data.length / 180) * 100)))
        rafRef.current = requestAnimationFrame(tickMeter)
      }
      rafRef.current = requestAnimationFrame(tickMeter)
    }

    const { recorder, mimeType, displayStream } = prep
    chunksRef.current = []
    setLiveBytes(0)
    elapsedRef.current = 0
    setElapsedSec(0)

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        chunksRef.current.push(ev.data)
        setLiveBytes((prev) => prev + ev.data.size)
      }
    }

    recorder.onstop = () => {
      const blob = new Blob(chunksRef.current, { type: mimeType })
      const url = URL.createObjectURL(blob)
      const now = new Date()
      const tag = `${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`
      const clip: RecordedClip = {
        id: `clip_${Date.now()}`,
        name: `录屏_${tag}`,
        createdAt: now.toLocaleTimeString('zh-CN', { hour12: false }),
        durationSec: elapsedRef.current,
        sizeBytes: blob.size,
        blob,
        url
      }
      setClips((prev) => [clip, ...prev])
      setActiveClipId(clip.id)
      setStatus('idle')
      cleanupStreams()
    }

    // Stop recording cleanly if user closes the captured window
    displayStream.getVideoTracks()[0]?.addEventListener('ended', () => {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop()
      }
    })

    recorderRef.current = recorder
    recorder.start(500)
    setLiveStream(displayStream)
    setStatus('recording')

    timerRef.current = window.setInterval(() => {
      if (recorderRef.current?.state === 'recording') {
        elapsedRef.current += 0.1
        setElapsedSec(elapsedRef.current)
      }
    }, 100)
  }

  const startCaptureNow = async (overrideSourceId?: string) => {
    const targetSourceId = overrideSourceId || selectedSourceId
    if (!targetSourceId) {
      setFeedback({ kind: 'err', text: '请先选择要录制的屏幕或窗口' })
      return
    }
    setFeedback(null)
    setActiveClipId(null)

    try {
      const prepared = await prepareCaptureSession(targetSourceId)
      activatePreparedCapture(prepared)
    } catch (err) {
      cleanupStreams()
      setStatus('idle')
      setFeedback({
        kind: 'err',
        text: describeCaptureError(err)
      })
    }
  }

  const cancelCountdown = () => {
    countdownTokenRef.current += 1
    if (countdownTimerRef.current) {
      window.clearInterval(countdownTimerRef.current)
      countdownTimerRef.current = null
    }
    if (preparedCaptureRef.current) {
      disposePrepared(preparedCaptureRef.current)
      preparedCaptureRef.current = null
    }
    setCountdown(null)
  }

  const handleStartClick = () => {
    if (!selectedSourceId) {
      setFeedback({ kind: 'err', text: '请先选择要录制的屏幕或窗口' })
      return
    }
    if (!useCountdown) {
      void startCaptureNow()
      return
    }

    setFeedback(null)
    setActiveClipId(null)
    cancelCountdown()
    const token = countdownTokenRef.current + 1
    countdownTokenRef.current = token

    // Pre-warm display + mic streams & MediaRecorder IN PARALLEL during the 3-2-1 countdown
    // so recording starts on the exact millisecond countdown hits 0 with zero post-countdown lag.
    let prepareError: unknown = null
    const preparePromise = prepareCaptureSession(selectedSourceId)
      .then((prep) => {
        if (countdownTokenRef.current !== token) {
          disposePrepared(prep)
          return null
        }
        preparedCaptureRef.current = prep
        return prep
      })
      .catch((err) => {
        prepareError = err
        if (countdownTokenRef.current === token) {
          if (countdownTimerRef.current) {
            window.clearInterval(countdownTimerRef.current)
            countdownTimerRef.current = null
          }
          setCountdown(null)
          setFeedback({
            kind: 'err',
            text: describeCaptureError(err)
          })
        }
        return null
      })

    setCountdown(3)
    let left = 3
    countdownTimerRef.current = window.setInterval(() => {
      if (countdownTokenRef.current !== token) {
        if (countdownTimerRef.current) {
          window.clearInterval(countdownTimerRef.current)
          countdownTimerRef.current = null
        }
        return
      }
      left -= 1
      if (left <= 0) {
        if (countdownTimerRef.current) {
          window.clearInterval(countdownTimerRef.current)
          countdownTimerRef.current = null
        }
        setCountdown(null)
        if (preparedCaptureRef.current) {
          const ready = preparedCaptureRef.current
          preparedCaptureRef.current = null
          activatePreparedCapture(ready)
        } else if (!prepareError) {
          void preparePromise.then((ready) => {
            if (!ready) return
            if (countdownTokenRef.current !== token) {
              disposePrepared(ready)
              return
            }
            if (preparedCaptureRef.current === ready) {
              preparedCaptureRef.current = null
            }
            activatePreparedCapture(ready)
          })
        }
      } else {
        setCountdown(left)
      }
    }, 1000)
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
    const rec = recorderRef.current
    if (rec && rec.state !== 'inactive') {
      rec.stop()
    }
  }

  const lastActionSeqRef = useRef(0)
  const actionHandlerRef = useRef<(actionId: string) => void>(() => undefined)
  actionHandlerRef.current = (actionId: string) => {
    if (actionId === 'toggle-recording') {
      if (countdown !== null) {
        cancelCountdown()
        return
      }
      if (status !== 'idle') {
        handleStop()
        return
      }
      if (selectedSourceId) {
        void startCaptureNow(selectedSourceId)
        return
      }
      void window.toolbox.media.listDesktopSources().then((list) => {
        setSources(list)
        const primary = list.find((s) => s.kind === 'screen') ?? list[0]
        if (primary) {
          setSelectedSourceId(primary.id)
          void startCaptureNow(primary.id)
        } else {
          setFeedback({ kind: 'err', text: '未检测到可录制的屏幕或窗口' })
        }
      })
    } else if (actionId === 'toggle-pause') {
      handlePauseResume()
    }
  }

  useEffect(() => {
    if (!actionTrigger || actionTrigger.seq === lastActionSeqRef.current) return
    lastActionSeqRef.current = actionTrigger.seq
    actionHandlerRef.current(actionTrigger.actionId)
  }, [actionTrigger])

  const activeClip = useMemo(
    () => clips.find((c) => c.id === activeClipId) ?? null,
    [clips, activeClipId]
  )

  const handleExportClip = async () => {
    if (!activeClip) return
    const runId = `rec_exp_${Date.now()}`
    exportRunIdRef.current = runId
    setExporting(true)
    setExportProgress(0)
    setFeedback(null)

    try {
      const arrayBuf = await activeClip.blob.arrayBuffer()
      const res = await window.toolbox.media.transcodeRecording({
        runId,
        data: new Uint8Array(arrayBuf),
        inputExt: 'webm',
        outputFormat: exportFormat,
        defaultName: activeClip.name,
        fps: 15,
        gifWidth: 960
      })

      if (res.ok && res.filePath) {
        setFeedback({
          kind: 'ok',
          text: `已导出 ${exportFormat.toUpperCase()} (${formatBytes(res.sizeBytes ?? 0)})`,
          filePath: res.filePath
        })
      } else if (!res.canceled) {
        setFeedback({ kind: 'err', text: res.error || '导出失败' })
      }
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : '导出异常' })
    } finally {
      setExporting(false)
      exportRunIdRef.current = null
    }
  }

  const filteredSources = useMemo(() => {
    if (sourceFilter === 'all') return sources
    return sources.filter((s) => s.kind === sourceFilter)
  }, [sources, sourceFilter])

  return (
    <div className="relative h-full min-h-0">
      {/* 3-2-1 Countdown Overlay */}
      {countdown !== null && (
        <div className="absolute inset-0 z-40 flex flex-col items-center justify-center rounded-xl bg-black/75 backdrop-blur-xs">
          <div className="font-mono text-7xl font-bold tabular-nums text-white">{countdown}</div>
          <p className="mt-3 text-xs text-zinc-300">正在预热采集流，倒计时结束立即开录...</p>
          <Button
            size="xs"
            variant="secondary"
            className="mt-4"
            onClick={cancelCountdown}
          >
            取消
          </Button>
        </div>
      )}

      <SplitPane
        direction="horizontal"
        initialRatio={0.63}
        minFirstPx={360}
        minSecondPx={290}
        first={
          <Card className="flex h-full min-h-0 flex-col overflow-hidden">
            {/* Top Header */}
            <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4">
              {status !== 'idle' ? (
                <div className="flex items-center gap-2.5">
                  <span
                    className={cn(
                      'h-2 w-2 rounded-full',
                      status === 'recording' ? 'animate-pulse bg-red-500' : 'bg-amber-500'
                    )}
                  />
                  <span className="font-mono text-xs font-semibold tabular-nums text-[var(--text-1)]">
                    {status === 'recording' ? 'REC' : 'PAUSED'} · {formatClock(elapsedSec)}
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-[var(--text-3)]">
                    {formatBytes(liveBytes)}
                  </span>
                </div>
              ) : activeClip ? (
                <div className="flex items-center gap-2.5">
                  <span className="text-xs font-semibold">{activeClip.name}</span>
                  <span className="font-mono text-[11px] tabular-nums text-[var(--text-3)]">
                    {formatClock(activeClip.durationSec)} · {formatBytes(activeClip.sizeBytes)}
                  </span>
                </div>
              ) : (
                <div className="flex items-center gap-3">
                  <span className="text-[13px] font-semibold">选择录制源</span>
                  <SegmentedControl<SourceFilter>
                    value={sourceFilter}
                    onChange={setSourceFilter}
                    options={[
                      { value: 'all', label: '全部', count: sources.length },
                      {
                        value: 'screen',
                        label: '屏幕',
                        count: sources.filter((s) => s.kind === 'screen').length
                      },
                      {
                        value: 'window',
                        label: '窗口',
                        count: sources.filter((s) => s.kind === 'window').length
                      }
                    ]}
                  />
                </div>
              )}

              <div className="flex items-center gap-1.5">
                {activeClip && status === 'idle' && (
                  <Button size="xs" variant="secondary" onClick={() => setActiveClipId(null)}>
                    新建录制
                  </Button>
                )}
                {status === 'idle' && !activeClip && (
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={refreshSources}
                    disabled={loadingSources}
                  >
                    <RefreshCw className={cn('h-3 w-3', loadingSources && 'animate-spin')} />
                    刷新源
                  </Button>
                )}
              </div>
            </div>

            {/* Main Left Content */}
            <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
              {status !== 'idle' ? (
                <div className="relative flex flex-1 items-center justify-center bg-[#060608] p-4">
                  <video
                    ref={liveVideoRef}
                    muted
                    playsInline
                    className="max-h-full max-w-full rounded border border-white/10 object-contain"
                  />
                  {/* Live audio VU bar */}
                  {(includeSystemAudio || includeMic) && (
                    <div className="absolute bottom-4 left-4 right-4 flex items-center gap-2.5 rounded-lg border border-white/10 bg-black/75 px-3 py-2 backdrop-blur-xs">
                      <Volume2 className="h-3.5 w-3.5 text-zinc-300" />
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
                        <div
                          className="h-full rounded-full bg-emerald-400 transition-all duration-75"
                          style={{ width: `${audioLevel}%` }}
                        />
                      </div>
                      <span className="font-mono text-[10px] tabular-nums text-zinc-400">
                        {audioLevel}%
                      </span>
                    </div>
                  )}
                </div>
              ) : activeClip ? (
                <div className="flex flex-1 items-center justify-center bg-[#060608] p-4">
                  <video
                    key={activeClip.id}
                    src={activeClip.url}
                    controls
                    className="max-h-full max-w-full rounded border border-white/10 object-contain"
                  />
                </div>
              ) : (
                <div className="flex-1 overflow-y-auto p-4">
                  <div className="grid grid-cols-2 gap-3 xl:grid-cols-3">
                    {filteredSources.map((src) => {
                      const selected = src.id === selectedSourceId
                      return (
                        <button
                          key={src.id}
                          type="button"
                          onClick={() => setSelectedSourceId(src.id)}
                          className={cn(
                            'group flex flex-col overflow-hidden rounded-xl border text-left transition-all cursor-pointer',
                            selected
                              ? 'border-[var(--text-1)] bg-[var(--surface-2)] ring-1 ring-[var(--text-1)]/35'
                              : 'border-[var(--border-hairline)] bg-[var(--code-bg)] hover:border-[var(--border-strong)]'
                          )}
                        >
                          <div className="relative aspect-video w-full overflow-hidden bg-black">
                            <img
                              src={src.thumbnailDataUrl}
                              alt={src.name}
                              className="h-full w-full object-cover"
                            />
                            <span className="absolute left-1.5 top-1.5 rounded bg-black/70 px-1.5 py-0.5 font-mono text-[9.5px] text-white/90">
                              {src.kind === 'screen' ? 'SCREEN' : 'WINDOW'}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 px-2.5 py-2">
                            {src.appIconDataUrl ? (
                              <img
                                src={src.appIconDataUrl}
                                alt=""
                                className="h-3.5 w-3.5 shrink-0"
                              />
                            ) : (
                              <Monitor className="h-3.5 w-3.5 shrink-0 text-[var(--text-3)]" />
                            )}
                            <span className="truncate text-xs font-medium text-[var(--text-1)]">
                              {src.name}
                            </span>
                          </div>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}
            </div>
          </Card>
        }
        second={
          <Card className="flex h-full min-h-0 flex-col overflow-hidden">
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-4">
              <span className="text-[13px] font-semibold">录制与导出</span>
              <span className="font-mono text-[11px] text-[var(--text-3)]">
                {fps}fps · {Number(bitrate) / 1_000_000}Mbps
              </span>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-4">
              {/* Main Recording Controls */}
              <div className="space-y-2">
                {status === 'idle' ? (
                  <Button
                    variant="primary"
                    className="w-full"
                    onClick={handleStartClick}
                    disabled={!selectedSourceId || countdown !== null}
                  >
                    <Circle className="h-3.5 w-3.5 fill-red-500 text-red-500" />
                    开始录制屏幕
                  </Button>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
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
                      停止录制
                    </Button>
                  </div>
                )}
              </div>

              {/* Audio Mixing */}
              <div className="space-y-2 border-t border-[var(--border-hairline)] pt-3.5">
                <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--text-3)]">
                  音频混音
                </div>
                <ToggleSwitch
                  checked={includeSystemAudio}
                  onChange={setIncludeSystemAudio}
                  disabled={!systemAudioSupported}
                  label={systemAudioSupported ? '录制系统声音' : '录制系统声音（当前系统不支持）'}
                />
                <ToggleSwitch
                  checked={includeMic}
                  onChange={setIncludeMic}
                  label="混入麦克风解说语音"
                />
                {includeMic && mics.length > 0 && (
                  <div className="flex items-center gap-2 pt-1">
                    <Mic className="h-3.5 w-3.5 shrink-0 text-[var(--text-3)]" />
                    <DropdownSelect
                      className="flex-1"
                      value={selectedMicId}
                      onChange={setSelectedMicId}
                      options={mics.map((m) => ({ value: m.deviceId, label: m.label }))}
                    />
                  </div>
                )}
              </div>

              {/* Video Options */}
              <div className="space-y-3 border-t border-[var(--border-hairline)] pt-3.5">
                <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--text-3)]">
                  画质参数
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="space-y-1">
                    <span className="text-[11px] text-[var(--text-3)]">帧率</span>
                    <SegmentedControl<FpsOption>
                      className="w-full justify-between"
                      value={fps}
                      onChange={setFps}
                      options={[
                        { value: '30', label: '30 fps' },
                        { value: '60', label: '60 fps' }
                      ]}
                    />
                  </div>
                  <div className="space-y-1">
                    <span className="text-[11px] text-[var(--text-3)]">码率</span>
                    <DropdownSelect<QualityOption>
                      className="w-full"
                      value={bitrate}
                      onChange={setBitrate}
                      options={[
                        { value: '4000000', label: '标准 4M' },
                        { value: '8000000', label: '高清 8M' },
                        { value: '16000000', label: '超清 16M' }
                      ]}
                    />
                  </div>
                </div>
                <ToggleSwitch
                  checked={useCountdown}
                  onChange={setUseCountdown}
                  label="开录前 3 秒倒计时"
                />
              </div>

              {/* Export Active Clip */}
              {activeClip && (
                <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-3.5">
                  <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--text-3)]">
                    转码与保存
                  </div>
                  <SegmentedControl<ExportFormat>
                    className="w-full justify-between"
                    value={exportFormat}
                    onChange={setExportFormat}
                    options={[
                      { value: 'mp4', label: 'MP4 (H.264)' },
                      { value: 'webm', label: 'WebM 原画' },
                      { value: 'gif', label: '转 GIF' }
                    ]}
                  />

                  <Button
                    variant="primary"
                    className="w-full"
                    onClick={handleExportClip}
                    disabled={exporting}
                  >
                    <Download className="h-3.5 w-3.5" />
                    {exporting
                      ? `正在导出 ${exportProgress}%...`
                      : `导出为 ${exportFormat.toUpperCase()}`}
                  </Button>

                  {exporting && (
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-3)]">
                      <div
                        className="h-full rounded-full bg-[var(--text-1)] transition-all duration-150"
                        style={{ width: `${Math.max(4, exportProgress)}%` }}
                      />
                    </div>
                  )}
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
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => window.toolbox.app.showInFolder(feedback.filePath!)}
                        className="underline cursor-pointer"
                      >
                        定位
                      </button>
                      <button
                        type="button"
                        onClick={() => window.toolbox.app.openPath(feedback.filePath!)}
                        className="inline-flex items-center gap-0.5 underline cursor-pointer"
                      >
                        打开
                        <ExternalLink className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Session Recordings */}
              <div className="space-y-2 border-t border-[var(--border-hairline)] pt-3.5">
                <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--text-3)]">
                  本次录制片段 ({clips.length})
                </div>
                {clips.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-[var(--border-hairline)] bg-[var(--code-bg)] py-5 text-center text-xs text-[var(--text-3)]">
                    停止录制后片段将出现在此列表
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {clips.map((clip) => (
                      <div
                        key={clip.id}
                        onClick={() => setActiveClipId(clip.id)}
                        className={cn(
                          'flex items-center justify-between rounded-lg border px-3 py-2 text-xs transition-colors cursor-pointer',
                          clip.id === activeClipId
                            ? 'border-[var(--text-1)] bg-[var(--surface-2)]'
                            : 'border-[var(--border-hairline)] bg-[var(--code-bg)] hover:border-[var(--border-strong)]'
                        )}
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium text-[var(--text-1)]">
                            {clip.name}
                          </div>
                          <div className="font-mono text-[10.5px] tabular-nums text-[var(--text-3)]">
                            {formatClock(clip.durationSec)} · {formatBytes(clip.sizeBytes)} ·{' '}
                            {clip.createdAt}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            URL.revokeObjectURL(clip.url)
                            setClips((prev) => prev.filter((c) => c.id !== clip.id))
                            if (activeClipId === clip.id) setActiveClipId(null)
                          }}
                          className="rounded p-1 text-[var(--text-3)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)] cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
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
