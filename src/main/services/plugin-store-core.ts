import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import type {
  PluginStorageEntry,
  PluginStorageScopeSummary,
  PluginStorageSearchHit,
  PluginStorageSetMeta,
  PluginStorageStats
} from '@shared/types'

interface StoredNamespaceFile {
  version: 1
  scope: string
  items: Record<string, StoredStorageItem>
}

interface StoredStorageItem {
  value: unknown
  title?: string
  tags?: string[]
  searchableText?: string
  updatedAt: number
  sizeBytes: number
}

const SCOPE_RE = /^[a-zA-Z0-9._-]{1,80}$/
const KEY_RE = /^[a-zA-Z0-9._:/-]{1,160}$/
const MAX_SCOPE_BYTES = 10 * 1024 * 1024
const MAX_SEARCH_INDEX_LEN = 1200

export function sanitizeStorageScope(raw: string): string {
  const s = String(raw || '').trim()
  if (!SCOPE_RE.test(s) || s === '.' || s === '..' || s.includes('..')) {
    throw new Error(`无效的存储命名空间: "${s}"`)
  }
  return s
}

export function sanitizeStorageKey(raw: string): string {
  const k = String(raw || '').trim()
  if (!KEY_RE.test(k) || k.includes('..')) {
    throw new Error(`无效的存储键名: "${k}"`)
  }
  return k
}

function buildSearchableText(value: unknown, meta?: PluginStorageSetMeta): string {
  const parts: string[] = []
  if (meta?.title) parts.push(String(meta.title))
  if (Array.isArray(meta?.tags) && meta.tags.length > 0) {
    parts.push(meta.tags.map((t) => String(t)).join(' '))
  }
  if (meta?.searchableText) {
    parts.push(String(meta.searchableText))
  } else if (typeof value === 'string') {
    parts.push(value)
  } else if (value !== null && value !== undefined) {
    try {
      parts.push(JSON.stringify(value))
    } catch {
      // Ignore unserializable values
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, MAX_SEARCH_INDEX_LEN)
}

function normalizeTags(raw?: string[]): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out = Array.from(
    new Set(
      raw
        .map((t) => String(t ?? '').trim())
        .filter(Boolean)
        .slice(0, 20)
    )
  )
  return out.length > 0 ? out : undefined
}

export class PluginDataStore {
  private baseDir: string
  private cache = new Map<string, StoredNamespaceFile>()

  constructor(baseDir: string) {
    this.baseDir = baseDir
  }

  private getScopeFilePath(scope: string): string {
    return path.join(this.baseDir, `${scope}.json`)
  }

  private loadScope(scope: string): StoredNamespaceFile {
    const cached = this.cache.get(scope)
    if (cached) return cached
    const filePath = this.getScopeFilePath(scope)
    if (!existsSync(filePath)) {
      const fresh: StoredNamespaceFile = { version: 1, scope, items: {} }
      this.cache.set(scope, fresh)
      return fresh
    }
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf-8')) as Partial<StoredNamespaceFile>
      if (parsed && typeof parsed === 'object' && parsed.items && typeof parsed.items === 'object') {
        const loaded: StoredNamespaceFile = { version: 1, scope, items: parsed.items }
        this.cache.set(scope, loaded)
        return loaded
      }
    } catch {
      // Recover gracefully from corrupt JSON
    }
    const fresh: StoredNamespaceFile = { version: 1, scope, items: {} }
    this.cache.set(scope, fresh)
    return fresh
  }

  private saveScope(scope: string, doc: StoredNamespaceFile): void {
    mkdirSync(this.baseDir, { recursive: true })
    const filePath = this.getScopeFilePath(scope)
    if (Object.keys(doc.items).length === 0) {
      this.cache.delete(scope)
      if (existsSync(filePath)) {
        try {
          unlinkSync(filePath)
        } catch {
          // Ignore delete errors
        }
      }
      return
    }
    const serialized = JSON.stringify(doc, null, 2)
    if (Buffer.byteLength(serialized, 'utf-8') > MAX_SCOPE_BYTES) {
      throw new Error(`命名空间 ${scope} 超出单插件 10MB 存储上限`)
    }
    const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`
    writeFileSync(tmp, serialized, 'utf-8')
    renameSync(tmp, filePath)
    this.cache.set(scope, doc)
  }

  private listAllScopeNames(): string[] {
    const names = new Set<string>(this.cache.keys())
    if (existsSync(this.baseDir)) {
      for (const file of readdirSync(this.baseDir)) {
        if (!file.endsWith('.json') || file.includes('.tmp.')) continue
        const scope = file.slice(0, -5)
        if (SCOPE_RE.test(scope) && !scope.includes('..')) names.add(scope)
      }
    }
    return Array.from(names).sort()
  }

  public get(scopeRaw: string, keyRaw: string): PluginStorageEntry | null {
    const scope = sanitizeStorageScope(scopeRaw)
    const key = sanitizeStorageKey(keyRaw)
    const item = this.loadScope(scope).items[key]
    if (!item) return null
    return {
      scope,
      key,
      value: item.value,
      title: item.title,
      tags: item.tags,
      updatedAt: item.updatedAt,
      sizeBytes: item.sizeBytes
    }
  }

  public set(
    scopeRaw: string,
    keyRaw: string,
    value: unknown,
    meta?: PluginStorageSetMeta
  ): PluginStorageEntry {
    const scope = sanitizeStorageScope(scopeRaw)
    const key = sanitizeStorageKey(keyRaw)
    const doc = this.loadScope(scope)
    const serializedVal = JSON.stringify(value ?? null)
    const sizeBytes = Buffer.byteLength(serializedVal, 'utf-8')
    const title = meta?.title ? String(meta.title).trim().slice(0, 120) : undefined
    const tags = normalizeTags(meta?.tags)
    const searchableText = buildSearchableText(value, { title, tags, searchableText: meta?.searchableText })
    const updatedAt = Date.now()

    doc.items[key] = {
      value: value === undefined ? null : value,
      ...(title ? { title } : {}),
      ...(tags ? { tags } : {}),
      ...(searchableText ? { searchableText } : {}),
      updatedAt,
      sizeBytes
    }
    this.saveScope(scope, doc)
    return { scope, key, value: doc.items[key].value, title, tags, updatedAt, sizeBytes }
  }

  public delete(scopeRaw: string, keyRaw: string): boolean {
    const scope = sanitizeStorageScope(scopeRaw)
    const key = sanitizeStorageKey(keyRaw)
    const doc = this.loadScope(scope)
    if (!(key in doc.items)) return false
    delete doc.items[key]
    this.saveScope(scope, doc)
    return true
  }

  public clearScope(scopeRaw: string): boolean {
    const scope = sanitizeStorageScope(scopeRaw)
    const doc = this.loadScope(scope)
    const hadItems = Object.keys(doc.items).length > 0
    doc.items = {}
    this.saveScope(scope, doc)
    return hadItems
  }

  public list(
    scopeRaw: string,
    options?: { prefix?: string; limit?: number }
  ): PluginStorageEntry[] {
    const scope = sanitizeStorageScope(scopeRaw)
    const doc = this.loadScope(scope)
    const prefix = options?.prefix ? String(options.prefix) : ''
    const limit = Math.max(1, Math.min(500, Math.floor(Number(options?.limit) || 200)))
    const entries: PluginStorageEntry[] = []
    for (const [key, item] of Object.entries(doc.items)) {
      if (prefix && !key.startsWith(prefix)) continue
      entries.push({
        scope,
        key,
        value: item.value,
        title: item.title,
        tags: item.tags,
        updatedAt: item.updatedAt,
        sizeBytes: item.sizeBytes
      })
    }
    entries.sort((a, b) => b.updatedAt - a.updatedAt)
    return entries.slice(0, limit)
  }

  public search(
    query: string,
    options?: { scope?: string; limit?: number }
  ): PluginStorageSearchHit[] {
    const raw = String(query || '').trim().toLowerCase()
    const tokens = raw.split(/\s+/).filter(Boolean)
    const limit = Math.max(1, Math.min(100, Math.floor(Number(options?.limit) || 30)))
    const targetScopes = options?.scope
      ? [sanitizeStorageScope(options.scope)]
      : this.listAllScopeNames()

    const hits: PluginStorageSearchHit[] = []
    for (const scope of targetScopes) {
      const doc = this.loadScope(scope)
      for (const [key, item] of Object.entries(doc.items)) {
        const titleLower = (item.title || '').toLowerCase()
        const keyLower = key.toLowerCase()
        const tagsLower = (item.tags || []).join(' ').toLowerCase()
        const bodyLower = (item.searchableText || '').toLowerCase()
        const haystack = `${titleLower} ${keyLower} ${tagsLower} ${bodyLower}`

        let score = 0
        if (tokens.length === 0) {
          score = 1
        } else {
          let matchedAll = true
          for (const tok of tokens) {
            if (!haystack.includes(tok)) {
              matchedAll = false
              break
            }
            if (titleLower.includes(tok)) score += 12
            if (keyLower.includes(tok)) score += 8
            if (tagsLower.includes(tok)) score += 6
            if (bodyLower.includes(tok)) score += 3
          }
          if (!matchedAll) continue
          if (titleLower === raw || keyLower === raw) score += 20
        }

        const snippetSource = item.searchableText || (typeof item.value === 'string' ? item.value : '')
        hits.push({
          scope,
          key,
          title: item.title || key,
          tags: item.tags,
          snippet: snippetSource.slice(0, 160),
          score,
          updatedAt: item.updatedAt
        })
      }
    }

    hits.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt)
    return hits.slice(0, limit)
  }

  public getStats(): PluginStorageStats {
    const scopes: PluginStorageScopeSummary[] = []
    let totalItems = 0
    let totalBytes = 0
    for (const scope of this.listAllScopeNames()) {
      const doc = this.loadScope(scope)
      const vals = Object.values(doc.items)
      if (vals.length === 0) continue
      let bytes = 0
      let latest = 0
      for (const item of vals) {
        bytes += item.sizeBytes || 0
        if (item.updatedAt > latest) latest = item.updatedAt
      }
      totalItems += vals.length
      totalBytes += bytes
      scopes.push({
        scope,
        itemCount: vals.length,
        totalBytes: bytes,
        updatedAt: latest
      })
    }
    return {
      totalScopes: scopes.length,
      totalItems,
      totalBytes,
      scopes
    }
  }

  public exportAll(): Record<
    string,
    Record<string, { value: unknown; title?: string; tags?: string[]; searchableText?: string }>
  > {
    const out: Record<
      string,
      Record<string, { value: unknown; title?: string; tags?: string[]; searchableText?: string }>
    > = {}
    for (const scope of this.listAllScopeNames()) {
      const doc = this.loadScope(scope)
      const itemsOut: Record<
        string,
        { value: unknown; title?: string; tags?: string[]; searchableText?: string }
      > = {}
      for (const [key, item] of Object.entries(doc.items)) {
        itemsOut[key] = {
          value: item.value,
          ...(item.title ? { title: item.title } : {}),
          ...(item.tags ? { tags: item.tags } : {}),
          ...(item.searchableText ? { searchableText: item.searchableText } : {})
        }
      }
      if (Object.keys(itemsOut).length > 0) out[scope] = itemsOut
    }
    return out
  }

  public importAll(
    incoming: Record<
      string,
      Record<string, { value: unknown; title?: string; tags?: string[]; searchableText?: string }>
    >,
    mode: 'merge' | 'overwrite' = 'merge'
  ): number {
    if (mode === 'overwrite') {
      for (const existing of this.listAllScopeNames()) {
        this.clearScope(existing)
      }
    }
    let count = 0
    for (const [scope, items] of Object.entries(incoming || {})) {
      if (!SCOPE_RE.test(scope) || scope.includes('..') || !items || typeof items !== 'object') {
        continue
      }
      for (const [key, item] of Object.entries(items)) {
        if (!KEY_RE.test(key) || key.includes('..') || !item || typeof item !== 'object') continue
        this.set(scope, key, item.value, {
          title: item.title,
          tags: item.tags,
          searchableText: item.searchableText
        })
        count += 1
      }
    }
    return count
  }
}
