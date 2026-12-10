(function () {
  'use strict'

  const tb = window.toolboxPlugin
  const CAT_COLORS = ['#f59e0b', '#3b82f6', '#10b981', '#8b5cf6', '#ec4899', '#06b6d4', '#ef4444', '#84cc16']
  const TYPE_META = {
    credential: { label: '账号密码', short: '账号', icon: '🔑' },
    kv: { label: '配置表格', short: 'KV表', icon: '⊞' },
    snippet: { label: '常用文本', short: '文本', icon: '📝' }
  }
  const SNIPPET_FORMATS = [
    { value: 'text', label: '纯文本' },
    { value: 'shell', label: 'Shell / 命令' },
    { value: 'sql', label: 'SQL' },
    { value: 'json', label: 'JSON' },
    { value: 'yaml', label: 'YAML' },
    { value: 'markdown', label: 'Markdown' },
    { value: 'code', label: '代码片段' }
  ]

  const state = {
    categories: [],
    items: [],
    tags: [],
    stats: { all: 0, credential: 0, snippet: 0, kv: 0, pinned: 0 },
    view: 'all', // 'all' | 'pinned' | 'recent'
    typeFilter: 'all', // 'all' | 'credential' | 'kv' | 'snippet'
    categoryId: null, // null | catId | '__uncategorized__'
    selectedTags: [],
    query: '',
    sort: 'updated',
    privacyMask: false,
    snippetMono: true,
    snippetLineMode: false,
    selectedId: null,
    editing: false,
    draft: null,
    revealedKeys: new Set(),
    editingCatId: null,
    pickedCatColor: CAT_COLORS[0],
    parseTargetBlockIdx: 0
  }

  const $ = (id) => document.getElementById(id)
  let toastTimer = null

  function showToast(msg) {
    const el = $('toast')
    if (!el) return
    el.textContent = msg
    el.classList.add('show')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => el.classList.remove('show'), 2100)
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  function highlightEsc(raw, query) {
    const text = String(raw ?? '')
    const q = String(query || '').trim()
    if (!q) return esc(text)
    const lowText = text.toLowerCase()
    const lowQ = q.toLowerCase()
    let out = ''
    let pos = 0
    while (pos < text.length) {
      const idx = lowText.indexOf(lowQ, pos)
      if (idx === -1) {
        out += esc(text.slice(pos))
        break
      }
      out += esc(text.slice(pos, idx))
      out += `<mark class="hl">${esc(text.slice(idx, idx + q.length))}</mark>`
      pos = idx + q.length
    }
    return out
  }

  function formatRelTime(iso) {
    if (!iso) return '从未'
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    const diff = Date.now() - d.getTime()
    if (diff < 60_000) return '刚刚'
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
    const pad = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  }

  function genTempId(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
  }

  function generateStrongPassword(len = 16) {
    const sets = [
      'ABCDEFGHJKLMNPQRSTUVWXYZ',
      'abcdefghijkmnopqrstuvwxyz',
      '23456789',
      '!@#$%^&*_+-='
    ]
    const all = sets.join('')
    const arr = new Uint32Array(len)
    crypto.getRandomValues(arr)
    const chars = []
    for (let i = 0; i < sets.length; i++) {
      chars.push(sets[i][arr[i] % sets[i].length])
    }
    for (let i = sets.length; i < len; i++) {
      chars.push(all[arr[i] % all.length])
    }
    // Fisher-Yates shuffle
    const shuf = new Uint32Array(chars.length)
    crypto.getRandomValues(shuf)
    for (let i = chars.length - 1; i > 0; i--) {
      const j = shuf[i] % (i + 1)
      const tmp = chars[i]
      chars[i] = chars[j]
      chars[j] = tmp
    }
    return chars.join('')
  }

  async function rpc(action, payload = {}) {
    const res = await tb.runScript({ action, ...payload })
    if (!res || !res.ok) {
      throw new Error(res?.error || '后端脚本执行失败')
    }
    const data = res.result
    if (!data || data.ok === false) {
      throw new Error(data?.error || '操作失败')
    }
    return data
  }

  function applyStoreData(data) {
    if (!data) return
    if (Array.isArray(data.categories)) state.categories = data.categories
    if (Array.isArray(data.items)) state.items = data.items
    if (Array.isArray(data.tags)) state.tags = data.tags
    if (data.stats) state.stats = data.stats
    if (state.selectedId && !state.items.some((i) => i.id === state.selectedId)) {
      state.selectedId = state.items[0]?.id || null
    }
    if (!state.selectedId && state.items.length > 0) {
      state.selectedId = state.items[0].id
    }
  }

  async function loadAll(silent = false) {
    try {
      const data = await rpc('list')
      applyStoreData(data)
      renderAll()
    } catch (err) {
      if (!silent) showToast(`加载失败：${err.message}`)
    }
  }

  async function copyWithTrack(text, label, itemId) {
    const value = String(text ?? '')
    if (!value) {
      showToast(`${label}为空`)
      return
    }
    await tb.copyText(value)
    showToast(`✓ 已复制${label}`)
    if (itemId) {
      rpc('mark_used', { id: itemId })
        .then((data) => {
          applyStoreData(data)
          if (!state.editing) {
            renderSidebar()
            renderEntryList()
          }
        })
        .catch(() => {})
    }
  }

  function formatBlockAs(block, fmt) {
    const rows = (block.rows || []).filter((r) => r.key || r.value)
    if (fmt === 'env') {
      return rows
        .map((r) => {
          const k = (r.key || 'KEY').trim()
          const v = String(r.value ?? '')
          const needsQuote = /[\s#"'\n]/.test(v)
          const safeV = needsQuote ? JSON.stringify(v) : v
          return `${k}=${safeV}`
        })
        .join('\n')
    }
    if (fmt === 'json') {
      const obj = {}
      for (const r of rows) {
        const k = (r.key || '').trim() || 'key'
        obj[k] = r.value ?? ''
      }
      return JSON.stringify(obj, null, 2)
    }
    if (fmt === 'yaml') {
      return rows
        .map((r) => {
          const k = (r.key || 'key').trim()
          const v = String(r.value ?? '')
          const safeV = /[:#\n"']|^\s|\s$/.test(v) || v === '' ? JSON.stringify(v) : v
          const comment = r.note ? `  # ${r.note}` : ''
          return `${k}: ${safeV}${comment}`
        })
        .join('\n')
    }
    if (fmt === 'md') {
      const head = `| Key | Value | 备注 |\n| --- | --- | --- |`
      const body = rows
        .map((r) => {
          const escPipe = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
          return `| \`${escPipe(r.key)}\` | ${escPipe(r.value)} | ${escPipe(r.note)} |`
        })
        .join('\n')
      return `${head}\n${body}`
    }
    return ''
  }

  function looksSensitiveKey(key) {
    return /(pass(word|wd)?|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|auth|pwd|sk_|ak_)/i.test(
      String(key || '')
    )
  }

  function parseBulkKvText(rawText, autoSecret) {
    const text = String(rawText || '').trim()
    if (!text) return []
    // Try JSON object first
    if (text.startsWith('{') && text.endsWith('}')) {
      try {
        const parsed = JSON.parse(text)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return Object.entries(parsed).map(([k, v]) => ({
            id: genTempId('row'),
            key: String(k).trim(),
            value: typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? ''),
            note: '',
            secret: autoSecret && looksSensitiveKey(k)
          }))
        }
      } catch {
        // fall through to line parser
      }
    }

    const rows = []
    const lines = text.split(/\r?\n/)
    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#') || line.startsWith('//')) continue
      let key = ''
      let value = ''
      let note = ''
      // Strip optional "export " prefix
      const cleaned = line.replace(/^export\s+/i, '')
      const tabParts = cleaned.split('\t')
      if (tabParts.length >= 2) {
        key = tabParts[0].trim()
        value = tabParts[1].trim()
        note = tabParts.slice(2).join(' ').trim()
      } else {
        const eqIdx = cleaned.indexOf('=')
        const colIdx = cleaned.indexOf(':')
        const useEq = eqIdx > 0 && (colIdx === -1 || eqIdx < colIdx)
        const sepIdx = useEq ? eqIdx : colIdx
        if (sepIdx > 0) {
          key = cleaned.slice(0, sepIdx).trim().replace(/^["']|["']$/g, '')
          let rest = cleaned.slice(sepIdx + 1).trim()
          // Inline comment only when not quoted
          if (!rest.startsWith('"') && !rest.startsWith("'")) {
            const hashIdx = rest.indexOf(' #')
            if (hashIdx > 0) {
              note = rest.slice(hashIdx + 2).trim()
              rest = rest.slice(0, hashIdx).trim()
            }
          }
          if ((rest.startsWith('"') && rest.endsWith('"')) || (rest.startsWith("'") && rest.endsWith("'"))) {
            rest = rest.slice(1, -1)
          }
          value = rest
        } else {
          key = cleaned
          value = ''
        }
      }
      if (key || value) {
        rows.push({
          id: genTempId('row'),
          key,
          value,
          note,
          secret: autoSecret && looksSensitiveKey(key)
        })
      }
    }
    return rows
  }

  function getCategoryById(id) {
    return state.categories.find((c) => c.id === id) || null
  }

  function itemMatchesSearch(item, q) {
    if (!q) return true
    const cat = getCategoryById(item.categoryId)
    const parts = [
      item.title,
      item.note,
      cat?.name,
      ...(item.tags || []),
      item.credential?.username,
      item.credential?.url,
      item.credential?.extra,
      item.snippet?.content,
      ...(item.blocks || []).flatMap((b) => [
        b.title,
        ...(b.rows || []).flatMap((r) => [r.key, r.value, r.note])
      ])
    ]
    return parts.filter(Boolean).join('\n').toLowerCase().includes(q)
  }

  function getFilteredItems() {
    const q = state.query.trim().toLowerCase()
    const list = state.items.filter((item) => {
      if (state.view === 'pinned' && !item.pinned) return false
      if (state.view === 'recent' && !item.lastUsedAt) return false
      if (state.typeFilter !== 'all' && item.type !== state.typeFilter) return false
      if (state.categoryId === '__uncategorized__') {
        if (item.categoryId) return false
      } else if (state.categoryId) {
        if (item.categoryId !== state.categoryId) return false
      }
      if (state.selectedTags.length > 0) {
        const itemTagsLow = new Set((item.tags || []).map((t) => t.toLowerCase()))
        for (const reqTag of state.selectedTags) {
          if (!itemTagsLow.has(reqTag.toLowerCase())) return false
        }
      }
      return itemMatchesSearch(item, q)
    })

    list.sort((a, b) => {
      if (state.view === 'recent') {
        return String(b.lastUsedAt || '').localeCompare(String(a.lastUsedAt || ''))
      }
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      if (state.sort === 'used') {
        return (b.useCount || 0) - (a.useCount || 0) || String(b.updatedAt).localeCompare(String(a.updatedAt))
      }
      if (state.sort === 'title') {
        return String(a.title).localeCompare(String(b.title), 'zh-CN')
      }
      return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
    })
    return list
  }

  // ==========================================================================
  // Rendering
  // ==========================================================================

  function renderSidebar() {
    const viewItems = [
      { id: 'all', icon: '◈', label: '全部条目', count: state.items.length },
      { id: 'pinned', icon: '★', label: '置顶常用', count: state.items.filter((i) => i.pinned).length },
      { id: 'recent', icon: '◷', label: '最近使用', count: state.items.filter((i) => i.lastUsedAt).length }
    ]
    $('navViews').innerHTML = viewItems
      .map((v) => {
        const active = state.view === v.id && !state.categoryId && state.typeFilter === 'all'
        return `<button class="nav-item ${active ? 'active' : ''}" data-view="${v.id}" type="button">
          <span>${v.icon}</span>
          <span class="nav-item-label">${esc(v.label)}</span>
          <span class="nav-item-count">${v.count}</span>
        </button>`
      })
      .join('')

    const typeItems = [
      { id: 'credential', icon: '🔑', label: '账号密码', count: state.stats.credential || 0 },
      { id: 'kv', icon: '⊞', label: '配置表格 (KV)', count: state.stats.kv || 0 },
      { id: 'snippet', icon: '📝', label: '常用文本', count: state.stats.snippet || 0 }
    ]
    $('navTypes').innerHTML = typeItems
      .map((t) => {
        const active = state.typeFilter === t.id
        return `<button class="nav-item ${active ? 'active' : ''}" data-type="${t.id}" type="button">
          <span>${t.icon}</span>
          <span class="nav-item-label">${esc(t.label)}</span>
          <span class="nav-item-count">${t.count}</span>
        </button>`
      })
      .join('')

    const catCounts = new Map()
    let uncatCount = 0
    for (const item of state.items) {
      if (item.categoryId) catCounts.set(item.categoryId, (catCounts.get(item.categoryId) || 0) + 1)
      else uncatCount += 1
    }

    let catsHtml = state.categories
      .map((c) => {
        const active = state.categoryId === c.id
        const cnt = catCounts.get(c.id) || 0
        return `<div class="nav-item ${active ? 'active' : ''}" data-cat="${esc(c.id)}" role="button" tabindex="0">
          <span class="nav-dot" style="background:${esc(c.color)}"></span>
          <span class="nav-item-label">${esc(c.name)}</span>
          <button class="nav-cat-edit" data-edit-cat="${esc(c.id)}" type="button" title="编辑分类">✎</button>
          <span class="nav-item-count">${cnt}</span>
        </div>`
      })
      .join('')

    if (uncatCount > 0) {
      const active = state.categoryId === '__uncategorized__'
      catsHtml += `<button class="nav-item ${active ? 'active' : ''}" data-cat="__uncategorized__" type="button">
        <span class="nav-dot" style="background:var(--tb-text-3)"></span>
        <span class="nav-item-label">未分类</span>
        <span class="nav-item-count">${uncatCount}</span>
      </button>`
    }
    $('navCategories').innerHTML = catsHtml

    $('clearTagsBtn').style.display = state.selectedTags.length > 0 ? 'inline-block' : 'none'
    if (state.tags.length === 0) {
      $('navTags').innerHTML = '<span style="font-size:11px;color:var(--tb-text-3);">暂无标签</span>'
    } else {
      $('navTags').innerHTML = state.tags
        .map((t) => {
          const active = state.selectedTags.some((s) => s.toLowerCase() === t.name.toLowerCase())
          return `<button class="tag-chip ${active ? 'active' : ''}" data-tag="${esc(t.name)}" type="button">
            <span>#${esc(t.name)}</span>
            <span class="tag-chip-cnt">${t.count}</span>
          </button>`
        })
        .join('')
    }

    $('sideStats').textContent = `${state.items.length} 条记录`
  }

  function getListHeading() {
    if (state.categoryId === '__uncategorized__') return '未分类'
    if (state.categoryId) return getCategoryById(state.categoryId)?.name || '分类'
    if (state.typeFilter !== 'all') return TYPE_META[state.typeFilter]?.label || '筛选'
    if (state.view === 'pinned') return '置顶常用'
    if (state.view === 'recent') return '最近使用'
    return '全部条目'
  }

  function renderActiveFilterStrip() {
    const pills = []
    if (state.typeFilter !== 'all') {
      pills.push({ label: `类型: ${TYPE_META[state.typeFilter].short}`, action: 'clear-type' })
    }
    if (state.categoryId) {
      const name = state.categoryId === '__uncategorized__' ? '未分类' : getCategoryById(state.categoryId)?.name || ''
      pills.push({ label: `分类: ${name}`, action: 'clear-cat' })
    }
    for (const tag of state.selectedTags) {
      pills.push({ label: `#${tag}`, action: 'remove-tag', val: tag })
    }
    const strip = $('activeFilterStrip')
    if (pills.length === 0) {
      strip.style.display = 'none'
      strip.innerHTML = ''
      return
    }
    strip.style.display = 'flex'
    strip.innerHTML = pills
      .map(
        (p) => `<span class="filter-pill">${esc(p.label)}<button type="button" data-filter-act="${p.action}" data-filter-val="${esc(p.val || '')}">✕</button></span>`
      )
      .join('')
  }

  function renderEntryList() {
    const items = getFilteredItems()
    $('listTitle').textContent = getListHeading()
    $('listCount').textContent = String(items.length)
    $('privacyToggleBtn').classList.toggle('active-toggle', state.privacyMask)
    $('privacyToggleBtn').textContent = state.privacyMask ? '🔒 已遮罩' : '👁 遮罩'
    $('clearSearchBtn').style.display = state.query ? 'inline-block' : 'none'
    renderActiveFilterStrip()

    if (items.length === 0) {
      $('entryList').innerHTML = `<div class="empty-list">
        <div>没有匹配的条目</div>
        <button class="btn btn-sm" id="emptyCreateBtn" type="button">+ 新建条目</button>
      </div>`
      return
    }

    const q = state.query.trim()
    $('entryList').innerHTML = items
      .map((item) => {
        const active = item.id === state.selectedId
        const tm = TYPE_META[item.type] || TYPE_META.snippet
        const cat = getCategoryById(item.categoryId)

        let previewHtml = ''
        let quickBtnsHtml = ''
        if (item.type === 'credential') {
          const uname = item.credential?.username || '(未填账号)'
          const url = item.credential?.url ? ` · ${item.credential.url.replace(/^https?:\/\//i, '')}` : ''
          previewHtml = `<div class="card-preview mono-preview">${highlightEsc(uname + url, q)}</div>`
          quickBtnsHtml = `
            ${item.credential?.username ? `<button class="micro-btn" data-qcopy="username" data-id="${esc(item.id)}" type="button">账号</button>` : ''}
            ${item.credential?.password ? `<button class="micro-btn" data-qcopy="password" data-id="${esc(item.id)}" type="button">密码</button>` : ''}
          `
        } else if (item.type === 'kv') {
          const blocks = item.blocks || []
          const totalRows = blocks.reduce((acc, b) => acc + (b.rows?.length || 0), 0)
          const keyPreview = blocks
            .flatMap((b) => (b.rows || []).map((r) => r.key))
            .filter(Boolean)
            .slice(0, 4)
            .join(', ')
          const summary = `${blocks.length} 块 · ${totalRows} 项${keyPreview ? ' · ' + keyPreview : ''}`
          previewHtml = `<div class="card-preview mono-preview">${highlightEsc(summary, q)}</div>`
          if (blocks.length > 0 && totalRows > 0) {
            quickBtnsHtml = `<button class="micro-btn" data-qcopy="kv_env" data-id="${esc(item.id)}" type="button">.env</button>`
          }
        } else {
          const text = (item.snippet?.content || '').trim().replace(/\s+/g, ' ').slice(0, 110) || '(空文本)'
          previewHtml = `<div class="card-preview">${highlightEsc(text, q)}</div>`
          if (item.snippet?.content) {
            quickBtnsHtml = `<button class="micro-btn" data-qcopy="snippet" data-id="${esc(item.id)}" type="button">复制</button>`
          }
        }

        const catHtml = cat
          ? `<span class="cat-mini"><span class="nav-dot" style="width:6px;height:6px;background:${esc(cat.color)}"></span>${esc(cat.name)}</span>`
          : ''
        const tagsHtml = (item.tags || [])
          .slice(0, 2)
          .map((t) => `<span class="tag-mini">#${highlightEsc(t, q)}</span>`)
          .join('')
        const moreTag = (item.tags || []).length > 2 ? `<span class="tag-mini">+${item.tags.length - 2}</span>` : ''

        return `<article class="entry-card ${active ? 'active' : ''}" data-select-id="${esc(item.id)}">
          <div class="card-top">
            <span class="type-badge ${esc(item.type)}">${tm.short}</span>
            <span class="card-title">${highlightEsc(item.title, q)}</span>
            <button class="card-pin ${item.pinned ? 'pinned' : ''}" data-pin-id="${esc(item.id)}" type="button" title="${item.pinned ? '取消置顶' : '置顶'}">★</button>
          </div>
          ${previewHtml}
          <div class="card-quick-row">
            <div class="card-meta-pills">${catHtml}${tagsHtml}${moreTag}</div>
            <div class="card-copy-btns">${quickBtnsHtml}</div>
          </div>
        </article>`
      })
      .join('')
  }

  function renderDetailPane() {
    const pane = $('detailPane')
    if (state.editing && state.draft) {
      renderEditor(pane)
      return
    }

    const item = state.items.find((i) => i.id === state.selectedId)
    if (!item) {
      pane.innerHTML = `<div class="detail-empty">
        <div class="detail-empty-ico">🔐</div>
        <div class="detail-empty-title">快捷配置与凭据库</div>
        <div>统一管理常用账号密码、常用文本片段与多块 Key-Value 配置表格</div>
        <div class="detail-empty-actions">
          <button class="btn btn-primary btn-sm" data-empty-new="credential" type="button">🔑 新建账号密码</button>
          <button class="btn btn-sm" data-empty-new="kv" type="button">⊞ 新建配置表格</button>
          <button class="btn btn-sm" data-empty-new="snippet" type="button">📝 新建常用文本</button>
        </div>
      </div>`
      return
    }

    const tm = TYPE_META[item.type] || TYPE_META.snippet
    const cat = getCategoryById(item.categoryId)
    const q = state.query.trim()
    const qLow = q.toLowerCase()

    let bodySections = ''

    // 1. Credential Section
    if (item.type === 'credential') {
      const c = item.credential || {}
      const pwdKey = `cred_pwd_${item.id}`
      const extraKey = `cred_extra_${item.id}`
      const showPwd = !state.privacyMask && state.revealedKeys.has(pwdKey)
      const showExtra = !state.privacyMask && state.revealedKeys.has(extraKey)

      const urlRow = c.url
        ? `<div class="cred-row">
            <div class="cred-label">访问地址</div>
            <div class="cred-val"><a href="#" data-open-url="${esc(c.url)}">${highlightEsc(c.url, q)}</a></div>
            <div class="cred-btns">
              <button class="btn btn-xs" data-open-url="${esc(c.url)}" type="button">打开</button>
              <button class="btn btn-xs" data-copy-val="${esc(c.url)}" data-copy-lbl="访问地址" type="button">复制</button>
            </div>
          </div>`
        : ''

      const userRow = `<div class="cred-row">
        <div class="cred-label">账号 / 用户</div>
        <div class="cred-val">${c.username ? highlightEsc(c.username, q) : '<span style="color:var(--tb-text-3)">未填写</span>'}</div>
        <div class="cred-btns">
          ${c.username ? `<button class="btn btn-xs btn-primary" data-copy-val="${esc(c.username)}" data-copy-lbl="账号" type="button">复制账号</button>` : ''}
        </div>
      </div>`

      const pwdRow = `<div class="cred-row">
        <div class="cred-label">登录密码</div>
        <div class="cred-val ${showPwd ? '' : 'masked'}">${c.password ? (showPwd ? esc(c.password) : '••••••••••••') : '<span style="color:var(--tb-text-3);letter-spacing:0">未填写</span>'}</div>
        <div class="cred-btns">
          ${c.password && !state.privacyMask ? `<button class="btn btn-xs" data-reveal-key="${esc(pwdKey)}" type="button">${showPwd ? '隐藏' : '显示'}</button>` : ''}
          ${c.password ? `<button class="btn btn-xs btn-primary" data-copy-val="${esc(c.password)}" data-copy-lbl="密码" type="button">复制密码</button>` : ''}
        </div>
      </div>`

      const extraRow = c.extra
        ? `<div class="cred-row">
            <div class="cred-label">附加凭据</div>
            <div class="cred-val ${showExtra ? '' : 'masked'}">${showExtra ? highlightEsc(c.extra, q) : '••••••••••••'}</div>
            <div class="cred-btns">
              ${!state.privacyMask ? `<button class="btn btn-xs" data-reveal-key="${esc(extraKey)}" type="button">${showExtra ? '隐藏' : '显示'}</button>` : ''}
              <button class="btn btn-xs" data-copy-val="${esc(c.extra)}" data-copy-lbl="附加凭据" type="button">复制</button>
            </div>
          </div>`
        : ''

      bodySections += `<section class="section-card">
        <div class="section-card-head">
          <div class="section-card-title">🔑 账号凭据信息</div>
          <div class="section-card-tools">
            ${c.username && c.password ? `<button class="btn btn-xs" data-copy-cred-both="1" type="button">复制账号+密码</button>` : ''}
          </div>
        </div>
        <div class="cred-rows">${urlRow}${userRow}${pwdRow}${extraRow}</div>
      </section>`
    }

    // 2. Snippet Section
    if (item.type === 'snippet') {
      const content = item.snippet?.content || ''
      const fmt = (item.snippet?.format || 'text').toUpperCase()
      const lines = content ? content.split(/\r?\n/) : []
      let snippetHtml = ''
      if (!content) {
        snippetHtml = `<div class="snippet-body" style="color:var(--tb-text-3)">暂无文本内容，点击右上角「编辑」录入</div>`
      } else if (state.snippetLineMode && lines.length > 1) {
        snippetHtml = `<div class="snippet-lines ${state.snippetMono ? 'mono' : ''}">${lines
          .map(
            (ln, idx) => `<div class="snippet-line-row">
              <span class="snippet-line-no">${idx + 1}</span>
              <span class="snippet-line-txt">${highlightEsc(ln || ' ', q)}</span>
              ${ln.trim() ? `<button class="btn btn-xs snippet-line-copy" data-copy-val="${esc(ln)}" data-copy-lbl="第 ${idx + 1} 行" type="button">复制</button>` : ''}
            </div>`
          )
          .join('')}</div>`
      } else {
        snippetHtml = `<pre class="snippet-body ${state.snippetMono ? 'mono-font' : ''}">${highlightEsc(content, q)}</pre>`
      }

      bodySections += `<section class="section-card">
        <div class="section-card-head">
          <div class="section-card-title">
            <span>📝 文本内容</span>
            <span class="count-pill">${esc(fmt)}</span>
            <span class="count-pill">${lines.length} 行 · ${content.length} 字</span>
          </div>
          <div class="section-card-tools">
            <button class="btn btn-xs" data-toggle-mono="1" type="button">${state.snippetMono ? '等宽字体' : '正文字体'}</button>
            ${lines.length > 1 ? `<button class="btn btn-xs" data-toggle-linemode="1" type="button">${state.snippetLineMode ? '整段视图' : '逐行复制'}</button>` : ''}
            <button class="btn btn-xs btn-primary" data-copy-snippet="1" type="button">一键复制全文</button>
          </div>
        </div>
        ${snippetHtml}
      </section>`
    }

    // 3. Block-Level Key-Value Tables (for KV type OR extra blocks on any type)
    const blocks = item.blocks || []
    if (item.type === 'kv' && blocks.length === 0) {
      bodySections += `<section class="section-card">
        <div class="section-card-head">
          <div class="section-card-title">⊞ 块级配置表格</div>
        </div>
        <div style="padding:20px;text-align:center;color:var(--tb-text-3);">
          暂无配置块，点击右上角「编辑」添加 Key-Value 表格块
        </div>
      </section>`
    } else if (blocks.length > 0) {
      for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
        const block = blocks[bIdx]
        const rows = block.rows || []
        const rowsHtml =
          rows.length === 0
            ? `<tr><td colspan="4" style="text-align:center;color:var(--tb-text-3);padding:14px;">该配置块暂无行</td></tr>`
            : rows
                .map((r) => {
                  const rKey = `kv_${item.id}_${block.id}_${r.id}`
                  const isSecret = Boolean(r.secret)
                  const isMasked = isSecret && (state.privacyMask || !state.revealedKeys.has(rKey))
                  const isHit =
                    qLow &&
                    [r.key, isMasked ? '' : r.value, r.note].some((f) => String(f || '').toLowerCase().includes(qLow))
                  const valDisplay = isMasked
                    ? '••••••••••'
                    : r.value
                      ? highlightEsc(r.value, q)
                      : '<span style="color:var(--tb-text-3)">(空)</span>'
                  return `<tr class="${isHit ? 'hit-row' : ''}">
                    <td class="kv-key-cell">${highlightEsc(r.key || '-', q)}</td>
                    <td class="kv-val-cell ${isMasked ? 'masked' : ''}" data-copy-val="${esc(r.value)}" data-copy-lbl="${esc(r.key || '配置值')}" title="点击直接复制该值">${valDisplay}</td>
                    <td class="kv-note-cell">${r.note ? highlightEsc(r.note, q) : ''}</td>
                    <td class="kv-ops-cell">
                      ${isSecret && !state.privacyMask ? `<button class="btn btn-ghost btn-xs" data-reveal-key="${esc(rKey)}" type="button" title="${isMasked ? '显示明文' : '隐藏明文'}">${isMasked ? '👁' : '🙈'}</button>` : ''}
                      <button class="btn btn-xs" data-copy-val="${esc(r.value)}" data-copy-lbl="${esc(r.key || '配置值')}" type="button">复制</button>
                    </td>
                  </tr>`
                })
                .join('')

        bodySections += `<section class="section-card">
          <div class="section-card-head">
            <div class="section-card-title">
              <span>⊞ ${highlightEsc(block.title || `配置块 ${bIdx + 1}`, q)}</span>
              <span class="count-pill">${rows.length} 项</span>
            </div>
            <div class="section-card-tools">
              <button class="btn btn-xs" data-copy-block="${bIdx}" data-fmt="env" type="button" title="复制为 .env 格式">.env</button>
              <button class="btn btn-xs" data-copy-block="${bIdx}" data-fmt="json" type="button" title="复制为 JSON">JSON</button>
              <button class="btn btn-xs" data-copy-block="${bIdx}" data-fmt="yaml" type="button" title="复制为 YAML">YAML</button>
              <button class="btn btn-xs" data-copy-block="${bIdx}" data-fmt="md" type="button" title="复制为 Markdown 表格">MD</button>
            </div>
          </div>
          <div class="kv-table-wrap">
            <table class="kv-table">
              <thead>
                <tr>
                  <th style="width:26%;">Key</th>
                  <th style="width:40%;">Value（点击即复制）</th>
                  <th style="width:22%;">备注</th>
                  <th style="width:12%;text-align:right;">操作</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
        </section>`
      }
    }

    // 4. Note Section
    if (item.note && item.note.trim()) {
      bodySections += `<div>
        <div class="field-label" style="margin-bottom:5px;">备注说明</div>
        <div class="note-box">${highlightEsc(item.note, q)}</div>
      </div>`
    }

    pane.innerHTML = `
      <header class="detail-header">
        <div class="detail-head-top">
          <div class="detail-title-wrap">
            <span class="type-badge ${esc(item.type)}">${tm.icon} ${tm.label}</span>
            <h1 class="detail-title">${highlightEsc(item.title, q)}</h1>
          </div>
          <div class="detail-actions">
            <button class="btn btn-sm ${item.pinned ? 'active-toggle' : ''}" data-act="pin" type="button" title="置顶/取消置顶">${item.pinned ? '★ 已置顶' : '☆ 置顶'}</button>
            <button class="btn btn-sm" data-act="duplicate" type="button" title="克隆为副本">克隆</button>
            <button class="btn btn-sm btn-primary" data-act="edit" type="button">编辑</button>
            <button class="btn btn-sm btn-danger" data-act="delete" type="button">删除</button>
          </div>
        </div>
        <div class="detail-meta-row">
          ${cat ? `<span class="meta-cat-pill"><span class="nav-dot" style="background:${esc(cat.color)}"></span>${esc(cat.name)}</span>` : '<span class="meta-cat-pill">未分类</span>'}
          ${(item.tags || []).map((t) => `<span class="meta-tag-pill" data-click-tag="${esc(t)}">#${esc(t)}</span>`).join('')}
        </div>
      </header>
      <div class="detail-scroll">
        ${bodySections}
        <div class="detail-foot">
          <span>更新于 ${formatRelTime(item.updatedAt)}</span>
          <span>最近使用 ${formatRelTime(item.lastUsedAt)}</span>
          <span>累计复制 ${item.useCount || 0} 次</span>
        </div>
      </div>
    `
  }

  function renderEditor(pane) {
    const d = state.draft
    const catOptions = [
      `<option value="">未分类</option>`,
      ...state.categories.map(
        (c) => `<option value="${esc(c.id)}" ${d.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`
      )
    ].join('')

    const existingTagSugs = state.tags
      .map((t) => t.name)
      .filter((name) => !d.tags.some((x) => x.toLowerCase() === name.toLowerCase()))
      .slice(0, 10)

    let typeSpecificHtml = ''
    if (d.type === 'credential') {
      typeSpecificHtml = `
        <div class="section-card" style="padding:12px 13px;display:flex;flex-direction:column;gap:10px;">
          <div class="field">
            <label class="field-label">账号 / 用户名 / 邮箱</label>
            <input id="edCredUser" class="input mono" value="${esc(d.credential.username)}" placeholder="例如：admin / dev@company.com" />
          </div>
          <div class="field">
            <label class="field-label">密码 / 密钥</label>
            <div class="input-with-btns">
              <input id="edCredPass" class="input mono" type="text" value="${esc(d.credential.password)}" placeholder="输入密码或点击右侧随机生成" />
              <button id="edGenPwdBtn" class="btn btn-sm" type="button" title="生成 16 位高强度随机密码">⚡ 随机密码</button>
            </div>
          </div>
          <div class="field">
            <label class="field-label">登录网址 / 主机地址（可选）</label>
            <input id="edCredUrl" class="input mono" value="${esc(d.credential.url)}" placeholder="https://... 或 ssh://..." />
          </div>
          <div class="field">
            <label class="field-label">附加凭据 / MFA 恢复码 / Token（可选）</label>
            <input id="edCredExtra" class="input mono" value="${esc(d.credential.extra)}" placeholder="例如：Token / 端口 / 备用密钥" />
          </div>
        </div>
      `
    } else if (d.type === 'snippet') {
      const fmtOpts = SNIPPET_FORMATS.map(
        (f) => `<option value="${f.value}" ${d.snippet.format === f.value ? 'selected' : ''}>${f.label}</option>`
      ).join('')
      typeSpecificHtml = `
        <div class="section-card" style="padding:12px 13px;display:flex;flex-direction:column;gap:10px;">
          <div class="field">
            <label class="field-label">
              <span>文本内容</span>
              <select id="edSnipFmt" class="select-xs">${fmtOpts}</select>
            </label>
            <textarea id="edSnipContent" class="textarea mono" rows="10" placeholder="粘贴或输入常用文本、命令、SQL、Prompt、开票信息、回复话术等...">${esc(d.snippet.content)}</textarea>
          </div>
        </div>
      `
    }

    const showBlocksEditor = d.type === 'kv' || (d.blocks && d.blocks.length > 0)
    let blocksHtml = ''
    if (showBlocksEditor) {
      blocksHtml = `
        <div style="display:flex;flex-direction:column;gap:10px;">
          <div class="field-label">
            <span>⊞ 块级 Key-Value 配置表格（可分环境 / 分模块建多个块）</span>
            <button id="edAddBlockBtn" class="btn btn-xs btn-primary" type="button">+ 新增配置块</button>
          </div>
          ${d.blocks
            .map(
              (blk, bIdx) => `
            <div class="kv-edit-block" data-bidx="${bIdx}">
              <div class="kv-edit-head">
                <input class="kv-block-title-input" data-blk-title="${bIdx}" value="${esc(blk.title)}" placeholder="配置块名称，如：测试环境 / 数据库参数" />
                <button class="btn btn-xs" data-blk-parse="${bIdx}" type="button" title="批量粘贴 .env / JSON / YAML 自动拆行">⚡ 批量粘贴</button>
                ${bIdx > 0 ? `<button class="btn btn-ghost btn-xs" data-blk-up="${bIdx}" type="button" title="上移配置块">↑</button>` : ''}
                ${bIdx < d.blocks.length - 1 ? `<button class="btn btn-ghost btn-xs" data-blk-down="${bIdx}" type="button" title="下移配置块">↓</button>` : ''}
                <button class="btn btn-ghost btn-xs" style="color:var(--danger)" data-blk-del="${bIdx}" type="button" title="删除此配置块">✕</button>
              </div>
              <div class="kv-edit-rows">
                <div class="kv-edit-colhead">
                  <span>Key / 配置项</span>
                  <span>Value / 配置值</span>
                  <span>备注（可选）</span>
                  <span style="text-align:right;">脱敏 / 删行</span>
                </div>
                ${blk.rows
                  .map(
                    (r, rIdx) => `
                  <div class="kv-edit-row" data-bidx="${bIdx}" data-ridx="${rIdx}">
                    <input class="input mono" data-kv-field="key" data-bidx="${bIdx}" data-ridx="${rIdx}" value="${esc(r.key)}" placeholder="KEY_NAME" />
                    <input class="input mono" data-kv-field="value" data-bidx="${bIdx}" data-ridx="${rIdx}" value="${esc(r.value)}" placeholder="配置值" />
                    <input class="input" data-kv-field="note" data-bidx="${bIdx}" data-ridx="${rIdx}" value="${esc(r.note)}" placeholder="说明" />
                    <div class="kv-row-ops">
                      <button class="secret-btn ${r.secret ? 'on' : ''}" data-kv-secret="${bIdx}:${rIdx}" type="button" title="标记为敏感字段（默认脱敏隐藏）">${r.secret ? '🔒' : '🔓'}</button>
                      <button class="btn btn-ghost btn-xs" data-kv-del="${bIdx}:${rIdx}" type="button" title="删除此行">✕</button>
                    </div>
                  </div>
                `
                  )
                  .join('')}
              </div>
              <div class="kv-edit-foot">
                <button class="btn btn-xs" data-blk-add-row="${bIdx}" type="button">+ 添加一行</button>
                <span style="font-size:11px;color:var(--tb-text-3);">共 ${blk.rows.length} 行</span>
              </div>
            </div>
          `
            )
            .join('')}
        </div>
      `
    } else {
      blocksHtml = `
        <div>
          <button id="edAddBlockBtn" class="btn btn-xs btn-ghost" type="button">+ 附加一个块级 Key-Value 配置表格（可选）</button>
        </div>
      `
    }

    pane.innerHTML = `
      <div class="editor-shell">
        <header class="editor-bar">
          <div class="editor-bar-title">${d.id ? '编辑条目' : '新建条目'}</div>
          <div style="display:flex;gap:7px;">
            <button id="edCancelBtn" class="btn btn-ghost btn-sm" type="button">取消 (Esc)</button>
            <button id="edSaveBtn" class="btn btn-primary btn-sm" type="button">保存条目 (Ctrl+S)</button>
          </div>
        </header>
        <div class="editor-body">
          <div class="type-seg">
            <button class="type-seg-btn ${d.type === 'credential' ? 'active' : ''}" data-ed-type="credential" type="button">🔑 账号密码</button>
            <button class="type-seg-btn ${d.type === 'kv' ? 'active' : ''}" data-ed-type="kv" type="button">⊞ 配置表格 (KV)</button>
            <button class="type-seg-btn ${d.type === 'snippet' ? 'active' : ''}" data-ed-type="snippet" type="button">📝 常用文本</button>
          </div>

          <div class="form-grid-2">
            <div class="field">
              <label class="field-label">标题 *</label>
              <input id="edTitle" class="input" maxlength="120" value="${esc(d.title)}" placeholder="例如：测试环境数据库配置 / GitLab 账号 / 常用排查命令" />
            </div>
            <div class="field">
              <label class="field-label">所属分类</label>
              <select id="edCategory" class="select">${catOptions}</select>
            </div>
          </div>

          <div class="field">
            <label class="field-label">标签（输入后按回车或逗号添加）</label>
            <div class="tag-editor" id="edTagBox">
              ${d.tags.map((t, idx) => `<span class="tag-pill-edit">#${esc(t)}<button type="button" data-ed-rm-tag="${idx}">✕</button></span>`).join('')}
              <input id="edTagInput" class="tag-inline-input" placeholder="输入标签按回车..." />
            </div>
            ${existingTagSugs.length > 0 ? `<div class="tag-suggestions">${existingTagSugs.map((t) => `<button class="tag-sug" data-ed-add-tag="${esc(t)}" type="button">+ #${esc(t)}</button>`).join('')}</div>` : ''}
          </div>

          ${typeSpecificHtml}
          ${blocksHtml}

          <div class="field">
            <label class="field-label">备注说明（可选）</label>
            <textarea id="edNote" class="textarea" rows="3" placeholder="补充使用场景、有效期、联系人或注意事项...">${esc(d.note)}</textarea>
          </div>
        </div>
      </div>
    `
  }

  function renderAll() {
    renderSidebar()
    renderEntryList()
    renderDetailPane()
  }

  // ==========================================================================
  // Editor Draft Helpers
  // ==========================================================================

  function startNewItem(type = 'credential') {
    const defaultCat =
      state.categoryId && state.categoryId !== '__uncategorized__'
        ? state.categoryId
        : type === 'credential'
          ? state.categories.find((c) => c.id === 'cat_account')?.id || ''
          : type === 'kv'
            ? state.categories.find((c) => c.id === 'cat_config')?.id || ''
            : state.categories.find((c) => c.id === 'cat_snippet')?.id || ''

    state.editing = true
    state.draft = {
      id: null,
      type,
      title: '',
      categoryId: defaultCat || '',
      tags: [...state.selectedTags],
      pinned: false,
      note: '',
      credential: { username: '', password: '', url: '', extra: '' },
      snippet: { content: '', format: 'text' },
      blocks:
        type === 'kv'
          ? [
              {
                id: genTempId('blk'),
                title: '默认配置块',
                rows: [
                  { id: genTempId('row'), key: '', value: '', note: '', secret: false },
                  { id: genTempId('row'), key: '', value: '', note: '', secret: false }
                ]
              }
            ]
          : []
    }
    renderDetailPane()
    setTimeout(() => $('edTitle')?.focus(), 20)
  }

  function startEditCurrent() {
    const item = state.items.find((i) => i.id === state.selectedId)
    if (!item) return
    state.editing = true
    state.draft = JSON.parse(JSON.stringify(item))
    if (!state.draft.credential) state.draft.credential = { username: '', password: '', url: '', extra: '' }
    if (!state.draft.snippet) state.draft.snippet = { content: '', format: 'text' }
    if (!Array.isArray(state.draft.blocks)) state.draft.blocks = []
    if (state.draft.type === 'kv' && state.draft.blocks.length === 0) {
      state.draft.blocks.push({
        id: genTempId('blk'),
        title: '默认配置块',
        rows: [{ id: genTempId('row'), key: '', value: '', note: '', secret: false }]
      })
    }
    renderDetailPane()
    setTimeout(() => $('edTitle')?.focus(), 20)
  }

  function syncDraftFromDom() {
    if (!state.editing || !state.draft) return
    const d = state.draft
    if ($('edTitle')) d.title = $('edTitle').value
    if ($('edCategory')) d.categoryId = $('edCategory').value || null
    if ($('edNote')) d.note = $('edNote').value
    if ($('edCredUser')) d.credential.username = $('edCredUser').value
    if ($('edCredPass')) d.credential.password = $('edCredPass').value
    if ($('edCredUrl')) d.credential.url = $('edCredUrl').value
    if ($('edCredExtra')) d.credential.extra = $('edCredExtra').value
    if ($('edSnipContent')) d.snippet.content = $('edSnipContent').value
    if ($('edSnipFmt')) d.snippet.format = $('edSnipFmt').value
    if ($('edTagInput') && $('edTagInput').value.trim()) {
      addDraftTag($('edTagInput').value)
      $('edTagInput').value = ''
    }
  }

  function addDraftTag(raw) {
    if (!state.draft) return
    const parts = String(raw || '')
      .split(/[,，\s]+/)
      .map((s) => s.trim().replace(/^#+/, '').slice(0, 28))
      .filter(Boolean)
    for (const p of parts) {
      if (!state.draft.tags.some((t) => t.toLowerCase() === p.toLowerCase())) {
        state.draft.tags.push(p)
      }
    }
  }

  async function saveDraft() {
    if (!state.editing || !state.draft) return
    syncDraftFromDom()
    const d = state.draft
    if (!String(d.title || '').trim()) {
      showToast('请先输入条目标题')
      $('edTitle')?.focus()
      return
    }
    try {
      const data = await rpc('upsert_item', { item: d })
      applyStoreData(data)
      state.editing = false
      state.draft = null
      if (data.item?.id) state.selectedId = data.item.id
      state.revealedKeys.clear()
      renderAll()
      showToast('✓ 已保存')
    } catch (err) {
      showToast(`保存失败：${err.message}`)
    }
  }

  // ==========================================================================
  // Modals (Category / Batch Parse / Export)
  // ==========================================================================

  function openCatModal(catId = null) {
    const existing = catId ? getCategoryById(catId) : null
    state.editingCatId = existing ? existing.id : null
    state.pickedCatColor = existing ? existing.color : CAT_COLORS[state.categories.length % CAT_COLORS.length]
    $('catModalTitle').textContent = existing ? '编辑分类' : '新建分类'
    $('catNameInput').value = existing ? existing.name : ''
    $('catDeleteBtn').style.display = existing ? 'inline-flex' : 'none'
    renderColorPicker()
    $('catModal').classList.add('open')
    setTimeout(() => $('catNameInput').focus(), 20)
  }

  function renderColorPicker() {
    $('catColorPicker').innerHTML = CAT_COLORS.map(
      (c) => `<button type="button" class="color-swatch ${c === state.pickedCatColor ? 'active' : ''}" data-pick-color="${c}" style="background:${c}"></button>`
    ).join('')
  }

  function closeCatModal() {
    $('catModal').classList.remove('open')
  }

  function openParseModal(blockIdx) {
    syncDraftFromDom()
    state.parseTargetBlockIdx = blockIdx
    $('parseTextarea').value = ''
    $('parseModal').classList.add('open')
    setTimeout(() => $('parseTextarea').focus(), 20)
  }

  function closeParseModal() {
    $('parseModal').classList.remove('open')
  }

  function openExportModal() {
    $('exportModal').classList.add('open')
  }

  function closeExportModal() {
    $('exportModal').classList.remove('open')
  }

  async function performExport(maskSecrets) {
    closeExportModal()
    try {
      const res = await rpc('export_json', { maskSecrets })
      const stamp = new Date().toISOString().slice(0, 10)
      const name = maskSecrets ? `quick-vault-masked-${stamp}.json` : `quick-vault-backup-${stamp}.json`
      const saved = await tb.saveFile({
        text: JSON.stringify(res.exportData, null, 2),
        defaultName: name,
        filters: [{ name: 'JSON 备份文件', extensions: ['json'] }]
      })
      if (saved && saved.ok !== false && !saved.canceled) {
        showToast(maskSecrets ? '✓ 已导出脱敏安全版 JSON' : '✓ 已导出完整备份 JSON')
      }
    } catch (err) {
      showToast(`导出失败：${err.message}`)
    }
  }

  async function performImport() {
    try {
      const picked = await tb.pickPath({
        title: '选择配置库 JSON 备份文件',
        mode: 'file',
        filters: [{ name: 'JSON 文件', extensions: ['json'] }]
      })
      if (!picked) return
      const text = await tb.readTextFile(picked)
      const data = await rpc('import_json', { jsonText: text, mode: 'merge' })
      applyStoreData(data)
      renderAll()
      showToast(`✓ 导入完成：新增 ${data.addedItems || 0} 条记录，${data.addedCats || 0} 个分类`)
    } catch (err) {
      showToast(`导入失败：${err.message}`)
    }
  }

  // ==========================================================================
  // Event Delegation & Bindings
  // ==========================================================================

  $('newPrimaryBtn').addEventListener('click', () => {
    const defaultType = state.typeFilter !== 'all' ? state.typeFilter : 'credential'
    startNewItem(defaultType)
  })
  $('quickNewCredBtn').addEventListener('click', () => startNewItem('credential'))
  $('quickNewKvBtn').addEventListener('click', () => startNewItem('kv'))
  $('quickNewSnipBtn').addEventListener('click', () => startNewItem('snippet'))

  $('toggleSideBtn').addEventListener('click', () => {
    $('appShell').classList.toggle('sidebar-collapsed')
  })

  $('addCatBtn').addEventListener('click', () => openCatModal(null))
  $('clearTagsBtn').addEventListener('click', () => {
    state.selectedTags = []
    renderAll()
  })

  $('importBtn').addEventListener('click', performImport)
  $('exportBtn').addEventListener('click', openExportModal)

  $('searchInput').addEventListener('input', (e) => {
    state.query = e.target.value
    renderEntryList()
    if (!state.editing) renderDetailPane()
  })
  $('clearSearchBtn').addEventListener('click', () => {
    state.query = ''
    $('searchInput').value = ''
    renderEntryList()
    if (!state.editing) renderDetailPane()
    $('searchInput').focus()
  })

  $('sortSelect').addEventListener('change', (e) => {
    state.sort = e.target.value
    renderEntryList()
  })

  $('privacyToggleBtn').addEventListener('click', () => {
    state.privacyMask = !state.privacyMask
    if (state.privacyMask) state.revealedKeys.clear()
    renderEntryList()
    if (!state.editing) renderDetailPane()
    showToast(state.privacyMask ? '🔒 已开启全局隐私遮罩' : '👁 已关闭全局隐私遮罩')
  })

  // Sidebar navigation clicks
  $('navViews').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-view]')
    if (!btn) return
    state.view = btn.dataset.view
    state.typeFilter = 'all'
    state.categoryId = null
    renderAll()
  })

  $('navTypes').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-type]')
    if (!btn) return
    const next = btn.dataset.type
    state.typeFilter = state.typeFilter === next ? 'all' : next
    renderAll()
  })

  $('navCategories').addEventListener('click', (e) => {
    const editBtn = e.target.closest('[data-edit-cat]')
    if (editBtn) {
      e.stopPropagation()
      openCatModal(editBtn.dataset.editCat)
      return
    }
    const row = e.target.closest('[data-cat]')
    if (!row) return
    const cid = row.dataset.cat
    state.categoryId = state.categoryId === cid ? null : cid
    renderAll()
  })

  $('navTags').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-tag]')
    if (!chip) return
    const tag = chip.dataset.tag
    const idx = state.selectedTags.findIndex((t) => t.toLowerCase() === tag.toLowerCase())
    if (idx !== -1) state.selectedTags.splice(idx, 1)
    else state.selectedTags.push(tag)
    renderAll()
  })

  $('activeFilterStrip').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-filter-act]')
    if (!btn) return
    const act = btn.dataset.filterAct
    if (act === 'clear-type') state.typeFilter = 'all'
    else if (act === 'clear-cat') state.categoryId = null
    else if (act === 'remove-tag') {
      const val = btn.dataset.filterVal.toLowerCase()
      state.selectedTags = state.selectedTags.filter((t) => t.toLowerCase() !== val)
    }
    renderAll()
  })

  // Middle Entry List clicks
  $('entryList').addEventListener('click', async (e) => {
    if (e.target.closest('#emptyCreateBtn')) {
      startNewItem(state.typeFilter !== 'all' ? state.typeFilter : 'credential')
      return
    }

    const pinBtn = e.target.closest('[data-pin-id]')
    if (pinBtn) {
      e.stopPropagation()
      try {
        const data = await rpc('toggle_pin', { id: pinBtn.dataset.pinId })
        applyStoreData(data)
        renderAll()
      } catch (err) {
        showToast(err.message)
      }
      return
    }

    const qcopy = e.target.closest('[data-qcopy]')
    if (qcopy) {
      e.stopPropagation()
      const item = state.items.find((i) => i.id === qcopy.dataset.id)
      if (!item) return
      const kind = qcopy.dataset.qcopy
      if (kind === 'username') await copyWithTrack(item.credential?.username, '账号', item.id)
      else if (kind === 'password') await copyWithTrack(item.credential?.password, '密码', item.id)
      else if (kind === 'snippet') await copyWithTrack(item.snippet?.content, '文本内容', item.id)
      else if (kind === 'kv_env') {
        const allEnv = (item.blocks || [])
          .map((b) => `# ${b.title}\n${formatBlockAs(b, 'env')}`)
          .join('\n\n')
        await copyWithTrack(allEnv, ' .env 配置', item.id)
      }
      return
    }

    const card = e.target.closest('[data-select-id]')
    if (card) {
      if (state.editing) {
        state.editing = false
        state.draft = null
      }
      state.selectedId = card.dataset.selectId
      state.revealedKeys.clear()
      renderEntryList()
      renderDetailPane()
    }
  })

  // Right Detail / Editor clicks & inputs
  $('detailPane').addEventListener('click', async (e) => {
    const emptyNew = e.target.closest('[data-empty-new]')
    if (emptyNew) {
      startNewItem(emptyNew.dataset.emptyNew)
      return
    }

    // ---- Editor Events ----
    if (state.editing && state.draft) {
      if (e.target.closest('#edCancelBtn')) {
        state.editing = false
        state.draft = null
        renderDetailPane()
        return
      }
      if (e.target.closest('#edSaveBtn')) {
        await saveDraft()
        return
      }
      if (e.target.closest('#edGenPwdBtn')) {
        const pwd = generateStrongPassword(16)
        state.draft.credential.password = pwd
        if ($('edCredPass')) $('edCredPass').value = pwd
        showToast('⚡ 已生成 16 位强密码')
        return
      }
      const edTypeBtn = e.target.closest('[data-ed-type]')
      if (edTypeBtn) {
        syncDraftFromDom()
        state.draft.type = edTypeBtn.dataset.edType
        if (state.draft.type === 'kv' && state.draft.blocks.length === 0) {
          state.draft.blocks.push({
            id: genTempId('blk'),
            title: '默认配置块',
            rows: [
              { id: genTempId('row'), key: '', value: '', note: '', secret: false },
              { id: genTempId('row'), key: '', value: '', note: '', secret: false }
            ]
          })
        }
        renderDetailPane()
        return
      }
      const rmTagBtn = e.target.closest('[data-ed-rm-tag]')
      if (rmTagBtn) {
        syncDraftFromDom()
        state.draft.tags.splice(Number(rmTagBtn.dataset.edRmTag), 1)
        renderDetailPane()
        return
      }
      const addSugTag = e.target.closest('[data-ed-add-tag]')
      if (addSugTag) {
        syncDraftFromDom()
        addDraftTag(addSugTag.dataset.edAddTag)
        renderDetailPane()
        return
      }
      if (e.target.closest('#edAddBlockBtn')) {
        syncDraftFromDom()
        state.draft.blocks.push({
          id: genTempId('blk'),
          title: `配置块 ${state.draft.blocks.length + 1}`,
          rows: [{ id: genTempId('row'), key: '', value: '', note: '', secret: false }]
        })
        renderDetailPane()
        return
      }
      const blkAddRow = e.target.closest('[data-blk-add-row]')
      if (blkAddRow) {
        syncDraftFromDom()
        const bIdx = Number(blkAddRow.dataset.blkAddRow)
        state.draft.blocks[bIdx]?.rows.push({
          id: genTempId('row'),
          key: '',
          value: '',
          note: '',
          secret: false
        })
        renderDetailPane()
        return
      }
      const blkParse = e.target.closest('[data-blk-parse]')
      if (blkParse) {
        openParseModal(Number(blkParse.dataset.blkParse))
        return
      }
      const blkUp = e.target.closest('[data-blk-up]')
      if (blkUp) {
        syncDraftFromDom()
        const i = Number(blkUp.dataset.blkUp)
        if (i > 0) {
          const arr = state.draft.blocks
          ;[arr[i - 1], arr[i]] = [arr[i], arr[i - 1]]
          renderDetailPane()
        }
        return
      }
      const blkDown = e.target.closest('[data-blk-down]')
      if (blkDown) {
        syncDraftFromDom()
        const i = Number(blkDown.dataset.blkDown)
        if (i < state.draft.blocks.length - 1) {
          const arr = state.draft.blocks
          ;[arr[i], arr[i + 1]] = [arr[i + 1], arr[i]]
          renderDetailPane()
        }
        return
      }
      const blkDel = e.target.closest('[data-blk-del]')
      if (blkDel) {
        syncDraftFromDom()
        state.draft.blocks.splice(Number(blkDel.dataset.blkDel), 1)
        renderDetailPane()
        return
      }
      const kvSec = e.target.closest('[data-kv-secret]')
      if (kvSec) {
        syncDraftFromDom()
        const [bIdx, rIdx] = kvSec.dataset.kvSecret.split(':').map(Number)
        const row = state.draft.blocks[bIdx]?.rows[rIdx]
        if (row) {
          row.secret = !row.secret
          renderDetailPane()
        }
        return
      }
      const kvDel = e.target.closest('[data-kv-del]')
      if (kvDel) {
        syncDraftFromDom()
        const [bIdx, rIdx] = kvDel.dataset.kvDel.split(':').map(Number)
        state.draft.blocks[bIdx]?.rows.splice(rIdx, 1)
        renderDetailPane()
        return
      }
      return
    }

    // ---- View Mode Events ----
    const item = state.items.find((i) => i.id === state.selectedId)
    if (!item) return

    const actBtn = e.target.closest('[data-act]')
    if (actBtn) {
      const act = actBtn.dataset.act
      if (act === 'edit') {
        startEditCurrent()
      } else if (act === 'pin') {
        const data = await rpc('toggle_pin', { id: item.id })
        applyStoreData(data)
        renderAll()
      } else if (act === 'duplicate') {
        const data = await rpc('duplicate_item', { id: item.id })
        applyStoreData(data)
        if (data.item?.id) state.selectedId = data.item.id
        renderAll()
        showToast('✓ 已克隆副本')
      } else if (act === 'delete') {
        if (!window.confirm(`确定要删除「${item.title}」吗？此操作无法撤销。`)) return
        const data = await rpc('delete_item', { id: item.id })
        applyStoreData(data)
        renderAll()
        showToast('已删除条目')
      }
      return
    }

    const openUrl = e.target.closest('[data-open-url]')
    if (openUrl) {
      e.preventDefault()
      const rawUrl = openUrl.dataset.openUrl
      const finalUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`
      tb.openExternal(finalUrl).catch((err) => showToast(err.message))
      return
    }

    const revealBtn = e.target.closest('[data-reveal-key]')
    if (revealBtn) {
      const k = revealBtn.dataset.revealKey
      if (state.revealedKeys.has(k)) state.revealedKeys.delete(k)
      else state.revealedKeys.add(k)
      renderDetailPane()
      return
    }

    const copyEl = e.target.closest('[data-copy-val]')
    if (copyEl) {
      await copyWithTrack(copyEl.dataset.copyVal, copyEl.dataset.copyLbl || '内容', item.id)
      return
    }

    if (e.target.closest('[data-copy-cred-both]')) {
      const text = `账号: ${item.credential?.username || ''}\n密码: ${item.credential?.password || ''}${item.credential?.url ? `\n地址: ${item.credential.url}` : ''}`
      await copyWithTrack(text, '账号与密码', item.id)
      return
    }

    if (e.target.closest('[data-copy-snippet]')) {
      await copyWithTrack(item.snippet?.content || '', '全文', item.id)
      return
    }

    if (e.target.closest('[data-toggle-mono]')) {
      state.snippetMono = !state.snippetMono
      renderDetailPane()
      return
    }

    if (e.target.closest('[data-toggle-linemode]')) {
      state.snippetLineMode = !state.snippetLineMode
      renderDetailPane()
      return
    }

    const copyBlockBtn = e.target.closest('[data-copy-block]')
    if (copyBlockBtn) {
      const bIdx = Number(copyBlockBtn.dataset.copyBlock)
      const fmt = copyBlockBtn.dataset.fmt
      const block = item.blocks?.[bIdx]
      if (!block) return
      const out = formatBlockAs(block, fmt)
      await copyWithTrack(out, ` ${fmt.toUpperCase()} 格式`, item.id)
      return
    }

    const clickTag = e.target.closest('[data-click-tag]')
    if (clickTag) {
      const tag = clickTag.dataset.clickTag
      if (!state.selectedTags.some((t) => t.toLowerCase() === tag.toLowerCase())) {
        state.selectedTags.push(tag)
        renderAll()
      }
    }
  })

  // Live sync KV inputs in draft without re-rendering
  $('detailPane').addEventListener('input', (e) => {
    if (!state.editing || !state.draft) return
    const target = e.target
    if (target.dataset.blkTitle !== undefined) {
      const bIdx = Number(target.dataset.blkTitle)
      if (state.draft.blocks[bIdx]) state.draft.blocks[bIdx].title = target.value
      return
    }
    if (target.dataset.kvField) {
      const bIdx = Number(target.dataset.bidx)
      const rIdx = Number(target.dataset.ridx)
      const row = state.draft.blocks[bIdx]?.rows[rIdx]
      if (row) row[target.dataset.kvField] = target.value
    }
  })

  // Tag input Enter / Comma & KV row Enter-to-add
  $('detailPane').addEventListener('keydown', (e) => {
    if (!state.editing || !state.draft) return
    if (e.target.id === 'edTagInput') {
      if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
        e.preventDefault()
        const val = e.target.value.trim()
        if (val) {
          syncDraftFromDom()
          addDraftTag(val)
          renderDetailPane()
          setTimeout(() => $('edTagInput')?.focus(), 10)
        }
      } else if (e.key === 'Backspace' && !e.target.value && state.draft.tags.length > 0) {
        syncDraftFromDom()
        state.draft.tags.pop()
        renderDetailPane()
        setTimeout(() => $('edTagInput')?.focus(), 10)
      }
      return
    }
    if (e.key === 'Enter' && e.target.dataset.kvField) {
      const bIdx = Number(e.target.dataset.bidx)
      const rIdx = Number(e.target.dataset.ridx)
      const blk = state.draft.blocks[bIdx]
      if (blk && rIdx === blk.rows.length - 1) {
        e.preventDefault()
        syncDraftFromDom()
        blk.rows.push({ id: genTempId('row'), key: '', value: '', note: '', secret: false })
        renderDetailPane()
        setTimeout(() => {
          const nextKey = $('detailPane').querySelector(
            `[data-kv-field="key"][data-bidx="${bIdx}"][data-ridx="${blk.rows.length - 1}"]`
          )
          nextKey?.focus()
        }, 10)
      }
    }
  })

  // Category Modal
  $('catColorPicker').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pick-color]')
    if (!btn) return
    state.pickedCatColor = btn.dataset.pickColor
    renderColorPicker()
  })
  $('catCancelBtn').addEventListener('click', closeCatModal)
  $('catModal').addEventListener('click', (e) => {
    if (e.target === $('catModal')) closeCatModal()
  })
  $('catSaveBtn').addEventListener('click', async () => {
    const name = $('catNameInput').value.trim()
    if (!name) {
      showToast('请输入分类名称')
      return
    }
    try {
      const data = await rpc('upsert_category', {
        category: { id: state.editingCatId || undefined, name, color: state.pickedCatColor }
      })
      applyStoreData(data)
      closeCatModal()
      renderAll()
      showToast('✓ 分类已保存')
    } catch (err) {
      showToast(err.message)
    }
  })
  $('catDeleteBtn').addEventListener('click', async () => {
    if (!state.editingCatId) return
    if (!window.confirm('删除该分类后，其下条目将移至「未分类」且不会丢失。确定删除吗？')) return
    try {
      const data = await rpc('delete_category', { id: state.editingCatId })
      if (state.categoryId === state.editingCatId) state.categoryId = null
      applyStoreData(data)
      closeCatModal()
      renderAll()
      showToast('已删除分类')
    } catch (err) {
      showToast(err.message)
    }
  })

  // Parse Modal
  $('parseCancelBtn').addEventListener('click', closeParseModal)
  $('parseModal').addEventListener('click', (e) => {
    if (e.target === $('parseModal')) closeParseModal()
  })
  $('parseApplyBtn').addEventListener('click', () => {
    if (!state.editing || !state.draft) return
    const parsed = parseBulkKvText($('parseTextarea').value, $('parseAutoSecret').checked)
    if (parsed.length === 0) {
      showToast('未能解析出有效的 Key-Value 行')
      return
    }
    const blk = state.draft.blocks[state.parseTargetBlockIdx]
    if (!blk) return
    // Drop pure empty placeholder rows first
    blk.rows = blk.rows.filter((r) => r.key.trim() || r.value.trim() || r.note.trim())
    blk.rows.push(...parsed)
    closeParseModal()
    renderDetailPane()
    showToast(`✓ 已解析并添加 ${parsed.length} 行配置`)
  })

  // Export Modal
  $('exportCancelBtn').addEventListener('click', closeExportModal)
  $('exportModal').addEventListener('click', (e) => {
    if (e.target === $('exportModal')) closeExportModal()
  })
  $('exportFullBtn').addEventListener('click', () => performExport(false))
  $('exportMaskedBtn').addEventListener('click', () => performExport(true))

  // Global Keyboard Shortcuts
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      $('searchInput').focus()
      $('searchInput').select()
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && state.editing) {
      e.preventDefault()
      saveDraft()
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n' && !state.editing) {
      e.preventDefault()
      startNewItem(state.typeFilter !== 'all' ? state.typeFilter : 'credential')
      return
    }
    if (e.key === 'Escape') {
      if ($('catModal').classList.contains('open')) return closeCatModal()
      if ($('parseModal').classList.contains('open')) return closeParseModal()
      if ($('exportModal').classList.contains('open')) return closeExportModal()
      if (state.editing) {
        state.editing = false
        state.draft = null
        renderDetailPane()
      }
    }
  })

  // ToolBox Host Hooks
  if (tb?.onAction) {
    tb.onAction((actionId) => {
      if (actionId === 'quick-search') {
        $('searchInput').focus()
        $('searchInput').select()
      } else if (actionId === 'new-credential') {
        startNewItem('credential')
      } else if (actionId === 'new-kv') {
        startNewItem('kv')
      }
    })
  }
  if (tb?.onMcpDataChanged) {
    tb.onMcpDataChanged(() => loadAll(true))
  }

  loadAll()
})()
