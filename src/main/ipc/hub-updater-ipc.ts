import { ipcMain } from 'electron'
import {
  deleteMarketPet,
  deleteMarketPlugin,
  getHubAuth,
  installMarketPet,
  installMarketPlugin,
  listMarketPets,
  listMarketPlugins,
  loginHubAccount,
  logoutHubAccount,
  publishLocalPluginToMarket,
  publishMarketPet,
  publishPackageFileToMarket,
  registerHubAccount,
  updateHubProfile
} from '../services/hub-service'
import type { MarketPetPublishInput } from '@shared/types'
import { notifyMcpPluginsChanged } from '../services/mcp-server'
import {
  checkForUpdates,
  downloadAvailableUpdate,
  getUpdateStatus,
  restartAndInstallUpdate,
  updateConfig
} from '../services/updater-service'

export function registerHubAndUpdaterIpc(): void {
  // Auto Updater
  ipcMain.handle('updater:getStatus', () => getUpdateStatus())

  ipcMain.handle('updater:checkNow', async () => {
    return await checkForUpdates({ manual: true })
  })

  ipcMain.handle('updater:downloadUpdate', async () => {
    return await downloadAvailableUpdate()
  })

  ipcMain.handle('updater:restartAndInstall', async () => {
    return await restartAndInstallUpdate()
  })

  ipcMain.handle(
    'updater:setConfig',
    async (_e, patch: { serverUrl?: string; autoDownload?: boolean }) => {
      return await updateConfig(patch)
    }
  )

  // Hub Account & Plugin Marketplace
  ipcMain.handle('hub:getAuth', async () => {
    return await getHubAuth()
  })

  ipcMain.handle(
    'hub:register',
    async (_e, payload: { username: string; password: string; displayName?: string }) => {
      return await registerHubAccount(payload)
    }
  )

  ipcMain.handle(
    'hub:login',
    async (_e, payload: { username: string; password: string }) => {
      return await loginHubAccount(payload)
    }
  )

  ipcMain.handle('hub:logout', async () => {
    await logoutHubAccount()
  })

  ipcMain.handle(
    'hub:updateProfile',
    async (_e, payload: { displayName: string; bio: string }) => {
      return await updateHubProfile(payload)
    }
  )

  ipcMain.handle(
    'hub:listMarketPlugins',
    async (
      _e,
      params?: {
        q?: string
        category?: string
        sort?: 'popular' | 'newest'
        authorId?: string
      }
    ) => {
      return await listMarketPlugins(params)
    }
  )

  ipcMain.handle(
    'hub:publishLocalPlugin',
    async (_e, payload: { pluginId: string; changelog?: string }) => {
      return await publishLocalPluginToMarket(payload)
    }
  )

  ipcMain.handle(
    'hub:publishPackageFile',
    async (_e, payload: { filePath: string; changelog?: string }) => {
      return await publishPackageFileToMarket(payload)
    }
  )

  ipcMain.handle('hub:installMarketPlugin', async (_e, pluginId: string) => {
    const res = await installMarketPlugin(pluginId)
    if (res.ok) notifyMcpPluginsChanged()
    return res
  })

  ipcMain.handle('hub:deleteMarketPlugin', async (_e, pluginId: string) => {
    return await deleteMarketPlugin(pluginId)
  })

  // 3D Pet Marketplace
  ipcMain.handle(
    'hub:listMarketPets',
    async (
      _e,
      params?: {
        q?: string
        tag?: string
        sort?: 'popular' | 'newest'
        authorId?: string
      }
    ) => {
      return await listMarketPets(params)
    }
  )

  ipcMain.handle('hub:publishMarketPet', async (_e, payload: MarketPetPublishInput) => {
    return await publishMarketPet(payload)
  })

  ipcMain.handle(
    'hub:installMarketPet',
    async (_e, petId: string, options?: { activate?: boolean }) => {
      return await installMarketPet(String(petId || ''), options)
    }
  )

  ipcMain.handle('hub:deleteMarketPet', async (_e, petId: string) => {
    return await deleteMarketPet(String(petId || ''))
  })
}
