import crypto from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ALL_REGIONS, DEFAULT_REGION, DOMESTIC_REGIONS, OVERSEAS_REGIONS, normalizeRegion } from './regions.mjs'

export const STORE_DIR = process.env.TB_OSS_UPLOADER_DIR
  ? path.resolve(process.env.TB_OSS_UPLOADER_DIR)
  : path.join(os.homedir(), '.toolbox-oss-uploader')

export const CONFIG_FILE = path.join(STORE_DIR, 'config.json')
export const HISTORY_FILE = path.join(STORE_DIR, 'history.json')

const MAX_HISTORY_ITEMS = 50

function ensureStoreDir() {
  mkdirSync(STORE_DIR, { recursive: true })
}

export function maskSecret(secret) {
  const s = String(secret || '')
  if (!s) return ''
  if (s.length <= 8) return '*'.repeat(s.length)
  return `${s.slice(0, 4)}${'*'.repeat(Math.max(4, s.length - 8))}${s.slice(-4)}`
}

function createEmptyProfile(overrides = {}) {
  return {
    id: overrides.id || `prof_${crypto.randomBytes(4).toString('hex')}`,
    name: String(overrides.name || '默认方案').trim() || '默认方案',
    loginName: String(overrides.loginName || '').trim(),
    accessKeyId: String(overrides.accessKeyId || '').trim(),
    accessKeySecret: String(overrides.accessKeySecret || '').trim(),
    region: normalizeRegion(overrides.region || DEFAULT_REGION),
    bucket: String(overrides.bucket || '').trim(),
    customDomain: String(overrides.customDomain || '').trim(),
    defaultPrefix: String(overrides.defaultPrefix || '').trim(),
    accelerate: Boolean(overrides.accelerate),
    concurrency: Math.max(1, Math.min(10, Number(overrides.concurrency) || 5)),
    cacheControl: String(overrides.cacheControl || ''),
    forbidOverwrite: Boolean(overrides.forbidOverwrite),
    updatedAt: overrides.updatedAt || new Date().toISOString()
  }
}

export function loadRawStore() {
  ensureStoreDir()
  if (!existsSync(CONFIG_FILE)) {
    const initial = {
      version: 2,
      activeProfileId: 'default',
      profiles: [createEmptyProfile({ id: 'default', name: '默认方案（海外硅谷）', region: DEFAULT_REGION })]
    }
    return initial
  }

  try {
    const parsed = JSON.parse(readFileSync(CONFIG_FILE, 'utf-8'))
    if (parsed && Array.isArray(parsed.profiles) && parsed.profiles.length > 0) {
      const profiles = parsed.profiles.map((p, idx) =>
        createEmptyProfile({ ...p, id: p.id || (idx === 0 ? 'default' : undefined) })
      )
      const activeExists = profiles.some((p) => p.id === parsed.activeProfileId)
      return {
        version: 2,
        activeProfileId: activeExists ? parsed.activeProfileId : profiles[0].id,
        profiles
      }
    }
    // Migrate flat v1 config shape if encountered
    if (parsed && typeof parsed === 'object' && ('accessKeyId' in parsed || 'region' in parsed)) {
      const migrated = createEmptyProfile({ ...parsed, id: 'default', name: '默认方案' })
      return {
        version: 2,
        activeProfileId: 'default',
        profiles: [migrated]
      }
    }
  } catch {
    // Fall through to default store
  }

  return {
    version: 2,
    activeProfileId: 'default',
    profiles: [createEmptyProfile({ id: 'default', name: '默认方案（海外硅谷）', region: DEFAULT_REGION })]
  }
}

function writeRawStore(store) {
  ensureStoreDir()
  writeFileSync(CONFIG_FILE, JSON.stringify(store, null, 2), { encoding: 'utf-8', mode: 0o600 })
}

export function toPublicProfile(profile) {
  return {
    id: profile.id,
    name: profile.name,
    loginName: profile.loginName,
    accessKeyId: profile.accessKeyId,
    hasAccessKeySecret: Boolean(profile.accessKeySecret),
    accessKeySecretMasked: maskSecret(profile.accessKeySecret),
    region: profile.region || DEFAULT_REGION,
    bucket: profile.bucket,
    customDomain: profile.customDomain,
    defaultPrefix: profile.defaultPrefix,
    accelerate: Boolean(profile.accelerate),
    concurrency: profile.concurrency || 5,
    cacheControl: profile.cacheControl || '',
    forbidOverwrite: Boolean(profile.forbidOverwrite),
    updatedAt: profile.updatedAt || ''
  }
}

export function getPublicConfigState() {
  const store = loadRawStore()
  const active = store.profiles.find((p) => p.id === store.activeProfileId) || store.profiles[0]
  return {
    activeProfileId: active.id,
    config: toPublicProfile(active),
    profiles: store.profiles.map(toPublicProfile),
    regions: {
      domestic: DOMESTIC_REGIONS,
      overseas: OVERSEAS_REGIONS,
      all: ALL_REGIONS
    },
    configFile: CONFIG_FILE,
    hasLocalConfig: existsSync(CONFIG_FILE)
  }
}

export function saveProfileConfig(input = {}) {
  const store = loadRawStore()
  const targetId = String(input.id || input.profileId || store.activeProfileId || 'default').trim()
  const idx = store.profiles.findIndex((p) => p.id === targetId)
  const existing = idx >= 0 ? store.profiles[idx] : null

  const nextSecret =
    input.accessKeySecret !== undefined && String(input.accessKeySecret).trim() !== ''
      ? String(input.accessKeySecret).trim()
      : input.clearSecret
        ? ''
        : existing?.accessKeySecret || ''

  const updated = createEmptyProfile({
    id: existing ? existing.id : targetId || `prof_${crypto.randomBytes(4).toString('hex')}`,
    name:
      input.name !== undefined && String(input.name).trim() !== ''
        ? String(input.name).trim()
        : existing?.name || '自定义方案',
    loginName: input.loginName !== undefined ? String(input.loginName).trim() : existing?.loginName || '',
    accessKeyId:
      input.accessKeyId !== undefined ? String(input.accessKeyId).trim() : existing?.accessKeyId || '',
    accessKeySecret: nextSecret,
    region:
      input.region !== undefined && String(input.region).trim() !== ''
        ? normalizeRegion(input.region)
        : existing?.region || DEFAULT_REGION,
    bucket: input.bucket !== undefined ? String(input.bucket).trim() : existing?.bucket || '',
    customDomain:
      input.customDomain !== undefined ? String(input.customDomain).trim() : existing?.customDomain || '',
    defaultPrefix:
      input.defaultPrefix !== undefined ? String(input.defaultPrefix).trim() : existing?.defaultPrefix || '',
    accelerate:
      typeof input.accelerate === 'boolean' ? input.accelerate : Boolean(existing?.accelerate),
    concurrency:
      input.concurrency !== undefined ? Number(input.concurrency) || 5 : existing?.concurrency || 5,
    cacheControl:
      input.cacheControl !== undefined ? String(input.cacheControl) : existing?.cacheControl || '',
    forbidOverwrite:
      typeof input.forbidOverwrite === 'boolean'
        ? input.forbidOverwrite
        : Boolean(existing?.forbidOverwrite),
    updatedAt: new Date().toISOString()
  })

  if (idx >= 0) {
    store.profiles[idx] = updated
  } else {
    store.profiles.push(updated)
  }
  store.activeProfileId = updated.id
  writeRawStore(store)
  return getPublicConfigState()
}

export function setActiveProfile(profileId) {
  const store = loadRawStore()
  const found = store.profiles.find((p) => p.id === profileId)
  if (!found) {
    throw new Error(`未找到配置方案: ${profileId}`)
  }
  store.activeProfileId = found.id
  writeRawStore(store)
  return getPublicConfigState()
}

export function updateProfileDefaultPrefix(profileId, defaultPrefix) {
  const store = loadRawStore()
  const targetId = String(profileId || store.activeProfileId || 'default').trim()
  const found = store.profiles.find((p) => p.id === targetId) || store.profiles[0]
  if (!found) return getPublicConfigState()
  const normalized = String(defaultPrefix || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
  if (found.defaultPrefix !== normalized) {
    found.defaultPrefix = normalized
    found.updatedAt = new Date().toISOString()
    writeRawStore(store)
  }
  return getPublicConfigState()
}

export function deleteProfile(profileId) {
  const store = loadRawStore()
  if (store.profiles.length <= 1) {
    throw new Error('至少需要保留 1 个配置方案')
  }
  const next = store.profiles.filter((p) => p.id !== profileId)
  if (next.length === store.profiles.length) {
    throw new Error(`未找到配置方案: ${profileId}`)
  }
  store.profiles = next
  if (!store.profiles.some((p) => p.id === store.activeProfileId)) {
    store.activeProfileId = store.profiles[0].id
  }
  writeRawStore(store)
  return getPublicConfigState()
}

export function duplicateProfile(sourceProfileId, newName = '') {
  const store = loadRawStore()
  const source =
    store.profiles.find((p) => p.id === sourceProfileId) ||
    store.profiles.find((p) => p.id === store.activeProfileId) ||
    store.profiles[0]
  const clone = createEmptyProfile({
    ...source,
    id: `prof_${crypto.randomBytes(4).toString('hex')}`,
    name: String(newName || '').trim() || `${source.name} (副本)`,
    updatedAt: new Date().toISOString()
  })
  store.profiles.push(clone)
  store.activeProfileId = clone.id
  writeRawStore(store)
  return getPublicConfigState()
}

export function resolveCredentials(override = {}, profileId = '') {
  const store = loadRawStore()
  const targetId = String(profileId || override.profileId || store.activeProfileId || '').trim()
  const saved = store.profiles.find((p) => p.id === targetId) || store.profiles[0]

  const pickNonEmpty = (key, fallback = '') => {
    const val = override[key]
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      return String(val).trim()
    }
    return saved[key] !== undefined && saved[key] !== null ? String(saved[key]).trim() : fallback
  }

  return {
    profileId: saved.id,
    profileName: saved.name,
    loginName: pickNonEmpty('loginName', ''),
    accessKeyId: pickNonEmpty('accessKeyId', ''),
    accessKeySecret: pickNonEmpty('accessKeySecret', ''),
    region: normalizeRegion(pickNonEmpty('region', DEFAULT_REGION)),
    bucket: pickNonEmpty('bucket', ''),
    customDomain:
      override.customDomain !== undefined
        ? String(override.customDomain).trim()
        : saved.customDomain || '',
    defaultPrefix:
      override.defaultPrefix !== undefined
        ? String(override.defaultPrefix).trim()
        : saved.defaultPrefix || '',
    accelerate:
      typeof override.accelerate === 'boolean' ? override.accelerate : Boolean(saved.accelerate)
  }
}

export function loadHistory() {
  ensureStoreDir()
  if (!existsSync(HISTORY_FILE)) return []
  try {
    const parsed = JSON.parse(readFileSync(HISTORY_FILE, 'utf-8'))
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function appendHistory(entry) {
  const list = loadHistory()
  const next = [entry, ...list].slice(0, MAX_HISTORY_ITEMS)
  ensureStoreDir()
  writeFileSync(HISTORY_FILE, JSON.stringify(next, null, 2), 'utf-8')
  return next
}

export function clearHistory() {
  ensureStoreDir()
  writeFileSync(HISTORY_FILE, '[]', 'utf-8')
  return []
}
