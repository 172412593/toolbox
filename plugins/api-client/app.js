import { buildCurl, parseCurl, parseUrlParams } from './curl.js'

const STORAGE_SAVED = 'tb_api_client_saved_v1'
const STORAGE_HISTORY = 'tb_api_client_history_v1'

const DEFAULT_SAVED = [
  {
    id: 'sample_market',
    name: 'ToolBox 广场插件列表',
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

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : fallback
  } catch {
    return fallback
  }
}

function saveJson(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val))
  } catch {
    // ignore quota error
  }
}

function cloneReq(r) {
  return JSON.parse(JSON.stringify(r))
}

function makeEmptyReq() {
  return {
    id: '',
    name: '',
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
  }
}

let savedList = loadJson(STORAGE_SAVED, DEFAULT_SAVED)
let historyList = loadJson(STORAGE_HISTORY, [])
let sideTab = 'saved'
let reqTab = 'params'
let respTab = 'pretty'
let isHorizontal = false
let sending = false
let lastResponse = null
let lastError = null
let streamLogs = []

let req = savedList[0] ? cloneReq(savedList[0]) : makeEmptyReq()

const $ = (id) => document.getElementById(id)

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

function highlightJson(jsonText) {
  const escaped = escapeHtml(jsonText)
  return escaped.replace(
    /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g,
    (match) => {
      if (match.startsWith('"')) {
        if (match.endsWith(':')) return `<span class="jk">${match}</span>`
        return `<span class="js">${match}</span>`
      }
      if (match === 'true' || match === 'false') return `<span class="jb">${match}</span>`
      if (match === 'null') return `<span class="jl">${match}</span>`
      return `<span class="jn">${match}</span>`
    }
  )
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

function syncUrlFromParams() {
  const raw = req.url.trim()
  if (!raw) return
  const base = raw.split('?')[0]
  const sp = new URLSearchParams()
  for (const p of req.params) {
    if (p.enabled && p.key.trim()) sp.append(p.key.trim(), p.value)
  }
  const qs = sp.toString()
  req.url = qs ? `${base}?${qs}` : base
  $('urlInput').value = req.url
}

function syncParamsFromUrl() {
  req.params = parseUrlParams(req.url)
  updateTabCounts()
  if (reqTab === 'params') renderReqPane()
}

function updateMethodSelectColor() {
  const sel = $('methodSelect')
  sel.className = `method-select m-${req.method}`
}

function updateTabCounts() {
  $('cntParams').textContent = String(req.params.filter((p) => p.enabled && p.key.trim()).length)
  $('cntHeaders').textContent = String(req.headers.filter((h) => h.enabled && h.key.trim()).length)
  $('cntBody').textContent = req.bodyMode
  const authNames = { none: '无', bearer: 'Bearer', basic: 'Basic', apikey: 'API Key' }
  $('cntAuth').textContent = authNames[req.auth?.type || 'none'] || '无'
}

function renderSidebar() {
  const q = $('sideSearch').value.trim().toLowerCase()
  const list = sideTab === 'saved' ? savedList : historyList
  const filtered = q
    ? list.filter(
        (item) =>
          (item.name || '').toLowerCase().includes(q) ||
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

  if (filtered.length === 0) {
    container.innerHTML = `<div style="padding:28px 12px;text-align:center;font-size:11.5px;color:var(--tb-text-3);">${
      sideTab === 'saved' ? '暂无收藏接口，点击顶部「保存」添加' : '暂无历史请求记录'
    }</div>`
    return
  }

  for (const item of filtered) {
    const row = document.createElement('div')
    row.className = 'req-item' + (item.id && item.id === req.id ? ' active' : '')
    const shortUrl = (item.url || '').replace(/^https?:\/\//i, '')
    row.innerHTML = `
      <span class="method-pill m-${escapeHtml(item.method)}">${escapeHtml(item.method)}</span>
      <div class="req-item-meta">
        <div class="req-item-title">${escapeHtml(item.name || shortUrl || '未命名请求')}</div>
        <div class="req-item-url">${escapeHtml(shortUrl)}</div>
      </div>
      <button class="req-del" type="button" title="删除">✕</button>
    `
    row.onclick = (e) => {
      if (e.target.closest('.req-del')) return
      req = cloneReq(item)
      applyReqToTopBar()
      renderSidebar()
      renderReqPane()
    }
    row.querySelector('.req-del').onclick = (e) => {
      e.stopPropagation()
      if (sideTab === 'saved') {
        savedList = savedList.filter((x) => x.id !== item.id)
        saveJson(STORAGE_SAVED, savedList)
      } else {
        historyList = historyList.filter((x) => x.id !== item.id)
        saveJson(STORAGE_HISTORY, historyList)
      }
      renderSidebar()
    }
    container.appendChild(row)
  }
}

function applyReqToTopBar() {
  $('methodSelect').value = req.method
  updateMethodSelectColor()
  $('urlInput').value = req.url
  updateTabCounts()
}

function renderKvTable(rows, opts) {
  const wrap = document.createElement('div')
  wrap.className = 'kv-wrap'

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
        renderReqPane()
        const inputs = $('reqPaneBody').querySelectorAll('.kv-row')
        inputs[idx]?.querySelectorAll('.kv-input')[0]?.focus()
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
        renderReqPane()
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
          renderReqPane()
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
          renderReqPane()
          const inputs = $('reqPaneBody').querySelectorAll('.kv-row')
          const cellInputs = inputs[idx]?.querySelectorAll('.kv-input')
          cellInputs?.[cellInputs.length - 1]?.focus()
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
      renderReqPane()
    }
    line.appendChild(delBtn)

    wrap.appendChild(line)
  })

  return wrap
}

function renderReqPane() {
  document.querySelectorAll('[data-req-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.reqTab === reqTab)
  })
  const host = $('reqPaneBody')
  host.innerHTML = ''

  if (reqTab === 'params') {
    host.appendChild(
      renderKvTable(req.params, {
        keyPlaceholder: 'query key',
        valPlaceholder: 'value',
        onChange: () => {
          syncUrlFromParams()
          updateTabCounts()
        }
      })
    )
    return
  }

  if (reqTab === 'headers') {
    const bar = document.createElement('div')
    bar.className = 'body-toolbar'
    bar.innerHTML = `
      <span style="font-size:11px;color:var(--tb-text-3);">常用 Header 快捷添加：</span>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button class="btn btn-sm" data-preset-h="Content-Type:application/json">+ JSON</button>
        <button class="btn btn-sm" data-preset-h="Accept:application/json">+ Accept JSON</button>
        <button class="btn btn-sm" data-preset-h="X-Requested-With:XMLHttpRequest">+ XHR</button>
      </div>
    `
    bar.querySelectorAll('[data-preset-h]').forEach((b) => {
      b.onclick = () => {
        const [k, v] = b.dataset.presetH.split(':')
        const existing = req.headers.find((h) => h.key.toLowerCase() === k.toLowerCase())
        if (existing) {
          existing.value = v
          existing.enabled = true
        } else {
          req.headers.push({ key: k, value: v, enabled: true })
        }
        updateTabCounts()
        renderReqPane()
      }
    })
    host.appendChild(bar)
    host.appendChild(
      renderKvTable(req.headers, {
        keyPlaceholder: 'Header Name (e.g. X-Token)',
        valPlaceholder: 'Header Value',
        onChange: updateTabCounts
      })
    )
    return
  }

  if (reqTab === 'body') {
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
        renderReqPane()
      }
      rg.appendChild(b)
    })
    bar.appendChild(rg)

    if (req.bodyMode === 'json') {
      const fmtBtn = document.createElement('button')
      fmtBtn.type = 'button'
      fmtBtn.className = 'btn btn-sm'
      fmtBtn.textContent = '格式化 JSON'
      fmtBtn.onclick = () => {
        try {
          req.bodyText = JSON.stringify(JSON.parse(req.bodyText), null, 2)
          renderReqPane()
          showToast('JSON 格式化成功')
        } catch (err) {
          showToast('JSON 语法错误：' + err.message)
        }
      }
      bar.appendChild(fmtBtn)
    }

    wrap.appendChild(bar)

    const content = document.createElement('div')
    content.style.cssText = 'flex:1;min-height:0;overflow:auto;'

    if (req.bodyMode === 'none') {
      content.innerHTML = `<div class="empty-state"><div>当前请求不发送 Body（适用于 GET / HEAD / DELETE 等）</div></div>`
    } else if (req.bodyMode === 'json' || req.bodyMode === 'raw') {
      const ta = document.createElement('textarea')
      ta.className = 'code-area'
      ta.spellcheck = false
      ta.value = req.bodyText || ''
      ta.placeholder = req.bodyMode === 'json' ? '{\n  "key": "value"\n}' : '输入原始文本内容...'
      ta.oninput = () => {
        req.bodyText = ta.value
      }
      content.appendChild(ta)
    } else if (req.bodyMode === 'urlencoded') {
      content.appendChild(
        renderKvTable(req.formUrlEncoded, {
          keyPlaceholder: 'field',
          valPlaceholder: 'value',
          onChange: () => {}
        })
      )
    } else if (req.bodyMode === 'multipart') {
      content.appendChild(
        renderKvTable(req.formData, {
          multipart: true,
          keyPlaceholder: 'field / file',
          valPlaceholder: 'value',
          onChange: () => {}
        })
      )
    }

    wrap.appendChild(content)
    host.appendChild(wrap)
    return
  }

  if (reqTab === 'auth') {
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
      renderReqPane()
    }

    const area = form.querySelector('#authFields')
    if (req.auth.type === 'bearer') {
      area.innerHTML = `
        <div class="field">
          <label>Token（自动注入 Authorization: Bearer &lt;token&gt;）</label>
          <input id="authBearer" class="kv-input" style="height:32px;" value="${escapeHtml(req.auth.token)}" placeholder="粘贴 JWT 或 Access Token..." />
        </div>
      `
      area.querySelector('#authBearer').oninput = (e) => {
        req.auth.token = e.target.value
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
      area.querySelector('#authUser').oninput = (e) => (req.auth.username = e.target.value)
      area.querySelector('#authPass').oninput = (e) => (req.auth.password = e.target.value)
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
      area.querySelector('#apiKeyName').oninput = (e) => (req.auth.apiKeyName = e.target.value)
      area.querySelector('#apiKeyVal').oninput = (e) => (req.auth.apiKeyValue = e.target.value)
      const inSel = area.querySelector('#apiKeyIn')
      inSel.value = req.auth.apiKeyIn || 'header'
      inSel.onchange = () => (req.auth.apiKeyIn = inSel.value)
    }

    host.appendChild(form)
    return
  }

  if (reqTab === 'settings') {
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
    form.querySelector('#optInsecure').onchange = (e) => (req.insecure = e.target.checked)
    form.querySelector('#optRedirect').onchange = (e) => (req.followRedirects = e.target.checked)
    form.querySelector('#optTimeout').onchange = (e) => {
      const v = Number(e.target.value)
      req.timeoutMs = Number.isFinite(v) && v >= 1000 ? v : 30000
    }
    host.appendChild(form)
  }
}

function renderRespPane() {
  document.querySelectorAll('[data-resp-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.respTab === respTab)
  })

  const metaEl = $('respMeta')
  const host = $('respPaneBody')
  const copyBtn = $('copyRespBtn')
  const saveBtn = $('saveRespBtn')

  if (sending) {
    metaEl.innerHTML = `<span style="color:var(--tb-text-2);">请求发送中...</span>`
    copyBtn.disabled = true
    saveBtn.disabled = true
    host.innerHTML = `
      <div class="empty-state">
        <div class="empty-title">正在请求接口...</div>
        <div id="liveStreamBox" style="font-family:var(--mono);font-size:11px;color:var(--tb-text-3);max-width:580px;white-space:pre-wrap;word-break:break-all;"></div>
      </div>
    `
    const box = $('liveStreamBox')
    if (box) box.textContent = streamLogs.join('\n') || `${req.method} ${req.url}`
    return
  }

  if (lastError) {
    metaEl.innerHTML = `<span class="status-chip st-5xx">ERROR</span>`
    $('cntRespHeaders').textContent = '0'
    $('cntRespCookies').textContent = '0'
    copyBtn.disabled = true
    saveBtn.disabled = true
    host.innerHTML = `<div class="error-box">${escapeHtml(lastError)}</div>`
    return
  }

  if (!lastResponse) {
    metaEl.innerHTML = ''
    $('cntRespHeaders').textContent = '0'
    $('cntRespCookies').textContent = '0'
    copyBtn.disabled = true
    saveBtn.disabled = true
    host.innerHTML = `
      <div class="empty-state">
        <div class="empty-title">输入 URL 或点击「导入 cURL」，按 Ctrl+Enter 立即发送</div>
        <div style="font-size:11.5px;color:var(--tb-text-3);">由 Node.js 隔离进程发起请求 · 无浏览器 CORS 跨域限制 · 支持内网 HTTPS 自签证书</div>
      </div>
    `
    return
  }

  const r = lastResponse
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
  copyBtn.disabled = false
  saveBtn.disabled = false

  if (respTab === 'pretty') {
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
          响应体较大（共 <b>${formatBytes(r.sizeBytes)}</b>），为避免页面卡顿已极速展示前 400 KB 预览（完整响应已落盘）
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
    if (r.bodyKind === 'json' && !r.previewTruncated) {
      let pretty = r.bodyText || ''
      try {
        pretty = JSON.stringify(JSON.parse(pretty), null, 2)
      } catch {
        // fallback raw
      }
      // Syntax-highlight JSON up to 180 KB; above that use instant plain textContent
      if (pretty.length <= 180_000) {
        pre.innerHTML = highlightJson(pretty)
      } else {
        pre.textContent = pretty
      }
    } else {
      pre.textContent = r.bodyText || '(空响应体)'
    }
    host.appendChild(pre)
    return
  }

  if (respTab === 'raw') {
    host.innerHTML = ''
    const pre = document.createElement('pre')
    pre.className = 'code-view'
    pre.textContent =
      r.bodyKind === 'binary' || r.bodyKind === 'image'
        ? `[二进制文件已缓存至本地，避免界面卡顿]\n路径：${r.savedTempPath || '-'}\n类型：${r.contentType}\n大小：${formatBytes(r.sizeBytes)}`
        : r.bodyText || '(空响应体)'
    host.appendChild(pre)
    return
  }

  if (respTab === 'headers') {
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

  if (respTab === 'cookies') {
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

async function handleSend() {
  if (sending) {
    await window.toolboxPlugin.cancelRun()
    return
  }

  req.url = $('urlInput').value.trim()
  if (!req.url) {
    showToast('请先输入接口 URL 或导入 cURL')
    return
  }

  // If user pasted a curl command directly into the URL box and pressed Send
  if (/^\s*curl(?:\.exe)?\s+/i.test(req.url)) {
    try {
      applyParsedCurl(req.url)
      showToast('已自动解析 URL 框中的 cURL 命令')
    } catch (err) {
      showToast(err.message)
      return
    }
  }

  sending = true
  lastError = null
  streamLogs = []
  $('sendBtn').textContent = '取消'
  $('sendBtn').className = 'btn btn-danger'
  renderRespPane()

  let resultChunkStarted = false
  const off = window.toolboxPlugin.onStream((ev) => {
    if (!sending || resultChunkStarted) return
    const chunk = String(ev.data || '')
    const markerIdx = chunk.indexOf('__TOOLBOX_RESULT__:')
    const cleanPart = markerIdx !== -1 ? chunk.slice(0, markerIdx) : chunk
    if (markerIdx !== -1) resultChunkStarted = true
    const lines = cleanPart
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith('▶ [node]'))
    if (lines.length > 0) {
      streamLogs.push(...lines)
      if (streamLogs.length > 12) streamLogs = streamLogs.slice(-12)
      const box = $('liveStreamBox')
      if (box) box.textContent = streamLogs.join('\n')
    }
  })

  try {
    const res = await window.toolboxPlugin.runScript({
      method: req.method,
      url: req.url,
      headers: req.headers,
      auth: req.auth,
      bodyMode: req.bodyMode,
      bodyText: req.bodyText,
      formUrlEncoded: req.formUrlEncoded,
      formData: req.formData,
      insecure: req.insecure,
      followRedirects: req.followRedirects,
      timeoutMs: req.timeoutMs
    })

    if (res.ok && res.result) {
      lastResponse = res.result
      lastError = null
      // Push to history (keep latest 40)
      const snap = cloneReq(req)
      snap.id = `hist_${Date.now()}`
      snap.name = `${req.method} ${req.url.replace(/^https?:\/\//i, '').slice(0, 40)}`
      historyList = [snap, ...historyList.filter((h) => !(h.method === snap.method && h.url === snap.url))].slice(0, 40)
      saveJson(STORAGE_HISTORY, historyList)
      if (sideTab === 'history') renderSidebar()
    } else {
      lastResponse = null
      lastError = res.error || res.stderr || '请求失败'
    }
  } catch (err) {
    lastResponse = null
    lastError = err.message || String(err)
  } finally {
    off()
    sending = false
    $('sendBtn').textContent = '发送'
    $('sendBtn').className = 'btn btn-primary'
    renderRespPane()
  }
}

function applyParsedCurl(rawCurl) {
  const parsed = parseCurl(rawCurl)
  req = {
    ...makeEmptyReq(),
    ...parsed,
    id: '',
    name: ''
  }
  applyReqToTopBar()
  if (req.bodyMode !== 'none') reqTab = 'body'
  else if (req.headers.length > 0) reqTab = 'headers'
  else reqTab = 'params'
  renderReqPane()
  renderSidebar()
}

// Event Wiring
$('toggleSideBtn').onclick = () => {
  $('shell').classList.toggle('sidebar-collapsed')
}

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
  saveJson(STORAGE_HISTORY, historyList)
  renderSidebar()
  showToast('已清空请求历史')
}

$('methodSelect').onchange = (e) => {
  req.method = e.target.value
  updateMethodSelectColor()
}

$('urlInput').oninput = (e) => {
  req.url = e.target.value
  syncParamsFromUrl()
}

$('urlInput').addEventListener('paste', (e) => {
  const pasted = e.clipboardData?.getData('text') || ''
  if (/^\s*curl(?:\.exe)?\s+/i.test(pasted)) {
    e.preventDefault()
    try {
      applyParsedCurl(pasted)
      showToast('检测到 cURL，已自动解析全部参数与请求头')
    } catch (err) {
      showToast('cURL 解析失败：' + err.message)
    }
  }
})

$('urlInput').addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault()
    handleSend()
  } else if (e.key === 'Enter') {
    e.preventDefault()
    handleSend()
  }
})

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault()
    handleSend()
  } else if (e.key === 'Escape') {
    if ($('curlModal').classList.contains('open')) $('curlModal').classList.remove('open')
    if ($('saveModal').classList.contains('open')) $('saveModal').classList.remove('open')
  }
})

$('sendBtn').onclick = handleSend

function openSaveModal() {
  const defaultName = req.name || req.url.replace(/^https?:\/\//i, '').split('?')[0].slice(0, 36) || '未命名接口'
  $('saveNameInput').value = defaultName
  $('saveModal').classList.add('open')
  $('saveNameInput').focus()
  $('saveNameInput').select()
}
function closeSaveModal() {
  $('saveModal').classList.remove('open')
}
function confirmSaveRequest() {
  const defaultName = req.url.replace(/^https?:\/\//i, '').split('?')[0].slice(0, 36) || '未命名接口'
  const cleanName = $('saveNameInput').value.trim() || defaultName
  const snap = cloneReq(req)
  snap.name = cleanName
  if (snap.id && savedList.some((x) => x.id === snap.id)) {
    savedList = savedList.map((x) => (x.id === snap.id ? snap : x))
  } else {
    snap.id = `saved_${Date.now()}`
    savedList = [snap, ...savedList]
  }
  req.id = snap.id
  req.name = snap.name
  saveJson(STORAGE_SAVED, savedList)
  sideTab = 'saved'
  closeSaveModal()
  renderSidebar()
  showToast(`已保存「${cleanName}」`)
}

$('saveReqBtn').onclick = openSaveModal
$('closeSaveModalBtn').onclick = closeSaveModal
$('cancelSaveBtn').onclick = closeSaveModal
$('confirmSaveBtn').onclick = confirmSaveRequest
$('saveModal').onclick = (e) => {
  if (e.target === $('saveModal')) closeSaveModal()
}
$('saveNameInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault()
    confirmSaveRequest()
  }
})

$('copyCurlBtn').onclick = async () => {
  const cmd = buildCurl(req)
  if (!cmd) return showToast('请先填写请求 URL')
  await window.toolboxPlugin.copyText(cmd)
  showToast('已复制 cURL 命令到剪贴板')
}

$('layoutToggleBtn').onclick = () => {
  isHorizontal = !isHorizontal
  $('splitRoot').classList.toggle('horizontal', isHorizontal)
  $('layoutToggleBtn').textContent = isHorizontal ? '上下分栏' : '左右分栏'
}

document.querySelectorAll('[data-req-tab]').forEach((btn) => {
  btn.onclick = () => {
    reqTab = btn.dataset.reqTab
    renderReqPane()
  }
})

document.querySelectorAll('[data-resp-tab]').forEach((btn) => {
  btn.onclick = () => {
    respTab = btn.dataset.respTab
    renderRespPane()
  }
})

$('copyRespBtn').onclick = async () => {
  if (!lastResponse) return
  if (lastResponse.bodyKind === 'binary' || lastResponse.bodyKind === 'image') {
    if (lastResponse.savedTempPath) {
      await window.toolboxPlugin.copyText(lastResponse.savedTempPath)
      showToast('已复制本地缓存文件路径')
    }
    return
  }
  let text = lastResponse.bodyText ?? ''
  if (lastResponse.previewTruncated && lastResponse.savedTempPath) {
    const full = await window.toolboxPlugin.readTextFile(lastResponse.savedTempPath)
    if (full?.ok && typeof full.content === 'string') text = full.content
  }
  await window.toolboxPlugin.copyText(text)
  showToast('已复制完整响应内容')
}

$('saveRespBtn').onclick = async () => {
  if (!lastResponse) return
  if ((lastResponse.bodyKind === 'image' || lastResponse.bodyKind === 'binary') && lastResponse.savedTempPath) {
    await window.toolboxPlugin.showInFolder(lastResponse.savedTempPath)
    showToast('已在资源管理器中定位该响应文件')
    return
  }
  const ext =
    lastResponse.bodyKind === 'json'
      ? 'json'
      : lastResponse.bodyKind === 'html'
        ? 'html'
        : lastResponse.bodyKind === 'xml'
          ? 'xml'
          : 'txt'
  let text = lastResponse.bodyText ?? ''
  if (lastResponse.previewTruncated && lastResponse.savedTempPath) {
    const full = await window.toolboxPlugin.readTextFile(lastResponse.savedTempPath)
    if (full?.ok && typeof full.content === 'string') text = full.content
  } else if (lastResponse.bodyKind === 'json') {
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
    applyParsedCurl(val)
    closeCurlModal()
    showToast('cURL 导入成功，点击「发送」即可测试')
  } catch (err) {
    showToast('导入失败：' + err.message)
  }
}

// Initial Render
applyReqToTopBar()
renderSidebar()
renderReqPane()
renderRespPane()
