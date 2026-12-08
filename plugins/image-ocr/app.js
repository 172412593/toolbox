const SUPPORTED_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff', 'gif', 'pdf']
const PROGRESS_PREFIX = '__OCR_PROGRESS__:'

const $ = (id) => document.getElementById(id)

let sourceKind = null // 'file' | 'clipboard'
let sourcePath = ''
let sourceName = ''
let isPdf = false
let clipboardDataUrl = ''
let running = false
let viewTab = 'text' // 'text' | 'lines' | 'json'
let ocrResult = null
let editedText = ''
let lastError = ''

let toastTimer = null
function showToast(msg) {
  const el = $('toast')
  el.textContent = msg
  el.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => el.classList.remove('show'), 2000)
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function getFileName(p) {
  const norm = String(p || '').replace(/\\/g, '/')
  const idx = norm.lastIndexOf('/')
  return idx >= 0 ? norm.slice(idx + 1) : norm
}

function getFileStem(name) {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

function renderPreview() {
  const stage = $('previewStage')
  stage.innerHTML = ''

  $('pdfSettings').style.display = isPdf ? 'grid' : 'none'
  $('pageSepWrap').style.display = isPdf ? 'inline-flex' : 'none'
  $('clearBtn').style.display = sourceKind ? '' : 'none'
  $('runBtn').disabled = !sourceKind && !running
  $('sourceLabel').textContent = sourceName || '输入图片 / PDF'

  if (!sourceKind) {
    const card = document.createElement('div')
    card.className = 'drop-card'
    card.innerHTML = `
      <div class="drop-icon">🔍</div>
      <div class="drop-title">选择图片 / PDF，或直接按 <span class="kbd">Ctrl+V</span> 粘贴截图</div>
      <div class="drop-desc">
        支持 PNG / JPG / WebP / BMP / TIFF 与多页 PDF<br/>
        截图粘贴后将自动开始识别并直接输出干净纯文本
      </div>
      <button class="btn btn-sm btn-primary" type="button" style="margin-top:4px;">选择本地文件</button>
    `
    card.onclick = pickFile
    stage.appendChild(card)
    return
  }

  if (isPdf) {
    const card = document.createElement('div')
    card.className = 'pdf-card'
    card.innerHTML = `
      <div class="drop-icon">📄</div>
      <div class="drop-title" style="word-break:break-all;">${escapeHtml(sourceName)}</div>
      <div class="drop-desc">PDF 文档已就绪，可在下方指定页码范围和 DPI 后点击识别</div>
      <button id="rePickPdf" class="btn btn-sm" type="button" style="margin-top:4px;">更换文件</button>
    `
    card.querySelector('#rePickPdf').onclick = pickFile
    stage.appendChild(card)
    return
  }

  const img = document.createElement('img')
  img.className = 'preview-img'
  img.src = sourceKind === 'clipboard' ? clipboardDataUrl : window.toolboxPlugin.getMediaUrl(sourcePath)
  img.alt = sourceName
  stage.appendChild(img)
}

function renderResult() {
  $('tabText').classList.toggle('active', viewTab === 'text')
  $('tabLines').classList.toggle('active', viewTab === 'lines')
  $('tabJson').classList.toggle('active', viewTab === 'json')

  const hasResult = Boolean(ocrResult)
  $('copyMainBtn').disabled = !hasResult
  $('saveTxtBtn').disabled = !hasResult
  $('mergeParaBtn').disabled = !hasResult || viewTab !== 'text'
  $('copyMainBtn').textContent = viewTab === 'json' ? '复制 JSON' : '一键复制文本'

  const body = $('resultBody')
  body.innerHTML = ''

  if (lastError) {
    body.innerHTML = `<div class="err-box">${escapeHtml(lastError)}</div>`
    $('statsText').textContent = '识别出错'
    return
  }

  if (!ocrResult) {
    body.innerHTML = `
      <div class="empty-result">
        <div style="font-size:13.5px;font-weight:600;color:var(--tb-text-2);">识别结果将直接以干净纯文本显示在这里</div>
        <div style="font-size:11.5px;">支持直接选中编辑、一键复制全部文本、合并多余换行、逐行复制或导出 .txt</div>
      </div>
    `
    $('statsText').textContent = '支持图片、PDF 以及直接按 Ctrl+V 粘贴截图自动识别'
    $('tipsText').textContent = '离线本地识别 · 文件不出本机'
    return
  }

  $('statsText').textContent =
    `${ocrResult.processedPages} 页 · ${ocrResult.lineCount} 行 · ${editedText.length} 字 · 平均置信度 ${ocrResult.avgConfidence}% · ${ocrResult.elapsedSec}s`
  $('tipsText').textContent = ocrResult.tips?.length ? ocrResult.tips.join('；') : '离线识别完成'

  if (viewTab === 'text') {
    const ta = document.createElement('textarea')
    ta.id = 'ocrTextArea'
    ta.className = 'text-editor'
    ta.spellcheck = false
    ta.value = editedText
    ta.placeholder = '未检测到文字内容...'
    ta.oninput = () => {
      editedText = ta.value
      $('statsText').textContent =
        `${ocrResult.processedPages} 页 · ${ocrResult.lineCount} 行 · ${editedText.length} 字 · 平均置信度 ${ocrResult.avgConfidence}% · ${ocrResult.elapsedSec}s`
    }
    body.appendChild(ta)
    return
  }

  if (viewTab === 'lines') {
    const lines = ocrResult.lines || []
    if (lines.length === 0) {
      body.innerHTML = `<div class="empty-result">未识别到任何文本行</div>`
      return
    }
    const list = document.createElement('div')
    list.className = 'lines-list'
    lines.forEach((item, idx) => {
      const row = document.createElement('div')
      row.className = 'line-item'
      row.title = '点击复制该行文本'
      const pageTag = ocrResult.isPdf && ocrResult.processedPages > 1 ? `<span>P${item.page}</span>` : ''
      row.innerHTML = `
        <div class="line-text">${escapeHtml(item.text)}</div>
        <div class="line-meta">
          ${pageTag}
          <span>#${idx + 1}</span>
          <span class="conf-pill">${Math.round((item.score || 0) * 100)}%</span>
        </div>
      `
      row.onclick = async () => {
        await window.toolboxPlugin.copyText(item.text)
        showToast(`已复制第 ${idx + 1} 行`)
      }
      list.appendChild(row)
    })
    body.appendChild(list)
    return
  }

  // JSON Detail tab
  const pre = document.createElement('pre')
  pre.className = 'json-pre'
  pre.textContent = JSON.stringify(ocrResult, null, 2)
  body.appendChild(pre)
}

function setProgress(pct, msg) {
  $('progressWrap').style.display = 'flex'
  $('progressFill').style.width = `${Math.max(4, Math.min(100, pct))}%`
  $('progressMsg').textContent = msg
}

async function pickFile() {
  if (running) return
  const picked = await window.toolboxPlugin.pickPath({
    title: '选择图片或 PDF 文件',
    mode: 'file',
    filters: [{ name: '图片与 PDF', extensions: SUPPORTED_EXTS }]
  })
  if (!picked) return
  loadLocalFile(picked)
}

function loadLocalFile(filePath) {
  sourceKind = 'file'
  sourcePath = filePath
  sourceName = getFileName(filePath)
  clipboardDataUrl = ''
  isPdf = /\.pdf$/i.test(sourceName)
  lastError = ''
  ocrResult = null
  editedText = ''
  renderPreview()
  renderResult()
}

function loadClipboardImage(dataUrl, autoRun = true) {
  sourceKind = 'clipboard'
  sourcePath = ''
  sourceName = '剪贴板截图.png'
  clipboardDataUrl = dataUrl
  isPdf = false
  lastError = ''
  ocrResult = null
  editedText = ''
  renderPreview()
  renderResult()
  if (autoRun) {
    handleRun()
  }
}

async function handleRun() {
  if (running) {
    await window.toolboxPlugin.cancelRun()
    return
  }
  if (!sourceKind) return

  running = true
  lastError = ''
  $('runBtn').textContent = '中止识别'
  $('runBtn').className = 'btn btn-danger'
  setProgress(8, '正在启动本地离线 OCR 引擎（首次运行将自动安装依赖）...')

  let lineBuf = ''
  const off = window.toolboxPlugin.onStream((ev) => {
    if (!running) return
    lineBuf += String(ev.data || '')
    const lines = lineBuf.split(/\r?\n/)
    lineBuf = lines.pop() ?? ''
    for (const raw of lines) {
      const line = raw.trim()
      if (!line || line.startsWith('__TOOLBOX_RESULT__:')) continue
      if (line.startsWith(PROGRESS_PREFIX)) {
        try {
          const info = JSON.parse(line.slice(PROGRESS_PREFIX.length))
          setProgress(info.percent ?? 20, info.message || '识别中...')
        } catch {
          // ignore
        }
      } else if (ev.stream === 'stderr' && /downloading|installed|resolved/i.test(line)) {
        setProgress(12, `uv 依赖准备：${line.slice(0, 60)}`)
      }
    }
  })

  try {
    const payload = {
      inputPath: sourceKind === 'file' ? sourcePath : undefined,
      imageDataUrl: sourceKind === 'clipboard' ? clipboardDataUrl : undefined,
      pageRange: $('pageRange').value.trim() || 'all',
      dpi: Number($('pdfDpi').value) || 200,
      mergeLines: $('optMergeLines').checked,
      pageSeparator: $('optPageSep').checked,
      minConfidence: Number($('minConf').value)
    }

    const res = await window.toolboxPlugin.runScript(payload, { engine: 'auto' })
    if (res.ok && res.result) {
      ocrResult = res.result
      editedText = res.result.fullText || ''
      viewTab = 'text'
      lastError = ''
      setProgress(100, '识别完成')
      showToast(`识别完成，共提取 ${editedText.length} 字`)
    } else if (res.cancelled) {
      showToast('已取消识别')
    } else {
      ocrResult = null
      lastError = res.error || res.stderr || 'OCR 识别失败'
    }
  } catch (err) {
    ocrResult = null
    lastError = err.message || String(err)
  } finally {
    off()
    running = false
    $('runBtn').textContent = '开始识别文字'
    $('runBtn').className = 'btn btn-primary'
    $('runBtn').disabled = !sourceKind
    setTimeout(() => {
      if (!running) $('progressWrap').style.display = 'none'
    }, 1000)
    renderResult()
  }
}

function smartMergeLineBreaks(text) {
  // Preserve blank-line paragraph breaks and page divider lines, join single wrapped lines
  const blocks = text.split(/\n{2,}/)
  return blocks
    .map((block) => {
      const lines = block.split('\n')
      const out = []
      let cur = ''
      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line) continue
        if (/^──\s*第\s*\d+\s*页\s*──$/.test(line)) {
          if (cur) {
            out.push(cur)
            cur = ''
          }
          out.push(line)
          continue
        }
        if (!cur) {
          cur = line
        } else if (/[。！？；：.!?;:]$/.test(cur)) {
          out.push(cur)
          cur = line
        } else {
          const needSpace = /[A-Za-z0-9]$/.test(cur) && /^[A-Za-z0-9]/.test(line)
          cur += (needSpace ? ' ' : '') + line
        }
      }
      if (cur) out.push(cur)
      return out.join('\n')
    })
    .join('\n\n')
}

// Event bindings
$('pickBtn').onclick = pickFile
$('clearBtn').onclick = () => {
  if (running) return
  sourceKind = null
  sourcePath = ''
  sourceName = ''
  clipboardDataUrl = ''
  isPdf = false
  ocrResult = null
  editedText = ''
  lastError = ''
  renderPreview()
  renderResult()
}
$('runBtn').onclick = handleRun

$('tabText').onclick = () => {
  viewTab = 'text'
  renderResult()
}
$('tabLines').onclick = () => {
  viewTab = 'lines'
  renderResult()
}
$('tabJson').onclick = () => {
  viewTab = 'json'
  renderResult()
}

$('mergeParaBtn').onclick = () => {
  if (!editedText) return
  editedText = smartMergeLineBreaks(editedText)
  renderResult()
  showToast('已智能合并多余换行')
}

$('copyMainBtn').onclick = async () => {
  if (!ocrResult) return
  const payload = viewTab === 'json' ? JSON.stringify(ocrResult, null, 2) : editedText
  await window.toolboxPlugin.copyText(payload)
  showToast(viewTab === 'json' ? '已复制完整 JSON' : '已复制全部纯文本')
}

$('saveTxtBtn').onclick = async () => {
  if (!ocrResult) return
  const stem = getFileStem(sourceName || 'ocr_result')
  const res = await window.toolboxPlugin.saveFile({
    text: editedText,
    defaultName: `${stem}_ocr.txt`,
    filters: [{ name: '纯文本文件', extensions: ['txt'] }]
  })
  if (res?.ok) showToast('已保存为 .txt 文件')
}

// Global Ctrl+V clipboard screenshot paste
window.addEventListener('paste', (e) => {
  if (running) return
  const items = e.clipboardData?.items
  if (!items) return
  for (const item of items) {
    if (item.type && item.type.startsWith('image/')) {
      const blob = item.getAsFile()
      if (!blob) continue
      e.preventDefault()
      const reader = new FileReader()
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          showToast('已捕获剪贴板截图，自动开始识别...')
          loadClipboardImage(reader.result, true)
        }
      }
      reader.readAsDataURL(blob)
      return
    }
  }
})

// Drag-and-drop image directly onto left preview stage
const stage = $('previewStage')
stage.addEventListener('dragover', (e) => {
  e.preventDefault()
  stage.classList.add('drag-over')
})
stage.addEventListener('dragleave', () => stage.classList.remove('drag-over'))
stage.addEventListener('drop', (e) => {
  e.preventDefault()
  stage.classList.remove('drag-over')
  if (running) return
  const file = e.dataTransfer?.files?.[0]
  if (!file) return
  if (file.type && file.type.startsWith('image/')) {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        sourceKind = 'clipboard'
        sourcePath = ''
        sourceName = file.name || '拖入图片.png'
        clipboardDataUrl = reader.result
        isPdf = false
        lastError = ''
        ocrResult = null
        editedText = ''
        renderPreview()
        renderResult()
        handleRun()
      }
    }
    reader.readAsDataURL(file)
  } else {
    showToast('PDF 请点击「选择文件」打开（支持读取本地绝对路径）')
  }
})

// Host global hotkey / zero-param action subscription
window.toolboxPlugin?.onAction?.(async (actionId) => {
  if (actionId !== 'ocr-clipboard') return
  if (running) {
    showToast('正在识别中，请稍候...')
    return
  }
  const dataUrl = await window.toolboxPlugin.readClipboardImage?.()
  if (!dataUrl) {
    showToast('剪贴板中没有图片，请先截图或复制图片')
    return
  }
  showToast('已读取剪贴板截图，自动开始识别...')
  loadClipboardImage(dataUrl, true)
})

renderPreview()
renderResult()
