import { app, BrowserWindow, dialog } from 'electron'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type {
  BackupExportOptions,
  BackupExportResult,
  BackupImportOptions,
  BackupImportResult,
  BackupInspectResult,
  BackupInstalledPluginRef
} from '@shared/types'
import { getAiConfigSnapshot, upsertAiProfile } from './ai-service'
import {
  buildBackupEnvelopeFromPayload,
  decryptBackupPayload,
  parseBackupEnvelope,
  type BackupPayload
} from './backup-crypto'
import { getClipboardSnapshot, updateClipboardConfig } from './clipboard-service'
import { scanExternalPlugins } from './external-plugins'
import { getHotkeysSnapshot, saveHotkeyBindings } from './hotkey-service'
import { getMcpSnapshot, setMcpToolEnabled, updateMcpConfig } from './mcp-server'
import { getPetSnapshot, updatePetConfig } from './pet-service'
import { getPluginDataStore } from './plugin-store-service'
import { getSecretVault } from './secret-service'

export {
  BACKUP_FORMAT,
  buildBackupEnvelopeFromPayload,
  computeBackupCounts,
  decryptBackupPayload,
  encryptBackupPayload,
  parseBackupEnvelope,
  type BackupEnvelope,
  type BackupPayload
} from './backup-crypto'

async function collectCurrentBackupPayload(includeSecrets: boolean): Promise<BackupPayload> {
  const aiSnap = getAiConfigSnapshot()
  const hkSnap = getHotkeysSnapshot()
  const petSnap = getPetSnapshot()
  const mcpSnap = getMcpSnapshot()
  const clipSnap = getClipboardSnapshot()
  const extSnap = await scanExternalPlugins()

  const installedPlugins: BackupInstalledPluginRef[] = (extSnap.plugins || []).map((p) => ({
    id: p.id,
    name: p.name,
    version: p.version
  }))

  const allowedTools = mcpSnap.tools.filter((t) => t.enabled).map((t) => t.exposedName)

  return {
    ai: {
      defaultProfileId: aiSnap.defaultProfileId,
      profiles: aiSnap.profiles.map((p) => ({
        ...p,
        apiKey: includeSecrets ? p.apiKey : ''
      }))
    },
    secrets: includeSecrets ? getSecretVault().exportAllPlaintext() : undefined,
    pluginStorage: getPluginDataStore().exportAll(),
    hotkeys: hkSnap.bindings,
    petConfig: { ...petSnap.config },
    mcpConfig: {
      enabled: mcpSnap.config.enabled,
      port: mcpSnap.config.port,
      requireAuth: mcpSnap.config.requireAuth,
      allowedTools
    },
    clipboardConfig: { ...clipSnap.config },
    installedPlugins
  }
}

export async function exportEnvironmentBackup(
  win: BrowserWindow | null,
  options: BackupExportOptions
): Promise<BackupExportResult> {
  const includeSecrets = Boolean(options?.includeSecrets)
  const passphrase = String(options?.passphrase || '').trim()
  if (includeSecrets && passphrase.length < 4) {
    return {
      ok: false,
      error: '包含敏感密钥（API Key / 加密凭据）时，必须设置至少 4 位的加密口令'
    }
  }

  const stamp = new Date().toISOString().slice(0, 10)
  const suffix = includeSecrets ? 'encrypted' : 'team-template'
  const defaultName = `ToolBox-Backup-${stamp}-${suffix}.tbbackup`

  const saveRes = await dialog.showSaveDialog(win || undefined as unknown as BrowserWindow, {
    title: includeSecrets ? '导出加密环境备份' : '导出脱敏配置模板',
    defaultPath: path.join(app.getPath('desktop'), defaultName),
    filters: [{ name: 'ToolBox 环境备份', extensions: ['tbbackup', 'json'] }]
  })

  if (saveRes.canceled || !saveRes.filePath) {
    return { ok: false, canceled: true }
  }

  try {
    const payload = await collectCurrentBackupPayload(includeSecrets)
    const envelope = buildBackupEnvelopeFromPayload(payload, {
      includeSecrets,
      passphrase,
      appVersion: app.getVersion()
    })
    const json = JSON.stringify(envelope, null, 2)
    mkdirSync(path.dirname(saveRes.filePath), { recursive: true })
    writeFileSync(saveRes.filePath, json, 'utf-8')
    return {
      ok: true,
      filePath: saveRes.filePath,
      sizeBytes: statSync(saveRes.filePath).size,
      encrypted: envelope.encrypted,
      sanitized: envelope.sanitized,
      counts: envelope.counts
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export async function pickBackupFileForImport(win: BrowserWindow | null): Promise<string | null> {
  const openRes = await dialog.showOpenDialog(win || undefined as unknown as BrowserWindow, {
    title: '选择 ToolBox 环境备份文件',
    properties: ['openFile'],
    filters: [{ name: 'ToolBox 环境备份', extensions: ['tbbackup', 'json'] }]
  })
  if (openRes.canceled || openRes.filePaths.length === 0) return null
  return openRes.filePaths[0]
}

export async function inspectBackupFile(
  filePath: string,
  passphrase?: string
): Promise<BackupInspectResult> {
  try {
    if (!filePath || !existsSync(filePath)) {
      return { ok: false, error: '找不到指定的备份文件' }
    }
    const envelope = parseBackupEnvelope(readFileSync(filePath, 'utf-8'))
    let payload: BackupPayload | undefined
    let needsPassphrase = false

    if (envelope.encrypted) {
      if (!passphrase || !passphrase.trim()) {
        needsPassphrase = true
      } else if (envelope.cipher) {
        payload = decryptBackupPayload(envelope.cipher, passphrase.trim())
      } else {
        return { ok: false, error: '备份文件缺少加密数据段' }
      }
    } else {
      payload = envelope.payload
    }

    const extSnap = await scanExternalPlugins()
    const installedIds = new Set((extSnap.plugins || []).map((p) => p.id))
    const missingPlugins = (payload?.installedPlugins || []).filter((p) => !installedIds.has(p.id))

    return {
      ok: true,
      filePath,
      createdAt: envelope.createdAt,
      appVersion: envelope.appVersion,
      platform: envelope.platform,
      encrypted: envelope.encrypted,
      sanitized: envelope.sanitized,
      needsPassphrase,
      counts: envelope.counts,
      missingPlugins
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export async function importBackupFromFile(
  options: BackupImportOptions
): Promise<BackupImportResult> {
  try {
    const filePath = String(options?.filePath || '').trim()
    if (!filePath || !existsSync(filePath)) {
      return { ok: false, error: '找不到指定的备份文件' }
    }
    const envelope = parseBackupEnvelope(readFileSync(filePath, 'utf-8'))
    const payload = envelope.encrypted
      ? envelope.cipher
        ? decryptBackupPayload(envelope.cipher, String(options.passphrase || '').trim())
        : (() => {
            throw new Error('备份文件缺少加密数据段')
          })()
      : envelope.payload

    if (!payload) {
      return { ok: false, error: '备份文件内容为空' }
    }

    const mode = options.mergeMode === 'overwrite' ? 'overwrite' : 'merge'
    const sections = options.sections || {
      ai: true,
      secrets: true,
      pluginStorage: true,
      hotkeys: true,
      petConfig: true,
      mcpConfig: true,
      clipboardConfig: true
    }

    let aiRestored = 0
    let secretsRestored = 0
    let storageRestored = 0
    let hotkeysRestored = 0

    if (sections.ai && payload.ai?.profiles) {
      const existing = getAiConfigSnapshot().profiles
      const byName = new Map(existing.map((p) => [p.name.toLowerCase(), p]))
      for (const prof of payload.ai.profiles) {
        const hit = byName.get(prof.name.toLowerCase())
        upsertAiProfile({
          id: hit?.id,
          name: prof.name,
          provider: prof.provider,
          baseUrl: prof.baseUrl,
          apiKey: prof.apiKey || hit?.apiKey || '',
          model: prof.model,
          models: prof.models,
          temperature: prof.temperature,
          maxTokens: prof.maxTokens,
          reasoningEffort: prof.reasoningEffort,
          headers: prof.headers,
          tags: prof.tags,
          enabled: prof.enabled,
          setAsDefault: payload.ai.defaultProfileId === prof.id
        })
        aiRestored += 1
      }
    }

    if (sections.secrets && payload.secrets) {
      secretsRestored = getSecretVault().importPlaintext(payload.secrets, mode)
    }

    if (sections.pluginStorage && payload.pluginStorage) {
      storageRestored = getPluginDataStore().importAll(payload.pluginStorage, mode)
    }

    if (sections.hotkeys && Array.isArray(payload.hotkeys)) {
      if (mode === 'overwrite') {
        saveHotkeyBindings(payload.hotkeys)
        hotkeysRestored = payload.hotkeys.length
      } else {
        const current = getHotkeysSnapshot().bindings
        const existingIds = new Set(current.map((b) => b.id))
        const merged = [...current]
        for (const b of payload.hotkeys) {
          if (!existingIds.has(b.id)) {
            merged.push(b)
            hotkeysRestored += 1
          }
        }
        saveHotkeyBindings(merged)
      }
    }

    if (sections.petConfig && payload.petConfig) {
      // Preserve machine-specific window coordinates on restore
      const { windowX: _wx, windowY: _wy, ...portablePetCfg } = payload.petConfig as Record<
        string,
        unknown
      >
      updatePetConfig(portablePetCfg)
    }

    if (sections.mcpConfig && payload.mcpConfig) {
      await updateMcpConfig({
        enabled: payload.mcpConfig.enabled,
        port: payload.mcpConfig.port,
        requireAuth: payload.mcpConfig.requireAuth
      })
      for (const toolName of payload.mcpConfig.allowedTools || []) {
        setMcpToolEnabled(toolName, true)
      }
    }

    if (sections.clipboardConfig && payload.clipboardConfig) {
      updateClipboardConfig(payload.clipboardConfig)
    }

    const extSnap = await scanExternalPlugins()
    const installedIds = new Set((extSnap.plugins || []).map((p) => p.id))
    const missingPlugins = (payload.installedPlugins || []).filter((p) => !installedIds.has(p.id))

    return {
      ok: true,
      restored: {
        aiProfiles: aiRestored,
        secrets: secretsRestored,
        storageItems: storageRestored,
        hotkeys: hotkeysRestored
      },
      missingPlugins
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}
