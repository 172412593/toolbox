(function () {
  'use strict'

  const tb = window.toolboxPlugin
  const LIST_COLORS = ['#3b82f6', '#f59e0b', '#10b981', '#8b5cf6', '#ec4899', '#06b6d4', '#ef4444', '#84cc16']
  const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  const REPEAT_LABELS = { none: '', daily: '每天', weekdays: '工作日', weekly: '每周', monthly: '每月' }

  const state = {
    today: '',
    revision: 0,
    lastShownEventRev: 0,
    lists: [],
    items: [],
    stats: { pending: 0, done: 0, today: 0, overdue: 0, upcoming: 0, unscheduled: 0, activeReminders: 0 },
    daemon: { running: false, psBridgeReady: false, lastToastError: null },
    view: 'all', // 'all' | 'today' | 'week' | 'reminders' | 'unscheduled' | 'done'
    listId: null,
    priorityFilter: 'all',
    query: '',
    selectedId: null,
    collapsedGroups: {},
    quickDueDate: '', // YYYY-MM-DD or ''
    quickRemindAt: '', // YYYY-MM-DDTHH:mm or ''
    editingListId: null,
    pickedListColor: LIST_COLORS[0]
  }

  const $ = (id) => document.getElementById(id)
  let toastTimer = null
  let pollTimer = null
  let pollingBusy = false

  function showToast(msg) {
    const el = $('toast')
    if (!el) return
    el.textContent = msg
    el.classList.add('show')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600)
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  function pad2(n) {
    return String(n).padStart(2, '0')
  }

  function toLocalDateStr(d = new Date()) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
  }

  function toLocalDateTimeInput(isoOrDate) {
    if (!isoOrDate) return ''
    const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate)
    if (Number.isNaN(d.getTime())) return ''
    return `${toLocalDateStr(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  }

  function addDaysStr(days) {
    const d = new Date()
    d.setDate(d.getDate() + days)
    return toLocalDateStr(d)
  }

  function nextMondayStr() {
    const d = new Date()
    const diff = ((8 - d.getDay()) % 7) || 7
    d.setDate(d.getDate() + diff)
    return toLocalDateStr(d)
  }

  function formatFriendlyDate(dateStr) {
    if (!dateStr) return '未排期'
    const today = toLocalDateStr(new Date())
    const tomorrow = addDaysStr(1)
    const after2 = addDaysStr(2)
    const yesterday = addDaysStr(-1)
    const [y, m, day] = dateStr.split('-').map(Number)
    const d = new Date(y, m - 1, day)
    const wk = WEEKDAYS[d.getDay()]
    const short = `${m}月${day}日 ${wk}`
    if (dateStr === today) return `今天 · ${short}`
    if (dateStr === tomorrow) return `明天 · ${short}`
    if (dateStr === after2) return `后天 · ${short}`
    if (dateStr === yesterday) return `昨天 · ${short}`
    const nowYear = new Date().getFullYear()
    return y === nowYear ? short : `${y}年${short}`
  }

  function formatRemindBadge(item) {
    if (!item.remindAt) return null
    const d = new Date(item.remindAt)
    if (Number.isNaN(d.getTime())) return null
    const now = Date.now()
    const diffMs = d.getTime() - now
    const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
    const dStr = toLocalDateStr(d)
    const today = toLocalDateStr(new Date())
    const prefix = dStr === today ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`

    const alreadySent = item.remindedAt && new Date(item.remindedAt).getTime() >= d.getTime()
    if (alreadySent) {
      return { text: `⏰ ${prefix} · 已弹窗`, past: true }
    }
    if (diffMs <= 0) {
      return { text: `⏰ ${prefix} · 即将触发`, past: true }
    }
    if (diffMs < 60_000) {
      return { text: `⏰ ${prefix} · 1分钟内`, past: false }
    }
    if (diffMs < 3_600_000) {
      return { text: `⏰ ${prefix} · ${Math.ceil(diffMs / 60_000)}分钟后`, past: false }
    }
    if (diffMs < 86_400_000) {
      const hrs = Math.floor(diffMs / 3_600_000)
      const mins = Math.round((diffMs % 3_600_000) / 60_000)
      return { text: `⏰ ${prefix} · ${hrs}小时${mins > 0 ? mins + '分' : ''}后`, past: false }
    }
    return { text: `⏰ ${prefix}`, past: false }
  }

  // Natural language date/time parser for quick input
  // Examples: "15:30 评审接口", "明天 09:30 提交周报", "20分钟后 喝水", "2小时后 检查打包"
  function parseNaturalQuickInput(raw) {
    const text = String(raw || '').trim()
    if (!text) return null

    // 1. Relative: "20分钟后 xxx" / "2小时后 xxx"
    const relMin = text.match(/^(\d{1,3})\s*(?:分钟|分|min|m)后\s+(.+)$/i)
    if (relMin) {
      const mins = Math.max(1, Math.min(1440, Number(relMin[1])))
      const dt = new Date(Date.now() + mins * 60_000)
      return {
        cleanTitle: relMin[2].trim(),
        dueDate: toLocalDateStr(dt),
        remindAt: toLocalDateTimeInput(dt),
        hint: `将在 ${mins} 分钟后 (${pad2(dt.getHours())}:${pad2(dt.getMinutes())}) 触发系统通知`
      }
    }
    const relHr = text.match(/^(\d{1,2})\s*(?:小时|h)后\s+(.+)$/i)
    if (relHr) {
      const hrs = Math.max(1, Math.min(72, Number(relHr[1])))
      const dt = new Date(Date.now() + hrs * 3_600_000)
      return {
        cleanTitle: relHr[2].trim(),
        dueDate: toLocalDateStr(dt),
        remindAt: toLocalDateTimeInput(dt),
        hint: `将在 ${hrs} 小时后 (${pad2(dt.getHours())}:${pad2(dt.getMinutes())}) 触发系统通知`
      }
    }

    // 2. Day keyword + optional HH:mm: "今天 15:30 xxx" / "明天 9:00 xxx" / "后天 xxx"
    const dayTime = text.match(/^(今天|明天|后天|下周一)\s*(?:(\d{1,2})[:：](\d{2}))?\s+(.+)$/)
    if (dayTime) {
      const kw = dayTime[1]
      const dueDate =
        kw === '今天' ? toLocalDateStr(new Date()) : kw === '明天' ? addDaysStr(1) : kw === '后天' ? addDaysStr(2) : nextMondayStr()
      let remindAt = ''
      if (dayTime[2] !== undefined && dayTime[3] !== undefined) {
        const hh = Math.min(23, Number(dayTime[2]))
        const mm = Math.min(59, Number(dayTime[3]))
        remindAt = `${dueDate}T${pad2(hh)}:${pad2(mm)}`
      }
      return {
        cleanTitle: dayTime[4].trim(),
        dueDate,
        remindAt,
        hint: remindAt
          ? `排期 ${kw} (${dueDate}) 并于 ${remindAt.slice(11)} 触发系统通知`
          : `排期至 ${kw} (${dueDate})`
      }
    }

    // 3. Bare HH:mm at start: "15:30 评审接口"
    const bareTime = text.match(/^(\d{1,2})[:：](\d{2})\s+(.+)$/)
    if (bareTime) {
      const hh = Number(bareTime[1])
      const mm = Number(bareTime[2])
      if (hh <= 23 && mm <= 59) {
        const now = new Date()
        const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0)
        // If time already passed today, schedule for tomorrow
        if (target.getTime() <= now.getTime()) {
          target.setDate(target.getDate() + 1)
        }
        const dueDate = toLocalDateStr(target)
        const remindAt = toLocalDateTimeInput(target)
        const dayWord = dueDate === toLocalDateStr(now) ? '今天' : '明天'
        return {
          cleanTitle: bareTime[3].trim(),
          dueDate,
          remindAt,
          hint: `将在 ${dayWord} ${pad2(hh)}:${pad2(mm)} 触发系统通知`
        }
      }
    }

    return null
  }

  async function rpc(action, payload = {}) {
    const res = await tb.runScript({ action, ...payload })
    if (!res || !res.ok) throw new Error(res?.error || '后端执行失败')
    const data = res.result
    if (!data || data.ok === false) throw new Error(data?.error || '操作失败')
    return data
  }

  function applyData(data, fromPoll = false) {
    if (!data) return
    if (data.today) state.today = data.today
    if (typeof data.revision === 'number') state.revision = data.revision
    if (Array.isArray(data.lists)) state.lists = data.lists
    if (Array.isArray(data.items)) state.items = data.items
    if (data.stats) state.stats = data.stats
    if (data.daemon) state.daemon = data.daemon

    if (state.selectedId && !state.items.some((t) => t.id === state.selectedId)) {
      state.selectedId = null
    }

    if (data.lastEvent && data.lastEvent.revision > state.lastShownEventRev) {
      state.lastShownEventRev = data.lastEvent.revision
      if (fromPoll && data.lastEvent.message) {
        showToast(data.lastEvent.message)
      }
      if (fromPoll && data.lastEvent.type === 'opened_from_notification' && data.lastEvent.todoId) {
        state.selectedId = data.lastEvent.todoId
        tb.focusWindow?.().catch(() => {})
      }
    }
  }

  async function loadAll(silent = false) {
    try {
      const data = await rpc('list')
      applyData(data, false)
      if (data.lastEvent?.revision) {
        state.lastShownEventRev = data.lastEvent.revision
      }
      renderAll()
    } catch (err) {
      if (!silent) showToast(`加载失败：${err.message}`)
    }
  }

  async function pollRevision() {
    if (pollingBusy || document.hidden) return
    pollingBusy = true
    try {
      const res = await rpc('poll_revision', { revision: state.revision })
      if (res.daemon) {
        state.daemon = res.daemon
        renderDaemonCard()
      }
      if (res.changed) {
        const activeId = document.activeElement?.id
        const editingInspectorText = activeId === 'inspTitle' || activeId === 'inspNote' || activeId === 'inspNewSub'
        applyData(res, true)
        renderSidebar()
        renderComposerState()
        renderTodoStage()
        if (!editingInspectorText) {
          renderInspector()
        }
      }
    } catch {
      // ignore transient poll errors
    } finally {
      pollingBusy = false
    }
  }

  // ==========================================================================
  // Filtering & Date Grouping
  // ==========================================================================

  function getVisibleItems() {
    const q = state.query.trim().toLowerCase()
    const today = state.today || toLocalDateStr(new Date())
    const weekEnd = addDaysStr(7)

    return state.items.filter((item) => {
      if (state.listId && item.listId !== state.listId) return false
      if (state.priorityFilter !== 'all' && item.priority !== state.priorityFilter) return false

      if (state.view === 'done') {
        if (!item.done) return false
      } else if (state.view === 'today') {
        if (item.done) return false
        if (!item.dueDate || item.dueDate > today) return false
      } else if (state.view === 'week') {
        if (item.done) return false
        if (!item.dueDate || item.dueDate > weekEnd) return false
      } else if (state.view === 'reminders') {
        if (item.done || !item.remindAt) return false
      } else if (state.view === 'unscheduled') {
        if (item.done || item.dueDate) return false
      }
      // 'all' view shows all pending grouped by date + a collapsible Completed section at bottom

      if (q) {
        const hay = [
          item.title,
          item.note,
          ...(item.subtasks || []).map((s) => s.title)
        ]
          .filter(Boolean)
          .join('\n')
          .toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }

  function sortPendingItems(arr) {
    const pWeight = { high: 0, medium: 1, low: 2 }
    return arr.sort((a, b) => {
      // Timed reminders first within same day
      const ra = a.remindAt ? new Date(a.remindAt).getTime() : Number.MAX_SAFE_INTEGER
      const rb = b.remindAt ? new Date(b.remindAt).getTime() : Number.MAX_SAFE_INTEGER
      if (ra !== rb) return ra - rb
      const pa = pWeight[a.priority] ?? 1
      const pb = pWeight[b.priority] ?? 1
      if (pa !== pb) return pa - pb
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    })
  }

  function buildDateGroups(items) {
    const today = state.today || toLocalDateStr(new Date())

    // Special grouping for Done archive: group by completion date descending
    if (state.view === 'done') {
      const map = new Map()
      for (const item of items) {
        const dKey = item.completedAt ? toLocalDateStr(new Date(item.completedAt)) : 'unknown'
        if (!map.has(dKey)) map.set(dKey, [])
        map.get(dKey).push(item)
      }
      const keys = Array.from(map.keys()).sort((a, b) => b.localeCompare(a))
      return keys.map((k) => ({
        key: `done_${k}`,
        title: k === 'unknown' ? '早期完成' : `${formatFriendlyDate(k)} 完成`,
        kind: 'done',
        items: map.get(k).sort((a, b) => String(b.completedAt || '').localeCompare(String(a.completedAt || '')))
      }))
    }

    // Special grouping for Reminders: chronological by reminder date
    if (state.view === 'reminders') {
      const map = new Map()
      for (const item of items) {
        const dKey = toLocalDateStr(new Date(item.remindAt))
        if (!map.has(dKey)) map.set(dKey, [])
        map.get(dKey).push(item)
      }
      const keys = Array.from(map.keys()).sort()
      return keys.map((k) => ({
        key: `rem_${k}`,
        title: formatFriendlyDate(k),
        kind: k < today ? 'overdue' : k === today ? 'today' : 'date',
        items: map.get(k).sort((a, b) => new Date(a.remindAt) - new Date(b.remindAt))
      }))
    }

    const overdue = []
    const byDate = new Map()
    const unscheduled = []
    const completed = []

    for (const item of items) {
      if (item.done) {
        completed.push(item)
        continue
      }
      if (!item.dueDate) {
        unscheduled.push(item)
      } else if (item.dueDate < today) {
        overdue.push(item)
      } else {
        if (!byDate.has(item.dueDate)) byDate.set(item.dueDate, [])
        byDate.get(item.dueDate).push(item)
      }
    }

    const groups = []
    if (overdue.length > 0) {
      groups.push({
        key: 'overdue',
        title: '🔴 已逾期',
        sub: `${overdue.length} 项待处理`,
        kind: 'overdue',
        items: sortPendingItems(overdue)
      })
    }

    const sortedDates = Array.from(byDate.keys()).sort()
    for (const dateStr of sortedDates) {
      groups.push({
        key: `date_${dateStr}`,
        title: formatFriendlyDate(dateStr),
        sub: dateStr === today ? '今日聚焦' : '',
        kind: dateStr === today ? 'today' : 'date',
        items: sortPendingItems(byDate.get(dateStr))
      })
    }

    if (unscheduled.length > 0) {
      groups.push({
        key: 'unscheduled',
        title: '📥 未排期 / 收集箱',
        sub: '',
        kind: 'unscheduled',
        items: sortPendingItems(unscheduled)
      })
    }

    if (completed.length > 0 && state.view === 'all') {
      groups.push({
        key: 'completed_recent',
        title: '✅ 已完成',
        sub: '可点击复选框撤销或前往归档清理',
        kind: 'done',
        defaultCollapsed: true,
        items: completed.sort((a, b) => String(b.completedAt || '').localeCompare(String(a.completedAt || ''))).slice(0, 30)
      })
    }

    return groups
  }

  // ==========================================================================
  // Render Functions
  // ==========================================================================

  function renderSideHeaderDate() {
    const now = new Date()
    $('sideDateDay').textContent = pad2(now.getDate())
    $('sideDateMonth').textContent = `${now.getFullYear()}年${now.getMonth() + 1}月`
    $('sideDateWeek').textContent = `${WEEKDAYS[now.getDay()]} · 待办 ${state.stats.pending}`
  }

  function renderDaemonCard() {
    const dot = $('daemonDot')
    const txt = $('daemonText')
    const sub = $('daemonSub')
    if (state.daemon.running && state.daemon.psBridgeReady) {
      dot.className = 'daemon-dot ok'
      txt.textContent = '系统通知守护运行中'
      sub.textContent =
        state.stats.activeReminders > 0
          ? `已托管 ${state.stats.activeReminders} 个定时提醒 · 最小化到托盘照常弹窗`
          : '支持通知内直接点「✓ 已完成」自动打勾'
    } else if (state.daemon.running) {
      dot.className = 'daemon-dot warn'
      txt.textContent = '通知桥接初始化中...'
      sub.textContent = state.daemon.lastToastError || '后台守护已启动，正在准备原生通知'
    } else {
      dot.className = 'daemon-dot err'
      txt.textContent = '提醒守护未运行'
      sub.textContent = '点击下方「重启」即可恢复系统通知'
    }
  }

  function renderSidebar() {
    renderSideHeaderDate()
    renderDaemonCard()

    const s = state.stats
    const views = [
      { id: 'all', icon: '📅', label: '全部日程', count: s.pending, warn: false },
      { id: 'today', icon: '☀️', label: '今天', count: s.today + s.overdue, warn: s.overdue > 0 },
      { id: 'week', icon: '🗓', label: '未来 7 天', count: s.today + s.overdue + s.upcoming, warn: false },
      { id: 'reminders', icon: '⏰', label: '定时提醒', count: s.activeReminders, warn: false },
      { id: 'unscheduled', icon: '📥', label: '未排期', count: s.unscheduled, warn: false },
      { id: 'done', icon: '✅', label: '已完成归档', count: s.done, warn: false }
    ]

    $('navViews').innerHTML = views
      .map((v) => {
        const active = !state.listId && state.view === v.id
        return `<button class="nav-item ${active ? 'active' : ''}" data-view="${v.id}" type="button">
          <span>${v.icon}</span>
          <span class="nav-item-label">${esc(v.label)}</span>
          <span class="nav-item-count ${v.warn ? 'warn' : ''}">${v.count}</span>
        </button>`
      })
      .join('')

    const countByList = new Map()
    for (const item of state.items) {
      if (!item.done && item.listId) {
        countByList.set(item.listId, (countByList.get(item.listId) || 0) + 1)
      }
    }

    $('navLists').innerHTML = state.lists
      .map((l) => {
        const active = state.listId === l.id
        const cnt = countByList.get(l.id) || 0
        return `<div class="nav-item ${active ? 'active' : ''}" data-list="${esc(l.id)}" role="button" tabindex="0">
          <span class="nav-dot" style="background:${esc(l.color)}"></span>
          <span class="nav-item-label">${esc(l.name)}</span>
          <button class="nav-list-edit" data-edit-list="${esc(l.id)}" type="button" title="编辑清单">✎</button>
          <span class="nav-item-count">${cnt}</span>
        </div>`
      })
      .join('')

    // Sync quick-add list dropdown
    const prevList = $('quickList').value
    $('quickList').innerHTML = [
      `<option value="">无清单</option>`,
      ...state.lists.map((l) => `<option value="${esc(l.id)}">${esc(l.name)}</option>`)
    ].join('')
    if (state.listId) $('quickList').value = state.listId
    else if (prevList && state.lists.some((l) => l.id === prevList)) $('quickList').value = prevList
  }

  function renderComposerState() {
    $('quickDueDate').value = state.quickDueDate
    $('quickRemindAt').value = state.quickRemindAt
    $('clearQuickRemindBtn').style.display = state.quickRemindAt ? 'inline-block' : 'none'

    const today = toLocalDateStr(new Date())
    const tomorrow = addDaysStr(1)
    const after2 = addDaysStr(2)
    document.querySelectorAll('[data-qdate]').forEach((btn) => {
      const k = btn.dataset.qdate
      const active =
        (k === 'today' && state.quickDueDate === today) ||
        (k === 'tomorrow' && state.quickDueDate === tomorrow) ||
        (k === 'after2' && state.quickDueDate === after2) ||
        (k === 'none' && !state.quickDueDate)
      btn.classList.toggle('active', active)
    })
  }

  function renderTodoStage() {
    const viewTitles = {
      all: '全部日程（按日期分组）',
      today: '今天',
      week: '未来 7 天',
      reminders: '定时提醒队列',
      unscheduled: '未排期 / 收集箱',
      done: '已完成归档'
    }
    const listObj = state.listId ? state.lists.find((l) => l.id === state.listId) : null
    $('viewTitle').textContent = listObj ? `清单 · ${listObj.name}` : viewTitles[state.view] || '全部日程'

    const items = getVisibleItems()
    const pendingInView = state.view === 'done' ? items.length : items.filter((t) => !t.done).length
    $('viewCount').textContent = String(pendingInView)

    const groups = buildDateGroups(items)
    const stage = $('todoStage')

    if (groups.length === 0) {
      stage.innerHTML = `<div class="empty-stage">
        <div style="font-size:30px;">${state.view === 'done' ? '🎉' : '✨'}</div>
        <div style="font-size:13.5px;font-weight:600;color:var(--tb-text-2);">
          ${state.view === 'done' ? '还没有已完成的待办记录' : '当前视图清爽无待办'}
        </div>
        <div>在上方输入框直接输入任务，支持「15:30 开会」「30分钟后 喝水」快捷设定系统提醒</div>
      </div>`
      return
    }

    const listById = new Map(state.lists.map((l) => [l.id, l]))

    stage.innerHTML = groups
      .map((g) => {
        const isCollapsed =
          state.collapsedGroups[g.key] !== undefined ? state.collapsedGroups[g.key] : Boolean(g.defaultCollapsed)

        let groupExtraBtn = ''
        if (g.kind === 'overdue') {
          groupExtraBtn = `<button class="btn btn-xs" data-reschedule-overdue="1" type="button">全部顺延至今天</button>`
        } else if (state.view === 'done' && g === groups[0]) {
          groupExtraBtn = `<button class="btn btn-xs btn-danger" data-clear-done="1" type="button">清空全部已完成</button>`
        }

        const rowsHtml = isCollapsed
          ? ''
          : `<div class="todo-items">${g.items
              .map((item) => {
                const selected = item.id === state.selectedId
                const rem = !item.done ? formatRemindBadge(item) : null
                const list = item.listId ? listById.get(item.listId) : null
                const subs = item.subtasks || []
                const subDone = subs.filter((s) => s.done).length
                const repeatLabel = REPEAT_LABELS[item.repeat] || ''
                const showDateBadge = g.kind === 'overdue' && item.dueDate

                return `<article class="todo-row ${selected ? 'selected' : ''} ${item.done ? 'is-done' : ''}" data-todo-id="${esc(item.id)}">
                  <button class="check-btn p-${esc(item.priority)} ${item.done ? 'checked' : ''}" data-toggle-done="${esc(item.id)}" type="button" title="${item.done ? '取消完成' : '打勾完成'}">
                    ${item.done ? '✓' : ''}
                  </button>
                  <div class="todo-main">
                    <div class="todo-title">${esc(item.title)}</div>
                    ${item.note ? `<div class="todo-note-preview">${esc(item.note.replace(/\s+/g, ' '))}</div>` : ''}
                    <div class="todo-badges">
                      ${showDateBadge ? `<span class="badge high">📅 ${esc(item.dueDate)}</span>` : ''}
                      ${rem ? `<span class="badge remind ${rem.past ? 'past' : ''}">${esc(rem.text)}</span>` : ''}
                      ${item.done && item.completedVia === 'notification' ? `<span class="badge done-notif">🔔 通过系统通知完成</span>` : ''}
                      ${repeatLabel ? `<span class="badge repeat">🔁 ${esc(repeatLabel)}</span>` : ''}
                      ${subs.length > 0 ? `<span class="badge">☑ ${subDone}/${subs.length}</span>` : ''}
                      ${list ? `<span class="badge"><span class="nav-dot" style="width:6px;height:6px;background:${esc(list.color)}"></span>${esc(list.name)}</span>` : ''}
                      ${item.priority === 'high' && !item.done ? `<span class="badge high">高优先</span>` : ''}
                    </div>
                  </div>
                  <div class="todo-hover-ops">
                    ${!item.done ? `<button class="icon-op" data-test-item="${esc(item.id)}" type="button" title="立即向系统发送此待办的交互通知">🔔</button>` : ''}
                    ${!item.done ? `<button class="icon-op" data-snooze-item="${esc(item.id)}" type="button" title="10 分钟后系统通知提醒">+10m</button>` : ''}
                    <button class="icon-op del" data-del-item="${esc(item.id)}" type="button" title="删除待办">✕</button>
                  </div>
                </article>`
              })
              .join('')}</div>`

        return `<section class="date-group">
          <div class="date-group-head">
            <button class="date-group-toggle ${esc(g.kind)}" data-toggle-group="${esc(g.key)}" type="button">
              <span class="date-group-chev">${isCollapsed ? '▸' : '▾'}</span>
              <span>${esc(g.title)}</span>
              <span class="count-pill">${g.items.length}</span>
              ${g.sub ? `<span class="date-group-sub">${esc(g.sub)}</span>` : ''}
            </button>
            <div>${groupExtraBtn}</div>
          </div>
          ${rowsHtml}
        </section>`
      })
      .join('')
  }

  function renderInspector() {
    const panel = $('inspector')
    const item = state.items.find((t) => t.id === state.selectedId)
    if (!item) {
      panel.classList.add('hidden')
      panel.innerHTML = ''
      return
    }
    panel.classList.remove('hidden')

    const listOpts = [
      `<option value="">无清单</option>`,
      ...state.lists.map((l) => `<option value="${esc(l.id)}" ${item.listId === l.id ? 'selected' : ''}>${esc(l.name)}</option>`)
    ].join('')

    const remindVal = toLocalDateTimeInput(item.remindAt)
    const subs = item.subtasks || []

    panel.innerHTML = `
      <div class="insp-head">
        <div style="display:flex;align-items:center;gap:7px;">
          <button class="check-btn p-${esc(item.priority)} ${item.done ? 'checked' : ''}" id="inspToggleDone" type="button">${item.done ? '✓' : ''}</button>
          <span style="font-size:12px;font-weight:700;">${item.done ? '已完成待办' : '待办详情与提醒'}</span>
        </div>
        <button id="closeInspBtn" class="btn btn-ghost btn-icon" type="button" title="关闭详情">✕</button>
      </div>

      <div class="insp-body">
        <div class="field">
          <label class="field-label">标题</label>
          <input id="inspTitle" class="input" value="${esc(item.title)}" />
        </div>

        <div class="field">
          <label class="field-label">
            <span>日期分组</span>
            ${item.dueDate ? `<button class="chip-clear" id="inspClearDate" type="button">清除日期</button>` : ''}
          </label>
          <input id="inspDueDate" class="input" type="date" value="${esc(item.dueDate || '')}" />
          <div class="quick-row">
            <button class="chip" data-insp-date="today" type="button">今天</button>
            <button class="chip" data-insp-date="tomorrow" type="button">明天</button>
            <button class="chip" data-insp-date="after2" type="button">后天</button>
            <button class="chip" data-insp-date="nextmon" type="button">下周一</button>
          </div>
        </div>

        <div class="field">
          <label class="field-label">
            <span>⏰ 系统通知定时提醒</span>
            ${item.remindAt ? `<button class="chip-clear" id="inspClearRemind" type="button">取消提醒</button>` : ''}
          </label>
          <input id="inspRemindAt" class="input" type="datetime-local" value="${esc(remindVal)}" />
          <div class="quick-row">
            <button class="chip" data-insp-rem="5" type="button">+5分</button>
            <button class="chip" data-insp-rem="15" type="button">+15分</button>
            <button class="chip" data-insp-rem="30" type="button">+30分</button>
            <button class="chip" data-insp-rem="60" type="button">+1小时</button>
            <button class="chip" data-insp-rem="tom0930" type="button">明早09:30</button>
          </div>
          <button id="inspSendNotifyBtn" class="btn btn-xs" type="button" style="margin-top:4px;justify-content:center;">
            🔔 立即弹出此待办的系统通知（可点已完成测试）
          </button>
        </div>

        <div class="grid-2">
          <div class="field">
            <label class="field-label">优先级</label>
            <select id="inspPriority" class="select">
              <option value="high" ${item.priority === 'high' ? 'selected' : ''}>🔴 高优先</option>
              <option value="medium" ${item.priority === 'medium' ? 'selected' : ''}>🟡 中优先</option>
              <option value="low" ${item.priority === 'low' ? 'selected' : ''}>⚪ 低优先</option>
            </select>
          </div>
          <div class="field">
            <label class="field-label">重复周期</label>
            <select id="inspRepeat" class="select">
              <option value="none" ${item.repeat === 'none' ? 'selected' : ''}>不重复</option>
              <option value="daily" ${item.repeat === 'daily' ? 'selected' : ''}>每天</option>
              <option value="weekdays" ${item.repeat === 'weekdays' ? 'selected' : ''}>工作日</option>
              <option value="weekly" ${item.repeat === 'weekly' ? 'selected' : ''}>每周</option>
              <option value="monthly" ${item.repeat === 'monthly' ? 'selected' : ''}>每月</option>
            </select>
          </div>
        </div>

        <div class="field">
          <label class="field-label">所属清单</label>
          <select id="inspList" class="select">${listOpts}</select>
        </div>

        <div class="field">
          <label class="field-label">子任务步骤 (${subs.filter((s) => s.done).length}/${subs.length})</label>
          <div class="subtask-list">
            ${subs
              .map(
                (s) => `<div class="subtask-item ${s.done ? 'done' : ''}">
                  <input type="checkbox" data-sub-toggle="${esc(s.id)}" ${s.done ? 'checked' : ''} />
                  <span class="subtask-text">${esc(s.title)}</span>
                  <button class="chip-clear" data-sub-del="${esc(s.id)}" type="button">✕</button>
                </div>`
              )
              .join('')}
          </div>
          <div class="subtask-add-row">
            <input id="inspNewSub" class="input" placeholder="输入子步骤后回车..." />
            <button id="inspAddSubBtn" class="btn btn-sm" type="button">添加</button>
          </div>
        </div>

        <div class="field">
          <label class="field-label">备注说明（提醒弹窗内也会展示）</label>
          <textarea id="inspNote" class="textarea" rows="4" placeholder="补充会议链接、关键细节或待确认项...">${esc(item.note || '')}</textarea>
        </div>
      </div>

      <div class="insp-foot">
        <button id="inspDelBtn" class="btn btn-danger btn-xs" type="button">删除待办</button>
        <button id="inspSaveBtn" class="btn btn-primary btn-sm" type="button">保存修改</button>
      </div>
    `
  }

  function renderAll() {
    renderSidebar()
    renderComposerState()
    renderTodoStage()
    renderInspector()
  }

  // ==========================================================================
  // Actions
  // ==========================================================================

  async function submitQuickAdd() {
    const rawInput = $('quickTitle').value.trim()
    if (!rawInput) {
      $('quickTitle').focus()
      return
    }

    const parsed = parseNaturalQuickInput(rawInput)
    const title = parsed ? parsed.cleanTitle : rawInput
    const dueDate = state.quickRemindAt
      ? state.quickDueDate || state.quickRemindAt.slice(0, 10)
      : parsed?.dueDate || state.quickDueDate || null
    const remindAt = state.quickRemindAt || parsed?.remindAt || null

    try {
      const data = await rpc('upsert_todo', {
        todo: {
          title,
          dueDate,
          remindAt,
          priority: $('quickPriority').value,
          repeat: $('quickRepeat').value,
          listId: $('quickList').value || null
        }
      })
      applyData(data)
      $('quickTitle').value = ''
      $('nlpPreview').style.display = 'none'
      state.quickRemindAt = ''
      $('quickRepeat').value = 'none'
      renderAll()
      showToast(remindAt ? `✓ 已添加并托管系统提醒 (${remindAt.slice(11, 16)})` : '✓ 已添加待办')
      $('quickTitle').focus()
    } catch (err) {
      showToast(`添加失败：${err.message}`)
    }
  }

  async function saveInspectorChanges(overrides = {}) {
    const item = state.items.find((t) => t.id === state.selectedId)
    if (!item) return
    const nextTitle = ($('inspTitle')?.value ?? item.title).trim()
    if (!nextTitle) {
      showToast('标题不能为空')
      return
    }
    const payload = {
      id: item.id,
      title: nextTitle,
      dueDate: overrides.dueDate !== undefined ? overrides.dueDate : $('inspDueDate')?.value || null,
      remindAt: overrides.remindAt !== undefined ? overrides.remindAt : $('inspRemindAt')?.value || null,
      priority: $('inspPriority')?.value || item.priority,
      repeat: $('inspRepeat')?.value || item.repeat,
      listId: $('inspList')?.value || null,
      note: $('inspNote')?.value ?? item.note,
      subtasks: overrides.subtasks !== undefined ? overrides.subtasks : item.subtasks
    }
    try {
      const data = await rpc('upsert_todo', { todo: payload })
      applyData(data)
      renderAll()
      if (!overrides._silent) showToast('✓ 已保存')
    } catch (err) {
      showToast(`保存失败：${err.message}`)
    }
  }

  async function triggerSystemNotificationTest(todoId = '') {
    try {
      const data = await rpc('test_notify', { todoId })
      applyData(data)
      renderDaemonCard()
      showToast('🔔 已发送原生系统通知，试试点通知里的「✓ 已完成」或「10分钟后」')
    } catch (err) {
      showToast(`发送通知失败：${err.message}`)
    }
  }

  async function copyTodaySummary() {
    const today = state.today || toLocalDateStr(new Date())
    const todayPending = state.items.filter((t) => !t.done && t.dueDate && t.dueDate <= today)
    const todayDone = state.items.filter((t) => t.done && t.completedAt && toLocalDateStr(new Date(t.completedAt)) === today)

    const lines = [`## 📅 今日待办汇总 (${today})`, '']
    if (todayDone.length > 0) {
      lines.push(`### ✅ 已完成 (${todayDone.length})`)
      for (const t of todayDone) lines.push(`- [x] ${t.title}`)
      lines.push('')
    }
    if (todayPending.length > 0) {
      lines.push(`### ⏳ 进行中 / 待处理 (${todayPending.length})`)
      for (const t of todayPending) {
        const tag = t.dueDate < today ? ' [逾期]' : t.priority === 'high' ? ' [高优]' : ''
        lines.push(`- [ ] ${t.title}${tag}`)
      }
    }
    if (todayDone.length === 0 && todayPending.length === 0) {
      lines.push('今日暂无待办记录。')
    }
    await tb.copyText(lines.join('\n'))
    showToast('✓ 已复制今日待办汇总 (Markdown)')
  }

  // List Modal
  function openListModal(listId = null) {
    const existing = listId ? state.lists.find((l) => l.id === listId) : null
    state.editingListId = existing ? existing.id : null
    state.pickedListColor = existing ? existing.color : LIST_COLORS[state.lists.length % LIST_COLORS.length]
    $('listModalTitle').textContent = existing ? '编辑清单' : '新建清单'
    $('listNameInput').value = existing ? existing.name : ''
    $('listDeleteBtn').style.display = existing ? 'inline-flex' : 'none'
    $('listColorPicker').innerHTML = LIST_COLORS.map(
      (c) => `<button type="button" class="color-swatch ${c === state.pickedListColor ? 'active' : ''}" data-pick-color="${c}" style="background:${c}"></button>`
    ).join('')
    $('listModal').classList.add('open')
    setTimeout(() => $('listNameInput').focus(), 20)
  }

  function closeListModal() {
    $('listModal').classList.remove('open')
  }

  // ==========================================================================
  // Event Listeners
  // ==========================================================================

  $('toggleSideBtn').addEventListener('click', () => {
    $('appShell').classList.toggle('sidebar-collapsed')
  })

  $('searchInput').addEventListener('input', (e) => {
    state.query = e.target.value
    renderTodoStage()
  })

  $('priorityFilter').addEventListener('change', (e) => {
    state.priorityFilter = e.target.value
    renderTodoStage()
  })

  $('copySummaryBtn').addEventListener('click', copyTodaySummary)
  $('topTestNotifyBtn').addEventListener('click', () => triggerSystemNotificationTest(''))
  $('daemonTestBtn').addEventListener('click', () => triggerSystemNotificationTest(''))
  $('daemonRestartBtn').addEventListener('click', async () => {
    try {
      showToast('正在重启提醒守护...')
      const data = await rpc('restart_daemon')
      applyData(data)
      renderDaemonCard()
      showToast('✓ 后台提醒守护已重启')
    } catch (err) {
      showToast(err.message)
    }
  })

  // Quick Add Composer events
  $('quickTitle').addEventListener('input', (e) => {
    const parsed = parseNaturalQuickInput(e.target.value)
    const el = $('nlpPreview')
    if (parsed) {
      el.textContent = `✨ 智能识别：${parsed.hint}`
      el.style.display = 'block'
    } else {
      el.style.display = 'none'
    }
  })
  $('quickTitle').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      submitQuickAdd()
    }
  })
  $('quickAddBtn').addEventListener('click', submitQuickAdd)

  document.querySelectorAll('[data-qdate]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const k = btn.dataset.qdate
      state.quickDueDate =
        k === 'today' ? toLocalDateStr(new Date()) : k === 'tomorrow' ? addDaysStr(1) : k === 'after2' ? addDaysStr(2) : ''
      renderComposerState()
    })
  })
  $('quickDueDate').addEventListener('change', (e) => {
    state.quickDueDate = e.target.value
    renderComposerState()
  })

  document.querySelectorAll('[data-qrem]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = btn.dataset.qrem
      if (v === '18:00') {
        const now = new Date()
        const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 18, 0, 0, 0)
        if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1)
        state.quickRemindAt = toLocalDateTimeInput(target)
        state.quickDueDate = toLocalDateStr(target)
      } else {
        const mins = Number(v) || 15
        const target = new Date(Date.now() + mins * 60_000)
        state.quickRemindAt = toLocalDateTimeInput(target)
        state.quickDueDate = toLocalDateStr(target)
      }
      renderComposerState()
    })
  })
  $('quickRemindAt').addEventListener('change', (e) => {
    state.quickRemindAt = e.target.value
    if (state.quickRemindAt && !state.quickDueDate) {
      state.quickDueDate = state.quickRemindAt.slice(0, 10)
    }
    renderComposerState()
  })
  $('clearQuickRemindBtn').addEventListener('click', () => {
    state.quickRemindAt = ''
    renderComposerState()
  })

  // Sidebar navigation
  $('navViews').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-view]')
    if (!btn) return
    state.view = btn.dataset.view
    state.listId = null
    renderAll()
  })

  $('addListBtn').addEventListener('click', () => openListModal(null))
  $('navLists').addEventListener('click', (e) => {
    const editBtn = e.target.closest('[data-edit-list]')
    if (editBtn) {
      e.stopPropagation()
      openListModal(editBtn.dataset.editList)
      return
    }
    const row = e.target.closest('[data-list]')
    if (!row) return
    const id = row.dataset.list
    state.listId = state.listId === id ? null : id
    if (state.listId && state.view === 'done') state.view = 'all'
    renderAll()
  })

  // Todo Stage delegated clicks
  $('todoStage').addEventListener('click', async (e) => {
    const toggleGroup = e.target.closest('[data-toggle-group]')
    if (toggleGroup) {
      const k = toggleGroup.dataset.toggleGroup
      const current = state.collapsedGroups[k] !== undefined ? state.collapsedGroups[k] : k === 'completed_recent'
      state.collapsedGroups[k] = !current
      renderTodoStage()
      return
    }

    if (e.target.closest('[data-reschedule-overdue]')) {
      const data = await rpc('reschedule_overdue_today')
      applyData(data)
      renderAll()
      showToast(`✓ 已将 ${data.moved || 0} 条逾期任务顺延至今天`)
      return
    }

    if (e.target.closest('[data-clear-done]')) {
      if (!window.confirm('确定清空全部已完成的待办记录吗？')) return
      const data = await rpc('clear_completed')
      applyData(data)
      renderAll()
      showToast(`已清空 ${data.cleared || 0} 条已完成记录`)
      return
    }

    const doneBtn = e.target.closest('[data-toggle-done]')
    if (doneBtn) {
      e.stopPropagation()
      try {
        const data = await rpc('toggle_done', { id: doneBtn.dataset.toggleDone })
        applyData(data)
        renderAll()
        if (data.spawnedNext) {
          showToast(`✓ 已完成，并自动排期下一次：${data.spawnedNext.dueDate}`)
        }
      } catch (err) {
        showToast(err.message)
      }
      return
    }

    const testItemBtn = e.target.closest('[data-test-item]')
    if (testItemBtn) {
      e.stopPropagation()
      await triggerSystemNotificationTest(testItemBtn.dataset.testItem)
      return
    }

    const snoozeBtn = e.target.closest('[data-snooze-item]')
    if (snoozeBtn) {
      e.stopPropagation()
      try {
        const data = await rpc('snooze_todo', { id: snoozeBtn.dataset.snoozeItem, minutes: 10 })
        applyData(data)
        renderAll()
        showToast('⏰ 已设置 10 分钟后系统通知提醒')
      } catch (err) {
        showToast(err.message)
      }
      return
    }

    const delBtn = e.target.closest('[data-del-item]')
    if (delBtn) {
      e.stopPropagation()
      try {
        const data = await rpc('delete_todo', { id: delBtn.dataset.delItem })
        applyData(data)
        renderAll()
        showToast('已删除待办')
      } catch (err) {
        showToast(err.message)
      }
      return
    }

    const row = e.target.closest('[data-todo-id]')
    if (row) {
      state.selectedId = row.dataset.todoId
      renderTodoStage()
      renderInspector()
    }
  })

  // Inspector delegated events
  $('inspector').addEventListener('click', async (e) => {
    const item = state.items.find((t) => t.id === state.selectedId)
    if (!item) return

    if (e.target.closest('#closeInspBtn')) {
      state.selectedId = null
      renderTodoStage()
      renderInspector()
      return
    }
    if (e.target.closest('#inspToggleDone')) {
      const data = await rpc('toggle_done', { id: item.id })
      applyData(data)
      renderAll()
      return
    }
    if (e.target.closest('#inspSaveBtn')) {
      await saveInspectorChanges()
      return
    }
    if (e.target.closest('#inspDelBtn')) {
      if (!window.confirm(`确定删除「${item.title}」吗？`)) return
      const data = await rpc('delete_todo', { id: item.id })
      applyData(data)
      renderAll()
      showToast('已删除待办')
      return
    }
    if (e.target.closest('#inspClearDate')) {
      await saveInspectorChanges({ dueDate: null })
      return
    }
    if (e.target.closest('#inspClearRemind')) {
      await saveInspectorChanges({ remindAt: null })
      return
    }
    if (e.target.closest('#inspSendNotifyBtn')) {
      await triggerSystemNotificationTest(item.id)
      return
    }

    const inspDate = e.target.closest('[data-insp-date]')
    if (inspDate) {
      const k = inspDate.dataset.inspDate
      const next =
        k === 'today' ? toLocalDateStr(new Date()) : k === 'tomorrow' ? addDaysStr(1) : k === 'after2' ? addDaysStr(2) : nextMondayStr()
      await saveInspectorChanges({ dueDate: next })
      return
    }

    const inspRem = e.target.closest('[data-insp-rem]')
    if (inspRem) {
      const k = inspRem.dataset.inspRem
      let dt
      if (k === 'tom0930') {
        dt = new Date()
        dt.setDate(dt.getDate() + 1)
        dt.setHours(9, 30, 0, 0)
      } else {
        dt = new Date(Date.now() + Number(k) * 60_000)
      }
      await saveInspectorChanges({ dueDate: toLocalDateStr(dt), remindAt: toLocalDateTimeInput(dt) })
      return
    }

    if (e.target.closest('#inspAddSubBtn')) {
      const val = $('inspNewSub')?.value.trim()
      if (!val) return
      const nextSubs = [...(item.subtasks || []), { title: val, done: false }]
      await saveInspectorChanges({ subtasks: nextSubs, _silent: true })
      setTimeout(() => $('inspNewSub')?.focus(), 15)
      return
    }

    const subDel = e.target.closest('[data-sub-del]')
    if (subDel) {
      const sid = subDel.dataset.subDel
      const nextSubs = (item.subtasks || []).filter((s) => s.id !== sid)
      await saveInspectorChanges({ subtasks: nextSubs, _silent: true })
    }
  })

  $('inspector').addEventListener('change', async (e) => {
    const item = state.items.find((t) => t.id === state.selectedId)
    if (!item) return
    if (e.target.dataset.subToggle) {
      const data = await rpc('toggle_subtask', { id: item.id, subtaskId: e.target.dataset.subToggle })
      applyData(data)
      renderAll()
      return
    }
    if (['inspDueDate', 'inspRemindAt', 'inspPriority', 'inspRepeat', 'inspList'].includes(e.target.id)) {
      await saveInspectorChanges({ _silent: true })
      showToast('✓ 已自动保存')
    }
  })

  $('inspector').addEventListener('keydown', async (e) => {
    if (e.target.id === 'inspNewSub' && e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      $('inspAddSubBtn')?.click()
    }
  })

  // List Modal
  $('listColorPicker').addEventListener('click', (e) => {
    const sw = e.target.closest('[data-pick-color]')
    if (!sw) return
    state.pickedListColor = sw.dataset.pickColor
    document.querySelectorAll('#listColorPicker .color-swatch').forEach((el) => {
      el.classList.toggle('active', el.dataset.pickColor === state.pickedListColor)
    })
  })
  $('listCancelBtn').addEventListener('click', closeListModal)
  $('listModal').addEventListener('click', (e) => {
    if (e.target === $('listModal')) closeListModal()
  })
  $('listSaveBtn').addEventListener('click', async () => {
    const name = $('listNameInput').value.trim()
    if (!name) return showToast('请输入清单名称')
    try {
      const data = await rpc('upsert_list', {
        list: { id: state.editingListId || undefined, name, color: state.pickedListColor }
      })
      applyData(data)
      closeListModal()
      renderAll()
      showToast('✓ 清单已保存')
    } catch (err) {
      showToast(err.message)
    }
  })
  $('listDeleteBtn').addEventListener('click', async () => {
    if (!state.editingListId) return
    if (!window.confirm('删除清单不会删除其中的待办事项。确定删除吗？')) return
    const data = await rpc('delete_list', { id: state.editingListId })
    if (state.listId === state.editingListId) state.listId = null
    applyData(data)
    closeListModal()
    renderAll()
    showToast('已删除清单')
  })

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      $('searchInput').focus()
      $('searchInput').select()
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && state.selectedId) {
      e.preventDefault()
      saveInspectorChanges()
    } else if (e.key === 'Escape') {
      if ($('listModal').classList.contains('open')) closeListModal()
    }
  })

  window.addEventListener('focus', () => pollRevision())
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) pollRevision()
  })

  if (tb?.onAction) {
    tb.onAction((actionId) => {
      if (actionId === 'quick-add-todo') {
        $('quickTitle').focus()
      } else if (actionId === 'focus-today') {
        state.view = 'today'
        state.listId = null
        renderAll()
      }
    })
  }
  if (tb?.onMcpDataChanged) {
    tb.onMcpDataChanged(() => loadAll(true))
  }

  // Initialize default quick due date to today
  state.quickDueDate = toLocalDateStr(new Date())
  loadAll()
  pollTimer = setInterval(pollRevision, 2500)
})()
