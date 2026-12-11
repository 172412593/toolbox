import { app, ClipboardItem, clipboard, nativeImage } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type {
  ClipboardConfig,
  ClipboardFileRef,
  ClipboardHistoryEntry,
  ClipboardItemKind,
  ClipboardSnapshot
} from '@shared/types'
import {
  ClipboardMemoryStore,
  getImageMimeByPath,
  isImageFilePath,
  parseWindowsDropFilesBuffer,
  parseWindowsFileNameWBuffer,
  sha256Hex
} from './clipboard-store'
import { platformEventBus } from './event-bus'

const POLL_INTERVAL_MS = 500
const WIN_CF_HDROP_MIME = 'electron application/osclipboard;format="CF_HDROP"'
const WIN_FILENAMEW_MIME = 'electron application/osclipboard;format="FileNameW"'
const MAC_FILE_URL_MIME = 'electron application/osclipboard;format="public.file-url"'

let store: ClipboardMemoryStore | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null
let changeListener: ((snapshot: ClipboardSnapshot) => void) | null = null
let lastObservedKey = ''
let lastObservedText = ''
let pollingBusy = false

function ensureStore(): ClipboardMemoryStore {
  if (!store) {
    const dir = path.join(app.getPath('userData'), 'clipboard-history')
    store = new ClipboardMemoryStore(dir)
    store.loadFromDisk()
  }
  return store
}

function emitChange(): void {
  if (!changeListener) return
  changeListener(ensureStore().getSnapshot())
}

async function readBlobAsBuffer(item: Electron.ClipboardItem, mimeType: string): Promise<Buffer | null> {
  try {
    const payload = await item.getType(mimeType)
    if (payload instanceof Blob) {
      const ab = await payload.arrayBuffer()
      return Buffer.from(ab)
    }
  } catch {
    // Ignore unsupported or unavailable format
  }
  return null
}

async function shouldSkipPrivacyClipboard(items: Electron.ClipboardItem[]): Promise<boolean> {
  for (const item of items) {
    for (const fmt of item.types) {
      const lower = fmt.toLowerCase()
      if (
        lower.includes('excludeclipboardcontentfrommonitorprocessing') ||
        lower.includes('clipboard viewer ignore')
      ) {
        return true
      }
      if (lower.includes('canincludeinclipboardhistory')) {
        const buf = await readBlobAsBuffer(item, fmt)
        if (buf && buf.length > 0 && buf[0] === 0) return true
      }
    }
  }
  return false
}

async function readClipboardFilePaths(items: Electron.ClipboardItem[]): Promise<string[]> {
  // 1. Check standard text/uri-list (cross-platform file URI list)
  for (const item of items) {
    if (item.types.includes('text/uri-list')) {
      const buf = await readBlobAsBuffer(item, 'text/uri-list')
      if (buf) {
        const paths = buf
          .toString('utf-8')
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.startsWith('file://'))
          .map((uri) => {
            try {
              let p = decodeURIComponent(new URL(uri).pathname)
              if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(p)) {
                p = p.slice(1).replace(/\//g, '\\')
              }
              return p
            } catch {
              return ''
            }
          })
          .filter(Boolean)
        if (paths.length > 0) return paths
      }
    }
  }

  // 2. Windows native CF_HDROP / FileNameW via Electron 45 osclipboard format
  if (process.platform === 'win32') {
    for (const item of items) {
      const dropType = item.types.find((t) => t.toLowerCase().includes('cf_hdrop'))
      if (dropType) {
        const buf = await readBlobAsBuffer(item, dropType)
        if (buf) {
          const parsed = parseWindowsDropFilesBuffer(buf)
          if (parsed.length > 0) return parsed
        }
      }
      const fileNameType = item.types.find((t) => t.toLowerCase().includes('filenamew'))
      if (fileNameType) {
        const buf = await readBlobAsBuffer(item, fileNameType)
        if (buf) {
          const parsed = parseWindowsFileNameWBuffer(buf)
          if (parsed.length > 0) return parsed
        }
      }
    }

    // Fallback: explicit clipboard.has() probe when raw OS formats aren't enumerated in item.types
    try {
      if (await clipboard.has(WIN_CF_HDROP_MIME)) {
        for (const item of items) {
          const buf = await readBlobAsBuffer(item, WIN_CF_HDROP_MIME)
          if (buf) {
            const parsed = parseWindowsDropFilesBuffer(buf)
            if (parsed.length > 0) return parsed
          }
        }
      }
      if (await clipboard.has(WIN_FILENAMEW_MIME)) {
        for (const item of items) {
          const buf = await readBlobAsBuffer(item, WIN_FILENAMEW_MIME)
          if (buf) {
            const parsed = parseWindowsFileNameWBuffer(buf)
            if (parsed.length > 0) return parsed
          }
        }
      }
    } catch {
      // Ignore probe failure
    }
  }

  // 3. macOS public.file-url
  if (process.platform === 'darwin') {
    for (const item of items) {
      const macType = item.types.find((t) => t.toLowerCase().includes('public.file-url'))
      const target = macType || ((await clipboard.has(MAC_FILE_URL_MIME)) ? MAC_FILE_URL_MIME : null)
      if (target) {
        const buf = await readBlobAsBuffer(item, target)
        if (buf) {
          const rawUrl = buf.toString('utf-8').trim()
          if (rawUrl.startsWith('file://')) {
            try {
              return [decodeURIComponent(new URL(rawUrl).pathname)]
            } catch {
              // Ignore malformed URI
            }
          }
        }
      }
    }
  }

  return []
}

function writeFilesToWindowsClipboard(filePaths: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    const payloadB64 = Buffer.from(JSON.stringify(filePaths), 'utf-8').toString('base64')
    const psScript = [
      'Add-Type -AssemblyName System.Windows.Forms;',
      `$json = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payloadB64}'));`,
      '$paths = ConvertFrom-Json $json;',
      '$col = New-Object System.Collections.Specialized.StringCollection;',
      'foreach ($p in $paths) { if (Test-Path -LiteralPath $p) { [void]$col.Add([string]$p) } }',
      'if ($col.Count -gt 0) { [System.Windows.Forms.Clipboard]::SetFileDropList($col); Write-Output "OK" }'
    ].join(' ')

    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', psScript],
      { windowsHide: true, timeout: 6000 },
      (err, stdout) => {
        resolve(!err && String(stdout || '').includes('OK'))
      }
    )
  })
}

async function pollClipboardOnce(): Promise<void> {
  if (pollingBusy) return
  const s = ensureStore()
  const cfg = s.getConfig()
  if (!cfg.enabled || cfg.paused) return

  pollingBusy = true
  try {
    const items = await clipboard.read()
    if (items.length === 0) return
    if (await shouldSkipPrivacyClipboard(items)) return

    // 1. Check copied files (URI list / CF_HDROP / FileNameW)
    const filePaths = await readClipboardFilePaths(items)
    if (filePaths.length > 0) {
      const filesKey = `files:${filePaths.join('\n')}`
      if (filesKey === lastObservedKey) return

      const refs: ClipboardFileRef[] = []
      const snapshots = new Map<string, Buffer>()
      const maxSnapBytes = cfg.maxSnapshotFileMB * 1024 * 1024
      let totalSnapBytes = 0

      for (const fp of filePaths) {
        try {
          const st = statSync(fp)
          const isDirectory = st.isDirectory()
          const sizeBytes = isDirectory ? 0 : st.size
          refs.push({
            path: fp,
            name: path.basename(fp) || fp,
            sizeBytes,
            isDirectory,
            exists: true
          })

          if (
            cfg.snapshotSmallFiles &&
            !isDirectory &&
            sizeBytes > 0 &&
            sizeBytes <= maxSnapBytes &&
            totalSnapBytes + sizeBytes <= maxSnapBytes
          ) {
            try {
              const buf = readFileSync(fp)
              snapshots.set(fp, buf)
              totalSnapBytes += buf.byteLength
            } catch {
              // Keep path reference even if file is locked/unreadable
            }
          }
        } catch {
          refs.push({
            path: fp,
            name: path.basename(fp) || fp,
            sizeBytes: 0,
            isDirectory: false,
            exists: false
          })
        }
      }

      lastObservedKey = filesKey
      lastObservedText = ''
      if (refs.length > 0) {
        // Generate thumbnail immediately if copied files include an image (e.g. WeChat / Explorer image copy)
        let thumbnailDataUrl: string | undefined
        let imageWidth: number | undefined
        let imageHeight: number | undefined
        const firstImageRef = refs.find((r) => !r.isDirectory && isImageFilePath(r.path))
        if (firstImageRef) {
          try {
            const snapBuf = snapshots.get(firstImageRef.path)
            const img = snapBuf
              ? nativeImage.createFromBuffer(snapBuf)
              : existsSync(firstImageRef.path)
                ? nativeImage.createFromPath(firstImageRef.path)
                : null
            if (img && !img.isEmpty()) {
              const size = img.getSize()
              imageWidth = size.width
              imageHeight = size.height
              const thumb = size.width > 260 ? img.resize({ width: 260, quality: 'good' }) : img
              thumbnailDataUrl = thumb.toDataURL()
            }
          } catch {
            // Keep file entry even if thumbnail decode fails
          }
        }
        const added = s.addFiles({
          files: refs,
          snapshots,
          thumbnailDataUrl,
          imageWidth,
          imageHeight
        })
        if (added) {
          emitChange()
          platformEventBus.emit('clipboard:captured', {
            id: added.id,
            kind: added.kind,
            preview: added.preview,
            filePaths: refs.map((r) => r.path)
          })
        }
      }
      return
    }

    // 2. Check copied image / screenshot
    for (const item of items) {
      const imgType = item.types.find((t) => t.toLowerCase().startsWith('image/'))
      if (!imgType) continue
      const rawBuf = await readBlobAsBuffer(item, imgType)
      if (!rawBuf || rawBuf.byteLength === 0) continue

      const img = nativeImage.createFromBuffer(rawBuf)
      if (img.isEmpty()) continue
      const pngBuffer = imgType.toLowerCase() === 'image/png' ? rawBuf : img.toPNG()
      if (pngBuffer.byteLength === 0) continue

      const imgKey = `img:${sha256Hex(pngBuffer)}`
      if (imgKey === lastObservedKey) return

      const size = img.getSize()
      const thumbImg = size.width > 260 ? img.resize({ width: 260, quality: 'good' }) : img
      const thumbnailDataUrl = thumbImg.toDataURL()

      lastObservedKey = imgKey
      lastObservedText = ''
      const added = s.addImage({
        pngBuffer,
        thumbnailDataUrl,
        width: size.width,
        height: size.height
      })
      if (added) {
        emitChange()
        platformEventBus.emit('clipboard:captured', {
          id: added.id,
          kind: added.kind,
          preview: added.preview
        })
      }
      return
    }

    // 3. Check copied text
    const text = await clipboard.readText()
    if (text && text.trim()) {
      if (text === lastObservedText) return
      lastObservedText = text
      lastObservedKey = `txt:${text.length}:${text.slice(0, 64)}`
      const added = s.addText({ text })
      if (added) {
        emitChange()
        platformEventBus.emit('clipboard:captured', {
          id: added.id,
          kind: added.kind,
          text: added.text,
          preview: added.preview
        })
      }
    }
  } catch {
    // Ignore transient OS clipboard lock errors
  } finally {
    pollingBusy = false
  }
}

export function initClipboardService(onChange: (snapshot: ClipboardSnapshot) => void): void {
  changeListener = onChange
  ensureStore()

  // Seed initial text signature asynchronously so pre-existing text isn't needlessly duplicated
  void clipboard
    .readText()
    .then((initialText) => {
      if (initialText) {
        lastObservedText = initialText
      }
    })
    .catch(() => undefined)

  if (pollTimer) clearInterval(pollTimer)
  pollTimer = setInterval(() => {
    void pollClipboardOnce()
  }, POLL_INTERVAL_MS)
}

export function disposeClipboardService(): void {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
  store?.flushToDisk()
}

export function getClipboardSnapshot(): ClipboardSnapshot {
  return ensureStore().getSnapshot()
}

export function updateClipboardConfig(patch: Partial<ClipboardConfig>): ClipboardSnapshot {
  const snap = ensureStore().updateConfig(patch)
  emitChange()
  return snap
}

export async function copyClipboardItem(id: string): Promise<{ ok: boolean; error?: string }> {
  const s = ensureStore()
  const item = s.getItemById(id)
  if (!item) {
    return { ok: false, error: '未找到对应的剪贴板记录' }
  }

  try {
    if (item.kind === 'image') {
      const buf = s.getImageBuffer(item.id)
      if (!buf || buf.byteLength === 0) {
        return { ok: false, error: '图片缓存已失效，无法回填' }
      }
      const blob = new Blob([new Uint8Array(buf)], { type: 'image/png' })
      lastObservedKey = item.fingerprint
      lastObservedText = ''
      await clipboard.write([new ClipboardItem({ 'image/png': blob })])
      s.touchItem(item.id)
      emitChange()
      return { ok: true }
    }

    if (item.kind === 'files' && item.files && item.files.length > 0) {
      const targetPaths: string[] = []
      const restoredDir = path.join(app.getPath('userData'), 'clipboard-history', 'restored')

      for (const f of item.files) {
        if (existsSync(f.path)) {
          targetPaths.push(f.path)
          continue
        }
        const snap = s.getFileSnapshot(item.id, f.path)
        if (snap) {
          mkdirSync(restoredDir, { recursive: true })
          const safeName = path.basename(f.name || f.path)
          const restoredPath = path.join(restoredDir, safeName)
          writeFileSync(restoredPath, snap)
          targetPaths.push(restoredPath)
        }
      }

      if (targetPaths.length === 0) {
        return { ok: false, error: '原始文件已不存在且没有可用的内存快照' }
      }

      lastObservedKey = `files:${targetPaths.join('\n')}`
      lastObservedText = ''

      if (process.platform === 'win32') {
        const written = await writeFilesToWindowsClipboard(targetPaths)
        if (!written) {
          const fallbackText = targetPaths.join('\n')
          lastObservedText = fallbackText
          await clipboard.writeText(fallbackText)
        }
      } else {
        const fallbackText = targetPaths.join('\n')
        lastObservedText = fallbackText
        await clipboard.writeText(fallbackText)
      }

      s.touchItem(item.id)
      emitChange()
      return { ok: true }
    }

    const text = item.text || ''
    lastObservedText = text
    lastObservedKey = `txt:${text.length}:${text.slice(0, 64)}`
    await clipboard.writeText(text)
    s.touchItem(item.id)
    emitChange()
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function copyPlainTextAndRecord(text: string): Promise<{ ok: boolean; id?: string }> {
  const clean = String(text ?? '')
  if (!clean) return { ok: false }
  const s = ensureStore()
  lastObservedText = clean
  lastObservedKey = `txt:${clean.length}:${clean.slice(0, 64)}`
  await clipboard.writeText(clean)
  const entry = s.addText({ text: clean })
  emitChange()
  return { ok: true, id: entry?.id }
}

export function toggleClipboardPin(id: string): ClipboardSnapshot {
  const snap = ensureStore().togglePin(id)
  emitChange()
  return snap
}

export function deleteClipboardItem(id: string): ClipboardSnapshot {
  const snap = ensureStore().deleteItem(id)
  emitChange()
  return snap
}

export function clearUnpinnedClipboard(): ClipboardSnapshot {
  const snap = ensureStore().clearUnpinned()
  emitChange()
  return snap
}

export function clearAllClipboard(): ClipboardSnapshot {
  const snap = ensureStore().clearAll()
  emitChange()
  return snap
}

export function refreshClipboardFileStates(): ClipboardSnapshot {
  const snap = ensureStore().refreshFileExistence()
  emitChange()
  return snap
}

export function getClipboardImageDataUrl(id: string): string | null {
  const s = ensureStore()
  const item = s.getItemById(id)
  if (!item) return null

  if (item.kind === 'image') {
    const buf = s.getImageBuffer(id)
    if (!buf || buf.byteLength === 0) return null
    return `data:image/png;base64,${buf.toString('base64')}`
  }

  if (item.kind === 'files' && item.files) {
    const imgRef = item.files.find((f) => !f.isDirectory && isImageFilePath(f.path))
    if (!imgRef) return null
    const mime = getImageMimeByPath(imgRef.path)
    const snap = s.getFileSnapshot(id, imgRef.path)
    if (snap && snap.byteLength > 0) {
      return `data:${mime};base64,${snap.toString('base64')}`
    }
    if (existsSync(imgRef.path)) {
      try {
        const buf = readFileSync(imgRef.path)
        if (buf.byteLength > 0 && buf.byteLength <= 25 * 1024 * 1024) {
          return `data:${mime};base64,${buf.toString('base64')}`
        }
      } catch {
        // Ignore read error
      }
    }
  }
  return null
}

export function getClipboardImageBuffer(id: string): { buffer: Buffer; defaultName: string } | null {
  const s = ensureStore()
  const item = s.getItemById(id)
  if (!item) return null

  if (item.kind === 'files' && item.files) {
    const imgRef = item.files.find((f) => !f.isDirectory && isImageFilePath(f.path))
    if (!imgRef) return null
    const snap = s.getFileSnapshot(id, imgRef.path)
    const buf = snap ?? (existsSync(imgRef.path) ? readFileSync(imgRef.path) : null)
    if (!buf) return null
    return {
      buffer: buf,
      defaultName: imgRef.name || 'clipboard_image.png'
    }
  }

  const buf = s.getImageBuffer(id)
  if (!buf) return null
  const d = new Date(item.createdAt)
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`
  return {
    buffer: buf,
    defaultName: `clipboard_${stamp}.png`
  }
}

export function getClipboardFileSnapshotForRestore(
  id: string,
  fileIndex: number
): { buffer: Buffer; fileName: string; originalPath: string } | null {
  const s = ensureStore()
  const item = s.getItemById(id)
  if (!item?.files || !item.files[fileIndex]) return null
  const ref = item.files[fileIndex]
  const buf = s.getFileSnapshot(id, ref.path)
  if (!buf) return null
  return {
    buffer: buf,
    fileName: ref.name,
    originalPath: ref.path
  }
}

export function searchClipboardHistory(params?: {
  query?: string
  kind?: ClipboardItemKind | 'all' | 'pinned'
  limit?: number
}): ClipboardHistoryEntry[] {
  return ensureStore().search(params)
}
