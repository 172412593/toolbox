const PREF_KEY = 'tb_virtual_mic_prefs_v1'
const VIRTUAL_RE = /cable\s*(input|output)|vb-audio|voicemeeter|virtual|虚拟|loopback|blackhole/i
const VBCABLE_IN_RE = /cable\s*input|vb-audio/i
const VBCABLE_OUT_RE = /cable\s*output|vb-audio/i
const FX_LABELS = {
  normal: '原声',
  phone: '电话音',
  radio: '电台',
  deep: '低沉大叔',
  bright: '轻快升调'
}

const $ = (id) => document.getElementById(id)

function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem(PREF_KEY) || '{}')
  } catch {
    return {}
  }
}

const prefs = loadPrefs()

const state = {
  clips: [],
  activeId: null,
  filter: 'all',
  query: '',
  audioOutputs: [],
  audioInputs: [],
  virtualSinkId: prefs.virtualSinkId || '',
  monitorSinkId: prefs.monitorSinkId || '',
  monitorEnabled: Boolean(prefs.monitorEnabled),
  monitorVolume: typeof prefs.monitorVolume === 'number' ? prefs.monitorVolume : 0.6,
  loopbackInputId: prefs.loopbackInputId || '',
  delaySec: typeof prefs.delaySec === 'number' ? prefs.delaySec : 0,
  loop: Boolean(prefs.loop),
  // Playback runtime
  isPlaying: false,
  playingClipId: null,
  countdownRemaining: 0,
  playheadSec: 0,
  loopbackActive: false,
  loopbackDetectedSignal: false,
  warnDismissed: false
}

// Direct hardware-sink Web Audio engines (bypasses MediaStreamDestination + <audio> AudioShifter pitch drift)
let virtualCtx = null
let virtualSinkBoundId = null
let virtualGainNode = null
let outAnalyser = null
let activeVirtualSource = null
let activeVirtualFx = null

let monitorCtx = null
let monitorSinkBoundId = null
let monitorGainNode = null
let activeMonitorSource = null
let activeMonitorFx = null

const rawWavCache = new Map() // clipId -> ArrayBuffer
const decodedBufferCache = new Map() // `${clipId}@${sampleRate}` -> AudioBuffer
let playSeq = 0
let playStartedAtCtxTime = 0
let playOffsetSec = 0
let playSegmentEnd = 0
let playEffectiveRate = 1
let countdownTimer = null
let rafId = null

// Loopback mic self-check state
let loopbackCtx = null
let loopbackStream = null
let loopbackAnalyser = null
let loopbackDataArr = null
let outDataArr = null

let toastTimer = null
function showToast(msg) {
  const el = $('toast')
  el.textContent = msg
  el.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400)
}

function persistPrefs() {
  try {
    localStorage.setItem(
      PREF_KEY,
      JSON.stringify({
        virtualSinkId: state.virtualSinkId,
        monitorSinkId: state.monitorSinkId,
        monitorEnabled: state.monitorEnabled,
        monitorVolume: state.monitorVolume,
        loopbackInputId: state.loopbackInputId,
        delaySec: state.delaySec,
        loop: state.loop
      })
    )
  } catch {
    // ignore
  }
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function fmtSec(sec) {
  const s = Math.max(0, Number(sec) || 0)
  const m = Math.floor(s / 60)
  const rem = s - m * 60
  return `${String(m).padStart(2, '0')}:${rem < 10 ? '0' : ''}${rem.toFixed(1)}`
}

function fmtShort(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  const m = Math.floor(s / 60)
  const rem = s % 60
  return `${m}:${String(rem).padStart(2, '0')}`
}

function getActiveClip() {
  return state.clips.find((c) => c.id === state.activeId) || null
}

function getEffectiveRate(clip) {
  if (!clip) return 1
  const base = Number(clip.speed) || 1
  if (clip.fx === 'deep') return Math.max(0.5, base * 0.84)
  if (clip.fx === 'bright') return Math.min(2.2, base * 1.24)
  return base
}

async function runBackend(payload) {
  const res = await window.toolboxPlugin.runScript(payload)
  if (!res.ok) {
    throw new Error(res.error || res.stderr || '后端执行失败')
  }
  return res.result
}

// ============================================================================
// Audio Device Discovery & Dual-Sink Routing (setSinkId)
// ============================================================================

async function refreshAudioDevices(notify = false) {
  if (!navigator.mediaDevices?.enumerateDevices) {
    showToast('当前环境不支持 Web 音频设备枚举')
    return
  }

  let devices = await navigator.mediaDevices.enumerateDevices()
  const hasLabels = devices.some((d) => Boolean(d.label))
  if (!hasLabels && navigator.mediaDevices.getUserMedia) {
    try {
      const tmp = await navigator.mediaDevices.getUserMedia({ audio: true })
      tmp.getTracks().forEach((t) => t.stop())
      devices = await navigator.mediaDevices.enumerateDevices()
    } catch {
      // Proceed even if mic permission denied
    }
  }

  const outputs = devices.filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'communications')
  const inputs = devices.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications')

  // Sort outputs so virtual audio cables appear right at the top
  const scoreOutput = (d) => {
    if (VBCABLE_IN_RE.test(d.label)) return 100
    if (VIRTUAL_RE.test(d.label)) return 60
    if (d.deviceId === 'default') return 10
    return 20
  }
  const scoreInput = (d) => {
    if (VBCABLE_OUT_RE.test(d.label)) return 100
    if (VIRTUAL_RE.test(d.label)) return 60
    return 10
  }

  state.audioOutputs = [...outputs].sort((a, b) => scoreOutput(b) - scoreOutput(a))
  state.audioInputs = [...inputs].sort((a, b) => scoreInput(b) - scoreInput(a))

  // Auto-select best virtual output if saved one no longer exists
  if (!state.audioOutputs.some((d) => d.deviceId === state.virtualSinkId)) {
    const preferredVirtual =
      state.audioOutputs.find((d) => VBCABLE_IN_RE.test(d.label)) ||
      state.audioOutputs.find((d) => VIRTUAL_RE.test(d.label)) ||
      state.audioOutputs[0]
    state.virtualSinkId = preferredVirtual?.deviceId || 'default'
  }

  // Auto-select non-virtual headset/speaker for local monitoring
  if (!state.audioOutputs.some((d) => d.deviceId === state.monitorSinkId)) {
    const physicalOut =
      state.audioOutputs.find((d) => d.deviceId !== 'default' && !VIRTUAL_RE.test(d.label)) ||
      state.audioOutputs.find((d) => !VIRTUAL_RE.test(d.label)) ||
      state.audioOutputs[0]
    state.monitorSinkId = physicalOut?.deviceId || 'default'
  }

  // Auto-select virtual mic input for loopback verification
  if (!state.audioInputs.some((d) => d.deviceId === state.loopbackInputId)) {
    const preferredMic =
      state.audioInputs.find((d) => VBCABLE_OUT_RE.test(d.label)) ||
      state.audioInputs.find((d) => VIRTUAL_RE.test(d.label)) ||
      state.audioInputs[0]
    state.loopbackInputId = preferredMic?.deviceId || ''
  }

  persistPrefs()
  renderDeviceSelectors()
  await applySinkRouting()
  if (notify) showToast(`已刷新音频设备（输出 ${state.audioOutputs.length} / 输入 ${state.audioInputs.length}）`)
}

function renderDeviceSelectors() {
  const vSel = $('virtualSinkSelect')
  const mSel = $('monitorSinkSelect')
  const lSel = $('loopbackInputSelect')

  vSel.innerHTML = state.audioOutputs
    .map((d) => {
      const tag = VBCABLE_IN_RE.test(d.label)
        ? '[推荐虚拟声卡] '
        : VIRTUAL_RE.test(d.label)
          ? '[虚拟声卡] '
          : ''
      const label = d.label || (d.deviceId === 'default' ? '系统默认播放设备' : d.deviceId)
      return `<option value="${esc(d.deviceId)}">${esc(tag + label)}</option>`
    })
    .join('')
  vSel.value = state.virtualSinkId

  mSel.innerHTML = state.audioOutputs
    .map((d) => {
      const label = d.label || (d.deviceId === 'default' ? '系统默认播放设备' : d.deviceId)
      return `<option value="${esc(d.deviceId)}">${esc(label)}</option>`
    })
    .join('')
  mSel.value = state.monitorSinkId
  mSel.disabled = !state.monitorEnabled
  $('monitorToggle').checked = state.monitorEnabled
  $('monitorVolRange').value = String(state.monitorVolume)
  $('monitorVolRange').disabled = !state.monitorEnabled

  lSel.innerHTML = state.audioInputs
    .map((d) => {
      const tag = VBCABLE_OUT_RE.test(d.label)
        ? '[虚拟麦] '
        : VIRTUAL_RE.test(d.label)
          ? '[虚拟] '
          : ''
      const label = d.label || (d.deviceId === 'default' ? '系统默认麦克风' : d.deviceId)
      return `<option value="${esc(d.deviceId)}">${esc(tag + label)}</option>`
    })
    .join('')
  lSel.value = state.loopbackInputId

  const activeOut = state.audioOutputs.find((d) => d.deviceId === state.virtualSinkId)
  const isVirtual = Boolean(activeOut && VIRTUAL_RE.test(activeOut.label))
  const isVbCable = Boolean(activeOut && VBCABLE_IN_RE.test(activeOut.label))

  const dot = $('virtualDot')
  dot.className = 'dot ' + (state.isPlaying ? 'live' : isVirtual ? 'ok' : 'warn')

  $('outSinkHint').textContent = `输出通道：${activeOut?.label || '系统默认播放设备'}${
    isVirtual ? '（数字直通虚拟麦）' : '（⚠ 非虚拟声卡，将外放）'
  }`

  const warnStrip = $('driverWarnStrip')
  if (!state.warnDismissed && (!isVirtual || (!isVbCable && !state.loopbackDetectedSignal))) {
    if (!isVirtual) {
      $('driverWarnText').textContent =
        '当前未选中虚拟声卡输出端（推荐安装免费 VB-Audio Virtual Cable 并选择 CABLE Input），否则音频会直接公放而无法进入虚拟麦克风。'
      warnStrip.classList.add('show')
    } else if (!isVbCable) {
      $('driverWarnText').textContent =
        `当前检测到「${activeOut.label}」，请点右下角「开启自检」确认该声卡是否支持跨进程环回；若无电平跳动，建议安装免费的 VB-Audio Virtual Cable。`
      warnStrip.classList.add('show')
    } else {
      warnStrip.classList.remove('show')
    }
  } else {
    warnStrip.classList.remove('show')
  }
}

function normalizeSinkId(deviceId) {
  return !deviceId || deviceId === 'default' ? '' : String(deviceId)
}

function shouldEnableMonitor() {
  return Boolean(
    state.monitorEnabled &&
      state.monitorSinkId &&
      normalizeSinkId(state.monitorSinkId) !== normalizeSinkId(state.virtualSinkId)
  )
}

function evictClipCache(clipId) {
  rawWavCache.delete(clipId)
  const prefix = `${clipId}@`
  for (const key of decodedBufferCache.keys()) {
    if (key.startsWith(prefix)) decodedBufferCache.delete(key)
  }
}

async function closeAudioContextSafe(ctx) {
  if (!ctx || ctx.state === 'closed') return
  try {
    await ctx.close()
  } catch {
    // ignore
  }
}

function stopActiveSources() {
  if (activeVirtualSource) {
    try {
      activeVirtualSource.onended = null
      activeVirtualSource.stop()
      activeVirtualSource.disconnect()
    } catch {
      // ignore
    }
    activeVirtualSource = null
  }
  if (activeVirtualFx) {
    activeVirtualFx.dispose()
    activeVirtualFx = null
  }
  if (activeMonitorSource) {
    try {
      activeMonitorSource.onended = null
      activeMonitorSource.stop()
      activeMonitorSource.disconnect()
    } catch {
      // ignore
    }
    activeMonitorSource = null
  }
  if (activeMonitorFx) {
    activeMonitorFx.dispose()
    activeMonitorFx = null
  }
}

async function disposeVirtualContext() {
  if (activeVirtualSource) {
    try {
      activeVirtualSource.onended = null
      activeVirtualSource.stop()
      activeVirtualSource.disconnect()
    } catch {
      // ignore
    }
    activeVirtualSource = null
  }
  if (activeVirtualFx) {
    activeVirtualFx.dispose()
    activeVirtualFx = null
  }
  const prev = virtualCtx
  virtualCtx = null
  virtualSinkBoundId = null
  virtualGainNode = null
  outAnalyser = null
  outDataArr = null
  await closeAudioContextSafe(prev)
}

async function disposeMonitorContext() {
  if (activeMonitorSource) {
    try {
      activeMonitorSource.onended = null
      activeMonitorSource.stop()
      activeMonitorSource.disconnect()
    } catch {
      // ignore
    }
    activeMonitorSource = null
  }
  if (activeMonitorFx) {
    activeMonitorFx.dispose()
    activeMonitorFx = null
  }
  const prev = monitorCtx
  monitorCtx = null
  monitorSinkBoundId = null
  monitorGainNode = null
  await closeAudioContextSafe(prev)
}

async function createHardwareSinkContext(deviceId) {
  const target = normalizeSinkId(deviceId)
  if (target && typeof AudioContext.prototype.setSinkId !== 'function') {
    throw new Error('当前运行环境不支持 AudioContext.setSinkId 独立输出路由')
  }

  // Open AudioContext WITHOUT forcing sampleRate so it locks to the sink's native WASAPI hardware clock/rate
  let ctx = null
  try {
    ctx = new AudioContext(target ? { sinkId: target } : {})
  } catch {
    ctx = new AudioContext()
  }

  try {
    if (target && typeof ctx.setSinkId === 'function' && ctx.sinkId !== target) {
      await ctx.setSinkId(target)
    }
  } catch (err) {
    await closeAudioContextSafe(ctx)
    throw new Error(
      `无法绑定所选音频设备（可能已断开），请点「刷新设备」重新选择: ${err instanceof Error ? err.message : String(err)}`
    )
  }

  return ctx
}

async function ensureVirtualContext() {
  const desired = normalizeSinkId(state.virtualSinkId)
  if (virtualCtx && virtualCtx.state !== 'closed' && virtualSinkBoundId === desired) {
    if (virtualCtx.state === 'suspended') {
      await virtualCtx.resume()
    }
    return virtualCtx
  }

  await disposeVirtualContext()
  const ctx = await createHardwareSinkContext(state.virtualSinkId)
  const gain = ctx.createGain()
  const analyser = ctx.createAnalyser()
  analyser.fftSize = 256
  analyser.smoothingTimeConstant = 0.72

  // Routed exclusively to this AudioContext's hardware sink (e.g. CABLE Input) — never leaks to default speakers
  gain.connect(analyser)
  analyser.connect(ctx.destination)

  virtualCtx = ctx
  virtualSinkBoundId = desired
  virtualGainNode = gain
  outAnalyser = analyser
  outDataArr = new Uint8Array(analyser.fftSize)

  if (virtualCtx.state === 'suspended') {
    await virtualCtx.resume()
  }
  return virtualCtx
}

async function ensureMonitorContext() {
  if (!shouldEnableMonitor()) {
    await disposeMonitorContext()
    return null
  }

  const desired = normalizeSinkId(state.monitorSinkId)
  if (monitorCtx && monitorCtx.state !== 'closed' && monitorSinkBoundId === desired) {
    if (monitorCtx.state === 'suspended') {
      await monitorCtx.resume()
    }
    return monitorCtx
  }

  await disposeMonitorContext()
  try {
    const ctx = await createHardwareSinkContext(state.monitorSinkId)
    const gain = ctx.createGain()
    gain.connect(ctx.destination)

    monitorCtx = ctx
    monitorSinkBoundId = desired
    monitorGainNode = gain

    if (monitorCtx.state === 'suspended') {
      await monitorCtx.resume()
    }
    return monitorCtx
  } catch (err) {
    console.warn('monitor sink init failed:', err)
    showToast('耳机监听设备初始化失败，已仅保留虚拟麦直通输出')
    return null
  }
}

async function applySinkRouting() {
  const desiredVirtual = normalizeSinkId(state.virtualSinkId)
  const desiredMonitor = normalizeSinkId(state.monitorSinkId)
  const monitorOn = shouldEnableMonitor()
  const playingClip = state.isPlaying ? state.clips.find((c) => c.id === state.playingClipId) : null
  const resumeSec = state.playheadSec

  const virtualChanged = Boolean(virtualCtx && virtualSinkBoundId !== desiredVirtual)
  const monitorChanged =
    (!monitorOn && Boolean(monitorCtx)) ||
    (monitorOn && Boolean(monitorCtx && monitorSinkBoundId !== desiredMonitor)) ||
    (monitorOn && Boolean(playingClip) && !monitorCtx)

  if (virtualChanged) {
    await disposeVirtualContext()
  }
  if (!monitorOn) {
    await disposeMonitorContext()
  } else if (monitorCtx && monitorSinkBoundId !== desiredMonitor) {
    await disposeMonitorContext()
  } else if (monitorGainNode && playingClip) {
    monitorGainNode.gain.value = (typeof playingClip.volume === 'number' ? playingClip.volume : 1) * state.monitorVolume
  }

  if (playingClip && (virtualChanged || (monitorOn && monitorChanged))) {
    void startPlaybackNow(playingClip, resumeSec)
  }
}

async function fetchRawClipWav(clip) {
  if (rawWavCache.has(clip.id)) {
    return rawWavCache.get(clip.id)
  }
  const mediaUrl = window.toolboxPlugin.getMediaUrl(clip.wavPath)
  const resp = await fetch(mediaUrl)
  if (!resp.ok) throw new Error('无法读取缓存音频文件，请尝试重新导入')
  const arrBuf = await resp.arrayBuffer()
  if (rawWavCache.size >= 12) {
    const oldestKey = rawWavCache.keys().next().value
    rawWavCache.delete(oldestKey)
  }
  rawWavCache.set(clip.id, arrBuf)
  return arrBuf
}

async function decodeClipBufferForContext(clip, ctx) {
  const cacheKey = `${clip.id}@${ctx.sampleRate}`
  if (decodedBufferCache.has(cacheKey)) {
    return decodedBufferCache.get(cacheKey)
  }
  const rawBuf = await fetchRawClipWav(clip)
  // Pass a fresh slice so decodeAudioData never detaches the cached raw ArrayBuffer
  const decoded = await ctx.decodeAudioData(rawBuf.slice(0))
  if (decodedBufferCache.size >= 16) {
    const oldestKey = decodedBufferCache.keys().next().value
    decodedBufferCache.delete(oldestKey)
  }
  decodedBufferCache.set(cacheKey, decoded)
  return decoded
}

function buildFxChain(ctx, fxKind) {
  const input = ctx.createGain()
  const output = ctx.createGain()
  const nodes = [input, output]

  if (fxKind === 'phone') {
    const hp = ctx.createBiquadFilter()
    hp.type = 'highpass'
    hp.frequency.value = 340
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = 3100
    const mid = ctx.createBiquadFilter()
    mid.type = 'peaking'
    mid.frequency.value = 1250
    mid.gain.value = 4.5
    nodes.push(hp, lp, mid)
    input.connect(hp)
    hp.connect(lp)
    lp.connect(mid)
    mid.connect(output)
  } else if (fxKind === 'radio') {
    const hp = ctx.createBiquadFilter()
    hp.type = 'highpass'
    hp.frequency.value = 220
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = 4800
    const warm = ctx.createBiquadFilter()
    warm.type = 'peaking'
    warm.frequency.value = 1900
    warm.gain.value = 3.5
    nodes.push(hp, lp, warm)
    input.connect(hp)
    hp.connect(lp)
    lp.connect(warm)
    warm.connect(output)
  } else if (fxKind === 'deep') {
    const low = ctx.createBiquadFilter()
    low.type = 'lowshelf'
    low.frequency.value = 260
    low.gain.value = 5.5
    nodes.push(low)
    input.connect(low)
    low.connect(output)
  } else if (fxKind === 'bright') {
    const high = ctx.createBiquadFilter()
    high.type = 'highshelf'
    high.frequency.value = 2600
    high.gain.value = 4
    nodes.push(high)
    input.connect(high)
    high.connect(output)
  } else {
    input.connect(output)
  }

  return {
    input,
    output,
    dispose() {
      for (const n of nodes) {
        try {
          n.disconnect()
        } catch {
          // ignore
        }
      }
    }
  }
}

function cancelCountdown() {
  if (countdownTimer) {
    clearInterval(countdownTimer)
    countdownTimer = null
  }
  state.countdownRemaining = 0
}

function stopPlayback(resetPlayhead = false, { keepSeq = false } = {}) {
  if (!keepSeq) playSeq += 1
  cancelCountdown()
  stopActiveSources()
  state.isPlaying = false
  state.playingClipId = null
  if (resetPlayhead) {
    const clip = getActiveClip()
    state.playheadSec = clip ? clip.trimStart : 0
  }
  renderDeviceSelectors()
  renderClipList()
  renderTransportState()
  drawWaveform()
}

async function startPlaybackNow(clip, fromSec) {
  const seq = ++playSeq
  stopPlayback(false, { keepSeq: true })
  if (!clip || !clip.ready) {
    showToast('音频缓存不可用，请重新导入')
    return
  }

  try {
    const vCtx = await ensureVirtualContext()
    if (seq !== playSeq) return

    const mCtx = await ensureMonitorContext()
    if (seq !== playSeq) return

    const vBuf = await decodeClipBufferForContext(clip, vCtx)
    if (seq !== playSeq) return

    let mBuf = null
    if (mCtx) {
      mBuf = mCtx.sampleRate === vCtx.sampleRate ? vBuf : await decodeClipBufferForContext(clip, mCtx)
      if (seq !== playSeq) return
    }

    const trimStart = Math.max(0, Math.min(clip.trimStart || 0, vBuf.duration - 0.05))
    const trimEnd = Math.max(trimStart + 0.05, Math.min(clip.trimEnd || vBuf.duration, vBuf.duration))
    const startOffset =
      typeof fromSec === 'number' && fromSec >= trimStart && fromSec < trimEnd - 0.05
        ? fromSec
        : trimStart
    const segDur = Math.max(0.05, trimEnd - startOffset)
    const effRate = getEffectiveRate(clip)
    const clipVol = typeof clip.volume === 'number' ? clip.volume : 1

    const vSource = vCtx.createBufferSource()
    vSource.buffer = vBuf
    vSource.playbackRate.value = effRate
    vSource.loop = state.loop
    if (state.loop) {
      vSource.loopStart = trimStart
      vSource.loopEnd = trimEnd
    }
    const vFx = buildFxChain(vCtx, clip.fx || 'normal')
    virtualGainNode.gain.value = clipVol
    vSource.connect(vFx.input)
    vFx.output.connect(virtualGainNode)

    let mSource = null
    let mFx = null
    if (mCtx && mBuf && monitorGainNode) {
      mSource = mCtx.createBufferSource()
      mSource.buffer = mBuf
      mSource.playbackRate.value = effRate
      mSource.loop = state.loop
      if (state.loop) {
        mSource.loopStart = trimStart
        mSource.loopEnd = trimEnd
      }
      mFx = buildFxChain(mCtx, clip.fx || 'normal')
      monitorGainNode.gain.value = clipVol * Math.max(0, Math.min(1, state.monitorVolume))
      mSource.connect(mFx.input)
      mFx.output.connect(monitorGainNode)
    }

    activeVirtualSource = vSource
    activeVirtualFx = vFx
    activeMonitorSource = mSource
    activeMonitorFx = mFx
    state.isPlaying = true
    state.playingClipId = clip.id
    playStartedAtCtxTime = vCtx.currentTime
    playOffsetSec = startOffset
    playSegmentEnd = trimEnd
    playEffectiveRate = effRate
    state.playheadSec = startOffset

    vSource.onended = () => {
      if (activeVirtualSource === vSource) {
        stopActiveSources()
        state.isPlaying = false
        state.playingClipId = null
        state.playheadSec = trimStart
        renderDeviceSelectors()
        renderClipList()
        renderTransportState()
        drawWaveform()
      }
    }

    // Start virtual and monitor streams back-to-back in the same turn for tight sync
    if (state.loop) {
      vSource.start(0, startOffset)
      if (mSource) mSource.start(0, startOffset)
    } else {
      vSource.start(0, startOffset, segDur)
      if (mSource) mSource.start(0, startOffset, segDur)
    }

    renderDeviceSelectors()
    renderClipList()
    renderTransportState()
    ensureMeterLoop()

    void runBackend({ action: 'record_play', id: clip.id }).catch(() => {})
  } catch (err) {
    if (seq === playSeq) {
      stopPlayback(false)
      showToast(`播放失败: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}

function triggerPlayClip(clip, options = {}) {
  if (!clip) return
  if (state.countdownRemaining > 0) {
    cancelCountdown()
    renderTransportState()
    return
  }
  if (state.isPlaying && state.playingClipId === clip.id && !options.forceRestart) {
    stopPlayback(true)
    return
  }

  state.activeId = clip.id
  renderClipList()
  renderActiveDeck()

  const delay = options.skipDelay ? 0 : state.delaySec
  if (delay > 0) {
    stopPlayback(false)
    const targetEnd = Date.now() + delay * 1000
    state.countdownRemaining = delay
    renderTransportState()
    countdownTimer = setInterval(() => {
      const rem = (targetEnd - Date.now()) / 1000
      if (rem <= 0.05) {
        cancelCountdown()
        void startPlaybackNow(clip, options.fromSec)
      } else {
        state.countdownRemaining = rem
        renderTransportState()
      }
    }, 80)
  } else {
    void startPlaybackNow(clip, options.fromSec)
  }
}

// ============================================================================
// Live Loopback Verification (Virtual Mic Input Meter)
// ============================================================================

function stopLoopbackCheck() {
  if (loopbackStream) {
    loopbackStream.getTracks().forEach((t) => t.stop())
    loopbackStream = null
  }
  if (loopbackCtx) {
    void loopbackCtx.close().catch(() => {})
    loopbackCtx = null
  }
  loopbackAnalyser = null
  state.loopbackActive = false
  state.loopbackDetectedSignal = false
  $('loopbackBtn').textContent = '开启自检'
  $('loopbackBadge').className = 'badge'
  $('loopbackBadge').textContent = '未开启'
  $('micMeterFill').style.width = '0%'
}

async function startLoopbackCheck() {
  stopLoopbackCheck()
  const deviceId = state.loopbackInputId
  if (!deviceId) {
    showToast('未检测到可用的录音设备')
    return
  }
  try {
    loopbackStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: { exact: deviceId },
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false
      }
    })
    loopbackCtx = new AudioContext()
    const src = loopbackCtx.createMediaStreamSource(loopbackStream)
    loopbackAnalyser = loopbackCtx.createAnalyser()
    loopbackAnalyser.fftSize = 256
    loopbackAnalyser.smoothingTimeConstant = 0.72
    loopbackDataArr = new Uint8Array(loopbackAnalyser.fftSize)
    src.connect(loopbackAnalyser)

    state.loopbackActive = true
    state.loopbackDetectedSignal = false
    $('loopbackBtn').textContent = '关闭自检'
    $('loopbackBadge').className = 'badge warn'
    $('loopbackBadge').textContent = '等待音频信号'
    ensureMeterLoop()
  } catch (err) {
    showToast(`打开麦克风自检失败: ${err instanceof Error ? err.message : String(err)}`)
  }
}

function computeRmsPercent(analyser, buf) {
  if (!analyser || !buf) return { pct: 0, db: -Infinity }
  analyser.getByteTimeDomainData(buf)
  let sum = 0
  for (let i = 0; i < buf.length; i++) {
    const v = (buf[i] - 128) / 128
    sum += v * v
  }
  const rms = Math.sqrt(sum / buf.length)
  const db = rms > 0.0001 ? 20 * Math.log10(rms) : -Infinity
  const pct = Math.min(100, Math.max(0, Math.round(rms * 240)))
  return { pct, db }
}

function ensureMeterLoop() {
  if (rafId !== null) return
  const tick = () => {
    const clip = getActiveClip()

    // Update output meter & playhead
    if (state.isPlaying && virtualCtx && clip && state.playingClipId === clip.id) {
      const elapsed = (virtualCtx.currentTime - playStartedAtCtxTime) * playEffectiveRate
      const trimStart = clip.trimStart || 0
      const segLen = Math.max(0.05, playSegmentEnd - trimStart)
      if (state.loop) {
        const rel = (playOffsetSec - trimStart + elapsed) % segLen
        state.playheadSec = trimStart + rel
      } else {
        state.playheadSec = Math.min(playSegmentEnd, playOffsetSec + elapsed)
      }
      $('playheadText').textContent = fmtSec(state.playheadSec)
      drawWaveform()

      const outM = computeRmsPercent(outAnalyser, outDataArr)
      $('outMeterFill').style.width = `${outM.pct}%`
      $('outDbText').textContent = Number.isFinite(outM.db) ? `${outM.db.toFixed(1)} dB` : '-∞ dB'
    } else {
      $('outMeterFill').style.width = '0%'
      $('outDbText').textContent = '-∞ dB'
    }

    // Update loopback mic meter
    if (state.loopbackActive && loopbackAnalyser) {
      const micM = computeRmsPercent(loopbackAnalyser, loopbackDataArr)
      $('micMeterFill').style.width = `${micM.pct}%`
      if (micM.pct >= 4) {
        if (!state.loopbackDetectedSignal) {
          state.loopbackDetectedSignal = true
          $('loopbackBadge').className = 'badge ok'
          $('loopbackBadge').textContent = '✓ 已打通'
          renderDeviceSelectors()
        }
      }
    }

    if (state.isPlaying || state.loopbackActive) {
      rafId = requestAnimationFrame(tick)
    } else {
      rafId = null
    }
  }
  rafId = requestAnimationFrame(tick)
}

// ============================================================================
// Waveform Canvas & Interactive Trimming
// ============================================================================

function drawWaveform() {
  const clip = getActiveClip()
  const canvas = $('waveCanvas')
  const wrap = $('waveWrap')
  if (!clip || !canvas || !wrap) return

  const rect = wrap.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return
  const dpr = window.devicePixelRatio || 1
  const w = Math.round(rect.width)
  const h = Math.round(rect.height)
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(h * dpr)
  }

  const ctx = canvas.getContext('2d')
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)

  const dur = Math.max(0.05, clip.durationSec || 1)
  const startRatio = Math.max(0, Math.min(1, (clip.trimStart || 0) / dur))
  const endRatio = Math.max(startRatio, Math.min(1, (clip.trimEnd || dur) / dur))
  const playRatio = Math.max(0, Math.min(1, (state.playheadSec || 0) / dur))

  const startX = startRatio * w
  const endX = endRatio * w
  const playX = playRatio * w

  const isDark = document.documentElement.classList.contains('dark')

  // Active trim selection background
  ctx.fillStyle = isDark ? 'rgba(245, 158, 11, 0.08)' : 'rgba(245, 158, 11, 0.1)'
  ctx.fillRect(startX, 0, Math.max(0, endX - startX), h)

  // Draw waveform bars
  const peaks = Array.isArray(clip.peaks) && clip.peaks.length > 0 ? clip.peaks : [0.3]
  const barStep = w / peaks.length
  const barW = Math.max(1.5, barStep - 1.4)
  const midY = h / 2

  for (let i = 0; i < peaks.length; i++) {
    const x = i * barStep
    const centerRatio = (i + 0.5) / peaks.length
    const inTrim = centerRatio >= startRatio && centerRatio <= endRatio
    const played = state.isPlaying && inTrim && centerRatio <= playRatio
    const barH = Math.max(4, peaks[i] * (h - 24))

    if (played) {
      ctx.fillStyle = '#f59e0b'
    } else if (inTrim) {
      ctx.fillStyle = isDark ? 'rgba(244, 244, 246, 0.72)' : 'rgba(24, 24, 27, 0.72)'
    } else {
      ctx.fillStyle = isDark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(9, 9, 11, 0.16)'
    }
    ctx.fillRect(x, midY - barH / 2, barW, barH)
  }

  // Playhead line
  ctx.fillStyle = '#f59e0b'
  ctx.fillRect(playX - 1, 0, 2, h)

  // Position trim handles
  $('handleStart').style.left = `${startRatio * 100}%`
  $('handleEnd').style.left = `${endRatio * 100}%`
}

let activeTrimDrag = null // 'start' | 'end'
let saveTrimTimer = null

function updateTrimReadouts(clip) {
  if (!clip) return
  const trimStart = clip.trimStart || 0
  const trimEnd = clip.trimEnd || clip.durationSec
  const effRate = getEffectiveRate(clip)
  const effDur = Math.max(0.1, (trimEnd - trimStart) / effRate)

  $('trimRangeText').textContent = `${fmtSec(trimStart)} ~ ${fmtSec(trimEnd)}`
  $('effectiveDurText').textContent = `${effDur.toFixed(1)}s`
  $('playheadText').textContent = fmtSec(state.playheadSec)
  $('totalDurText').textContent = fmtSec(clip.durationSec)

  const badge = $('wechatLimitBadge')
  const fitBtn = $('fitWechatBtn')
  if (effDur <= 60) {
    badge.className = 'badge ok'
    badge.textContent = `微信适配 (${effDur.toFixed(1)}s / 60s)`
    fitBtn.style.display = 'none'
  } else {
    badge.className = 'badge warn'
    badge.textContent = `超微信 60s 上限 (${effDur.toFixed(1)}s)`
    fitBtn.style.display = ''
  }
}

function schedulePersistClip(clip) {
  clearTimeout(saveTrimTimer)
  saveTrimTimer = setTimeout(() => {
    void runBackend({
      action: 'update_clip',
      id: clip.id,
      name: clip.name,
      trimStart: clip.trimStart,
      trimEnd: clip.trimEnd,
      volume: clip.volume,
      speed: clip.speed,
      fx: clip.fx
    }).catch(() => {})
  }, 260)
}

function setupWaveformInteractions() {
  const wrap = $('waveWrap')
  const hStart = $('handleStart')
  const hEnd = $('handleEnd')

  hStart.onpointerdown = (e) => {
    e.stopPropagation()
    activeTrimDrag = 'start'
    hStart.setPointerCapture(e.pointerId)
  }
  hEnd.onpointerdown = (e) => {
    e.stopPropagation()
    activeTrimDrag = 'end'
    hEnd.setPointerCapture(e.pointerId)
  }

  window.addEventListener('pointermove', (e) => {
    if (!activeTrimDrag) return
    const clip = getActiveClip()
    if (!clip) return
    const rect = wrap.getBoundingClientRect()
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)))
    const sec = Number((ratio * clip.durationSec).toFixed(2))
    if (activeTrimDrag === 'start') {
      clip.trimStart = Math.max(0, Math.min(sec, (clip.trimEnd || clip.durationSec) - 0.2))
      if (state.playheadSec < clip.trimStart) state.playheadSec = clip.trimStart
    } else {
      clip.trimEnd = Math.min(clip.durationSec, Math.max(sec, (clip.trimStart || 0) + 0.2))
      if (state.playheadSec > clip.trimEnd) state.playheadSec = clip.trimEnd
    }
    updateTrimReadouts(clip)
    drawWaveform()
    schedulePersistClip(clip)
  })

  window.addEventListener('pointerup', () => {
    if (activeTrimDrag) {
      activeTrimDrag = null
      renderClipList()
    }
  })

  wrap.onclick = (e) => {
    if (e.target === hStart || e.target === hEnd) return
    const clip = getActiveClip()
    if (!clip) return
    const rect = wrap.getBoundingClientRect()
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)))
    const targetSec = Math.max(
      clip.trimStart || 0,
      Math.min(clip.trimEnd || clip.durationSec, ratio * clip.durationSec)
    )
    state.playheadSec = targetSec
    updateTrimReadouts(clip)
    drawWaveform()
    if (state.isPlaying && state.playingClipId === clip.id) {
      void startPlaybackNow(clip, targetSec)
    }
  }
}

// ============================================================================
// Render UI
// ============================================================================

function renderClipList() {
  const listEl = $('clipList')
  const q = state.query.trim().toLowerCase()
  const filtered = state.clips.filter((c) => {
    if (state.filter === 'fav' && !c.favorite) return false
    if (state.filter === 'wechat') {
      const eff = ((c.trimEnd || c.durationSec) - (c.trimStart || 0)) / getEffectiveRate(c)
      if (eff > 60) return false
    }
    if (!q) return true
    return `${c.name} ${c.sourceName || ''}`.toLowerCase().includes(q)
  })

  if (filtered.length === 0) {
    listEl.innerHTML = `
      <div class="drop-hint" id="emptyListDrop">
        ${
          state.clips.length === 0
            ? '暂无语音片段<br/>点击此处或直接把 MP3 / WAV / M4A / MP4 拖进窗口即可导入'
            : '当前筛选下没有匹配的语音片段'
        }
      </div>
    `
    const dropBtn = $('emptyListDrop')
    if (dropBtn && state.clips.length === 0) {
      dropBtn.onclick = () => void handlePickAudioFiles()
    }
    return
  }

  listEl.innerHTML = filtered
    .map((c) => {
      const isActive = c.id === state.activeId
      const isPlaying = state.isPlaying && state.playingClipId === c.id
      const eff = ((c.trimEnd || c.durationSec) - (c.trimStart || 0)) / getEffectiveRate(c)
      return `
        <div class="clip-card ${isActive ? 'active' : ''} ${isPlaying ? 'playing' : ''}" data-clip-id="${esc(c.id)}">
          <button class="clip-play-btn" data-act="play" type="button" title="${isPlaying ? '停止播放' : '立即投放到虚拟麦克风'}">
            ${isPlaying ? '⏹' : '▶'}
          </button>
          <div class="clip-meta">
            <div class="clip-name" title="${esc(c.name)}">${esc(c.name)}</div>
            <div class="clip-sub">
              <span>${fmtShort(eff)}</span>
              <span class="badge ${eff <= 60 ? 'ok' : 'warn'}">${eff <= 60 ? '≤60s' : '>60s'}</span>
              ${c.fx && c.fx !== 'normal' ? `<span class="badge">${esc(FX_LABELS[c.fx] || c.fx)}</span>` : ''}
            </div>
          </div>
          <div class="clip-tools">
            <button class="icon-btn ${c.favorite ? 'fav' : ''}" data-act="fav" type="button" title="收藏">★</button>
            <button class="icon-btn del" data-act="del" type="button" title="删除">✕</button>
          </div>
        </div>
      `
    })
    .join('')

  listEl.querySelectorAll('.clip-card').forEach((card) => {
    const id = card.dataset.clipId
    const clip = state.clips.find((x) => x.id === id)
    if (!clip) return
    card.onclick = (e) => {
      const btn = e.target.closest('[data-act]')
      if (btn) {
        e.stopPropagation()
        const act = btn.dataset.act
        if (act === 'play') {
          triggerPlayClip(clip)
        } else if (act === 'fav') {
          clip.favorite = !clip.favorite
          renderClipList()
          void runBackend({ action: 'update_clip', id: clip.id, favorite: clip.favorite }).catch(() => {})
        } else if (act === 'del') {
          if (state.playingClipId === clip.id) stopPlayback(true)
          evictClipCache(clip.id)
          void runBackend({ action: 'remove_clip', id: clip.id }).then((res) => {
            state.clips = res.clips || []
            if (state.activeId === clip.id) {
              state.activeId = state.clips[0]?.id || null
            }
            renderClipList()
            renderActiveDeck()
          })
        }
        return
      }
      state.activeId = clip.id
      state.playheadSec = clip.trimStart || 0
      renderClipList()
      renderActiveDeck()
    }
  })
}

function renderTransportState() {
  const btn = $('mainPlayBtn')
  const clip = getActiveClip()
  if (!btn) return
  if (state.countdownRemaining > 0) {
    btn.className = 'big-play-btn countdown'
    btn.textContent = `⏳ ${state.countdownRemaining.toFixed(1)}s 后投放（点击取消）`
  } else if (state.isPlaying && clip && state.playingClipId === clip.id) {
    btn.className = 'big-play-btn active'
    btn.textContent = '⏹ 停止投放虚拟麦克风'
  } else {
    btn.className = 'big-play-btn'
    btn.textContent =
      state.delaySec > 0
        ? `▶ 延迟 ${state.delaySec}s 投放到虚拟麦克风`
        : '▶ 投放到虚拟麦克风'
  }
}

function renderActiveDeck() {
  const clip = getActiveClip()
  if (!clip) {
    $('emptyDeck').style.display = 'flex'
    $('activeDeck').style.display = 'none'
    return
  }

  $('emptyDeck').style.display = 'none'
  $('activeDeck').style.display = 'flex'

  $('clipTitleInput').value = clip.name
  $('volRange').value = String(clip.volume ?? 1)
  $('volValText').textContent = `${Math.round((clip.volume ?? 1) * 100)}%`
  $('speedRange').value = String(clip.speed ?? 1)
  $('speedValText').textContent = `${Number(clip.speed ?? 1).toFixed(2)}x`
  $('fxValText').textContent = FX_LABELS[clip.fx || 'normal'] || '原声'
  $('fxPills').querySelectorAll('[data-fx]').forEach((b) => {
    b.classList.toggle('active', b.dataset.fx === (clip.fx || 'normal'))
  })
  $('loopCheckbox').checked = state.loop
  $('delayPills').querySelectorAll('[data-delay]').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.delay) === state.delaySec)
  })

  if (state.playheadSec < (clip.trimStart || 0) || state.playheadSec > (clip.trimEnd || clip.durationSec)) {
    state.playheadSec = clip.trimStart || 0
  }

  updateTrimReadouts(clip)
  renderTransportState()
  requestAnimationFrame(drawWaveform)
}

// ============================================================================
// Import Flows (Pick Paths / Drag-Drop / Fallback Input)
// ============================================================================

async function importLocalPaths(paths) {
  if (!paths || paths.length === 0) return
  showToast(`正在转码并解析波形（共 ${paths.length} 个文件）...`)
  try {
    const res = await runBackend({ action: 'import_paths', paths })
    state.clips = res.clips || []
    if (res.createdIds?.[0]) {
      state.activeId = res.createdIds[0]
      state.playheadSec = 0
    }
    renderClipList()
    renderActiveDeck()
    showToast(`已成功导入 ${res.importedCount} 个语音片段`)
  } catch (err) {
    showToast(`导入失败: ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function handlePickAudioFiles() {
  if (typeof window.toolboxPlugin?.pickPaths === 'function') {
    const picked = await window.toolboxPlugin.pickPaths({
      title: '选择音频或视频文件导入虚拟麦克风',
      mode: 'file',
      filters: [
        {
          name: '音频与视频文件',
          extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wma', 'amr', 'webm', 'mp4', 'mov', 'mkv', 'avi']
        }
      ]
    })
    if (picked && picked.length > 0) {
      await importLocalPaths(picked)
    }
    return
  }
  $('fileFallbackInput').click()
}

async function loadClipsFromBackend() {
  try {
    const res = await runBackend({ action: 'list' })
    state.clips = res.clips || []
    if (!state.activeId || !state.clips.some((c) => c.id === state.activeId)) {
      state.activeId = state.clips[0]?.id || null
    }
    renderClipList()
    renderActiveDeck()
  } catch (err) {
    showToast(`加载语音库失败: ${err instanceof Error ? err.message : String(err)}`)
  }
}

// ============================================================================
// Event Wiring
// ============================================================================

$('virtualSinkSelect').onchange = async (e) => {
  state.virtualSinkId = e.target.value
  persistPrefs()
  renderDeviceSelectors()
  await applySinkRouting()
}

$('monitorToggle').onchange = async (e) => {
  state.monitorEnabled = e.target.checked
  persistPrefs()
  renderDeviceSelectors()
  await applySinkRouting()
}

$('monitorSinkSelect').onchange = async (e) => {
  state.monitorSinkId = e.target.value
  persistPrefs()
  await applySinkRouting()
}

$('monitorVolRange').oninput = (e) => {
  state.monitorVolume = Number(e.target.value)
  if (monitorGainNode) {
    const playingClip = state.clips.find((c) => c.id === state.playingClipId)
    const clipVol = typeof playingClip?.volume === 'number' ? playingClip.volume : 1
    monitorGainNode.gain.value = state.monitorEnabled ? clipVol * state.monitorVolume : 0
  }
  persistPrefs()
}

$('loopbackInputSelect').onchange = (e) => {
  state.loopbackInputId = e.target.value
  persistPrefs()
  if (state.loopbackActive) {
    void startLoopbackCheck()
  }
}

$('loopbackBtn').onclick = () => {
  if (state.loopbackActive) stopLoopbackCheck()
  else void startLoopbackCheck()
}

$('refreshDevicesBtn').onclick = () => void refreshAudioDevices(true)

const openSoundPanel = () => {
  void runBackend({ action: 'open_sound_settings', tab: 'recording' }).catch(() => {
    void window.toolboxPlugin?.openExternal?.('ms-settings:sound')
  })
}
$('openSoundPanelBtn').onclick = openSoundPanel
$('guideSoundPanelBtn').onclick = openSoundPanel

const openGuide = () => $('guideModal').classList.add('open')
const closeGuide = () => $('guideModal').classList.remove('open')
$('openGuideBtn').onclick = openGuide
$('bannerOpenGuideBtn').onclick = openGuide
$('emptyGuideBtn').onclick = openGuide
$('closeGuideBtn').onclick = closeGuide
$('guideModal').onclick = (e) => {
  if (e.target === $('guideModal')) closeGuide()
}
$('bannerDismissBtn').onclick = () => {
  state.warnDismissed = true
  $('driverWarnStrip').classList.remove('show')
}
$('openVbCableSiteBtn').onclick = () => {
  if (typeof window.toolboxPlugin?.openExternal === 'function') {
    void window.toolboxPlugin.openExternal('https://vb-audio.com/Cable/')
  } else {
    void window.toolboxPlugin?.copyText?.('https://vb-audio.com/Cable/')
    showToast('已复制 VB-Cable 官网链接：https://vb-audio.com/Cable/')
  }
}

$('importBtn').onclick = () => void handlePickAudioFiles()
$('emptyImportBtn').onclick = () => void handlePickAudioFiles()

$('fileFallbackInput').onchange = async (e) => {
  const files = Array.from(e.target.files || [])
  e.target.value = ''
  for (const f of files) {
    const arr = new Uint8Array(await f.arrayBuffer())
    let bin = ''
    for (let i = 0; i < arr.length; i += 0x8000) {
      bin += String.fromCharCode(...arr.subarray(i, i + 0x8000))
    }
    const res = await runBackend({ action: 'import_base64', fileName: f.name, dataBase64: btoa(bin) })
    state.clips = res.clips || []
    if (res.createdId) state.activeId = res.createdId
  }
  renderClipList()
  renderActiveDeck()
}

let searchTimer = null
$('searchInput').oninput = (e) => {
  clearTimeout(searchTimer)
  const val = e.target.value
  searchTimer = setTimeout(() => {
    state.query = val
    renderClipList()
  }, 80)
}

document.querySelectorAll('.filter-tab').forEach((btn) => {
  btn.onclick = () => {
    state.filter = btn.dataset.filter
    document.querySelectorAll('.filter-tab').forEach((b) => b.classList.toggle('active', b === btn))
    renderClipList()
  }
})

$('clipTitleInput').onchange = (e) => {
  const clip = getActiveClip()
  if (!clip) return
  const next = e.target.value.trim()
  if (!next) {
    e.target.value = clip.name
    return
  }
  clip.name = next
  renderClipList()
  schedulePersistClip(clip)
}

$('resetTrimBtn').onclick = () => {
  const clip = getActiveClip()
  if (!clip) return
  clip.trimStart = 0
  clip.trimEnd = clip.durationSec
  state.playheadSec = 0
  updateTrimReadouts(clip)
  drawWaveform()
  renderClipList()
  schedulePersistClip(clip)
}

$('fitWechatBtn').onclick = () => {
  const clip = getActiveClip()
  if (!clip) return
  const maxRawSpan = 59 * getEffectiveRate(clip)
  clip.trimEnd = Math.min(clip.durationSec, (clip.trimStart || 0) + maxRawSpan)
  updateTrimReadouts(clip)
  drawWaveform()
  renderClipList()
  schedulePersistClip(clip)
  showToast('已将片段裁剪到微信 60 秒语音上限内')
}

$('mainPlayBtn').onclick = () => {
  const clip = getActiveClip()
  if (!clip) return
  triggerPlayClip(clip)
}

$('loopCheckbox').onchange = (e) => {
  state.loop = e.target.checked
  persistPrefs()
  if (state.isPlaying) {
    const playingClip = state.clips.find((c) => c.id === state.playingClipId)
    if (playingClip) {
      if (state.loop) {
        // Restart seamlessly from current playhead without finite end-duration so looping works immediately
        void startPlaybackNow(playingClip, state.playheadSec)
      } else {
        if (activeVirtualSource) activeVirtualSource.loop = false
        if (activeMonitorSource) activeMonitorSource.loop = false
      }
    }
  }
}

$('delayPills').querySelectorAll('[data-delay]').forEach((btn) => {
  btn.onclick = () => {
    state.delaySec = Number(btn.dataset.delay) || 0
    persistPrefs()
    $('delayPills').querySelectorAll('[data-delay]').forEach((b) => b.classList.toggle('active', b === btn))
    renderTransportState()
  }
})

$('volRange').oninput = (e) => {
  const clip = getActiveClip()
  if (!clip) return
  clip.volume = Number(e.target.value)
  $('volValText').textContent = `${Math.round(clip.volume * 100)}%`
  if (state.playingClipId === clip.id) {
    if (virtualGainNode) virtualGainNode.gain.value = clip.volume
    if (monitorGainNode && state.monitorEnabled) {
      monitorGainNode.gain.value = clip.volume * Math.max(0, Math.min(1, state.monitorVolume))
    }
  }
  schedulePersistClip(clip)
}

$('speedRange').oninput = (e) => {
  const clip = getActiveClip()
  if (!clip) return
  clip.speed = Number(e.target.value)
  $('speedValText').textContent = `${clip.speed.toFixed(2)}x`
  if (activeVirtualSource && state.playingClipId === clip.id && virtualCtx) {
    playOffsetSec = state.playheadSec
    playStartedAtCtxTime = virtualCtx.currentTime
    playEffectiveRate = getEffectiveRate(clip)
    activeVirtualSource.playbackRate.value = playEffectiveRate
    if (activeMonitorSource) {
      activeMonitorSource.playbackRate.value = playEffectiveRate
    }
  }
  updateTrimReadouts(clip)
  renderClipList()
  schedulePersistClip(clip)
}

$('fxPills').querySelectorAll('[data-fx]').forEach((btn) => {
  btn.onclick = () => {
    const clip = getActiveClip()
    if (!clip) return
    clip.fx = btn.dataset.fx
    $('fxValText').textContent = FX_LABELS[clip.fx] || '原声'
    $('fxPills').querySelectorAll('[data-fx]').forEach((b) => b.classList.toggle('active', b === btn))
    updateTrimReadouts(clip)
    renderClipList()
    schedulePersistClip(clip)
    if (state.isPlaying && state.playingClipId === clip.id) {
      void startPlaybackNow(clip, state.playheadSec)
    }
  }
})

// Keyboard Space to toggle play/stop when not typing in inputs
window.addEventListener('keydown', (e) => {
  if (e.code !== 'Space') return
  const tag = document.activeElement?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
  e.preventDefault()
  const clip = getActiveClip()
  if (clip) triggerPlayClip(clip)
})

// Native Drag-In Audio/Video Files via ToolBox Host Bridge
if (typeof window.toolboxPlugin?.onFilesDrop === 'function') {
  window.toolboxPlugin.onFilesDrop((paths) => {
    void importLocalPaths(paths)
  })
}

// Global Hotkey Zero-Param Actions (works even when ToolBox is in background!)
window.toolboxPlugin?.onAction?.((actionId) => {
  if (actionId === 'stop-all') {
    stopPlayback(true)
  } else if (actionId === 'play-toggle') {
    const clip = getActiveClip() || state.clips[0]
    if (clip) triggerPlayClip(clip, { skipDelay: true })
  }
})

// MCP Live Refresh (when external AI imports a TTS/audio clip via MCP)
window.toolboxPlugin?.onMcpDataChanged?.(() => {
  void loadClipsFromBackend()
})

// Hot-plug audio devices listener (rebind fresh native sample rate when idle)
navigator.mediaDevices?.addEventListener?.('devicechange', () => {
  if (!state.isPlaying) {
    void disposeVirtualContext()
    void disposeMonitorContext()
  }
  void refreshAudioDevices(false)
})

window.addEventListener('resize', () => {
  requestAnimationFrame(drawWaveform)
})

window.addEventListener('beforeunload', () => {
  stopActiveSources()
  stopLoopbackCheck()
  void disposeVirtualContext()
  void disposeMonitorContext()
})

setupWaveformInteractions()
void Promise.all([refreshAudioDevices(false), loadClipsFromBackend()])
