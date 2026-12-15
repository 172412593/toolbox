import type { BrowserWindow } from 'electron'
import type {
  AiConfigSnapshot,
  AutomationSnapshot,
  ClipboardSnapshot,
  HotkeyTriggerEvent,
  JobsSnapshot,
  McpServerSnapshot,
  MediaProgressEvent,
  PythonStreamEvent,
  TransferReceivedEvent,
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
import { initAutomationService } from './services/automation-service'
import { initClipboardService } from './services/clipboard-service'
import { initHotkeyService, registerSystemHotkeyHandler } from './services/hotkey-service'
import { initJobService } from './services/job-service'
import {
  initLauncherService,
  openLauncherWindow,
  prewarmLauncherWindow,
  toggleLauncherWindow
} from './services/launcher-service'
import { initMcpService } from './services/mcp-server'
import { notifyPetAiConfigChanged, sendPetChatPrompt } from './services/pet-service'
import { initPluginBackgroundService } from './services/plugin-background-service'
import { startRegionScreenshot } from './services/screenshot-service'
import { triggerSelectionQuickAction } from './services/selection-service'
import { initTransferService } from './services/transfer-service'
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
  const emitJobsChanged = (snapshot: JobsSnapshot): void => {
    sendToMain('jobs:changed', snapshot)
  }
  const emitTransferReceived = (event: TransferReceivedEvent): void => {
    sendToMain('transfer:received', event)
  }
  const emitAutomationChanged = (snapshot: AutomationSnapshot): void => {
    sendToMain('automation:changed', snapshot)
  }

  initAiService(emitAiConfigChanged)
  initClipboardService(emitClipboardChanged)
  initAutomationService(emitAutomationChanged)
  initJobService({ getMainWindow, onChange: emitJobsChanged })
  initPluginBackgroundService({
    onStatusChanged: (snapshot) => sendToMain('plugins:backgroundStatus', snapshot),
    onPluginEvent: (event) => sendToMain('plugins:backgroundEvent', event)
  })
  initTransferService({
    getMainWindow,
    onReceived: emitTransferReceived,
    onOpenPlugin: (pluginId) => {
      emitHotkeyTrigger({
        bindingId: `uri_open_${pluginId}`,
        targetKind: 'open-plugin',
        pluginId,
        focusWindow: true,
        source: 'manual',
        timestamp: Date.now()
      })
    },
    onOpenSettings: (tab) => {
      emitHotkeyTrigger({
        bindingId: tab ? `pet_open_settings_${tab}` : 'uri_open_settings',
        targetKind: 'system',
        systemAction: 'open-settings',
        focusWindow: true,
        source: 'manual',
        timestamp: Date.now()
      })
    },
    onAskManboText: (text) => {
      sendPetChatPrompt(text, { autoSend: true })
    },
    onOpenLauncher: (query) => {
      openLauncherWindow(query)
    },
    onStartScreenshot: () => {
      void startRegionScreenshot()
    }
  })
  initLauncherService({
    getMainWindow,
    onOpenPlugin: (pluginId) => {
      emitHotkeyTrigger({
        bindingId: `launcher_open_${pluginId}`,
        targetKind: 'open-plugin',
        pluginId,
        focusWindow: true,
        source: 'manual',
        timestamp: Date.now()
      })
    },
    onOpenSettings: (tab) => {
      emitHotkeyTrigger({
        bindingId: tab ? `pet_open_settings_${tab}` : 'launcher_open_settings',
        targetKind: 'system',
        systemAction: 'open-settings',
        focusWindow: true,
        source: 'manual',
        timestamp: Date.now()
      })
    },
    onOpenMarket: () => {
      sendToMain('app:openView', { kind: 'market', filter: 'all' })
    },
    onStartScreenshot: () => {
      void startRegionScreenshot()
    }
  })
  registerSystemHotkeyHandler('global-launcher', () => {
    toggleLauncherWindow()
  })
  registerSystemHotkeyHandler('region-screenshot', () => {
    void startRegionScreenshot()
  })
  registerSystemHotkeyHandler('selection-ask', () => {
    void triggerSelectionQuickAction()
  })
  setTimeout(() => prewarmLauncherWindow(), 900)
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
