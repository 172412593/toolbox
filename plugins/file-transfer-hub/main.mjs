import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import { existsSync, mkdirSync, openSync, readSync, closeSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const STORE_DIR = process.env.TB_FILE_SHELF_DIR
  ? path.resolve(process.env.TB_FILE_SHELF_DIR)
  : path.join(os.homedir(), '.toolbox-file-shelf')
const INDEX_FILE = path.join(STORE_DIR, 'index.json')
const CLIPS_DIR = path.join(STORE_DIR, 'clips')

const DEFAULT_GROUPS = [
  { id: 'grp_work', name: '工作常用', color: '#3b82f6' },
  { id: 'grp_send', name: '待发同事', color: '#10b981' },
  { id: 'grp_temp', name: '临时中转', color: '#f59e0b' }
]

const IMAGE_EXTS = new Set([
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'ico', 'tif', 'tiff', 'avif', 'heic', 'jfif'
])
const DOC_EXTS = new Set([
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'ppt', 'pptx', 'rtf', 'odt', 'ods', 'odp', 'pages', 'numbers', 'key', 'epub'
])
const ARCHIVE_EXTS = new Set([
  'zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'tbplugin', 'apk', 'dmg', 'iso', 'cab'
])
const CODE_EXTS = new Set([
  'js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'py', 'java', 'kt', 'go', 'rs', 'c', 'cpp', 'cc', 'h', 'hpp',
  'cs', 'php', 'rb', 'swift', 'sh', 'bash', 'zsh', 'ps1', 'bat', 'cmd', 'html', 'htm', 'css', 'scss',
  'less', 'json', 'yaml', 'yml', 'toml', 'xml', 'sql', 'md', 'markdown', 'txt', 'log', 'ini', 'conf',
  'cfg', 'env', 'vue', 'svelte', 'dockerfile', 'gitignore'
])
const MEDIA_EXTS = new Set([
  'mp4', 'mov', 'mkv', 'webm', 'avi', 'flv', 'wmv', 'm4v', 'ts', 'mp3', 'wav', 'flac', 'm4a', 'ogg', 'aac', 'wma'
])

function ensureDirs() {
  mkdirSync(STORE_DIR, { recursive: true })
  mkdirSync(CLIPS_DIR, { recursive: true })
}

function loadStore() {
  ensureDirs()
  if (!existsSync(INDEX_FILE)) {
    const initial = { version: 1, groups: [...DEFAULT_GROUPS], items: [] }
    writeFileSync(INDEX_FILE, JSON.stringify(initial, null, 2), 'utf-8')
    return initial
  }
  try {
    const parsed = JSON.parse(readFileSync(INDEX_FILE, 'utf-8'))
    return {
      version: 1,
      groups: Array.isArray(parsed.groups) ? parsed.groups : [...DEFAULT_GROUPS],
      items: Array.isArray(parsed.items) ? parsed.items : []
    }
  } catch {
    return { version: 1, groups: [...DEFAULT_GROUPS], items: [] }
  }
}

function saveStore(store) {
  ensureDirs()
  writeFileSync(INDEX_FILE, JSON.stringify(store, null, 2), 'utf-8')
}

function normalizePathKey(p) {
  const resolved = path.resolve(String(p || '').trim())
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function detectAutoType(ext, isDir) {
  if (isDir) return 'folder'
  const e = String(ext || '').toLowerCase()
  if (IMAGE_EXTS.has(e)) return 'image'
  if (DOC_EXTS.has(e)) return 'document'
  if (ARCHIVE_EXTS.has(e)) return 'archive'
  if (CODE_EXTS.has(e)) return 'code'
  if (MEDIA_EXTS.has(e)) return 'media'
  return 'other'
}

function inspectPathMeta(filePath) {
  try {
    const st = statSync(filePath)
    const isDir = st.isDirectory()
    let childCount = null
    if (isDir) {
      try {
        childCount = readdirSync(filePath).length
      } catch {
        childCount = 0
      }
    }
    return {
      exists: true,
      isDir,
      sizeBytes: isDir ? 0 : st.size,
      mtimeMs: st.mtimeMs,
      childCount
    }
  } catch {
    return {
      exists: false,
      isDir: false,
      sizeBytes: 0,
      mtimeMs: 0,
      childCount: null
    }
  }
}

function enrichStorePayload(store) {
  let totalBytes = 0
  let missingCount = 0
  const items = store.items.map((item) => {
    const live = inspectPathMeta(item.path)
    const isDir = live.exists ? live.isDir : Boolean(item.isDir)
    const ext = isDir ? '' : path.extname(item.path).replace(/^\./, '').toLowerCase()
    const autoType = detectAutoType(ext, isDir)
    if (live.exists) {
      totalBytes += live.sizeBytes
    } else {
      missingCount += 1
    }
    return {
      ...item,
      isDir,
      ext,
      autoType,
      exists: live.exists,
      sizeBytes: live.sizeBytes,
      mtimeMs: live.mtimeMs,
      childCount: live.childCount,
      dirName: path.dirname(item.path)
    }
  })

  return {
    storeFile: INDEX_FILE,
    clipsDir: CLIPS_DIR,
    groups: store.groups,
    items,
    stats: {
      totalCount: items.length,
      missingCount,
      pinnedCount: items.filter((i) => i.pinned).length,
      totalBytes
    }
  }
}

function formatStamp() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

function sanitizeFilename(raw, fallback = 'snippet') {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .slice(0, 80)
  return cleaned || fallback
}

function copyFilesToOsClipboard(filePaths) {
  const valid = filePaths
    .map((p) => path.resolve(String(p || '').trim()))
    .filter((p) => Boolean(p) && existsSync(p))

  if (valid.length === 0) {
    throw new Error('没有可复制的有效文件（原文件可能已被移动或删除）')
  }

  if (process.platform !== 'win32') {
    throw new Error('复制真实文件到系统剪贴板目前仅支持 Windows')
  }

  const b64 = Buffer.from(JSON.stringify(valid), 'utf-8').toString('base64')
  const psScript = [
    '$ErrorActionPreference = "Stop"',
    '$json = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($env:TB_CLIP_PATHS_B64))',
    '$paths = ConvertFrom-Json $json',
    'if ($paths -is [string]) { $paths = @($paths) }',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$col = New-Object System.Collections.Specialized.StringCollection',
    'foreach ($p in $paths) { [void]$col.Add([string]$p) }',
    '[System.Windows.Forms.Clipboard]::SetFileDropList($col)'
  ].join('; ')

  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', psScript], {
    env: { ...process.env, TB_CLIP_PATHS_B64: b64 },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  })

  return valid.length
}

function packFilesToZip(filePaths, outputPath) {
  const valid = filePaths
    .map((p) => path.resolve(String(p || '').trim()))
    .filter((p) => Boolean(p) && existsSync(p))

  if (valid.length === 0) {
    throw new Error('没有可打包的有效文件')
  }

  const resolvedOut = path.resolve(outputPath)
  mkdirSync(path.dirname(resolvedOut), { recursive: true })
  if (existsSync(resolvedOut)) {
    rmSync(resolvedOut, { force: true })
  }

  if (process.platform !== 'win32') {
    throw new Error('打包导出 ZIP 目前仅支持 Windows')
  }

  const cfgB64 = Buffer.from(
    JSON.stringify({ paths: valid, out: resolvedOut }),
    'utf-8'
  ).toString('base64')

  const psScript = `
$ErrorActionPreference = "Stop"
$cfg = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($env:TB_ZIP_CFG_B64)) | ConvertFrom-Json
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open($cfg.out, [System.IO.Compression.ZipArchiveMode]::Create)
$used = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)

function Get-UniqueEntryName([string]$name) {
  if (-not $used.Contains($name)) { [void]$used.Add($name); return $name }
  $base = [System.IO.Path]::GetFileNameWithoutExtension($name)
  $ext = [System.IO.Path]::GetExtension($name)
  $dir = [System.IO.Path]::GetDirectoryName($name)
  $i = 1
  while ($true) {
    $cand = if ($dir) { "$dir/$base($i)$ext" } else { "$base($i)$ext" }
    if (-not $used.Contains($cand)) { [void]$used.Add($cand); return $cand }
    $i++
  }
}

try {
  foreach ($p in $cfg.paths) {
    if (Test-Path -LiteralPath $p -PathType Container) {
      $rootName = Split-Path -Leaf $p
      $allFiles = Get-ChildItem -LiteralPath $p -Recurse -File -ErrorAction SilentlyContinue
      foreach ($f in $allFiles) {
        $rel = $f.FullName.Substring($p.Length).TrimStart('\\', '/').Replace('\\', '/')
        $entryName = Get-UniqueEntryName("$rootName/$rel")
        [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $f.FullName, $entryName, [System.IO.Compression.CompressionLevel]::Fastest) | Out-Null
      }
    } elseif (Test-Path -LiteralPath $p -PathType Leaf) {
      $leaf = Split-Path -Leaf $p
      $entryName = Get-UniqueEntryName($leaf)
      [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $p, $entryName, [System.IO.Compression.CompressionLevel]::Fastest) | Out-Null
    }
  }
} finally {
  $zip.Dispose()
}
`

  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
    env: { ...process.env, TB_ZIP_CFG_B64: cfgB64 },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  })

  const st = statSync(resolvedOut)
  return { outputPath: resolvedOut, sizeBytes: st.size, count: valid.length }
}

function previewTextFile(filePath, maxBytes = 65536) {
  const resolved = path.resolve(String(filePath || '').trim())
  if (!existsSync(resolved)) {
    throw new Error('原文件不存在或已被移动')
  }
  const st = statSync(resolved)
  if (st.isDirectory()) {
    const entries = readdirSync(resolved, { withFileTypes: true })
      .slice(0, 80)
      .map((e) => ({ name: e.name, isDir: e.isDirectory() }))
    return { isDir: true, totalEntries: readdirSync(resolved).length, entries }
  }

  const readLen = Math.min(st.size, maxBytes)
  const buf = Buffer.alloc(readLen)
  const fd = openSync(resolved, 'r')
  try {
    readSync(fd, buf, 0, readLen, 0)
  } finally {
    closeSync(fd)
  }

  const sampleLen = Math.min(buf.length, 4096)
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) {
      return { binary: true, sizeBytes: st.size }
    }
  }

  return {
    binary: false,
    sizeBytes: st.size,
    truncated: st.size > maxBytes,
    content: buf.toString('utf-8')
  }
}

async function main() {
  let raw = ''
  for await (const chunk of process.stdin) {
    raw += chunk
  }
  const payload = raw.trim() ? JSON.parse(raw) : {}
  const action = String(payload.action || 'list')
  const store = loadStore()

  switch (action) {
    case 'list': {
      emit(enrichStorePayload(store))
      return
    }

    case 'add_paths': {
      const rawPaths = Array.isArray(payload.paths) ? payload.paths : []
      const groupId = typeof payload.groupId === 'string' ? payload.groupId : ''
      const now = Date.now()
      const existingByKey = new Map(store.items.map((it) => [normalizePathKey(it.path), it]))

      let addedCount = 0
      let duplicateCount = 0
      const touchedIds = []

      for (const rawP of rawPaths) {
        const cleaned = String(rawP || '').trim()
        if (!cleaned) continue
        const resolved = path.resolve(cleaned)
        if (!existsSync(resolved)) continue

        const key = normalizePathKey(resolved)
        const existing = existingByKey.get(key)
        if (existing) {
          duplicateCount += 1
          existing.addedAt = now
          if (groupId && !existing.groupId) {
            existing.groupId = groupId
          }
          touchedIds.push(existing.id)
          continue
        }

        const meta = inspectPathMeta(resolved)
        const ext = meta.isDir ? '' : path.extname(resolved).replace(/^\./, '').toLowerCase()
        const item = {
          id: `it_${crypto.randomBytes(6).toString('hex')}`,
          path: resolved,
          name: path.basename(resolved) || resolved,
          ext,
          isDir: meta.isDir,
          autoType: detectAutoType(ext, meta.isDir),
          groupId,
          pinned: false,
          note: '',
          managedClip: false,
          addedAt: now,
          lastUsedAt: now,
          useCount: 0
        }
        store.items.unshift(item)
        existingByKey.set(key, item)
        addedCount += 1
        touchedIds.push(item.id)
      }

      saveStore(store)
      emit({
        ...enrichStorePayload(store),
        addedCount,
        duplicateCount,
        touchedIds
      })
      return
    }

    case 'add_clipboard_image': {
      const dataUrl = String(payload.dataUrl || '').trim()
      if (!dataUrl) throw new Error('剪贴板图片内容为空')
      const match = dataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/)
      const ext = match?.[1]?.toLowerCase() === 'jpeg' ? 'jpg' : (match?.[1]?.toLowerCase() || 'png')
      const b64 = match ? match[2] : dataUrl
      const buf = Buffer.from(b64, 'base64')
      const fileName = `截图_${formatStamp()}.${ext}`
      const filePath = path.join(CLIPS_DIR, fileName)
      writeFileSync(filePath, buf)

      const now = Date.now()
      const item = {
        id: `it_${crypto.randomBytes(6).toString('hex')}`,
        path: filePath,
        name: fileName,
        ext,
        isDir: false,
        autoType: 'image',
        groupId: typeof payload.groupId === 'string' ? payload.groupId : '',
        pinned: false,
        note: String(payload.note || '剪贴板截图').trim(),
        managedClip: true,
        addedAt: now,
        lastUsedAt: now,
        useCount: 0
      }
      store.items.unshift(item)
      saveStore(store)
      emit({ ...enrichStorePayload(store), createdId: item.id })
      return
    }

    case 'add_text_note': {
      const text = String(payload.text || '')
      if (!text.trim()) throw new Error('文本内容不能为空')
      const rawTitle = sanitizeFilename(payload.title || `便签_${formatStamp()}`, `便签_${formatStamp()}`)
      const fileName = /\.(txt|md|json|log)$/i.test(rawTitle) ? rawTitle : `${rawTitle}.txt`
      let filePath = path.join(CLIPS_DIR, fileName)
      let seq = 1
      while (existsSync(filePath)) {
        const parsed = path.parse(fileName)
        filePath = path.join(CLIPS_DIR, `${parsed.name}_${seq}${parsed.ext}`)
        seq += 1
      }
      writeFileSync(filePath, text, 'utf-8')

      const now = Date.now()
      const item = {
        id: `it_${crypto.randomBytes(6).toString('hex')}`,
        path: filePath,
        name: path.basename(filePath),
        ext: path.extname(filePath).replace(/^\./, '').toLowerCase(),
        isDir: false,
        autoType: 'code',
        groupId: typeof payload.groupId === 'string' ? payload.groupId : '',
        pinned: false,
        note: String(payload.note || '快速文本便签').trim(),
        managedClip: true,
        addedAt: now,
        lastUsedAt: now,
        useCount: 0
      }
      store.items.unshift(item)
      saveStore(store)
      emit({ ...enrichStorePayload(store), createdId: item.id })
      return
    }

    case 'update_item': {
      const id = String(payload.id || '')
      const target = store.items.find((it) => it.id === id)
      if (!target) throw new Error('未找到目标引用项')
      if (typeof payload.groupId === 'string') target.groupId = payload.groupId
      if (typeof payload.pinned === 'boolean') target.pinned = payload.pinned
      if (typeof payload.note === 'string') target.note = payload.note.slice(0, 300)
      if (typeof payload.alias === 'string') target.alias = payload.alias.trim().slice(0, 80)
      saveStore(store)
      emit(enrichStorePayload(store))
      return
    }

    case 'record_use': {
      const ids = new Set(Array.isArray(payload.ids) ? payload.ids.map(String) : [])
      const now = Date.now()
      for (const item of store.items) {
        if (ids.has(item.id)) {
          item.lastUsedAt = now
          item.useCount = (item.useCount || 0) + 1
        }
      }
      saveStore(store)
      emit(enrichStorePayload(store))
      return
    }

    case 'remove_items': {
      const ids = new Set(Array.isArray(payload.ids) ? payload.ids.map(String) : [])
      const deleteManagedClips = payload.deleteManagedClips !== false
      const normalizedClipsBase = path.resolve(CLIPS_DIR) + path.sep

      let removedCount = 0
      store.items = store.items.filter((item) => {
        if (!ids.has(item.id)) return true
        removedCount += 1
        // ONLY delete temporary clip files generated by this plugin itself; NEVER touch user original files!
        if (deleteManagedClips && item.managedClip) {
          const resolved = path.resolve(item.path)
          if (resolved.startsWith(normalizedClipsBase) && existsSync(resolved)) {
            try {
              rmSync(resolved, { force: true })
            } catch {
              // ignore
            }
          }
        }
        return false
      })

      saveStore(store)
      emit({ ...enrichStorePayload(store), removedCount })
      return
    }

    case 'clear_missing': {
      let removedCount = 0
      store.items = store.items.filter((item) => {
        if (existsSync(item.path)) return true
        removedCount += 1
        return false
      })
      saveStore(store)
      emit({ ...enrichStorePayload(store), removedCount })
      return
    }

    case 'create_group': {
      const name = String(payload.name || '').trim().slice(0, 24)
      if (!name) throw new Error('分类名称不能为空')
      const color = String(payload.color || '#6366f1').trim()
      const grp = {
        id: `grp_${crypto.randomBytes(4).toString('hex')}`,
        name,
        color
      }
      store.groups.push(grp)
      saveStore(store)
      emit({ ...enrichStorePayload(store), createdGroup: grp })
      return
    }

    case 'rename_group': {
      const id = String(payload.id || '')
      const name = String(payload.name || '').trim().slice(0, 24)
      if (!name) throw new Error('分类名称不能为空')
      const grp = store.groups.find((g) => g.id === id)
      if (!grp) throw new Error('分类不存在')
      grp.name = name
      if (typeof payload.color === 'string' && payload.color.trim()) {
        grp.color = payload.color.trim()
      }
      saveStore(store)
      emit(enrichStorePayload(store))
      return
    }

    case 'delete_group': {
      const id = String(payload.id || '')
      store.groups = store.groups.filter((g) => g.id !== id)
      for (const item of store.items) {
        if (item.groupId === id) item.groupId = ''
      }
      saveStore(store)
      emit(enrichStorePayload(store))
      return
    }

    case 'move_group': {
      const ids = new Set(Array.isArray(payload.ids) ? payload.ids.map(String) : [])
      const groupId = typeof payload.groupId === 'string' ? payload.groupId : ''
      for (const item of store.items) {
        if (ids.has(item.id)) item.groupId = groupId
      }
      saveStore(store)
      emit(enrichStorePayload(store))
      return
    }

    case 'copy_files_clipboard': {
      const paths = Array.isArray(payload.paths) ? payload.paths : []
      const copiedCount = copyFilesToOsClipboard(paths)
      const ids = new Set(Array.isArray(payload.ids) ? payload.ids.map(String) : [])
      if (ids.size > 0) {
        const now = Date.now()
        for (const item of store.items) {
          if (ids.has(item.id)) {
            item.lastUsedAt = now
            item.useCount = (item.useCount || 0) + 1
          }
        }
        saveStore(store)
      }
      emit({ copiedCount, ...enrichStorePayload(store) })
      return
    }

    case 'pack_zip': {
      const paths = Array.isArray(payload.paths) ? payload.paths : []
      const defaultDir = path.join(os.homedir(), 'Desktop')
      const outDir = existsSync(defaultDir) ? defaultDir : STORE_DIR
      const targetPath = payload.outputPath
        ? path.resolve(String(payload.outputPath))
        : path.join(outDir, `文件中转打包_${formatStamp()}.zip`)
      const packed = packFilesToZip(paths, targetPath)
      emit({ ok: true, ...packed })
      return
    }

    case 'preview_text': {
      const preview = previewTextFile(payload.filePath, Number(payload.maxBytes) || 65536)
      emit(preview)
      return
    }

    default:
      throw new Error(`未知操作: ${action}`)
  }
}

function emit(obj) {
  console.log('__TOOLBOX_RESULT__:' + JSON.stringify(obj))
}

main().catch((err) => {
  console.error(err instanceof Error ? `${err.name}: ${err.message}` : String(err))
  process.exit(1)
})
