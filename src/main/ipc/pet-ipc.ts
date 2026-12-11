import { ipcMain } from 'electron'
import type { PetChatHistoryItem, PetCommandEvent, PetConfig } from '@shared/types'
import {
  callInternalMcpTool,
  listEnabledInternalMcpTools,
  preflightInternalMcpTool
} from '../services/mcp-server'
import {
  clearPetChatHistory,
  completePetOnboarding,
  endPetDrag,
  getPetSnapshot,
  inspectDroppedFiles,
  listPetDirectory,
  loadPetChatHistory,
  movePetDrag,
  notifyPetPointerHeartbeat,
  openPetSettingsInMain,
  readPetFileSnippet,
  resetPetPosition,
  savePetChatHistory,
  sendPetCommand,
  setPetIgnoreMouseEvents,
  setPetOverlayActive,
  setPetPopupOpen,
  startPetDrag,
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

  ipcMain.on('pet:setOverlayActive', (_e, active: boolean) => {
    setPetOverlayActive(Boolean(active))
  })

  ipcMain.on('pet:setPopupOpen', (_e, open: boolean, mode?: 'bubble' | 'chat' | 'full') => {
    setPetPopupOpen(Boolean(open), mode)
  })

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

  ipcMain.handle('pet:loadChatHistory', () => loadPetChatHistory())

  ipcMain.handle('pet:saveChatHistory', (_e, items: PetChatHistoryItem[]) => {
    return savePetChatHistory(Array.isArray(items) ? items : [])
  })

  ipcMain.handle('pet:clearChatHistory', () => clearPetChatHistory())
}
