import {
  app,
  BrowserWindow,
  ClipboardItem,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  shell
} from 'electron'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type {
  AiChatRequest,
  AiConfigSnapshot,
  AiProfileUpsertInput,
  AudioExtractRequest,
  ExternalPluginRunRequest,
  FfmpegFrameRequest,
  FilePickOptions,
  HotkeyBinding,
  HotkeyTriggerEvent,
  McpServerSnapshot,
  MediaProgressEvent,
  PetCommandEvent,
  PetConfig,
  PluginActionRunRequest,
  PythonRunRequest,
  PythonStreamEvent,
  SaveBinaryFileRequest,
  TranscodeRecordingRequest,
  UpdateStatusSnapshot,
  VideoToGifRequest
} from '@shared/types'
import {
  chatWithGlobalAi,
  deleteAiProfile,
  fetchAiProfileModels,
  getAiConfigSnapshot,
  getAiPublicSnapshot,
  initAiService,
  setDefaultAiProfile,
  testAiProfile,
  upsertAiProfile
} from './services/ai-service'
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
} from './services/external-plugins'
import {
  cancelMediaJob,
  checkFfmpeg,
  extractAudio,
  extractFilmstripFfmpeg,
  extractFrameFfmpeg,
  listDesktopSources,
  probeVideo,
  resolveAudioExtractExt,
  setPendingCaptureSource,
  transcodeRecordingToPath,
  videoToGif
} from './services/media-service'
import {
  deleteMarketPlugin,
  getHubAuth,
  installMarketPlugin,
  listMarketPlugins,
  loginHubAccount,
  logoutHubAccount,
  publishLocalPluginToMarket,
  publishPackageFileToMarket,
  registerHubAccount,
  updateHubProfile
} from './services/hub-service'
import {
  getHotkeysSnapshot,
  initHotkeyService,
  runPluginAction,
  saveHotkeyBindings,
  setHotkeysSuspended,
  triggerHotkeyBinding
} from './services/hotkey-service'
import {
  callInternalMcpTool,
  clearMcpLogs,
  getMcpSnapshot,
  initMcpService,
  listEnabledInternalMcpTools,
  notifyMcpPluginsChanged,
  preflightInternalMcpTool,
  setMcpPluginToolsEnabled,
  setMcpToolEnabled,
  testMcpTool,
  updateMcpConfig
} from './services/mcp-server'
import {
  clearNodeDepsCache,
  getNodeDepsRootDir,
  getNodeEnv
} from './services/node-deps-service'
import {
  completePetOnboarding,
  endPetDrag,
  getPetSnapshot,
  inspectDroppedFiles,
  listPetDirectory,
  movePetDrag,
  notifyPetAiConfigChanged,
  notifyPetPointerHeartbeat,
  openPetSettingsInMain,
  readPetFileSnippet,
  resetPetPosition,
  sendPetCommand,
  setPetIgnoreMouseEvents,
  setPetOverlayActive,
  startPetDrag,
  updatePetConfig
} from './services/pet-service'
import { cancelRun, getPythonEnv, runPython } from './services/python-runner'
import { getSystemInfo, listListeningPorts } from './services/system-service'
import {
  checkForUpdates,
  downloadAvailableUpdate,
  getUpdateStatus,
  initAutoUpdater,
  restartAndInstallUpdate,
  updateConfig
} from './services/updater-service'

function resolveNonCollidingPath(dir: string, fileName: string): string {
  const parsed = path.parse(fileName)
  let candidate = path.join(dir, fileName)
  let counter = 1
  while (existsSync(candidate)) {
    candidate = path.join(dir, `${parsed.name}_${counter}${parsed.ext}`)
    counter += 1
  }
  return candidate
}

const dragIconCache = new Map<string, Electron.NativeImage>()
let cachedFallbackDragIcon: Electron.NativeImage | null = null

function getFallbackDragIcon(): Electron.NativeImage {
  if (cachedFallbackDragIcon && !cachedFallbackDragIcon.isEmpty()) {
    return cachedFallbackDragIcon
  }
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(process.cwd(), 'resources', 'icon.png')
  if (existsSync(iconPath)) {
    const img = nativeImage.createFromPath(iconPath)
    if (!img.isEmpty()) {
      cachedFallbackDragIcon = img.resize({ width: 32, height: 32 })
      return cachedFallbackDragIcon
    }
  }
  // 1x1 dark PNG fallback so startDrag always receives a valid non-empty NativeImage
  cachedFallbackDragIcon = nativeImage.createFromDataURL(
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAACXBIWXMAAAsTAAALEwEAmpwYAAAAOElEQVRYhe3OMQ0AIAwDMe5fGi/wEIoS0u7r2jMzAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgF8c3w4BA2Q7eWQAAAAASUVORK5CYII='
  )
  return cachedFallbackDragIcon
}

function getCachedDragIconForPath(filePath: string): Electron.NativeImage {
  const ext = path.extname(filePath).toLowerCase() || '__dir__'
  const hit = dragIconCache.get(ext)
  if (hit && !hit.isEmpty()) return hit
  // Warm OS shell icon cache asynchronously for subsequent drags without blocking DoDragDrop
  void app
    .getFileIcon(filePath, { size: 'normal' })
    .then((img) => {
      if (img && !img.isEmpty()) {
        dragIconCache.set(ext, img.resize({ width: 32, height: 32 }))
      }
    })
    .catch(() => undefined)
  return getFallbackDragIcon()
}

export function registerIpcHandlers(getMainWindow: () => BrowserWindow | null): void {
  const emitStream = (event: PythonStreamEvent): void => {
    const win = getMainWindow()
    if (win && !win.isDestroyed()) {
      win.webContents.send('python:stream', event)
    }
  }

  const emitMediaProgress = (event: MediaProgressEvent): void => {
    const win = getMainWindow()
    if (win && !win.isDestroyed()) {
      win.webContents.send('media:progress', event)
    }
  }

  const emitUpdateStatus = (snapshot: UpdateStatusSnapshot): void => {
    const win = getMainWindow()
    if (win && !win.isDestroyed()) {
      win.webContents.send('updater:status', snapshot)
    }
  }

  const emitHotkeyTrigger = (event: HotkeyTriggerEvent): void => {
    const win = getMainWindow()
    if (win && !win.isDestroyed()) {
      win.webContents.send('hotkeys:trigger', event)
    }
  }

  const emitHotkeyToast = (payload: {
    message: string
    kind?: 'info' | 'success' | 'error'
  }): void => {
    const win = getMainWindow()
    if (win && !win.isDestroyed()) {
      win.webContents.send('hotkeys:toast', payload)
    }
  }

  const emitMcpStatus = (snapshot: McpServerSnapshot): void => {
    const win = getMainWindow()
    if (win && !win.isDestroyed()) {
      win.webContents.send('mcp:status', snapshot)
    }
  }

  const emitMcpPluginDataChanged = (payload: { pluginId: string; toolName: string }): void => {
    const win = getMainWindow()
    if (win && !win.isDestroyed()) {
      win.webContents.send('mcp:pluginDataChanged', payload)
    }
  }

  const emitAiConfigChanged = (snapshot: AiConfigSnapshot): void => {
    const win = getMainWindow()
    if (win && !win.isDestroyed()) {
      win.webContents.send('ai:configChanged', snapshot)
    }
    notifyPetAiConfigChanged(snapshot)
  }

  initAiService(emitAiConfigChanged)
  initAutoUpdater(emitUpdateStatus)
  void initMcpService({
    onStatus: emitMcpStatus,
    onPluginDataChanged: emitMcpPluginDataChanged
  })
  initHotkeyService(getMainWindow, emitHotkeyTrigger, emitHotkeyToast, emitStream)

  // App / OS helpers
  ipcMain.handle('app:getSystemInfo', () => getSystemInfo())

  ipcMain.handle('app:openPath', async (_e, targetPath: string) => {
    return await shell.openPath(targetPath)
  })

  ipcMain.handle('app:showInFolder', (_e, targetPath: string) => {
    shell.showItemInFolder(targetPath)
  })

  ipcMain.handle('app:openExternal', async (_e, url: string) => {
    await shell.openExternal(url)
  })

  ipcMain.handle('app:pickPath', async (_e, options?: FilePickOptions) => {
    const win = getMainWindow()
    const properties: ('openFile' | 'openDirectory')[] =
      options?.mode === 'directory' ? ['openDirectory'] : ['openFile']

    const result = win
      ? await dialog.showOpenDialog(win, {
          title: options?.title || (options?.mode === 'directory' ? '选择文件夹' : '选择文件'),
          properties,
          filters: options?.filters
        })
      : await dialog.showOpenDialog({
          title: options?.title || (options?.mode === 'directory' ? '选择文件夹' : '选择文件'),
          properties,
          filters: options?.filters
        })

    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  ipcMain.handle('app:pickPaths', async (_e, options?: FilePickOptions) => {
    const win = getMainWindow()
    const properties: ('openFile' | 'openDirectory' | 'multiSelections')[] = [
      options?.mode === 'directory' ? 'openDirectory' : 'openFile',
      'multiSelections'
    ]
    const dialogOpts = {
      title: options?.title || (options?.mode === 'directory' ? '选择文件夹' : '选择文件（可多选）'),
      properties,
      filters: options?.filters
    }
    const result = win
      ? await dialog.showOpenDialog(win, dialogOpts)
      : await dialog.showOpenDialog(dialogOpts)
    if (result.canceled || result.filePaths.length === 0) return []
    return result.filePaths
  })

  ipcMain.on('app:startDrag', (event, rawPaths: unknown) => {
    const list = Array.isArray(rawPaths)
      ? rawPaths
          .map((p) => String(p || '').trim())
          .filter((p) => Boolean(p) && existsSync(p))
      : []
    if (list.length === 0) return
    try {
      const icon = getCachedDragIconForPath(list[0])
      event.sender.startDrag({
        file: list[0],
        files: list,
        icon
      })
    } catch {
      // Ignore drag cancellation / OS rejection
    }
  })

  ipcMain.handle('app:focusWindow', () => {
    const win = getMainWindow()
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    if (!win.isVisible()) win.show()
    win.focus()
  })

  ipcMain.handle('app:minimizeWindow', () => {
    const win = getMainWindow()
    if (!win || win.isDestroyed()) return
    win.minimize()
  })

  ipcMain.handle('app:copyText', async (_e, text: string) => {
    await clipboard.writeText(text)
  })

  ipcMain.handle('app:copyImageDataUrl', async (_e, dataUrl: string) => {
    try {
      const image = nativeImage.createFromDataURL(dataUrl)
      if (image.isEmpty()) return false
      const pngBuffer = image.toPNG()
      const blob = new Blob([new Uint8Array(pngBuffer)], { type: 'image/png' })
      await clipboard.write([new ClipboardItem({ 'image/png': blob })])
      return true
    } catch {
      return false
    }
  })

  ipcMain.handle('app:readClipboardImage', async () => {
    try {
      const items = await clipboard.read()
      for (const item of items) {
        const imgType = item.types.find((t) => t.startsWith('image/'))
        if (!imgType) continue
        const payload = await item.getType(imgType)
        if (payload instanceof Blob) {
          const buf = Buffer.from(await payload.arrayBuffer())
          if (buf.length > 0) {
            return `data:${imgType};base64,${buf.toString('base64')}`
          }
        }
      }
      return null
    } catch {
      return null
    }
  })

  // Global Hotkeys & Plugin Zero-Param Actions
  ipcMain.handle('hotkeys:getSnapshot', () => {
    return getHotkeysSnapshot()
  })

  ipcMain.handle('hotkeys:saveBindings', (_e, nextBindings: HotkeyBinding[]) => {
    return saveHotkeyBindings(nextBindings)
  })

  ipcMain.handle('hotkeys:setSuspended', (_e, suspended: boolean) => {
    setHotkeysSuspended(suspended)
  })

  ipcMain.handle('hotkeys:triggerBinding', async (_e, bindingId: string) => {
    return await triggerHotkeyBinding(bindingId)
  })

  ipcMain.handle('hotkeys:runPluginAction', async (_e, request: PluginActionRunRequest) => {
    return await runPluginAction(request)
  })

  ipcMain.handle('app:readTextFile', async (_e, filePath: string) => {
    try {
      const content = await readFile(filePath, 'utf-8')
      return { ok: true, content }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  })

  ipcMain.handle('app:saveBinaryFile', async (_e, request: SaveBinaryFileRequest) => {
    try {
      const rawBase64 = request.dataBase64.includes(',')
        ? request.dataBase64.split(',')[1]
        : request.dataBase64
      const buffer = Buffer.from(rawBase64, 'base64')

      if (request.silent && request.defaultDir && existsSync(request.defaultDir)) {
        const target = resolveNonCollidingPath(request.defaultDir, request.defaultName)
        await writeFile(target, buffer)
        return { ok: true, filePath: target }
      }

      const win = getMainWindow()
      const defaultPath = request.defaultDir
        ? path.join(request.defaultDir, request.defaultName)
        : request.defaultName

      const dialogOpts = {
        title: '保存图片',
        defaultPath,
        filters: request.filters
      }

      const picked = win
        ? await dialog.showSaveDialog(win, dialogOpts)
        : await dialog.showSaveDialog(dialogOpts)

      if (picked.canceled || !picked.filePath) {
        return { ok: false, canceled: true }
      }

      await writeFile(picked.filePath, buffer)
      return { ok: true, filePath: picked.filePath }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  })

  ipcMain.handle('app:setThemeOverlay', (_e, theme: 'dark' | 'light') => {
    const win = getMainWindow()
    if (win && !win.isDestroyed() && process.platform === 'win32') {
      win.setTitleBarOverlay({
        color: theme === 'dark' ? '#09090b' : '#f2f2f4',
        symbolColor: theme === 'dark' ? '#a1a1aa' : '#52525b',
        height: 38
      })
    }
  })

  // System tools
  ipcMain.handle('system:listPorts', async () => {
    return await listListeningPorts()
  })

  // Media / FFmpeg tools
  ipcMain.handle('media:checkFfmpeg', async () => {
    return await checkFfmpeg()
  })

  ipcMain.handle('media:probeVideo', async (_e, filePath: string) => {
    return await probeVideo(filePath)
  })

  ipcMain.handle('media:extractFrame', async (_e, request: FfmpegFrameRequest) => {
    return await extractFrameFfmpeg(request)
  })

  ipcMain.handle('media:extractFilmstrip', async (_e, filePath: string, count?: number) => {
    return await extractFilmstripFfmpeg(filePath, count)
  })

  ipcMain.handle('media:listDesktopSources', async () => {
    return await listDesktopSources()
  })

  ipcMain.handle(
    'media:selectCaptureSource',
    (_e, opts: { sourceId: string; includeSystemAudio: boolean }) => {
      setPendingCaptureSource(opts)
    }
  )

  ipcMain.handle('media:videoToGif', async (_e, request: VideoToGifRequest) => {
    return await videoToGif(request, emitMediaProgress)
  })

  ipcMain.handle(
    'media:saveFileCopy',
    async (
      _e,
      opts: {
        sourcePath: string
        defaultName: string
        defaultDir?: string
        silent?: boolean
        filters?: { name: string; extensions: string[] }[]
      }
    ) => {
      try {
        if (!existsSync(opts.sourcePath)) {
          return { ok: false, error: '源文件不存在' }
        }
        if (opts.silent && opts.defaultDir && existsSync(opts.defaultDir)) {
          const target = resolveNonCollidingPath(opts.defaultDir, opts.defaultName)
          await copyFile(opts.sourcePath, target)
          return { ok: true, filePath: target }
        }
        const win = getMainWindow()
        const defaultPath = opts.defaultDir
          ? path.join(opts.defaultDir, opts.defaultName)
          : opts.defaultName
        const dialogOpts = {
          title: '保存文件',
          defaultPath,
          filters: opts.filters
        }
        const picked = win
          ? await dialog.showSaveDialog(win, dialogOpts)
          : await dialog.showSaveDialog(dialogOpts)
        if (picked.canceled || !picked.filePath) {
          return { ok: false, canceled: true }
        }
        await copyFile(opts.sourcePath, picked.filePath)
        return { ok: true, filePath: picked.filePath }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  ipcMain.handle('media:extractAudio', async (_e, request: AudioExtractRequest) => {
    try {
      const ext = await resolveAudioExtractExt(
        request.filePath,
        request.format,
        request.trackIndex ?? 0
      )
      const parsed = path.parse(request.filePath)
      const defaultName = `${parsed.name}_audio.${ext}`
      const defaultDir = request.outputDir || parsed.dir

      let targetPath: string
      if (request.silent && defaultDir && existsSync(defaultDir)) {
        targetPath = resolveNonCollidingPath(defaultDir, defaultName)
      } else {
        const win = getMainWindow()
        const dialogOpts = {
          title: '保存提取的音频',
          defaultPath: path.join(defaultDir, defaultName),
          filters: [{ name: `${ext.toUpperCase()} 音频`, extensions: [ext] }]
        }
        const picked = win
          ? await dialog.showSaveDialog(win, dialogOpts)
          : await dialog.showSaveDialog(dialogOpts)
        if (picked.canceled || !picked.filePath) {
          return { ok: false, canceled: true }
        }
        targetPath = picked.filePath
      }

      return await extractAudio(request, targetPath, emitMediaProgress)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('media:transcodeRecording', async (_e, request: TranscodeRecordingRequest) => {
    try {
      const ext = request.outputFormat
      const win = getMainWindow()
      const dialogOpts = {
        title: '保存录制文件',
        defaultPath: request.defaultName.endsWith(`.${ext}`)
          ? request.defaultName
          : `${request.defaultName}.${ext}`,
        filters: [{ name: `${ext.toUpperCase()} 文件`, extensions: [ext] }]
      }
      const picked = win
        ? await dialog.showSaveDialog(win, dialogOpts)
        : await dialog.showSaveDialog(dialogOpts)
      if (picked.canceled || !picked.filePath) {
        return { ok: false, canceled: true }
      }
      return await transcodeRecordingToPath(request, picked.filePath, emitMediaProgress)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('media:cancelJob', (_e, runId: string) => {
    return cancelMediaJob(runId)
  })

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
    return snap
  })

  ipcMain.handle('plugins:reloadExternal', async () => {
    const snap = await scanExternalPlugins()
    notifyMcpPluginsChanged()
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
    if (res.ok) notifyMcpPluginsChanged()
    return res
  })

  ipcMain.handle('plugins:inspectBundleText', async (_e, rawText: string) => {
    return await inspectPluginBundleText(rawText)
  })

  ipcMain.handle('plugins:installFromBundleText', async (_e, rawText: string) => {
    const res = await installPluginFromBundleText(rawText)
    if (res.ok) notifyMcpPluginsChanged()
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
    if (res.ok) notifyMcpPluginsChanged()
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

  // Auto Updater
  ipcMain.handle('updater:getStatus', () => {
    return getUpdateStatus()
  })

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

  // Built-in Local MCP Server
  ipcMain.handle('mcp:getSnapshot', () => {
    return getMcpSnapshot()
  })

  ipcMain.handle(
    'mcp:updateConfig',
    async (
      _e,
      patch: {
        enabled?: boolean
        port?: number
        requireAuth?: boolean
        regenerateToken?: boolean
      }
    ) => {
      return await updateMcpConfig(patch)
    }
  )

  ipcMain.handle('mcp:setToolEnabled', (_e, exposedName: string, enabled: boolean) => {
    return setMcpToolEnabled(exposedName, enabled)
  })

  ipcMain.handle('mcp:setPluginToolsEnabled', (_e, pluginId: string, enabled: boolean) => {
    return setMcpPluginToolsEnabled(pluginId, enabled)
  })

  ipcMain.handle('mcp:clearLogs', () => {
    return clearMcpLogs()
  })

  ipcMain.handle(
    'mcp:testTool',
    async (_e, exposedName: string, args?: Record<string, unknown>) => {
      return await testMcpTool(exposedName, args)
    }
  )

  // Global Multi-Provider AI Configuration & Unified Chat Gateway
  ipcMain.handle('ai:getConfig', () => {
    return getAiConfigSnapshot()
  })

  ipcMain.handle('ai:listPublicProfiles', () => {
    return getAiPublicSnapshot(true)
  })

  ipcMain.handle('ai:saveProfile', (_e, input: AiProfileUpsertInput) => {
    return upsertAiProfile(input)
  })

  ipcMain.handle('ai:deleteProfile', (_e, profileId: string) => {
    return deleteAiProfile(profileId)
  })

  ipcMain.handle('ai:setDefaultProfile', (_e, profileId: string | null) => {
    return setDefaultAiProfile(profileId)
  })

  ipcMain.handle('ai:testProfile', async (_e, profileIdOrDraft: string | AiProfileUpsertInput) => {
    return await testAiProfile(profileIdOrDraft)
  })

  ipcMain.handle('ai:fetchModels', async (_e, profileIdOrDraft: string | AiProfileUpsertInput) => {
    return await fetchAiProfileModels(profileIdOrDraft)
  })

  ipcMain.handle('ai:chat', async (_e, request: AiChatRequest) => {
    return await chatWithGlobalAi(request)
  })

  // Built-in 3D Three.js Desktop Pet (Manbo)
  ipcMain.handle('pet:getSnapshot', () => {
    return getPetSnapshot()
  })

  ipcMain.handle('pet:updateConfig', (_e, patch: Partial<PetConfig>) => {
    return updatePetConfig(patch || {})
  })

  ipcMain.handle('pet:completeOnboarding', (_e, enablePet: boolean) => {
    return completePetOnboarding(Boolean(enablePet))
  })

  ipcMain.handle('pet:sendCommand', (_e, command: PetCommandEvent) => {
    return sendPetCommand(command)
  })

  ipcMain.handle('pet:resetPosition', () => {
    return resetPetPosition()
  })

  ipcMain.on('pet:setIgnoreMouseEvents', (_e, ignore: boolean) => {
    setPetIgnoreMouseEvents(Boolean(ignore))
  })

  ipcMain.on('pet:pointerHeartbeat', () => {
    notifyPetPointerHeartbeat()
  })

  ipcMain.on('pet:setOverlayActive', (_e, active: boolean) => {
    setPetOverlayActive(Boolean(active))
  })

  ipcMain.on('pet:startDrag', () => {
    startPetDrag()
  })

  ipcMain.on('pet:moveDrag', () => {
    movePetDrag()
  })

  ipcMain.on('pet:endDrag', () => {
    endPetDrag()
  })

  ipcMain.handle('pet:inspectDroppedFiles', (_e, filePaths: string[]) => {
    return inspectDroppedFiles(Array.isArray(filePaths) ? filePaths : [])
  })

  ipcMain.handle(
    'pet:readFileSnippet',
    (_e, filePath: string, offset?: number, maxBytes?: number) => {
      return readPetFileSnippet(filePath, offset, maxBytes)
    }
  )

  ipcMain.handle('pet:listDirectory', (_e, dirPath: string, limit?: number) => {
    return listPetDirectory(dirPath, limit)
  })

  ipcMain.handle('pet:listMcpTools', () => {
    return listEnabledInternalMcpTools()
  })

  ipcMain.handle(
    'pet:preflightMcpTool',
    (_e, exposedName: string, args?: Record<string, unknown>) => {
      return preflightInternalMcpTool(String(exposedName || ''), args || {}, '桌面宠物 (曼波)')
    }
  )

  ipcMain.handle(
    'pet:callMcpTool',
    (
      _e,
      exposedName: string,
      args?: Record<string, unknown>,
      options?: { skipDialogConfirm?: boolean }
    ) => {
      return callInternalMcpTool(
        String(exposedName || ''),
        args || {},
        '桌面宠物 (曼波)',
        options?.skipDialogConfirm ? { skipDialogConfirm: true } : undefined
      )
    }
  )

  ipcMain.handle('pet:openMainSettings', (_e, tab?: 'pet' | 'ai' | 'mcp') => {
    openPetSettingsInMain(tab === 'ai' || tab === 'mcp' ? tab : 'pet')
  })
}
