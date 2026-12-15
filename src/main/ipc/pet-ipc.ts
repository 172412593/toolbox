import { ipcMain } from 'electron'
import type {
  PetAnimState,
  PetChatHistoryItem,
  PetCommandEvent,
  PetConfig,
  PetDroppedFileInfo,
  PetExpressionId,
  PetNotifyRequest,
  PetReactRequest
} from '@shared/types'
import { getCachedExternalPluginById } from '../services/external-plugins'
import {
  callInternalMcpTool,
  listEnabledInternalMcpTools,
  preflightInternalMcpTool
} from '../services/mcp-server'
import {
  clearPetChatHistory,
  closePetMenuWindow,
  completePetOnboarding,
  deletePetCustomModel,
  dismissPetBubbleWindow,
  endPetDrag,
  getActivePetDisplayName,
  getPetBubbleState,
  getPetPluginStatus,
  getPetSnapshot,
  getPetUiState,
  importPetGlbFromBytes,
  importPetGlbFromPath,
  inspectDroppedFiles,
  invokePetBubbleAction,
  listPetDirectory,
  loadPetChatHistory,
  movePetDrag,
  notifyPetFromPlugin,
  notifyPetPointerHeartbeat,
  openPetMenuWindow,
  openPetSettingsInMain,
  pickAndImportPetGlbModel,
  reactPetFromPlugin,
  readPetFileSnippet,
  resetPetPosition,
  resizePetBubbleWindow,
  resizePetChatWindow,
  resizePetMenuWindow,
  savePetChatHistory,
  selectPetModel,
  sendPetCommand,
  setPetChatOpen,
  setPetHeldFiles,
  setPetIgnoreMouseEvents,
  setPetOverlayActive,
  showPetBubbleWindow,
  startPetDrag,
  syncPetRuntimeState,
  togglePetChatWindow,
  updatePetConfig
} from '../services/pet-service'

export function registerPetIpc(): void {
  ipcMain.handle('pet:getSnapshot', () => getPetSnapshot())

  ipcMain.handle('pet:updateConfig', (_e, patch: Partial<PetConfig>) => {
    return updatePetConfig(patch || {})
  })

  ipcMain.handle('pet:completeOnboarding', (_e, enablePet: boolean) => {
    return completePetOnboarding(Boolean(enablePet))
  })

  ipcMain.handle('pet:sendCommand', (_e, command: PetCommandEvent) => {
    return sendPetCommand(command)
  })

  ipcMain.handle('pet:resetPosition', () => resetPetPosition())

  ipcMain.on('pet:setIgnoreMouseEvents', (_e, ignore: boolean) => {
    setPetIgnoreMouseEvents(Boolean(ignore))
  })

  ipcMain.on('pet:pointerHeartbeat', () => {
    notifyPetPointerHeartbeat()
  })

  ipcMain.handle('pet:getUiState', () => getPetUiState())

  ipcMain.on('pet:setOverlayActive', (_e, active: boolean) => {
    setPetOverlayActive(Boolean(active))
  })

  ipcMain.on('pet:setChatOpen', (_e, open: boolean, options?: { focus?: boolean }) => {
    setPetChatOpen(Boolean(open), options)
  })

  ipcMain.on('pet:toggleChat', () => {
    togglePetChatWindow()
  })

  ipcMain.on('pet:resizeChatWindow', (_e, width: number, height: number) => {
    resizePetChatWindow(width, height)
  })

  ipcMain.on('pet:openContextMenu', (_e, screenX?: number, screenY?: number) => {
    openPetMenuWindow(screenX, screenY)
  })

  ipcMain.on('pet:closeContextMenu', () => {
    closePetMenuWindow()
  })

  ipcMain.on('pet:resizeMenuWindow', (_e, width: number, height: number) => {
    resizePetMenuWindow(width, height)
  })

  ipcMain.handle('pet:getBubbleState', () => getPetBubbleState())

  ipcMain.on('pet:showBubble', (_e, text: string, durationMs?: number) => {
    showPetBubbleWindow(String(text || ''), durationMs)
  })

  ipcMain.on('pet:dismissBubble', () => {
    dismissPetBubbleWindow()
  })

  ipcMain.on('pet:resizeBubbleWindow', (_e, width: number, height: number) => {
    resizePetBubbleWindow(width, height)
  })

  ipcMain.handle('pet:notifyFromPlugin', (_e, request: PetNotifyRequest) => {
    const req = { ...(request || { text: '' }) }
    if (req.pluginId && !req.pluginName) {
      const manifest = getCachedExternalPluginById(req.pluginId)
      if (manifest?.name) {
        req.pluginName = manifest.name
      }
    }
    return notifyPetFromPlugin(req)
  })

  ipcMain.handle('pet:reactFromPlugin', (_e, request: PetReactRequest) => {
    return reactPetFromPlugin(request || {})
  })

  ipcMain.handle('pet:getPluginStatus', (_e, pluginId?: string) => {
    return getPetPluginStatus(pluginId)
  })

  ipcMain.handle('pet:invokeBubbleAction', (_e, bubbleId: number, actionId: string) => {
    return invokePetBubbleAction(Number(bubbleId) || 0, String(actionId || ''))
  })

  ipcMain.on(
    'pet:syncRuntimeState',
    (_e, patch: { animState?: PetAnimState; activeExpr?: PetExpressionId }) => {
      syncPetRuntimeState(patch || {})
    }
  )

  ipcMain.on(
    'pet:setHeldFiles',
    (
      _e,
      files: PetDroppedFileInfo[],
      options?: { openChat?: boolean; announce?: boolean }
    ) => {
      setPetHeldFiles(Array.isArray(files) ? files : [], options)
    }
  )

  ipcMain.on('pet:startDrag', () => startPetDrag())

  ipcMain.on('pet:moveDrag', () => movePetDrag())

  ipcMain.on('pet:endDrag', () => endPetDrag())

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

  ipcMain.handle('pet:listMcpTools', () => listEnabledInternalMcpTools())

  ipcMain.handle(
    'pet:preflightMcpTool',
    (_e, exposedName: string, args?: Record<string, unknown>) => {
      return preflightInternalMcpTool(
        String(exposedName || ''),
        args || {},
        `桌面宠物 (${getActivePetDisplayName()})`
      )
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
        `桌面宠物 (${getActivePetDisplayName()})`,
        options?.skipDialogConfirm ? { skipDialogConfirm: true } : undefined
      )
    }
  )

  ipcMain.handle('pet:openMainSettings', (_e, tab?: 'pet' | 'ai' | 'mcp') => {
    openPetSettingsInMain(tab === 'ai' || tab === 'mcp' ? tab : 'pet')
  })

  ipcMain.handle('pet:loadChatHistory', () => loadPetChatHistory())

  ipcMain.handle('pet:saveChatHistory', (_e, items: PetChatHistoryItem[]) => {
    return savePetChatHistory(Array.isArray(items) ? items : [])
  })

  ipcMain.handle('pet:clearChatHistory', () => clearPetChatHistory())

  ipcMain.handle('pet:pickAndImportGlb', () => pickAndImportPetGlbModel())

  ipcMain.handle('pet:importGlbFromPath', (_e, filePath: string, displayName?: string) => {
    return importPetGlbFromPath(String(filePath || ''), displayName)
  })

  ipcMain.handle('pet:importGlbFromBytes', (_e, rawBytes: Uint8Array, fileName: string) => {
    return importPetGlbFromBytes(rawBytes, String(fileName || 'custom.glb'))
  })

  ipcMain.handle('pet:selectModel', (_e, modelId: string | null) => {
    return selectPetModel(typeof modelId === 'string' && modelId.trim() ? modelId.trim() : null)
  })

  ipcMain.handle('pet:deleteModel', (_e, modelId: string) => {
    return deletePetCustomModel(String(modelId || ''))
  })
}
