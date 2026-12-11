import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { SecretKeyMeta, SecretScopeSummary, SecretVaultSnapshot } from '@shared/types'

export interface SecretCipher {
  isAvailable: () => boolean
  encrypt: (plain: string) => Buffer
  decrypt: (cipherBuf: Buffer) => string
}

interface StoredSecretRecord {
  enc?: string
  plain?: string
  updatedAt: number
}

interface StoredVaultFile {
  version: 1
  scopes: Record<string, Record<string, StoredSecretRecord>>
}

const SCOPE_RE = /^[a-zA-Z0-9._-]{1,80}$/
const KEY_RE = /^[a-zA-Z0-9._:/-]{1,120}$/

export function sanitizeSecretScope(raw: string): string {
  const s = String(raw || '').trim()
  if (!SCOPE_RE.test(s) || s === '.' || s === '..' || s.includes('..')) {
    throw new Error(`无效的凭据命名空间: "${s}"`)
  }
  return s
}

export function sanitizeSecretKey(raw: string): string {
  const k = String(raw || '').trim()
  if (!KEY_RE.test(k) || k.includes('..')) {
    throw new Error(`无效的凭据键名: "${k}"`)
  }
  return k
}

export class SecretVaultStore {
  private filePath: string
  private cipher: SecretCipher
  private cache: StoredVaultFile | null = null

  constructor(filePath: string, cipher: SecretCipher) {
    this.filePath = filePath
    this.cipher = cipher
  }

  public isEncryptionAvailable(): boolean {
    return this.cipher.isAvailable()
  }

  private load(): StoredVaultFile {
    if (this.cache) return this.cache
    if (!existsSync(this.filePath)) {
      this.cache = { version: 1, scopes: {} }
      return this.cache
    }
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf-8')) as Partial<StoredVaultFile>
      if (parsed && typeof parsed === 'object' && parsed.scopes && typeof parsed.scopes === 'object') {
        this.cache = { version: 1, scopes: parsed.scopes }
        return this.cache
      }
    } catch {
      // Fall back to empty vault on corrupt file
    }
    this.cache = { version: 1, scopes: {} }
    return this.cache
  }

  private save(): void {
    const data = this.load()
    mkdirSync(path.dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.tmp.${process.pid}.${Date.now()}`
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8')
    renameSync(tmp, this.filePath)
  }

  public set(scopeRaw: string, keyRaw: string, value: string): { ok: boolean; encrypted: boolean } {
    const scope = sanitizeSecretScope(scopeRaw)
    const key = sanitizeSecretKey(keyRaw)
    const plain = String(value ?? '')
    const data = this.load()
    if (!data.scopes[scope]) data.scopes[scope] = {}

    let record: StoredSecretRecord
    let encrypted = false
    if (plain.length > 0 && this.cipher.isAvailable()) {
      try {
        const buf = this.cipher.encrypt(plain)
        record = { enc: `os:${buf.toString('base64')}`, updatedAt: Date.now() }
        encrypted = true
      } catch {
        record = { plain, updatedAt: Date.now() }
      }
    } else {
      record = { plain, updatedAt: Date.now() }
    }

    data.scopes[scope][key] = record
    this.save()
    return { ok: true, encrypted }
  }

  public get(scopeRaw: string, keyRaw: string): string | null {
    const scope = sanitizeSecretScope(scopeRaw)
    const key = sanitizeSecretKey(keyRaw)
    const data = this.load()
    const rec = data.scopes[scope]?.[key]
    if (!rec) return null
    if (typeof rec.enc === 'string' && rec.enc.startsWith('os:')) {
      try {
        const buf = Buffer.from(rec.enc.slice(3), 'base64')
        return this.cipher.decrypt(buf)
      } catch {
        return null
      }
    }
    return typeof rec.plain === 'string' ? rec.plain : null
  }

  public has(scopeRaw: string, keyRaw: string): boolean {
    const scope = sanitizeSecretScope(scopeRaw)
    const key = sanitizeSecretKey(keyRaw)
    return Boolean(this.load().scopes[scope]?.[key])
  }

  public delete(scopeRaw: string, keyRaw: string): boolean {
    const scope = sanitizeSecretScope(scopeRaw)
    const key = sanitizeSecretKey(keyRaw)
    const data = this.load()
    if (!data.scopes[scope] || !(key in data.scopes[scope])) return false
    delete data.scopes[scope][key]
    if (Object.keys(data.scopes[scope]).length === 0) {
      delete data.scopes[scope]
    }
    this.save()
    return true
  }

  public clearScope(scopeRaw: string): boolean {
    const scope = sanitizeSecretScope(scopeRaw)
    const data = this.load()
    if (!data.scopes[scope]) return false
    delete data.scopes[scope]
    this.save()
    return true
  }

  public listKeys(scopeRaw: string): SecretKeyMeta[] {
    const scope = sanitizeSecretScope(scopeRaw)
    const map = this.load().scopes[scope]
    if (!map) return []
    return Object.entries(map)
      .map(([key, rec]) => ({
        scope,
        key,
        encrypted: typeof rec.enc === 'string' && rec.enc.startsWith('os:'),
        updatedAt: rec.updatedAt || 0
      }))
      .sort((a, b) => a.key.localeCompare(b.key))
  }

  public getSnapshot(): SecretVaultSnapshot {
    const data = this.load()
    const scopes: SecretScopeSummary[] = []
    let totalKeys = 0
    for (const [scope, map] of Object.entries(data.scopes)) {
      const entries = Object.values(map)
      if (entries.length === 0) continue
      totalKeys += entries.length
      let encryptedCount = 0
      let latest = 0
      for (const rec of entries) {
        if (typeof rec.enc === 'string' && rec.enc.startsWith('os:')) encryptedCount += 1
        if (rec.updatedAt > latest) latest = rec.updatedAt
      }
      scopes.push({
        scope,
        count: entries.length,
        encryptedCount,
        updatedAt: latest
      })
    }
    scopes.sort((a, b) => a.scope.localeCompare(b.scope))
    return {
      encryptionAvailable: this.cipher.isAvailable(),
      platform: process.platform,
      totalKeys,
      scopes
    }
  }

  public exportAllPlaintext(): Record<string, Record<string, string>> {
    const data = this.load()
    const out: Record<string, Record<string, string>> = {}
    for (const [scope, map] of Object.entries(data.scopes)) {
      const scopeOut: Record<string, string> = {}
      for (const key of Object.keys(map)) {
        const val = this.get(scope, key)
        if (val !== null) scopeOut[key] = val
      }
      if (Object.keys(scopeOut).length > 0) out[scope] = scopeOut
    }
    return out
  }

  public importPlaintext(
    incoming: Record<string, Record<string, string>>,
    mode: 'merge' | 'overwrite' = 'merge'
  ): number {
    if (mode === 'overwrite') {
      this.cache = { version: 1, scopes: {} }
    }
    let count = 0
    for (const [scope, map] of Object.entries(incoming || {})) {
      if (!SCOPE_RE.test(scope) || scope.includes('..') || !map || typeof map !== 'object') continue
      for (const [key, val] of Object.entries(map)) {
        if (!KEY_RE.test(key) || key.includes('..') || typeof val !== 'string') continue
        this.set(scope, key, val)
        count += 1
      }
    }
    if (mode === 'overwrite' && count === 0) {
      this.save()
    }
    return count
  }
}
