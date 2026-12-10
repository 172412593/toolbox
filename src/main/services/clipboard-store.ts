import crypto from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import type {
  ClipboardConfig,
  ClipboardFileRef,
  ClipboardHistoryEntry,
  ClipboardItemKind,
  ClipboardSnapshot
} from '@shared/types'

export const DEFAULT_CLIPBOARD_CONFIG: ClipboardConfig = {
  enabled: true,
  paused: false,
  maxItems: 500,
  maxMemoryMB: 200,
  snapshotSmallFiles: true,
  maxSnapshotFileMB: 10
}

export const MAX_TEXT_CHARS = 512_000
const PREVIEW_MAX_CHARS = 240
const IMAGE_FILE_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.bmp',
  '.ico',
  '.avif',
  '.svg'
])

export function isImageFilePath(filePath: string): boolean {
  const ext = path.extname(filePath || '').toLowerCase()
  return IMAGE_FILE_EXTS.has(ext)
}

export function getImageMimeByPath(filePath: string): string {
  const ext = path.extname(filePath || '').toLowerCase()
  switch (ext) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.webp':
      return 'image/webp'
    case '.gif':
      return 'image/gif'
    case '.bmp':
      return 'image/bmp'
    case '.svg':
      return 'image/svg+xml'
    case '.ico':
      return 'image/x-icon'
    case '.avif':
      return 'image/avif'
    default:
      return 'image/png'
  }
}

export interface ClipboardStoreInputText {
  kind?: ClipboardItemKind
  text: string
}

export interface ClipboardStoreInputImage {
  pngBuffer: Buffer
  thumbnailDataUrl: string
  width: number
  height: number
}

export interface ClipboardStoreInputFiles {
  files: ClipboardFileRef[]
  snapshots?: Map<string, Buffer>
  thumbnailDataUrl?: string
  imageWidth?: number
  imageHeight?: number
}

interface PersistedClipboardData {
  version: 1
  config: ClipboardConfig
  items: ClipboardHistoryEntry[]
}

export function sha256Hex(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex')
}

export function normalizeClipboardConfig(raw?: Partial<ClipboardConfig>): ClipboardConfig {
  const maxItems =
    typeof raw?.maxItems === 'number' && Number.isFinite(raw.maxItems)
      ? Math.max(50, Math.min(2000, Math.round(raw.maxItems)))
      : DEFAULT_CLIPBOARD_CONFIG.maxItems
  const maxMemoryMB =
    typeof raw?.maxMemoryMB === 'number' && Number.isFinite(raw.maxMemoryMB)
      ? Math.max(20, Math.min(512, Math.round(raw.maxMemoryMB)))
      : DEFAULT_CLIPBOARD_CONFIG.maxMemoryMB
  const maxSnapshotFileMB =
    typeof raw?.maxSnapshotFileMB === 'number' && Number.isFinite(raw.maxSnapshotFileMB)
      ? Math.max(1, Math.min(50, Math.round(raw.maxSnapshotFileMB)))
      : DEFAULT_CLIPBOARD_CONFIG.maxSnapshotFileMB

  return {
    enabled: raw?.enabled !== false,
    paused: Boolean(raw?.paused),
    maxItems,
    maxMemoryMB,
    snapshotSmallFiles: raw?.snapshotSmallFiles !== false,
    maxSnapshotFileMB
  }
}

export function classifyTextKind(text: string): Extract<ClipboardItemKind, 'text' | 'code' | 'url' | 'color'> {
  const trimmed = text.trim()
  if (!trimmed) return 'text'

  // CSS / hex color
  if (
    /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmed) ||
    /^(?:rgba?|hsla?)\(\s*[\d.,%\s/]+\)$/i.test(trimmed)
  ) {
    return 'color'
  }

  // Single-line URL
  if (!trimmed.includes('\n') && /^https?:\/\/[^\s]+$/i.test(trimmed)) {
    return 'url'
  }

  // JSON object / array
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      JSON.parse(trimmed)
      return 'code'
    } catch {
      // Fall through to code heuristics
    }
  }

  // Code / CLI / stack-trace / SQL heuristics
  const codeSignals = [
    /^\s*(?:import|export|const|let|var|function|class|interface|type|enum|def|async|from|SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER)\b/m,
    /=>\s*[{(]/,
    /[{};]\s*\n/,
    /^\s*(?:at\s+\S+\s+\(|Traceback \(most recent call last\)|Error:|TypeError:|SyntaxError:)/m,
    /<\/[a-zA-Z][\w-]*>/,
    /^\s*(?:git|pnpm|npm|yarn|uv|python|docker|kubectl|curl)\s+/m
  ]
  let score = 0
  for (const re of codeSignals) {
    if (re.test(trimmed)) score += 1
  }
  if (score >= 2 || (trimmed.includes('\n') && score >= 1)) {
    return 'code'
  }

  return 'text'
}

/**
 * Parses a Windows `CF_HDROP` (`DROPFILES` struct) buffer into absolute file paths.
 * DROPFILES header is 20 bytes:
 *   offset 0..3:  pFiles (uint32 LE) byte offset to file list
 *   offset 16..19: fWide (uint32 LE) non-zero for UTF-16LE, zero for ANSI/UTF-8
 */
export function parseWindowsDropFilesBuffer(buf: Buffer): string[] {
  if (!buf || buf.length < 22) return []
  const offset = buf.readUInt32LE(0)
  if (offset < 20 || offset >= buf.length) return []
  const isWide = buf.readUInt32LE(16) !== 0
  const slice = buf.subarray(offset)

  if (isWide) {
    const raw = slice.toString('utf16le')
    const out: string[] = []
    for (const part of raw.split('\0')) {
      const clean = part.trim()
      if (!clean) {
        if (out.length > 0) break
        continue
      }
      out.push(clean)
    }
    return out
  }

  const raw = slice.toString('utf8')
  const out: string[] = []
  for (const part of raw.split('\0')) {
    const clean = part.trim()
    if (!clean) {
      if (out.length > 0) break
      continue
    }
    out.push(clean)
  }
  return out
}

export function parseWindowsFileNameWBuffer(buf: Buffer): string[] {
  if (!buf || buf.length < 2) return []
  const raw = buf.toString('utf16le').replace(/\0+$/, '').trim()
  return raw ? [raw] : []
}

function makeTextPreview(text: string): string {
  const single = text.replace(/\r?\n/g, ' ↵ ').replace(/\s+/g, ' ').trim()
  return single.length > PREVIEW_MAX_CHARS ? `${single.slice(0, PREVIEW_MAX_CHARS)}…` : single
}

function makeFilesPreview(files: ClipboardFileRef[]): string {
  if (files.length === 0) return '空文件列表'
  if (files.length === 1) {
    return `${files[0].isDirectory ? '[目录] ' : ''}${files[0].name}`
  }
  return `${files[0].name} 等 ${files.length} 个项目`
}

export class ClipboardMemoryStore {
  private storeDir: string
  private imagesDir: string
  private dataFile: string
  private config: ClipboardConfig
  private items: ClipboardHistoryEntry[] = []
  private imageBuffers = new Map<string, Buffer>()
  private fileSnapshots = new Map<string, Map<string, Buffer>>()
  private persistTimer: ReturnType<typeof setTimeout> | null = null

  constructor(storeDir: string, initialConfig?: Partial<ClipboardConfig>) {
    this.storeDir = storeDir
    this.imagesDir = path.join(storeDir, 'images')
    this.dataFile = path.join(storeDir, 'history.json')
    this.config = normalizeClipboardConfig(initialConfig)
  }

  public loadFromDisk(): void {
    if (!existsSync(this.dataFile)) return
    try {
      const raw = JSON.parse(readFileSync(this.dataFile, 'utf-8')) as Partial<PersistedClipboardData>
      if (raw.config) {
        this.config = normalizeClipboardConfig(raw.config)
      }
      const maxBytes = this.getMaxMemoryBytes()
      let loadedRam = 0
      const loadedItems: ClipboardHistoryEntry[] = []
      const rawItems = Array.isArray(raw.items) ? raw.items : []

      for (const item of rawItems) {
        if (!item || typeof item !== 'object' || !item.id || !item.kind || !item.fingerprint) continue
        const normalized: ClipboardHistoryEntry = {
          ...item,
          pinned: Boolean(item.pinned),
          copyCount: Math.max(1, Number(item.copyCount) || 1),
          createdAt: Number(item.createdAt) || Date.now(),
          updatedAt: Number(item.updatedAt) || Date.now(),
          memoryBytes: 0
        }

        // Reset runtime-only file snapshot flags on cold boot (snapshots live in RAM pool)
        if (normalized.files) {
          normalized.files = normalized.files.map((f) => ({
            ...f,
            hasSnapshot: false,
            snapshotBytes: undefined
          }))
        }

        // Rehydrate persisted PNGs into the 200 MB RAM pool while budget allows
        if (normalized.kind === 'image' && normalized.imageFilePath && existsSync(normalized.imageFilePath)) {
          try {
            const buf = readFileSync(normalized.imageFilePath)
            const est = buf.byteLength + Buffer.byteLength(normalized.thumbnailDataUrl || '', 'utf-8')
            if (loadedRam + est <= maxBytes) {
              this.imageBuffers.set(normalized.id, buf)
              normalized.imageBytes = buf.byteLength
            }
          } catch {
            // Keep metadata even if image file cannot be read
          }
        }

        normalized.memoryBytes = this.computeItemMemoryBytes(normalized)
        loadedRam += normalized.memoryBytes
        loadedItems.push(normalized)
      }

      this.items = loadedItems
      this.enforceLimits()
      this.cleanupOrphanImageFiles()
    } catch {
      this.items = []
    }
  }

  public getConfig(): ClipboardConfig {
    return { ...this.config }
  }

  public updateConfig(patch: Partial<ClipboardConfig>): ClipboardSnapshot {
    this.config = normalizeClipboardConfig({ ...this.config, ...patch })
    this.enforceLimits()
    this.schedulePersist()
    return this.getSnapshot()
  }

  public getMaxMemoryBytes(): number {
    return this.config.maxMemoryMB * 1024 * 1024
  }

  public getTotalMemoryBytes(): number {
    let total = 0
    for (const item of this.items) {
      total += item.memoryBytes
    }
    return total
  }

  private computeItemMemoryBytes(item: ClipboardHistoryEntry): number {
    let bytes = 256 // Base metadata footprint
    if (item.text) bytes += Buffer.byteLength(item.text, 'utf-8')
    if (item.preview) bytes += Buffer.byteLength(item.preview, 'utf-8')
    if (item.thumbnailDataUrl) bytes += Buffer.byteLength(item.thumbnailDataUrl, 'utf-8')
    const imgBuf = this.imageBuffers.get(item.id)
    if (imgBuf) bytes += imgBuf.byteLength
    const snaps = this.fileSnapshots.get(item.id)
    if (snaps) {
      for (const b of snaps.values()) bytes += b.byteLength
    }
    if (item.files) {
      for (const f of item.files) {
        bytes += Buffer.byteLength(f.path, 'utf-8') + Buffer.byteLength(f.name, 'utf-8') + 64
      }
    }
    return bytes
  }

  public addText(input: ClipboardStoreInputText): ClipboardHistoryEntry | null {
    const raw = input.text
    if (!raw || !raw.trim()) return null
    const textTruncated = raw.length > MAX_TEXT_CHARS
    const storedText = textTruncated ? raw.slice(0, MAX_TEXT_CHARS) : raw
    const fingerprint = `txt:${sha256Hex(storedText)}`
    const now = Date.now()

    const existingIdx = this.items.findIndex((i) => i.fingerprint === fingerprint)
    if (existingIdx !== -1) {
      const existing = this.items[existingIdx]
      existing.updatedAt = now
      existing.copyCount += 1
      this.items.splice(existingIdx, 1)
      this.items.unshift(existing)
      this.schedulePersist()
      return existing
    }

    const kind = input.kind ?? classifyTextKind(storedText)
    const entry: ClipboardHistoryEntry = {
      id: `cb_${now}_${crypto.randomBytes(3).toString('hex')}`,
      kind,
      fingerprint,
      pinned: false,
      createdAt: now,
      updatedAt: now,
      copyCount: 1,
      memoryBytes: 0,
      preview: makeTextPreview(storedText),
      text: storedText,
      textTruncated: textTruncated || undefined,
      charCount: raw.length,
      lineCount: raw.split(/\r?\n/).length
    }
    entry.memoryBytes = this.computeItemMemoryBytes(entry)
    this.items.unshift(entry)
    this.enforceLimits()
    this.schedulePersist()
    return entry
  }

  public addImage(input: ClipboardStoreInputImage): ClipboardHistoryEntry | null {
    if (!input.pngBuffer || input.pngBuffer.byteLength === 0) return null
    const hash = sha256Hex(input.pngBuffer)
    const fingerprint = `img:${hash}`
    const now = Date.now()

    const existingIdx = this.items.findIndex((i) => i.fingerprint === fingerprint)
    if (existingIdx !== -1) {
      const existing = this.items[existingIdx]
      existing.updatedAt = now
      existing.copyCount += 1
      if (!this.imageBuffers.has(existing.id)) {
        this.imageBuffers.set(existing.id, input.pngBuffer)
        existing.memoryBytes = this.computeItemMemoryBytes(existing)
      }
      this.items.splice(existingIdx, 1)
      this.items.unshift(existing)
      this.enforceLimits()
      this.schedulePersist()
      return existing
    }

    const id = `cb_${now}_${crypto.randomBytes(3).toString('hex')}`
    const imageFilePath = path.join(this.imagesDir, `${id}.png`)
    try {
      mkdirSync(this.imagesDir, { recursive: true })
      writeFileSync(imageFilePath, input.pngBuffer)
    } catch {
      // Keep working in-memory even if disk write fails
    }

    this.imageBuffers.set(id, input.pngBuffer)
    const entry: ClipboardHistoryEntry = {
      id,
      kind: 'image',
      fingerprint,
      pinned: false,
      createdAt: now,
      updatedAt: now,
      copyCount: 1,
      memoryBytes: 0,
      preview: `图片 ${input.width}×${input.height}`,
      imageWidth: input.width,
      imageHeight: input.height,
      imageBytes: input.pngBuffer.byteLength,
      thumbnailDataUrl: input.thumbnailDataUrl,
      imageFilePath
    }
    entry.memoryBytes = this.computeItemMemoryBytes(entry)
    this.items.unshift(entry)
    this.enforceLimits()
    this.schedulePersist()
    return entry
  }

  public addFiles(input: ClipboardStoreInputFiles): ClipboardHistoryEntry | null {
    if (!input.files || input.files.length === 0) return null
    const sigSource = input.files
      .map((f) => `${f.path}|${f.sizeBytes}|${f.isDirectory ? 1 : 0}`)
      .join('\n')
    const fingerprint = `files:${sha256Hex(sigSource)}`
    const now = Date.now()

    const existingIdx = this.items.findIndex((i) => i.fingerprint === fingerprint)
    if (existingIdx !== -1) {
      const existing = this.items[existingIdx]
      existing.updatedAt = now
      existing.copyCount += 1
      existing.files = input.files.map((f) => ({
        ...f,
        hasSnapshot: Boolean(input.snapshots?.has(f.path) || this.fileSnapshots.get(existing.id)?.has(f.path)),
        snapshotBytes:
          input.snapshots?.get(f.path)?.byteLength ??
          this.fileSnapshots.get(existing.id)?.get(f.path)?.byteLength
      }))
      if (input.snapshots && input.snapshots.size > 0) {
        this.fileSnapshots.set(existing.id, new Map(input.snapshots))
      }
      if (input.thumbnailDataUrl) {
        existing.thumbnailDataUrl = input.thumbnailDataUrl
        existing.imageWidth = input.imageWidth
        existing.imageHeight = input.imageHeight
      }
      existing.memoryBytes = this.computeItemMemoryBytes(existing)
      this.items.splice(existingIdx, 1)
      this.items.unshift(existing)
      this.enforceLimits()
      this.schedulePersist()
      return existing
    }

    const id = `cb_${now}_${crypto.randomBytes(3).toString('hex')}`
    const maxSnapBytes = this.config.maxSnapshotFileMB * 1024 * 1024
    const snapMap = new Map<string, Buffer>()
    if (this.config.snapshotSmallFiles && input.snapshots) {
      let totalSnap = 0
      for (const [p, buf] of input.snapshots.entries()) {
        if (buf.byteLength > 0 && buf.byteLength <= maxSnapBytes && totalSnap + buf.byteLength <= maxSnapBytes) {
          snapMap.set(p, buf)
          totalSnap += buf.byteLength
        }
      }
    }
    if (snapMap.size > 0) {
      this.fileSnapshots.set(id, snapMap)
    }

    const filesWithSnap: ClipboardFileRef[] = input.files.map((f) => {
      const snap = snapMap.get(f.path)
      return {
        ...f,
        hasSnapshot: Boolean(snap),
        snapshotBytes: snap ? snap.byteLength : undefined
      }
    })

    const entry: ClipboardHistoryEntry = {
      id,
      kind: 'files',
      fingerprint,
      pinned: false,
      createdAt: now,
      updatedAt: now,
      copyCount: 1,
      memoryBytes: 0,
      preview: makeFilesPreview(filesWithSnap),
      files: filesWithSnap,
      thumbnailDataUrl: input.thumbnailDataUrl,
      imageWidth: input.imageWidth,
      imageHeight: input.imageHeight
    }
    entry.memoryBytes = this.computeItemMemoryBytes(entry)
    this.items.unshift(entry)
    this.enforceLimits()
    this.schedulePersist()
    return entry
  }

  public getItemById(id: string): ClipboardHistoryEntry | null {
    return this.items.find((i) => i.id === id) ?? null
  }

  public getImageBuffer(id: string): Buffer | null {
    const inRam = this.imageBuffers.get(id)
    if (inRam) return inRam
    const item = this.getItemById(id)
    if (item?.imageFilePath && existsSync(item.imageFilePath)) {
      try {
        return readFileSync(item.imageFilePath)
      } catch {
        return null
      }
    }
    return null
  }

  public getFileSnapshot(id: string, filePath: string): Buffer | null {
    return this.fileSnapshots.get(id)?.get(filePath) ?? null
  }

  public touchItem(id: string): ClipboardHistoryEntry | null {
    const idx = this.items.findIndex((i) => i.id === id)
    if (idx === -1) return null
    const item = this.items[idx]
    item.updatedAt = Date.now()
    item.copyCount += 1
    this.items.splice(idx, 1)
    this.items.unshift(item)
    this.schedulePersist()
    return item
  }

  public togglePin(id: string): ClipboardSnapshot {
    const item = this.getItemById(id)
    if (item) {
      item.pinned = !item.pinned
      this.enforceLimits()
      this.schedulePersist()
    }
    return this.getSnapshot()
  }

  public deleteItem(id: string): ClipboardSnapshot {
    const idx = this.items.findIndex((i) => i.id === id)
    if (idx !== -1) {
      const [removed] = this.items.splice(idx, 1)
      this.releaseItemResources(removed, true)
      this.schedulePersist()
    }
    return this.getSnapshot()
  }

  public clearUnpinned(): ClipboardSnapshot {
    const kept: ClipboardHistoryEntry[] = []
    for (const item of this.items) {
      if (item.pinned) {
        kept.push(item)
      } else {
        this.releaseItemResources(item, true)
      }
    }
    this.items = kept
    this.schedulePersist()
    return this.getSnapshot()
  }

  public clearAll(): ClipboardSnapshot {
    for (const item of this.items) {
      this.releaseItemResources(item, true)
    }
    this.items = []
    this.schedulePersist()
    return this.getSnapshot()
  }

  public refreshFileExistence(): ClipboardSnapshot {
    for (const item of this.items) {
      if (item.kind !== 'files' || !item.files) continue
      item.files = item.files.map((f) => ({
        ...f,
        exists: existsSync(f.path)
      }))
    }
    return this.getSnapshot()
  }

  public search(params?: {
    query?: string
    kind?: ClipboardItemKind | 'all' | 'pinned'
    limit?: number
  }): ClipboardHistoryEntry[] {
    const q = (params?.query || '').trim().toLowerCase()
    const kind = params?.kind || 'all'
    const limit = Math.max(1, Math.min(200, Math.floor(params?.limit || 30)))

    const matched: ClipboardHistoryEntry[] = []
    for (const item of this.items) {
      if (kind === 'pinned' && !item.pinned) continue
      if (kind === 'image') {
        const hasImgFile =
          item.kind === 'files' &&
          Boolean(item.files?.some((f) => !f.isDirectory && isImageFilePath(f.path)))
        if (item.kind !== 'image' && !hasImgFile) continue
      } else if (kind !== 'all' && kind !== 'pinned' && item.kind !== kind) {
        continue
      }

      if (q) {
        const hay = [
          item.preview,
          item.text || '',
          ...(item.files?.map((f) => `${f.name} ${f.path}`) ?? [])
        ]
          .join('\n')
          .toLowerCase()
        if (!hay.includes(q)) continue
      }
      matched.push(item)
      if (matched.length >= limit) break
    }
    return matched
  }

  public getSnapshot(): ClipboardSnapshot {
    const countsByKind: Record<ClipboardItemKind, number> = {
      text: 0,
      code: 0,
      url: 0,
      color: 0,
      image: 0,
      files: 0
    }
    let pinnedCount = 0
    let totalMemoryBytes = 0
    for (const item of this.items) {
      countsByKind[item.kind] = (countsByKind[item.kind] || 0) + 1
      if (item.pinned) pinnedCount += 1
      totalMemoryBytes += item.memoryBytes
    }
    return {
      config: { ...this.config },
      items: this.items.map((item) => ({
        ...item,
        files: item.files ? item.files.map((f) => ({ ...f })) : undefined
      })),
      totalMemoryBytes,
      maxMemoryBytes: this.getMaxMemoryBytes(),
      pinnedCount,
      countsByKind
    }
  }

  private releaseItemResources(item: ClipboardHistoryEntry, removeDiskImage: boolean): void {
    this.imageBuffers.delete(item.id)
    this.fileSnapshots.delete(item.id)
    if (removeDiskImage && item.imageFilePath && existsSync(item.imageFilePath)) {
      try {
        rmSync(item.imageFilePath, { force: true })
      } catch {
        // Ignore cleanup failure
      }
    }
  }

  /**
   * Enforces both maxItems and maxMemoryMB (default 200 MB) budgets.
   * 1. Evict oldest unpinned entries first until both count and RAM fit.
   * 2. If pinned entries alone exceed RAM budget, spill oldest pinned RAM buffers
   *    (images stay on disk; file snapshots drop from RAM) so RAM stays strictly capped.
   */
  private enforceLimits(): void {
    const maxBytes = this.getMaxMemoryBytes()
    const maxItems = this.config.maxItems

    // Phase 1: Evict oldest unpinned entries for count or memory limits
    while (this.items.length > maxItems || this.getTotalMemoryBytes() > maxBytes) {
      let victimIdx = -1
      for (let i = this.items.length - 1; i >= 0; i--) {
        if (!this.items[i].pinned) {
          victimIdx = i
          break
        }
      }
      if (victimIdx === -1) break
      const [removed] = this.items.splice(victimIdx, 1)
      this.releaseItemResources(removed, true)
    }

    // Phase 2: If pinned items alone still exceed maxBytes, spill oldest binary RAM caches
    if (this.getTotalMemoryBytes() > maxBytes) {
      for (let i = this.items.length - 1; i >= 0 && this.getTotalMemoryBytes() > maxBytes; i--) {
        const item = this.items[i]
        let changed = false
        if (this.imageBuffers.has(item.id)) {
          this.imageBuffers.delete(item.id)
          changed = true
        }
        if (this.fileSnapshots.has(item.id)) {
          this.fileSnapshots.delete(item.id)
          if (item.files) {
            item.files = item.files.map((f) => ({
              ...f,
              hasSnapshot: false,
              snapshotBytes: undefined
            }))
          }
          changed = true
        }
        if (changed) {
          item.memoryBytes = this.computeItemMemoryBytes(item)
        }
      }
    }
  }

  private cleanupOrphanImageFiles(): void {
    if (!existsSync(this.imagesDir)) return
    const activeIds = new Set(this.items.map((i) => `${i.id}.png`))
    try {
      for (const name of readdirSync(this.imagesDir)) {
        if (!activeIds.has(name)) {
          rmSync(path.join(this.imagesDir, name), { force: true })
        }
      }
    } catch {
      // Ignore cleanup error
    }
  }

  public schedulePersist(): void {
    if (this.persistTimer) clearTimeout(this.persistTimer)
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      this.flushToDisk()
    }, 600)
  }

  public flushToDisk(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    try {
      mkdirSync(this.storeDir, { recursive: true })
      const payload: PersistedClipboardData = {
        version: 1,
        config: this.config,
        items: this.items
      }
      const tmpPath = `${this.dataFile}.tmp-${process.pid}-${Date.now()}`
      writeFileSync(tmpPath, JSON.stringify(payload), 'utf-8')
      renameSync(tmpPath, this.dataFile)
    } catch {
      // Ignore persistence write error
    }
  }
}
