import { buildCurl, parseCurl, parseUrlParams } from './curl.js'
import { escapeHtml, highlightCodeByLang, highlightJs, highlightJson, highlightMarkup } from './highlight.js'

const STORAGE_SAVED = 'tb_api_client_saved_v1'
const STORAGE_HISTORY = 'tb_api_client_history_v1'
const STORAGE_TABS = 'tb_api_client_tabs_v2'
const STORAGE_ENVS = 'tb_api_client_envs_v1'
const STORAGE_UI = 'tb_api_client_ui_v1'

const DEFAULT_SAVED = [
  {
    id: 'sample_market',
    name: 'ToolBox 广场插件列表',
    group: '内置示例',
    method: 'GET',
    url: 'http://172.168.1.52:17890/api/market/plugins',
    params: [],
    headers: [{ key: 'Accept', value: 'application/json', enabled: true }],
    auth: { type: 'none', token: '', username: '', password: '', apiKeyName: 'X-API-Key', apiKeyValue: '', apiKeyIn: 'header' },
    bodyMode: 'none',
    bodyText: '',
    formUrlEncoded: [],
    formData: [],
    insecure: false,
    followRedirects: true,
    timeoutMs: 30000
  },
  {
    id: 'sample_post_echo',
    name: 'POST JSON 示例（httpbin）',
    group: '内置示例',
    method: 'POST',
    url: 'https://httpbin.org/post?source=toolbox',
    params: [{ key: 'source', value: 'toolbox', enabled: true }],
    headers: [
      { key: 'Content-Type', value: 'application/json', enabled: true },
      { key: 'X-Client', value: 'ToolBox-API-Client', enabled: true }
    ],
    auth: { type: 'none', token: '', username: '', password: '', apiKeyName: 'X-API-Key', apiKeyValue: '', apiKeyIn: 'header' },
    bodyMode: 'json',
    bodyText: JSON.stringify({ message: 'Hello ToolBox', tags: ['api', 'curl'] }, null, 2),
    formUrlEncoded: [],
    formData: [],
    insecure: false,
    followRedirects: true,
    timeoutMs: 30000
  }
]

const DEFAULT_ENVS = {
  activeEnvId: '',
  list: [
    {
      id: 'env_local',
      name: '本地开发',
      vars: [
        { key: 'baseUrl', value: 'http://127.0.0.1:8080', enabled: true },
        { key: 'token', value: '', enabled: true }
      ]
    }
  ]
}

function loadStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return cloneObj(fallback)
    const parsed = JSON.parse(raw)
    return parsed ?? cloneObj(fallback)
  } catch {
    return cloneObj(fallback)
  }
}

function saveStorage(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val))
  } catch {
    // ignore storage quota errors
  }
}

function cloneObj(v) {
  return JSON.parse(JSON.stringify(v))
}

function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
}

function makeBlankReq() {
  return {
    id: '',
    name: '',
    group: '',
    method: 'GET',
    url: '',
    params: [],
    headers: [],
    auth: {
      type: 'none',
      token: '',
      username: '',
      password: '',
      apiKeyName: 'X-API-Key',
      apiKeyValue: '',
      apiKeyIn: 'header'
    },
    bodyMode: 'none',
    bodyText: '',
    formUrlEncoded: [],
    formData: [],
    insecure: false,
    followRedirects: true,
    timeoutMs: 30000
  }
}

function normalizeReq(raw) {
  const base = makeBlankReq()
  if (!raw || typeof raw !== 'object') return base
  return {
    ...base,
    ...cloneObj(raw),
    auth: { ...base.auth, ...(raw.auth || {}) },
    params: Array.isArray(raw.params) ? cloneObj(raw.params) : [],
    headers: Array.isArray(raw.headers) ? cloneObj(raw.headers) : [],
    formUrlEncoded: Array.isArray(raw.formUrlEncoded) ? cloneObj(raw.formUrlEncoded) : [],
    formData: Array.isArray(raw.formData) ? cloneObj(raw.formData) : []
  }
}

function makeTab(initialReq = null, { dirty = false } = {}) {
  return {
    tabId: uid('tab'),
    req: initialReq ? normalizeReq(initialReq) : makeBlankReq(),
    reqTab: 'params',
    respTab: 'pretty',
    dirty: Boolean(dirty),
    sending: false,
    response: null,
    error: null,
    streamLogs: [],
    respSearchOpen: false,
    respSearchQuery: '',
    respMatchIndex: 0
  }
}

// ---------------- Persistent App State ----------------
let savedList = (() => {
  const loaded = loadStorage(STORAGE_SAVED, DEFAULT_SAVED)
  return Array.isArray(loaded) ? loaded.map(normalizeReq) : DEFAULT_SAVED.map(normalizeReq)
})()

let historyList = (() => {
  const loaded = loadStorage(STORAGE_HISTORY, [])
  return Array.isArray(loaded) ? loaded.map(normalizeReq) : []
})()

let envState = (() => {
  const loaded = loadStorage(STORAGE_ENVS, DEFAULT_ENVS)
  if (loaded && Array.isArray(loaded.list)) return loaded
  return cloneObj(DEFAULT_ENVS)
})()

const uiPrefs = (() => {
  const loaded = loadStorage(STORAGE_UI, { isHorizontal: false, splitRatio: 44, sidebarCollapsed: false })
  return {
    isHorizontal: Boolean(loaded?.isHorizontal),
    splitRatio: Math.max(20, Math.min(80, Number(loaded?.splitRatio) || 44)),
    sidebarCollapsed: Boolean(loaded?.sidebarCollapsed)
  }
})()

let sideTab = 'saved'
const collapsedGroups = new Set()
let envEditingId = envState.list[0]?.id || ''
let activeCodeLang = 'curl'
let currentExportCode = ''

// Restore open workbench tabs
let tabs = []
let activeTabId = ''
;(() => {
  const persisted = loadStorage(STORAGE_TABS, null)
  if (persisted && Array.isArray(persisted.tabs) && persisted.tabs.length > 0) {
    tabs = persisted.tabs.slice(0, 20).map((t) => ({
      ...makeTab(t.req, { dirty: Boolean(t.dirty) }),
      tabId: t.tabId || uid('tab'),
      reqTab: t.reqTab || 'params',
      respTab: t.respTab || 'pretty'
    }))
    activeTabId = tabs.some((t) => t.tabId === persisted.activeTabId)
      ? persisted.activeTabId
      : tabs[0].tabId
  } else {
    const first = savedList[0] ? makeTab(savedList[0], { dirty: false }) : makeTab(null, { dirty: false })
    tabs = [first]
    activeTabId = first.tabId
  }
})()

function getActiveTab() {
  return tabs.find((t) => t.tabId === activeTabId) || tabs[0]
}

function persistTabs() {
  saveStorage(STORAGE_TABS, {
    activeTabId,
    tabs: tabs.map((t) => ({
      tabId: t.tabId,
      req: t.req,
      reqTab: t.reqTab,
      respTab: t.respTab,
      dirty: t.dirty
    }))
  })
}

function persistUiPrefs() {
  saveStorage(STORAGE_UI, uiPrefs)
}

function persistEnvs() {
  saveStorage(STORAGE_ENVS, envState)
}

const $ = (id) => document.getElementById(id)

let toastTimer = null
function showToast(msg) {
  const el = $('toast')
  el.textContent = msg
  el.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => el.classList.remove('show'), 2100)
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}

function getTabDisplayTitle(tab) {
  if (tab.req.name && tab.req.name.trim()) return tab.req.name.trim()
  const url = (tab.req.url || '').trim()
  if (url) {
    const stripped = url.replace(/^https?:\/\//i, '').split('?')[0]
    return stripped || url
  }
  return '未命名请求'
}

function markActiveDirty() {
  const tab = getActiveTab()
  if (!tab.dirty) {
    tab.dirty = true
    renderWbTabs()
  }
  persistTabs()
}

// ---------------- Environment Variables ----------------
function getActiveEnvVarsMap() {
  if (!envState.activeEnvId) return {}
  const env = envState.list.find((e) => e.id === envState.activeEnvId)
  if (!env) return {}
  const map = {}
  for (const row of env.vars || []) {
    if (row && row.enabled && row.key && row.key.trim()) {
      map[row.key.trim()] = String(row.value ?? '')
    }
  }
  return map
}

function substituteVars(text, varsMap) {
  const s = String(text ?? '')
  if (!s.includes('{{')) return s
  return s.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (match, name) =>
    Object.prototype.hasOwnProperty.call(varsMap, name) ? varsMap[name] : match
  )
}

function resolveRequestWithEnv(rawReq) {
  const vars = getActiveEnvVarsMap()
  if (Object.keys(vars).length === 0) return cloneObj(rawReq)
  const r = cloneObj(rawReq)
  r.url = substituteVars(r.url, vars)
  r.params = (r.params || []).map((p) => ({ ...p, key: substituteVars(p.key, vars), value: substituteVars(p.value, vars) }))
  r.headers = (r.headers || []).map((h) => ({ ...h, key: substituteVars(h.key, vars), value: substituteVars(h.value, vars) }))
  if (r.auth) {
    r.auth.token = substituteVars(r.auth.token, vars)
    r.auth.username = substituteVars(r.auth.username, vars)
    r.auth.password = substituteVars(r.auth.password, vars)
    r.auth.apiKeyName = substituteVars(r.auth.apiKeyName, vars)
    r.auth.apiKeyValue = substituteVars(r.auth.apiKeyValue, vars)
  }
  r.bodyText = substituteVars(r.bodyText, vars)
  r.formUrlEncoded = (r.formUrlEncoded || []).map((f) => ({
    ...f,
    key: substituteVars(f.key, vars),
    value: substituteVars(f.value, vars)
  }))
  r.formData = (r.formData || []).map((f) => ({
    ...f,
    key: substituteVars(f.key, vars),
    value: f.kind === 'file' ? f.value : substituteVars(f.value, vars)
  }))
  return r
}

function renderEnvSelect() {
  const sel = $('envSelect')
  const opts = ['<option value="">无环境</option>']
  for (const env of envState.list) {
    const count = (env.vars || []).filter((v) => v.enabled && v.key?.trim()).length
    opts.push(
      `<option value="${escapeHtml(env.id)}" ${env.id === envState.activeEnvId ? 'selected' : ''}>${escapeHtml(env.name)} (${count})</option>`
    )
  }
  sel.innerHTML = opts.join('')
  sel.classList.toggle('active-env', Boolean(envState.activeEnvId))
}

function renderEnvModal() {
  const listEl = $('envList')
  const editorEl = $('envEditorPane')
  if (!envState.list.some((e) => e.id === envEditingId)) {
    envEditingId = envState.list[0]?.id || ''
  }

  listEl.innerHTML = ''
  if (envState.list.length === 0) {
    listEl.innerHTML = '<div style="font-size:11px;color:var(--tb-text-3);padding:8px 4px;">暂无环境</div>'
  } else {
    for (const env of envState.list) {
      const row = document.createElement('div')
      row.className = 'env-list-item' + (env.id === envEditingId ? ' active' : '')
      row.innerHTML = `
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(env.name)}</span>
        ${env.id === envState.activeEnvId ? '<span style="color:#10b981;font-size:10px;">●</span>' : ''}
      `
      row.onclick = () => {
        envEditingId = env.id
        renderEnvModal()
      }
      listEl.appendChild(row)
    }
  }

  editorEl.innerHTML = ''
  const cur = envState.list.find((e) => e.id === envEditingId)
  if (!cur) {
    editorEl.innerHTML = '<div class="empty-state" style="min-height:200px;">点击左侧「＋ 新建环境」创建变量集</div>'
    return
  }

  const head = document.createElement('div')
  head.style.cssText = 'display:flex;align-items:center;gap:8px;'
  head.innerHTML = `
    <input id="envNameEdit" class="kv-input" style="flex:1;height:30px;font-family:inherit;font-size:12px;" value="${escapeHtml(cur.name)}" placeholder="环境名称（如：测试环境）" />
    <button id="envActivateBtn" class="btn btn-sm ${cur.id === envState.activeEnvId ? 'btn-primary' : ''}" type="button">
      ${cur.id === envState.activeEnvId ? '当前已启用' : '启用此环境'}
    </button>
    <button id="envDeleteBtn" class="btn btn-sm btn-danger" type="button">删除</button>
  `
  head.querySelector('#envNameEdit').oninput = (e) => {
    cur.name = e.target.value.trim() || '未命名环境'
    persistEnvs()
    renderEnvSelect()
    const item = listEl.querySelector('.env-list-item.active span')
    if (item) item.textContent = cur.name
  }
  head.querySelector('#envActivateBtn').onclick = () => {
    envState.activeEnvId = envState.activeEnvId === cur.id ? '' : cur.id
    persistEnvs()
    renderEnvSelect()
    renderEnvModal()
    showToast(envState.activeEnvId ? `已启用环境「${cur.name}」` : '已关闭环境变量')
  }
  head.querySelector('#envDeleteBtn').onclick = () => {
    envState.list = envState.list.filter((e) => e.id !== cur.id)
    if (envState.activeEnvId === cur.id) envState.activeEnvId = ''
    envEditingId = envState.list[0]?.id || ''
    persistEnvs()
    renderEnvSelect()
    renderEnvModal()
    showToast('已删除环境')
  }
  editorEl.appendChild(head)

  const tableHost = document.createElement('div')
  tableHost.style.cssText = 'flex:1;overflow-y:auto;border:1px solid var(--tb-border);border-radius:8px;'
  tableHost.appendChild(
    renderKvTable(cur.vars, {
      focusRootId: 'envEditorPane',
      keyPlaceholder: '变量名（如 baseUrl）',
      valPlaceholder: '变量值（如 http://127.0.0.1:8080）',
      onChange: () => {
        persistEnvs()
        renderEnvSelect()
      },
      onRerender: renderEnvModal
    })
  )
  editorEl.appendChild(tableHost)
}

// ---------------- Workbench Tabs ----------------
function createNewBlankTab({ focusUrl = true } = {}) {
  const t = makeTab(null, { dirty: false })
  tabs.push(t)
  activeTabId = t.tabId
  persistTabs()
  syncAllViews()
  if (focusUrl) {
    $('urlInput').focus()
    $('urlInput').select()
  }
  return t
}

function openRequestInTab(item, { asCopy = false } = {}) {
  if (!asCopy && item.id) {
    const existing = tabs.find((t) => t.req.id && t.req.id === item.id)
    if (existing) {
      activeTabId = existing.tabId
      persistTabs()
      syncAllViews()
      return
    }
  }

  const nextReq = normalizeReq(item)
  if (asCopy) {
    nextReq.id = ''
    nextReq.name = nextReq.name ? `${nextReq.name} (副本)` : ''
  }

  const cur = getActiveTab()
  const isUntouchedBlank =
    cur && !cur.dirty && !cur.sending && !cur.req.id && !cur.req.url.trim() && !cur.response && !cur.error

  if (isUntouchedBlank) {
    cur.req = nextReq
    cur.dirty = asCopy
    cur.response = null
    cur.error = null
    cur.reqTab = nextReq.bodyMode !== 'none' ? 'body' : 'params'
  } else {
    const created = makeTab(nextReq, { dirty: asCopy })
    created.reqTab = nextReq.bodyMode !== 'none' ? 'body' : 'params'
    tabs.push(created)
    activeTabId = created.tabId
  }
  persistTabs()
  syncAllViews()
}

function duplicateActiveTab() {
  const cur = getActiveTab()
  openRequestInTab(cur.req, { asCopy: true })
  showToast('已复制当前请求到新标签页')
}

function closeTab(tabId) {
  const idx = tabs.findIndex((t) => t.tabId === tabId)
  if (idx === -1) return
  if (tabs[idx].sending) {
    showToast('该标签页正在请求中，请先点击取消')
    return
  }
  if (tabs.length === 1) {
    // Reset last tab to clean blank request
    tabs[0] = makeTab(null, { dirty: false })
    activeTabId = tabs[0].tabId
  } else {
    tabs.splice(idx, 1)
    if (activeTabId === tabId) {
      const nextIdx = Math.min(idx, tabs.length - 1)
      activeTabId = tabs[nextIdx].tabId
    }
  }
  persistTabs()
  syncAllViews()
}

function renderWbTabs() {
  const scroll = $('wbTabsScroll')
  scroll.innerHTML = ''
  for (const tab of tabs) {
    const isActive = tab.tabId === activeTabId
    const el = document.createElement('div')
    el.className = 'wb-tab' + (isActive ? ' active' : '')
    el.setAttribute('role', 'tab')
    el.setAttribute('aria-selected', isActive ? 'true' : 'false')
    const title = getTabDisplayTitle(tab)
    el.title = `${tab.req.method} ${tab.req.url || title}`

    el.innerHTML = `
      <span class="wb-tab-method m-${escapeHtml(tab.req.method)}">${escapeHtml(tab.req.method)}</span>
      <span class="wb-tab-title">${escapeHtml(title)}</span>
      ${tab.sending ? '<span class="wb-tab-dot sending" title="请求中"></span>' : tab.dirty ? '<span class="wb-tab-dot" title="有未保存改动"></span>' : ''}
      <button class="wb-tab-close" type="button" title="关闭标签">✕</button>
    `
    el.onclick = (e) => {
      if (e.target.closest('.wb-tab-close')) return
      if (activeTabId !== tab.tabId) {
        activeTabId = tab.tabId
        persistTabs()
        syncAllViews()
      }
    }
    el.onauxclick = (e) => {
      if (e.button === 1) {
        e.preventDefault()
        closeTab(tab.tabId)
      }
    }
    el.querySelector('.wb-tab-close').onclick = (e) => {
      e.stopPropagation()
      closeTab(tab.tabId)
    }
    scroll.appendChild(el)
  }
  const activeEl = scroll.querySelector('.wb-tab.active')
  if (activeEl) activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

// ---------------- Search Highlight ----------------
function renderTextWithSearch(rawText, query, activeIdx) {
  if (!query) return { html: escapeHtml(rawText), count: 0 }
  const escapedQuery = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(escapedQuery, 'gi')
  let out = ''
  let lastIndex = 0
  let count = 0
  let m
  while ((m = re.exec(rawText)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex += 1
      continue
    }
    out += escapeHtml(rawText.slice(lastIndex, m.index))
    const cls = count === activeIdx ? 'hl active-hl' : 'hl'
    out += `<mark class="${cls}" data-hl-idx="${count}">${escapeHtml(m[0])}</mark>`
    count += 1
    lastIndex = m.index + m[0].length
    if (count >= 1500) break
  }
  out += escapeHtml(rawText.slice(lastIndex))
  return { html: out, count }
}

// ---------------- URL & Params Sync ----------------
function syncUrlFromParams() {
  const req = getActiveTab().req
  const raw = req.url.trim()
  if (!raw) return
  const base = raw.split('?')[0]
  const sp = new URLSearchParams()
  for (const p of req.params) {
    if (p.enabled && p.key.trim()) sp.append(p.key.trim(), p.value)
  }
  const qs = sp.toString().replace(/%7B%7B([a-zA-Z0-9_.-]+)%7D%7D/gi, '{{$1}}')
  req.url = qs ? `${base}?${qs}` : base
  $('urlInput').value = req.url
}

function syncParamsFromUrl() {
  const tab = getActiveTab()
  tab.req.params = parseUrlParams(tab.req.url)
  updateTabCounts()
  if (tab.reqTab === 'params') renderReqPane()
}

function updateMethodSelectColor() {
  const req = getActiveTab().req
  const sel = $('methodSelect')
  sel.className = `method-select m-${req.method}`
}

function updateTabCounts() {
  const req = getActiveTab().req
  $('cntParams').textContent = String(req.params.filter((p) => p.enabled && p.key.trim()).length)
  $('cntHeaders').textContent = String(req.headers.filter((h) => h.enabled && h.key.trim()).length)
  $('cntBody').textContent = req.bodyMode
  const authNames = { none: '无', bearer: 'Bearer', basic: 'Basic', apikey: 'API Key' }
  $('cntAuth').textContent = authNames[req.auth?.type || 'none'] || '无'
}

function applyReqToTopBar() {
  const tab = getActiveTab()
  const req = tab.req
  $('methodSelect').value = req.method
  updateMethodSelectColor()
  $('urlInput').value = req.url
  $('sendBtn').textContent = tab.sending ? '取消' : '发送'
  $('sendBtn').className = tab.sending ? 'btn btn-danger' : 'btn btn-primary'
  updateTabCounts()
}

// ---------------- Sidebar ----------------
function createSidebarRow(item, activeReqId) {
  const row = document.createElement('div')
  row.className = 'req-item' + (item.id && item.id === activeReqId ? ' active' : '')
  const shortUrl = (item.url || '').replace(/^https?:\/\//i, '')
  let statusBadge = ''
  if (sideTab === 'history' && item._lastStatus) {
    const sc = item._lastStatus
    const cls = sc >= 200 && sc < 300 ? 'st-2xx' : sc >= 300 && sc < 400 ? 'st-3xx' : sc >= 400 && sc < 500 ? 'st-4xx' : 'st-5xx'
    statusBadge = `<span class="hist-badge ${cls}">${sc}${item._lastMs ? ` · ${item._lastMs}ms` : ''}</span>`
  }
  row.innerHTML = `
    <span class="method-pill m-${escapeHtml(item.method)}">${escapeHtml(item.method)}</span>
    <div class="req-item-meta">
      <div class="req-item-title">${escapeHtml(item.name || shortUrl || '未命名请求')}</div>
      <div class="req-item-sub">
        <span class="req-item-url">${escapeHtml(shortUrl || '空白 URL')}</span>
        ${statusBadge}
      </div>
    </div>
    <div class="req-item-actions">
      ${sideTab === 'saved' ? '<button class="req-act-btn dup" type="button" title="复制到新标签">⧉</button>' : ''}
      <button class="req-act-btn del" type="button" title="删除">✕</button>
    </div>
  `
  row.onclick = (e) => {
    if (e.target.closest('.req-act-btn')) return
    openRequestInTab(item, { asCopy: sideTab === 'history' })
  }
  const dupBtn = row.querySelector('.req-act-btn.dup')
  if (dupBtn) {
    dupBtn.onclick = (e) => {
      e.stopPropagation()
      openRequestInTab(item, { asCopy: true })
      showToast(`已复制「${item.name || '接口'}」到新标签`)
    }
  }
  row.querySelector('.req-act-btn.del').onclick = (e) => {
    e.stopPropagation()
    if (sideTab === 'saved') {
      savedList = savedList.filter((x) => x.id !== item.id)
      saveStorage(STORAGE_SAVED, savedList)
      for (const t of tabs) {
        if (t.req.id === item.id) {
          t.req.id = ''
          t.dirty = true
        }
      }
      persistTabs()
      renderWbTabs()
    } else {
      historyList = historyList.filter((x) => x.id !== item.id)
      saveStorage(STORAGE_HISTORY, historyList)
    }
    renderSidebar()
  }
  return row
}

function renderSidebar() {
  const q = $('sideSearch').value.trim().toLowerCase()
  const list = sideTab === 'saved' ? savedList : historyList
  const filtered = q
    ? list.filter(
        (item) =>
          (item.name || '').toLowerCase().includes(q) ||
          (item.group || '').toLowerCase().includes(q) ||
          (item.url || '').toLowerCase().includes(q) ||
          (item.method || '').toLowerCase().includes(q)
      )
    : list

  $('sideTabSaved').classList.toggle('active', sideTab === 'saved')
  $('sideTabHistory').classList.toggle('active', sideTab === 'history')
  $('sideCount').textContent = `${filtered.length} 项`
  $('clearSideBtn').style.display = sideTab === 'history' ? '' : 'none'

  const container = $('sideList')
  container.innerHTML = ''
  const activeReqId = getActiveTab().req.id

  if (filtered.length === 0) {
    container.innerHTML = `<div style="padding:28px 12px;text-align:center;font-size:11.5px;color:var(--tb-text-3);">${
      sideTab === 'saved' ? '暂无收藏接口，点击顶部「保存」添加' : '暂无历史请求记录'
    }</div>`
    return
  }

  if (sideTab === 'saved') {
    const hasAnyGroup = filtered.some((x) => (x.group || '').trim() !== '')
    if (!hasAnyGroup) {
      for (const item of filtered) container.appendChild(createSidebarRow(item, activeReqId))
      return
    }
    const groups = new Map()
    for (const item of filtered) {
      const gName = (item.group || '').trim() || '默认收藏'
      if (!groups.has(gName)) groups.set(gName, [])
      groups.get(gName).push(item)
    }
    for (const [gName, items] of groups.entries()) {
      const isCollapsed = !q && collapsedGroups.has(gName)
      const gh = document.createElement('div')
      gh.className = 'group-header'
      gh.innerHTML = `<span>${isCollapsed ? '▸' : '▾'} ${escapeHtml(gName)}</span><span>${items.length}</span>`
      gh.onclick = () => {
        if (collapsedGroups.has(gName)) collapsedGroups.delete(gName)
        else collapsedGroups.add(gName)
        renderSidebar()
      }
      container.appendChild(gh)
      if (!isCollapsed) {
        for (const item of items) container.appendChild(createSidebarRow(item, activeReqId))
      }
    }
  } else {
    for (const item of filtered) container.appendChild(createSidebarRow(item, activeReqId))
  }
}

// ---------------- Key-Value Table Component ----------------
function renderKvTable(rows, opts) {
  const wrap = document.createElement('div')
  wrap.className = 'kv-wrap'
  const rerender = opts.onRerender || renderReqPane

  const head = document.createElement('div')
  head.className = 'kv-head' + (opts.multipart ? ' multipart' : '')
  head.innerHTML = opts.multipart
    ? '<span></span><span>字段名 (Key)</span><span>类型</span><span>值 / 本地文件路径</span><span></span>'
    : '<span></span><span>参数名 (Key)</span><span>参数值 (Value)</span><span></span>'
  wrap.appendChild(head)

  const renderRows = [...rows, { key: '', value: '', kind: 'text', enabled: true, _ghost: true }]

  renderRows.forEach((row, idx) => {
    const line = document.createElement('div')
    line.className = 'kv-row' + (opts.multipart ? ' multipart' : '')

    const chk = document.createElement('input')
    chk.type = 'checkbox'
    chk.className = 'kv-check'
    chk.checked = Boolean(row.enabled)
    chk.disabled = Boolean(row._ghost)
    chk.onchange = () => {
      rows[idx].enabled = chk.checked
      opts.onChange()
    }

    const keyInput = document.createElement('input')
    keyInput.className = 'kv-input'
    keyInput.placeholder = opts.keyPlaceholder || 'Key'
    keyInput.value = row.key || ''
    keyInput.oninput = () => {
      if (row._ghost) {
        rows.push({ key: keyInput.value, value: '', kind: 'text', enabled: true })
        opts.onChange()
        rerender()
        const parentWrap = $(opts.focusRootId || 'reqPaneBody')
        const target = parentWrap?.querySelectorAll('.kv-row')[idx]?.querySelectorAll('.kv-input')[0]
        if (target) {
          target.focus()
          const len = target.value.length
          try { target.setSelectionRange(len, len) } catch { /* ignore */ }
        }
      } else {
        rows[idx].key = keyInput.value
        opts.onChange()
      }
    }

    line.appendChild(chk)
    line.appendChild(keyInput)

    if (opts.multipart) {
      const kindSel = document.createElement('select')
      kindSel.className = 'kv-input'
      kindSel.innerHTML = '<option value="text">Text</option><option value="file">File</option>'
      kindSel.value = row.kind || 'text'
      kindSel.disabled = Boolean(row._ghost)
      kindSel.onchange = () => {
        rows[idx].kind = kindSel.value
        opts.onChange()
        rerender()
      }
      line.appendChild(kindSel)
    }

    if (opts.multipart && !row._ghost && row.kind === 'file') {
      const cell = document.createElement('div')
      cell.className = 'kv-file-cell'
      const valInput = document.createElement('input')
      valInput.className = 'kv-input'
      valInput.placeholder = '选择本地文件路径...'
      valInput.value = row.value || ''
      valInput.oninput = () => {
        rows[idx].value = valInput.value
        opts.onChange()
      }
      const pickBtn = document.createElement('button')
      pickBtn.type = 'button'
      pickBtn.className = 'btn btn-sm'
      pickBtn.textContent = '浏览'
      pickBtn.onclick = async () => {
        const picked = await window.toolboxPlugin.pickPath({ title: '选择上传文件', mode: 'file' })
        if (picked) {
          rows[idx].value = picked
          opts.onChange()
          rerender()
        }
      }
      cell.appendChild(valInput)
      cell.appendChild(pickBtn)
      line.appendChild(cell)
    } else {
      const valInput = document.createElement('input')
      valInput.className = 'kv-input'
      valInput.placeholder = opts.valPlaceholder || 'Value'
      valInput.value = row.value || ''
      valInput.oninput = () => {
        if (row._ghost) {
          rows.push({ key: '', value: valInput.value, kind: 'text', enabled: true })
          opts.onChange()
          rerender()
          const parentWrap = $(opts.focusRootId || 'reqPaneBody')
          const cellInputs = parentWrap?.querySelectorAll('.kv-row')[idx]?.querySelectorAll('.kv-input')
          const target = cellInputs?.[cellInputs.length - 1]
          if (target) {
            target.focus()
            const len = target.value.length
            try { target.setSelectionRange(len, len) } catch { /* ignore */ }
          }
        } else {
          rows[idx].value = valInput.value
          opts.onChange()
        }
      }
      line.appendChild(valInput)
    }

    const delBtn = document.createElement('button')
    delBtn.type = 'button'
    delBtn.className = 'btn btn-sm btn-ghost'
    delBtn.textContent = row._ghost ? '' : '✕'
    delBtn.disabled = Boolean(row._ghost)
    delBtn.onclick = () => {
      rows.splice(idx, 1)
      opts.onChange()
      rerender()
    }
    line.appendChild(delBtn)

    wrap.appendChild(line)
  })

  return wrap
}

// ---------------- Request Pane ----------------
function updateJsonBadge(badgeEl, text) {
  if (!badgeEl) return
  const trimmed = String(text || '').trim()
  if (!trimmed) {
    badgeEl.style.display = 'none'
    return
  }
  badgeEl.style.display = ''
  try {
    // Allow {{var}} placeholders inside JSON strings/values by temporarily replacing them when validating
    const probe = trimmed.replace(/\{\{\s*[a-zA-Z0-9_.-]+\s*\}\}/g, '0')
    JSON.parse(probe)
    badgeEl.className = 'json-status ok'
    badgeEl.textContent = 'JSON 有效'
  } catch (err) {
    badgeEl.className = 'json-status err'
    badgeEl.textContent = 'JSON 语法错误'
    badgeEl.title = err.message
  }
}

function renderReqPane() {
  const tab = getActiveTab()
  const req = tab.req
  document.querySelectorAll('[data-req-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.reqTab === tab.reqTab)
  })
  const host = $('reqPaneBody')
  host.innerHTML = ''

  if (tab.reqTab === 'params') {
    host.appendChild(
      renderKvTable(req.params, {
        keyPlaceholder: 'query key',
        valPlaceholder: 'value（支持 {{变量}}）',
        onChange: () => {
          syncUrlFromParams()
          updateTabCounts()
          markActiveDirty()
        }
      })
    )
    return
  }

  if (tab.reqTab === 'headers') {
    const bar = document.createElement('div')
    bar.className = 'body-toolbar'
    bar.innerHTML = `
      <span style="font-size:11px;color:var(--tb-text-3);">常用 Header 快捷添加：</span>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button class="btn btn-sm" data-preset-h="Content-Type:application/json">+ JSON</button>
        <button class="btn btn-sm" data-preset-h="Accept:application/json">+ Accept JSON</button>
        <button class="btn btn-sm" data-preset-h="Authorization:Bearer {{token}}">+ Bearer</button>
        <button class="btn btn-sm" data-preset-h="X-Requested-With:XMLHttpRequest">+ XHR</button>
      </div>
    `
    bar.querySelectorAll('[data-preset-h]').forEach((b) => {
      b.onclick = () => {
        const idx = b.dataset.presetH.indexOf(':')
        const k = b.dataset.presetH.slice(0, idx)
        const v = b.dataset.presetH.slice(idx + 1)
        const existing = req.headers.find((h) => h.key.toLowerCase() === k.toLowerCase())
        if (existing) {
          existing.value = v
          existing.enabled = true
        } else {
          req.headers.push({ key: k, value: v, enabled: true })
        }
        updateTabCounts()
        markActiveDirty()
        renderReqPane()
      }
    })
    host.appendChild(bar)
    host.appendChild(
      renderKvTable(req.headers, {
        keyPlaceholder: 'Header Name (e.g. X-Token)',
        valPlaceholder: 'Header Value（支持 {{变量}}）',
        onChange: () => {
          updateTabCounts()
          markActiveDirty()
        }
      })
    )
    return
  }

  if (tab.reqTab === 'body') {
    const wrap = document.createElement('div')
    wrap.style.cssText = 'display:flex;flex-direction:column;height:100%;min-height:0;'

    const bar = document.createElement('div')
    bar.className = 'body-toolbar'
    const modes = [
      { id: 'none', label: 'None' },
      { id: 'json', label: 'JSON' },
      { id: 'raw', label: 'Raw Text' },
      { id: 'urlencoded', label: 'x-www-form-urlencoded' },
      { id: 'multipart', label: 'multipart/form-data' }
    ]
    const rg = document.createElement('div')
    rg.className = 'radio-group'
    modes.forEach((m) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'radio-pill' + (req.bodyMode === m.id ? ' active' : '')
      b.textContent = m.label
      b.onclick = () => {
        req.bodyMode = m.id
        updateTabCounts()
        markActiveDirty()
        renderReqPane()
      }
      rg.appendChild(b)
    })
    bar.appendChild(rg)

    let jsonBadge = null
    if (req.bodyMode === 'json') {
      const tools = document.createElement('div')
      tools.style.cssText = 'display:flex;align-items:center;gap:6px;'
      jsonBadge = document.createElement('span')
      jsonBadge.className = 'json-status'
      updateJsonBadge(jsonBadge, req.bodyText)

      const fmtBtn = document.createElement('button')
      fmtBtn.type = 'button'
      fmtBtn.className = 'btn btn-sm'
      fmtBtn.textContent = '格式化'
      fmtBtn.onclick = () => {
        try {
          req.bodyText = JSON.stringify(JSON.parse(req.bodyText), null, 2)
          markActiveDirty()
          renderReqPane()
          showToast('JSON 格式化成功')
        } catch (err) {
          showToast('JSON 语法错误：' + err.message)
        }
      }

      const minBtn = document.createElement('button')
      minBtn.type = 'button'
      minBtn.className = 'btn btn-sm btn-ghost'
      minBtn.textContent = '压缩'
      minBtn.onclick = () => {
        try {
          req.bodyText = JSON.stringify(JSON.parse(req.bodyText))
          markActiveDirty()
          renderReqPane()
          showToast('JSON 已压缩为单行')
        } catch (err) {
          showToast('JSON 语法错误：' + err.message)
        }
      }

      tools.appendChild(jsonBadge)
      tools.appendChild(fmtBtn)
      tools.appendChild(minBtn)
      bar.appendChild(tools)
    }

    wrap.appendChild(bar)

    const content = document.createElement('div')
    content.style.cssText = 'flex:1;min-height:0;overflow:auto;'

    if (req.bodyMode === 'none') {
      content.innerHTML = `<div class="empty-state"><div>当前请求不发送 Body（适用于 GET / HEAD 等）</div></div>`
    } else if (req.bodyMode === 'json') {
      const editorWrap = document.createElement('div')
      editorWrap.className = 'json-editor-wrap'

      const backdrop = document.createElement('pre')
      backdrop.className = 'json-editor-layer json-editor-backdrop'
      backdrop.setAttribute('aria-hidden', 'true')

      const ta = document.createElement('textarea')
      ta.className = 'json-editor-layer json-editor-input'
      ta.spellcheck = false
      ta.value = req.bodyText || ''
      ta.placeholder = '{\n  "key": "value"\n}'

      const renderBackdrop = (val) => {
        if (!val) {
          backdrop.innerHTML = ''
          return
        }
        const safeText = val.endsWith('\n') ? val + ' ' : val
        backdrop.innerHTML =
          val.length <= 80_000 ? highlightJson(safeText, { highlightVars: true }) : escapeHtml(safeText)
      }
      renderBackdrop(ta.value)

      ta.onscroll = () => {
        backdrop.scrollTop = ta.scrollTop
        backdrop.scrollLeft = ta.scrollLeft
      }
      ta.oninput = () => {
        req.bodyText = ta.value
        renderBackdrop(ta.value)
        if (jsonBadge) updateJsonBadge(jsonBadge, ta.value)
        markActiveDirty()
      }
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
          e.preventDefault()
          const start = ta.selectionStart
          const end = ta.selectionEnd
          ta.value = ta.value.slice(0, start) + '  ' + ta.value.slice(end)
          ta.selectionStart = ta.selectionEnd = start + 2
          req.bodyText = ta.value
          renderBackdrop(ta.value)
          if (jsonBadge) updateJsonBadge(jsonBadge, ta.value)
          markActiveDirty()
        }
      })

      editorWrap.appendChild(backdrop)
      editorWrap.appendChild(ta)
      content.style.overflow = 'hidden'
      content.appendChild(editorWrap)
    } else if (req.bodyMode === 'raw') {
      const ta = document.createElement('textarea')
      ta.className = 'code-area'
      ta.spellcheck = false
      ta.value = req.bodyText || ''
      ta.placeholder = '输入原始文本内容...'
      ta.oninput = () => {
        req.bodyText = ta.value
        markActiveDirty()
      }
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
          e.preventDefault()
          const start = ta.selectionStart
          const end = ta.selectionEnd
          ta.value = ta.value.slice(0, start) + '  ' + ta.value.slice(end)
          ta.selectionStart = ta.selectionEnd = start + 2
          req.bodyText = ta.value
          markActiveDirty()
        }
      })
      content.appendChild(ta)
    } else if (req.bodyMode === 'urlencoded') {
      content.appendChild(
        renderKvTable(req.formUrlEncoded, {
          keyPlaceholder: 'field',
          valPlaceholder: 'value',
          onChange: markActiveDirty
        })
      )
    } else if (req.bodyMode === 'multipart') {
      content.appendChild(
        renderKvTable(req.formData, {
          multipart: true,
          keyPlaceholder: 'field / file',
          valPlaceholder: 'value',
          onChange: markActiveDirty
        })
      )
    }

    wrap.appendChild(content)
    host.appendChild(wrap)
    return
  }

  if (tab.reqTab === 'auth') {
    const form = document.createElement('div')
    form.className = 'form-pad'
    form.innerHTML = `
      <div class="field">
        <label>鉴权方式</label>
        <select id="authTypeSel" class="kv-input" style="height:32px;">
          <option value="none">无鉴权 (No Auth)</option>
          <option value="bearer">Bearer Token</option>
          <option value="basic">Basic Auth</option>
          <option value="apikey">API Key</option>
        </select>
      </div>
      <div id="authFields"></div>
    `
    const sel = form.querySelector('#authTypeSel')
    sel.value = req.auth.type || 'none'
    sel.onchange = () => {
      req.auth.type = sel.value
      updateTabCounts()
      markActiveDirty()
      renderReqPane()
    }

    const area = form.querySelector('#authFields')
    if (req.auth.type === 'bearer') {
      area.innerHTML = `
        <div class="field">
          <label>Token（自动注入 Authorization: Bearer &lt;token&gt;，支持 {{token}}）</label>
          <input id="authBearer" class="kv-input" style="height:32px;" value="${escapeHtml(req.auth.token)}" placeholder="粘贴 JWT 或输入 {{token}}..." />
        </div>
      `
      area.querySelector('#authBearer').oninput = (e) => {
        req.auth.token = e.target.value
        markActiveDirty()
      }
    } else if (req.auth.type === 'basic') {
      area.innerHTML = `
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
          <div class="field">
            <label>Username</label>
            <input id="authUser" class="kv-input" style="height:32px;" value="${escapeHtml(req.auth.username)}" />
          </div>
          <div class="field">
            <label>Password</label>
            <input id="authPass" type="password" class="kv-input" style="height:32px;" value="${escapeHtml(req.auth.password)}" />
          </div>
        </div>
      `
      area.querySelector('#authUser').oninput = (e) => {
        req.auth.username = e.target.value
        markActiveDirty()
      }
      area.querySelector('#authPass').oninput = (e) => {
        req.auth.password = e.target.value
        markActiveDirty()
      }
    } else if (req.auth.type === 'apikey') {
      area.innerHTML = `
        <div style="display:grid;grid-template-columns:1fr 1fr 120px;gap:10px;">
          <div class="field">
            <label>Key 名称</label>
            <input id="apiKeyName" class="kv-input" style="height:32px;" value="${escapeHtml(req.auth.apiKeyName)}" />
          </div>
          <div class="field">
            <label>Key 值</label>
            <input id="apiKeyVal" class="kv-input" style="height:32px;" value="${escapeHtml(req.auth.apiKeyValue)}" />
          </div>
          <div class="field">
            <label>添加到</label>
            <select id="apiKeyIn" class="kv-input" style="height:32px;">
              <option value="header">Header</option>
              <option value="query">Query</option>
            </select>
          </div>
        </div>
      `
      area.querySelector('#apiKeyName').oninput = (e) => {
        req.auth.apiKeyName = e.target.value
        markActiveDirty()
      }
      area.querySelector('#apiKeyVal').oninput = (e) => {
        req.auth.apiKeyValue = e.target.value
        markActiveDirty()
      }
      const inSel = area.querySelector('#apiKeyIn')
      inSel.value = req.auth.apiKeyIn || 'header'
      inSel.onchange = () => {
        req.auth.apiKeyIn = inSel.value
        markActiveDirty()
      }
    }

    host.appendChild(form)
    return
  }

  if (tab.reqTab === 'settings') {
    const form = document.createElement('div')
    form.className = 'form-pad'
    form.innerHTML = `
      <div class="field-row">
        <div>
          <div style="font-size:12px;font-weight:500;">忽略 HTTPS 自签证书校验（等效 curl -k）</div>
          <div style="font-size:11px;color:var(--tb-text-3);">调试公司内网 HTTPS / 自签证书服务时开启</div>
        </div>
        <input id="optInsecure" type="checkbox" class="kv-check" ${req.insecure ? 'checked' : ''} />
      </div>
      <div class="field-row">
        <div>
          <div style="font-size:12px;font-weight:500;">自动跟随 301/302/307/308 重定向（等效 curl -L）</div>
          <div style="font-size:11px;color:var(--tb-text-3);">最多自动追踪 10 跳并在响应区记录重定向链路</div>
        </div>
        <input id="optRedirect" type="checkbox" class="kv-check" ${req.followRedirects ? 'checked' : ''} />
      </div>
      <div class="field-row">
        <div>
          <div style="font-size:12px;font-weight:500;">请求超时时间 (毫秒)</div>
          <div style="font-size:11px;color:var(--tb-text-3);">范围 1000 – 180000 ms，默认 30000 ms</div>
        </div>
        <input id="optTimeout" type="number" class="kv-input" style="width:110px;" value="${req.timeoutMs || 30000}" />
      </div>
    `
    form.querySelector('#optInsecure').onchange = (e) => {
      req.insecure = e.target.checked
      markActiveDirty()
    }
    form.querySelector('#optRedirect').onchange = (e) => {
      req.followRedirects = e.target.checked
      markActiveDirty()
    }
    form.querySelector('#optTimeout').onchange = (e) => {
      const v = Number(e.target.value)
      req.timeoutMs = Number.isFinite(v) && v >= 1000 ? v : 30000
      markActiveDirty()
    }
    host.appendChild(form)
  }
}

// ---------------- Response Pane ----------------
function getDisplayableRespText(r, mode) {
  if (!r) return ''
  if (mode === 'pretty' && r.bodyKind === 'json' && !r.previewTruncated) {
    try {
      return JSON.stringify(JSON.parse(r.bodyText || ''), null, 2)
    } catch {
      return r.bodyText || ''
    }
  }
  return r.bodyText || ''
}

function renderRespPane() {
  const tab = getActiveTab()
  document.querySelectorAll('[data-resp-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.respTab === tab.respTab)
  })

  const metaEl = $('respMeta')
  const host = $('respPaneBody')
  const searchBtn = $('toggleRespSearchBtn')
  const copyBtn = $('copyRespBtn')
  const saveBtn = $('saveRespBtn')
  const clearBtn = $('clearRespBtn')
  const searchBar = $('respSearchBar')

  const showSearch = tab.respSearchOpen && Boolean(tab.response) && (tab.respTab === 'pretty' || tab.respTab === 'raw')
  searchBar.style.display = showSearch ? 'flex' : 'none'
  $('respSearchInput').value = tab.respSearchQuery || ''

  if (tab.sending) {
    metaEl.innerHTML = `<span style="color:var(--tb-text-2);">请求发送中...</span>`
    searchBtn.disabled = true
    copyBtn.disabled = true
    saveBtn.disabled = true
    clearBtn.disabled = true
    host.innerHTML = `
      <div class="empty-state">
        <div class="empty-title">正在请求接口...</div>
        <div id="liveStreamBox" style="font-family:var(--mono);font-size:11px;color:var(--tb-text-3);max-width:580px;white-space:pre-wrap;word-break:break-all;"></div>
      </div>
    `
    const box = $('liveStreamBox')
    if (box) box.textContent = tab.streamLogs.join('\n') || `${tab.req.method} ${tab.req.url}`
    return
  }

  if (tab.error) {
    metaEl.innerHTML = `<span class="status-chip st-5xx">ERROR</span>`
    $('cntRespHeaders').textContent = '0'
    $('cntRespCookies').textContent = '0'
    searchBtn.disabled = true
    copyBtn.disabled = true
    saveBtn.disabled = true
    clearBtn.disabled = false
    host.innerHTML = `<div class="error-box">${escapeHtml(tab.error)}</div>`
    return
  }

  if (!tab.response) {
    metaEl.innerHTML = ''
    $('cntRespHeaders').textContent = '0'
    $('cntRespCookies').textContent = '0'
    searchBtn.disabled = true
    copyBtn.disabled = true
    saveBtn.disabled = true
    clearBtn.disabled = true
    host.innerHTML = `
      <div class="empty-state">
        <div class="empty-title">输入 URL、粘贴 cURL 或按 Ctrl+T 新建标签，按 Ctrl+Enter 立即发送</div>
        <div style="font-size:11.5px;color:var(--tb-text-3);">Node.js 隔离进程直连 · 无 CORS 限制 · 支持多标签并行调试与 {{环境变量}}</div>
      </div>
    `
    return
  }

  const r = tab.response
  const sc = r.statusCode || 0
  const stClass = sc >= 200 && sc < 300 ? 'st-2xx' : sc >= 300 && sc < 400 ? 'st-3xx' : sc >= 400 && sc < 500 ? 'st-4xx' : 'st-5xx'
  const redirTag = r.redirects?.length ? `<span>↪ ${r.redirects.length} 跳</span>` : ''
  metaEl.innerHTML = `
    <span class="status-chip ${stClass}">${sc} ${escapeHtml(r.statusMessage || '')}</span>
    <span>${r.durationMs} ms</span>
    <span>${formatBytes(r.sizeBytes || 0)}</span>
    ${redirTag}
  `
  $('cntRespHeaders').textContent = String(r.headers?.length || 0)
  $('cntRespCookies').textContent = String(r.cookies?.length || 0)
  const isTextual = r.bodyKind !== 'image' && r.bodyKind !== 'binary'
  searchBtn.disabled = !isTextual
  copyBtn.disabled = false
  saveBtn.disabled = false
  clearBtn.disabled = false

  if (tab.respTab === 'pretty') {
    if (r.bodyKind === 'image' && r.savedTempPath) {
      const mediaUrl = window.toolboxPlugin.getMediaUrl(r.savedTempPath)
      host.innerHTML = `
        <div style="padding:20px;display:flex;flex-direction:column;align-items:center;gap:12px;background:var(--tb-code-bg);min-height:100%;">
          <img src="${escapeHtml(mediaUrl)}" style="max-width:100%;max-height:460px;border-radius:8px;border:1px solid var(--tb-border);" />
          <div style="display:flex;align-items:center;gap:8px;font-family:var(--mono);font-size:11px;color:var(--tb-text-3);">
            <span>${escapeHtml(r.contentType)} · ${formatBytes(r.sizeBytes)}</span>
            <button id="openTempFileBtn" class="btn btn-sm" type="button">系统打开</button>
            <button id="showTempFileBtn" class="btn btn-sm" type="button">定位文件</button>
          </div>
        </div>
      `
      $('openTempFileBtn').onclick = () => window.toolboxPlugin.openPath(r.savedTempPath)
      $('showTempFileBtn').onclick = () => window.toolboxPlugin.showInFolder(r.savedTempPath)
      return
    }

    if (r.bodyKind === 'binary') {
      host.innerHTML = `
        <div class="empty-state">
          <div class="empty-title">二进制响应 (${escapeHtml(r.contentType || 'application/octet-stream')})</div>
          <div style="font-size:11.5px;">大小 ${formatBytes(r.sizeBytes)}，已自动保存到本地临时文件。</div>
          ${
            r.savedTempPath
              ? `<div style="display:flex;gap:8px;margin-top:6px;">
                  <button id="openTempFileBtn" class="btn btn-sm btn-primary" type="button">打开文件</button>
                  <button id="showTempFileBtn" class="btn btn-sm" type="button">在文件夹中定位</button>
                </div>`
              : ''
          }
        </div>
      `
      if (r.savedTempPath) {
        $('openTempFileBtn').onclick = () => window.toolboxPlugin.openPath(r.savedTempPath)
        $('showTempFileBtn').onclick = () => window.toolboxPlugin.showInFolder(r.savedTempPath)
      }
      return
    }

    host.innerHTML = ''
    if (r.previewTruncated && r.savedTempPath) {
      const banner = document.createElement('div')
      banner.className = 'body-toolbar'
      banner.innerHTML = `
        <span style="font-size:11.5px;color:var(--tb-text-2);">
          响应体较大（共 <b>${formatBytes(r.sizeBytes)}</b>），为避免卡顿已展示前 400 KB（完整响应已落盘）
        </span>
        <div style="display:flex;gap:6px;">
          <button id="openTempFileBtn" class="btn btn-sm" type="button">打开完整文件</button>
          <button id="showTempFileBtn" class="btn btn-sm" type="button">定位文件</button>
        </div>
      `
      banner.querySelector('#openTempFileBtn').onclick = () => window.toolboxPlugin.openPath(r.savedTempPath)
      banner.querySelector('#showTempFileBtn').onclick = () => window.toolboxPlugin.showInFolder(r.savedTempPath)
      host.appendChild(banner)
    }

    const pre = document.createElement('pre')
    pre.className = 'code-view'
    const prettyText = getDisplayableRespText(r, 'pretty')
    const q = showSearch ? (tab.respSearchQuery || '').trim() : ''

    if (q) {
      const { html, count } = renderTextWithSearch(prettyText, q, tab.respMatchIndex)
      if (count > 0 && tab.respMatchIndex >= count) tab.respMatchIndex = 0
      pre.innerHTML = html
      $('respMatchCount').textContent = count > 0 ? `${tab.respMatchIndex + 1} / ${count}` : '0 / 0'
      host.appendChild(pre)
      const activeMark = pre.querySelector('mark.active-hl')
      if (activeMark) activeMark.scrollIntoView({ block: 'center', behavior: 'instant' })
      return
    }

    $('respMatchCount').textContent = '0 / 0'
    const lowerCt = String(r.contentType || '').toLowerCase()
    if (!prettyText) {
      pre.textContent = '(空响应体)'
    } else if (r.bodyKind === 'json' && !r.previewTruncated && prettyText.length <= 200_000) {
      pre.innerHTML = highlightJson(prettyText)
    } else if ((r.bodyKind === 'html' || r.bodyKind === 'xml') && prettyText.length <= 200_000) {
      pre.innerHTML = highlightMarkup(prettyText)
    } else if ((lowerCt.includes('javascript') || lowerCt.includes('ecmascript')) && prettyText.length <= 200_000) {
      pre.innerHTML = highlightJs(prettyText)
    } else {
      pre.textContent = prettyText
    }
    host.appendChild(pre)
    return
  }

  if (tab.respTab === 'raw') {
    host.innerHTML = ''
    const pre = document.createElement('pre')
    pre.className = 'code-view'
    const rawText =
      r.bodyKind === 'binary' || r.bodyKind === 'image'
        ? `[二进制文件已缓存至本地]\n路径：${r.savedTempPath || '-'}\n类型：${r.contentType}\n大小：${formatBytes(r.sizeBytes)}`
        : r.bodyText || '(空响应体)'
    const q = showSearch ? (tab.respSearchQuery || '').trim() : ''
    if (q && isTextual) {
      const { html, count } = renderTextWithSearch(rawText, q, tab.respMatchIndex)
      pre.innerHTML = html
      $('respMatchCount').textContent = count > 0 ? `${tab.respMatchIndex + 1} / ${count}` : '0 / 0'
      host.appendChild(pre)
      const activeMark = pre.querySelector('mark.active-hl')
      if (activeMark) activeMark.scrollIntoView({ block: 'center', behavior: 'instant' })
      return
    }
    $('respMatchCount').textContent = '0 / 0'
    pre.textContent = rawText
    host.appendChild(pre)
    return
  }

  if (tab.respTab === 'headers') {
    const rowsHtml = (r.headers || [])
      .map(
        (h) => `<tr><td style="width:220px;color:var(--tb-text-2);font-weight:600;">${escapeHtml(h.key)}</td><td>${escapeHtml(h.value)}</td></tr>`
      )
      .join('')
    host.innerHTML = rowsHtml
      ? `<table class="resp-table"><thead><tr><th>Header</th><th>Value</th></tr></thead><tbody>${rowsHtml}</tbody></table>`
      : `<div class="empty-state">无响应头</div>`
    return
  }

  if (tab.respTab === 'cookies') {
    const rowsHtml = (r.cookies || [])
      .map(
        (c) => `<tr>
          <td style="font-weight:600;">${escapeHtml(c.name)}</td>
          <td>${escapeHtml(c.value)}</td>
          <td>${escapeHtml(c.domain || '-')}</td>
          <td>${escapeHtml(c.path || '/')}</td>
          <td>${escapeHtml(c.expires || 'Session')}</td>
          <td>${[c.httpOnly && 'HttpOnly', c.secure && 'Secure', c.sameSite].filter(Boolean).join(', ') || '-'}</td>
        </tr>`
      )
      .join('')
    host.innerHTML = rowsHtml
      ? `<table class="resp-table"><thead><tr><th>Name</th><th>Value</th><th>Domain</th><th>Path</th><th>Expires</th><th>Flags</th></tr></thead><tbody>${rowsHtml}</tbody></table>`
      : `<div class="empty-state">响应未设置 Cookie (Set-Cookie)</div>`
  }
}

function syncAllViews() {
  renderWbTabs()
  applyReqToTopBar()
  renderSidebar()
  renderReqPane()
  renderRespPane()
}

// ---------------- Send Request ----------------
async function handleSend() {
  const tab = getActiveTab()
  if (tab.sending) {
    await window.toolboxPlugin.cancelRun()
    return
  }

  tab.req.url = $('urlInput').value.trim()
  if (!tab.req.url) {
    showToast('请先输入接口 URL 或导入 cURL')
    $('urlInput').focus()
    return
  }

  // Auto-parse cURL pasted directly into URL input
  if (/^\s*curl(?:\.exe)?\s+/i.test(tab.req.url)) {
    try {
      applyParsedCurl(tab.req.url, { openInNewTab: false })
      showToast('已自动解析 URL 框中的 cURL 命令')
    } catch (err) {
      showToast(err.message)
      return
    }
  }

  const resolvedReq = resolveRequestWithEnv(tab.req)
  tab.sending = true
  tab.error = null
  tab.streamLogs = []
  renderWbTabs()
  applyReqToTopBar()
  renderRespPane()

  let resultChunkStarted = false
  const off = window.toolboxPlugin.onStream((ev) => {
    if (!tab.sending || resultChunkStarted) return
    const chunk = String(ev.data || '')
    const markerIdx = chunk.indexOf('__TOOLBOX_RESULT__:')
    const cleanPart = markerIdx !== -1 ? chunk.slice(0, markerIdx) : chunk
    if (markerIdx !== -1) resultChunkStarted = true
    const lines = cleanPart
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith('▶ [node]'))
    if (lines.length > 0) {
      tab.streamLogs.push(...lines)
      if (tab.streamLogs.length > 12) tab.streamLogs = tab.streamLogs.slice(-12)
      if (getActiveTab().tabId === tab.tabId) {
        const box = $('liveStreamBox')
        if (box) box.textContent = tab.streamLogs.join('\n')
      }
    }
  })

  try {
    const res = await window.toolboxPlugin.runScript({
      method: resolvedReq.method,
      url: resolvedReq.url,
      headers: resolvedReq.headers,
      auth: resolvedReq.auth,
      bodyMode: resolvedReq.bodyMode,
      bodyText: resolvedReq.bodyText,
      formUrlEncoded: resolvedReq.formUrlEncoded,
      formData: resolvedReq.formData,
      insecure: resolvedReq.insecure,
      followRedirects: resolvedReq.followRedirects,
      timeoutMs: resolvedReq.timeoutMs
    })

    if (res.ok && res.result) {
      tab.response = res.result
      tab.error = null
      tab.respMatchIndex = 0

      // Push to history (keep latest 50)
      const snap = cloneObj(tab.req)
      snap.id = uid('hist')
      snap.name = tab.req.name || `${tab.req.method} ${tab.req.url.replace(/^https?:\/\//i, '').slice(0, 42)}`
      snap._lastStatus = res.result.statusCode
      snap._lastMs = res.result.durationMs
      historyList = [
        snap,
        ...historyList.filter((h) => !(h.method === snap.method && h.url === snap.url))
      ].slice(0, 50)
      saveStorage(STORAGE_HISTORY, historyList)
      if (sideTab === 'history') renderSidebar()
    } else {
      tab.response = null
      tab.error = res.error || res.stderr || '请求失败'
    }
  } catch (err) {
    tab.response = null
    tab.error = err.message || String(err)
  } finally {
    off()
    tab.sending = false
    renderWbTabs()
    if (getActiveTab().tabId === tab.tabId) {
      applyReqToTopBar()
      renderRespPane()
    }
  }
}

// ---------------- Code Snippet Generators ----------------
function buildEffectiveHeadersForSnippet(req) {
  const headers = {}
  for (const h of req.headers || []) {
    if (h && h.enabled && h.key?.trim()) headers[h.key.trim()] = String(h.value ?? '')
  }
  const hasH = (n) => Object.keys(headers).some((k) => k.toLowerCase() === n.toLowerCase())
  const auth = req.auth || { type: 'none' }
  if (auth.type === 'bearer' && auth.token && !hasH('authorization')) {
    headers['Authorization'] = `Bearer ${auth.token}`
  } else if (auth.type === 'basic' && (auth.username || auth.password) && !hasH('authorization')) {
    headers['Authorization'] = `Basic ${btoa(unescape(encodeURIComponent(`${auth.username || ''}:${auth.password || ''}`)))}`
  } else if (auth.type === 'apikey' && auth.apiKeyName && auth.apiKeyValue && auth.apiKeyIn === 'header' && !hasH(auth.apiKeyName)) {
    headers[auth.apiKeyName] = auth.apiKeyValue
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    if (req.bodyMode === 'json' && !hasH('content-type')) headers['Content-Type'] = 'application/json'
    else if (req.bodyMode === 'urlencoded' && !hasH('content-type')) headers['Content-Type'] = 'application/x-www-form-urlencoded'
  }
  return headers
}

function buildEffectiveUrlForSnippet(req) {
  let url = (req.url || '').trim()
  if (!url) return ''
  const auth = req.auth || { type: 'none' }
  if (auth.type === 'apikey' && auth.apiKeyName && auth.apiKeyValue && auth.apiKeyIn === 'query') {
    const sep = url.includes('?') ? '&' : '?'
    url += `${sep}${encodeURIComponent(auth.apiKeyName)}=${encodeURIComponent(auth.apiKeyValue)}`
  }
  return url
}

function toPythonLiteral(val, indent = 0) {
  const pad = '  '.repeat(indent)
  const innerPad = '  '.repeat(indent + 1)
  if (val === null || val === undefined) return 'None'
  if (typeof val === 'boolean') return val ? 'True' : 'False'
  if (typeof val === 'number') return String(val)
  if (typeof val === 'string') return JSON.stringify(val)
  if (Array.isArray(val)) {
    if (val.length === 0) return '[]'
    return `[\n${val.map((x) => `${innerPad}${toPythonLiteral(x, indent + 1)}`).join(',\n')}\n${pad}]`
  }
  const entries = Object.entries(val)
  if (entries.length === 0) return '{}'
  return `{\n${entries.map(([k, v]) => `${innerPad}${JSON.stringify(k)}: ${toPythonLiteral(v, indent + 1)}`).join(',\n')}\n${pad}}`
}

function buildFetchSnippet(req) {
  const url = buildEffectiveUrlForSnippet(req)
  if (!url) return '// 请先填写请求 URL'
  const headers = buildEffectiveHeadersForSnippet(req)
  const opts = { method: req.method }
  if (Object.keys(headers).length > 0) opts.headers = headers

  const lines = []
  let bodyExpr = null
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    if (req.bodyMode === 'json' && req.bodyText?.trim()) {
      try {
        const parsed = JSON.parse(req.bodyText)
        bodyExpr = `JSON.stringify(${JSON.stringify(parsed, null, 2)})`
      } catch {
        bodyExpr = JSON.stringify(req.bodyText)
      }
    } else if (req.bodyMode === 'raw' && req.bodyText) {
      bodyExpr = JSON.stringify(req.bodyText)
    } else if (req.bodyMode === 'urlencoded') {
      const pairs = (req.formUrlEncoded || []).filter((r) => r.enabled && r.key)
      lines.push(`const params = new URLSearchParams(${JSON.stringify(Object.fromEntries(pairs.map((p) => [p.key, p.value])), null, 2)})`)
      bodyExpr = 'params'
    } else if (req.bodyMode === 'multipart') {
      lines.push('const form = new FormData()')
      for (const f of req.formData || []) {
        if (!f.enabled || !f.key) continue
        if (f.kind === 'file') lines.push(`// form.append(${JSON.stringify(f.key)}, fileBlob, ${JSON.stringify(f.value.split(/[\\/]/).pop() || 'file')})`)
        else lines.push(`form.append(${JSON.stringify(f.key)}, ${JSON.stringify(f.value)})`)
      }
      bodyExpr = 'form'
    }
  }

  const optLines = [`  method: ${JSON.stringify(req.method)}`]
  if (Object.keys(headers).length > 0) {
    optLines.push(`  headers: ${JSON.stringify(headers, null, 2).replace(/\n/g, '\n  ')}`)
  }
  if (bodyExpr) optLines.push(`  body: ${bodyExpr.replace(/\n/g, '\n  ')}`)

  lines.push(`const res = await fetch(${JSON.stringify(url)}, {\n${optLines.join(',\n')}\n})`)
  lines.push('const data = await res.json()')
  lines.push('console.log(res.status, data)')
  return lines.join('\n')
}

function buildPythonSnippet(req) {
  const url = buildEffectiveUrlForSnippet(req)
  if (!url) return '# 请先填写请求 URL'
  const headers = buildEffectiveHeadersForSnippet(req)
  const lines = ['import requests', '', `url = ${JSON.stringify(url)}`]
  const callArgs = ['url']
  if (Object.keys(headers).length > 0) {
    lines.push(`headers = ${toPythonLiteral(headers)}`)
    callArgs.push('headers=headers')
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    if (req.bodyMode === 'json' && req.bodyText?.trim()) {
      try {
        lines.push(`payload = ${toPythonLiteral(JSON.parse(req.bodyText))}`)
        callArgs.push('json=payload')
      } catch {
        lines.push(`data = ${JSON.stringify(req.bodyText)}`)
        callArgs.push('data=data.encode("utf-8")')
      }
    } else if (req.bodyMode === 'raw' && req.bodyText) {
      lines.push(`data = ${JSON.stringify(req.bodyText)}`)
      callArgs.push('data=data.encode("utf-8")')
    } else if (req.bodyMode === 'urlencoded') {
      const pairs = (req.formUrlEncoded || []).filter((r) => r.enabled && r.key)
      lines.push(`data = ${JSON.stringify(Object.fromEntries(pairs.map((p) => [p.key, p.value])), null, 2)}`)
      callArgs.push('data=data')
    } else if (req.bodyMode === 'multipart') {
      const textFields = (req.formData || []).filter((r) => r.enabled && r.key && r.kind !== 'file')
      const fileFields = (req.formData || []).filter((r) => r.enabled && r.key && r.kind === 'file')
      if (textFields.length > 0) {
        lines.push(`data = ${JSON.stringify(Object.fromEntries(textFields.map((p) => [p.key, p.value])), null, 2)}`)
        callArgs.push('data=data')
      }
      if (fileFields.length > 0) {
        lines.push(
          `files = {${fileFields.map((f) => `${JSON.stringify(f.key)}: open(${JSON.stringify(f.value)}, "rb")`).join(', ')}}`
        )
        callArgs.push('files=files')
      }
    }
  }
  if (req.insecure) callArgs.push('verify=False')
  if (req.followRedirects === false) callArgs.push('allow_redirects=False')
  callArgs.push(`timeout=${Math.round((req.timeoutMs || 30000) / 1000)}`)
  lines.push('')
  lines.push(`resp = requests.${req.method.toLowerCase()}(${callArgs.join(', ')})`)
  lines.push('print(resp.status_code, resp.text)')
  return lines.join('\n')
}

function refreshCodeExportModal() {
  const rawReq = getActiveTab().req
  const targetReq = $('codeResolveEnv').checked ? resolveRequestWithEnv(rawReq) : rawReq
  let code = ''
  if (activeCodeLang === 'curl') code = buildCurl(targetReq) || '# 请先填写请求 URL'
  else if (activeCodeLang === 'fetch') code = buildFetchSnippet(targetReq)
  else if (activeCodeLang === 'python') code = buildPythonSnippet(targetReq)
  currentExportCode = code
  $('codeExportCode').innerHTML = highlightCodeByLang(code, activeCodeLang)
}

// ---------------- cURL Parse ----------------
function applyParsedCurl(rawCurl, { openInNewTab = false } = {}) {
  const parsed = parseCurl(rawCurl)
  const nextReq = normalizeReq({ ...parsed, id: '', name: '' })
  if (openInNewTab) {
    openRequestInTab(nextReq, { asCopy: true })
    const tab = getActiveTab()
    tab.reqTab = nextReq.bodyMode !== 'none' ? 'body' : nextReq.headers.length > 0 ? 'headers' : 'params'
    renderReqPane()
    return
  }
  const tab = getActiveTab()
  tab.req = nextReq
  tab.dirty = true
  tab.response = null
  tab.error = null
  tab.reqTab = nextReq.bodyMode !== 'none' ? 'body' : nextReq.headers.length > 0 ? 'headers' : 'params'
  persistTabs()
  syncAllViews()
}

// ---------------- Save Request ----------------
function openSaveModal() {
  const req = getActiveTab().req
  const isExisting = Boolean(req.id && savedList.some((x) => x.id === req.id))
  $('saveModalTitle').textContent = isExisting ? '更新收藏接口' : '保存接口到收藏列表'
  const defaultName =
    req.name || req.url.replace(/^https?:\/\//i, '').split('?')[0].slice(0, 36) || '未命名接口'
  $('saveNameInput').value = defaultName
  $('saveGroupInput').value = req.group || ''
  $('saveAsNewBtn').style.display = isExisting ? '' : 'none'
  $('saveModal').classList.add('open')
  $('saveNameInput').focus()
  $('saveNameInput').select()
}

function closeSaveModal() {
  $('saveModal').classList.remove('open')
}

function persistSavedRequest({ forceNew = false } = {}) {
  const tab = getActiveTab()
  const req = tab.req
  const defaultName = req.url.replace(/^https?:\/\//i, '').split('?')[0].slice(0, 36) || '未命名接口'
  const cleanName = $('saveNameInput').value.trim() || defaultName
  const cleanGroup = $('saveGroupInput').value.trim()
  const snap = cloneObj(req)
  snap.name = cleanName
  snap.group = cleanGroup

  if (!forceNew && snap.id && savedList.some((x) => x.id === snap.id)) {
    savedList = savedList.map((x) => (x.id === snap.id ? snap : x))
  } else {
    snap.id = uid('saved')
    savedList = [snap, ...savedList]
  }
  req.id = snap.id
  req.name = snap.name
  req.group = snap.group
  tab.dirty = false
  saveStorage(STORAGE_SAVED, savedList)
  persistTabs()
  sideTab = 'saved'
  closeSaveModal()
  renderWbTabs()
  renderSidebar()
  showToast(forceNew ? `已另存为「${cleanName}」` : `已保存「${cleanName}」`)
}

function handleQuickSave() {
  const tab = getActiveTab()
  const req = tab.req
  if (req.id && savedList.some((x) => x.id === req.id) && req.name) {
    const snap = cloneObj(req)
    savedList = savedList.map((x) => (x.id === snap.id ? snap : x))
    tab.dirty = false
    saveStorage(STORAGE_SAVED, savedList)
    persistTabs()
    renderWbTabs()
    renderSidebar()
    showToast(`已更新收藏「${req.name}」`)
  } else {
    openSaveModal()
  }
}

// ---------------- Layout & Draggable Splitter ----------------
function applyLayoutPrefs() {
  $('shell').classList.toggle('sidebar-collapsed', uiPrefs.sidebarCollapsed)
  $('splitRoot').classList.toggle('horizontal', uiPrefs.isHorizontal)
  $('layoutToggleBtn').textContent = uiPrefs.isHorizontal ? '上下分栏' : '左右分栏'
  $('paneReq').style.flex = `0 0 ${uiPrefs.splitRatio}%`
}

function initSplitterDrag() {
  const handle = $('splitHandle')
  const split = $('splitRoot')
  let dragging = false

  handle.addEventListener('pointerdown', (e) => {
    dragging = true
    handle.classList.add('dragging')
    handle.setPointerCapture(e.pointerId)
    e.preventDefault()
  })

  handle.addEventListener('pointermove', (e) => {
    if (!dragging) return
    const rect = split.getBoundingClientRect()
    const ratio = uiPrefs.isHorizontal
      ? ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100
      : ((e.clientY - rect.top) / Math.max(1, rect.height)) * 100
    uiPrefs.splitRatio = Math.max(20, Math.min(80, Math.round(ratio * 10) / 10))
    $('paneReq').style.flex = `0 0 ${uiPrefs.splitRatio}%`
  })

  const endDrag = () => {
    if (!dragging) return
    dragging = false
    handle.classList.remove('dragging')
    persistUiPrefs()
  }
  handle.addEventListener('pointerup', endDrag)
  handle.addEventListener('pointercancel', endDrag)
}

// ---------------- Event Wiring ----------------
$('toggleSideBtn').onclick = () => {
  uiPrefs.sidebarCollapsed = !uiPrefs.sidebarCollapsed
  applyLayoutPrefs()
  persistUiPrefs()
}

$('sideNewReqBtn').onclick = () => createNewBlankTab({ focusUrl: true })
$('newTabBtn').onclick = () => createNewBlankTab({ focusUrl: true })
$('dupTabBtn').onclick = duplicateActiveTab
$('sideImportCurlBtn').onclick = openCurlModal

$('wbTabsScroll').addEventListener(
  'wheel',
  (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      $('wbTabsScroll').scrollLeft += e.deltaY
      e.preventDefault()
    }
  },
  { passive: false }
)

$('sideTabSaved').onclick = () => {
  sideTab = 'saved'
  renderSidebar()
}
$('sideTabHistory').onclick = () => {
  sideTab = 'history'
  renderSidebar()
}
$('sideSearch').oninput = renderSidebar
$('clearSideBtn').onclick = () => {
  historyList = []
  saveStorage(STORAGE_HISTORY, historyList)
  renderSidebar()
  showToast('已清空请求历史')
}

$('methodSelect').onchange = (e) => {
  getActiveTab().req.method = e.target.value
  updateMethodSelectColor()
  markActiveDirty()
  renderWbTabs()
}

$('urlInput').oninput = (e) => {
  getActiveTab().req.url = e.target.value
  syncParamsFromUrl()
  markActiveDirty()
  renderWbTabs()
}

$('urlInput').addEventListener('paste', (e) => {
  const pasted = e.clipboardData?.getData('text') || ''
  if (/^\s*curl(?:\.exe)?\s+/i.test(pasted)) {
    e.preventDefault()
    try {
      applyParsedCurl(pasted, { openInNewTab: false })
      showToast('检测到 cURL，已自动解析全部参数与请求头')
    } catch (err) {
      showToast('cURL 解析失败：' + err.message)
    }
  }
})

$('urlInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault()
    handleSend()
  }
})

window.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey
  if (mod && e.key === 'Enter') {
    e.preventDefault()
    handleSend()
  } else if (mod && e.key.toLowerCase() === 's') {
    e.preventDefault()
    handleQuickSave()
  } else if ((mod && e.key.toLowerCase() === 't') || (e.altKey && e.key.toLowerCase() === 'n')) {
    e.preventDefault()
    createNewBlankTab({ focusUrl: true })
  } else if (mod && e.key.toLowerCase() === 'l') {
    e.preventDefault()
    $('urlInput').focus()
    $('urlInput').select()
  } else if (mod && e.key.toLowerCase() === 'f') {
    const tab = getActiveTab()
    if (tab.response && tab.response.bodyKind !== 'image' && tab.response.bodyKind !== 'binary') {
      e.preventDefault()
      tab.respSearchOpen = true
      if (tab.respTab !== 'pretty' && tab.respTab !== 'raw') tab.respTab = 'pretty'
      renderRespPane()
      $('respSearchInput').focus()
      $('respSearchInput').select()
    }
  } else if (e.key === 'Escape') {
    if ($('curlModal').classList.contains('open')) closeCurlModal()
    if ($('saveModal').classList.contains('open')) closeSaveModal()
    if ($('envModal').classList.contains('open')) $('envModal').classList.remove('open')
    if ($('codeModal').classList.contains('open')) $('codeModal').classList.remove('open')
  }
})

$('sendBtn').onclick = handleSend
$('saveReqBtn').onclick = openSaveModal
$('closeSaveModalBtn').onclick = closeSaveModal
$('cancelSaveBtn').onclick = closeSaveModal
$('confirmSaveBtn').onclick = () => persistSavedRequest({ forceNew: false })
$('saveAsNewBtn').onclick = () => persistSavedRequest({ forceNew: true })
$('saveModal').onclick = (e) => {
  if (e.target === $('saveModal')) closeSaveModal()
}
$('saveNameInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault()
    persistSavedRequest({ forceNew: false })
  }
})

// Environment Events
$('envSelect').onchange = (e) => {
  envState.activeEnvId = e.target.value
  persistEnvs()
  renderEnvSelect()
  const env = envState.list.find((x) => x.id === envState.activeEnvId)
  showToast(env ? `已切换环境：${env.name}` : '已关闭环境变量')
}
$('manageEnvBtn').onclick = () => {
  envEditingId = envState.activeEnvId || envState.list[0]?.id || ''
  renderEnvModal()
  $('envModal').classList.add('open')
}
$('addEnvBtn').onclick = () => {
  const next = {
    id: uid('env'),
    name: `环境 ${envState.list.length + 1}`,
    vars: [{ key: 'baseUrl', value: '', enabled: true }]
  }
  envState.list.push(next)
  envEditingId = next.id
  persistEnvs()
  renderEnvSelect()
  renderEnvModal()
}
$('closeEnvModalBtn').onclick = () => $('envModal').classList.remove('open')
$('doneEnvBtn').onclick = () => $('envModal').classList.remove('open')
$('envModal').onclick = (e) => {
  if (e.target === $('envModal')) $('envModal').classList.remove('open')
}

// Code Export Events
$('codeExportBtn').onclick = () => {
  refreshCodeExportModal()
  $('codeModal').classList.add('open')
}
$('closeCodeModalBtn').onclick = () => $('codeModal').classList.remove('open')
$('closeCodeFootBtn').onclick = () => $('codeModal').classList.remove('open')
$('codeModal').onclick = (e) => {
  if (e.target === $('codeModal')) $('codeModal').classList.remove('open')
}
$('codeLangGroup').querySelectorAll('[data-code-lang]').forEach((btn) => {
  btn.onclick = () => {
    activeCodeLang = btn.dataset.codeLang
    $('codeLangGroup').querySelectorAll('[data-code-lang]').forEach((b) => b.classList.toggle('active', b === btn))
    refreshCodeExportModal()
  }
})
$('codeResolveEnv').onchange = refreshCodeExportModal
$('copyCodeExportBtn').onclick = async () => {
  if (!currentExportCode) return
  await window.toolboxPlugin.copyText(currentExportCode)
  showToast('已复制代码到剪贴板')
}
$('codeExportArea').addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
    e.preventDefault()
    const range = document.createRange()
    range.selectNodeContents($('codeExportCode'))
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
  }
})

$('layoutToggleBtn').onclick = () => {
  uiPrefs.isHorizontal = !uiPrefs.isHorizontal
  applyLayoutPrefs()
  persistUiPrefs()
}

document.querySelectorAll('[data-req-tab]').forEach((btn) => {
  btn.onclick = () => {
    getActiveTab().reqTab = btn.dataset.reqTab
    persistTabs()
    renderReqPane()
  }
})

document.querySelectorAll('[data-resp-tab]').forEach((btn) => {
  btn.onclick = () => {
    getActiveTab().respTab = btn.dataset.respTab
    persistTabs()
    renderRespPane()
  }
})

// Response Search & Actions
$('toggleRespSearchBtn').onclick = () => {
  const tab = getActiveTab()
  tab.respSearchOpen = !tab.respSearchOpen
  if (tab.respSearchOpen && tab.respTab !== 'pretty' && tab.respTab !== 'raw') {
    tab.respTab = 'pretty'
  }
  renderRespPane()
  if (tab.respSearchOpen) {
    $('respSearchInput').focus()
    $('respSearchInput').select()
  }
}
$('closeRespSearchBtn').onclick = () => {
  const tab = getActiveTab()
  tab.respSearchOpen = false
  tab.respSearchQuery = ''
  renderRespPane()
}
$('respSearchInput').oninput = (e) => {
  const tab = getActiveTab()
  tab.respSearchQuery = e.target.value
  tab.respMatchIndex = 0
  renderRespPane()
}
$('respSearchInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault()
    stepRespSearch(e.shiftKey ? -1 : 1)
  } else if (e.key === 'Escape') {
    $('closeRespSearchBtn').click()
  }
})
function stepRespSearch(delta) {
  const tab = getActiveTab()
  const marks = $('respPaneBody').querySelectorAll('mark.hl')
  if (marks.length === 0) return
  tab.respMatchIndex = (tab.respMatchIndex + delta + marks.length) % marks.length
  renderRespPane()
}
$('respPrevMatchBtn').onclick = () => stepRespSearch(-1)
$('respNextMatchBtn').onclick = () => stepRespSearch(1)

$('clearRespBtn').onclick = () => {
  const tab = getActiveTab()
  tab.response = null
  tab.error = null
  tab.respSearchOpen = false
  tab.respSearchQuery = ''
  renderRespPane()
}

$('copyRespBtn').onclick = async () => {
  const r = getActiveTab().response
  if (!r) return
  if (r.bodyKind === 'binary' || r.bodyKind === 'image') {
    if (r.savedTempPath) {
      await window.toolboxPlugin.copyText(r.savedTempPath)
      showToast('已复制本地缓存文件路径')
    }
    return
  }
  let text = r.bodyText ?? ''
  if (r.previewTruncated && r.savedTempPath) {
    const full = await window.toolboxPlugin.readTextFile(r.savedTempPath)
    if (full?.ok && typeof full.content === 'string') text = full.content
  }
  await window.toolboxPlugin.copyText(text)
  showToast('已复制完整响应内容')
}

$('saveRespBtn').onclick = async () => {
  const r = getActiveTab().response
  if (!r) return
  if ((r.bodyKind === 'image' || r.bodyKind === 'binary') && r.savedTempPath) {
    await window.toolboxPlugin.showInFolder(r.savedTempPath)
    showToast('已在资源管理器中定位该响应文件')
    return
  }
  const ext =
    r.bodyKind === 'json' ? 'json' : r.bodyKind === 'html' ? 'html' : r.bodyKind === 'xml' ? 'xml' : 'txt'
  let text = r.bodyText ?? ''
  if (r.previewTruncated && r.savedTempPath) {
    const full = await window.toolboxPlugin.readTextFile(r.savedTempPath)
    if (full?.ok && typeof full.content === 'string') text = full.content
  } else if (r.bodyKind === 'json') {
    try {
      text = JSON.stringify(JSON.parse(text), null, 2)
    } catch {
      // keep raw
    }
  }
  const res = await window.toolboxPlugin.saveFile({ text, defaultName: `response.${ext}` })
  if (res?.ok) showToast('已保存响应文件')
}

// cURL Modal
function openCurlModal() {
  $('curlModal').classList.add('open')
  $('curlPreview').style.display = 'none'
  $('curlInput').focus()
}
function closeCurlModal() {
  $('curlModal').classList.remove('open')
}

$('importCurlBtn').onclick = openCurlModal
$('closeCurlModalBtn').onclick = closeCurlModal
$('cancelCurlBtn').onclick = closeCurlModal
$('curlModal').onclick = (e) => {
  if (e.target === $('curlModal')) closeCurlModal()
}

$('curlInput').oninput = () => {
  const val = $('curlInput').value.trim()
  const preview = $('curlPreview')
  if (!val) {
    preview.style.display = 'none'
    return
  }
  try {
    const p = parseCurl(val)
    preview.style.display = 'block'
    preview.style.color = 'var(--tb-text-2)'
    preview.textContent = `预览：${p.method} ${p.url} · Headers(${p.headers.length}) · Body(${p.bodyMode}) · Auth(${p.auth.type})${p.insecure ? ' · 忽略证书' : ''}`
  } catch (err) {
    preview.style.display = 'block'
    preview.style.color = '#ef4444'
    preview.textContent = `解析提示：${err.message}`
  }
}

$('fillSampleCurlBtn').onclick = () => {
  $('curlInput').value = `curl 'https://httpbin.org/anything/orders?env=staging&limit=20' \\
  -X POST \\
  -H 'Accept: application/json' \\
  -H 'Authorization: Bearer demo_jwt_token_12345' \\
  -H 'Content-Type: application/json' \\
  -b 'session_id=abc987; theme=dark' \\
  --data-raw '{"orderId":"ORD-2026","items":[{"sku":"TB-01","qty":2}]}' \\
  --compressed -k`
  $('curlInput').dispatchEvent(new Event('input'))
}

$('confirmCurlBtn').onclick = () => {
  const val = $('curlInput').value.trim()
  if (!val) return showToast('请先粘贴 cURL 命令')
  try {
    applyParsedCurl(val, { openInNewTab: $('curlOpenNewTab').checked })
    closeCurlModal()
    showToast('cURL 导入成功，按 Ctrl+Enter 即可发送')
  } catch (err) {
    showToast('导入失败：' + err.message)
  }
}

// ToolBox Action Hooks (Ctrl+K / Global Hotkeys)
if (window.toolboxPlugin && typeof window.toolboxPlugin.onAction === 'function') {
  window.toolboxPlugin.onAction((actionId) => {
    if (actionId === 'new-request') {
      createNewBlankTab({ focusUrl: true })
    } else if (actionId === 'import-curl') {
      openCurlModal()
    }
  })
}

// Initial Render
applyLayoutPrefs()
initSplitterDrag()
renderEnvSelect()
syncAllViews()
