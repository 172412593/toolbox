import { ipcMain } from 'electron'
import type {
  AutomationRule,
  BackgroundJobArtifact,
  BackgroundJobCreateInput,
  BackgroundJobUpdatePatch,
  BackupExportOptions,
  BackupImportOptions,
  LauncherResultItem,
  PluginStorageSetMeta,
  ScreenshotActionPayload,
  TransferPayload
} from '@shared/types'
import {
  clearAutomationLogs,
  deleteAutomationRule,
  getAutomationSnapshot,
  runAutomationRuleById,
  upsertAutomationRule
} from '../services/automation-service'
import {
  exportEnvironmentBackup,
  importBackupFromFile,
  inspectBackupFile,
  pickBackupFileForImport
} from '../services/backup-service'
import {
  cancelBackgroundJob,
  clearFinishedBackgroundJobs,
  completeBackgroundJob,
  createBackgroundJob,
  failBackgroundJob,
  getJobsSnapshot,
  updateBackgroundJob
} from '../services/job-service'
import {
  captureBrowserScreenshot,
  clickBrowserSelector,
  createBrowserProfile,
  deleteBrowserProfile,
  evalBrowserScript,
  fillBrowserSelector,
  getManagedBrowserSnapshot,
  launchBrowserProfile,
  listBrowserTabs,
  openBrowserPage,
  readBrowserPageText,
  stopBrowserProfile,
  updateManagedBrowserConfig
} from '../services/managed-browser-service'
import { getPluginDataStore } from '../services/plugin-store-service'
import {
  executeLauncherItem,
  hideLauncherWindow,
  openLauncherWindow,
  queryLauncherItems,
  sendLauncherItemToTarget,
  toggleLauncherWindow
} from '../services/launcher-service'
import {
  closePinWindow,
  closeScreenshotOverlays,
  completeScreenshotAction,
  getPinWindowData,
  getScreenshotCaptureForDisplay,
  resizePinWindow,
  startRegionScreenshot
} from '../services/screenshot-service'
import { getSecretVault } from '../services/secret-service'
import {
  getSelectionState,
  hideSelectionPopover,
  runSelectionPreset,
  triggerSelectionQuickAction
} from '../services/selection-service'
import {
  dispatchTransfer,
  handleToolboxDeepLink,
  listTransferTargets
} from '../services/transfer-service'
import type { IpcContext } from './shared'

export function registerPlatformIpc(ctx: IpcContext): void {
  // ---- Encrypted Secret Vault (OS safeStorage) ----
  ipcMain.handle('secrets:getSnapshot', () => getSecretVault().getSnapshot())

  ipcMain.handle('secrets:set', (_e, scope: string, key: string, value: string) => {
    return getSecretVault().set(scope, key, value)
  })

  ipcMain.handle('secrets:get', (_e, scope: string, key: string) => {
    return getSecretVault().get(scope, key)
  })

  ipcMain.handle('secrets:has', (_e, scope: string, key: string) => {
    return getSecretVault().has(scope, key)
  })

  ipcMain.handle('secrets:delete', (_e, scope: string, key: string) => {
    return getSecretVault().delete(scope, key)
  })

  ipcMain.handle('secrets:listKeys', (_e, scope: string) => {
    return getSecretVault().listKeys(scope)
  })

  ipcMain.handle('secrets:clearScope', (_e, scope: string) => {
    return getSecretVault().clearScope(scope)
  })

  // ---- Unified Plugin Data Store + Search ----
  ipcMain.handle('storage:getStats', () => getPluginDataStore().getStats())

  ipcMain.handle('storage:get', (_e, scope: string, key: string) => {
    return getPluginDataStore().get(scope, key)
  })

  ipcMain.handle(
    'storage:set',
    (_e, scope: string, key: string, value: unknown, meta?: PluginStorageSetMeta) => {
      return getPluginDataStore().set(scope, key, value, meta)
    }
  )

  ipcMain.handle('storage:delete', (_e, scope: string, key: string) => {
    return getPluginDataStore().delete(scope, key)
  })

  ipcMain.handle('storage:clearScope', (_e, scope: string) => {
    return getPluginDataStore().clearScope(scope)
  })

  ipcMain.handle(
    'storage:list',
    (_e, scope: string, options?: { prefix?: string; limit?: number }) => {
      return getPluginDataStore().list(scope, options)
    }
  )

  ipcMain.handle(
    'storage:search',
    (_e, query: string, options?: { scope?: string; limit?: number }) => {
      return getPluginDataStore().search(query, options)
    }
  )

  // ---- Environment Backup & Restore ----
  ipcMain.handle('backup:export', (_e, options: BackupExportOptions) => {
    return exportEnvironmentBackup(ctx.getMainWindow(), options || { includeSecrets: false })
  })

  ipcMain.handle('backup:pickFile', () => {
    return pickBackupFileForImport(ctx.getMainWindow())
  })

  ipcMain.handle('backup:inspect', (_e, filePath: string, passphrase?: string) => {
    return inspectBackupFile(filePath, passphrase)
  })

  ipcMain.handle('backup:import', (_e, options: BackupImportOptions) => {
    return importBackupFromFile(options)
  })

  // ---- Cross-Plugin Send To Transfer Bus & toolbox:// Deep Links ----
  ipcMain.handle('transfer:listTargets', (_e, payload?: TransferPayload) => {
    return listTransferTargets(payload)
  })

  ipcMain.handle('transfer:dispatch', (_e, targetId: string, payload: TransferPayload) => {
    return dispatchTransfer(String(targetId || ''), payload)
  })

  ipcMain.handle('transfer:handleUri', (_e, rawUrl: string) => {
    return handleToolboxDeepLink(String(rawUrl || ''))
  })

  // ---- Background Jobs Queue Center ----
  ipcMain.handle('jobs:getSnapshot', () => getJobsSnapshot())

  ipcMain.handle('jobs:create', (_e, input: BackgroundJobCreateInput) => {
    return createBackgroundJob(input)
  })

  ipcMain.handle('jobs:update', (_e, jobId: string, patch: BackgroundJobUpdatePatch) => {
    return updateBackgroundJob(String(jobId || ''), patch || {})
  })

  ipcMain.handle(
    'jobs:complete',
    (_e, jobId: string, result?: { summary?: string; artifacts?: BackgroundJobArtifact[] }) => {
      return completeBackgroundJob(String(jobId || ''), result)
    }
  )

  ipcMain.handle('jobs:fail', (_e, jobId: string, error: string) => {
    return failBackgroundJob(String(jobId || ''), String(error || '执行失败'))
  })

  ipcMain.handle('jobs:cancel', (_e, jobId: string) => {
    return cancelBackgroundJob(String(jobId || ''))
  })

  ipcMain.handle('jobs:clearFinished', () => clearFinishedBackgroundJobs())

  // ---- Global Command Palette Launcher ----
  ipcMain.on('launcher:open', (_e, query?: string) => openLauncherWindow(query))
  ipcMain.on('launcher:hide', () => hideLauncherWindow())
  ipcMain.on('launcher:toggle', (_e, query?: string) => toggleLauncherWindow(query))
  ipcMain.handle('launcher:query', (_e, rawQuery: string) => queryLauncherItems(String(rawQuery || '')))
  ipcMain.handle('launcher:execute', (_e, item: LauncherResultItem) => executeLauncherItem(item))
  ipcMain.handle('launcher:sendTo', (_e, item: LauncherResultItem, targetId: string) =>
    sendLauncherItemToTarget(item, String(targetId || ''))
  )

  // ---- Multi-Monitor Region Screenshot & Pin Windows ----
  ipcMain.handle('screenshot:start', () => startRegionScreenshot())
  ipcMain.on('screenshot:cancel', () => closeScreenshotOverlays())
  ipcMain.handle('screenshot:getCapture', (_e, displayId: string) =>
    getScreenshotCaptureForDisplay(String(displayId || ''))
  )
  ipcMain.handle('screenshot:complete', (_e, payload: ScreenshotActionPayload) =>
    completeScreenshotAction(payload)
  )
  ipcMain.handle('screenshot:getPinData', (_e, pinId: string) =>
    getPinWindowData(String(pinId || ''))
  )
  ipcMain.on('screenshot:resizePin', (_e, pinId: string, width: number, height: number) => {
    resizePinWindow(String(pinId || ''), width, height)
  })
  ipcMain.on('screenshot:closePin', (_e, pinId: string) => {
    closePinWindow(String(pinId || ''))
  })

  // ---- Global Selection Quick Action Hook ----
  ipcMain.handle('selection:trigger', () => triggerSelectionQuickAction())
  ipcMain.on('selection:hide', () => hideSelectionPopover())
  ipcMain.handle('selection:getState', () => getSelectionState())
  ipcMain.handle(
    'selection:runPreset',
    (
      _e,
      preset: 'ask' | 'explain' | 'translate' | 'summarize' | 'json' | 'codec' | 'todo',
      textOverride?: string
    ) => runSelectionPreset(preset, textOverride)
  )

  // ---- Local Event Bus & Automation Pipelines ----
  ipcMain.handle('automation:getSnapshot', () => getAutomationSnapshot())
  ipcMain.handle('automation:upsertRule', (_e, rule: AutomationRule) => upsertAutomationRule(rule))
  ipcMain.handle('automation:deleteRule', (_e, ruleId: string) =>
    deleteAutomationRule(String(ruleId || ''))
  )
  ipcMain.handle('automation:runRule', (_e, ruleId: string, sampleInput?: string) =>
    runAutomationRuleById(String(ruleId || ''), sampleInput)
  )
  ipcMain.handle('automation:clearLogs', () => clearAutomationLogs())

  // ---- Shared Managed Chromium / Edge CDP Session Pool ----
  ipcMain.handle('browser:getSnapshot', () => getManagedBrowserSnapshot())
  ipcMain.handle('browser:updateConfig', (_e, patch: { customExecutablePath?: string }) =>
    updateManagedBrowserConfig(patch || {})
  )
  ipcMain.handle(
    'browser:createProfile',
    (_e, input: { id?: string; name: string; description?: string }) =>
      createBrowserProfile(input || { name: '' })
  )
  ipcMain.handle('browser:deleteProfile', (_e, profileId: string) =>
    deleteBrowserProfile(String(profileId || ''))
  )
  ipcMain.handle(
    'browser:launchProfile',
    (_e, profileId: string, options?: { headless?: boolean; url?: string }) =>
      launchBrowserProfile(String(profileId || 'default'), options)
  )
  ipcMain.handle('browser:stopProfile', (_e, profileId: string) =>
    stopBrowserProfile(String(profileId || 'default'))
  )
  ipcMain.handle('browser:listTabs', (_e, profileId?: string) => listBrowserTabs(profileId))
  ipcMain.handle(
    'browser:openPage',
    (_e, profileId: string, url: string, options?: { headless?: boolean; waitMs?: number }) =>
      openBrowserPage(String(profileId || 'default'), String(url || ''), options)
  )
  ipcMain.handle(
    'browser:readText',
    (
      _e,
      profileId: string,
      options?: { tabId?: string; url?: string; selector?: string; maxLength?: number }
    ) => readBrowserPageText(String(profileId || 'default'), options)
  )
  ipcMain.handle(
    'browser:evalJs',
    (
      _e,
      profileId: string,
      expression: string,
      options?: { tabId?: string; awaitPromise?: boolean }
    ) => evalBrowserScript(String(profileId || 'default'), String(expression || ''), options)
  )
  ipcMain.handle(
    'browser:click',
    (_e, profileId: string, selector: string, options?: { tabId?: string }) =>
      clickBrowserSelector(String(profileId || 'default'), String(selector || ''), options)
  )
  ipcMain.handle(
    'browser:fill',
    (_e, profileId: string, selector: string, value: string, options?: { tabId?: string }) =>
      fillBrowserSelector(
        String(profileId || 'default'),
        String(selector || ''),
        String(value ?? ''),
        options
      )
  )
  ipcMain.handle(
    'browser:screenshot',
    (_e, profileId: string, options?: { tabId?: string; fullPage?: boolean }) =>
      captureBrowserScreenshot(String(profileId || 'default'), options)
  )
}
