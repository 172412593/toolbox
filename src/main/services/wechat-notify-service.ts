import { app, BrowserWindow } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type {
  WechatNotifyConfig,
  WechatNotifyPrivacyMode,
  WechatNotifySnapshot,
  WechatObservedAppInfo
} from '@shared/types'
import { platformEventBus } from './event-bus'
import type {
  WechatNotifyAdapterCallbacks,
  WechatNotifyPlatformAdapter,
  WechatRawNotificationEvent
} from './wechat-notify-adapter'
import { formatWechatBubbleText, WechatNotificationDeduper } from './wechat-notify-core'
import { createDarwinWechatNotifyAdapter } from './wechat-notify-darwin'
import { createWin32WechatNotifyAdapter } from './wechat-notify-win32'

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

function createNoopAdapter(platform: NodeJS.Platform): WechatNotifyPlatformAdapter {
  return {
    platform,
    getStatus: () => ({
      platform,
      supported: false,
      dbAvailable: false,
      running: false,
      detectedWechatAumids: [],
      detectedWechatExe: null
    }),
    discoverSources: async () => {},
    start: () => {},
    stop: () => {},
    activateWechat: async () => ({ ok: false, error: `当前平台 (${platform}) 暂未实现微信唤起` }),
    dispose: () => {}
  }
}

function createPlatformAdapter(): WechatNotifyPlatformAdapter {
  if (process.platform === 'win32') {
    return createWin32WechatNotifyAdapter()
  }
  if (process.platform === 'darwin') {
    return createDarwinWechatNotifyAdapter()
  }
  return createNoopAdapter(process.platform)
}

const DEFAULT_CONFIG: WechatNotifyConfig = {
  enabled: process.platform === 'win32',
  privacyMode: 'full',
  durationMs: 8500,
  triggerAnim: true,
  extraAppIds: []
}

const adapter: WechatNotifyPlatformAdapter = createPlatformAdapter()
let hooks: WechatNotifyHooks | null = null
let configCache: WechatNotifyConfig | null = null
let totalTriggeredCount = 0
let lastTriggeredAt: number | undefined
const recentObservedApps: WechatObservedAppInfo[] = []
const deduper = new WechatNotificationDeduper(4000)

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

function handleIncomingEvent(event: WechatRawNotificationEvent): void {
  const cfg = loadConfig()
  if (!cfg.enabled) return

  if (
    !deduper.shouldEmit({
      order: event.order,
      id: event.id,
      sender: event.sender,
      body: event.body
    })
  ) {
    return
  }

  const formatted = formatWechatBubbleText(
    { sender: event.sender, body: event.body },
    cfg.privacyMode
  )
  totalTriggeredCount++
  lastTriggeredAt = Date.now()

  platformEventBus.emit('wechat:notification', {
    appId: event.appId,
    sender: event.sender,
    body: event.body,
    privacyMode: cfg.privacyMode,
    timestamp: lastTriggeredAt
  })

  hooks?.onIncomingWechatMessage({
    title: formatted.title,
    text: formatted.text,
    sender: event.sender,
    body: event.body,
    durationMs: cfg.durationMs,
    triggerAnim: cfg.triggerAnim
  })
}

function buildAdapterCallbacks(): WechatNotifyAdapterCallbacks {
  return {
    getExtraAppIds: () => loadConfig().extraAppIds,
    onWechatMessage: handleIncomingEvent,
    onObservedApp: recordObservedApp,
    onStateChanged: broadcastSnapshot
  }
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
  const st = adapter.getStatus()
  return {
    platform: st.platform,
    supported: st.supported,
    dbAvailable: st.dbAvailable,
    running: st.running,
    config: { ...loadConfig() },
    detectedWechatAumids: st.detectedWechatAumids,
    detectedWechatExe: st.detectedWechatExe,
    recentObservedApps: [...recentObservedApps],
    totalTriggeredCount,
    lastTriggeredAt,
    lastError: st.lastError
  }
}

export function initWechatNotifyService(nextHooks: WechatNotifyHooks): void {
  hooks = nextHooks
  const st = adapter.getStatus()
  if (!st.supported) {
    broadcastSnapshot()
    return
  }

  void adapter.discoverSources().finally(() => {
    const cfg = loadConfig()
    if (cfg.enabled && adapter.getStatus().supported) {
      adapter.start(buildAdapterCallbacks())
    }
    broadcastSnapshot()
  })
}

export async function refreshWechatNotifySources(): Promise<WechatNotifySnapshot> {
  if (adapter.getStatus().supported) {
    await adapter.discoverSources()
    const cfg = loadConfig()
    if (cfg.enabled && !adapter.getStatus().running) {
      adapter.start(buildAdapterCallbacks())
    }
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

  const st = adapter.getStatus()
  if (st.supported && next.enabled) {
    if (st.detectedWechatAumids.length === 0) {
      await adapter.discoverSources()
    }
    if (!adapter.getStatus().running) {
      adapter.start(buildAdapterCallbacks())
    }
  } else {
    adapter.stop()
  }

  const snap = getWechatNotifySnapshot()
  broadcastSnapshot()
  return snap
}

export async function activateWechatWindow(): Promise<{ ok: boolean; error?: string }> {
  return await adapter.activateWechat()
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
  adapter.dispose()
  hooks = null
}
