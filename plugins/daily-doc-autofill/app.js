const CFG_KEY = 'tb_daily_autofill_cfg_v1'
const DAYS = [
  { key: 'mon', label: '周一' },
  { key: 'tue', label: '周二' },
  { key: 'wed', label: '周三' },
  { key: 'thu', label: '周四' },
  { key: 'fri', label: '周五' }
]

const $ = (id) => document.getElementById(id)

function loadCfg() {
  try {
    return JSON.parse(localStorage.getItem(CFG_KEY) || '{}')
  } catch {
    return {}
  }
}

const cfg = loadCfg()
let todayKey = 'mon'
let dayDates = {}
let dayTexts = { mon: '', tue: '', wed: '', thu: '', fri: '' }
let selectedDays = new Set()
let running = false

let toastTimer = null
function showToast(msg) {
  const el = $('toast')
  el.textContent = msg
  el.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200)
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function collectCfgPayload() {
  return {
    docUrl: $('docUrl').value.trim(),
    userName: $('userName').value.trim(),
    layoutMode: $('layoutMode').value,
    browserChannel: $('browserChannel').value,
    browser: $('browserChannel').value,
    inputMethod: $('inputMethod').value,
    afterFill: $('afterFill').value,
    loginWaitSec: Number($('loginWaitSec').value) || 120,
    editorSelector: $('editorSelector').value.trim(),
    customTargetSelector: $('customTargetSelector').value.trim()
  }
}

let syncCfgTimer = null
function persistCfg(syncDisk = true) {
  const data = collectCfgPayload()
  try {
    localStorage.setItem(CFG_KEY, JSON.stringify(data))
  } catch {
    // ignore
  }
  if (syncDisk && !running && window.toolboxPlugin?.runScript) {
    clearTimeout(syncCfgTimer)
    syncCfgTimer = setTimeout(() => {
      if (running) return
      void window.toolboxPlugin.runScript({ action: 'save_config', ...collectCfgPayload() })
    }, 350)
  }
}

function appendLog(line) {
  const box = $('logBox')
  box.textContent = (box.textContent ? box.textContent + '\n' : '') + line
  box.scrollTop = box.scrollHeight
  const st = $('liveStatus')
  if (st) {
    st.style.display = 'block'
    st.textContent = line
  }
}

function setRunning(state) {
  running = state
  $('loginBtn').disabled = state
  $('inspectBtn').disabled = state
  $('previewBtn').disabled = state
  $('fillBtn').disabled = state
  $('cancelBtn').style.display = state ? '' : 'none'
}

const EMPTY_MIN_HEIGHT = 92
const FILLED_MIN_HEIGHT = 180
const MAX_AUTO_HEIGHT = 520

function autoFitDayArea(area, card) {
  if (!area) return
  const hasContent = area.value.trim().length > 0
  if (card) card.classList.toggle('has-content', hasContent)
  const minH = hasContent ? FILLED_MIN_HEIGHT : EMPTY_MIN_HEIGHT
  area.style.height = 'auto'
  const naturalH = area.scrollHeight + 4
  const nextH = Math.min(Math.max(naturalH, minH), MAX_AUTO_HEIGHT)
  area.style.height = `${nextH}px`
  area.style.overflowY = naturalH > MAX_AUTO_HEIGHT ? 'auto' : 'hidden'
}

function autoFitAllDayAreas() {
  document.querySelectorAll('#daysContainer .day-card').forEach((card) => {
    const area = card.querySelector('textarea.day-area')
    autoFitDayArea(area, card)
  })
}

function renderDays() {
  const container = $('daysContainer')
  container.innerHTML = ''
  for (const d of DAYS) {
    const isToday = d.key === todayKey
    const checked = selectedDays.has(d.key)
    const text = dayTexts[d.key] || ''
    const hasContent = text.trim().length > 0
    const card = document.createElement('div')
    card.className = 'day-card' + (checked ? ' selected' : '') + (hasContent ? ' has-content' : '')
    card.innerHTML = `
      <div class="day-head">
        <label class="day-head-left" style="cursor:pointer;">
          <input type="checkbox" ${checked ? 'checked' : ''} />
          <span>${d.label}</span>
          <span class="mono" style="font-size:11px;color:var(--tb-text-3);font-weight:400;">${escapeHtml(dayDates[d.key] || '')}</span>
          ${isToday ? '<span class="tag today">今天</span>' : ''}
        </label>
        <span class="mono" style="font-size:10.5px;color:var(--tb-text-3);">${text.trim().length} 字</span>
      </div>
      <textarea class="day-area" placeholder="填写${d.label}日报内容（或点击右上角「一键导入分析结果」）...">${escapeHtml(text)}</textarea>
    `
    const checkbox = card.querySelector('input[type="checkbox"]')
    const textarea = card.querySelector('textarea')
    checkbox.onchange = (e) => {
      if (e.target.checked) selectedDays.add(d.key)
      else selectedDays.delete(d.key)
      card.classList.toggle('selected', e.target.checked)
    }
    textarea.oninput = (e) => {
      dayTexts[d.key] = e.target.value
      card.querySelector('.day-head > span').textContent = `${e.target.value.trim().length} 字`
      autoFitDayArea(textarea, card)
    }
    container.appendChild(card)
  }
  requestAnimationFrame(autoFitAllDayAreas)
}

function applyDraftObject(draft) {
  if (!draft?.days) return false
  for (const d of DAYS) {
    const item = draft.days[d.key]
    if (item) {
      if (item.date) dayDates[d.key] = item.date
      dayTexts[d.key] = item.summary || (Array.isArray(item.items) ? item.items.join('\n') : '')
    }
  }
  selectedDays = new Set([todayKey])
  renderDays()
  return true
}

async function loadSharedDraft(notify = false) {
  const res = await window.toolboxPlugin.runScript({ action: 'load_draft' })
  if (res.ok && res.result) {
    todayKey = res.result.todayKey || 'mon'
    dayDates = res.result.dayDates || {}
    const todayLabel = DAYS.find((d) => d.key === todayKey)?.label || ''
    $('todayBadge').textContent = `今天：${todayLabel} (${res.result.todayDate})`
    if (selectedDays.size === 0) selectedDays.add(todayKey)

    if (res.result.savedConfig && typeof res.result.savedConfig === 'object') {
      const sc = res.result.savedConfig
      if (!$('docUrl').value.trim() && sc.docUrl) $('docUrl').value = sc.docUrl
      if (!$('userName').value.trim() && sc.userName) $('userName').value = sc.userName
      const curUrl = $('docUrl').value.trim()
      const curName = $('userName').value.trim()
      if ((curUrl && curUrl !== (sc.docUrl || '')) || (curName && curName !== (sc.userName || ''))) {
        persistCfg(true)
      }
    } else if ($('docUrl').value.trim() || $('userName').value.trim()) {
      persistCfg(true)
    }

    if (res.result.draft?.days) {
      $('draftStatus').textContent = `草稿已就绪 (${res.result.draft.weekStart || ''})`
      $('draftStatus').className = 'tag ok'
      applyDraftObject(res.result.draft)
      if (notify) showToast('已从「AI 周报采集分析」一键导入本周内容')
    } else {
      $('draftStatus').textContent = '暂无共享草稿'
      $('draftStatus').className = 'tag'
      renderDays()
      if (notify) showToast('未找到共享草稿，请先在「AI 周报采集分析」中生成或点击「粘贴 JSON」')
    }
  }
}

async function runBrowserAction(action, extraPayload = {}) {
  if (running) return
  persistCfg(false)
  const docUrl = $('docUrl').value.trim()
  const userName = $('userName').value.trim()
  if (!docUrl) return showToast('请先填写日报文档链接 URL')
  if ((action === 'preview' || action === 'fill') && !userName && !$('customTargetSelector').value.trim()) {
    return showToast('请先填写你在文档中的姓名')
  }

  $('errorBox').style.display = 'none'
  $('logBox').textContent = ''
  setRunning(true)

  let buf = ''
  const off = window.toolboxPlugin.onStream((ev) => {
    buf += String(ev.data || '')
    const lines = buf.split(/\r?\n/)
    buf = lines.pop() ?? ''
    for (const ln of lines) {
      const t = ln.trim()
      if (!t || t.startsWith('__TOOLBOX_RESULT__:') || t.startsWith('▶ [')) continue
      appendLog(t)
    }
  })

  try {
    const res = await window.toolboxPlugin.runScript({
      action,
      docUrl,
      userName,
      layoutMode: $('layoutMode').value,
      browser: $('browserChannel').value,
      inputMethod: $('inputMethod').value,
      afterFill: action === 'preview' ? 'keep_open' : $('afterFill').value,
      loginWaitSec: Number($('loginWaitSec').value) || 120,
      editorSelector: $('editorSelector').value.trim(),
      customTargetSelector: $('customTargetSelector').value.trim(),
      ...extraPayload
    })

    if (res.ok && res.result) {
      if (action === 'inspect') {
        appendLog('\n=== 页面 DOM 探测结果 ===\n' + JSON.stringify(res.result.frames, null, 2))
        showToast('DOM 结构探测完成，可在下方日志查看')
      } else if (action === 'login') {
        showToast('登录态已保存，后续打开文档将自动保持登录')
      } else if (action === 'preview' || action === 'fill') {
        const list = res.result.results || []
        const okCnt = list.filter((x) => x.ok).length
        appendLog('\n=== 执行结果汇总 ===\n' + JSON.stringify(list, null, 2))
        showToast(
          action === 'preview'
            ? `预览定位完成：成功 ${okCnt}/${list.length}`
            : `自动填写完成：成功 ${okCnt}/${list.length}`
        )
      }
    } else if (res.cancelled) {
      appendLog('已中止任务')
      showToast('已中止浏览器任务')
    } else {
      $('errorBox').style.display = 'block'
      $('errorBox').textContent = res.error || res.stderr || '执行失败'
    }
  } catch (err) {
    $('errorBox').style.display = 'block'
    $('errorBox').textContent = err.message || String(err)
  } finally {
    off()
    setRunning(false)
  }
}

function collectSelectedTasks(requireText) {
  const tasks = []
  for (const d of DAYS) {
    if (!selectedDays.has(d.key)) continue
    const text = (dayTexts[d.key] || '').trim()
    if (requireText && !text) continue
    tasks.push({
      dayKey: d.key,
      label: d.label,
      date: dayDates[d.key] || '',
      text
    })
  }
  return tasks
}

// Restore saved config
$('docUrl').value = cfg.docUrl || ''
$('userName').value = cfg.userName || ''
$('layoutMode').value = cfg.layoutMode || 'auto'
$('browserChannel').value = cfg.browserChannel || 'auto'
$('inputMethod').value = cfg.inputMethod || 'insert_text'
$('afterFill').value = cfg.afterFill || 'auto_close'
$('loginWaitSec').value = cfg.loginWaitSec || 120
$('editorSelector').value = cfg.editorSelector || ''
$('customTargetSelector').value = cfg.customTargetSelector || ''

;[
  'docUrl',
  'userName',
  'layoutMode',
  'browserChannel',
  'inputMethod',
  'afterFill',
  'loginWaitSec',
  'editorSelector',
  'customTargetSelector'
].forEach((id) => {
  $(id).addEventListener('change', () => persistCfg(true))
  $(id).addEventListener('input', () => persistCfg(true))
})

$('importDraftBtn').onclick = () => loadSharedDraft(true)
$('selectTodayBtn').onclick = () => {
  selectedDays = new Set([todayKey])
  renderDays()
}
$('selectAllBtn').onclick = () => {
  const next = new Set()
  for (const d of DAYS) {
    if ((dayTexts[d.key] || '').trim()) next.add(d.key)
  }
  if (next.size === 0) next.add(todayKey)
  selectedDays = next
  renderDays()
}

$('loginBtn').onclick = () => runBrowserAction('login')
$('inspectBtn').onclick = () => runBrowserAction('inspect')
$('previewBtn').onclick = () => {
  const tasks = collectSelectedTasks(false)
  if (tasks.length === 0) return showToast('请至少勾选一个要定位预览的日期')
  runBrowserAction('preview', { tasks })
}
$('fillBtn').onclick = () => {
  const tasks = collectSelectedTasks(true)
  if (tasks.length === 0) return showToast('勾选的日期没有可填写的内容，请先导入或输入内容')
  runBrowserAction('fill', { tasks })
}
$('cancelBtn').onclick = () => window.toolboxPlugin.cancelRun()

// Paste JSON Modal
$('pasteJsonBtn').onclick = () => {
  $('jsonModal').classList.add('open')
  $('jsonPasteInput').focus()
}
const closeJson = () => $('jsonModal').classList.remove('open')
$('closeJsonBtn').onclick = closeJson
$('cancelJsonBtn').onclick = closeJson
$('confirmJsonBtn').onclick = () => {
  try {
    const parsed = JSON.parse($('jsonPasteInput').value.trim())
    if (applyDraftObject(parsed)) {
      closeJson()
      showToast('已解析导入周一到周五内容')
    } else {
      showToast('JSON 中缺少 days 字段')
    }
  } catch (err) {
    showToast('JSON 格式错误：' + err.message)
  }
}

let resizeRaf = null
let lastContainerWidth = 0
function scheduleAutoFit() {
  if (resizeRaf !== null) return
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = null
    autoFitAllDayAreas()
  })
}
window.addEventListener('resize', scheduleAutoFit)
if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver((entries) => {
    const w = Math.round(entries[0]?.contentRect?.width || 0)
    if (w > 0 && w !== lastContainerWidth) {
      lastContainerWidth = w
      scheduleAutoFit()
    }
  }).observe($('daysContainer'))
}

renderDays()
loadSharedDraft(false)

window.toolboxPlugin?.onAction?.((actionId) => {
  if (actionId === 'import-latest-draft') {
    loadSharedDraft(true)
  }
})
