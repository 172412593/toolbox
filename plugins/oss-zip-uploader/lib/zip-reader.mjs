import { createReadStream, createWriteStream, existsSync, readdirSync, statSync } from 'node:fs'
import { open } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import zlib from 'node:zlib'

const inflateRawAsync = promisify(zlib.inflateRaw)

const EOCD_SIG = 0x06054b50
const ZIP64_LOCATOR_SIG = 0x07064b50
const ZIP64_EOCD_SIG = 0x06064b50
const CENTRAL_DIR_SIG = 0x02014b50
const LOCAL_HEADER_SIG = 0x04034b50

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.ts': 'text/typescript; charset=utf-8',
  '.tsx': 'text/typescript; charset=utf-8',
  '.jsx': 'text/jsx; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.jfif': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.heic': 'image/heic',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
  '.mkv': 'video/x-matroska',
  '.flv': 'video/x-flv',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.opus': 'audio/opus',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tar': 'application/x-tar',
  '.7z': 'application/x-7z-compressed',
  '.rar': 'application/vnd.rar',
  '.wasm': 'application/wasm',
  '.apk': 'application/vnd.android.package-archive',
  '.ipa': 'application/octet-stream',
  '.dmg': 'application/x-apple-diskimage',
  '.exe': 'application/vnd.microsoft.portable-executable',
  '.lottie': 'application/zip',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json'
}

export function lookupMime(filePath) {
  const ext = path.posix.extname(String(filePath || '').replace(/\\/g, '/')).toLowerCase()
  return MIME_MAP[ext] || 'application/octet-stream'
}

// CRC32 table for verifying Info-ZIP Unicode Path extra fields (0x7075)
const CRC_TABLE = new Uint32Array(256)
for (let i = 0; i < 256; i += 1) {
  let c = i
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  CRC_TABLE[i] = c >>> 0
}

function calcCrc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true })
let gb18030Decoder = null
try {
  gb18030Decoder = new TextDecoder('gb18030')
} catch {
  try {
    gb18030Decoder = new TextDecoder('gbk')
  } catch {
    gb18030Decoder = null
  }
}

export function isValidUtf8(buf) {
  try {
    utf8FatalDecoder.decode(buf)
    return true
  } catch {
    return false
  }
}

function extractUnicodeExtraPath(extraBuf, rawNameBuf) {
  if (!extraBuf || extraBuf.length < 9) return null
  let pos = 0
  while (pos + 4 <= extraBuf.length) {
    const headerId = extraBuf.readUInt16LE(pos)
    const dataSize = extraBuf.readUInt16LE(pos + 2)
    const dataStart = pos + 4
    const dataEnd = dataStart + dataSize
    if (dataEnd > extraBuf.length) break
    if (headerId === 0x7075 && dataSize >= 5) {
      const version = extraBuf[dataStart]
      if (version === 1) {
        const expectedCrc = extraBuf.readUInt32LE(dataStart + 1)
        if (expectedCrc === calcCrc32(rawNameBuf)) {
          return extraBuf.subarray(dataStart + 5, dataEnd).toString('utf8')
        }
      }
    }
    pos = dataEnd
  }
  return null
}

/**
 * Decodes ZIP entry filenames safely:
 * - Honors Info-ZIP Unicode Path extra field (0x7075)
 * - Respects ZIP UTF-8 general purpose bit flag (bit 11 = 0x800)
 * - Falls back to strict UTF-8 validation, then GB18030 (Windows Chinese Explorer ZIPs)
 */
export function decodeZipFileName(fileNameBuf, generalPurposeBitFlag, extraBuf = null) {
  if (!Buffer.isBuffer(fileNameBuf)) {
    return String(fileNameBuf || '')
  }
  const isUtf8Flag = (generalPurposeBitFlag & 0x800) !== 0
  if (isUtf8Flag) {
    return fileNameBuf.toString('utf8')
  }
  const unicodeExtra = extractUnicodeExtraPath(extraBuf, fileNameBuf)
  if (unicodeExtra) return unicodeExtra
  if (isValidUtf8(fileNameBuf)) {
    return fileNameBuf.toString('utf8')
  }
  if (gb18030Decoder) {
    return gb18030Decoder.decode(fileNameBuf)
  }
  return fileNameBuf.toString('utf8')
}

export function sanitizeRelativePath(rawPath) {
  const normalized = String(rawPath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+/g, '/')

  const segments = normalized
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s !== '' && s !== '.')

  if (segments.some((s) => s === '..')) {
    return null
  }
  return segments.join('/')
}

export function isSystemJunkPath(cleanPath) {
  if (!cleanPath) return true
  const segments = cleanPath.split('/')
  const baseName = segments[segments.length - 1]
  if (segments.some((seg) => seg === '__MACOSX')) return true
  if (baseName === '.DS_Store' || baseName === 'Thumbs.db' || baseName === 'desktop.ini') {
    return true
  }
  if (baseName.startsWith('._')) return true
  return false
}

export function detectCommonRootFolder(entries) {
  const realFiles = entries.filter((e) => !e.isJunk)
  if (realFiles.length === 0) return ''

  let root = null
  for (const item of realFiles) {
    const slashIdx = item.path.indexOf('/')
    if (slashIdx <= 0) return ''
    const candidate = item.path.slice(0, slashIdx)
    if (root === null) {
      root = candidate
    } else if (root !== candidate) {
      return ''
    }
  }
  return root || ''
}

export function computeRelativePath(entryPath, { stripRootFolder = '', flatten = false } = {}) {
  let rel = entryPath
  if (stripRootFolder) {
    const prefix = `${stripRootFolder}/`
    if (rel.startsWith(prefix)) {
      rel = rel.slice(prefix.length)
    }
  }
  if (flatten) {
    rel = path.posix.basename(rel)
  }
  return rel
}

export function normalizeFolderPrefix(prefix) {
  return String(prefix || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/+/g, '/')
}

function parseZip64Extra(extraBuf, needUncomp, needComp, needOffset) {
  const out = {}
  let pos = 0
  while (pos + 4 <= extraBuf.length) {
    const headerId = extraBuf.readUInt16LE(pos)
    const dataSize = extraBuf.readUInt16LE(pos + 2)
    const dataStart = pos + 4
    const dataEnd = dataStart + dataSize
    if (dataEnd > extraBuf.length) break
    if (headerId === 0x0001) {
      let cur = dataStart
      if (needUncomp && cur + 8 <= dataEnd) {
        out.uncompressedSize = Number(extraBuf.readBigUInt64LE(cur))
        cur += 8
      }
      if (needComp && cur + 8 <= dataEnd) {
        out.compressedSize = Number(extraBuf.readBigUInt64LE(cur))
        cur += 8
      }
      if (needOffset && cur + 8 <= dataEnd) {
        out.localHeaderOffset = Number(extraBuf.readBigUInt64LE(cur))
      }
      return out
    }
    pos = dataEnd
  }
  return out
}

/**
 * Parses a ZIP archive's Central Directory without extracting contents to disk.
 * Supports standard ZIP and ZIP64, STORE & DEFLATE, UTF-8 & GB18030 filenames.
 */
export async function inspectZipFile(zipPath) {
  if (!zipPath || !existsSync(zipPath)) {
    throw new Error('找不到指定的 ZIP 文件，请重新选择')
  }

  const stat = statSync(zipPath)
  if (!stat.isFile()) {
    throw new Error('所选路径不是文件')
  }
  const fileSize = stat.size
  if (fileSize < 22) {
    throw new Error('无效的 ZIP 文件（文件体积过小）')
  }

  const fh = await open(zipPath, 'r')
  try {
    // 1. Read tail to locate End of Central Directory (EOCD)
    const tailLen = Math.min(fileSize, 65557)
    const tailStart = fileSize - tailLen
    const tailBuf = Buffer.allocUnsafe(tailLen)
    await fh.read(tailBuf, 0, tailLen, tailStart)

    let eocdPos = -1
    for (let i = tailLen - 22; i >= 0; i -= 1) {
      if (tailBuf.readUInt32LE(i) === EOCD_SIG) {
        const commentLen = tailBuf.readUInt16LE(i + 20)
        if (i + 22 + commentLen === tailLen) {
          eocdPos = i
          break
        }
      }
    }
    if (eocdPos === -1) {
      throw new Error('无法解析 ZIP 文件：未找到 Central Directory 结束标记（文件可能已损坏或非标准 ZIP）')
    }

    let entryCount = tailBuf.readUInt16LE(eocdPos + 10)
    let cdSize = tailBuf.readUInt32LE(eocdPos + 12)
    let cdOffset = tailBuf.readUInt32LE(eocdPos + 16)

    // 2. Check for ZIP64 EOCD Locator immediately before EOCD
    const eocdAbsOffset = tailStart + eocdPos
    if (
      (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) &&
      eocdAbsOffset >= 20
    ) {
      const locBuf = Buffer.allocUnsafe(20)
      await fh.read(locBuf, 0, 20, eocdAbsOffset - 20)
      if (locBuf.readUInt32LE(0) === ZIP64_LOCATOR_SIG) {
        const z64Offset = Number(locBuf.readBigUInt64LE(8))
        const z64Buf = Buffer.allocUnsafe(56)
        await fh.read(z64Buf, 0, 56, z64Offset)
        if (z64Buf.readUInt32LE(0) === ZIP64_EOCD_SIG) {
          entryCount = Number(z64Buf.readBigUInt64LE(32))
          cdSize = Number(z64Buf.readBigUInt64LE(40))
          cdOffset = Number(z64Buf.readBigUInt64LE(48))
        }
      }
    }

    if (cdOffset + cdSize > fileSize) {
      throw new Error('ZIP 目录索引越界，压缩包可能未下载完整或已损坏')
    }

    // 3. Read and parse Central Directory entries
    const cdBuf = Buffer.allocUnsafe(cdSize)
    await fh.read(cdBuf, 0, cdSize, cdOffset)

    const files = []
    let junkCount = 0
    let skippedUnsafeCount = 0
    let totalUncompressedSize = 0
    let pos = 0
    let idx = 0

    while (pos + 46 <= cdBuf.length) {
      if (cdBuf.readUInt32LE(pos) !== CENTRAL_DIR_SIG) break

      const flags = cdBuf.readUInt16LE(pos + 8)
      const compressionMethod = cdBuf.readUInt16LE(pos + 10)
      let compressedSize = cdBuf.readUInt32LE(pos + 20)
      let uncompressedSize = cdBuf.readUInt32LE(pos + 24)
      const fileNameLen = cdBuf.readUInt16LE(pos + 28)
      const extraLen = cdBuf.readUInt16LE(pos + 30)
      const commentLen = cdBuf.readUInt16LE(pos + 32)
      let localHeaderOffset = cdBuf.readUInt32LE(pos + 42)

      const nameStart = pos + 46
      const extraStart = nameStart + fileNameLen
      const nextPos = extraStart + extraLen + commentLen
      if (nextPos > cdBuf.length) break

      const nameBuf = cdBuf.subarray(nameStart, extraStart)
      const extraBuf = cdBuf.subarray(extraStart, extraStart + extraLen)
      pos = nextPos

      if (
        uncompressedSize === 0xffffffff ||
        compressedSize === 0xffffffff ||
        localHeaderOffset === 0xffffffff
      ) {
        const z64 = parseZip64Extra(
          extraBuf,
          uncompressedSize === 0xffffffff,
          compressedSize === 0xffffffff,
          localHeaderOffset === 0xffffffff
        )
        if (z64.uncompressedSize !== undefined) uncompressedSize = z64.uncompressedSize
        if (z64.compressedSize !== undefined) compressedSize = z64.compressedSize
        if (z64.localHeaderOffset !== undefined) localHeaderOffset = z64.localHeaderOffset
      }

      const decoded = decodeZipFileName(nameBuf, flags, extraBuf)
      if (decoded.endsWith('/') || decoded.endsWith('\\')) {
        continue
      }

      const safePath = sanitizeRelativePath(decoded)
      if (!safePath) {
        skippedUnsafeCount += 1
        continue
      }

      const isJunk = isSystemJunkPath(safePath)
      if (isJunk) {
        junkCount += 1
      } else {
        totalUncompressedSize += uncompressedSize || 0
      }

      const encrypted = (flags & 0x1) !== 0
      const contentType = lookupMime(safePath)

      files.push({
        id: idx,
        path: safePath,
        name: path.posix.basename(safePath),
        size: uncompressedSize || 0,
        compressedSize: compressedSize || 0,
        contentType,
        isJunk,
        encrypted,
        compressionMethod,
        localHeaderOffset
      })
      idx += 1
    }

    const commonRootFolder = detectCommonRootFolder(files)
    return {
      sourceType: 'zip',
      zipPath,
      zipName: path.basename(zipPath),
      zipSize: fileSize,
      files,
      totalFiles: files.filter((f) => !f.isJunk).length,
      allEntryCount: files.length,
      junkCount,
      skippedUnsafeCount,
      totalUncompressedSize,
      commonRootFolder
    }
  } finally {
    await fh.close()
  }
}

/**
 * Inspects one or more local files / directories so users can also drag folders or raw files directly.
 */
export function inspectLocalPaths(inputPaths) {
  const paths = (Array.isArray(inputPaths) ? inputPaths : [inputPaths])
    .map((p) => String(p || '').trim())
    .filter(Boolean)

  if (paths.length === 0) {
    throw new Error('请选择要上传的文件或 ZIP 压缩包')
  }

  const files = []
  let junkCount = 0
  let totalUncompressedSize = 0
  let idx = 0

  const walk = (absPath, relPrefix) => {
    const st = statSync(absPath)
    if (st.isDirectory()) {
      const dirName = path.basename(absPath)
      const nextPrefix = relPrefix ? `${relPrefix}/${dirName}` : dirName
      for (const child of readdirSync(absPath)) {
        walk(path.join(absPath, child), nextPrefix)
      }
      return
    }
    if (!st.isFile()) return
    const fileName = path.basename(absPath)
    const rel = relPrefix ? `${relPrefix}/${fileName}` : fileName
    const safePath = sanitizeRelativePath(rel)
    if (!safePath) return
    const isJunk = isSystemJunkPath(safePath)
    if (isJunk) {
      junkCount += 1
    } else {
      totalUncompressedSize += st.size || 0
    }
    files.push({
      id: idx,
      path: safePath,
      name: fileName,
      size: st.size || 0,
      compressedSize: st.size || 0,
      contentType: lookupMime(safePath),
      isJunk,
      diskPath: absPath
    })
    idx += 1
  }

  for (const p of paths) {
    if (!existsSync(p)) {
      throw new Error(`找不到本地路径: ${p}`)
    }
    walk(p, '')
  }

  const commonRootFolder = detectCommonRootFolder(files)
  const displayName =
    paths.length === 1 ? path.basename(paths[0]) : `${path.basename(paths[0])} 等 ${paths.length} 项`

  return {
    sourceType: 'files',
    sourcePaths: paths,
    zipPath: paths[0],
    zipName: displayName,
    zipSize: totalUncompressedSize,
    files,
    totalFiles: files.filter((f) => !f.isJunk).length,
    allEntryCount: files.length,
    junkCount,
    skippedUnsafeCount: 0,
    totalUncompressedSize,
    commonRootFolder
  }
}

async function resolveEntryDataStart(fh, entry) {
  const lhBuf = Buffer.allocUnsafe(30)
  await fh.read(lhBuf, 0, 30, entry.localHeaderOffset)
  if (lhBuf.readUInt32LE(0) !== LOCAL_HEADER_SIG) {
    throw new Error(`ZIP 文件条目头损坏: ${entry.path}`)
  }
  const localNameLen = lhBuf.readUInt16LE(26)
  const localExtraLen = lhBuf.readUInt16LE(28)
  return entry.localHeaderOffset + 30 + localNameLen + localExtraLen
}

/**
 * Reads a single ZIP entry into a Buffer (for files <= 15MB or Dry Run integrity check).
 */
export async function readZipEntryBuffer(zipPath, entry) {
  if (entry.encrypted) {
    throw new Error(`暂不支持加密 ZIP 条目（请先取消密码保护）: ${entry.name}`)
  }
  if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
    throw new Error(`不支持的 ZIP 压缩算法 (${entry.compressionMethod}): ${entry.name}`)
  }
  if (entry.compressedSize === 0 && entry.size === 0) {
    return Buffer.alloc(0)
  }

  const fh = await open(zipPath, 'r')
  try {
    const dataStart = await resolveEntryDataStart(fh, entry)
    const rawBuf = Buffer.allocUnsafe(entry.compressedSize)
    let offset = 0
    while (offset < entry.compressedSize) {
      const { bytesRead } = await fh.read(
        rawBuf,
        offset,
        entry.compressedSize - offset,
        dataStart + offset
      )
      if (bytesRead <= 0) break
      offset += bytesRead
    }
    const slice = offset === entry.compressedSize ? rawBuf : rawBuf.subarray(0, offset)
    if (entry.compressionMethod === 0) {
      return slice
    }
    return await inflateRawAsync(slice)
  } finally {
    await fh.close()
  }
}

/**
 * Streams a large ZIP entry directly to a temporary file without buffering it in RAM.
 */
export async function extractZipEntryToFile(zipPath, entry, destPath) {
  if (entry.encrypted) {
    throw new Error(`暂不支持加密 ZIP 条目: ${entry.name}`)
  }
  if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
    throw new Error(`不支持的 ZIP 压缩算法 (${entry.compressionMethod}): ${entry.name}`)
  }

  const fh = await open(zipPath, 'r')
  let dataStart
  try {
    dataStart = await resolveEntryDataStart(fh, entry)
  } finally {
    await fh.close()
  }

  if (entry.compressedSize === 0) {
    await pipeline(
      (async function* () {})(),
      createWriteStream(destPath)
    )
    return destPath
  }

  const readStream = createReadStream(zipPath, {
    start: dataStart,
    end: dataStart + entry.compressedSize - 1
  })
  const writeStream = createWriteStream(destPath)

  if (entry.compressionMethod === 0) {
    await pipeline(readStream, writeStream)
  } else {
    await pipeline(readStream, zlib.createInflateRaw(), writeStream)
  }
  return destPath
}
