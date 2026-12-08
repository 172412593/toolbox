const $ = (id) => document.getElementById(id)

const GROUP_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#06b6d4']

const AUTO_TYPES = [
  { id: 'image', label: '图片', icon: '🖼' },
  { id: 'document', label: '文档', icon: '📄' },
  { id: 'archive', label: '压缩包', icon: '📦' },
  { id: 'code', label: '代码与文本', icon: '📝' },
  { id: 'media', label: '音视频', icon: '🎬' },
  { id: 'folder', label: '文件夹', icon: '📁' },
  { id: 'other', label: '其他', icon: '📎' }
]

const UI_PREFS_KEY = 'tb_file_hub_ui_v1'
function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem(UI_PREFS_KEY) || '{}')
  } catch {
    return {}
  }
}
function savePrefs(patch) {
  try {
    localStorage.setItem(UI_PREFS_KEY, JSON.stringify({ ...loadPrefs(), ...patch }))
  } catch {
    // ignore
  }
}

const prefs = loadPrefs()

const state = {
  groups: [],
  items: [],
  stats: { totalCount: 0, missingCount: 0, pinnedCount: 0, totalBytes: 0 },
  filter: { kind: 'all', value: '' }, // kind: 'all' | 'pinned' | 'recent' | 'missing' | 'group' | 'type'
  search: '',
  sort: prefs.sort || 'added',
  viewMode: prefs.viewMode === 'list' ? 'list' : 'grid',
  selectMode: false,
  selectedIds: new Set(),
  activeId: null,
  previewCache: new Map(), // path -> preview data
  editingGroupId: null,
  modalColor: GROUP_COLORS[0],
  confirmAction: null,
  busy: false
}

let toastTimer = null
function showToast(msg) {
  const el = $('toast')
  el.textContent = msg
  el.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => el.classList.remove('show'), 2300)
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function fmtSize(bytes, isDir, childCount) {
  if (isDir) return childCount != null ? `${childCount} 项` : '文件夹'
  if (!bytes) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function fmtTime(ms) {
  if (!ms) return '-'
  try {
    return new Date(ms).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    })
  } catch {
    return '-'
  }
}

function getExtLabel(item) {
  if (item.isDir) return 'DIR'
  if (item.ext) return item.ext.toUpperCase().slice(0, 6)
  return 'FILE'
}

function getGroupById(id) {
  return state.groups.find((g) => g.id === id) || null
}

function getActiveGroupForAdd() {
  return state.filter.kind === 'group' ? state.filter.value : ''
}

async function runBackend(payload) {
  const res = await window.toolboxPlugin.runScript(payload)
  if (!res.ok) {
    throw new Error(res.error || res.stderr || '操作失败')
  }
  return res.result || {}
}

function applyBackendState(data) {
  if (Array.isArray(data.groups)) state.groups = data.groups
  if (Array.isArray(data.items)) state.items = data.items
  if (data.stats) state.stats = data.stats

  const validIds = new Set(state.items.map((i) => i.id))
  for (const id of Array.from(state.selectedIds)) {
    if (!validIds.has(id)) state.selectedIds.delete(id)
  }
  if (state.activeId && !validIds.has(state.activeId)) {
    state.activeId = null
  }
  renderAll()
}

async function refreshList(silent = true) {
  try {
    const data = await runBackend({ action: 'list' })
    applyBackendState(data)
    if (!silent) showToast('已刷新原文件状态')
  } catch (err) {
    showToast(`加载失败: ${err.message}`)
  }
}

async function addPathsToHub(paths) {
  if (!paths || paths.length === 0) return
  try {
    const data = await runBackend({
      action: 'add_paths',
      paths,
      groupId: getActiveGroupForAdd()
    })
    applyBackendState(data)
    if (data.addedCount > 0 && data.duplicateCount > 0) {
      showToast(`已暂存 ${data.addedCount} 项引用（${data.duplicateCount} 项已在列表中，已置前）`)
    } else if (data.addedCount > 0) {
      showToast(`已暂存 ${data.addedCount} 项文件引用（零拷贝）`)
    } else if (data.duplicateCount > 0) {
      showToast(`${data.duplicateCount} 项文件已在列表中，已移到最前`)
    }
  } catch (err) {
    showToast(`添加失败: ${err.message}`)
  }
}

function getFilteredItems() {
  let list = state.items.slice()
  const { kind, value } = state.filter

  if (kind === 'pinned') {
    list = list.filter((i) => i.pinned)
  } else if (kind === 'recent') {
    list = list.filter((i) => (i.useCount || 0) > 0)
  } else if (kind === 'missing') {
    list = list.filter((i) => !i.exists)
  } else if (kind === 'group') {
    list = list.filter((i) => i.groupId === value)
  } else if (kind === 'type') {
    list = list.filter((i) => i.autoType === value)
  }

  const q = state.search.trim().toLowerCase()
  if (q) {
    list = list.filter((i) => {
      const grp = getGroupById(i.groupId)?.name || ''
      return [i.name, i.alias || '', i.path, i.note || '', i.ext || '', grp]
        .join(' ')
        .toLowerCase()
        .includes(q)
    })
  }

  list.sort((a, b) => {
    if (a.pinned !== b.pinned && state.filter.kind !== 'recent') {
      return a.pinned ? -1 : 1
    }
    if (state.sort === 'used') {
      return (b.lastUsedAt || 0) - (a.lastUsedAt || 0) || (b.useCount || 0) - (a.useCount || 0)
    }
    if (state.sort === 'name') {
      return a.name.localeCompare(b.name, 'zh-CN')
    }
    if (state.sort === 'size') {
      return (b.sizeBytes || 0) - (a.sizeBytes || 0)
    }
    return (b.addedAt || 0) - (a.addedAt || 0)
  })

  return list
}

function triggerNativeDragOut(items) {
  const validItems = items.filter((i) => i && i.exists)
  if (validItems.length === 0) {
    showToast('原文件已失效，无法拖出')
    return
  }
  const paths = validItems.map((i) => i.path)
  const ids = validItems.map((i) => i.id)

  if (typeof window.toolboxPlugin.startDrag === 'function') {
    window.toolboxPlugin.startDrag(paths)
    void runBackend({ action: 'record_use', ids })
      .then(applyBackendState)
      .catch(() => undefined)
  } else {
    // Graceful fallback on older ToolBox hosts without startDrag
    void copyItemsToClipboard(validItems, true)
  }
}

async function copyItemsToClipboard(items, fromDragFallback = false) {
  const valid = items.filter((i) => i && i.exists)
  if (valid.length === 0) {
    showToast('原文件已失效，无法复制')
    return
  }
  try {
    const data = await runBackend({
      action: 'copy_files_clipboard',
      paths: valid.map((i) => i.path),
      ids: valid.map((i) => i.id)
    })
    applyBackendState(data)
    showToast(
      fromDragFallback
        ? `已复制 ${data.copiedCount} 个文件到剪贴板，直接 Ctrl+V 粘贴发送（升级 ToolBox 后支持直接拖出）`
        : `已复制 ${data.copiedCount} 个文件到剪贴板，去微信/文件夹直接 Ctrl+V 粘贴`
    )
  } catch (err) {
    showToast(`复制文件失败: ${err.message}`)
  }
}

async function packItemsToZip(items) {
  const valid = items.filter((i) => i && i.exists)
  if (valid.length === 0) {
    showToast('没有有效的原文件可打包')
    return
  }
  showToast(`正在打包 ${valid.length} 项为 ZIP...`)
  try {
    const res = await runBackend({
      action: 'pack_zip',
      paths: valid.map((i) => i.path)
    })
    if (res.outputPath) {
      showToast(`已打包至桌面 (${fmtSize(res.sizeBytes, false)})`)
      await window.toolboxPlugin.showInFolder(res.outputPath)
    }
  } catch (err) {
    showToast(`打包失败: ${err.message}`)
  }
}

async function handlePasteClipboardImage() {
  try {
    const dataUrl = await window.toolboxPlugin.readClipboardImage?.()
    if (!dataUrl) {
      showToast('剪贴板中没有图片，可直接拖入文件或按 Ctrl+V 粘贴截图/文本')
      return
    }
    const data = await runBackend({
      action: 'add_clipboard_image',
      dataUrl,
      groupId: getActiveGroupForAdd()
    })
    applyBackendState(data)
    if (data.createdId) selectActiveItem(data.createdId)
    showToast('已将剪贴板截图存入中转站，可直接拖出发送')
  } catch (err) {
    showToast(`粘贴截图失败: ${err.message}`)
  }
}

function openConfirm(title, desc, onOk) {
  $('confirmTitle').textContent = title
  $('confirmDesc').textContent = desc
  state.confirmAction = onOk
  $('confirmModal').classList.add('open')
}

function removeItemIds(ids) {
  const targets = state.items.filter((i) => ids.includes(i.id))
  if (targets.length === 0) return
  const hasManaged = targets.some((i) => i.managedClip)
  const desc = hasManaged
    ? `确定从中转站移出选中的 ${targets.length} 项吗？引用文件的硬盘原文件绝不会被删除（仅清理插件自身生成的临时截图/便签）。`
    : `确定从中转站移出选中的 ${targets.length} 项引用吗？此操作仅移出记录，绝不会删除你电脑上的原文件。`

  openConfirm('移出中转站引用', desc, async () => {
    const data = await runBackend({ action: 'remove_items', ids })
    applyBackendState(data)
    showToast(`已移出 ${data.removedCount} 项引用（原文件安全保留）`)
  })
}

async function selectActiveItem(id) {
  state.activeId = id
  renderAll()
  const item = state.items.find((i) => i.id === id)
  if (!item || !item.exists) return
  if (item.autoType === 'code' || item.isDir) {
    if (!state.previewCache.has(item.path)) {
      try {
        const preview = await runBackend({ action: 'preview_text', filePath: item.path })
        state.previewCache.set(item.path, preview)
        if (state.activeId === id) renderInspector()
      } catch {
        // ignore preview error
      }
    }
  }
}

/* ============================================================================
   Rendering
   ============================================================================ */
function renderSidebar() {
  const coreItems = [
    { kind: 'all', label: '全部文件', icon: '◫', count: state.stats.totalCount },
    { kind: 'pinned', label: '已置顶常用', icon: '★', count: state.stats.pinnedCount },
    {
      kind: 'recent',
      label: '最近使用',
      icon: '◷',
      count: state.items.filter((i) => (i.useCount || 0) > 0).length
    }
  ]
  if (state.stats.missingCount > 0) {
    coreItems.push({
      kind: 'missing',
      label: '原文件失效',
      icon: '⚠',
      count: state.stats.missingCount,
      warn: true
    })
  }

  $('navCore').innerHTML = coreItems
    .map((c) => {
      const active = state.filter.kind === c.kind
      return `<button class="nav-item${active ? ' active' : ''}${c.warn ? ' warn' : ''}" data-nav-kind="${c.kind}">
        <span class="nav-icon">${c.icon}</span>
        <span class="nav-label">${c.label}</span>
        <span class="nav-count">${c.count}</span>
      </button>`
    })
    .join('')

  $('navCore').querySelectorAll('[data-nav-kind]').forEach((btn) => {
    btn.onclick = () => {
      state.filter = { kind: btn.dataset.navKind, value: '' }
      renderAll()
    }
  })

  // Custom Groups
  $('navGroups').innerHTML =
    state.groups.length === 0
      ? '<div style="padding:4px 9px;font-size:11px;color:var(--tb-text-3);">点击右上角 ＋ 新建分类</div>'
      : state.groups
          .map((g) => {
            const active = state.filter.kind === 'group' && state.filter.value === g.id
            const count = state.items.filter((i) => i.groupId === g.id).length
            return `<div class="nav-item${active ? ' active' : ''}" data-nav-group="${esc(g.id)}">
              <span class="nav-dot" style="background:${esc(g.color)}"></span>
              <span class="nav-label">${esc(g.name)}</span>
              <span class="nav-count hide-on-hover">${count}</span>
              <span class="nav-group-ops">
                <button class="nav-mini-btn" data-edit-group="${esc(g.id)}" title="重命名">✎</button>
                <button class="nav-mini-btn danger" data-del-group="${esc(g.id)}" title="删除分类">×</button>
              </span>
            </div>`
          })
          .join('')

  $('navGroups').querySelectorAll('[data-nav-group]').forEach((el) => {
    el.onclick = (e) => {
      if (e.target.closest('button')) return
      state.filter = { kind: 'group', value: el.dataset.navGroup }
      renderAll()
    }
  })
  $('navGroups').querySelectorAll('[data-edit-group]').forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation()
      const grp = getGroupById(btn.dataset.editGroup)
      if (grp) openGroupModal(grp)
    }
  })
  $('navGroups').querySelectorAll('[data-del-group]').forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation()
      const grp = getGroupById(btn.dataset.delGroup)
      if (!grp) return
      openConfirm(
        `删除分类「${grp.name}」`,
        '仅删除此分组标签，该分组下的文件引用仍会保留在「全部文件」中。',
        async () => {
          const data = await runBackend({ action: 'delete_group', id: grp.id })
          if (state.filter.kind === 'group' && state.filter.value === grp.id) {
            state.filter = { kind: 'all', value: '' }
          }
          applyBackendState(data)
          showToast(`已删除分类「${grp.name}」`)
        }
      )
    }
  })

  // Auto Types
  $('navTypes').innerHTML = AUTO_TYPES.map((t) => {
    const active = state.filter.kind === 'type' && state.filter.value === t.id
    const count = state.items.filter((i) => i.autoType === t.id).length
    return `<button class="nav-item${active ? ' active' : ''}" data-nav-type="${t.id}">
      <span class="nav-icon">${t.icon}</span>
      <span class="nav-label">${t.label}</span>
      <span class="nav-count">${count}</span>
    </button>`
  }).join('')

  $('navTypes').querySelectorAll('[data-nav-type]').forEach((btn) => {
    btn.onclick = () => {
      state.filter = { kind: 'type', value: btn.dataset.navType }
      renderAll()
    }
  })

  $('sideStats').textContent = `${state.stats.totalCount} 项 · ${fmtSize(state.stats.totalBytes, false)}`
  $('clearMissingBtn').style.display = state.stats.missingCount > 0 ? 'inline-flex' : 'none'
  $('clearMissingBtn').textContent = `清理 ${state.stats.missingCount} 项失效`
}

function getViewTitle() {
  const { kind, value } = state.filter
  if (kind === 'all') return '全部文件'
  if (kind === 'pinned') return '已置顶常用'
  if (kind === 'recent') return '最近使用'
  if (kind === 'missing') return '原文件已失效'
  if (kind === 'group') return getGroupById(value)?.name || '自定义分类'
  if (kind === 'type') return AUTO_TYPES.find((t) => t.id === value)?.label || '文件分类'
  return '全部文件'
}

function renderBatchBar(filtered) {
  const count = state.selectedIds.size
  const bar = $('batchBar')
  bar.style.display = count > 0 ? 'flex' : 'none'
  if (count === 0) return

  $('batchCountText').textContent = `已选 ${count} 项`
  $('batchDragPill').textContent = `⠿ 拖出这 ${count} 个文件`

  const sel = $('batchMoveSelect')
  sel.innerHTML =
    '<option value="__none__">移动到分类...</option>' +
    '<option value="">设为未分组</option>' +
    state.groups.map((g) => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join('')

  const allChecked = filtered.length > 0 && filtered.every((i) => state.selectedIds.has(i.id))
  $('batchSelectAllBtn').textContent = allChecked ? '取消全选' : '全选当前'
}

function bindDragStartOnEl(el, item) {
  el.addEventListener('dragstart', (e) => {
    e.preventDefault()
    if (state.selectedIds.has(item.id) && state.selectedIds.size > 1) {
      const selectedItems = state.items.filter((i) => state.selectedIds.has(i.id))
      triggerNativeDragOut(selectedItems)
    } else {
      triggerNativeDragOut([item])
    }
  })
}

function renderStage() {
  const filtered = getFilteredItems()
  $('viewTitle').textContent = getViewTitle()
  $('viewCount').textContent = String(filtered.length)
  $('viewGridBtn').classList.toggle('active', state.viewMode === 'grid')
  $('viewListBtn').classList.toggle('active', state.viewMode === 'list')
  $('selectModeBtn').classList.toggle('btn-primary', state.selectMode)
  $('stage').classList.toggle('select-mode', state.selectMode)

  renderBatchBar(filtered)

  const stage = $('stage')
  if (filtered.length === 0) {
    const isEmptyAll = state.items.length === 0
    stage.innerHTML = `<div class="empty-zone">
      <div class="empty-icon">${isEmptyAll ? '🗂' : '🔍'}</div>
      <div class="empty-title">${isEmptyAll ? '把任意文件或文件夹拖到这里暂存' : '当前筛选条件下暂无文件'}</div>
      <div class="empty-sub">${
        isEmptyAll
          ? '只保存原文件本地路径引用，零额外硬盘占用。需要发送或使用时，按住文件卡片即可直接拖到微信、浏览器、桌面或任意软件中。'
          : '可以切换左侧分类、清空搜索词，或直接拖入新文件到当前分类。'
      }</div>
      <div class="empty-btns">
        <button id="emptyAddFiles" class="btn btn-primary btn-sm" type="button">+ 选择文件（可多选）</button>
        <button id="emptyAddFolder" class="btn btn-sm" type="button">+ 选择文件夹</button>
        <button id="emptyPasteImg" class="btn btn-sm" type="button">粘贴剪贴板截图</button>
        <button id="emptyAddNote" class="btn btn-sm" type="button">+ 文本便签</button>
      </div>
    </div>`
    $('emptyAddFiles').onclick = handlePickFiles
    $('emptyAddFolder').onclick = handlePickFolders
    $('emptyPasteImg').onclick = handlePasteClipboardImage
    $('emptyAddNote').onclick = openNoteModal
    return
  }

  if (state.viewMode === 'grid') {
    stage.innerHTML = `<div class="cards-grid">${filtered
      .map((item) => {
        const grp = getGroupById(item.groupId)
        const checked = state.selectedIds.has(item.id)
        const active = state.activeId === item.id
        const thumbHtml =
          item.autoType === 'image' && item.exists
            ? `<img src="${esc(window.toolboxPlugin.getMediaUrl(item.path))}" alt="${esc(item.name)}" loading="lazy" />`
            : `<span class="ext-badge type-${item.autoType}">${esc(getExtLabel(item))}</span>`

        return `<div class="file-card${checked ? ' checked' : ''}${active ? ' active' : ''}${!item.exists ? ' missing' : ''}" data-item-id="${esc(item.id)}" draggable="true">
          <div class="card-thumb">
            ${thumbHtml}
            <button class="card-check" data-act="check" type="button" title="勾选">✓</button>
            <div class="card-top-right">
              ${item.exists ? '<span class="drag-tag">⠿ 按住拖出</span>' : ''}
              <button class="pin-btn${item.pinned ? ' pinned' : ''}" data-act="pin" type="button" title="${item.pinned ? '取消置顶' : '置顶常用'}">★</button>
            </div>
            ${!item.exists ? '<span class="missing-ribbon">原文件已失效</span>' : ''}
          </div>
          <div class="card-body">
            <div class="card-title" title="${esc(item.path)}">${esc(item.alias || item.name)}</div>
            <div class="card-meta">
              <span>${esc(fmtSize(item.sizeBytes, item.isDir, item.childCount))}</span>
              ${grp ? `<span class="group-chip"><span class="nav-dot" style="background:${esc(grp.color)}"></span>${esc(grp.name)}</span>` : ''}
            </div>
            ${item.note ? `<div class="card-note" title="${esc(item.note)}">${esc(item.note)}</div>` : ''}
          </div>
          <div class="card-foot">
            <button class="btn btn-xs" data-act="copy" type="button" title="复制文件到剪贴板，去微信直接 Ctrl+V 发送"${!item.exists ? ' disabled' : ''}>复制文件</button>
            <div class="card-foot-group">
              <button class="btn btn-ghost btn-xs" data-act="open" type="button" title="用默认程序打开"${!item.exists ? ' disabled' : ''}>打开</button>
              <button class="btn btn-ghost btn-xs" data-act="reveal" type="button" title="在资源管理器中定位"${!item.exists ? ' disabled' : ''}>定位</button>
              <button class="btn btn-ghost btn-xs" data-act="remove" type="button" title="移出中转站（不删原文件）">×</button>
            </div>
          </div>
        </div>`
      })
      .join('')}</div>`
  } else {
    stage.innerHTML = `<div class="list-table">${filtered
      .map((item) => {
        const grp = getGroupById(item.groupId)
        const checked = state.selectedIds.has(item.id)
        const active = state.activeId === item.id
        const thumbHtml =
          item.autoType === 'image' && item.exists
            ? `<img src="${esc(window.toolboxPlugin.getMediaUrl(item.path))}" alt="" loading="lazy" />`
            : esc(getExtLabel(item))

        return `<div class="list-row${checked ? ' checked' : ''}${active ? ' active' : ''}${!item.exists ? ' missing' : ''}" data-item-id="${esc(item.id)}" draggable="true">
          <button class="list-check" data-act="check" type="button">✓</button>
          <span style="color:var(--tb-text-3);font-size:12px;flex-shrink:0;" title="按住整行即可拖出到其他软件">⠿</span>
          <div class="list-thumb">${thumbHtml}</div>
          <div class="list-main">
            <div class="list-name-row">
              ${item.pinned ? '<span style="color:#f59e0b;font-size:11px;">★</span>' : ''}
              <span class="list-name" title="${esc(item.path)}">${esc(item.alias || item.name)}</span>
              ${grp ? `<span class="group-chip"><span class="nav-dot" style="background:${esc(grp.color)}"></span>${esc(grp.name)}</span>` : ''}
              ${!item.exists ? '<span style="color:#f59e0b;font-size:10.5px;font-weight:600;">已失效</span>' : ''}
            </div>
            <div class="list-path">${esc(item.note ? `${item.note} · ${item.dirName}` : item.path)}</div>
          </div>
          <span class="list-size">${esc(fmtSize(item.sizeBytes, item.isDir, item.childCount))}</span>
          <div class="list-ops">
            <button class="btn btn-xs" data-act="copy" type="button"${!item.exists ? ' disabled' : ''}>复制文件</button>
            <button class="btn btn-ghost btn-xs" data-act="open" type="button"${!item.exists ? ' disabled' : ''}>打开</button>
            <button class="btn btn-ghost btn-xs" data-act="reveal" type="button"${!item.exists ? ' disabled' : ''}>定位</button>
            <button class="btn btn-ghost btn-xs" data-act="pin" type="button" title="置顶">${item.pinned ? '★' : '☆'}</button>
            <button class="btn btn-ghost btn-xs" data-act="remove" type="button" title="移出引用">×</button>
          </div>
        </div>`
      })
      .join('')}</div>`
  }

  // Bind card/row interactions
  stage.querySelectorAll('[data-item-id]').forEach((el) => {
    const id = el.dataset.itemId
    const item = state.items.find((i) => i.id === id)
    if (!item) return

    bindDragStartOnEl(el, item)

    el.onclick = (e) => {
      const actBtn = e.target.closest('[data-act]')
      if (actBtn) {
        e.stopPropagation()
        const act = actBtn.dataset.act
        if (act === 'check') {
          if (state.selectedIds.has(id)) state.selectedIds.delete(id)
          else state.selectedIds.add(id)
          renderStage()
        } else if (act === 'pin') {
          void runBackend({ action: 'update_item', id, pinned: !item.pinned }).then(applyBackendState)
        } else if (act === 'copy') {
          void copyItemsToClipboard([item])
        } else if (act === 'open') {
          void window.toolboxPlugin.openPath(item.path)
          void runBackend({ action: 'record_use', ids: [id] }).then(applyBackendState)
        } else if (act === 'reveal') {
          void window.toolboxPlugin.showInFolder(item.path)
        } else if (act === 'remove') {
          removeItemIds([id])
        }
        return
      }

      if (state.selectMode || e.ctrlKey || e.metaKey) {
        if (state.selectedIds.has(id)) state.selectedIds.delete(id)
        else state.selectedIds.add(id)
        renderStage()
        return
      }

      void selectActiveItem(id)
    }

    el.ondblclick = (e) => {
      if (e.target.closest('[data-act]')) return
      if (item.exists) {
        void window.toolboxPlugin.openPath(item.path)
        void runBackend({ action: 'record_use', ids: [id] }).then(applyBackendState)
      }
    }
  })
}

function renderInspector() {
  const panel = $('inspector')
  const item = state.activeId ? state.items.find((i) => i.id === state.activeId) : null
  if (!item) {
    panel.classList.add('hidden')
    return
  }
  panel.classList.remove('hidden')

  let previewHtml = ''
  if (!item.exists) {
    previewHtml = `<div style="padding:18px;text-align:center;font-size:12px;color:#f59e0b;">原文件在磁盘上已被移动或删除</div>`
  } else if (item.autoType === 'image') {
    previewHtml = `<img src="${esc(window.toolboxPlugin.getMediaUrl(item.path))}" alt="${esc(item.name)}" />`
  } else if (item.autoType === 'media') {
    const isAudio = ['mp3', 'wav', 'flac', 'm4a', 'ogg', 'aac', 'wma'].includes(item.ext)
    const url = esc(window.toolboxPlugin.getMediaUrl(item.path))
    previewHtml = isAudio
      ? `<audio controls src="${url}"></audio>`
      : `<video controls src="${url}"></video>`
  } else if (item.isDir) {
    const cached = state.previewCache.get(item.path)
    if (cached?.entries) {
      previewHtml = `<div class="insp-dir-list">
        <div style="color:var(--tb-text-3);margin-bottom:4px;">目录内容（共 ${cached.totalEntries} 项）</div>
        ${cached.entries.map((e) => `<div>${e.isDir ? '📁' : '📄'} ${esc(e.name)}</div>`).join('')}
      </div>`
    } else {
      previewHtml = `<div style="padding:16px;text-align:center;font-size:12px;color:var(--tb-text-3);">正在读取目录结构...</div>`
    }
  } else if (item.autoType === 'code') {
    const cached = state.previewCache.get(item.path)
    if (cached && !cached.binary && typeof cached.content === 'string') {
      previewHtml = `<div>
        <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 10px;border-bottom:1px solid var(--tb-border);font-size:11px;color:var(--tb-text-3);">
          <span>文本预览${cached.truncated ? '（前 64 KB）' : ''}</span>
          <button id="inspCopyTextBtn" class="btn btn-xs" type="button">复制文本</button>
        </div>
        <pre class="insp-code-pre">${esc(cached.content)}</pre>
      </div>`
    } else if (cached?.binary) {
      previewHtml = `<div style="padding:16px;text-align:center;font-size:12px;color:var(--tb-text-3);">二进制文件，不支持文本预览</div>`
    } else {
      previewHtml = `<div style="padding:16px;text-align:center;font-size:12px;color:var(--tb-text-3);">正在加载预览...</div>`
    }
  } else {
    previewHtml = `<div style="padding:22px;display:flex;flex-direction:column;align-items:center;gap:6px;">
      <span class="ext-badge type-${item.autoType}">${esc(getExtLabel(item))}</span>
      <span style="font-size:11px;color:var(--tb-text-3);">${esc(fmtSize(item.sizeBytes, item.isDir, item.childCount))}</span>
    </div>`
  }

  $('inspBody').innerHTML = `
    <div id="inspDragHandle" class="drag-out-handle" draggable="${item.exists ? 'true' : 'false'}">
      ${item.exists ? '⠿ 按住此处直接拖出到微信 / 网页 / 桌面' : '⚠ 原文件已失效'}
    </div>

    <div class="insp-preview">${previewHtml}</div>

    <div class="insp-field">
      <label class="insp-label">自定义显示别名（不改原文件名）</label>
      <input id="inspAliasInput" class="input" value="${esc(item.alias || '')}" placeholder="${esc(item.name)}" />
    </div>

    <div class="insp-field">
      <label class="insp-label">所属自定义分类</label>
      <select id="inspGroupSelect" class="select" style="width:100%;">
        <option value="">未分组</option>
        ${state.groups
          .map(
            (g) =>
              `<option value="${esc(g.id)}"${item.groupId === g.id ? ' selected' : ''}>${esc(g.name)}</option>`
          )
          .join('')}
      </select>
    </div>

    <div class="insp-field">
      <label class="insp-label">备注说明</label>
      <textarea id="inspNoteInput" class="textarea" rows="3" placeholder="记录用途，例如：周五汇报终版、发给客户的资料...">${esc(item.note || '')}</textarea>
    </div>

    <div class="insp-meta-box">
      <div class="insp-meta-row"><span class="insp-meta-k">原文件名</span><span class="insp-meta-v">${esc(item.name)}</span></div>
      <div class="insp-meta-row"><span class="insp-meta-k">本地路径</span><span class="insp-meta-v">${esc(item.path)}</span></div>
      <div class="insp-meta-row"><span class="insp-meta-k">大小</span><span class="insp-meta-v">${esc(fmtSize(item.sizeBytes, item.isDir, item.childCount))}</span></div>
      <div class="insp-meta-row"><span class="insp-meta-k">加入时间</span><span class="insp-meta-v">${esc(fmtTime(item.addedAt))}</span></div>
      <div class="insp-meta-row"><span class="insp-meta-k">使用次数</span><span class="insp-meta-v">${item.useCount || 0} 次</span></div>
    </div>

    <div class="insp-actions-grid">
      <button id="inspCopyFileBtn" class="btn btn-primary btn-sm" type="button"${!item.exists ? ' disabled' : ''}>复制文件 (Ctrl+V)</button>
      <button id="inspCopyPathBtn" class="btn btn-sm" type="button">复制路径</button>
      <button id="inspOpenBtn" class="btn btn-sm" type="button"${!item.exists ? ' disabled' : ''}>打开原文件</button>
      <button id="inspRevealBtn" class="btn btn-sm" type="button"${!item.exists ? ' disabled' : ''}>定位原文件</button>
      <button id="inspPinBtn" class="btn btn-sm" type="button">${item.pinned ? '★ 取消置顶' : '☆ 置顶常用'}</button>
      <button id="inspZipBtn" class="btn btn-sm" type="button"${!item.exists ? ' disabled' : ''}>打包成 ZIP</button>
    </div>

    <button id="inspRemoveBtn" class="btn btn-danger btn-sm" type="button" style="width:100%;">从中转站移出（保留原文件）</button>
  `

  const dragEl = $('inspDragHandle')
  if (dragEl && item.exists) {
    dragEl.addEventListener('dragstart', (e) => {
      e.preventDefault()
      triggerNativeDragOut([item])
    })
  }

  const copyTextBtn = $('inspCopyTextBtn')
  if (copyTextBtn) {
    copyTextBtn.onclick = async () => {
      const cached = state.previewCache.get(item.path)
      if (cached?.content) {
        await window.toolboxPlugin.copyText(cached.content)
        showToast('已复制文本内容')
      }
    }
  }

  $('inspGroupSelect').onchange = async (e) => {
    const data = await runBackend({ action: 'update_item', id: item.id, groupId: e.target.value })
    applyBackendState(data)
    showToast('已更新所属分类')
  }

  $('inspAliasInput').onblur = async (e) => {
    const val = e.target.value.trim()
    if (val === (item.alias || '')) return
    const data = await runBackend({ action: 'update_item', id: item.id, alias: val })
    applyBackendState(data)
    showToast('已更新显示别名')
  }

  $('inspNoteInput').onblur = async (e) => {
    const val = e.target.value.trim()
    if (val === (item.note || '')) return
    const data = await runBackend({ action: 'update_item', id: item.id, note: val })
    applyBackendState(data)
    showToast('备注已保存')
  }

  $('inspCopyFileBtn').onclick = () => void copyItemsToClipboard([item])
  $('inspCopyPathBtn').onclick = async () => {
    await window.toolboxPlugin.copyText(item.path)
    showToast('已复制本地路径')
  }
  $('inspOpenBtn').onclick = async () => {
    await window.toolboxPlugin.openPath(item.path)
    const data = await runBackend({ action: 'record_use', ids: [item.id] })
    applyBackendState(data)
  }
  $('inspRevealBtn').onclick = () => void window.toolboxPlugin.showInFolder(item.path)
  $('inspPinBtn').onclick = async () => {
    const data = await runBackend({ action: 'update_item', id: item.id, pinned: !item.pinned })
    applyBackendState(data)
  }
  $('inspZipBtn').onclick = () => void packItemsToZip([item])
  $('inspRemoveBtn').onclick = () => removeItemIds([item.id])
}

function renderAll() {
  renderSidebar()
  renderStage()
  renderInspector()
}

/* ============================================================================
   Pickers & Modals
   ============================================================================ */
async function handlePickFiles() {
  if (typeof window.toolboxPlugin.pickPaths === 'function') {
    const paths = await window.toolboxPlugin.pickPaths({ title: '选择要加入中转站的文件（可多选）', mode: 'file' })
    if (paths && paths.length > 0) await addPathsToHub(paths)
  } else {
    const p = await window.toolboxPlugin.pickPath({ title: '选择要加入中转站的文件', mode: 'file' })
    if (p) await addPathsToHub([p])
  }
}

async function handlePickFolders() {
  if (typeof window.toolboxPlugin.pickPaths === 'function') {
    const paths = await window.toolboxPlugin.pickPaths({ title: '选择要加入中转站的文件夹', mode: 'directory' })
    if (paths && paths.length > 0) await addPathsToHub(paths)
  } else {
    const p = await window.toolboxPlugin.pickPath({ title: '选择要加入中转站的文件夹', mode: 'directory' })
    if (p) await addPathsToHub([p])
  }
}

function renderColorDots() {
  $('groupColorDots').innerHTML = GROUP_COLORS.map(
    (c) =>
      `<button class="color-dot-btn${state.modalColor === c ? ' active' : ''}" data-color="${c}" style="background:${c}" type="button"></button>`
  ).join('')
  $('groupColorDots').querySelectorAll('[data-color]').forEach((btn) => {
    btn.onclick = () => {
      state.modalColor = btn.dataset.color
      renderColorDots()
    }
  })
}

function openGroupModal(existing = null) {
  state.editingGroupId = existing ? existing.id : null
  state.modalColor = existing ? existing.color : GROUP_COLORS[state.groups.length % GROUP_COLORS.length]
  $('groupModalTitle').textContent = existing ? '编辑自定义分类' : '新建自定义分类'
  $('groupNameInput').value = existing ? existing.name : ''
  renderColorDots()
  $('groupModal').classList.add('open')
  $('groupNameInput').focus()
}

function openNoteModal(initialText = '') {
  $('noteTitleInput').value = ''
  $('noteContentInput').value = initialText
  $('noteModal').classList.add('open')
  $('noteContentInput').focus()
}

/* ============================================================================
   Event Bindings
   ============================================================================ */
$('addFilesBtn').onclick = handlePickFiles
$('addFolderBtn').onclick = handlePickFolders
$('addNoteBtn').onclick = () => openNoteModal('')
$('newGroupBtn').onclick = () => openGroupModal(null)
$('refreshBtn').onclick = () => void refreshList(false)
$('pasteClipBtn').onclick = handlePasteClipboardImage
$('closeInspBtn').onclick = () => {
  state.activeId = null
  renderAll()
}

$('clearMissingBtn').onclick = () => {
  openConfirm(
    '清理全部失效引用',
    `将移出 ${state.stats.missingCount} 条磁盘上已不存在的路径记录。`,
    async () => {
      const data = await runBackend({ action: 'clear_missing' })
      if (state.filter.kind === 'missing') state.filter = { kind: 'all', value: '' }
      applyBackendState(data)
      showToast(`已清理 ${data.removedCount} 条失效引用`)
    }
  )
}

$('toggleSidebarBtn').onclick = () => {
  $('appShell').classList.toggle('sidebar-collapsed')
}

let searchTimer = null
$('searchInput').oninput = (e) => {
  state.search = e.target.value
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => renderStage(), 80)
}

$('sortSelect').value = state.sort
$('sortSelect').onchange = (e) => {
  state.sort = e.target.value
  savePrefs({ sort: state.sort })
  renderStage()
}

$('viewGridBtn').onclick = () => {
  state.viewMode = 'grid'
  savePrefs({ viewMode: 'grid' })
  renderStage()
}
$('viewListBtn').onclick = () => {
  state.viewMode = 'list'
  savePrefs({ viewMode: 'list' })
  renderStage()
}
$('selectModeBtn').onclick = () => {
  state.selectMode = !state.selectMode
  if (!state.selectMode) state.selectedIds.clear()
  renderStage()
}

// Batch bar actions
$('batchDragPill').addEventListener('dragstart', (e) => {
  e.preventDefault()
  const chosen = state.items.filter((i) => state.selectedIds.has(i.id))
  triggerNativeDragOut(chosen)
})
$('batchCopyBtn').onclick = () => {
  const chosen = state.items.filter((i) => state.selectedIds.has(i.id))
  void copyItemsToClipboard(chosen)
}
$('batchMoveSelect').onchange = async (e) => {
  const val = e.target.value
  if (val === '__none__') return
  const ids = Array.from(state.selectedIds)
  const data = await runBackend({ action: 'move_group', ids, groupId: val })
  applyBackendState(data)
  showToast(`已将 ${ids.length} 项移动到目标分类`)
}
$('batchZipBtn').onclick = () => {
  const chosen = state.items.filter((i) => state.selectedIds.has(i.id))
  void packItemsToZip(chosen)
}
$('batchSelectAllBtn').onclick = () => {
  const filtered = getFilteredItems()
  const allChecked = filtered.length > 0 && filtered.every((i) => state.selectedIds.has(i.id))
  if (allChecked) {
    filtered.forEach((i) => state.selectedIds.delete(i.id))
  } else {
    filtered.forEach((i) => state.selectedIds.add(i.id))
  }
  renderStage()
}
$('batchRemoveBtn').onclick = () => removeItemIds(Array.from(state.selectedIds))
$('batchCancelBtn').onclick = () => {
  state.selectedIds.clear()
  state.selectMode = false
  renderStage()
}

// Modals
$('groupCancelBtn').onclick = () => $('groupModal').classList.remove('open')
$('groupSaveBtn').onclick = async () => {
  const name = $('groupNameInput').value.trim()
  if (!name) return showToast('请输入分类名称')
  try {
    const data = state.editingGroupId
      ? await runBackend({ action: 'rename_group', id: state.editingGroupId, name, color: state.modalColor })
      : await runBackend({ action: 'create_group', name, color: state.modalColor })
    $('groupModal').classList.remove('open')
    applyBackendState(data)
    showToast(state.editingGroupId ? '分类已更新' : `已新建分类「${name}」`)
  } catch (err) {
    showToast(err.message)
  }
}

$('noteCancelBtn').onclick = () => $('noteModal').classList.remove('open')
$('noteSaveBtn').onclick = async () => {
  const text = $('noteContentInput').value
  if (!text.trim()) return showToast('请输入文本内容')
  try {
    const data = await runBackend({
      action: 'add_text_note',
      title: $('noteTitleInput').value.trim(),
      text,
      groupId: getActiveGroupForAdd()
    })
    $('noteModal').classList.remove('open')
    applyBackendState(data)
    if (data.createdId) void selectActiveItem(data.createdId)
    showToast('已存入文本便签，可直接复制或拖出为文件')
  } catch (err) {
    showToast(err.message)
  }
}

$('confirmCancelBtn').onclick = () => {
  state.confirmAction = null
  $('confirmModal').classList.remove('open')
}
$('confirmOkBtn').onclick = async () => {
  const fn = state.confirmAction
  state.confirmAction = null
  $('confirmModal').classList.remove('open')
  if (fn) {
    try {
      await fn()
    } catch (err) {
      showToast(err.message)
    }
  }
}

// Keyboard paste (Ctrl+V screenshot or text note when not focused in an input)
window.addEventListener('paste', (e) => {
  const tag = document.activeElement?.tagName?.toLowerCase()
  if (tag === 'input' || tag === 'textarea') return

  const items = e.clipboardData?.items
  if (items) {
    for (const it of items) {
      if (it.type && it.type.startsWith('image/')) {
        const blob = it.getAsFile()
        if (!blob) continue
        e.preventDefault()
        const reader = new FileReader()
        reader.onload = async () => {
          if (typeof reader.result === 'string') {
            const data = await runBackend({
              action: 'add_clipboard_image',
              dataUrl: reader.result,
              groupId: getActiveGroupForAdd()
            })
            applyBackendState(data)
            if (data.createdId) void selectActiveItem(data.createdId)
            showToast('已捕获剪贴板截图并存入中转站')
          }
        }
        reader.readAsDataURL(blob)
        return
      }
    }
  }

  const text = e.clipboardData?.getData('text/plain') || ''
  if (text.trim()) {
    e.preventDefault()
    openNoteModal(text)
  }
})

// Native OS Drag-In Paths via ToolBox Host Bridge
if (typeof window.toolboxPlugin.onFilesDrop === 'function') {
  window.toolboxPlugin.onFilesDrop((paths) => {
    void addPathsToHub(paths)
  })
} else {
  // Defensive fallback on older ToolBox builds so dropping never navigates the iframe
  window.addEventListener('dragover', (e) => e.preventDefault())
  window.addEventListener('drop', (e) => {
    e.preventDefault()
    const files = Array.from(e.dataTransfer?.files || [])
    if (files.length === 0) return
    const nativePaths = files.map((f) => f.path).filter(Boolean)
    if (nativePaths.length > 0) {
      void addPathsToHub(nativePaths)
      return
    }
    showToast('当前 ToolBox 版本需点「+ 添加文件引用」获取本地路径（升级主程序后支持直接拖入与拖出）')
  })
}

// Host Global Hotkey / Zero-Param Actions
window.toolboxPlugin.onAction?.((actionId) => {
  if (actionId === 'paste-clipboard') {
    void handlePasteClipboardImage()
  } else if (actionId === 'quick-add-file') {
    void handlePickFiles()
  }
})

// Live refresh when an external AI writes to File Transfer Hub via MCP
window.toolboxPlugin.onMcpDataChanged?.(() => {
  void refreshList(false)
})

// Initial Load
void refreshList(true)
