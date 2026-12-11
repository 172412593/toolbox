import { shell } from 'electron'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, statSync, watch, type FSWatcher } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import type {
  WechatNotifyAdapterCallbacks,
  WechatNotifyAdapterStatus,
  WechatNotifyPlatformAdapter
} from './wechat-notify-adapter'
import {
  isWechatNotificationHandler,
  parseNotifyIconWechatMapping,
  parseTrayPopupTexts,
  parseWechatSessionLabel,
  parseWindowsToastPayload,
  WechatUnreadTracker,
  type WechatUiaUnreadItem
} from './wechat-notify-core'
import { buildWechatUiaPowerShellScript } from './wechat-uia-script'

interface SqliteStatementLike {
  get(...params: unknown[]): Record<string, unknown> | undefined
  all(...params: unknown[]): Array<Record<string, unknown>>
}

interface SqliteDatabaseLike {
  prepare(sql: string): SqliteStatementLike
  exec?(sql: string): void
  close(): void
}

type DatabaseSyncCtor = new (
  location: string,
  options?: { readOnly?: boolean; readBigInts?: boolean }
) => SqliteDatabaseLike

interface UiaTickMessage {
  type: 'tick' | 'error'
  message?: string
  wechatRunning?: boolean
  processName?: string
  windowsFound?: number
  hasMainWindow?: boolean
  mainWindowVisible?: boolean
  hasTrayPopup?: boolean
  trayPopupVisible?: boolean
  trayPopupTexts?: string[]
  mainUnreadItems?: string[]
  totalBadge?: number
  trayLabel?: string
}

let cachedDatabaseSync: DatabaseSyncCtor | null | undefined = undefined

function getDatabaseSyncCtor(): DatabaseSyncCtor | null {
  if (cachedDatabaseSync !== undefined) return cachedDatabaseSync
  try {
    const req = createRequire(import.meta.url)
    const mod = req('node:sqlite') as { DatabaseSync?: DatabaseSyncCtor }
    cachedDatabaseSync = mod?.DatabaseSync ?? null
  } catch {
    cachedDatabaseSync = null
  }
  return cachedDatabaseSync
}

function getWpnDbPath(): string {
  const localAppData = process.env.LOCALAPPDATA || ''
  return path.join(localAppData, 'Microsoft', 'Windows', 'Notifications', 'wpndatabase.db')
}

function findFallbackWechatExe(): string | null {
  if (process.platform !== 'win32') return null
  const pf = process.env['ProgramFiles'] || 'C:\\Program Files'
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
  const candidates = [
    path.win32.join(pf, 'Tencent', 'Weixin', 'Weixin.exe'),
    path.win32.join(pf, 'Tencent', 'WeChat', 'WeChat.exe'),
    path.win32.join(pf86, 'Tencent', 'Weixin', 'Weixin.exe'),
    path.win32.join(pf86, 'Tencent', 'WeChat', 'WeChat.exe')
  ]
  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  return null
}

function getDbFileSignature(dbPath: string): string {
  const parts: string[] = []
  for (const p of [dbPath, `${dbPath}-wal`]) {
    try {
      const st = statSync(p)
      parts.push(`${st.size}:${Math.floor(st.mtimeMs)}`)
    } catch {
      parts.push('0:0')
    }
  }
  return parts.join('|')
}

export function createWin32WechatNotifyAdapter(): WechatNotifyPlatformAdapter {
  let detectedAumids: string[] = []
  let detectedAumidSet = new Set<string>()
  let detectedExePath: string | null = null
  let callbacks: WechatNotifyAdapterCallbacks | null = null

  // Channel A: Windows UI Automation watcher (WeChat 4.x tray popup "暂不处理" + main window unread list)
  let uiaChild: ChildProcess | null = null
  let uiaStdoutBuf = ''
  let uiaRestartTimer: ReturnType<typeof setTimeout> | null = null
  let uiaSummaryTag = ''
  const unreadTracker = new WechatUnreadTracker()

  // Channel B: Windows Notification DB (wpndatabase.db) fallback watcher
  let watcher: FSWatcher | null = null
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let isRunning = false
  let lastSeenOrder = 0
  let lastFileSig = ''
  let lastError: string | undefined

  function withReadOnlyWpnDb<T>(fn: (db: SqliteDatabaseLike) => T): T | null {
    const DatabaseSync = getDatabaseSyncCtor()
    const dbPath = getWpnDbPath()
    if (!DatabaseSync || !existsSync(dbPath)) return null

    let db: SqliteDatabaseLike | null = null
    try {
      db = new DatabaseSync(dbPath, { readOnly: true })
      if (typeof db.exec === 'function') {
        try {
          db.exec('PRAGMA busy_timeout = 250')
        } catch {
          // ignore pragma error in readOnly mode
        }
      }
      return fn(db)
    } finally {
      if (db) {
        try {
          db.close()
        } catch {
          // ignore close error
        }
      }
    }
  }

  function seedWatermark(): void {
    try {
      const maxOrder = withReadOnlyWpnDb((db) => {
        const row = db
          .prepare('SELECT COALESCE(MAX("Order"), 0) AS maxOrder FROM Notification')
          .get()
        return Number(row?.maxOrder ?? 0)
      })
      if (typeof maxOrder === 'number' && Number.isFinite(maxOrder)) {
        lastSeenOrder = maxOrder
      }
      lastFileSig = getDbFileSignature(getWpnDbPath())
      lastError = undefined
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    }
  }

  function pollNewNotifications(forceRead = false): void {
    if (!isRunning || !callbacks) return

    const dbPath = getWpnDbPath()
    if (!existsSync(dbPath)) return
    const sig = getDbFileSignature(dbPath)
    if (!forceRead && sig === lastFileSig) return
    lastFileSig = sig

    try {
      const rows = withReadOnlyWpnDb((db) => {
        return db
          .prepare(
            `SELECT n."Order" AS ord, n.Id AS nid, h.PrimaryId AS primaryId, n.Payload AS payload
             FROM Notification n
             JOIN NotificationHandler h ON n.HandlerId = h.RecordId
             WHERE n."Order" > ?
             ORDER BY n."Order" ASC
             LIMIT 25`
          )
          .all(lastSeenOrder)
      })

      if (!rows || rows.length === 0) return

      const extraAppIds = callbacks.getExtraAppIds()
      let observedChanged = false

      for (const row of rows) {
        const ord = Number(row.ord ?? 0)
        const nid = Number(row.nid ?? 0)
        if (Number.isFinite(ord) && ord > lastSeenOrder) {
          lastSeenOrder = ord
        }

        const primaryId = String(row.primaryId || '').trim()
        const matched = isWechatNotificationHandler(primaryId, detectedAumidSet, extraAppIds)
        if (primaryId) {
          callbacks.onObservedApp(primaryId, matched)
          observedChanged = true
        }

        if (!matched) continue

        const payload = row.payload as Buffer | Uint8Array | string | null | undefined
        const parsed = parseWindowsToastPayload(payload)
        lastError = undefined
        callbacks.onWechatMessage({
          appId: primaryId,
          order: ord,
          id: nid,
          sender: parsed.sender,
          body: parsed.body
        })
      }

      if (observedChanged) {
        callbacks.onStateChanged()
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (!/locked|busy/i.test(msg)) {
        lastError = msg
      }
    }
  }

  function handleUiaTick(msg: UiaTickMessage): void {
    if (!callbacks || !isRunning) return
    if (msg.type === 'error') {
      lastError = msg.message || 'UIA 监听异常'
      callbacks.onStateChanged()
      return
    }

    lastError = undefined
    const nextSummary = msg.wechatRunning
      ? `UIA:${msg.processName || 'Weixin'}${msg.hasTrayPopup ? '+托盘悬浮窗' : ''}${msg.hasMainWindow ? '+主窗口' : ''}`
      : 'UIA:等待微信启动'

    if (nextSummary !== uiaSummaryTag) {
      uiaSummaryTag = nextSummary
      callbacks.onObservedApp(nextSummary, Boolean(msg.wechatRunning))
      callbacks.onStateChanged()
    }

    if (!msg.wechatRunning) return

    const collected: WechatUiaUnreadItem[] = []
    const bySender = new Map<string, WechatUiaUnreadItem>()

    // 1. Parse main window unread sessions first (they usually include both count AND message snippet!)
    for (const rawItem of msg.mainUnreadItems ?? []) {
      const parsed = parseWechatSessionLabel(rawItem)
      if (parsed) {
        bySender.set(parsed.sender.toLowerCase(), parsed)
      }
    }

    // 2. Parse WeChat 4.x / 3.x tray message popup ("暂不处理" window)
    if (msg.hasTrayPopup && Array.isArray(msg.trayPopupTexts) && msg.trayPopupTexts.length > 0) {
      const popupItems = parseTrayPopupTexts(msg.trayPopupTexts)
      for (const item of popupItems) {
        const key = item.sender.toLowerCase()
        const existing = bySender.get(key)
        if (!existing) {
          bySender.set(key, item)
        } else {
          existing.unreadCount = Math.max(existing.unreadCount, item.unreadCount)
        }
      }
    }

    for (const item of bySender.values()) {
      collected.push(item)
    }

    const totalBadge =
      typeof msg.totalBadge === 'number' && msg.totalBadge >= 0 ? msg.totalBadge : undefined
    const authoritativeSnapshot = Boolean(msg.hasMainWindow && msg.mainWindowVisible)

    const newAlerts = unreadTracker.ingest(collected, {
      totalUnreadBadge: totalBadge,
      authoritativeSnapshot
    })

    for (const alert of newAlerts) {
      const bodyText =
        alert.preview ||
        (alert.unreadCount > 1 ? `发来 ${alert.unreadCount} 条未读消息` : '发来一条新消息')
      callbacks.onWechatMessage({
        appId: `uia:${alert.source}`,
        sender: alert.sender,
        body: bodyText
      })
    }
  }

  function stopUiaWatcher(): void {
    if (uiaRestartTimer) {
      clearTimeout(uiaRestartTimer)
      uiaRestartTimer = null
    }
    uiaStdoutBuf = ''
    if (uiaChild) {
      const proc = uiaChild
      uiaChild = null
      try {
        proc.kill()
      } catch {
        // ignore
      }
    }
  }

  function startUiaWatcher(): void {
    stopUiaWatcher()
    if (process.platform !== 'win32' || !isRunning) return

    unreadTracker.reset()
    const script = buildWechatUiaPowerShellScript(process.pid)
    let child: ChildProcess
    try {
      child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden', '-Command', '-'],
        {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true
        }
      )
    } catch (err) {
      lastError = `启动微信窗口监听失败: ${err instanceof Error ? err.message : String(err)}`
      return
    }

    uiaChild = child
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      uiaStdoutBuf += chunk
      let idx: number
      while ((idx = uiaStdoutBuf.indexOf('\n')) !== -1) {
        const line = uiaStdoutBuf.slice(0, idx).trim()
        uiaStdoutBuf = uiaStdoutBuf.slice(idx + 1)
        if (!line || !line.startsWith('{')) continue
        try {
          const parsed = JSON.parse(line) as UiaTickMessage
          handleUiaTick(parsed)
        } catch {
          // ignore non-json noise
        }
      }
    })

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      const msg = String(chunk || '').trim()
      if (msg && !/ExperimentalWarning/i.test(msg)) {
        lastError = msg.slice(0, 220)
      }
    })

    child.once('exit', () => {
      if (uiaChild === child) {
        uiaChild = null
        if (isRunning && !uiaRestartTimer) {
          uiaRestartTimer = setTimeout(() => {
            uiaRestartTimer = null
            if (isRunning) startUiaWatcher()
          }, 5000)
        }
      }
    })

    try {
      child.stdin?.write(`${script}\n\n`, 'utf8')
      child.stdin?.end()
    } catch {
      // ignore stdin write failure
    }
  }

  async function discoverSources(): Promise<void> {
    if (process.platform !== 'win32') return

    const regOutput = await new Promise<string>((resolve) => {
      execFile(
        'reg.exe',
        ['query', 'HKCU\\Control Panel\\NotifyIconSettings', '/s', '/v', 'ExecutablePath'],
        { windowsHide: true, timeout: 4000, maxBuffer: 2 * 1024 * 1024 },
        (err, stdout) => {
          if (err || !stdout) {
            resolve('')
            return
          }
          resolve(String(stdout))
        }
      )
    })

    const parsed = parseNotifyIconWechatMapping(regOutput, process.env)
    detectedAumids = parsed.aumids
    detectedAumidSet = new Set(parsed.aumids.map((id) => id.toLowerCase()))

    const existingExes = parsed.exePaths.filter((p) => existsSync(p))
    const weixinHit = existingExes.find((p) => /\\weixin\.exe$/i.test(p))
    const wechatHit = existingExes.find((p) => /\\wechat\.exe$/i.test(p))
    detectedExePath = weixinHit || wechatHit || findFallbackWechatExe()
  }

  function stop(): void {
    isRunning = false
    stopUiaWatcher()
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    if (watcher) {
      try {
        watcher.close()
      } catch {
        // ignore
      }
      watcher = null
    }
  }

  function start(nextCallbacks: WechatNotifyAdapterCallbacks): void {
    stop()
    callbacks = nextCallbacks
    if (process.platform !== 'win32') return

    isRunning = true

    // Channel A: Start Windows UI Automation watcher for WeChat 4.x tray popup & main window
    startUiaWatcher()

    // Channel B: Also watch wpndatabase.db if available (covers WeChat 3.x / system toast notifications)
    const dbPath = getWpnDbPath()
    if (getDatabaseSyncCtor() && existsSync(dbPath)) {
      seedWatermark()
      const notifyDir = path.dirname(dbPath)
      try {
        watcher = watch(notifyDir, (_eventType, fileName) => {
          if (fileName && !/wpndatabase\.db/i.test(String(fileName))) return
          if (debounceTimer) clearTimeout(debounceTimer)
          debounceTimer = setTimeout(() => {
            debounceTimer = null
            pollNewNotifications(true)
          }, 180)
        })
        watcher.on('error', () => {
          // Fall back cleanly to interval polling
        })
      } catch {
        // Fallback timer still covers polling cleanly
      }

      pollTimer = setInterval(() => {
        pollNewNotifications(false)
      }, 1500)
    }
  }

  async function activateWechat(): Promise<{ ok: boolean; error?: string }> {
    if (!detectedExePath || !existsSync(detectedExePath)) {
      await discoverSources()
    }
    const exe = detectedExePath || findFallbackWechatExe()
    if (!exe || !existsSync(exe)) {
      return { ok: false, error: '未找到本机微信安装路径（Weixin.exe / WeChat.exe）' }
    }
    const errMsg = await shell.openPath(exe)
    if (errMsg) {
      return { ok: false, error: `唤起微信失败: ${errMsg}` }
    }
    return { ok: true }
  }

  function getStatus(): WechatNotifyAdapterStatus {
    const dbPath = getWpnDbPath()
    const supported = process.platform === 'win32'
    const aumidsWithUia = uiaSummaryTag
      ? [uiaSummaryTag, ...detectedAumids]
      : ['UIA:微信托盘悬浮窗+主窗口', ...detectedAumids]
    return {
      platform: 'win32',
      supported,
      dbAvailable: supported && Boolean(getDatabaseSyncCtor()) && existsSync(dbPath),
      running: isRunning,
      detectedWechatAumids: aumidsWithUia,
      detectedWechatExe: detectedExePath,
      lastError
    }
  }

  return {
    platform: 'win32',
    getStatus,
    discoverSources,
    start,
    stop,
    activateWechat,
    dispose() {
      stop()
      callbacks = null
    }
  }
}
