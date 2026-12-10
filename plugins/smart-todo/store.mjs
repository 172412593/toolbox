import crypto from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const STORE_DIR = process.env.TB_SMART_TODO_DIR
  ? path.resolve(process.env.TB_SMART_TODO_DIR)
  : path.join(os.homedir(), '.toolbox-smart-todo')
export const STORE_FILE = path.join(STORE_DIR, 'todos.json')
export const BACKUP_FILE = path.join(STORE_DIR, 'todos.backup.json')
export const DAEMON_STATE_FILE = path.join(STORE_DIR, 'daemon.json')
export const DAEMON_LOG_FILE = path.join(STORE_DIR, 'daemon.log')

export const DEFAULT_LISTS = [
  { id: 'lst_work', name: '工作推进', color: '#3b82f6' },
  { id: 'lst_meeting', name: '会议沟通', color: '#f59e0b' },
  { id: 'lst_personal', name: '个人日常', color: '#10b981' },
  { id: 'lst_followup', name: '待跟进', color: '#8b5cf6' }
]

export function uid(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`
}

export function pad2(n) {
  return String(n).padStart(2, '0')
}

export function formatLocalDate(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

export function formatLocalDateTime(d) {
  return `${formatLocalDate(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export function parseDateTimeSafe(raw) {
  if (!raw) return null
  const s = String(raw).trim()
  if (!s) return null
  // Handle "YYYY-MM-DD HH:mm" or "YYYY-MM-DDTHH:mm" in local time
  const localMatch = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[T\s](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/)
  if (localMatch) {
    const dt = new Date(
      Number(localMatch[1]),
      Number(localMatch[2]) - 1,
      Number(localMatch[3]),
      Number(localMatch[4]),
      Number(localMatch[5]),
      Number(localMatch[6] || 0),
      0
    )
    return Number.isNaN(dt.getTime()) ? null : dt.toISOString()
  }
  const dt = new Date(s)
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString()
}

export function computeNextOccurrence(baseDateStr, baseRemindIso, repeat) {
  const validRepeats = new Set(['daily', 'weekdays', 'weekly', 'monthly'])
  if (!validRepeats.has(repeat)) return null

  const today = new Date()
  today.setHours(0, 0, 0, 0)

  let dateObj
  if (baseDateStr && /^\d{4}-\d{2}-\d{2}$/.test(baseDateStr)) {
    const [y, m, d] = baseDateStr.split('-').map(Number)
    dateObj = new Date(y, m - 1, d)
  } else if (baseRemindIso) {
    const r = new Date(baseRemindIso)
    dateObj = new Date(r.getFullYear(), r.getMonth(), r.getDate())
  } else {
    dateObj = new Date(today)
  }

  // Advance at least once from max(dateObj, today)
  if (dateObj < today) {
    dateObj = new Date(today)
  }

  const stepOnce = (d) => {
    const next = new Date(d)
    if (repeat === 'daily') {
      next.setDate(next.getDate() + 1)
    } else if (repeat === 'weekdays') {
      next.setDate(next.getDate() + 1)
      while (next.getDay() === 0 || next.getDay() === 6) {
        next.setDate(next.getDate() + 1)
      }
    } else if (repeat === 'weekly') {
      next.setDate(next.getDate() + 7)
    } else if (repeat === 'monthly') {
      const origDay = next.getDate()
      next.setMonth(next.getMonth() + 1, 1)
      const maxDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate()
      next.setDate(Math.min(origDay, maxDay))
    }
    return next
  }

  const nextDate = stepOnce(dateObj)
  const nextDueDate = formatLocalDate(nextDate)

  let nextRemindAt = null
  if (baseRemindIso) {
    const orig = new Date(baseRemindIso)
    if (!Number.isNaN(orig.getTime())) {
      const nr = new Date(
        nextDate.getFullYear(),
        nextDate.getMonth(),
        nextDate.getDate(),
        orig.getHours(),
        orig.getMinutes(),
        0,
        0
      )
      nextRemindAt = nr.toISOString()
    }
  }

  return { dueDate: nextDueDate, remindAt: nextRemindAt }
}

function createSeedStore() {
  const now = new Date()
  const todayStr = formatLocalDate(now)
  const tomorrow = new Date(now)
  tomorrow.setDate(tomorrow.getDate() + 1)
  const tomorrowStr = formatLocalDate(tomorrow)
  const iso = now.toISOString()

  return {
    version: 1,
    revision: 1,
    lastEvent: null,
    lists: DEFAULT_LISTS.map((l) => ({ ...l })),
    items: [
      {
        id: 'todo_demo_1',
        title: '体验系统级交互通知：点右侧铃铛可立即测试，在通知里点「✓ 已完成」将自动打勾',
        note: '你可以为任意待办设置定时提醒；即使最小化 ToolBox 到托盘，后台守护进程也会准时弹出原生系统通知。',
        dueDate: todayStr,
        remindAt: null,
        remindedAt: null,
        snoozeCount: 0,
        repeat: 'none',
        priority: 'high',
        listId: 'lst_work',
        subtasks: [
          { id: 'sub_demo_1', title: '点击工具栏「发送测试通知」或本条目的测试铃铛', done: false },
          { id: 'sub_demo_2', title: '在弹出的系统通知里点击「✓ 已完成」按钮', done: false }
        ],
        done: false,
        completedAt: null,
        completedVia: null,
        createdAt: iso,
        updatedAt: iso
      },
      {
        id: 'todo_demo_2',
        title: '整理明日工作安排与会议要点',
        note: '支持按日期自动分组，顶部输入如「明天 10:00 开评审会」还能自动识别提醒时间。',
        dueDate: tomorrowStr,
        remindAt: null,
        remindedAt: null,
        snoozeCount: 0,
        repeat: 'none',
        priority: 'medium',
        listId: 'lst_meeting',
        subtasks: [],
        done: false,
        completedAt: null,
        completedVia: null,
        createdAt: iso,
        updatedAt: iso
      }
    ]
  }
}

export function ensureStoreDir() {
  mkdirSync(STORE_DIR, { recursive: true })
}

export function loadStore() {
  ensureStoreDir()
  if (!existsSync(STORE_FILE)) {
    const seed = createSeedStore()
    saveStore(seed)
    return seed
  }
  try {
    const parsed = JSON.parse(readFileSync(STORE_FILE, 'utf-8'))
    return {
      version: 1,
      revision: Number(parsed.revision) || 1,
      lastEvent: parsed.lastEvent || null,
      lists: Array.isArray(parsed.lists) ? parsed.lists : DEFAULT_LISTS.map((l) => ({ ...l })),
      items: Array.isArray(parsed.items) ? parsed.items : []
    }
  } catch {
    if (existsSync(BACKUP_FILE)) {
      try {
        const bak = JSON.parse(readFileSync(BACKUP_FILE, 'utf-8'))
        if (bak && Array.isArray(bak.items)) {
          return {
            version: 1,
            revision: Number(bak.revision) || 1,
            lastEvent: bak.lastEvent || null,
            lists: Array.isArray(bak.lists) ? bak.lists : DEFAULT_LISTS.map((l) => ({ ...l })),
            items: bak.items
          }
        }
      } catch {
        // fall through
      }
    }
    return { version: 1, revision: 1, lastEvent: null, lists: DEFAULT_LISTS.map((l) => ({ ...l })), items: [] }
  }
}

export function saveStore(store, eventInfo = null) {
  ensureStoreDir()
  store.revision = (Number(store.revision) || 0) + 1
  if (eventInfo) {
    store.lastEvent = {
      ...eventInfo,
      revision: store.revision,
      at: new Date().toISOString()
    }
  }
  if (existsSync(STORE_FILE)) {
    try {
      copyFileSync(STORE_FILE, BACKUP_FILE)
    } catch {
      // ignore
    }
  }
  const tmpFile = `${STORE_FILE}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmpFile, JSON.stringify(store, null, 2), 'utf-8')
  renameSync(tmpFile, STORE_FILE)
  return store
}

export function normalizeSubtasks(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((s) => s && typeof s === 'object')
    .map((s) => ({
      id: typeof s.id === 'string' && s.id.trim() ? s.id.trim() : uid('sub'),
      title: String(s.title ?? '').trim().slice(0, 160),
      done: Boolean(s.done)
    }))
    .filter((s) => s.title)
}

export function normalizeTodo(raw, existing = null) {
  const title = String(raw.title ?? existing?.title ?? '').trim().slice(0, 200)
  if (!title) throw new Error('待办标题不能为空')

  const validPriority = new Set(['high', 'medium', 'low'])
  const validRepeat = new Set(['none', 'daily', 'weekdays', 'weekly', 'monthly'])
  const now = new Date().toISOString()

  let remindAt = existing?.remindAt ?? null
  let remindedAt = existing?.remindedAt ?? null
  if (raw.remindAt !== undefined) {
    const parsed = raw.remindAt ? parseDateTimeSafe(raw.remindAt) : null
    if (parsed !== existing?.remindAt) {
      remindedAt = null // reset reminder sent state whenever reminder time changes
    }
    remindAt = parsed
  }

  let dueDate = existing?.dueDate ?? null
  if (raw.dueDate !== undefined) {
    const s = String(raw.dueDate || '').trim()
    dueDate = /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null
  }
  // If reminder is set but dueDate is empty, infer dueDate from reminder date
  if (!dueDate && remindAt) {
    const rd = new Date(remindAt)
    if (!Number.isNaN(rd.getTime())) {
      dueDate = formatLocalDate(rd)
    }
  }

  const done = typeof raw.done === 'boolean' ? raw.done : Boolean(existing?.done)
  const completedAt = done ? existing?.completedAt || raw.completedAt || now : null
  const completedVia = done ? raw.completedVia ?? existing?.completedVia ?? 'ui' : null

  return {
    id: existing?.id || (typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : uid('todo')),
    title,
    note: String(raw.note ?? existing?.note ?? '').slice(0, 4000),
    dueDate,
    remindAt,
    remindedAt: raw.remindedAt !== undefined ? raw.remindedAt : remindedAt,
    snoozeCount: Number(raw.snoozeCount ?? existing?.snoozeCount ?? 0) || 0,
    repeat: validRepeat.has(raw.repeat) ? raw.repeat : existing?.repeat || 'none',
    priority: validPriority.has(raw.priority) ? raw.priority : existing?.priority || 'medium',
    listId:
      raw.listId !== undefined
        ? raw.listId
          ? String(raw.listId).trim()
          : null
        : existing?.listId ?? null,
    subtasks: raw.subtasks !== undefined ? normalizeSubtasks(raw.subtasks) : existing?.subtasks || [],
    done,
    completedAt,
    completedVia,
    createdAt: existing?.createdAt || raw.createdAt || now,
    updatedAt: now
  }
}

export function completeTodoInStore(store, todoId, done = true, via = 'ui') {
  const item = store.items.find((t) => t.id === todoId)
  if (!item) return { item: null, spawnedNext: null }

  const wasDone = Boolean(item.done)
  item.done = Boolean(done)
  const now = new Date().toISOString()
  item.updatedAt = now

  let spawnedNext = null
  if (item.done) {
    item.completedAt = now
    item.completedVia = via
    // If transitioning from pending -> done on a repeating todo, create next occurrence automatically
    if (!wasDone && item.repeat && item.repeat !== 'none') {
      const nextOcc = computeNextOccurrence(item.dueDate, item.remindAt, item.repeat)
      if (nextOcc) {
        spawnedNext = {
          id: uid('todo'),
          title: item.title,
          note: item.note,
          dueDate: nextOcc.dueDate,
          remindAt: nextOcc.remindAt,
          remindedAt: null,
          snoozeCount: 0,
          repeat: item.repeat,
          priority: item.priority,
          listId: item.listId,
          subtasks: (item.subtasks || []).map((s) => ({ id: uid('sub'), title: s.title, done: false })),
          done: false,
          completedAt: null,
          completedVia: null,
          createdAt: now,
          updatedAt: now
        }
        store.items.unshift(spawnedNext)
      }
    }
  } else {
    item.completedAt = null
    item.completedVia = null
  }

  return { item, spawnedNext }
}

export function snoozeTodoInStore(store, todoId, minutes = 10) {
  const item = store.items.find((t) => t.id === todoId)
  if (!item) return null
  const mins = Math.max(1, Math.min(10080, Number(minutes) || 10))
  const nextTime = new Date(Date.now() + mins * 60_000)
  item.done = false
  item.completedAt = null
  item.completedVia = null
  item.remindAt = nextTime.toISOString()
  item.remindedAt = null
  item.snoozeCount = (Number(item.snoozeCount) || 0) + 1
  if (!item.dueDate) {
    item.dueDate = formatLocalDate(nextTime)
  }
  item.updatedAt = new Date().toISOString()
  return item
}
