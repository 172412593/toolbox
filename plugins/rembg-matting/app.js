const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff']
const VIDEO_EXTS = ['mp4', 'mov', 'webm', 'mkv', 'avi', 'flv', 'm4v', 'ts']
const PROGRESS_PREFIX = '__REMBG_PROGRESS__:'

const $ = (id) => document.getElementById(id)

let mode = 'image' // 'image' | 'video'
let sourcePath = ''
let sourceName = ''
let videoInfo = null
let cachedModels = {}
let running = false
let lastResult = null
let videoPreviewWhich = 'src' // 'src' | 'out'
let comparePercent = 52
let currentBgClass = 'bg-checker'

let toastTimer = null
function showToast(msg) {
  const el = $('toast')
  el.textContent = msg
  el.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200)
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

function splitPath(p) {
  const norm = String(p || '').replace(/\\/g, '/')
  const idx = norm.lastIndexOf('/')
  const dir = idx > 0 ? p.slice(0, idx) : ''
  const name = idx >= 0 ? norm.slice(idx + 1) : p
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  return { dir, name, stem }
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function updateModelBadge() {
  const model = $('modelSelect').value
  const badge = $('modelCacheBadge')
  if (cachedModels[model]) {
    badge.textContent = '模型已缓存'
    badge.className = 'badge ok'
  } else {
    badge.textContent = '首次需下载'
    badge.className = 'badge'
  }
}

function setMode(nextMode) {
  if (running) return
  mode = nextMode
  sourcePath = ''
  sourceName = ''
  videoInfo = null
  lastResult = null
  videoPreviewWhich = 'src'

  $('modeImageBtn').classList.toggle('active', mode === 'image')
  $('modeVideoBtn').classList.toggle('active', mode === 'video')
  $('imageControls').style.display = mode === 'image' ? 'flex' : 'none'
  $('videoControls').style.display = mode === 'video' ? 'flex' : 'none'
  $('videoPreviewSeg').style.display = 'none'
  $('exportActions').style.display = 'none'
  $('resultSummary').style.display = 'none'
  $('errorBox').style.display = 'none'
  $('panelTitle').textContent = mode === 'image' ? '图片抠图参数' : '视频抠图参数'
  $('runBtn').textContent = mode === 'image' ? '开始 AI 图片抠图' : '开始视频逐帧抠图'
  $('runBtn').disabled = true

  renderStage()
}

function renderStage() {
  const stage = $('stageCanvas')
  stage.className = `stage-canvas ${currentBgClass}`
  stage.innerHTML = ''

  if (!sourcePath) {
    const card = document.createElement('div')
    card.className = 'empty-card'
    card.innerHTML = `
      <div class="empty-icon">${mode === 'image' ? '✂' : '🎬'}</div>
      <div class="empty-title">${mode === 'image' ? '选择本地图片，一键 AI 去背景' : '选择本地视频，逐帧 AI 抠图导出透明 WebM'}</div>
      <div class="empty-desc">
        ${
          mode === 'image'
            ? '支持 PNG / JPG / WebP / BMP · 离线本地推理 · 完成后可拖动滑块对比抠图效果'
            : '支持 MP4 / MOV / WebM / MKV · 流式管道直出带 Alpha 通道的 VP9/VP8 WebM（可直接丢进「视频转 GIF」导出透明 GIF）'
        }
      </div>
      <button class="btn btn-primary btn-sm" type="button" style="margin-top:6px;">
        ${mode === 'image' ? '选择本地图片' : '选择本地视频'}
      </button>
    `
    card.onclick = pickSourceFile
    stage.appendChild(card)
    $('stageMeta').textContent = mode === 'image' ? '尚未选择图片' : '尚未选择视频'
    return
  }

  const srcUrl = window.toolboxPlugin.getMediaUrl(sourcePath)

  if (mode === 'image') {
    if (lastResult && lastResult.kind === 'image' && lastResult.outputPath) {
      const outUrl = `${window.toolboxPlugin.getMediaUrl(lastResult.outputPath)}&t=${Date.now()}`
      const box = document.createElement('div')
      box.className = 'compare-box'
      box.innerHTML = `
        <img id="resultImg" class="compare-img" src="${escapeHtml(outUrl)}" crossorigin="anonymous" alt="Matted Result" />
        <div id="compareOverlay" class="compare-overlay" style="clip-path: inset(0 ${100 - comparePercent}% 0 0);">
          <img src="${escapeHtml(srcUrl)}" alt="Original" />
        </div>
        <div id="compareDivider" class="compare-divider" style="left:${comparePercent}%;">
          <div class="compare-knob">⇄</div>
        </div>
        <div class="compare-tag left">原图</div>
        <div class="compare-tag right">抠图结果</div>
      `

      const updateSlider = (clientX) => {
        const rect = box.getBoundingClientRect()
        if (rect.width <= 0) return
        comparePercent = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100))
        box.querySelector('#compareOverlay').style.clipPath = `inset(0 ${100 - comparePercent}% 0 0)`
        box.querySelector('#compareDivider').style.left = `${comparePercent}%`
      }

      let dragging = false
      box.addEventListener('pointerdown', (e) => {
        dragging = true
        box.setPointerCapture(e.pointerId)
        updateSlider(e.clientX)
      })
      box.addEventListener('pointermove', (e) => {
        if (dragging) updateSlider(e.clientX)
      })
      box.addEventListener('pointerup', () => {
        dragging = false
      })

      stage.appendChild(box)
      $('stageMeta').textContent = `${sourceName} · ${lastResult.width}×${lastResult.height} · 成品 ${formatBytes(lastResult.sizeBytes)} · 耗时 ${(lastResult.durationMs / 1000).toFixed(2)}s`
    } else {
      const img = document.createElement('img')
      img.className = 'preview-media'
      img.src = srcUrl
      stage.appendChild(img)
      $('stageMeta').textContent = `已加载图片：${sourceName}`
    }
    return
  }

  // Video mode
  const hasOutVideo =
    lastResult &&
    lastResult.kind === 'video' &&
    lastResult.outputPath &&
    lastResult.outputFormat !== 'png-seq'

  $('videoPreviewSeg').style.display = hasOutVideo ? 'inline-flex' : 'none'
  $('showSrcVideoBtn').classList.toggle('active', videoPreviewWhich === 'src')
  $('showOutVideoBtn').classList.toggle('active', videoPreviewWhich === 'out')

  if (lastResult && lastResult.kind === 'video' && lastResult.outputFormat === 'png-seq') {
    const card = document.createElement('div')
    card.className = 'empty-card'
    card.style.cursor = 'default'
    card.innerHTML = `
      <div class="empty-icon">📁</div>
      <div class="empty-title">PNG 透明序列帧已生成（共 ${lastResult.framesProcessed} 帧）</div>
      <div class="empty-desc" style="font-family:var(--mono);word-break:break-all;">${escapeHtml(lastResult.outputPath)}</div>
      <button id="openSeqBtn" class="btn btn-primary btn-sm" type="button" style="margin-top:6px;">打开序列帧文件夹</button>
    `
    card.querySelector('#openSeqBtn').onclick = () => window.toolboxPlugin.openPath(lastResult.outputPath)
    stage.appendChild(card)
    return
  }

  const video = document.createElement('video')
  video.className = 'preview-media'
  video.controls = true
  video.loop = true
  video.playsInline = true
  video.src =
    hasOutVideo && videoPreviewWhich === 'out'
      ? `${window.toolboxPlugin.getMediaUrl(lastResult.outputPath)}&t=${Date.now()}`
      : srcUrl
  stage.appendChild(video)

  if (videoInfo) {
    $('stageMeta').textContent = `${sourceName} · ${videoInfo.width}×${videoInfo.height} · ${videoInfo.fps} fps · ${videoInfo.duration.toFixed(1)}s`
  } else {
    $('stageMeta').textContent = `已加载视频：${sourceName}`
  }
}

async function probeEnv(filePathForVideo = '') {
  try {
    const res = await window.toolboxPlugin.runScript({
      action: 'probe',
      filePath: filePathForVideo || undefined
    })
    if (res.ok && res.result) {
      cachedModels = res.result.cachedModels || {}
      updateModelBadge()
      if (res.result.videoInfo) {
        videoInfo = res.result.videoInfo
        renderStage()
      }
    }
  } catch {
    // non-fatal during initial probe
  }
}

async function pickSourceFile() {
  if (running) return
  const picked = await window.toolboxPlugin.pickPath({
    title: mode === 'image' ? '选择要抠图的图片' : '选择要抠图的视频',
    mode: 'file',
    filters: [
      mode === 'image'
        ? { name: '图片文件', extensions: IMAGE_EXTS }
        : { name: '视频文件', extensions: VIDEO_EXTS }
    ]
  })
  if (!picked) return

  sourcePath = picked
  sourceName = splitPath(picked).name
  lastResult = null
  videoInfo = null
  videoPreviewWhich = 'src'
  $('exportActions').style.display = 'none'
  $('resultSummary').style.display = 'none'
  $('errorBox').style.display = 'none'
  $('runBtn').disabled = false

  renderStage()

  if (mode === 'video') {
    $('stageMeta').textContent = `正在探测视频信息：${sourceName}...`
    await probeEnv(picked)
  }
}

function setProgress(pct, msg) {
  $('progressBox').style.display = 'flex'
  $('progressBar').style.width = `${Math.max(4, Math.min(100, pct))}%`
  $('progressMsg').textContent = msg
}

async function handleRun() {
  if (running) {
    await window.toolboxPlugin.cancelRun()
    return
  }
  if (!sourcePath) return

  running = true
  lastResult = null
  $('errorBox').style.display = 'none'
  $('resultSummary').style.display = 'none'
  $('exportActions').style.display = 'none'
  $('runBtn').textContent = '中止任务'
  $('runBtn').className = 'btn btn-danger'
  setProgress(5, '正在启动 Python (uv) 推理环境，首次会自动装包或下载模型...')

  let lineBuf = ''
  const off = window.toolboxPlugin.onStream((ev) => {
    if (!running) return
    lineBuf += String(ev.data || '')
    const lines = lineBuf.split(/\r?\n/)
    lineBuf = lines.pop() ?? ''

    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line || line.startsWith('__TOOLBOX_RESULT__:')) continue
      if (line.startsWith(PROGRESS_PREFIX)) {
        try {
          const info = JSON.parse(line.slice(PROGRESS_PREFIX.length))
          setProgress(info.percent ?? 10, info.message || '正在处理...')
        } catch {
          // ignore malformed progress
        }
      } else if (ev.stream === 'stderr' && /downloading|installed|resolved/i.test(line)) {
        setProgress(12, `uv 依赖准备：${line.slice(0, 64)}`)
      }
    }
  })

  try {
    const common = {
      filePath: sourcePath,
      model: $('modelSelect').value,
      alphaMatting: $('optAlphaMatting').checked,
      postProcessMask: $('optPostProcess').checked,
      onlyMask: $('optOnlyMask').checked
    }

    const payload =
      mode === 'image'
        ? {
            action: 'image',
            ...common,
            bgMode: $('imgBgMode').value,
            bgColor: $('imgBgColor').value
          }
        : {
            action: 'video',
            ...common,
            outputFormat: $('vidFormat').value,
            startTime: Number($('vidStart').value) || 0,
            duration: Number($('vidDuration').value) || 0,
            maxWidth: Number($('vidMaxWidth').value) || 0,
            fps: Number($('vidFps').value) || 0,
            keepAudio: $('vidKeepAudio').checked,
            bgColor: $('vidBgColor').value
          }

    const res = await window.toolboxPlugin.runScript(payload, { engine: 'auto' })
    if (res.ok && res.result) {
      lastResult = res.result
      if (res.result.cachedModels) {
        cachedModels = res.result.cachedModels
        updateModelBadge()
      }
      videoPreviewWhich = 'out'
      renderStage()

      const sumEl = $('resultSummary')
      sumEl.style.display = 'block'
      if (mode === 'image') {
        sumEl.innerHTML = `<div class="tip-card">
          抠图完成！尺寸 <b>${lastResult.width}×${lastResult.height}</b>，体积 <b>${formatBytes(lastResult.sizeBytes)}</b>，耗时 <b>${(lastResult.durationMs / 1000).toFixed(2)}s</b>。<br/>拖动左侧画面滑块即可直观对比原图与透明结果。
        </div>`
      } else {
        const isWebm = lastResult.outputFormat === 'webm-vp9' || lastResult.outputFormat === 'webm-vp8'
        sumEl.innerHTML = `<div class="tip-card">
          视频抠图完成！共处理 <b>${lastResult.framesProcessed} 帧</b>（${lastResult.width}×${lastResult.height} @ ${lastResult.fps}fps），体积 <b>${formatBytes(lastResult.sizeBytes)}</b>，耗时 <b>${(lastResult.durationMs / 1000).toFixed(1)}s</b>。
          ${isWebm ? '<br/>提示：已保留 Alpha 透明通道，直接拖入内置「视频转 GIF」即可导出透明背景 GIF！' : ''}
        </div>`
      }

      $('copyImgBtn').style.display = mode === 'image' ? '' : 'none'
      $('exportActions').style.display = 'grid'
      setProgress(100, '处理完成')
      showToast('AI 抠图完成')
    } else if (res.cancelled) {
      showToast('已中止抠图任务')
      $('progressBox').style.display = 'none'
    } else {
      const errEl = $('errorBox')
      errEl.style.display = 'block'
      errEl.textContent = res.error || res.stderr || '抠图失败'
      $('progressBox').style.display = 'none'
    }
  } catch (err) {
    const errEl = $('errorBox')
    errEl.style.display = 'block'
    errEl.textContent = err.message || String(err)
    $('progressBox').style.display = 'none'
  } finally {
    off()
    running = false
    $('runBtn').textContent = mode === 'image' ? '开始 AI 图片抠图' : '开始视频逐帧抠图'
    $('runBtn').className = 'btn btn-primary'
    $('runBtn').disabled = !sourcePath
  }
}

async function handleCopyImage() {
  const img = $('resultImg')
  if (!img || !img.complete || img.naturalWidth === 0) {
    return showToast('图片尚未加载完成')
  }
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  const ctx = canvas.getContext('2d')
  ctx.drawImage(img, 0, 0)
  const dataUrl = canvas.toDataURL('image/png')
  const ok = await window.toolboxPlugin.copyImage(dataUrl)
  showToast(ok ? '已复制透明 PNG 到剪贴板' : '复制失败')
}

function defaultOutputFileName() {
  const { stem } = splitPath(sourcePath)
  if (!lastResult) return `${stem}_rembg.png`
  if (lastResult.kind === 'image') return `${stem}_rembg.png`
  if (lastResult.outputFormat === 'png-seq') return `${stem}_frames`
  if (lastResult.outputFormat === 'mp4-color') return `${stem}_rembg.mp4`
  return `${stem}_alpha.webm`
}

async function handleSaveToDir(sameDir) {
  if (!lastResult?.outputPath) return
  let targetDir = ''
  if (sameDir) {
    targetDir = splitPath(sourcePath).dir
  }
  if (!targetDir) {
    targetDir = await window.toolboxPlugin.pickPath({ title: '选择导出目录', mode: 'directory' })
  }
  if (!targetDir) return

  const res = await window.toolboxPlugin.runScript({
    action: 'save_copy',
    sourcePath: lastResult.outputPath,
    targetDir,
    fileName: defaultOutputFileName()
  })
  if (res.ok && res.result?.savedPath) {
    showToast(sameDir ? '已导出到原文件同目录' : '导出成功')
    await window.toolboxPlugin.showInFolder(res.result.savedPath)
  } else {
    showToast('导出失败：' + (res.error || '未知错误'))
  }
}

// Event Bindings
$('modeImageBtn').onclick = () => setMode('image')
$('modeVideoBtn').onclick = () => setMode('video')
$('pickBtn').onclick = pickSourceFile
$('runBtn').onclick = handleRun
$('copyImgBtn').onclick = handleCopyImage
$('saveSameDirBtn').onclick = () => handleSaveToDir(true)
$('savePickDirBtn').onclick = () => handleSaveToDir(false)
$('locateBtn').onclick = () => {
  if (lastResult?.outputPath) window.toolboxPlugin.showInFolder(lastResult.outputPath)
}

$('showSrcVideoBtn').onclick = () => {
  videoPreviewWhich = 'src'
  renderStage()
}
$('showOutVideoBtn').onclick = () => {
  videoPreviewWhich = 'out'
  renderStage()
}

$('modelSelect').onchange = updateModelBadge
$('imgBgMode').onchange = (e) => {
  $('imgBgColor').disabled = e.target.value !== 'color'
}
$('vidFormat').onchange = (e) => {
  $('vidBgColorRow').style.display = e.target.value === 'mp4-color' ? 'flex' : 'none'
}

document.querySelectorAll('.bg-dot').forEach((btn) => {
  btn.onclick = () => {
    currentBgClass = btn.dataset.bg
    document.querySelectorAll('.bg-dot').forEach((b) => b.classList.toggle('active', b === btn))
    $('stageCanvas').className = `stage-canvas ${currentBgClass}`
  }
})

// Boot
renderStage()
probeEnv()
