import crypto from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import type { PetCustomModelEntry } from '../../shared/types'

/** Maximum allowed size for an imported custom desktop pet .glb file (100 MiB). */
export const MAX_PET_GLB_BYTES = 100 * 1024 * 1024

const GLB_HEADER_BYTES = 12
const GLB_MAGIC_UINT32 = 0x46546c67 // 'glTF' in little-endian
const GLB_SUPPORTED_VERSION = 2
const INDEX_FILE_NAME = 'models.json'
const SAFE_ID_RE = /^[a-z0-9][a-z0-9_-]{3,47}$/

export type GlbValidationResult = { ok: true } | { ok: false; error: string }

export type PetModelImportOutcome =
  | { ok: true; entry: PetCustomModelEntry; deduplicated: boolean }
  | { ok: false; error: string }

interface StoredModelRecord {
  id: string
  name: string
  fileName: string
  sizeBytes: number
  sha256: string
  addedAt: string
}

/**
 * Validates that a binary buffer is a structurally sane glTF 2.0 Binary (.glb) container.
 */
export function validateGlbBuffer(
  bytes: Uint8Array,
  maxBytes: number = MAX_PET_GLB_BYTES
): GlbValidationResult {
  if (!bytes || bytes.byteLength < GLB_HEADER_BYTES) {
    return { ok: false, error: '文件为空或长度不足，不是有效的 .glb 模型文件' }
  }
  if (bytes.byteLength > maxBytes) {
    const maxMb = Math.max(1, Math.round(maxBytes / (1024 * 1024)))
    return { ok: false, error: `模型文件过大，单文件上限为 ${maxMb} MB` }
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const magic = view.getUint32(0, true)
  if (magic !== GLB_MAGIC_UINT32) {
    return { ok: false, error: '文件头不匹配，请上传标准的二进制 .glb (glTF 2.0) 模型文件' }
  }

  const version = view.getUint32(4, true)
  if (version !== GLB_SUPPORTED_VERSION) {
    return { ok: false, error: `不支持的 GLB 版本 (v${version})，仅支持 glTF 2.0 (.glb)` }
  }

  const declaredLength = view.getUint32(8, true)
  if (declaredLength < GLB_HEADER_BYTES || declaredLength > bytes.byteLength) {
    return { ok: false, error: 'GLB 文件内容不完整或已截断，请重新导出后上传' }
  }

  return { ok: true }
}

function sanitizeDisplayName(rawFileName: string): string {
  const base = path.basename(String(rawFileName || '').replace(/\\/g, '/'))
  const noExt = base.replace(/\.glb$/i, '')
  const cleaned = noExt
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64)
  return cleaned || '自定义模型'
}

/**
 * Repository managing cached user-uploaded `.glb` desktop pet models on disk.
 * Owns validation, content-addressed deduplication (SHA-256), atomic metadata persistence,
 * and self-healing against externally deleted model files.
 */
export class PetModelRepository {
  private readonly baseDir: string
  private readonly indexPath: string

  constructor(baseDir: string) {
    this.baseDir = path.resolve(baseDir)
    this.indexPath = path.join(this.baseDir, INDEX_FILE_NAME)
  }

  public getBaseDir(): string {
    return this.baseDir
  }

  public list(): PetCustomModelEntry[] {
    return this.readAliveRecords().map((rec) => this.toPublicEntry(rec))
  }

  public resolveById(id: string | null | undefined): PetCustomModelEntry | null {
    if (!id || !SAFE_ID_RE.test(id)) return null
    return this.list().find((item) => item.id === id) ?? null
  }

  public importFromPath(srcPath: string, displayName?: string): PetModelImportOutcome {
    const trimmed = String(srcPath || '').trim()
    if (!trimmed || !existsSync(trimmed)) {
      return { ok: false, error: '找不到指定的 .glb 文件' }
    }
    try {
      const st = statSync(trimmed)
      if (!st.isFile()) {
        return { ok: false, error: '所选路径不是有效文件' }
      }
      if (st.size > MAX_PET_GLB_BYTES) {
        const maxMb = Math.round(MAX_PET_GLB_BYTES / (1024 * 1024))
        return { ok: false, error: `模型文件过大，单文件上限为 ${maxMb} MB` }
      }
      const bytes = readFileSync(trimmed)
      return this.importFromBuffer(bytes, displayName || path.basename(trimmed))
    } catch (err) {
      return {
        ok: false,
        error: `读取模型文件失败：${err instanceof Error ? err.message : String(err)}`
      }
    }
  }

  public importFromBuffer(
    rawBytes: Uint8Array,
    originalFileName: string
  ): PetModelImportOutcome {
    const bytes = rawBytes instanceof Buffer ? rawBytes : Buffer.from(rawBytes)
    const valid = validateGlbBuffer(bytes)
    if (!valid.ok) {
      return valid
    }

    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex')
    const current = this.readAliveRecords()

    const existing = current.find((item) => item.sha256 === sha256)
    if (existing) {
      return {
        ok: true,
        entry: this.toPublicEntry(existing),
        deduplicated: true
      }
    }

    mkdirSync(this.baseDir, { recursive: true })
    const id = `glb_${sha256.slice(0, 12)}`
    const fileName = `${id}.glb`
    const destPath = this.resolveManagedFilePath(fileName)
    if (!destPath) {
      return { ok: false, error: '无法生成安全的缓存文件路径' }
    }

    const tmpFile = `${destPath}.tmp.${process.pid}.${Date.now()}`
    try {
      writeFileSync(tmpFile, bytes)
      renameSync(tmpFile, destPath)
    } catch (err) {
      this.safeUnlink(tmpFile)
      return {
        ok: false,
        error: `缓存模型文件失败：${err instanceof Error ? err.message : String(err)}`
      }
    }

    const record: StoredModelRecord = {
      id,
      name: sanitizeDisplayName(originalFileName),
      fileName,
      sizeBytes: bytes.byteLength,
      sha256,
      addedAt: new Date().toISOString()
    }

    const next = [record, ...current.filter((item) => item.id !== id)]
    this.writeIndex(next)

    return {
      ok: true,
      entry: this.toPublicEntry(record),
      deduplicated: false
    }
  }

  public delete(id: string): boolean {
    if (!id || !SAFE_ID_RE.test(id)) return false
    const current = this.readIndex()
    const target = current.find((item) => item.id === id)
    if (!target) return false

    const next = current.filter((item) => item.id !== id)
    this.writeIndex(next)

    const absPath = this.resolveManagedFilePath(target.fileName)
    if (absPath) {
      this.safeUnlink(absPath)
    }
    return true
  }

  private resolveManagedFilePath(fileName: string): string | null {
    const clean = path.basename(String(fileName || ''))
    if (!clean || !clean.toLowerCase().endsWith('.glb')) return null
    const resolved = path.resolve(this.baseDir, clean)
    const normalizedBase = this.baseDir + path.sep
    if (!resolved.startsWith(normalizedBase)) return null
    return resolved
  }

  private toPublicEntry(rec: StoredModelRecord): PetCustomModelEntry {
    return {
      id: rec.id,
      name: rec.name,
      fileName: rec.fileName,
      filePath: path.join(this.baseDir, rec.fileName),
      sizeBytes: rec.sizeBytes,
      sha256: rec.sha256,
      addedAt: rec.addedAt
    }
  }

  private readAliveRecords(): StoredModelRecord[] {
    const records = this.readIndex()
    const alive: StoredModelRecord[] = []
    let mutated = false
    for (const rec of records) {
      if (!SAFE_ID_RE.test(rec.id)) {
        mutated = true
        continue
      }
      const absPath = this.resolveManagedFilePath(rec.fileName)
      if (!absPath || !existsSync(absPath)) {
        mutated = true
        continue
      }
      alive.push(rec)
    }
    if (mutated) {
      this.writeIndex(alive)
    }
    return alive
  }

  private readIndex(): StoredModelRecord[] {
    if (!existsSync(this.indexPath)) return []
    try {
      const parsed = JSON.parse(readFileSync(this.indexPath, 'utf-8')) as unknown
      if (!Array.isArray(parsed)) return []
      const out: StoredModelRecord[] = []
      const seen = new Set<string>()
      for (const raw of parsed) {
        if (!raw || typeof raw !== 'object') continue
        const item = raw as Partial<StoredModelRecord>
        if (
          typeof item.id !== 'string' ||
          !SAFE_ID_RE.test(item.id) ||
          seen.has(item.id) ||
          typeof item.fileName !== 'string' ||
          !item.fileName.toLowerCase().endsWith('.glb')
        ) {
          continue
        }
        seen.add(item.id)
        out.push({
          id: item.id,
          name: sanitizeDisplayName(typeof item.name === 'string' ? item.name : item.id),
          fileName: path.basename(item.fileName),
          sizeBytes:
            typeof item.sizeBytes === 'number' && Number.isFinite(item.sizeBytes)
              ? Math.max(0, Math.round(item.sizeBytes))
              : 0,
          sha256: typeof item.sha256 === 'string' ? item.sha256 : '',
          addedAt:
            typeof item.addedAt === 'string' && item.addedAt
              ? item.addedAt
              : new Date().toISOString()
        })
      }
      return out
    } catch {
      return []
    }
  }

  private writeIndex(records: StoredModelRecord[]): void {
    try {
      mkdirSync(this.baseDir, { recursive: true })
      const tmp = `${this.indexPath}.tmp.${process.pid}.${Date.now()}`
      writeFileSync(tmp, JSON.stringify(records, null, 2), 'utf-8')
      renameSync(tmp, this.indexPath)
    } catch {
      // Ignore disk write failure on read-only volumes
    }
  }

  private safeUnlink(targetPath: string): void {
    try {
      if (existsSync(targetPath)) {
        unlinkSync(targetPath)
      }
    } catch {
      // Ignore unlink failure
    }
  }
}
