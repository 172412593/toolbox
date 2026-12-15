import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { supportsSystemAudioCapture } from '@shared/capture-capabilities'
import type {
  AiChatRequest,
  AiChatStreamEvent,
  AiConfigSnapshot,
  AiProfileUpsertInput,
  AudioExtractRequest,
  AutomationRule,
  AutomationSnapshot,
  BackgroundJobArtifact,
  BackgroundJobCreateInput,
  BackgroundJobUpdatePatch,
  BackupExportOptions,
  BackupImportOptions,
  ClipboardConfig,
  ClipboardSnapshot,
  ExternalPluginRunRequest,
  FfmpegFrameRequest,
  FilePickOptions,
  HotkeyBinding,
  HotkeyTriggerEvent,
  JobsSnapshot,
  LauncherResultItem,
  ManagedBrowserSnapshot,
  McpServerSnapshot,
  MediaProgressEvent,
  PetAnimState,
  PetBubbleState,
  PetChatHistoryItem,
  PetCommandEvent,
  PetConfig,
  PetCursorEvent,
  PetDroppedFileInfo,
  PetExpressionId,
  PetHeldFilesEvent,
  PetNotifyRequest,
  PetPromptEvent,
  PetReactRequest,
  PetSnapshot,
  PetUiState,
  PluginActionRunRequest,
  PluginBackgroundEvent,
  PluginBackgroundSnapshot,
  PluginStorageSetMeta,
  PythonRunRequest,
  PythonStreamEvent,
  SaveBinaryFileRequest,
  ScreenshotActionPayload,
  SelectionContextState,
  ToolboxAPI,
  TranscodeRecordingRequest,
  TransferPayload,
  TransferReceivedEvent,
  UpdateStatusSnapshot,
  VideoToGifRequest
} from '@shared/types'

const api: ToolboxAPI = {
  app: {
    getSystemInfo: () => ipcRenderer.invoke('app:getSystemInfo'),
    openPath: (targetPath: string) => ipcRenderer.invoke('app:openPath', targetPath),
    showInFolder: (targetPath: string) => ipcRenderer.invoke('app:showInFolder', targetPath),
    openExternal: (url: string) => ipcRenderer.invoke('app:openExternal', url),
    pickPath: (options?: FilePickOptions) => ipcRenderer.invoke('app:pickPath', options),
    pickPaths: (options?: FilePickOptions) => ipcRenderer.invoke('app:pickPaths', options),
    startDrag: (filePaths: string[]) => ipcRenderer.send('app:startDrag', filePaths),
    focusWindow: () => ipcRenderer.invoke('app:focusWindow'),
    minimizeWindow: () => ipcRenderer.invoke('app:minimizeWindow'),
    getFilePath: (file: File) => {
      try {
        return webUtils.getPathForFile(file)
      } catch {
        return ''
      }
    },
    copyText: (text: string) => ipcRenderer.invoke('app:copyText', text),
    copyImageDataUrl: (dataUrl: string) => ipcRenderer.invoke('app:copyImageDataUrl', dataUrl),
    readClipboardImage: () => ipcRenderer.invoke('app:readClipboardImage'),
    readTextFile: (filePath: string) => ipcRenderer.invoke('app:readTextFile', filePath),
    saveBinaryFile: (request: SaveBinaryFileRequest) =>
      ipcRenderer.invoke('app:saveBinaryFile', request),
    setThemeOverlay: (theme: 'dark' | 'light') => ipcRenderer.invoke('app:setThemeOverlay', theme)
  },
  hotkeys: {
    getSnapshot: () => ipcRenderer.invoke('hotkeys:getSnapshot'),
    saveBindings: (bindings: HotkeyBinding[]) =>
      ipcRenderer.invoke('hotkeys:saveBindings', bindings),
    setSuspended: (suspended: boolean) => ipcRenderer.invoke('hotkeys:setSuspended', suspended),
    triggerBinding: (bindingId: string) => ipcRenderer.invoke('hotkeys:triggerBinding', bindingId),
    runPluginAction: (request: PluginActionRunRequest) =>
      ipcRenderer.invoke('hotkeys:runPluginAction', request),
    onTrigger: (listener: (event: HotkeyTriggerEvent) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: HotkeyTriggerEvent): void => {
        listener(payload)
      }
      ipcRenderer.on('hotkeys:trigger', wrapped)
      return () => {
        ipcRenderer.removeListener('hotkeys:trigger', wrapped)
      }
    },
    onToast: (
      listener: (payload: { message: string; kind?: 'info' | 'success' | 'error' }) => void
    ) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        payload: { message: string; kind?: 'info' | 'success' | 'error' }
      ): void => {
        listener(payload)
      }
      ipcRenderer.on('hotkeys:toast', wrapped)
      return () => {
        ipcRenderer.removeListener('hotkeys:toast', wrapped)
      }
    }
  },
  system: {
    listPorts: () => ipcRenderer.invoke('system:listPorts')
  },
  media: {
    systemAudioSupported: supportsSystemAudioCapture(process.platform, process.getSystemVersion()),
    checkFfmpeg: () => ipcRenderer.invoke('media:checkFfmpeg'),
    probeVideo: (filePath: string) => ipcRenderer.invoke('media:probeVideo', filePath),
    extractFrame: (request: FfmpegFrameRequest) => ipcRenderer.invoke('media:extractFrame', request),
    extractFilmstrip: (filePath: string, count?: number) =>
      ipcRenderer.invoke('media:extractFilmstrip', filePath, count),
    listDesktopSources: () => ipcRenderer.invoke('media:listDesktopSources'),
    selectCaptureSource: (opts: { sourceId: string; includeSystemAudio: boolean }) =>
      ipcRenderer.invoke('media:selectCaptureSource', opts),
    videoToGif: (request: VideoToGifRequest) => ipcRenderer.invoke('media:videoToGif', request),
    saveFileCopy: (opts: {
      sourcePath: string
      defaultName: string
      defaultDir?: string
      silent?: boolean
      filters?: { name: string; extensions: string[] }[]
    }) => ipcRenderer.invoke('media:saveFileCopy', opts),
    extractAudio: (request: AudioExtractRequest) => ipcRenderer.invoke('media:extractAudio', request),
    transcodeRecording: (request: TranscodeRecordingRequest) =>
      ipcRenderer.invoke('media:transcodeRecording', request),
    cancelJob: (runId: string) => ipcRenderer.invoke('media:cancelJob', runId),
    onProgress: (listener: (event: MediaProgressEvent) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: MediaProgressEvent): void => {
        listener(payload)
      }
      ipcRenderer.on('media:progress', wrapped)
      return () => {
        ipcRenderer.removeListener('media:progress', wrapped)
      }
    }
  },
  python: {
    getEnv: () => ipcRenderer.invoke('python:getEnv'),
    run: (request: PythonRunRequest) => ipcRenderer.invoke('python:run', request),
    cancel: (runId: string) => ipcRenderer.invoke('python:cancel', runId),
    onStream: (listener: (event: PythonStreamEvent) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: PythonStreamEvent): void => {
        listener(payload)
      }
      ipcRenderer.on('python:stream', wrapped)
      return () => {
        ipcRenderer.removeListener('python:stream', wrapped)
      }
    }
  },
  plugins: {
    listExternal: () => ipcRenderer.invoke('plugins:listExternal'),
    reloadExternal: () => ipcRenderer.invoke('plugins:reloadExternal'),
    openPluginsDir: () => ipcRenderer.invoke('plugins:openPluginsDir'),
    runExternal: (request: ExternalPluginRunRequest) =>
      ipcRenderer.invoke('plugins:runExternal', request),
    inspectPackagePath: (sourcePath: string) =>
      ipcRenderer.invoke('plugins:inspectPackagePath', sourcePath),
    installFromPath: (sourcePath: string) =>
      ipcRenderer.invoke('plugins:installFromPath', sourcePath),
    inspectBundleText: (rawText: string) =>
      ipcRenderer.invoke('plugins:inspectBundleText', rawText),
    installFromBundleText: (rawText: string) =>
      ipcRenderer.invoke('plugins:installFromBundleText', rawText),
    exportPackage: (pluginId: string) => ipcRenderer.invoke('plugins:exportPackage', pluginId),
    uninstallExternal: (pluginId: string) =>
      ipcRenderer.invoke('plugins:uninstallExternal', pluginId),
    getNodeEnv: () => ipcRenderer.invoke('plugins:getNodeEnv'),
    clearNodeDepsCache: () => ipcRenderer.invoke('plugins:clearNodeDepsCache'),
    openNodeDepsDir: () => ipcRenderer.invoke('plugins:openNodeDepsDir'),
    getBackgroundSnapshot: () => ipcRenderer.invoke('plugins:getBackgroundSnapshot'),
    startBackground: (pluginId: string) => ipcRenderer.invoke('plugins:startBackground', pluginId),
    stopBackground: (pluginId: string) => ipcRenderer.invoke('plugins:stopBackground', pluginId),
    restartBackground: (pluginId: string) =>
      ipcRenderer.invoke('plugins:restartBackground', pluginId),
    callBackgroundRpc: (
      pluginId: string,
      method: string,
      params?: Record<string, unknown>,
      timeoutMs?: number
    ) => ipcRenderer.invoke('plugins:callBackgroundRpc', pluginId, method, params, timeoutMs),
    onBackgroundStatus: (listener: (snapshot: PluginBackgroundSnapshot) => void) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        payload: PluginBackgroundSnapshot
      ): void => {
        listener(payload)
      }
      ipcRenderer.on('plugins:backgroundStatus', wrapped)
      return () => {
        ipcRenderer.removeListener('plugins:backgroundStatus', wrapped)
      }
    },
    onBackgroundEvent: (listener: (event: PluginBackgroundEvent) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: PluginBackgroundEvent): void => {
        listener(payload)
      }
      ipcRenderer.on('plugins:backgroundEvent', wrapped)
      return () => {
        ipcRenderer.removeListener('plugins:backgroundEvent', wrapped)
      }
    }
  },
  updater: {
    getStatus: () => ipcRenderer.invoke('updater:getStatus'),
    checkNow: () => ipcRenderer.invoke('updater:checkNow'),
    downloadUpdate: () => ipcRenderer.invoke('updater:downloadUpdate'),
    restartAndInstall: () => ipcRenderer.invoke('updater:restartAndInstall'),
    setConfig: (patch: { serverUrl?: string; autoDownload?: boolean }) =>
      ipcRenderer.invoke('updater:setConfig', patch),
    onStatus: (listener: (snapshot: UpdateStatusSnapshot) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: UpdateStatusSnapshot): void => {
        listener(payload)
      }
      ipcRenderer.on('updater:status', wrapped)
      return () => {
        ipcRenderer.removeListener('updater:status', wrapped)
      }
    }
  },
  hub: {
    getAuth: () => ipcRenderer.invoke('hub:getAuth'),
    register: (payload) => ipcRenderer.invoke('hub:register', payload),
    login: (payload) => ipcRenderer.invoke('hub:login', payload),
    logout: () => ipcRenderer.invoke('hub:logout'),
    updateProfile: (payload) => ipcRenderer.invoke('hub:updateProfile', payload),
    listMarketPlugins: (params) => ipcRenderer.invoke('hub:listMarketPlugins', params),
    publishLocalPlugin: (payload) => ipcRenderer.invoke('hub:publishLocalPlugin', payload),
    publishPackageFile: (payload) => ipcRenderer.invoke('hub:publishPackageFile', payload),
    installMarketPlugin: (pluginId) => ipcRenderer.invoke('hub:installMarketPlugin', pluginId),
    deleteMarketPlugin: (pluginId) => ipcRenderer.invoke('hub:deleteMarketPlugin', pluginId),
    listMarketPets: (params) => ipcRenderer.invoke('hub:listMarketPets', params),
    publishMarketPet: (payload) => ipcRenderer.invoke('hub:publishMarketPet', payload),
    installMarketPet: (petId, options) => ipcRenderer.invoke('hub:installMarketPet', petId, options),
    deleteMarketPet: (petId) => ipcRenderer.invoke('hub:deleteMarketPet', petId)
  },
  mcp: {
    getSnapshot: () => ipcRenderer.invoke('mcp:getSnapshot'),
    updateConfig: (patch) => ipcRenderer.invoke('mcp:updateConfig', patch),
    setToolEnabled: (exposedName, enabled) =>
      ipcRenderer.invoke('mcp:setToolEnabled', exposedName, enabled),
    setPluginToolsEnabled: (pluginId, enabled) =>
      ipcRenderer.invoke('mcp:setPluginToolsEnabled', pluginId, enabled),
    clearLogs: () => ipcRenderer.invoke('mcp:clearLogs'),
    testTool: (exposedName, args) => ipcRenderer.invoke('mcp:testTool', exposedName, args),
    onStatus: (listener: (snapshot: McpServerSnapshot) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: McpServerSnapshot): void => {
        listener(payload)
      }
      ipcRenderer.on('mcp:status', wrapped)
      return () => {
        ipcRenderer.removeListener('mcp:status', wrapped)
      }
    },
    onPluginDataChanged: (listener: (payload: { pluginId: string; toolName: string }) => void) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        payload: { pluginId: string; toolName: string }
      ): void => {
        listener(payload)
      }
      ipcRenderer.on('mcp:pluginDataChanged', wrapped)
      return () => {
        ipcRenderer.removeListener('mcp:pluginDataChanged', wrapped)
      }
    }
  },
  ai: {
    getConfig: () => ipcRenderer.invoke('ai:getConfig'),
    listPublicProfiles: () => ipcRenderer.invoke('ai:listPublicProfiles'),
    saveProfile: (input: AiProfileUpsertInput) => ipcRenderer.invoke('ai:saveProfile', input),
    deleteProfile: (profileId: string) => ipcRenderer.invoke('ai:deleteProfile', profileId),
    setDefaultProfile: (profileId: string | null) =>
      ipcRenderer.invoke('ai:setDefaultProfile', profileId),
    testProfile: (profileIdOrDraft: string | AiProfileUpsertInput) =>
      ipcRenderer.invoke('ai:testProfile', profileIdOrDraft),
    fetchModels: (profileIdOrDraft: string | AiProfileUpsertInput) =>
      ipcRenderer.invoke('ai:fetchModels', profileIdOrDraft),
    chat: (request: AiChatRequest) => ipcRenderer.invoke('ai:chat', request),
    cancelChat: (streamId: string) => ipcRenderer.invoke('ai:cancelChat', streamId),
    onStream: (listener: (event: AiChatStreamEvent) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: AiChatStreamEvent): void => {
        listener(payload)
      }
      ipcRenderer.on('ai:stream', wrapped)
      return () => {
        ipcRenderer.removeListener('ai:stream', wrapped)
      }
    },
    onConfigChange: (listener: (snapshot: AiConfigSnapshot) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: AiConfigSnapshot): void => {
        listener(payload)
      }
      ipcRenderer.on('ai:configChanged', wrapped)
      return () => {
        ipcRenderer.removeListener('ai:configChanged', wrapped)
      }
    }
  },
  pet: {
    getSnapshot: () => ipcRenderer.invoke('pet:getSnapshot'),
    updateConfig: (patch: Partial<PetConfig>) => ipcRenderer.invoke('pet:updateConfig', patch),
    completeOnboarding: (enablePet: boolean) =>
      ipcRenderer.invoke('pet:completeOnboarding', enablePet),
    sendCommand: (command: PetCommandEvent) => ipcRenderer.invoke('pet:sendCommand', command),
    resetPosition: () => ipcRenderer.invoke('pet:resetPosition'),
    setIgnoreMouseEvents: (ignore: boolean) => ipcRenderer.send('pet:setIgnoreMouseEvents', ignore),
    notifyPointerHeartbeat: () => ipcRenderer.send('pet:pointerHeartbeat'),
    setOverlayActive: (active: boolean) => ipcRenderer.send('pet:setOverlayActive', active),
    getUiState: () => ipcRenderer.invoke('pet:getUiState'),
    setChatOpen: (open: boolean, options?: { focus?: boolean }) =>
      ipcRenderer.send('pet:setChatOpen', open, options),
    toggleChat: () => ipcRenderer.send('pet:toggleChat'),
    resizeChatWindow: (width: number, height: number) =>
      ipcRenderer.send('pet:resizeChatWindow', width, height),
    openContextMenu: (screenX?: number, screenY?: number) =>
      ipcRenderer.send('pet:openContextMenu', screenX, screenY),
    closeContextMenu: () => ipcRenderer.send('pet:closeContextMenu'),
    resizeMenuWindow: (width: number, height: number) =>
      ipcRenderer.send('pet:resizeMenuWindow', width, height),
    showBubble: (text: string, durationMs?: number) =>
      ipcRenderer.send('pet:showBubble', text, durationMs),
    dismissBubble: () => ipcRenderer.send('pet:dismissBubble'),
    resizeBubbleWindow: (width: number, height: number) =>
      ipcRenderer.send('pet:resizeBubbleWindow', width, height),
    getBubbleState: () => ipcRenderer.invoke('pet:getBubbleState'),
    notifyFromPlugin: (request: PetNotifyRequest) =>
      ipcRenderer.invoke('pet:notifyFromPlugin', request),
    reactFromPlugin: (request: PetReactRequest) =>
      ipcRenderer.invoke('pet:reactFromPlugin', request),
    getPluginStatus: (pluginId?: string) => ipcRenderer.invoke('pet:getPluginStatus', pluginId),
    invokeBubbleAction: (bubbleId: number, actionId: string) =>
      ipcRenderer.invoke('pet:invokeBubbleAction', bubbleId, actionId),
    syncRuntimeState: (patch: { animState?: PetAnimState; activeExpr?: PetExpressionId }) =>
      ipcRenderer.send('pet:syncRuntimeState', patch),
    setHeldFiles: (
      files: PetDroppedFileInfo[],
      options?: { openChat?: boolean; announce?: boolean }
    ) => ipcRenderer.send('pet:setHeldFiles', files, options),
    startDrag: () => ipcRenderer.send('pet:startDrag'),
    moveDrag: () => ipcRenderer.send('pet:moveDrag'),
    endDrag: () => ipcRenderer.send('pet:endDrag'),
    inspectDroppedFiles: (filePaths: string[]) =>
      ipcRenderer.invoke('pet:inspectDroppedFiles', filePaths),
    readFileSnippet: (filePath: string, offset?: number, maxBytes?: number) =>
      ipcRenderer.invoke('pet:readFileSnippet', filePath, offset, maxBytes),
    listDirectory: (dirPath: string, limit?: number) =>
      ipcRenderer.invoke('pet:listDirectory', dirPath, limit),
    listMcpTools: () => ipcRenderer.invoke('pet:listMcpTools'),
    preflightMcpTool: (exposedName: string, args?: Record<string, unknown>) =>
      ipcRenderer.invoke('pet:preflightMcpTool', exposedName, args),
    callMcpTool: (
      exposedName: string,
      args?: Record<string, unknown>,
      options?: { skipDialogConfirm?: boolean }
    ) => ipcRenderer.invoke('pet:callMcpTool', exposedName, args, options),
    openMainSettings: (tab?: 'pet' | 'ai' | 'mcp') =>
      ipcRenderer.invoke('pet:openMainSettings', tab),
    loadChatHistory: () => ipcRenderer.invoke('pet:loadChatHistory'),
    saveChatHistory: (items: PetChatHistoryItem[]) =>
      ipcRenderer.invoke('pet:saveChatHistory', items),
    clearChatHistory: () => ipcRenderer.invoke('pet:clearChatHistory'),
    pickAndImportGlb: () => ipcRenderer.invoke('pet:pickAndImportGlb'),
    importGlbFromPath: (filePath: string, displayName?: string) =>
      ipcRenderer.invoke('pet:importGlbFromPath', filePath, displayName),
    importGlbFromBytes: (bytes: Uint8Array, fileName: string) =>
      ipcRenderer.invoke('pet:importGlbFromBytes', bytes, fileName),
    selectModel: (modelId: string | null) => ipcRenderer.invoke('pet:selectModel', modelId),
    deleteModel: (modelId: string) => ipcRenderer.invoke('pet:deleteModel', modelId),
    onStateChange: (listener: (snapshot: PetSnapshot) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: PetSnapshot): void => {
        listener(payload)
      }
      ipcRenderer.on('pet:stateChanged', wrapped)
      return () => {
        ipcRenderer.removeListener('pet:stateChanged', wrapped)
      }
    },
    onUiStateChange: (listener: (state: PetUiState) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: PetUiState): void => {
        listener(payload)
      }
      ipcRenderer.on('pet:uiStateChanged', wrapped)
      return () => {
        ipcRenderer.removeListener('pet:uiStateChanged', wrapped)
      }
    },
    onBubbleChange: (listener: (bubble: PetBubbleState | null) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: PetBubbleState | null): void => {
        listener(payload)
      }
      ipcRenderer.on('pet:bubbleChanged', wrapped)
      return () => {
        ipcRenderer.removeListener('pet:bubbleChanged', wrapped)
      }
    },
    onHeldFilesChange: (listener: (event: PetHeldFilesEvent) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: PetHeldFilesEvent): void => {
        listener(payload)
      }
      ipcRenderer.on('pet:heldFilesChanged', wrapped)
      return () => {
        ipcRenderer.removeListener('pet:heldFilesChanged', wrapped)
      }
    },
    onPrompt: (listener: (event: PetPromptEvent) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: PetPromptEvent): void => {
        listener(payload)
      }
      ipcRenderer.on('pet:incomingPrompt', wrapped)
      return () => {
        ipcRenderer.removeListener('pet:incomingPrompt', wrapped)
      }
    },
    onCommand: (listener: (command: PetCommandEvent) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: PetCommandEvent): void => {
        listener(payload)
      }
      ipcRenderer.on('pet:command', wrapped)
      return () => {
        ipcRenderer.removeListener('pet:command', wrapped)
      }
    },
    onCursor: (listener: (cursor: PetCursorEvent) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: PetCursorEvent): void => {
        listener(payload)
      }
      ipcRenderer.on('pet:cursor', wrapped)
      return () => {
        ipcRenderer.removeListener('pet:cursor', wrapped)
      }
    }
  },
  clipboard: {
    getSnapshot: () => ipcRenderer.invoke('clipboard:getSnapshot'),
    updateConfig: (patch: Partial<ClipboardConfig>) =>
      ipcRenderer.invoke('clipboard:updateConfig', patch),
    copyItem: (id: string) => ipcRenderer.invoke('clipboard:copyItem', id),
    togglePin: (id: string) => ipcRenderer.invoke('clipboard:togglePin', id),
    deleteItem: (id: string) => ipcRenderer.invoke('clipboard:deleteItem', id),
    clearUnpinned: () => ipcRenderer.invoke('clipboard:clearUnpinned'),
    clearAll: () => ipcRenderer.invoke('clipboard:clearAll'),
    getImageDataUrl: (id: string) => ipcRenderer.invoke('clipboard:getImageDataUrl', id),
    saveImage: (id: string) => ipcRenderer.invoke('clipboard:saveImage', id),
    restoreFileSnapshot: (id: string, fileIndex: number) =>
      ipcRenderer.invoke('clipboard:restoreFileSnapshot', id, fileIndex),
    refreshFileStates: () => ipcRenderer.invoke('clipboard:refreshFileStates'),
    onChange: (listener: (snapshot: ClipboardSnapshot) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: ClipboardSnapshot): void => {
        listener(payload)
      }
      ipcRenderer.on('clipboard:changed', wrapped)
      return () => {
        ipcRenderer.removeListener('clipboard:changed', wrapped)
      }
    }
  },
  secrets: {
    getSnapshot: () => ipcRenderer.invoke('secrets:getSnapshot'),
    set: (scope: string, key: string, value: string) =>
      ipcRenderer.invoke('secrets:set', scope, key, value),
    get: (scope: string, key: string) => ipcRenderer.invoke('secrets:get', scope, key),
    has: (scope: string, key: string) => ipcRenderer.invoke('secrets:has', scope, key),
    delete: (scope: string, key: string) => ipcRenderer.invoke('secrets:delete', scope, key),
    listKeys: (scope: string) => ipcRenderer.invoke('secrets:listKeys', scope),
    clearScope: (scope: string) => ipcRenderer.invoke('secrets:clearScope', scope)
  },
  storage: {
    getStats: () => ipcRenderer.invoke('storage:getStats'),
    get: (scope: string, key: string) => ipcRenderer.invoke('storage:get', scope, key),
    set: (scope: string, key: string, value: unknown, meta?: PluginStorageSetMeta) =>
      ipcRenderer.invoke('storage:set', scope, key, value, meta),
    delete: (scope: string, key: string) => ipcRenderer.invoke('storage:delete', scope, key),
    clearScope: (scope: string) => ipcRenderer.invoke('storage:clearScope', scope),
    list: (scope: string, options?: { prefix?: string; limit?: number }) =>
      ipcRenderer.invoke('storage:list', scope, options),
    search: (query: string, options?: { scope?: string; limit?: number }) =>
      ipcRenderer.invoke('storage:search', query, options)
  },
  backup: {
    export: (options: BackupExportOptions) => ipcRenderer.invoke('backup:export', options),
    pickFile: () => ipcRenderer.invoke('backup:pickFile'),
    inspect: (filePath: string, passphrase?: string) =>
      ipcRenderer.invoke('backup:inspect', filePath, passphrase),
    import: (options: BackupImportOptions) => ipcRenderer.invoke('backup:import', options)
  },
  transfer: {
    listTargets: (payload?: TransferPayload) => ipcRenderer.invoke('transfer:listTargets', payload),
    dispatch: (targetId: string, payload: TransferPayload) =>
      ipcRenderer.invoke('transfer:dispatch', targetId, payload),
    handleUri: (rawUrl: string) => ipcRenderer.invoke('transfer:handleUri', rawUrl),
    onReceived: (listener: (event: TransferReceivedEvent) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: TransferReceivedEvent): void => {
        listener(payload)
      }
      ipcRenderer.on('transfer:received', wrapped)
      return () => {
        ipcRenderer.removeListener('transfer:received', wrapped)
      }
    }
  },
  jobs: {
    getSnapshot: () => ipcRenderer.invoke('jobs:getSnapshot'),
    create: (input: BackgroundJobCreateInput) => ipcRenderer.invoke('jobs:create', input),
    update: (jobId: string, patch: BackgroundJobUpdatePatch) =>
      ipcRenderer.invoke('jobs:update', jobId, patch),
    complete: (
      jobId: string,
      result?: { summary?: string; artifacts?: BackgroundJobArtifact[] }
    ) => ipcRenderer.invoke('jobs:complete', jobId, result),
    fail: (jobId: string, error: string) => ipcRenderer.invoke('jobs:fail', jobId, error),
    cancel: (jobId: string) => ipcRenderer.invoke('jobs:cancel', jobId),
    clearFinished: () => ipcRenderer.invoke('jobs:clearFinished'),
    onChange: (listener: (snapshot: JobsSnapshot) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: JobsSnapshot): void => {
        listener(payload)
      }
      ipcRenderer.on('jobs:changed', wrapped)
      return () => {
        ipcRenderer.removeListener('jobs:changed', wrapped)
      }
    }
  },
  launcher: {
    open: (query?: string) => ipcRenderer.send('launcher:open', query),
    hide: () => ipcRenderer.send('launcher:hide'),
    toggle: (query?: string) => ipcRenderer.send('launcher:toggle', query),
    query: (rawQuery: string) => ipcRenderer.invoke('launcher:query', rawQuery),
    execute: (item: LauncherResultItem) => ipcRenderer.invoke('launcher:execute', item),
    sendTo: (item: LauncherResultItem, targetId: string) =>
      ipcRenderer.invoke('launcher:sendTo', item, targetId),
    onOpened: (listener: (event: { query?: string }) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: { query?: string }): void => {
        listener(payload)
      }
      ipcRenderer.on('launcher:opened', wrapped)
      return () => {
        ipcRenderer.removeListener('launcher:opened', wrapped)
      }
    }
  },
  screenshot: {
    start: () => ipcRenderer.invoke('screenshot:start'),
    cancel: () => ipcRenderer.send('screenshot:cancel'),
    getCapture: (displayId: string) => ipcRenderer.invoke('screenshot:getCapture', displayId),
    complete: (payload: ScreenshotActionPayload) =>
      ipcRenderer.invoke('screenshot:complete', payload),
    getPinData: (pinId: string) => ipcRenderer.invoke('screenshot:getPinData', pinId),
    resizePin: (pinId: string, width: number, height: number) =>
      ipcRenderer.send('screenshot:resizePin', pinId, width, height),
    closePin: (pinId: string) => ipcRenderer.send('screenshot:closePin', pinId)
  },
  selection: {
    trigger: () => ipcRenderer.invoke('selection:trigger'),
    hide: () => ipcRenderer.send('selection:hide'),
    getState: () => ipcRenderer.invoke('selection:getState'),
    runPreset: (
      preset: 'ask' | 'explain' | 'translate' | 'summarize' | 'json' | 'codec' | 'todo',
      textOverride?: string
    ) => ipcRenderer.invoke('selection:runPreset', preset, textOverride),
    onStateChange: (listener: (state: SelectionContextState) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: SelectionContextState): void => {
        listener(payload)
      }
      ipcRenderer.on('selection:stateChanged', wrapped)
      return () => {
        ipcRenderer.removeListener('selection:stateChanged', wrapped)
      }
    }
  },
  automation: {
    getSnapshot: () => ipcRenderer.invoke('automation:getSnapshot'),
    upsertRule: (rule: AutomationRule) => ipcRenderer.invoke('automation:upsertRule', rule),
    deleteRule: (ruleId: string) => ipcRenderer.invoke('automation:deleteRule', ruleId),
    runRule: (ruleId: string, sampleInput?: string) =>
      ipcRenderer.invoke('automation:runRule', ruleId, sampleInput),
    clearLogs: () => ipcRenderer.invoke('automation:clearLogs'),
    onChange: (listener: (snapshot: AutomationSnapshot) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: AutomationSnapshot): void => {
        listener(payload)
      }
      ipcRenderer.on('automation:changed', wrapped)
      return () => {
        ipcRenderer.removeListener('automation:changed', wrapped)
      }
    }
  },
  browser: {
    getSnapshot: () => ipcRenderer.invoke('browser:getSnapshot'),
    updateConfig: (patch: { customExecutablePath?: string }) =>
      ipcRenderer.invoke('browser:updateConfig', patch),
    createProfile: (input: { id?: string; name: string; description?: string }) =>
      ipcRenderer.invoke('browser:createProfile', input),
    deleteProfile: (profileId: string) => ipcRenderer.invoke('browser:deleteProfile', profileId),
    launchProfile: (profileId: string, options?: { headless?: boolean; url?: string }) =>
      ipcRenderer.invoke('browser:launchProfile', profileId, options),
    stopProfile: (profileId: string) => ipcRenderer.invoke('browser:stopProfile', profileId),
    listTabs: (profileId?: string) => ipcRenderer.invoke('browser:listTabs', profileId),
    openPage: (profileId: string, url: string, options?: { headless?: boolean; waitMs?: number }) =>
      ipcRenderer.invoke('browser:openPage', profileId, url, options),
    readText: (
      profileId: string,
      options?: { tabId?: string; url?: string; selector?: string; maxLength?: number }
    ) => ipcRenderer.invoke('browser:readText', profileId, options),
    evalJs: (
      profileId: string,
      expression: string,
      options?: { tabId?: string; awaitPromise?: boolean }
    ) => ipcRenderer.invoke('browser:evalJs', profileId, expression, options),
    click: (profileId: string, selector: string, options?: { tabId?: string }) =>
      ipcRenderer.invoke('browser:click', profileId, selector, options),
    fill: (profileId: string, selector: string, value: string, options?: { tabId?: string }) =>
      ipcRenderer.invoke('browser:fill', profileId, selector, value, options),
    screenshot: (profileId: string, options?: { tabId?: string; fullPage?: boolean }) =>
      ipcRenderer.invoke('browser:screenshot', profileId, options),
    onChange: (listener: (snapshot: ManagedBrowserSnapshot) => void) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        payload: ManagedBrowserSnapshot
      ): void => {
        listener(payload)
      }
      ipcRenderer.on('browser:changed', wrapped)
      return () => {
        ipcRenderer.removeListener('browser:changed', wrapped)
      }
    }
  }
}

contextBridge.exposeInMainWorld('toolbox', api)
