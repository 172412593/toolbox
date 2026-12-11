import { app, BrowserWindow, shell } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import type {
  WechatNotifyConfig,
  WechatNotifyPrivacyMode,
  WechatNotifySnapshot,
  WechatObservedAppInfo
} from '@shared/types'
import { platformEventBus } from './event-bus'
import {
  formatWechatBubbleText,
  isWechatNotificationHandler,
  parseNotifyIconWechatMapping,
  parseWindowsToastPayload,
  WechatNotificationDeduper
} from './wechat-notify-core'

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

interface WechatNotifyHooks {
  onIncomingWechatMessage: (payload: {
    title: string
    text: string
    sender: string
    body: string
    durationMs: number
    triggerAnim: boolean
  }) => void
}

const DEFAULT_CONFIG: WechatNotifyConfig = {
  enabled: process.platform === 'win32',
  privacyMode: 'full',
  durationMs: 8500,
  triggerAnim: true,
  extraAppIds: []
}

let cachedDatabaseSync: DatabaseSyncCtor | null | undefined = undefined
let hooks: WechatNotifyHooks | null = null
let configCache: WechatNotifyConfig | null = null
let detectedAumids: string[] = []
let detectedAumidSet = new Set<string>()
let detectedExePath: string | null = null
let watcher: FSWatcher | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null
let debounceTimer: ReturnType<typeof setTimeout> | null = null
let isRunning = false
let lastSeenOrder = 0
let lastFileSig = ''
let totalTriggeredCount = 0
let lastTriggeredAt: number | undefined
let lastError: string | undefined
const recentObservedApps: WechatObservedAppInfo[] = []
const deduper = new WechatNotificationDeduper(4000)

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

function getConfigPath(): string {
  return path.join(app.getPath('userData'), 'wechat-notify-config.json')
}

function sanitizePrivacyMode(raw: unknown): WechatNotifyPrivacyMode {
  if (raw === 'sender-only' || raw === 'minimal' || raw === 'full') return raw
  return 'full'
}

function loadConfig(): WechatNotifyConfig {
  if (configCache) return configCache
  const filePath = getConfigPath()
  if (!existsSync(filePath)) {
    configCache = { ...DEFAULT_CONFIG }
    return configCache
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8')) as Partial<WechatNotifyConfig>
    configCache = {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_CONFIG.enabled,
      privacyMode: sanitizePrivacyMode(parsed.privacyMode),
      durationMs:
        typeof parsed.durationMs === 'number' && Number.isFinite(parsed.durationMs)
          ? Math.max(3000, Math.min(30_000, Math.round(parsed.durationMs)))
          : DEFAULT_CONFIG.durationMs,
      triggerAnim: typeof parsed.triggerAnim === 'boolean' ? parsed.triggerAnim : true,
      extraAppIds: Array.isArray(parsed.extraAppIds)
        ? Array.from(new Set(parsed.extraAppIds.map((x) => String(x || '').trim()).filter(Boolean)))
        : []
    }
    return configCache
  } catch {
    configCache = { ...DEFAULT_CONFIG }
    return configCache
  }
}

function saveConfig(next: WechatNotifyConfig): void {
  configCache = next
  const filePath = getConfigPath()
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, JSON.stringify(next, null, 2), 'utf-8')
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

async function discoverWechatRegistrySources(): Promise<void> {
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

  // Prefer Weixin.exe (4.x) if installed, then WeChat.exe (3.x), then standard paths
  const existingExes = parsed.exePaths.filter((p) => existsSync(p))
  const weixinHit = existingExes.find((p) => /\\weixin\.exe$/i.test(p))
  const wechatHit = existingExes.find((p) => /\\wechat\.exe$/i.test(p))
  detectedExePath = weixinHit || wechatHit || findFallbackWechatExe()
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

function recordObservedApp(appId: string, matchedWechat: boolean): void {
  const clean = String(appId || '').trim()
  if (!clean) return
  const existingIdx = recentObservedApps.findIndex(
    (item) => item.appId.toLowerCase() === clean.toLowerCase()
  )
  const entry: WechatObservedAppInfo = {
    appId: clean,
    lastSeenAt: Date.now(),
    matchedWechat
  }
  if (existingIdx >= 0) {
    recentObservedApps.splice(existingIdx, 1)
  }
  recentObservedApps.unshift(entry)
  if (recentObservedApps.length > 10) {
    recentObservedApps.length = 10
  }
}

function pollNewNotifications(forceRead = false): void {
  const cfg = loadConfig()
  if (!cfg.enabled || !isRunning) return

  const dbPath = getWpnDbPath()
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

    let observedChanged = false
    for (const row of rows) {
      const ord = Number(row.ord ?? 0)
      const nid = Number(row.nid ?? 0)
      if (Number.isFinite(ord) && ord > lastSeenOrder) {
        lastSeenOrder = ord
      }

      const primaryId = String(row.primaryId || '').trim()
      const matched = isWechatNotificationHandler(primaryId, detectedAumidSet, cfg.extraAppIds)
      if (primaryId) {
        recordObservedApp(primaryId, matched)
        observedChanged = true
      }

      if (!matched) continue

      const payload = row.payload as Buffer | Uint8Array | string | null | undefined
      const parsed = parseWindowsToastPayload(payload)
      if (!deduper.shouldEmit({ order: ord, id: nid, sender: parsed.sender, body: parsed.body })) {
        continue
      }

      const formatted = formatWechatBubbleText(parsed, cfg.privacyMode)
      totalTriggeredCount++
      lastTriggeredAt = Date.now()
      lastError = undefined

      platformEventBus.emit('wechat:notification', {
        appId: primaryId,
        sender: parsed.sender,
        body: parsed.body,
        privacyMode: cfg.privacyMode,
        timestamp: lastTriggeredAt
      })

      hooks?.onIncomingWechatMessage({
        title: formatted.title,
        text: formatted.text,
        sender: parsed.sender,
        body: parsed.body,
        durationMs: cfg.durationMs,
        triggerAnim: cfg.triggerAnim
      })
    }

    if (observedChanged) {
      broadcastSnapshot()
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    // Transient SQLite lock is normal while WpnUserService flushes WAL; retry silently next tick
    if (!/locked|busy/i.test(msg)) {
      lastError = msg
    }
  }
}

function stopWatcher(): void {
  isRunning = false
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

function startWatcher(): void {
  stopWatcher()
  if (process.platform !== 'win32') return
  const cfg = loadConfig()
  if (!cfg.enabled) return
  const dbPath = getWpnDbPath()
  if (!getDatabaseSyncCtor() || !existsSync(dbPath)) {
    lastError = '未检测到 Windows 通知数据库 (wpndatabase.db)'
    return
  }

  seedWatermark()
  isRunning = true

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
  }, 1200)
}

function broadcastSnapshot(): void {
  const snap = getWechatNotifySnapshot()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('pet:wechatNotifyChanged', snap)
    }
  }
}

export function getWechatNotifySnapshot(): WechatNotifySnapshot {
  const dbPath = getWpnDbPath()
  const supported = process.platform === 'win32' && Boolean(getDatabaseSyncCtor())
  return {
    supported,
    dbAvailable: supported && existsSync(dbPath),
    running: isRunning,
    config: { ...loadConfig() },
    detectedWechatAumids: [...detectedAumids],
    detectedWechatExe: detectedExePath,
    recentObservedApps: [...recentObservedApps],
    totalTriggeredCount,
    lastTriggeredAt,
    lastError
  }
}

export function initWechatNotifyService(nextHooks: WechatNotifyHooks): void {
  hooks = nextHooks
  void discoverWechatRegistrySources().finally(() => {
    const cfg = loadConfig()
    if (cfg.enabled) {
      startWatcher()
    }
    broadcastSnapshot()
  })
}

export async function refreshWechatNotifySources(): Promise<WechatNotifySnapshot> {
  await discoverWechatRegistrySources()
  const cfg = loadConfig()
  if (cfg.enabled && !isRunning) {
    startWatcher()
  }
  const snap = getWechatNotifySnapshot()
  broadcastSnapshot()
  return snap
}

export async function updateWechatNotifyConfig(
  patch: Partial<WechatNotifyConfig>
): Promise<WechatNotifySnapshot> {
  const cur = loadConfig()
  const next: WechatNotifyConfig = {
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled,
    privacyMode:
      patch.privacyMode !== undefined ? sanitizePrivacyMode(patch.privacyMode) : cur.privacyMode,
    durationMs:
      typeof patch.durationMs === 'number' && Number.isFinite(patch.durationMs)
        ? Math.max(3000, Math.min(30_000, Math.round(patch.durationMs)))
        : cur.durationMs,
    triggerAnim: typeof patch.triggerAnim === 'boolean' ? patch.triggerAnim : cur.triggerAnim,
    extraAppIds: Array.isArray(patch.extraAppIds)
      ? Array.from(new Set(patch.extraAppIds.map((x) => String(x || '').trim()).filter(Boolean)))
      : cur.extraAppIds
  }
  saveConfig(next)

  if (next.enabled) {
    if (detectedAumids.length === 0) {
      await discoverWechatRegistrySources()
    }
    if (!isRunning) {
      startWatcher()
    }
  } else {
    stopWatcher()
  }

  const snap = getWechatNotifySnapshot()
  broadcastSnapshot()
  return snap
}

export async function activateWechatWindow(): Promise<{ ok: boolean; error?: string }> {
  if (process.platform !== 'win32') {
    return { ok: false, error: '当前仅支持在 Windows 上自动唤起 PC 微信' }
  }
  if (!detectedExePath || !existsSync(detectedExePath)) {
    await discoverWechatRegistrySources()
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

export function triggerTestWechatReminder(): { ok: boolean; error?: string } {
  const cfg = loadConfig()
  const sample = {
    sender: '文件传输助手',
    body: '主人，微信新消息提醒已连通啦！点我气泡可以直接切到微信~'
  }
  const formatted = formatWechatBubbleText(sample, cfg.privacyMode)
  if (!hooks) {
    return { ok: false, error: '桌面宠物服务尚未初始化' }
  }
  hooks.onIncomingWechatMessage({
    title: formatted.title,
    text: formatted.text,
    sender: sample.sender,
    body: sample.body,
    durationMs: cfg.durationMs,
    triggerAnim: cfg.triggerAnim
  })
  return { ok: true }
}

export function disposeWechatNotifyService(): void {
  stopWatcher()
  hooks = null
}
