import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DAEMON_LOG_FILE,
  DAEMON_STATE_FILE,
  completeTodoInStore,
  ensureStoreDir,
  loadStore,
  saveStore,
  snoozeTodoInStore
} from './store.mjs'

const DAEMON_VERSION = '1.0.2'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const TOAST_SCRIPT = path.join(__dirname, 'toast-bridge.ps1')
const ICON_PATH = path.join(__dirname, 'notify-icon.png')

const PRIORITY_LABEL = { high: '高优先', medium: '中优先', low: '低优先' }
const REPEAT_LABEL = { none: '', daily: '每天重复', weekdays: '工作日重复', weekly: '每周重复', monthly: '每月重复' }

function log(msg) {
  try {
    ensureStoreDir()
    const line = `[${new Date().toISOString()}] ${msg}\n`
    appendFileSync(DAEMON_LOG_FILE, line, 'utf-8')
  } catch {
    // ignore log failures
  }
}

function shortTag(id) {
  return crypto.createHash('md5').update(String(id || Date.now())).digest('hex').slice(0, 14)
}

function parseQueryArgs(raw) {
  const out = {}
  for (const part of String(raw || '').split('&')) {
    const idx = part.indexOf('=')
    if (idx === -1) continue
    const k = decodeURIComponent(part.slice(0, idx))
    const v = decodeURIComponent(part.slice(idx + 1))
    out[k] = v
  }
  return out
}

// ============================================================================
// Persistent Windows WinRT Toast Bridge (instant < 50ms delivery + callbacks)
// ============================================================================

let psChild = null
let psReady = false
let psBuffer = ''
const pendingQueue = []
let lastToastError = null
let sentCount = 0

function startWindowsToastBridge() {
  if (process.platform !== 'win32') return
  if (psChild && !psChild.killed && psChild.exitCode === null) return

  psReady = false
  psBuffer = ''
  log('Starting Windows WinRT toast-bridge.ps1')

  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    TOAST_SCRIPT,
    '-AppId',
    'ToolBox.SmartTodo',
    '-DisplayName',
    'ToolBox 待办提醒'
  ]
  if (existsSync(ICON_PATH)) {
    args.push('-IconPath', ICON_PATH)
  }

  psChild = spawn('powershell.exe', args, {
    cwd: path.dirname(DAEMON_STATE_FILE),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  })

  psChild.stdout.setEncoding('utf-8')
  psChild.stdout.on('data', (chunk) => {
    psBuffer += chunk
    let idx
    while ((idx = psBuffer.indexOf('\n')) !== -1) {
      const line = psBuffer.slice(0, idx).trim()
      psBuffer = psBuffer.slice(idx + 1)
      if (!line) continue
      handleBridgeLine(line)
    }
  })

  psChild.stderr.setEncoding('utf-8')
  psChild.stderr.on('data', (chunk) => {
    const s = chunk.trim()
    if (s) log(`toast-bridge stderr: ${s.slice(0, 400)}`)
  })

  psChild.on('exit', (code) => {
    log(`toast-bridge exited (code=${code})`)
    psReady = false
    psChild = null
  })
}

function flushBridgeQueue() {
  if (!psChild || !psReady || !psChild.stdin?.writable) return
  while (pendingQueue.length > 0) {
    const cmd = pendingQueue.shift()
    try {
      psChild.stdin.write(`${JSON.stringify(cmd)}\n`, 'utf-8')
    } catch (err) {
      log(`write bridge failed: ${err.message}`)
      break
    }
  }
}

function sendBridgeCommand(cmd) {
  if (process.platform !== 'win32') return
  startWindowsToastBridge()
  pendingQueue.push(cmd)
  flushBridgeQueue()
}

function handleNotificationActivation(argsStr, fallbackTodoId) {
  const params = parseQueryArgs(argsStr)
  const action = params.action || 'open'
  const todoId = params.id || fallbackTodoId || ''
  log(`Notification activated: action=${action}, todoId=${todoId}, raw=${argsStr}`)

  if (!todoId || todoId === '__test__') {
    const store = loadStore()
    saveStore(store, {
      type: 'test_clicked',
      action,
      message:
        action === 'complete'
          ? '测试通知回调成功！你点击了「✓ 已完成」按钮'
          : action === 'snooze'
            ? `测试通知回调成功！你点击了「${params.minutes || 10}分钟后提醒」`
            : '测试通知已点击响应'
    })
    return
  }

  const store = loadStore()
  if (action === 'complete') {
    const { item, spawnedNext } = completeTodoInStore(store, todoId, true, 'notification')
    if (item) {
      saveStore(store, {
        type: 'completed_from_notification',
        todoId: item.id,
        title: item.title,
        spawnedNextId: spawnedNext?.id || null,
        message: spawnedNext
          ? `已通过系统通知完成「${item.title}」，并自动排期下一次重复任务`
          : `已通过系统通知完成「${item.title}」`
      })
      log(`Marked todo done via notification: ${item.id} (${item.title})`)
    }
    return
  }

  if (action === 'snooze') {
    const mins = Number(params.minutes) || 10
    const item = snoozeTodoInStore(store, todoId, mins)
    if (item) {
      saveStore(store, {
        type: 'snoozed_from_notification',
        todoId: item.id,
        title: item.title,
        minutes: mins,
        remindAt: item.remindAt,
        message: `已将「${item.title}」推迟 ${mins} 分钟后再次提醒`
      })
      log(`Snoozed todo ${item.id} by ${mins}m -> ${item.remindAt}`)
    }
    return
  }

  // Body click ('open')
  const found = store.items.find((t) => t.id === todoId)
  if (found) {
    saveStore(store, {
      type: 'opened_from_notification',
      todoId: found.id,
      title: found.title,
      message: `正在查看待办「${found.title}」`
    })
  }
}

function handleBridgeLine(line) {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (msg.event === 'ready') {
    psReady = true
    lastToastError = null
    log(`toast-bridge ready (${msg.detail})`)
    flushBridgeQueue()
    return
  }
  if (msg.event === 'shown') {
    sentCount += 1
    log(`Toast shown: tag=${msg.tag} todoId=${msg.todoId}`)
    return
  }
  if (msg.event === 'activated') {
    handleNotificationActivation(msg.detail, msg.todoId)
    return
  }
  if (msg.event === 'failed' || msg.event === 'error') {
    lastToastError = msg.detail || 'Toast failed'
    log(`Toast error (${msg.event}): ${lastToastError}`)
  }
}

// ============================================================================
// macOS Interactive Notification Support (darwin)
// ============================================================================

function fireMacInteractiveNotification(payload) {
  const title = String(payload.title || '待办提醒').replace(/["\\]/g, ' ')
  const body = String(payload.body || '').replace(/["\\]/g, ' ')
  const todoId = String(payload.todoId || '')

  // Non-blocking AppleScript interactive alert so macOS users also get "已完成" / "10分钟后" buttons
  const script = `
    display notification "${body || title}" with title "ToolBox 待办提醒" subtitle "${title}" sound name "Glass"
    set res to button returned of (display alert "⏰ ${title}" message "${body || '定时提醒时间到，请选择处理方式：'}" buttons {"稍后忽略", "10分钟后", "✓ 已完成"} default button "✓ 已完成" giving up after 120)
    return res
  `
  const child = spawn('osascript', ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  child.stdout.on('data', (c) => {
    out += c.toString('utf-8')
  })
  child.on('exit', () => {
    const choice = out.trim()
    if (choice === '✓ 已完成') {
      handleNotificationActivation(`action=complete&id=${encodeURIComponent(todoId)}`, todoId)
    } else if (choice === '10分钟后') {
      handleNotificationActivation(`action=snooze&minutes=10&id=${encodeURIComponent(todoId)}`, todoId)
    }
  })
}

function dispatchOsNotification(payload) {
  if (process.platform === 'win32') {
    sendBridgeCommand({
      cmd: 'show',
      tag: shortTag(payload.todoId || Date.now()),
      todoId: payload.todoId || '__test__',
      title: payload.title || '待办提醒',
      body: payload.body || '',
      sub: payload.sub || 'ToolBox 日程待办'
    })
    return
  }
  if (process.platform === 'darwin') {
    fireMacInteractiveNotification(payload)
  }
}

// ============================================================================
// Reminder Scheduler Loop
// ============================================================================

function checkDueReminders() {
  try {
    const store = loadStore()
    const nowMs = Date.now()
    let dirty = false

    for (const item of store.items) {
      if (item.done || !item.remindAt) continue
      const remindMs = new Date(item.remindAt).getTime()
      if (Number.isNaN(remindMs)) continue
      // Already fired for this scheduled timestamp?
      if (item.remindedAt && new Date(item.remindedAt).getTime() >= remindMs) continue
      // Due now (ignore reminders older than 24h to avoid storming ancient missed ones unless within 24h)
      if (remindMs <= nowMs) {
        item.remindedAt = new Date().toISOString()
        dirty = true

        const parts = []
        if (item.note && item.note.trim()) {
          parts.push(item.note.trim().slice(0, 120))
        } else {
          parts.push('定时提醒时间已到，可直接点击下方按钮标记完成或推迟。')
        }
        const subParts = [PRIORITY_LABEL[item.priority] || '中优先']
        if (item.dueDate) subParts.push(item.dueDate)
        if (REPEAT_LABEL[item.repeat]) subParts.push(REPEAT_LABEL[item.repeat])
        if (item.snoozeCount > 0) subParts.push(`第 ${item.snoozeCount + 1} 次提醒`)

        dispatchOsNotification({
          todoId: item.id,
          title: `⏰ ${item.title}`,
          body: parts.join('\n'),
          sub: subParts.join(' · ')
        })
      }
    }

    if (dirty) {
      saveStore(store)
    }
  } catch (err) {
    log(`checkDueReminders error: ${err.message}`)
  }
}

// ============================================================================
// Local Control HTTP Server (127.0.0.1 ephemeral port for instant trigger/ping)
// ============================================================================

let serverPort = 0

function writeDaemonState() {
  try {
    ensureStoreDir()
    writeFileSync(
      DAEMON_STATE_FILE,
      JSON.stringify(
        {
          pid: process.pid,
          version: DAEMON_VERSION,
          scriptPath: fileURLToPath(import.meta.url),
          port: serverPort,
          platform: process.platform,
          startedAt,
          heartbeatAt: new Date().toISOString(),
          psBridgeReady: psReady,
          sentCount,
          lastToastError
        },
        null,
        2
      ),
      'utf-8'
    )
  } catch {
    // ignore
  }
}

const startedAt = new Date().toISOString()

const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  const url = new URL(req.url || '/', 'http://127.0.0.1')

  if (url.pathname === '/health' && req.method === 'GET') {
    return res.end(
      JSON.stringify({
        ok: true,
        pid: process.pid,
        version: DAEMON_VERSION,
        port: serverPort,
        psBridgeReady: psReady,
        sentCount,
        lastToastError
      })
    )
  }

  if (url.pathname === '/shutdown' && req.method === 'POST') {
    res.end(JSON.stringify({ ok: true }))
    cleanupAndExit(0)
    return
  }

  if (url.pathname === '/notify' && req.method === 'POST') {
    let raw = ''
    req.on('data', (c) => {
      raw += c.toString('utf-8')
    })
    req.on('end', () => {
      try {
        const body = raw ? JSON.parse(raw) : {}
        dispatchOsNotification(body)
        res.end(JSON.stringify({ ok: true, dispatched: true }))
      } catch (err) {
        res.statusCode = 400
        res.end(JSON.stringify({ ok: false, error: err.message }))
      }
    })
    return
  }

  if (url.pathname === '/remove' && req.method === 'POST') {
    let raw = ''
    req.on('data', (c) => {
      raw += c.toString('utf-8')
    })
    req.on('end', () => {
      try {
        const body = raw ? JSON.parse(raw) : {}
        if (body.todoId) {
          sendBridgeCommand({ cmd: 'remove', tag: shortTag(body.todoId) })
        }
        res.end(JSON.stringify({ ok: true }))
      } catch (err) {
        res.statusCode = 400
        res.end(JSON.stringify({ ok: false, error: err.message }))
      }
    })
    return
  }

  if (url.pathname === '/check' && req.method === 'POST') {
    checkDueReminders()
    res.end(JSON.stringify({ ok: true }))
    return
  }

  res.statusCode = 404
  res.end(JSON.stringify({ ok: false, error: 'not found' }))
})

function cleanupAndExit(code = 0) {
  try {
    if (psChild && !psChild.killed) {
      try {
        psChild.stdin?.write('{"cmd":"quit"}\n')
      } catch {}
      psChild.kill()
    }
  } catch {}
  try {
    server.close()
  } catch {}
  process.exit(code)
}

process.on('SIGTERM', () => cleanupAndExit(0))
process.on('SIGINT', () => cleanupAndExit(0))

// Prevent duplicate daemons if another healthy one is already running
async function abortIfAlreadyRunning() {
  if (!existsSync(DAEMON_STATE_FILE)) return false
  try {
    const info = JSON.parse(readFileSync(DAEMON_STATE_FILE, 'utf-8'))
    if (info && info.pid && info.pid !== process.pid && info.port && info.version === DAEMON_VERSION) {
      const alive = await new Promise((resolve) => {
        const req = http.get(`http://127.0.0.1:${info.port}/health`, { timeout: 700 }, (resp) => {
          let buf = ''
          resp.on('data', (c) => (buf += c))
          resp.on('end', () => {
            try {
              const j = JSON.parse(buf)
              resolve(Boolean(j.ok && j.pid === info.pid))
            } catch {
              resolve(false)
            }
          })
        })
        req.on('error', () => resolve(false))
        req.on('timeout', () => {
          req.destroy()
          resolve(false)
        })
      })
      if (alive) return true
    }
  } catch {
    // proceed to start
  }
  return false
}

async function boot() {
  if (await abortIfAlreadyRunning()) {
    process.exit(0)
  }
  server.listen(0, '127.0.0.1', () => {
    const addr = server.address()
    serverPort = typeof addr === 'object' && addr ? addr.port : 0
    log(`SmartTodo reminder-daemon v${DAEMON_VERSION} started (pid=${process.pid}, port=${serverPort})`)
    if (process.platform === 'win32') {
      startWindowsToastBridge()
    }
    writeDaemonState()
    checkDueReminders()
    setInterval(checkDueReminders, 3000)
    setInterval(writeDaemonState, 15000)
  })
}

boot()
