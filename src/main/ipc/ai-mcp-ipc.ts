import { ipcMain } from 'electron'
import type { AiChatRequest, AiProfileUpsertInput } from '@shared/types'
import {
  cancelGlobalAiChat,
  chatWithGlobalAi,
  deleteAiProfile,
  fetchAiProfileModels,
  getAiConfigSnapshot,
  getAiPublicSnapshot,
  setDefaultAiProfile,
  testAiProfile,
  upsertAiProfile
} from '../services/ai-service'
import {
  clearMcpLogs,
  getMcpSnapshot,
  setMcpPluginToolsEnabled,
  setMcpToolEnabled,
  testMcpTool,
  updateMcpConfig
} from '../services/mcp-server'

export function registerAiAndMcpIpc(): void {
  // Built-in Local MCP Server
  ipcMain.handle('mcp:getSnapshot', () => getMcpSnapshot())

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

  ipcMain.handle('mcp:clearLogs', () => clearMcpLogs())

  ipcMain.handle(
    'mcp:testTool',
    async (_e, exposedName: string, args?: Record<string, unknown>) => {
      return await testMcpTool(exposedName, args)
    }
  )

  // Global Multi-Provider AI Configuration & Unified Chat Gateway
  ipcMain.handle('ai:getConfig', () => getAiConfigSnapshot())

  ipcMain.handle('ai:listPublicProfiles', () => getAiPublicSnapshot(true))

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

  ipcMain.handle('ai:chat', async (event, request: AiChatRequest) => {
    const sender = event.sender
    return await chatWithGlobalAi(
      request,
      request?.stream && request?.streamId
        ? (evt) => {
            if (!sender.isDestroyed()) {
              sender.send('ai:stream', evt)
            }
          }
        : undefined
    )
  })

  ipcMain.handle('ai:cancelChat', (_e, streamId: string) => {
    return cancelGlobalAiChat(String(streamId || ''))
  })
}
