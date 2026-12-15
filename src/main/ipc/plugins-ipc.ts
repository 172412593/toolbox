import { dialog, ipcMain, shell } from 'electron'
import { mkdir, writeFile } from 'node:fs/promises'
import type { ExternalPluginRunRequest, PythonRunRequest } from '@shared/types'
import {
  buildPluginZipBuffer,
  getExternalPluginsDir,
  inspectPluginBundleText,
  inspectPluginPackagePath,
  installPluginFromBundleText,
  installPluginFromPath,
  runExternalPlugin,
  scanExternalPlugins,
  uninstallExternalPlugin
} from '../services/external-plugins'
import { notifyMcpPluginsChanged } from '../services/mcp-server'
import {
  clearNodeDepsCache,
  getNodeDepsRootDir,
  getNodeEnv
} from '../services/node-deps-service'
import {
  callPluginBackgroundRpc,
  getPluginBackgroundSnapshot,
  restartPluginBackgroundService,
  startPluginBackgroundService,
  stopPluginBackgroundService,
  syncPluginBackgroundServices
} from '../services/plugin-background-service'
import { cancelRun, getPythonEnv, runPython } from '../services/python-runner'
import type { IpcContext } from './shared'

export function registerPluginsIpc(ctx: IpcContext): void {
  const { getMainWindow, emitStream } = ctx

  // Python runner
  ipcMain.handle('python:getEnv', async () => {
    return await getPythonEnv()
  })

  ipcMain.handle('python:run', async (_e, request: PythonRunRequest) => {
    return await runPython(request, emitStream)
  })

  ipcMain.handle('python:cancel', (_e, runId: string) => {
    return cancelRun(runId)
  })

  // External plugins
  ipcMain.handle('plugins:listExternal', async () => {
    const snap = await scanExternalPlugins()
    notifyMcpPluginsChanged()
    void syncPluginBackgroundServices(snap.plugins)
    return snap
  })

  ipcMain.handle('plugins:reloadExternal', async () => {
    const snap = await scanExternalPlugins()
    notifyMcpPluginsChanged()
    void syncPluginBackgroundServices(snap.plugins)
    return snap
  })

  ipcMain.handle('plugins:openPluginsDir', async () => {
    const dir = getExternalPluginsDir()
    await shell.openPath(dir)
    return dir
  })

  ipcMain.handle('plugins:runExternal', async (_e, request: ExternalPluginRunRequest) => {
    return await runExternalPlugin(request, emitStream)
  })

  ipcMain.handle('plugins:inspectPackagePath', async (_e, sourcePath: string) => {
    return await inspectPluginPackagePath(sourcePath)
  })

  ipcMain.handle('plugins:installFromPath', async (_e, sourcePath: string) => {
    const res = await installPluginFromPath(sourcePath)
    if (res.ok) {
      notifyMcpPluginsChanged()
      void syncPluginBackgroundServices()
    }
    return res
  })

  ipcMain.handle('plugins:inspectBundleText', async (_e, rawText: string) => {
    return await inspectPluginBundleText(rawText)
  })

  ipcMain.handle('plugins:installFromBundleText', async (_e, rawText: string) => {
    const res = await installPluginFromBundleText(rawText)
    if (res.ok) {
      notifyMcpPluginsChanged()
      void syncPluginBackgroundServices()
    }
    return res
  })

  ipcMain.handle('plugins:exportPackage', async (_e, pluginId: string) => {
    try {
      const built = await buildPluginZipBuffer(pluginId)
      if (!built.ok || !built.buffer || !built.defaultFileName) {
        return { ok: false, error: built.error || '打包失败' }
      }

      const win = getMainWindow()
      const dialogOpts = {
        title: '导出 ToolBox 插件包',
        defaultPath: built.defaultFileName,
        filters: [
          { name: 'ToolBox 插件包 (*.tbplugin)', extensions: ['tbplugin'] },
          { name: 'ZIP 压缩包 (*.zip)', extensions: ['zip'] }
        ]
      }
      const picked = win
        ? await dialog.showSaveDialog(win, dialogOpts)
        : await dialog.showSaveDialog(dialogOpts)

      if (picked.canceled || !picked.filePath) {
        return { ok: false, canceled: true }
      }

      await writeFile(picked.filePath, built.buffer)
      return { ok: true, filePath: picked.filePath, sizeBytes: built.buffer.length }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('plugins:uninstallExternal', async (_e, pluginId: string) => {
    const res = await uninstallExternalPlugin(pluginId)
    if (res.ok) {
      notifyMcpPluginsChanged()
      void syncPluginBackgroundServices()
    }
    return res
  })

  ipcMain.handle('plugins:getNodeEnv', async () => {
    return await getNodeEnv()
  })

  ipcMain.handle('plugins:clearNodeDepsCache', async () => {
    return await clearNodeDepsCache()
  })

  ipcMain.handle('plugins:openNodeDepsDir', async () => {
    const dir = getNodeDepsRootDir()
    await mkdir(dir, { recursive: true })
    await shell.openPath(dir)
    return dir
  })

  // Persistent background plugin services
  ipcMain.handle('plugins:getBackgroundSnapshot', () => {
    return getPluginBackgroundSnapshot()
  })

  ipcMain.handle('plugins:startBackground', async (_e, pluginId: string) => {
    return await startPluginBackgroundService(String(pluginId || ''))
  })

  ipcMain.handle('plugins:stopBackground', (_e, pluginId: string) => {
    return stopPluginBackgroundService(String(pluginId || ''))
  })

  ipcMain.handle('plugins:restartBackground', async (_e, pluginId: string) => {
    return await restartPluginBackgroundService(String(pluginId || ''))
  })

  ipcMain.handle(
    'plugins:callBackgroundRpc',
    async (
      _e,
      pluginId: string,
      method: string,
      params?: Record<string, unknown>,
      timeoutMs?: number
    ) => {
      return await callPluginBackgroundRpc(String(pluginId || ''), String(method || ''), params, timeoutMs)
    }
  )
}
