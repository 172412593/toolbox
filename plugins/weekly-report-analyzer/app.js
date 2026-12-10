const CFG_KEY = 'tb_weekly_analyzer_cfg_v1'
const PRESETS = {
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  dashscope: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  siliconflow: { baseUrl: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V3' },
  ollama: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b' }
}
const WORK_DAYS = [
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

const savedCfg = loadCfg()

let weekOffset = 0
let detectedSources = []
let selectedSources = new Set(Array.isArray(savedCfg.selectedSources) ? savedCfg.selectedSources : [])
let gitRepos = Array.isArray(savedCfg.gitRepos) ? savedCfg.gitRepos : []
let useGit = Boolean(savedCfg.useGit)
let dayDates = {}
let todayKey = ''
let sourceStats = {}
let scannedEntries = []
let checkedEntryIds = new Set()
let report = null
let activeTab = 'report' // 'report' | 'raw' | 'filtered'
let rawDayFilter = 'all'
let expandedEmptyDays = new Set()
let expandedRawIds = new Set()
let sidebarCollapsed = false
let busy = false
let lastError = ''
let globalAiProfiles = []
let globalDefaultAiId = null
let selectedAiMode = savedCfg.aiMode || '__global_default__' // '__global_default__' | '<profileId>' | '__manual__'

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

function autoResizeTextarea(ta) {
  if (!ta) return
  ta.style.height = 'auto'
  ta.style.height = `${Math.max(54, ta.scrollHeight + 4)}px`
}

let syncDiskCfgTimer = null
function persistCfg() {
  const payload = {
    aiMode: selectedAiMode,
    baseUrl: $('apiBaseUrl').value.trim(),
    apiKey: $('apiKey').value.trim(),
    model: $('apiModel').value.trim(),
    workContext: $('workContext').value,
    selectedSources: Array.from(selectedSources),
    gitRepos,
    useGit
  }
  try {
    localStorage.setItem(CFG_KEY, JSON.stringify(payload))
  } catch {
    // ignore
  }
  if (!busy && window.toolboxPlugin?.runScript) {
    clearTimeout(syncDiskCfgTimer)
    syncDiskCfgTimer = setTimeout(() => {
      if (busy) return
      void window.toolboxPlugin.runScript({
        action: 'save_config',
        selectedSources: Array.from(selectedSources),
        gitRepos,
        useGit,
        workContext: $('workContext').value
      })
    }, 400)
  }
}

function setStatus(msg) {
  const el = $('statusLine')
  if (!msg) {
    el.style.display = 'none'
    return
  }
  el.style.display = 'block'
  el.textContent = msg
}

function setSidebarCollapsed(collapsed) {
  sidebarCollapsed = collapsed
  $('appRoot').classList.toggle('sidebar-collapsed', collapsed)
  $('toggleSideBtn').textContent = collapsed ? '◧ 展开配置' : '◧ 收起配置'
  requestAnimationFrame(() => {
    document.querySelectorAll('.day-textarea').forEach(autoResizeTextarea)
  })
}

function renderSources() {
  const list = $('sourceList')
  list.innerHTML = ''
  for (const s of detectedSources) {
    const row = document.createElement('label')
    row.className = 'source-item'
    const checked = selectedSources.has(s.id)
    const statCount = sourceStats[s.id]
    const tagHtml =
      statCount !== undefined
        ? `<span class="tag count">${statCount} 条</span>`
        : s.detected
          ? `<span class="tag found">已检测</span>`
          : `<span class="tag">未找到</span>`
    row.innerHTML = `
      <div class="source-left">
        <input type="checkbox" ${checked ? 'checked' : ''} />
        <div style="min-width:0;">
          <div class="source-name">${escapeHtml(s.name)}</div>
          <div class="source-desc" title="${escapeHtml(s.path)}">${escapeHtml(s.desc)}</div>
        </div>
      </div>
      ${tagHtml}
    `
    row.querySelector('input').onchange = (e) => {
      if (e.target.checked) selectedSources.add(s.id)
      else selectedSources.delete(s.id)
      persistCfg()
    }
    list.appendChild(row)
  }

  $('chkGit').checked = useGit
  $('gitCountDesc').textContent = gitRepos.length ? `已添加 ${gitRepos.length} 个仓库` : '未添加仓库目录'
  const chips = $('gitRepoChips')
  chips.innerHTML = ''
  gitRepos.forEach((p, idx) => {
    const name = p.replace(/\\/g, '/').split('/').pop() || p
    const span = document.createElement('span')
    span.className = 'tag'
    span.style.cursor = 'pointer'
    span.title = `${p}（点击移除）`
    span.textContent = `${name} ✕`
    span.onclick = () => {
      gitRepos.splice(idx, 1)
      persistCfg()
      renderSources()
    }
    chips.appendChild(span)
  })
}

function buildFullWeekPlainText(rep) {
  if (!rep?.days) return ''
  const parts = []
  for (const d of WORK_DAYS) {
    const info = rep.days[d.key]
    const text = (info?.summary || '').trim()
    parts.push(`【${d.label} ${info?.date || ''}】\n${text || '（无记录）'}`)
  }
  return parts.join('\n\n')
}

function renderMain() {
  $('tabReport').classList.toggle('active', activeTab === 'report')
  $('tabRaw').classList.toggle('active', activeTab === 'raw')
  $('tabFiltered').classList.toggle('active', activeTab === 'filtered')
  $('rawCountBadge').textContent = String(scannedEntries.length)

  const hasReport = Boolean(report?.days)
  $('copyAllBtn').disabled = !hasReport
  $('copyJsonBtn').disabled = !hasReport
  $('syncDraftBtn').disabled = !hasReport
  $('analyzeBtn').disabled = busy || checkedEntryIds.size === 0

  const body = $('mainBody')
  body.innerHTML = ''

  if (lastError) {
    const err = document.createElement('div')
    err.className = 'err-box'
    err.textContent = lastError
    body.appendChild(err)
  }

  if (activeTab === 'report') {
    if (!hasReport) {
      body.innerHTML = `
        <div class="empty-box">
          <div style="font-size:14px;font-weight:600;color:var(--tb-text-2);">
            第 1 步：勾选左侧本地 AI 工具并点击「1. 扫描记录」<br/>
            第 2 步：填写 OpenAI 兼容接口后点击「2. AI 生成日报」
          </div>
          <div style="font-size:12px;">
            系统会自动识别并过滤非工作闲聊，按周一至周五全高完整展示工作内容，并自动同步给「文档日报自动填写」插件。
          </div>
        </div>
      `
      return
    }

    if (report.weeklyHighlight) {
      const hl = document.createElement('div')
      hl.className = 'highlight-bar'
      hl.innerHTML = `
        <div style="min-width:0;flex:1;">
          <span style="color:var(--tb-text-3);margin-right:8px;font-weight:500;">本周总结</span>
          <span style="font-weight:600;">${escapeHtml(report.weeklyHighlight)}</span>
        </div>
        <span class="tag found" style="margin-top:2px;">已同步草稿</span>
      `
      body.appendChild(hl)
    }

    const textareasToSize = []

    for (const d of WORK_DAYS) {
      const info = report.days[d.key] || { date: dayDates[d.key] || '', label: d.label, items: [], summary: '' }
      const summaryText = (info.summary || '').trim()
      const hasContent = summaryText.length > 0
      const isExpanded = hasContent || expandedEmptyDays.has(d.key)
      const isToday = d.key === todayKey && weekOffset === 0
      const lineCount = hasContent ? summaryText.split(/\r?\n/).filter((l) => l.trim()).length : 0

      const card = document.createElement('div')
      card.className = 'day-card' + (isToday ? ' today' : '') + (isExpanded ? '' : ' compact')

      if (!isExpanded) {
        card.innerHTML = `
          <div class="day-card-head">
            <div class="day-title">
              <span>${d.label}</span>
              <span class="mono" style="font-size:11px;color:var(--tb-text-3);font-weight:400;">${escapeHtml(info.date || '')}</span>
              ${isToday ? '<span class="today-dot">今天</span>' : ''}
              <span class="empty-day-hint">· 暂无工作内容</span>
            </div>
            <button class="btn btn-sm" data-expand-day="${d.key}" type="button">+ 手动补充</button>
          </div>
        `
        card.querySelector(`[data-expand-day="${d.key}"]`).onclick = () => {
          expandedEmptyDays.add(d.key)
          renderMain()
          const targetTa = body.querySelector(`textarea[data-day="${d.key}"]`)
          targetTa?.focus()
        }
        body.appendChild(card)
        continue
      }

      card.innerHTML = `
        <div class="day-card-head">
          <div class="day-title">
            <span>${d.label}</span>
            <span class="mono" style="font-size:11px;color:var(--tb-text-3);font-weight:400;">${escapeHtml(info.date || '')}</span>
            ${isToday ? '<span class="today-dot">今天</span>' : ''}
            <span class="tag">${lineCount} 条 · ${summaryText.length} 字</span>
          </div>
          <div style="display:flex;gap:6px;">
            ${!hasContent ? `<button class="btn btn-sm btn-ghost" data-collapse-day="${d.key}" type="button">收起</button>` : ''}
            <button class="btn btn-sm" data-copy-day="${d.key}" type="button">复制${d.label}</button>
          </div>
        </div>
        <textarea class="day-textarea" data-day="${d.key}" placeholder="${d.label}工作内容（支持多行编辑，高度自动完整展开）...">${escapeHtml(info.summary || '')}</textarea>
      `

      const ta = card.querySelector('textarea')
      textareasToSize.push(ta)

      let saveTimer = null
      ta.oninput = () => {
        autoResizeTextarea(ta)
        const val = ta.value
        const lines = val
          .split(/\r?\n/)
          .map((s) => s.replace(/^\s*(?:\d+[.、)]|[-*•])\s*/, '').trim())
          .filter(Boolean)
        report.days[d.key] = {
          ...info,
          summary: val,
          items: lines
        }
        const badge = card.querySelector('.day-title .tag')
        if (badge) badge.textContent = `${lines.length} 条 · ${val.trim().length} 字`
        clearTimeout(saveTimer)
        saveTimer = setTimeout(() => syncDraftSilent(), 500)
      }

      const collapseBtn = card.querySelector(`[data-collapse-day="${d.key}"]`)
      if (collapseBtn) {
        collapseBtn.onclick = () => {
          expandedEmptyDays.delete(d.key)
          renderMain()
        }
      }

      card.querySelector(`[data-copy-day="${d.key}"]`).onclick = async () => {
        const txt = (report.days[d.key]?.summary || '').trim()
        if (!txt) return showToast(`${d.label}暂无内容`)
        await window.toolboxPlugin.copyText(txt)
        showToast(`已复制${d.label}日报`)
      }

      body.appendChild(card)
    }

    // Auto-size all rendered day textareas so zero lines get clipped
    requestAnimationFrame(() => {
      textareasToSize.forEach(autoResizeTextarea)
    })
    return
  }

  if (activeTab === 'raw') {
    if (scannedEntries.length === 0) {
      body.innerHTML = `<div class="empty-box"><div>尚未扫描到本周记录，请先勾选左侧数据源并点击「1. 扫描记录」。</div></div>`
      return
    }

    const dayCounts = { all: scannedEntries.length }
    for (const e of scannedEntries) {
      dayCounts[e.dayKey] = (dayCounts[e.dayKey] || 0) + 1
    }

    const filterBar = document.createElement('div')
    filterBar.className = 'filter-row'
    const dayOpts = [
      { key: 'all', label: `全部 (${dayCounts.all})` },
      ...WORK_DAYS.filter((d) => dayCounts[d.key]).map((d) => ({ key: d.key, label: `${d.label} (${dayCounts[d.key]})` })),
      ...(dayCounts.sat ? [{ key: 'sat', label: `周六 (${dayCounts.sat})` }] : []),
      ...(dayCounts.sun ? [{ key: 'sun', label: `周日 (${dayCounts.sun})` }] : [])
    ]
    filterBar.innerHTML = `
      <div class="chip-group">
        ${dayOpts
          .map(
            (o) =>
              `<button class="chip ${rawDayFilter === o.key ? 'active' : ''}" data-raw-day="${o.key}" type="button">${o.label}</button>`
          )
          .join('')}
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        <span style="font-size:11.5px;color:var(--tb-text-3);">已勾选 <b>${checkedEntryIds.size}</b>/${scannedEntries.length}</span>
        <button id="selAllRawBtn" class="btn btn-sm" type="button">全选</button>
        <button id="selNoneRawBtn" class="btn btn-sm" type="button">全不选</button>
      </div>
    `
    filterBar.querySelectorAll('[data-raw-day]').forEach((b) => {
      b.onclick = () => {
        rawDayFilter = b.dataset.rawDay
        renderMain()
      }
    })
    filterBar.querySelector('#selAllRawBtn').onclick = () => {
      checkedEntryIds = new Set(scannedEntries.map((e) => e.id))
      renderMain()
    }
    filterBar.querySelector('#selNoneRawBtn').onclick = () => {
      checkedEntryIds.clear()
      renderMain()
    }
    body.appendChild(filterBar)

    const visibleEntries =
      rawDayFilter === 'all' ? scannedEntries : scannedEntries.filter((e) => e.dayKey === rawDayFilter)

    for (const entry of visibleEntries) {
      const card = document.createElement('div')
      card.className = 'raw-card'
      const checked = checkedEntryIds.has(entry.id)
      const isExp = expandedRawIds.has(entry.id)
      const allMsgs = entry.userMessages || []
      const shownMsgs = isExp ? allMsgs : allMsgs.slice(0, 5)
      const msgsHtml = shownMsgs.map((m) => `<li>${escapeHtml(m)}</li>`).join('')
      const moreCount = allMsgs.length - shownMsgs.length

      card.innerHTML = `
        <input type="checkbox" ${checked ? 'checked' : ''} />
        <div style="flex:1;min-width:0;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span class="tag found">${escapeHtml(entry.dayLabel)} ${escapeHtml(entry.date)} ${escapeHtml(entry.time)}</span>
              <span class="tag">${escapeHtml(entry.sourceName)}</span>
              ${entry.project ? `<span class="tag">${escapeHtml(entry.project)}</span>` : ''}
              <span style="font-size:11px;color:var(--tb-text-3);">${entry.messageCount} 条提问</span>
            </div>
            ${
              allMsgs.length > 5
                ? `<button class="btn btn-sm btn-ghost" data-toggle-raw="${escapeHtml(entry.id)}" type="button">${isExp ? '收起' : `展开其余 ${moreCount} 条`}</button>`
                : ''
            }
          </div>
          <ul class="raw-msgs">${msgsHtml}</ul>
        </div>
      `
      card.querySelector('input').onchange = (e) => {
        if (e.target.checked) checkedEntryIds.add(entry.id)
        else checkedEntryIds.delete(entry.id)
        $('analyzeBtn').disabled = busy || checkedEntryIds.size === 0
      }
      const toggleBtn = card.querySelector('[data-toggle-raw]')
      if (toggleBtn) {
        toggleBtn.onclick = () => {
          if (expandedRawIds.has(entry.id)) expandedRawIds.delete(entry.id)
          else expandedRawIds.add(entry.id)
          renderMain()
        }
      }
      body.appendChild(card)
    }
    return
  }

  // Filtered & JSON tab
  if (!hasReport) {
    body.innerHTML = `<div class="empty-box"><div>生成周报后可在此查看被 AI 过滤掉的非工作条目与标准 JSON 数据。</div></div>`
    return
  }

  const filteredList = report.filteredOut || []
  const fBox = document.createElement('div')
  fBox.className = 'day-card'
  fBox.innerHTML = `
    <div class="day-card-head"><span class="day-title">被判定为非工作内容并过滤的条目 (${filteredList.length})</span></div>
    <div style="padding:12px 15px;font-size:12.5px;color:var(--tb-text-2);line-height:1.7;user-select:text;">
      ${
        filteredList.length === 0
          ? '<span style="color:var(--tb-text-3);">无被过滤条目</span>'
          : filteredList
              .map(
                (f) =>
                  `<div style="margin-bottom:6px;">• <b>${escapeHtml(f.day || '')}</b> [${escapeHtml(f.reason || '非工作')}]：${escapeHtml(f.snippet || '')}</div>`
              )
              .join('')
      }
    </div>
  `
  body.appendChild(fBox)

  const jBox = document.createElement('div')
  jBox.className = 'day-card'
  jBox.innerHTML = `
    <div class="day-card-head"><span class="day-title">标准交互 JSON（供「文档日报自动填写」插件读取）</span></div>
    <pre class="mono" style="margin:0;padding:12px 15px;font-size:11.5px;line-height:1.6;white-space:pre-wrap;word-break:break-word;user-select:text;">${escapeHtml(JSON.stringify(report, null, 2))}</pre>
  `
  body.appendChild(jBox)
}

async function syncDraftSilent() {
  if (!report) return
  try {
    await window.toolboxPlugin.runScript({ action: 'save_draft', report })
  } catch {
    // ignore
  }
}

async function detectEnv() {
  setStatus('正在检测本机已安装的 AI 工具...')
  const res = await window.toolboxPlugin.runScript({ action: 'detect', weekOffset })
  setStatus('')
  if (res.ok && res.result) {
    detectedSources = res.result.sources || []
    dayDates = res.result.dayDates || {}
    todayKey = res.result.todayKey || ''
    $('weekRangeText').textContent = `${res.result.weekStart} ~ ${res.result.weekEnd}`
    $('weekBadge').textContent = weekOffset === 0 ? '本周' : weekOffset === -1 ? '上周' : '上上周'

    if (selectedSources.size === 0) {
      detectedSources.filter((s) => s.detected).forEach((s) => selectedSources.add(s.id))
    }
    persistCfg()
    if (!report && res.result.existingDraft?.days) {
      report = res.result.existingDraft
    }
    renderSources()
    renderMain()
  } else {
    lastError = res.error || '初始化检测失败'
    renderMain()
  }
}

async function handleScan() {
  if (busy) return
  const sourcesToScan = Array.from(selectedSources)
  if (useGit && gitRepos.length > 0) sourcesToScan.push('git_repos')
  if (sourcesToScan.length === 0) {
    return showToast('请至少勾选一个本地 AI 数据源')
  }

  busy = true
  lastError = ''
  $('scanBtn').disabled = true
  $('analyzeBtn').disabled = true
  setStatus('正在扫描所选本地 AI 本周聊天记录...')

  try {
    const res = await window.toolboxPlugin.runScript({
      action: 'scan',
      sources: sourcesToScan,
      weekOffset,
      gitRepos
    })
    if (res.ok && res.result) {
      dayDates = res.result.dayDates || dayDates
      sourceStats = res.result.sourceStats || {}
      scannedEntries = res.result.entries || []
      checkedEntryIds = new Set(scannedEntries.map((e) => e.id))
      rawDayFilter = 'all'
      activeTab = 'raw'
      renderSources()
      renderMain()
      showToast(`扫描完成，共找到 ${scannedEntries.length} 条本周记录`)
    } else {
      lastError = res.error || res.stderr || '扫描失败'
      renderMain()
    }
  } finally {
    busy = false
    $('scanBtn').disabled = false
    $('analyzeBtn').disabled = checkedEntryIds.size === 0
    setStatus('')
  }
}

function renderGlobalAiSelector() {
  const sel = $('globalAiSelect')
  const summary = $('globalAiSummary')
  const manualBox = $('manualAiBox')
  if (!sel) return

  const defProfile =
    globalAiProfiles.find((p) => p.id === globalDefaultAiId) || globalAiProfiles[0] || null

  const opts = []
  if (globalAiProfiles.length > 0 && defProfile) {
    opts.push({
      value: '__global_default__',
      label: `跟随全局默认（${defProfile.name} · ${defProfile.model}）`
    })
    for (const p of globalAiProfiles) {
      opts.push({
        value: p.id,
        label: `${p.name} · ${p.model}${p.isDefault ? ' ★' : ''}`
      })
    }
  }
  opts.push({ value: '__manual__', label: '手动填写独立配置' })

  if (
    globalAiProfiles.length === 0 ||
    (selectedAiMode !== '__global_default__' &&
      selectedAiMode !== '__manual__' &&
      !globalAiProfiles.some((p) => p.id === selectedAiMode))
  ) {
    selectedAiMode = globalAiProfiles.length > 0 ? '__global_default__' : '__manual__'
  }

  sel.innerHTML = opts
    .map((o) => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`)
    .join('')
  sel.value = selectedAiMode

  if (selectedAiMode === '__manual__' || globalAiProfiles.length === 0) {
    manualBox.style.display = 'flex'
    summary.style.display = 'none'
  } else {
    manualBox.style.display = 'none'
    const active =
      selectedAiMode === '__global_default__'
        ? defProfile
        : globalAiProfiles.find((p) => p.id === selectedAiMode) || defProfile
    if (active) {
      summary.style.display = 'block'
      summary.innerHTML = `<div style="font-weight:600;color:var(--tb-text);">${escapeHtml(active.name)} <span class="tag found" style="margin-left:4px;">全局共享</span></div><div class="mono" style="margin-top:3px;font-size:10.5px;color:var(--tb-text-3);word-break:break-all;">${escapeHtml(active.model)} · ${escapeHtml(active.baseUrl)}</div>`
    } else {
      summary.style.display = 'none'
    }
  }
}

async function refreshGlobalAiProfiles() {
  if (!window.toolboxPlugin?.ai?.listProfiles) {
    globalAiProfiles = []
    globalDefaultAiId = null
    renderGlobalAiSelector()
    return
  }
  try {
    const snap = await window.toolboxPlugin.ai.listProfiles()
    globalAiProfiles = Array.isArray(snap?.profiles) ? snap.profiles : []
    globalDefaultAiId = snap?.defaultProfileId || null
    if (!savedCfg.aiMode && globalAiProfiles.length > 0) {
      selectedAiMode = '__global_default__'
    }
  } catch {
    globalAiProfiles = []
    globalDefaultAiId = null
  }
  renderGlobalAiSelector()
}

async function handleAnalyze() {
  if (busy) return
  const chosen = scannedEntries.filter((e) => checkedEntryIds.has(e.id))
  if (chosen.length === 0) return showToast('请先扫描并勾选至少 1 条记录')

  const useGlobal = selectedAiMode !== '__manual__' && globalAiProfiles.length > 0
  let baseUrl = ''
  let apiKey = ''
  let model = ''
  let aiProfileId = undefined
  let activeModelLabel = ''

  if (useGlobal) {
    const target =
      selectedAiMode === '__global_default__'
        ? globalAiProfiles.find((p) => p.id === globalDefaultAiId) || globalAiProfiles[0]
        : globalAiProfiles.find((p) => p.id === selectedAiMode)
    if (!target) {
      return showToast('未找到可用的全局 AI 配置，请先在设置中配置')
    }
    aiProfileId = target.id
    activeModelLabel = `${target.name} (${target.model})`
  } else {
    baseUrl = $('apiBaseUrl').value.trim()
    apiKey = $('apiKey').value.trim()
    model = $('apiModel').value.trim()
    if (!baseUrl || !model) {
      return showToast('请先填写左侧的 AI Base URL 和模型名称，或在设置中添加全局 AI 配置')
    }
    activeModelLabel = model
  }
  persistCfg()

  busy = true
  lastError = ''
  $('scanBtn').disabled = true
  $('analyzeBtn').textContent = 'AI 分析中...'
  $('analyzeBtn').disabled = true
  setStatus(`正在请求 ${activeModelLabel} 过滤非工作内容并生成周一到周五日报...`)

  try {
    const payload = {
      action: 'analyze',
      entries: chosen,
      dayDates,
      weekOffset,
      useGlobalAi: useGlobal,
      workContext: $('workContext').value.trim()
    }
    if (!useGlobal) {
      payload.baseUrl = baseUrl
      payload.apiKey = apiKey
      payload.model = model
    }
    const res = await window.toolboxPlugin.runScript(
      payload,
      aiProfileId ? { aiProfileId } : {}
    )
    if (res.ok && res.result) {
      report = res.result
      expandedEmptyDays.clear()
      activeTab = 'report'
      renderMain()
      showToast('周报生成完成，已同步到填表插件共享草稿')
    } else {
      lastError = res.error || res.stderr || 'AI 分析失败'
      renderMain()
    }
  } finally {
    busy = false
    $('scanBtn').disabled = false
    $('analyzeBtn').textContent = '2. AI 生成日报'
    $('analyzeBtn').disabled = checkedEntryIds.size === 0
    setStatus('')
  }
}

// Re-fit auto-growing textareas on window resize
window.addEventListener('resize', () => {
  document.querySelectorAll('.day-textarea').forEach(autoResizeTextarea)
})

// Init saved form inputs
$('apiBaseUrl').value = savedCfg.baseUrl || 'https://api.deepseek.com/v1'
$('apiKey').value = savedCfg.apiKey || ''
$('apiModel').value = savedCfg.model || 'deepseek-chat'
$('workContext').value = savedCfg.workContext || ''

;['apiBaseUrl', 'apiKey', 'apiModel', 'workContext'].forEach((id) => {
  $(id).addEventListener('change', persistCfg)
})

$('toggleSideBtn').onclick = () => setSidebarCollapsed(!sidebarCollapsed)

$('globalAiSelect').onchange = (e) => {
  selectedAiMode = e.target.value
  persistCfg()
  renderGlobalAiSelector()
}

$('openGlobalAiBtn').onclick = () => {
  if (window.toolboxPlugin?.ai?.openSettings) {
    void window.toolboxPlugin.ai.openSettings()
  } else {
    showToast('当前 ToolBox 版本不支持全局 AI 配置，请先升级主程序')
  }
}

window.toolboxPlugin?.ai?.onConfigChange?.(() => {
  void refreshGlobalAiProfiles()
})

$('providerPreset').onchange = (e) => {
  const p = PRESETS[e.target.value]
  if (!p) return
  $('apiBaseUrl').value = p.baseUrl
  $('apiModel').value = p.model
  persistCfg()
  showToast(`已填入 ${e.target.selectedOptions[0].textContent} 接口地址`)
  e.target.value = ''
}

$('toggleKeyBtn').onclick = () => {
  const inp = $('apiKey')
  const show = inp.type === 'password'
  inp.type = show ? 'text' : 'password'
  $('toggleKeyBtn').textContent = show ? '隐藏' : '显示'
}

function switchWeek(offset) {
  weekOffset = offset
  $('wkCur').classList.toggle('active', offset === 0)
  $('wkPrev1').classList.toggle('active', offset === -1)
  $('wkPrev2').classList.toggle('active', offset === -2)
  sourceStats = {}
  scannedEntries = []
  checkedEntryIds.clear()
  detectEnv()
}
$('wkCur').onclick = () => switchWeek(0)
$('wkPrev1').onclick = () => switchWeek(-1)
$('wkPrev2').onclick = () => switchWeek(-2)

$('toggleAllSourcesBtn').onclick = () => {
  const detectedIds = detectedSources.filter((s) => s.detected).map((s) => s.id)
  const allSelected = detectedIds.every((id) => selectedSources.has(id))
  if (allSelected) {
    selectedSources.clear()
  } else {
    detectedIds.forEach((id) => selectedSources.add(id))
  }
  persistCfg()
  renderSources()
}

$('chkGit').onchange = (e) => {
  useGit = e.target.checked
  persistCfg()
}

$('addGitBtn').onclick = async (e) => {
  e.preventDefault()
  const dir = await window.toolboxPlugin.pickPath({ title: '选择本地 Git 项目根目录', mode: 'directory' })
  if (dir && !gitRepos.includes(dir)) {
    gitRepos.push(dir)
    useGit = true
    persistCfg()
    renderSources()
  }
}

$('scanBtn').onclick = handleScan
$('analyzeBtn').onclick = handleAnalyze

$('tabReport').onclick = () => {
  activeTab = 'report'
  renderMain()
}
$('tabRaw').onclick = () => {
  activeTab = 'raw'
  renderMain()
}
$('tabFiltered').onclick = () => {
  activeTab = 'filtered'
  renderMain()
}

$('copyAllBtn').onclick = async () => {
  if (!report) return
  await window.toolboxPlugin.copyText(buildFullWeekPlainText(report))
  showToast('已复制周一到周五完整日报')
}

$('copyJsonBtn').onclick = async () => {
  if (!report) return
  await window.toolboxPlugin.copyText(JSON.stringify(report, null, 2))
  showToast('已复制标准 JSON（可直接粘贴进自动填写插件）')
}

$('syncDraftBtn').onclick = async () => {
  if (!report) return
  const res = await window.toolboxPlugin.runScript({ action: 'save_draft', report })
  if (res.ok) {
    showToast('已同步！打开「文档日报自动填写」插件点击「一键导入」即可')
  }
}

const initialEnvPromise = Promise.all([detectEnv(), refreshGlobalAiProfiles()])

window.toolboxPlugin?.onAction?.(async (actionId) => {
  await initialEnvPromise
  if (actionId === 'scan-this-week') {
    await handleScan()
  } else if (actionId === 'analyze-this-week') {
    await handleScan()
    if (checkedEntryIds.size > 0) {
      await handleAnalyze()
    }
  }
})
