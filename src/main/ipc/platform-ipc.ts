import { ipcMain } from 'electron'
import type {
  BackupExportOptions,
  BackupImportOptions,
  PluginStorageSetMeta
} from '@shared/types'
import {
  exportEnvironmentBackup,
  importBackupFromFile,
  inspectBackupFile,
  pickBackupFileForImport
} from '../services/backup-service'
import { getPluginDataStore } from '../services/plugin-store-service'
import { getSecretVault } from '../services/secret-service'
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
}
