import type { BrowserWindow } from 'electron'
import type {
  AiConfigSnapshot,
  ClipboardSnapshot,
  HotkeyTriggerEvent,
  McpServerSnapshot,
  MediaProgressEvent,
  PythonStreamEvent,
  UpdateStatusSnapshot
} from '@shared/types'
import { registerAiAndMcpIpc } from './ipc/ai-mcp-ipc'
import { registerAppIpc } from './ipc/app-ipc'
import { registerClipboardIpc } from './ipc/clipboard-ipc'
import { registerHubAndUpdaterIpc } from './ipc/hub-updater-ipc'
import { registerMediaIpc } from './ipc/media-ipc'
import { registerPetIpc } from './ipc/pet-ipc'
import { registerPlatformIpc } from './ipc/platform-ipc'
import { registerPluginsIpc } from './ipc/plugins-ipc'
import type { IpcContext } from './ipc/shared'
import { initAiService } from './services/ai-service'
import { initClipboardService } from './services/clipboard-service'
import { initHotkeyService } from './services/hotkey-service'
import { initMcpService } from './services/mcp-server'
import { notifyPetAiConfigChanged } from './services/pet-service'
import { initAutoUpdater } from './services/updater-service'

export function registerIpcHandlers(getMainWindow: () => BrowserWindow | null): void {
  const sendToMain = (channel: string, payload: unknown): void => {
    const win = getMainWindow()
    if (win && !win.isDestroyed()) {
      win.webContents.send(channel, payload)
    }
  }

  const emitStream = (event: PythonStreamEvent): void => sendToMain('python:stream', event)
  const emitMediaProgress = (event: MediaProgressEvent): void => sendToMain('media:progress', event)
  const emitUpdateStatus = (snapshot: UpdateStatusSnapshot): void =>
    sendToMain('updater:status', snapshot)
  const emitHotkeyTrigger = (event: HotkeyTriggerEvent): void =>
    sendToMain('hotkeys:trigger', event)
  const emitHotkeyToast = (payload: {
    message: string
    kind?: 'info' | 'success' | 'error'
  }): void => sendToMain('hotkeys:toast', payload)
  const emitMcpStatus = (snapshot: McpServerSnapshot): void => sendToMain('mcp:status', snapshot)
  const emitMcpPluginDataChanged = (payload: { pluginId: string; toolName: string }): void =>
    sendToMain('mcp:pluginDataChanged', payload)
  const emitAiConfigChanged = (snapshot: AiConfigSnapshot): void => {
    sendToMain('ai:configChanged', snapshot)
    notifyPetAiConfigChanged(snapshot)
  }
  const emitClipboardChanged = (snapshot: ClipboardSnapshot): void => {
    sendToMain('clipboard:changed', snapshot)
  }

  initAiService(emitAiConfigChanged)
  initClipboardService(emitClipboardChanged)
  initAutoUpdater(emitUpdateStatus)
  void initMcpService({
    onStatus: emitMcpStatus,
    onPluginDataChanged: emitMcpPluginDataChanged
  })
  initHotkeyService(getMainWindow, emitHotkeyTrigger, emitHotkeyToast, emitStream)

  const ctx: IpcContext = {
    getMainWindow,
    emitStream,
    emitMediaProgress
  }

  registerAppIpc(ctx)
  registerClipboardIpc(ctx)
  registerMediaIpc(ctx)
  registerPluginsIpc(ctx)
  registerHubAndUpdaterIpc()
  registerAiAndMcpIpc()
  registerPetIpc()
  registerPlatformIpc(ctx)
}
