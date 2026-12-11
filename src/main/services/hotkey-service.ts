import { app, BrowserWindow, clipboard, globalShortcut, Notification } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type {
  HotkeyBinding,
  HotkeyRegistrationStatus,
  HotkeysSnapshot,
  HotkeyTriggerEvent,
  PluginActionRunRequest,
  PluginActionRunResult,
  PythonStreamEvent,
  SystemHotkeyActionId
} from '@shared/types'
import { getCachedExternalPluginById, runExternalPlugin, scanExternalPlugins } from './external-plugins'

type WindowGetter = () => BrowserWindow | null
type TriggerEmitter = (event: HotkeyTriggerEvent) => void
type ToastEmitter = (payload: { message: string; kind?: 'info' | 'success' | 'error' }) => void
type StreamEmitter = (event: PythonStreamEvent) => void

let getMainWindowRef: WindowGetter = () => null
let emitTriggerRef: TriggerEmitter = () => undefined
let emitToastRef: ToastEmitter = () => undefined
let emitStreamRef: StreamEmitter = () => undefined

let bindings: HotkeyBinding[] = []
let statuses: Record<string, HotkeyRegistrationStatus> = {}
let suspended = false
let initialized = false
const runningBackgroundKeys = new Set<string>()
const systemActionHandlers = new Map<SystemHotkeyActionId, () => void | Promise<void>>()

const SYSTEM_HOTKEY_SEED_VERSION = 1

const DEFAULT_SYSTEM_BINDINGS: HotkeyBinding[] = [
  {
    id: 'sys_global_launcher',
    accelerator: 'Alt+Space',
    scope: 'global',
    enabled: true,
    targetKind: 'system',
    systemAction: 'global-launcher',
    label: '全局快捷启动器'
  },
  {
    id: 'sys_region_screenshot',
    accelerator: 'Alt+A',
    scope: 'global',
    enabled: true,
    targetKind: 'system',
    systemAction: 'region-screenshot',
    label: '跨多屏框选截屏与贴图'
  },
  {
    id: 'sys_selection_ask',
    accelerator: 'Alt+Q',
    scope: 'global',
    enabled: true,
    targetKind: 'system',
    systemAction: 'selection-ask',
    label: '划词快捷呼出 / 问曼波'
  }
]

function getMetaPath(): string {
  return path.join(app.getPath('userData'), 'hotkeys-meta.json')
}

function seedDefaultSystemBindingsIfNeeded(): void {
  try {
    const metaPath = getMetaPath()
    let seededVer = 0
    if (existsSync(metaPath)) {
      const parsed = JSON.parse(readFileSync(metaPath, 'utf-8')) as { seedVersion?: number }
      seededVer = Number(parsed?.seedVersion || 0)
    }
    if (seededVer >= SYSTEM_HOTKEY_SEED_VERSION) return
    let changed = false
    for (const def of DEFAULT_SYSTEM_BINDINGS) {
      const exists = bindings.some(
        (b) => b.id === def.id || (b.targetKind === 'system' && b.systemAction === def.systemAction)
      )
      if (!exists) {
        bindings.push({ ...def })
        changed = true
      }
    }
    if (changed) {
      saveBindingsToDisk(bindings)
    }
    mkdirSync(path.dirname(metaPath), { recursive: true })
    writeFileSync(metaPath, JSON.stringify({ seedVersion: SYSTEM_HOTKEY_SEED_VERSION }, null, 2), 'utf-8')
  } catch {
    // Ignore seed failure
  }
}

export function registerSystemHotkeyHandler(
  actionId: SystemHotkeyActionId,
  handler: () => void | Promise<void>
): void {
  systemActionHandlers.set(actionId, handler)
}

function getStorePath(): string {
  return path.join(app.getPath('userData'), 'hotkeys.json')
}

function loadBindingsFromDisk(): HotkeyBinding[] {
  const filePath = getStorePath()
  if (!existsSync(filePath)) return []
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf-8')) as unknown
    if (!Array.isArray(raw)) return []
    return raw.filter(
      (item): item is HotkeyBinding =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as HotkeyBinding).id === 'string' &&
        typeof (item as HotkeyBinding).accelerator === 'string'
    )
  } catch {
    return []
  }
}

function saveBindingsToDisk(list: HotkeyBinding[]): void {
  const filePath = getStorePath()
  try {
    mkdirSync(path.dirname(filePath), { recursive: true })
    writeFileSync(filePath, JSON.stringify(list, null, 2), 'utf-8')
  } catch {
    // Ignore disk write failure
  }
}

function bringWindowToFront(win: BrowserWindow | null): void {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) win.show()
  win.focus()
}

function showOsNotificationIfBackground(title: string, body: string): void {
  const win = getMainWindowRef()
  const isForeground = Boolean(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused())
  if (isForeground) return
  try {
    if (Notification.isSupported()) {
      new Notification({ title, body }).show()
    }
  } catch {
    // Ignore notification failure on unsupported environments
  }
}

function extractResultField(result: unknown, fieldPath?: string): string {
  if (result === null || result === undefined) return ''
  if (typeof result === 'string') return result
  if (!fieldPath || fieldPath === '*') {
    return JSON.stringify(result, null, 2)
  }
  let cur: unknown = result
  for (const seg of fieldPath.split('.')) {
    if (cur && typeof cur === 'object' && seg in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[seg]
    } else {
      return ''
    }
  }
  if (cur === null || cur === undefined) return ''
  return typeof cur === 'string' ? cur : JSON.stringify(cur, null, 2)
}

function normalizeAcceleratorKey(accel: string): string {
  return accel
    .trim()
    .split('+')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean)
    .join('+')
}

function registerAllGlobalShortcuts(): void {
  try {
    globalShortcut.unregisterAll()
  } catch {
    // Ignore if app not ready
  }

  if (suspended) {
    return
  }

  const nextStatuses: Record<string, HotkeyRegistrationStatus> = {}
  const seenAccels = new Set<string>()

  for (const item of bindings) {
    const accel = item.accelerator.trim()
    if (!item.enabled || !accel) {
      nextStatuses[item.id] = { id: item.id, accelerator: accel, registered: false }
      continue
    }

    if (item.scope !== 'global') {
      nextStatuses[item.id] = { id: item.id, accelerator: accel, registered: true }
      continue
    }

    const norm = normalizeAcceleratorKey(accel)
    if (seenAccels.has(norm)) {
      nextStatuses[item.id] = {
        id: item.id,
        accelerator: accel,
        registered: false,
        error: '与另一条已启用的全局热键冲突'
      }
      continue
    }

    try {
      const ok = globalShortcut.register(accel, () => {
        void executeBinding(item, 'hotkey')
      })
      if (ok) {
        seenAccels.add(norm)
        nextStatuses[item.id] = { id: item.id, accelerator: accel, registered: true }
      } else {
        nextStatuses[item.id] = {
          id: item.id,
          accelerator: accel,
          registered: false,
          error: '注册失败：该热键可能已被系统或其他软件占用'
        }
      }
    } catch (err) {
      nextStatuses[item.id] = {
        id: item.id,
        accelerator: accel,
        registered: false,
        error: `无效的热键格式：${err instanceof Error ? err.message : String(err)}`
      }
    }
  }

  statuses = nextStatuses
}

export async function runPluginAction(request: PluginActionRunRequest): Promise<PluginActionRunResult> {
  const win = getMainWindowRef()

  // Refresh latest action manifest from external plugins if available
  let cachedPlugin = getCachedExternalPluginById(request.pluginId)
  if (!cachedPlugin) {
    try {
      await scanExternalPlugins()
      cachedPlugin = getCachedExternalPluginById(request.pluginId)
    } catch {
      // Ignore scan error
    }
  }

  const latestAction = cachedPlugin?.actions?.find((a) => a.id === request.actionId)
  const mode = latestAction?.mode ?? request.mode ?? 'ui'
  const defaultInput = latestAction?.defaultInput ?? request.defaultInput ?? {}
  const copyResultField = latestAction?.copyResultField ?? request.copyResultField
  const focusWindow =
    latestAction?.focusWindow ?? request.focusWindow ?? (mode === 'ui')
  const actionLabel =
    request.label ||
    (cachedPlugin && latestAction
      ? `${cachedPlugin.name} · ${latestAction.name}`
      : latestAction?.name || request.actionId)

  if (mode === 'background') {
    const lockKey = `${request.pluginId}:${request.actionId}`
    if (runningBackgroundKeys.has(lockKey)) {
      const msg = `${actionLabel} 正在后台执行中，请稍候...`
      emitToastRef({ message: msg, kind: 'info' })
      showOsNotificationIfBackground('ToolBox', msg)
      return { ok: true, message: msg }
    }

    if (focusWindow) {
      bringWindowToFront(win)
    }

    runningBackgroundKeys.add(lockKey)
    emitToastRef({ message: `正在后台执行：${actionLabel}...`, kind: 'info' })
    try {
      const runId = `hk_${request.pluginId}_${Date.now()}`
      const res = await runExternalPlugin(
        {
          pluginId: request.pluginId,
          runId,
          input: defaultInput,
          engine: 'auto'
        },
        emitStreamRef
      )

      if (!res.ok) {
        const errMsg = res.error || res.stderr?.trim() || '后台动作执行失败'
        emitToastRef({ message: `${actionLabel} 失败：${errMsg}`, kind: 'error' })
        showOsNotificationIfBackground(`${actionLabel} 失败`, errMsg.slice(0, 140))
        return { ok: false, error: errMsg }
      }

      let copiedText = false
      let okMessage = `${actionLabel} 执行完成`
      if (copyResultField) {
        const text = extractResultField(res.result, copyResultField).trim()
        if (text) {
          await clipboard.writeText(text)
          copiedText = true
          const preview = text.replace(/\s+/g, ' ').slice(0, 60)
          okMessage = `已复制到剪贴板（${text.length} 字）：${preview}${text.length > 60 ? '…' : ''}`
        } else {
          okMessage = `${actionLabel} 已完成（未提取到可复制的文本）`
        }
      }

      emitToastRef({ message: okMessage, kind: 'success' })
      showOsNotificationIfBackground(actionLabel, okMessage)
      return { ok: true, message: okMessage, copiedText }
    } finally {
      runningBackgroundKeys.delete(lockKey)
    }
  }

  // UI mode: focus window if desired and dispatch to renderer
  if (focusWindow) {
    bringWindowToFront(win)
  }

  emitTriggerRef({
    bindingId: `manual_${Date.now()}`,
    targetKind: 'plugin-action',
    pluginId: request.pluginId,
    actionId: request.actionId,
    focusWindow,
    source: 'manual',
    timestamp: Date.now()
  })

  return { ok: true, message: `已触发 ${actionLabel}` }
}

async function executeBinding(
  binding: HotkeyBinding,
  source: 'hotkey' | 'manual'
): Promise<PluginActionRunResult> {
  const win = getMainWindowRef()

  if (binding.targetKind === 'system') {
    if (binding.systemAction && systemActionHandlers.has(binding.systemAction)) {
      await systemActionHandlers.get(binding.systemAction)!()
      return { ok: true, message: '已执行系统快捷动作' }
    }
    if (binding.systemAction === 'toggle-window') {
      if (win && !win.isDestroyed()) {
        if (win.isVisible() && !win.isMinimized() && win.isFocused()) {
          win.minimize()
        } else {
          bringWindowToFront(win)
        }
      }
      return { ok: true, message: '已切换窗口显示状态' }
    }

    bringWindowToFront(win)
    emitTriggerRef({
      bindingId: binding.id,
      targetKind: 'system',
      systemAction: binding.systemAction,
      focusWindow: true,
      source,
      timestamp: Date.now()
    })
    return { ok: true, message: '已执行系统动作' }
  }

  if (binding.targetKind === 'open-plugin' && binding.pluginId) {
    bringWindowToFront(win)
    emitTriggerRef({
      bindingId: binding.id,
      targetKind: 'open-plugin',
      pluginId: binding.pluginId,
      focusWindow: true,
      source,
      timestamp: Date.now()
    })
    return { ok: true, message: '已打开目标插件' }
  }

  if (binding.targetKind === 'plugin-action' && binding.pluginId && binding.actionId) {
    return await runPluginAction({
      pluginId: binding.pluginId,
      actionId: binding.actionId,
      mode: binding.actionMode ?? 'ui',
      defaultInput: binding.actionDefaultInput,
      copyResultField: binding.actionCopyResultField,
      focusWindow: binding.actionFocusWindow,
      label: binding.label
    })
  }

  return { ok: false, error: '无效的热键绑定配置' }
}

export function initHotkeyService(
  getMainWindow: WindowGetter,
  emitTrigger: TriggerEmitter,
  emitToast: ToastEmitter,
  emitStream: StreamEmitter
): void {
  getMainWindowRef = getMainWindow
  emitTriggerRef = emitTrigger
  emitToastRef = emitToast
  emitStreamRef = emitStream

  if (!initialized) {
    initialized = true
    bindings = loadBindingsFromDisk()
    seedDefaultSystemBindingsIfNeeded()
  }
  registerAllGlobalShortcuts()
}

export function getHotkeysSnapshot(): HotkeysSnapshot {
  return {
    bindings: bindings.map((b) => ({ ...b })),
    statuses: { ...statuses }
  }
}

export function saveHotkeyBindings(nextBindings: HotkeyBinding[]): HotkeysSnapshot {
  bindings = nextBindings.map((item) => ({
    ...item,
    id: String(item.id || `hk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
    accelerator: String(item.accelerator || '').trim(),
    scope: item.scope === 'app' ? 'app' : 'global',
    enabled: Boolean(item.enabled)
  }))
  saveBindingsToDisk(bindings)
  registerAllGlobalShortcuts()
  return getHotkeysSnapshot()
}

export function setHotkeysSuspended(nextSuspended: boolean): void {
  suspended = Boolean(nextSuspended)
  registerAllGlobalShortcuts()
}

export async function triggerHotkeyBinding(bindingId: string): Promise<PluginActionRunResult> {
  const found = bindings.find((b) => b.id === bindingId)
  if (!found) {
    return { ok: false, error: '未找到对应的热键配置' }
  }
  return await executeBinding(found, 'manual')
}

export function disposeHotkeyService(): void {
  try {
    globalShortcut.unregisterAll()
  } catch {
    // Ignore
  }
}
