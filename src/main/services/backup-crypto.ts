import crypto from 'node:crypto'
import type {
  AiProfile,
  BackupCounts,
  BackupInstalledPluginRef,
  HotkeyBinding
} from '@shared/types'

export const BACKUP_FORMAT = 'toolbox-backup-v1' as const

export interface BackupPayload {
  ai?: {
    defaultProfileId: string | null
    profiles: AiProfile[]
  }
  secrets?: Record<string, Record<string, string>>
  pluginStorage?: Record<
    string,
    Record<string, { value: unknown; title?: string; tags?: string[]; searchableText?: string }>
  >
  hotkeys?: HotkeyBinding[]
  petConfig?: Record<string, unknown>
  mcpConfig?: {
    enabled: boolean
    port: number
    requireAuth: boolean
    allowedTools: string[]
  }
  clipboardConfig?: Record<string, unknown>
  installedPlugins?: BackupInstalledPluginRef[]
}

export interface BackupEnvelope {
  format: typeof BACKUP_FORMAT
  createdAt: string
  appVersion: string
  platform: string
  encrypted: boolean
  sanitized: boolean
  counts: BackupCounts
  cipher?: {
    alg: 'aes-256-gcm'
    kdf: 'scrypt'
    salt: string
    iv: string
    tag: string
    data: string
  }
  payload?: BackupPayload
}

export function encryptBackupPayload(
  payload: BackupPayload,
  passphrase: string
): NonNullable<BackupEnvelope['cipher']> {
  const pass = String(passphrase || '')
  if (pass.length < 4) {
    throw new Error('加密口令长度至少需要 4 位字符')
  }
  const salt = crypto.randomBytes(16)
  const iv = crypto.randomBytes(12)
  const key = crypto.scryptSync(pass, salt, 32, { N: 16384, r: 8, p: 1 })
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf-8')
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()
  return {
    alg: 'aes-256-gcm',
    kdf: 'scrypt',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: ciphertext.toString('base64')
  }
}

export function decryptBackupPayload(
  cipherMeta: NonNullable<BackupEnvelope['cipher']>,
  passphrase: string
): BackupPayload {
  const pass = String(passphrase || '')
  if (!pass) {
    throw new Error('该备份已加密，请输入解密口令')
  }
  try {
    const salt = Buffer.from(cipherMeta.salt, 'base64')
    const iv = Buffer.from(cipherMeta.iv, 'base64')
    const tag = Buffer.from(cipherMeta.tag, 'base64')
    const data = Buffer.from(cipherMeta.data, 'base64')
    const key = crypto.scryptSync(pass, salt, 32, { N: 16384, r: 8, p: 1 })
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf-8')
    return JSON.parse(plain) as BackupPayload
  } catch {
    throw new Error('解密失败：口令错误或备份文件已损坏')
  }
}

export function computeBackupCounts(payload: BackupPayload): BackupCounts {
  let secretCount = 0
  for (const map of Object.values(payload.secrets || {})) {
    secretCount += Object.keys(map || {}).length
  }
  let storageItemCount = 0
  for (const map of Object.values(payload.pluginStorage || {})) {
    storageItemCount += Object.keys(map || {}).length
  }
  return {
    aiProfiles: payload.ai?.profiles?.length || 0,
    secrets: secretCount,
    storageItems: storageItemCount,
    hotkeys: payload.hotkeys?.length || 0,
    installedPlugins: payload.installedPlugins?.length || 0,
    hasPetConfig: Boolean(payload.petConfig),
    hasMcpConfig: Boolean(payload.mcpConfig),
    hasClipboardConfig: Boolean(payload.clipboardConfig)
  }
}

export function buildBackupEnvelopeFromPayload(
  payload: BackupPayload,
  options: { includeSecrets: boolean; passphrase?: string; appVersion?: string }
): BackupEnvelope {
  const includeSecrets = Boolean(options.includeSecrets)
  const passphrase = (options.passphrase || '').trim()
  if (includeSecrets && passphrase.length < 4) {
    throw new Error('包含敏感密钥（API Key / 凭据库）导出时，必须设置至少 4 位的加密口令')
  }

  const effectivePayload: BackupPayload = includeSecrets
    ? payload
    : {
        ...payload,
        secrets: undefined,
        ai: payload.ai
          ? {
              defaultProfileId: payload.ai.defaultProfileId,
              profiles: payload.ai.profiles.map((p) => ({
                ...p,
                apiKey: ''
              }))
            }
          : undefined
      }

  const counts = computeBackupCounts(effectivePayload)
  const useEncryption = passphrase.length >= 4

  return {
    format: BACKUP_FORMAT,
    createdAt: new Date().toISOString(),
    appVersion: options.appVersion || '0.0.0',
    platform: process.platform,
    encrypted: useEncryption,
    sanitized: !includeSecrets,
    counts,
    ...(useEncryption
      ? { cipher: encryptBackupPayload(effectivePayload, passphrase) }
      : { payload: effectivePayload })
  }
}

export function parseBackupEnvelope(rawText: string): BackupEnvelope {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new Error('不是有效的 ToolBox 备份文件（JSON 解析失败）')
  }
  if (!parsed || typeof parsed !== 'object' || (parsed as BackupEnvelope).format !== BACKUP_FORMAT) {
    throw new Error('不支持的备份文件格式或版本号')
  }
  return parsed as BackupEnvelope
}
