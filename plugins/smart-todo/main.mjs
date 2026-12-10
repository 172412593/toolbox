import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DAEMON_STATE_FILE,
  STORE_DIR,
  STORE_FILE,
  completeTodoInStore,
  ensureStoreDir,
  formatLocalDate,
  loadStore,
  normalizeTodo,
  saveStore,
  snoozeTodoInStore,
  uid
} from './store.mjs'

const DAEMON_VERSION = '1.0.2'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const RUNTIME_FILES = ['store.mjs', 'reminder-daemon.mjs', 'toast-bridge.ps1', 'notify-icon.png']

// Stage daemon runtime scripts outside the ToolBox plugins install folder so Windows
// NEVER locks AppData\Roaming\tool-box\plugins\ext-smart-todo during plugin updates or uninstalls.
function prepareIsolatedDaemonScript() {
  ensureStoreDir()
  const runtimeRoot = path.join(STORE_DIR, 'runtime')
  const runtimeDir = path.join(runtimeRoot, `v${DAEMON_VERSION}`)
  mkdirSync(runtimeDir, { recursive: true })
  for (const fileName of RUNTIME_FILES) {
    const src = path.join(__dirname, fileName)
    const dst = path.join(runtimeDir, fileName)
    if (existsSync(src)) {
      copyFileSync(src, dst)
    }
  }
  // Best-effort cleanup of older runtime staging folders
  try {
    for (const ent of readdirSync(runtimeRoot, { withFileTypes: true })) {
      if (ent.isDirectory() && ent.name !== `v${DAEMON_VERSION}`) {
        try {
          rmSync(path.join(runtimeRoot, ent.name), { recursive: true, force: true })
        } catch {
          // ignore if an old process is still exiting
        }
      }
    }
  } catch {
    // ignore
  }
  return path.join(runtimeDir, 'reminder-daemon.mjs')
}

function httpJson(port, method, reqPath, body = null, timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        timeout: timeoutMs,
        headers: data
          ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }
          : {}
      },
      (res) => {
        let buf = ''
        res.on('data', (c) => (buf += c))
        res.on('end', () => {
          try {
            resolve(JSON.parse(buf || '{}'))
          } catch {
            resolve({ ok: false })
          }
        })
      }
    )
    req.on('error', reject)
    req.on('timeout', () => {
      req.destroy(new Error('timeout'))
    })
    if (data) req.write(data)
    req.end()
  })
}

async function probeDaemon() {
  if (!existsSync(DAEMON_STATE_FILE)) return null
  try {
    const info = JSON.parse(readFileSync(DAEMON_STATE_FILE, 'utf-8'))
    if (!info || !info.port) return null
    const health = await httpJson(info.port, 'GET', '/health', null, 700)
    if (health && health.ok) {
      return { ...info, ...health, running: true }
    }
  } catch {
    // not alive
  }
  return null
}

async function ensureDaemon(forceRestart = false) {
  const expectedRuntimeScript = path.join(STORE_DIR, 'runtime', `v${DAEMON_VERSION}`, 'reminder-daemon.mjs')
  const existing = await probeDaemon()
  const sameScript =
    existing?.scriptPath && path.resolve(existing.scriptPath) === path.resolve(expectedRuntimeScript)
  if (existing && !forceRestart && existing.version === DAEMON_VERSION && sameScript) {
    return existing
  }
  if (existing && (forceRestart || existing.version !== DAEMON_VERSION || !sameScript)) {
    try {
      await httpJson(existing.port, 'POST', '/shutdown', null, 800)
    } catch {
      // ignore
    }
    await new Promise((r) => setTimeout(r, 250))
  }

  const stagedDaemonScript = prepareIsolatedDaemonScript()
  const child = spawn(process.execPath, [stagedDaemonScript], {
    cwd: STORE_DIR,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env }
  })
  child.unref()

  // Wait up to 3.5s for daemon HTTP endpoint & WinRT bridge to come up
  const deadline = Date.now() + 3500
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 180))
    const status = await probeDaemon()
    if (status && status.running) {
      return status
    }
  }
  return { running: false, pid: null, port: null, psBridgeReady: false }
}

async function notifyDaemon(reqPath, body = null) {
  const d = await ensureDaemon(false)
  if (!d?.running || !d.port) return { ok: false, error: '后台提醒守护进程未就绪' }
  return await httpJson(d.port, 'POST', reqPath, body, 2500)
}

function buildStats(items) {
  const todayStr = formatLocalDate(new Date())
  let pending = 0
  let done = 0
  let today = 0
  let overdue = 0
  let upcoming = 0
  let unscheduled = 0
  let activeReminders = 0

  for (const item of items) {
    if (item.done) {
      done += 1
      continue
    }
    pending += 1
    if (!item.dueDate) {
      unscheduled += 1
    } else if (item.dueDate < todayStr) {
      overdue += 1
    } else if (item.dueDate === todayStr) {
      today += 1
    } else {
      upcoming += 1
    }
    if (item.remindAt) {
      const rm = new Date(item.remindAt).getTime()
      const sent = item.remindedAt ? new Date(item.remindedAt).getTime() : 0
      if (!Number.isNaN(rm) && (!sent || sent < rm)) {
        activeReminders += 1
      }
    }
  }

  return { pending, done, today, overdue, upcoming, unscheduled, activeReminders, total: items.length }
}

function buildPayload(store, daemonStatus, extra = {}) {
  return {
    ok: true,
    storeFile: STORE_FILE,
    today: formatLocalDate(new Date()),
    revision: store.revision,
    lastEvent: store.lastEvent || null,
    lists: store.lists,
    items: store.items,
    stats: buildStats(store.items),
    daemon: daemonStatus
      ? {
          running: Boolean(daemonStatus.running),
          pid: daemonStatus.pid || null,
          psBridgeReady: Boolean(daemonStatus.psBridgeReady),
          lastToastError: daemonStatus.lastToastError || null
        }
      : { running: false, pid: null, psBridgeReady: false, lastToastError: null },
    ...extra
  }
}

async function handleAction(payload) {
  const action = String(payload.action || 'list').trim()

  if (action === 'poll_revision') {
    const store = loadStore()
    const clientRev = Number(payload.revision) || 0
    if (clientRev === store.revision) {
      const daemon = await probeDaemon()
      return {
        ok: true,
        changed: false,
        revision: store.revision,
        daemon: daemon
          ? {
              running: Boolean(daemon.running),
              pid: daemon.pid || null,
              psBridgeReady: Boolean(daemon.psBridgeReady),
              lastToastError: daemon.lastToastError || null
            }
          : { running: false, pid: null, psBridgeReady: false, lastToastError: null }
      }
    }
    const daemon = await ensureDaemon(false)
    return buildPayload(store, daemon, { changed: true })
  }

  if (action === 'list') {
    const store = loadStore()
    const daemon = await ensureDaemon(false)
    return buildPayload(store, daemon)
  }

  if (action === 'restart_daemon') {
    const store = loadStore()
    const daemon = await ensureDaemon(true)
    return buildPayload(store, daemon)
  }

  if (action === 'upsert_todo') {
    const store = loadStore()
    const raw = payload.todo || payload
    const idx = raw.id ? store.items.findIndex((t) => t.id === raw.id) : -1
    const existing = idx !== -1 ? store.items[idx] : null
    const normalized = normalizeTodo(raw, existing)
    if (idx !== -1) {
      store.items[idx] = normalized
    } else {
      store.items.unshift(normalized)
    }
    saveStore(store)
    const daemon = await ensureDaemon(false)
    if (daemon?.running && daemon.port && normalized.remindAt) {
      httpJson(daemon.port, 'POST', '/check').catch(() => {})
    }
    return buildPayload(store, daemon, { item: normalized })
  }

  if (action === 'toggle_done') {
    const store = loadStore()
    const id = String(payload.id || '').trim()
    const existing = store.items.find((t) => t.id === id)
    if (!existing) throw new Error('待办事项不存在')
    const targetDone = typeof payload.done === 'boolean' ? payload.done : !existing.done
    const { item, spawnedNext } = completeTodoInStore(store, id, targetDone, 'ui')
    saveStore(store)
    const daemon = await probeDaemon()
    if (targetDone && daemon?.running && daemon.port) {
      httpJson(daemon.port, 'POST', '/remove', { todoId: id }).catch(() => {})
    }
    return buildPayload(store, daemon, { item, spawnedNext })
  }

  if (action === 'toggle_subtask') {
    const store = loadStore()
    const id = String(payload.id || '').trim()
    const subId = String(payload.subtaskId || '').trim()
    const item = store.items.find((t) => t.id === id)
    if (!item) throw new Error('待办事项不存在')
    const sub = (item.subtasks || []).find((s) => s.id === subId)
    if (sub) {
      sub.done = !sub.done
      item.updatedAt = new Date().toISOString()
      saveStore(store)
    }
    const daemon = await probeDaemon()
    return buildPayload(store, daemon, { item })
  }

  if (action === 'snooze_todo') {
    const store = loadStore()
    const id = String(payload.id || '').trim()
    const minutes = Number(payload.minutes) || 10
    const item = snoozeTodoInStore(store, id, minutes)
    if (!item) throw new Error('待办事项不存在')
    saveStore(store)
    const daemon = await ensureDaemon(false)
    return buildPayload(store, daemon, { item })
  }

  if (action === 'reschedule_overdue_today') {
    const store = loadStore()
    const todayStr = formatLocalDate(new Date())
    let moved = 0
    const nowIso = new Date().toISOString()
    for (const item of store.items) {
      if (!item.done && item.dueDate && item.dueDate < todayStr) {
        item.dueDate = todayStr
        item.updatedAt = nowIso
        moved += 1
      }
    }
    if (moved > 0) saveStore(store)
    const daemon = await probeDaemon()
    return buildPayload(store, daemon, { moved })
  }

  if (action === 'delete_todo') {
    const store = loadStore()
    const id = String(payload.id || '').trim()
    store.items = store.items.filter((t) => t.id !== id)
    saveStore(store)
    const daemon = await probeDaemon()
    if (daemon?.running && daemon.port) {
      httpJson(daemon.port, 'POST', '/remove', { todoId: id }).catch(() => {})
    }
    return buildPayload(store, daemon, { deletedId: id })
  }

  if (action === 'clear_completed') {
    const store = loadStore()
    const before = store.items.length
    store.items = store.items.filter((t) => !t.done)
    const cleared = before - store.items.length
    if (cleared > 0) saveStore(store)
    const daemon = await probeDaemon()
    return buildPayload(store, daemon, { cleared })
  }

  if (action === 'upsert_list') {
    const store = loadStore()
    const raw = payload.list || payload
    const name = String(raw.name || '').trim().slice(0, 28)
    if (!name) throw new Error('清单名称不能为空')
    const color = /^#[0-9a-fA-F]{6}$/.test(String(raw.color || '')) ? String(raw.color) : '#3b82f6'
    const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : ''
    const idx = id ? store.lists.findIndex((l) => l.id === id) : -1
    let listObj
    if (idx !== -1) {
      store.lists[idx] = { ...store.lists[idx], name, color }
      listObj = store.lists[idx]
    } else {
      listObj = { id: uid('lst'), name, color }
      store.lists.push(listObj)
    }
    saveStore(store)
    const daemon = await probeDaemon()
    return buildPayload(store, daemon, { list: listObj })
  }

  if (action === 'delete_list') {
    const store = loadStore()
    const id = String(payload.id || '').trim()
    store.lists = store.lists.filter((l) => l.id !== id)
    for (const item of store.items) {
      if (item.listId === id) item.listId = null
    }
    saveStore(store)
    const daemon = await probeDaemon()
    return buildPayload(store, daemon, { deletedListId: id })
  }

  if (action === 'test_notify') {
    const store = loadStore()
    const todoId = String(payload.todoId || '').trim()
    let target = todoId ? store.items.find((t) => t.id === todoId) : null
    if (!target) {
      // Pick first pending todo if user wants a real interactive test, or pure test payload
      target = store.items.find((t) => !t.done) || null
    }
    const notifyPayload = target
      ? {
          todoId: target.id,
          title: `⏰ ${target.title}`,
          body: target.note?.trim() || '这是实时系统通知测试：点击下方「✓ 已完成」将立刻同步勾选该待办！',
          sub: `${target.dueDate || '未排期'} · 点击「✓ 已完成」可自动打勾`
        }
      : {
          todoId: '__test__',
          title: '⏰ ToolBox 系统级待办提醒测试',
          body: '通知桥接运行正常！点击下方「✓ 已完成」或「10分钟后」按钮可测试实时回调。',
          sub: 'ToolBox 日程待办 · 系统级通知'
        }

    const res = await notifyDaemon('/notify', notifyPayload)
    if (!res?.ok) throw new Error(res?.error || '发送系统通知失败')
    const daemon = await probeDaemon()
    return buildPayload(store, daemon, { testedTodoId: notifyPayload.todoId })
  }

  // ---- MCP Tools ----
  if (action === 'mcp_list') {
    const store = loadStore()
    const scope = String(payload.scope || 'pending').trim()
    const todayStr = formatLocalDate(new Date())
    let items = store.items
    if (scope === 'pending') items = items.filter((t) => !t.done)
    else if (scope === 'today') items = items.filter((t) => !t.done && t.dueDate === todayStr)
    else if (scope === 'overdue') items = items.filter((t) => !t.done && t.dueDate && t.dueDate < todayStr)
    else if (scope === 'done') items = items.filter((t) => t.done)
    return {
      ok: true,
      today: todayStr,
      scope,
      stats: buildStats(store.items),
      items: items.slice(0, 60)
    }
  }

  if (action === 'mcp_add') {
    const store = loadStore()
    let remindAt = payload.remindAt || null
    if (!remindAt && Number(payload.remindInMinutes) > 0) {
      remindAt = new Date(Date.now() + Number(payload.remindInMinutes) * 60_000).toISOString()
    }
    const dueDate = payload.dueDate !== undefined ? payload.dueDate : remindAt ? undefined : formatLocalDate(new Date())
    const normalized = normalizeTodo({
      title: payload.title,
      dueDate,
      remindAt,
      priority: payload.priority || 'medium',
      repeat: payload.repeat || 'none',
      note: payload.note || '',
      listId: payload.listId || null
    })
    store.items.unshift(normalized)
    saveStore(store)
    if (normalized.remindAt) {
      const daemon = await ensureDaemon(false)
      if (daemon?.running && daemon.port) {
        httpJson(daemon.port, 'POST', '/check').catch(() => {})
      }
    }
    return { ok: true, todo: normalized }
  }

  if (action === 'mcp_complete') {
    const store = loadStore()
    const id = String(payload.id || '').trim()
    const done = typeof payload.done === 'boolean' ? payload.done : true
    const { item, spawnedNext } = completeTodoInStore(store, id, done, 'mcp')
    if (!item) throw new Error(`未找到 ID 为 ${id} 的待办事项`)
    saveStore(store)
    return { ok: true, todo: item, spawnedNext }
  }

  throw new Error(`未知操作: ${action}`)
}

async function main() {
  let raw = ''
  for await (const chunk of process.stdin) {
    raw += chunk.toString('utf-8')
  }
  const payload = raw.trim() ? JSON.parse(raw) : {}
  const result = await handleAction(payload)
  process.stdout.write(`__TOOLBOX_RESULT__:${JSON.stringify(result)}\n`)
}

main().catch((err) => {
  process.stdout.write(
    `__TOOLBOX_RESULT__:${JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) })}\n`
  )
  process.exitCode = 1
})
