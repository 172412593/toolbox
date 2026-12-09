import { strFromU8, unzipSync, zipSync } from 'fflate'
import crypto from 'node:crypto'
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createGitService } from './git-http.mjs'

function parseArg(flag, fallback) {
  const idx = process.argv.indexOf(flag)
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1]
  return fallback
}

const PORT = Number(parseArg('--port', process.env.PORT || '17890'))
const HOST = parseArg('--host', process.env.HOST || '0.0.0.0')
const DIST_DIR = path.resolve(parseArg('--dir', process.env.UPDATE_DIR || 'dist'))
const DATA_DIR = path.resolve(parseArg('--data', process.env.DATA_DIR || 'server-data'))
const PACKAGES_DIR = path.join(DATA_DIR, 'packages')
const USERS_FILE = path.join(DATA_DIR, 'users.json')
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json')
const MARKET_FILE = path.join(DATA_DIR, 'marketplace.json')

mkdirSync(PACKAGES_DIR, { recursive: true })

const shaCache = new Map()
const MAX_BODY_BYTES = 25 * 1024 * 1024 // 25 MB

// ============================================================================
// Persistent JSON Store Helpers
// ============================================================================

function readJsonStore(filePath, fallback) {
  try {
    if (!existsSync(filePath)) return fallback
    return JSON.parse(readFileSync(filePath, 'utf-8'))
  } catch {
    return fallback
  }
}

function writeJsonStore(filePath, data) {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8')
}

let usersStore = readJsonStore(USERS_FILE, [])
let sessionsStore = readJsonStore(SESSIONS_FILE, {})
let marketStore = readJsonStore(MARKET_FILE, [])

function saveUsers() {
  writeJsonStore(USERS_FILE, usersStore)
}
function saveSessions() {
  writeJsonStore(SESSIONS_FILE, sessionsStore)
}
function saveMarket() {
  writeJsonStore(MARKET_FILE, marketStore)
}

function publicUser(u) {
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    bio: u.bio || '',
    createdAt: u.createdAt
  }
}

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex')
}

function verifyPassword(password, salt, expectedHash) {
  const derived = Buffer.from(hashPassword(password, salt), 'hex')
  const expected = Buffer.from(expectedHash, 'hex')
  if (derived.length !== expected.length) return false
  return crypto.timingSafeEqual(derived, expected)
}

function createSessionForUser(userId) {
  const token = crypto.randomBytes(32).toString('hex')
  const expiresAt = Date.now() + 30 * 24 * 60 * 60 * 1000 // 30 days
  sessionsStore[token] = { userId, expiresAt }
  saveSessions()
  return token
}

function authenticateRequest(req) {
  const auth = req.headers.authorization || ''
  if (!auth.startsWith('Bearer ')) return null
  const token = auth.slice(7).trim()
  const sess = sessionsStore[token]
  if (!sess) return null
  if (Date.now() > sess.expiresAt) {
    delete sessionsStore[token]
    saveSessions()
    return null
  }
  const user = usersStore.find((u) => u.id === sess.userId)
  if (!user) return null
  return { token, user }
}

function verifyBasicAuth(username, password) {
  const norm = String(username || '').trim().toLowerCase()
  const user = usersStore.find((u) => u.username === norm)
  if (!user || !verifyPassword(String(password || ''), user.passwordSalt, user.passwordHash)) {
    return null
  }
  return user
}

const NO_GIT_SEED = process.argv.includes('--no-git-seed') || process.env.DISABLE_GIT_AUTO_SEED === '1'
const gitService = createGitService({
  dataDir: DATA_DIR,
  workspaceDir: process.cwd(),
  autoSeed: !NO_GIT_SEED,
  verifyBasicAuth
})

// ============================================================================
// Plugin Package Validation & Seeding
// ============================================================================

const VALID_CATEGORIES = new Set(['media', 'developer', 'python', 'system', 'text', 'utility'])
const VALID_RUNTIMES = new Set(['python', 'node', 'web'])
const IGNORED_SEED_NAMES = new Set(['__pycache__', '.venv', 'node_modules', '.DS_Store'])

function inspectZipPackageBuffer(zipBuffer) {
  let entries
  try {
    entries = unzipSync(new Uint8Array(zipBuffer))
  } catch {
    throw new Error('上传的文件不是有效的 .tbplugin / ZIP 压缩包')
  }

  const rawEntries = Object.entries(entries).filter(([name]) => {
    const norm = name.replace(/\\/g, '/')
    return !norm.endsWith('/') && !norm.startsWith('__MACOSX/') && !norm.includes('/.DS_Store')
  })

  if (rawEntries.length === 0) throw new Error('插件包为空')

  let prefix = ''
  const hasRootManifest = rawEntries.some(([k]) => k.replace(/\\/g, '/') === 'manifest.json')
  if (!hasRootManifest) {
    const mEntry = rawEntries.find(([k]) => {
      const parts = k.replace(/\\/g, '/').split('/')
      return parts.length === 2 && parts[1] === 'manifest.json'
    })
    if (!mEntry) throw new Error('插件包内缺少 manifest.json')
    prefix = `${mEntry[0].replace(/\\/g, '/').split('/')[0]}/`
  }

  const fileList = []
  let manifestBytes = null

  for (const [rawName, data] of rawEntries) {
    const norm = rawName.replace(/\\/g, '/')
    if (prefix && !norm.startsWith(prefix)) continue
    const rel = prefix ? norm.slice(prefix.length) : norm
    if (!rel) continue
    if (rel.startsWith('/') || /^[a-zA-Z]:/.test(rel) || rel.split('/').includes('..')) {
      throw new Error(`插件包包含非法路径: ${rel}`)
    }
    fileList.push(rel)
    if (rel === 'manifest.json') manifestBytes = data
  }

  if (!manifestBytes) throw new Error('插件包缺少 manifest.json')

  let manifest
  try {
    manifest = JSON.parse(strFromU8(manifestBytes))
  } catch {
    throw new Error('manifest.json 不是合法的 JSON')
  }

  const id = String(manifest.id || '').trim()
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id)) {
    throw new Error('manifest.id 格式不合法')
  }
  if (!manifest.name || !manifest.description) {
    throw new Error('manifest.json 缺少 name 或 description')
  }
  if (!VALID_RUNTIMES.has(manifest.runtime)) {
    throw new Error(`不支持的 runtime: ${manifest.runtime}`)
  }

  if (manifest.entry) {
    const cleanEntry = String(manifest.entry).replace(/\\/g, '/').replace(/^\.\//, '')
    if (!fileList.includes(cleanEntry)) {
      throw new Error(`插件包缺少自定义界面入口文件: ${cleanEntry}`)
    }
  }
  if (manifest.runtime === 'web' && !manifest.entry) {
    throw new Error('Web 插件必须指定 entry（如 "index.html"）')
  }
  const reqScript = manifest.runtime === 'python' ? manifest.pythonScript : manifest.nodeScript
  if (reqScript && !fileList.includes(reqScript.replace(/\\/g, '/').replace(/^\.\//, ''))) {
    throw new Error(`插件包缺少入口脚本: ${reqScript}`)
  }

  return {
    manifest: {
      id,
      name: String(manifest.name).trim(),
      description: String(manifest.description).trim(),
      version: String(manifest.version || '1.0.0').trim(),
      category: VALID_CATEGORIES.has(manifest.category) ? manifest.category : 'utility',
      runtime: manifest.runtime,
      icon: String(manifest.icon || 'Puzzle').trim(),
      keywords: Array.isArray(manifest.keywords) ? manifest.keywords.map(String) : []
    },
    files: fileList.sort()
  }
}

function collectLocalDirForZip(dir, prefix = '', out = {}) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_SEED_NAMES.has(entry.name) || entry.name.endsWith('.pyc')) continue
    const full = path.join(dir, entry.name)
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      collectLocalDirForZip(full, rel, out)
    } else if (entry.isFile()) {
      out[rel] = new Uint8Array(readFileSync(full))
    }
  }
  return out
}

function compareSemverSimple(a, b) {
  const parse = (v) =>
    String(v || '0.0.0')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => Number.parseInt(n, 10) || 0)
  const pa = parse(a)
  const pb = parse(b)
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

function seedSampleMarketplacePlugins() {
  const samplePluginsDir = path.resolve('plugins')
  if (!existsSync(samplePluginsDir)) return

  const isEmptyInitialSeed = marketStore.length === 0
  const now = new Date().toISOString()
  let changed = false

  for (const entry of readdirSync(samplePluginsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const folder = path.join(samplePluginsDir, entry.name)
    if (!existsSync(path.join(folder, 'manifest.json'))) continue

    try {
      const zipFiles = collectLocalDirForZip(folder)
      const zipBuf = Buffer.from(zipSync(zipFiles, { level: 6 }))
      const inspected = inspectZipPackageBuffer(zipBuf)
      const existingIdx = marketStore.findIndex((p) => p.id === inspected.manifest.id)

      if (existingIdx !== -1) {
        const existing = marketStore[existingIdx]
        // Auto-upgrade existing marketplace plugin when local plugins/ has a strictly newer semver
        if (compareSemverSimple(inspected.manifest.version, existing.version) <= 0) {
          continue
        }
        const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex')
        const safeVer = inspected.manifest.version.replace(/[^a-zA-Z0-9._-]/g, '') || '1.0.0'
        const pkgFile = `${inspected.manifest.id}-v${safeVer}.tbplugin`
        if (existing.packageFile && existing.packageFile !== pkgFile) {
          const oldPath = path.join(PACKAGES_DIR, existing.packageFile)
          if (existsSync(oldPath)) {
            try {
              unlinkSync(oldPath)
            } catch {
              // Ignore cleanup failure
            }
          }
        }
        writeFileSync(path.join(PACKAGES_DIR, pkgFile), zipBuf)
        marketStore[existingIdx] = {
          ...existing,
          ...inspected.manifest,
          sizeBytes: zipBuf.length,
          sha256,
          packageFile: pkgFile,
          files: inspected.files,
          changelog: `同步更新至 v${inspected.manifest.version}`,
          updatedAt: now
        }
        changed = true
      } else if (isEmptyInitialSeed) {
        const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex')
        const safeVer = inspected.manifest.version.replace(/[^a-zA-Z0-9._-]/g, '') || '1.0.0'
        const pkgFile = `${inspected.manifest.id}-v${safeVer}.tbplugin`
        writeFileSync(path.join(PACKAGES_DIR, pkgFile), zipBuf)

        marketStore.push({
          ...inspected.manifest,
          authorId: 'official',
          authorUsername: 'toolbox',
          authorName: 'ToolBox 官方',
          downloads: 0,
          sizeBytes: zipBuf.length,
          sha256,
          packageFile: pkgFile,
          files: inspected.files,
          changelog: '内置示例插件，支持直接安装体验',
          createdAt: now,
          updatedAt: now
        })
        changed = true
      }
    } catch {
      // Skip invalid seed folder
    }
  }
  if (changed) saveMarket()
}

seedSampleMarketplacePlugins()

// ============================================================================
// Auto-Update Scanner (dist/)
// ============================================================================

function compareSemver(a, b) {
  const pa = String(a).replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0)
  const pb = String(b).replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

function computeFileSha256(filePath, size, mtimeMs) {
  const cacheKey = `${filePath}:${size}:${mtimeMs}`
  const hit = shaCache.get(cacheKey)
  if (hit) return Promise.resolve(hit)

  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => {
      const digest = hash.digest('hex')
      shaCache.set(cacheKey, digest)
      resolve(digest)
    })
  })
}

function readPatchMeta(distDir, version, zipPath) {
  const extractMeta = (parsed) => ({
    electronMajor: Number(parsed.electronMajor) || undefined,
    electronVersion: parsed.electronVersion ? String(parsed.electronVersion) : undefined,
    minFullVersion:
      typeof parsed.minFullVersion === 'string' && parsed.minFullVersion.trim()
        ? parsed.minFullVersion.trim()
        : undefined,
    requiredBins: Array.isArray(parsed.requiredBins)
      ? parsed.requiredBins.map(String).filter(Boolean)
      : undefined
  })

  const sidecar = path.join(distDir, `ToolBox-${version}-Patch.json`)
  if (existsSync(sidecar)) {
    try {
      return extractMeta(JSON.parse(readFileSync(sidecar, 'utf-8')))
    } catch {
      // fallback to reading zip
    }
  }
  try {
    const entries = unzipSync(new Uint8Array(readFileSync(zipPath)))
    const mf = entries['patch-manifest.json']
    if (mf) {
      return extractMeta(JSON.parse(strFromU8(mf)))
    }
  } catch {
    // ignore
  }
  return {}
}

function readFullReleaseMeta(distDir) {
  const metaPath = path.join(distDir, 'full-release-meta.json')
  if (!existsSync(metaPath)) return {}
  try {
    const parsed = JSON.parse(readFileSync(metaPath, 'utf-8'))
    return {
      minFullVersion:
        typeof parsed.minFullVersion === 'string' && parsed.minFullVersion.trim()
          ? parsed.minFullVersion.trim()
          : undefined,
      requiredBins: Array.isArray(parsed.requiredBins)
        ? parsed.requiredBins.map(String).filter(Boolean)
        : undefined
    }
  } catch {
    return {}
  }
}

async function scanLatestRelease() {
  if (!existsSync(DIST_DIR)) return null
  const files = readdirSync(DIST_DIR)
  const releases = new Map()
  const exePattern = /^ToolBox-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)-(Setup|Portable)\.exe$/i
  const patchPattern = /^ToolBox-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)-Patch\.zip$/i

  for (const fileName of files) {
    const exeMatch = fileName.match(exePattern)
    const patchMatch = exeMatch ? null : fileName.match(patchPattern)
    if (!exeMatch && !patchMatch) continue

    const version = exeMatch ? exeMatch[1] : patchMatch[1]
    const kind = exeMatch ? exeMatch[2].toLowerCase() : 'patch'
    const fullPath = path.join(DIST_DIR, fileName)
    const st = statSync(fullPath)
    if (!st.isFile()) continue

    if (!releases.has(version)) {
      releases.set(version, { version, publishedAtMs: st.mtimeMs, artifacts: {} })
    }
    const entry = releases.get(version)
    if (st.mtimeMs > entry.publishedAtMs) entry.publishedAtMs = st.mtimeMs
    entry.artifacts[kind] = { fileName, fullPath, sizeBytes: st.size, mtimeMs: st.mtimeMs }
  }

  if (releases.size === 0) return null
  const sortedVersions = Array.from(releases.keys()).sort((a, b) => compareSemver(b, a))
  const latest = releases.get(sortedVersions[0])

  const notesPath = path.join(DIST_DIR, 'release-notes.txt')
  let notes = `ToolBox v${latest.version} 已发布，支持一键自动更新。`
  if (existsSync(notesPath)) {
    try {
      const raw = readFileSync(notesPath, 'utf-8').trim()
      if (raw) notes = raw
    } catch {
      // Ignore
    }
  }

  const buildArtifactsMap = async (relEntry) => {
    const out = {}
    for (const [kind, info] of Object.entries(relEntry.artifacts)) {
      const sha256 = await computeFileSha256(info.fullPath, info.sizeBytes, info.mtimeMs)
      const extra = kind === 'patch' ? readPatchMeta(DIST_DIR, relEntry.version, info.fullPath) : {}
      out[kind] = {
        fileName: info.fileName,
        url: `/downloads/${encodeURIComponent(info.fileName)}`,
        sizeBytes: info.sizeBytes,
        sha256,
        ...extra
      }
    }
    return out
  }

  const artifacts = await buildArtifactsMap(latest)
  const fullMeta = readFullReleaseMeta(DIST_DIR)

  // If latest release is patch-only, also expose the newest full installer for brand-new users on /
  // and for older clients whose installed version is below minFullVersion
  let latestFull = null
  if (!artifacts.setup && !artifacts.portable) {
    for (const ver of sortedVersions) {
      const candidate = releases.get(ver)
      if (candidate?.artifacts?.setup || candidate?.artifacts?.portable) {
        const fullArtifacts = await buildArtifactsMap(candidate)
        delete fullArtifacts.patch
        latestFull = {
          version: candidate.version,
          publishedAt: new Date(candidate.publishedAtMs).toISOString(),
          artifacts: fullArtifacts
        }
        break
      }
    }
  }

  const minFullVersion = fullMeta.minFullVersion || artifacts.patch?.minFullVersion || undefined
  const requiredBins = fullMeta.requiredBins || artifacts.patch?.requiredBins || undefined
  const updateMode = artifacts.patch ? 'patch' : 'full'

  return {
    version: latest.version,
    publishedAt: new Date(latest.publishedAtMs).toISOString(),
    notes,
    updateMode,
    ...(minFullVersion ? { minFullVersion } : {}),
    ...(requiredBins ? { requiredBins } : {}),
    artifacts,
    latestFull
  }
}

// ============================================================================
// HTTP Helpers
// ============================================================================

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  })
  res.end(JSON.stringify(data))
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        req.destroy()
        reject(new Error('请求体过大（上限 25MB）'))
        return
      }
      chunks.push(chunk)
    })
    req.on('error', reject)
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf-8').trim()
        resolve(raw ? JSON.parse(raw) : {})
      } catch {
        reject(new Error('请求体不是合法的 JSON'))
      }
    })
  })
}

function formatMB(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function renderHtmlPage(release, hostHeader, gitRepos = []) {
  const baseUrl = `http://${hostHeader}`
  const kindLabel = (kind) =>
    kind === 'setup'
      ? 'Windows 标准安装包 (Setup)'
      : kind === 'portable'
        ? 'Windows 单文件便携版 (Portable)'
        : '极速热更新差量包 (Patch · 自动更新专用)'

  const renderArtifactCards = (arts) =>
    Object.entries(arts)
      .map(
        ([kind, item]) => `
        <div class="card">
          <div>
            <div class="title">${kindLabel(kind)}</div>
            <div class="meta">${item.fileName} · ${formatMB(item.sizeBytes)}${item.electronVersion ? ` · Electron v${item.electronVersion}` : ''}</div>
            <div class="hash">SHA-256: ${item.sha256}</div>
          </div>
          <a class="btn" href="${item.url}">下载</a>
        </div>`
      )
      .join('')

  const rows = release
    ? renderArtifactCards(release.artifacts) +
      (release.latestFull
        ? `<div class="notes" style="margin-top:12px;">新电脑首次安装可下载基础安装包 v${release.latestFull.version}（安装启动后将自动 2 秒热更新至 v${release.version}）：</div>${renderArtifactCards(release.latestFull.artifacts)}`
        : '')
    : '<div class="empty">dist/ 目录中暂未发现打包好的安装包，请先执行 pnpm dist:win 或 pnpm dist:patch。</div>'

  const gitHtml =
    gitRepos.length > 0
      ? gitRepos
          .map(
            (r) => `
          <div class="card">
            <div>
              <div class="title">${r.name}.git <span class="ver">${r.empty ? '空仓库' : `${r.branchCount} 分支 · ${r.commitCount} 提交`}</span></div>
              <div class="meta">${r.description || '局域网 Git 协作仓库（克隆免密，推送需 ToolBox 账号）'}</div>
              <div class="hash">git clone ${baseUrl}${r.clonePath}</div>
            </div>
            <a class="btn" href="/git?repo=${encodeURIComponent(r.name)}">浏览代码</a>
          </div>`
          )
          .join('')
      : '<div class="empty">暂无 Git 仓库，可前往 <a href="/git" style="color:#f4f4f6;text-decoration:underline;">Git 协作中心</a> 创建。</div>'

  const marketHtml =
    marketStore.length > 0
      ? marketStore
          .map(
            (p) => `
          <div class="card">
            <div>
              <div class="title">${p.name} <span class="ver">v${p.version}</span></div>
              <div class="meta">${p.description}</div>
              <div class="hash">作者: ${p.authorName} (@${p.authorUsername}) · 运行时: ${p.runtime} · 下载 ${p.downloads} 次</div>
            </div>
            <a class="btn" href="/api/market/plugins/${encodeURIComponent(p.id)}/download">下载 .tbplugin</a>
          </div>`
          )
          .join('')
      : '<div class="empty">插件广场暂无插件。</div>'

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>ToolBox 局域网中心 · 更新、插件广场与 Git 服务</title>
  <style>
    body { margin: 0; background: #09090b; color: #f4f4f6; font-family: -apple-system, 'Segoe UI', 'Microsoft YaHei UI', sans-serif; }
    .wrap { max-width: 760px; margin: 44px auto; padding: 0 20px 60px; }
    h1 { font-size: 20px; font-weight: 600; margin: 0 0 6px; letter-spacing: -0.02em; }
    h2 { font-size: 13px; text-transform: uppercase; letter-spacing: 0.06em; color: #9e9ea9; margin: 28px 0 12px; display: flex; align-items: center; justify-content: space-between; }
    .sub { color: #9e9ea9; font-size: 13px; margin-bottom: 20px; }
    .badge { display: inline-flex; align-items: center; gap: 6px; font-family: monospace; font-size: 12px; padding: 3px 10px; border-radius: 6px; background: #141418; border: 1px solid rgba(255,255,255,0.09); margin-bottom: 16px; }
    .dot { width: 7px; height: 7px; border-radius: 99px; background: #10b981; }
    .card { display: flex; align-items: center; justify-content: space-between; gap: 16px; background: #131317; border: 1px solid rgba(255,255,255,0.08); border-radius: 12px; padding: 14px 18px; margin-bottom: 10px; }
    .title { font-size: 14px; font-weight: 600; }
    .ver { font-family: monospace; font-size: 11px; color: #9e9ea9; font-weight: 400; margin-left: 6px; }
    .meta { font-size: 12px; color: #a1a1aa; margin-top: 4px; }
    .hash { font-family: monospace; font-size: 10.5px; color: #63636e; margin-top: 6px; word-break: break-all; }
    .btn { flex-shrink: 0; text-decoration: none; background: #f4f4f6; color: #09090b; font-size: 12px; font-weight: 600; padding: 7px 14px; border-radius: 8px; }
    .btn:hover { background: #ffffff; }
    .link-sm { text-transform: none; letter-spacing: 0; font-size: 12px; color: #e4e4e7; text-decoration: none; }
    .link-sm:hover { text-decoration: underline; }
    .notes { background: #0e0e11; border: 1px solid rgba(255,255,255,0.07); border-radius: 10px; padding: 12px 14px; font-size: 12.5px; color: #d4d4d8; margin-bottom: 14px; white-space: pre-wrap; }
    .empty { background: #131317; border: 1px dashed rgba(255,255,255,0.14); border-radius: 12px; padding: 24px; text-align: center; color: #9e9ea9; font-size: 13px; }
    code { font-family: monospace; color: #e4e4e7; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="badge"><span class="dot"></span>${release ? `APP v${release.version}` : 'NO APP BUILD'} · ${marketStore.length} PLUGINS · ${gitRepos.length} GIT REPOS · ${usersStore.length} USERS</div>
    <h1>ToolBox 局域网中心服务</h1>
    <div class="sub">客户端服务器地址：<code>${baseUrl}</code> · Git 网页浏览器：<a href="/git" style="color:#f4f4f6;text-decoration:underline;"><code>${baseUrl}/git</code></a></div>

    <h2><span>本地 Git 代码仓库 (${gitRepos.length})</span><a class="link-sm" href="/git">进入 Git 协作中心 →</a></h2>
    ${gitHtml}

    <h2>客户端下载</h2>
    ${release ? `<div class="notes">${release.notes}</div>` : ''}
    ${rows}

    <h2>插件广场 (${marketStore.length})</h2>
    ${marketHtml}
  </div>
</body>
</html>`
}

// ============================================================================
// HTTP Request Router
// ============================================================================

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, HEAD, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')

  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return
  }

  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
  const pathname = url.pathname

  try {
    // ======================================================================
    // Git Smart HTTP Protocol (/git/<repo>[.git]/...)
    // ======================================================================
    if (pathname.startsWith('/git/') && gitService.handleSmartHttp(req, res, url)) {
      return
    }

    // Web Git Browser UI
    if ((pathname === '/git' || pathname === '/git/') && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store'
      })
      res.end(gitService.renderGitBrowserHtml(req.headers.host || `172.168.1.52:${PORT}`))
      return
    }

    // Browser shortcut: /git/<repo> or /git/<repo>.git -> /git?repo=<repo>
    const gitRepoPageMatch = pathname.match(/^\/git\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,63}?)(\.git)?\/?$/)
    if (gitRepoPageMatch && req.method === 'GET') {
      res.writeHead(302, { Location: `/git?repo=${encodeURIComponent(gitRepoPageMatch[1])}` })
      res.end()
      return
    }

    // Health
    if (pathname === '/health' && req.method === 'GET') {
      const [release, gitRepos] = await Promise.all([scanLatestRelease(), gitService.listRepos()])
      return sendJson(res, 200, {
        ok: true,
        uptimeSeconds: Math.round(process.uptime()),
        latestVersion: release?.version ?? null,
        usersCount: usersStore.length,
        pluginsCount: marketStore.length,
        gitAvailable: gitService.available,
        gitReposCount: gitRepos.length
      })
    }

    // ======================================================================
    // Git Web API Endpoints
    // ======================================================================
    const baseUrl = `http://${req.headers.host || `172.168.1.52:${PORT}`}`

    if (pathname === '/api/git/repos' && req.method === 'GET') {
      const repos = await gitService.listRepos(baseUrl)
      return sendJson(res, 200, { available: gitService.available, repos })
    }

    if (pathname === '/api/git/repos' && req.method === 'POST') {
      const auth = authenticateRequest(req)
      if (!auth) return sendJson(res, 401, { error: '请先登录后再创建 Git 仓库' })
      const body = await readJsonBody(req)
      try {
        const created = gitService.createBareRepo(body.name, body.description)
        const repos = await gitService.listRepos(baseUrl)
        const repo = repos.find((r) => r.name === created.name) || created
        return sendJson(res, 201, { ok: true, repo })
      } catch (err) {
        const status = err && typeof err === 'object' && 'statusCode' in err ? err.statusCode : 400
        return sendJson(res, status, { error: err instanceof Error ? err.message : String(err) })
      }
    }

    const gitTreeMatch = pathname.match(/^\/api\/git\/repos\/([^/]+)\/tree$/)
    if (gitTreeMatch && req.method === 'GET') {
      const repoName = decodeURIComponent(gitTreeMatch[1])
      const ref = url.searchParams.get('ref') || 'main'
      const subPath = url.searchParams.get('path') || ''
      const items = await gitService.getRepoTree(repoName, ref, subPath)
      if (!items) return sendJson(res, 404, { error: '仓库不存在' })
      return sendJson(res, 200, { repo: repoName, ref, path: subPath, items })
    }

    const gitBlobMatch = pathname.match(/^\/api\/git\/repos\/([^/]+)\/blob$/)
    if (gitBlobMatch && req.method === 'GET') {
      const repoName = decodeURIComponent(gitBlobMatch[1])
      const ref = url.searchParams.get('ref') || 'main'
      const filePath = url.searchParams.get('path') || ''
      const blob = await gitService.getRepoBlob(repoName, ref, filePath)
      if (!blob) return sendJson(res, 404, { error: '仓库或文件不存在' })
      return sendJson(res, 200, blob)
    }

    const gitCommitMatch = pathname.match(/^\/api\/git\/repos\/([^/]+)\/commit\/([^/]+)$/)
    if (gitCommitMatch && req.method === 'GET') {
      const repoName = decodeURIComponent(gitCommitMatch[1])
      const sha = decodeURIComponent(gitCommitMatch[2])
      const detail = await gitService.getCommitDetail(repoName, sha)
      if (!detail) return sendJson(res, 404, { error: '仓库或提交不存在' })
      return sendJson(res, 200, detail)
    }

    const gitDetailMatch = pathname.match(/^\/api\/git\/repos\/([^/]+)$/)
    if (gitDetailMatch && req.method === 'GET') {
      const repoName = decodeURIComponent(gitDetailMatch[1])
      const branch = url.searchParams.get('branch') || ''
      const detail = await gitService.getRepoDetail(repoName, branch, baseUrl)
      if (!detail) return sendJson(res, 404, { error: '仓库不存在' })
      return sendJson(res, 200, detail)
    }

    // ======================================================================
    // Auth Endpoints
    // ======================================================================
    if (pathname === '/api/auth/register' && req.method === 'POST') {
      const body = await readJsonBody(req)
      const username = String(body.username || '').trim().toLowerCase()
      const password = String(body.password || '')
      const displayName = String(body.displayName || '').trim() || username

      if (!/^[a-z0-9][a-z0-9_-]{2,23}$/.test(username)) {
        return sendJson(res, 400, {
          error: '用户名需为 3~24 位字母、数字、下划线或连字符，且以字母或数字开头'
        })
      }
      if (password.length < 6) {
        return sendJson(res, 400, { error: '密码长度至少为 6 位' })
      }
      if (usersStore.some((u) => u.username === username)) {
        return sendJson(res, 409, { error: '该用户名已被注册，请换一个或直接登录' })
      }

      const salt = crypto.randomBytes(16).toString('hex')
      const user = {
        id: `usr_${crypto.randomBytes(8).toString('hex')}`,
        username,
        displayName,
        bio: '',
        passwordSalt: salt,
        passwordHash: hashPassword(password, salt),
        createdAt: new Date().toISOString()
      }
      usersStore.push(user)
      saveUsers()

      const token = createSessionForUser(user.id)
      return sendJson(res, 201, { token, user: publicUser(user) })
    }

    if (pathname === '/api/auth/login' && req.method === 'POST') {
      const body = await readJsonBody(req)
      const username = String(body.username || '').trim().toLowerCase()
      const password = String(body.password || '')

      const user = usersStore.find((u) => u.username === username)
      if (!user || !verifyPassword(password, user.passwordSalt, user.passwordHash)) {
        return sendJson(res, 401, { error: '用户名或密码错误' })
      }

      const token = createSessionForUser(user.id)
      return sendJson(res, 200, { token, user: publicUser(user) })
    }

    if (pathname === '/api/auth/me' && req.method === 'GET') {
      const auth = authenticateRequest(req)
      if (!auth) return sendJson(res, 401, { error: '未登录或登录已过期' })
      return sendJson(res, 200, { user: publicUser(auth.user) })
    }

    if (pathname === '/api/auth/profile' && req.method === 'PATCH') {
      const auth = authenticateRequest(req)
      if (!auth) return sendJson(res, 401, { error: '请先登录' })
      const body = await readJsonBody(req)
      const displayName = String(body.displayName || '').trim()
      const bio = String(body.bio || '').trim().slice(0, 120)
      if (!displayName) return sendJson(res, 400, { error: '昵称不能为空' })
      auth.user.displayName = displayName.slice(0, 32)
      auth.user.bio = bio
      saveUsers()

      // Sync authorName on user's published plugins
      let changed = false
      for (const p of marketStore) {
        if (p.authorId === auth.user.id) {
          p.authorName = auth.user.displayName
          changed = true
        }
      }
      if (changed) saveMarket()

      return sendJson(res, 200, { user: publicUser(auth.user) })
    }

    if (pathname === '/api/auth/logout' && req.method === 'POST') {
      const auth = authenticateRequest(req)
      if (auth) {
        delete sessionsStore[auth.token]
        saveSessions()
      }
      return sendJson(res, 200, { ok: true })
    }

    // ======================================================================
    // Plugin Marketplace Endpoints
    // ======================================================================
    if (pathname === '/api/market/plugins' && req.method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim().toLowerCase()
      const category = (url.searchParams.get('category') || '').trim()
      const authorId = (url.searchParams.get('authorId') || '').trim()
      const sort = url.searchParams.get('sort') || 'newest'

      let list = marketStore.map((p) => {
        const copy = { ...p }
        delete copy.packageFile
        return copy
      })

      if (category && category !== 'all') {
        list = list.filter((p) => p.category === category)
      }
      if (authorId) {
        list = list.filter((p) => p.authorId === authorId)
      }
      if (q) {
        list = list.filter((p) =>
          [p.id, p.name, p.description, p.authorName, p.authorUsername, p.runtime, ...p.keywords]
            .join(' ')
            .toLowerCase()
            .includes(q)
        )
      }

      if (sort === 'popular') {
        list.sort((a, b) => b.downloads - a.downloads || b.updatedAt.localeCompare(a.updatedAt))
      } else {
        list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      }

      return sendJson(res, 200, { plugins: list, total: list.length })
    }

    if (pathname === '/api/market/plugins/publish' && req.method === 'POST') {
      const auth = authenticateRequest(req)
      if (!auth) return sendJson(res, 401, { error: '请先登录账号后再发布插件' })

      const body = await readJsonBody(req)
      const b64 = String(body.packageBase64 || '')
      const changelog = String(body.changelog || '').trim().slice(0, 300)
      if (!b64) return sendJson(res, 400, { error: '缺少插件包内容 (packageBase64)' })

      const zipBuf = Buffer.from(b64, 'base64')
      const inspected = inspectZipPackageBuffer(zipBuf)
      const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex')

      const existingIdx = marketStore.findIndex((p) => p.id === inspected.manifest.id)
      if (existingIdx !== -1) {
        const existing = marketStore[existingIdx]
        if (existing.authorId !== auth.user.id) {
          return sendJson(res, 403, {
            error: `插件 ID "${inspected.manifest.id}" 已被 @${existing.authorUsername} 发布，请修改 manifest.id 后再发布`
          })
        }
        // Remove old package file if name changed
        const oldPkgPath = path.join(PACKAGES_DIR, existing.packageFile)
        if (existsSync(oldPkgPath)) {
          try {
            unlinkSync(oldPkgPath)
          } catch {
            // Ignore cleanup failure
          }
        }
      }

      const safeVer = inspected.manifest.version.replace(/[^a-zA-Z0-9._-]/g, '') || '1.0.0'
      const pkgFile = `${inspected.manifest.id}-v${safeVer}.tbplugin`
      writeFileSync(path.join(PACKAGES_DIR, pkgFile), zipBuf)

      const now = new Date().toISOString()
      const prev = existingIdx !== -1 ? marketStore[existingIdx] : null
      const record = {
        ...inspected.manifest,
        authorId: auth.user.id,
        authorUsername: auth.user.username,
        authorName: auth.user.displayName,
        downloads: prev ? prev.downloads : 0,
        sizeBytes: zipBuf.length,
        sha256,
        packageFile: pkgFile,
        files: inspected.files,
        changelog: changelog || (prev ? `更新至 v${inspected.manifest.version}` : '首次发布'),
        createdAt: prev ? prev.createdAt : now,
        updatedAt: now
      }

      if (existingIdx !== -1) {
        marketStore[existingIdx] = record
      } else {
        marketStore.unshift(record)
      }
      saveMarket()

      const publicRecord = { ...record }
      delete publicRecord.packageFile
      return sendJson(res, 200, { ok: true, plugin: publicRecord })
    }

    const downloadMatch = pathname.match(/^\/api\/market\/plugins\/([^/]+)\/download$/)
    if (downloadMatch && (req.method === 'GET' || req.method === 'HEAD')) {
      const pluginId = decodeURIComponent(downloadMatch[1])
      const item = marketStore.find((p) => p.id === pluginId)
      if (!item) return sendJson(res, 404, { error: '插件不存在' })
      const pkgPath = path.join(PACKAGES_DIR, item.packageFile)
      if (!existsSync(pkgPath)) return sendJson(res, 404, { error: '插件包文件丢失' })

      const st = statSync(pkgPath)
      if (req.method === 'GET') {
        item.downloads = (item.downloads || 0) + 1
        saveMarket()
      }

      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(st.size),
        'X-Plugin-Sha256': item.sha256,
        'Content-Disposition': `attachment; filename="${encodeURIComponent(item.packageFile)}"`
      })
      if (req.method === 'HEAD') {
        res.end()
        return
      }
      createReadStream(pkgPath).pipe(res)
      return
    }

    const deleteMatch = pathname.match(/^\/api\/market\/plugins\/([^/]+)$/)
    if (deleteMatch && req.method === 'DELETE') {
      const auth = authenticateRequest(req)
      if (!auth) return sendJson(res, 401, { error: '请先登录' })
      const pluginId = decodeURIComponent(deleteMatch[1])
      const idx = marketStore.findIndex((p) => p.id === pluginId)
      if (idx === -1) return sendJson(res, 404, { error: '插件不存在' })
      const item = marketStore[idx]
      if (item.authorId !== auth.user.id) {
        return sendJson(res, 403, { error: '只能下架自己发布的插件' })
      }
      const pkgPath = path.join(PACKAGES_DIR, item.packageFile)
      if (existsSync(pkgPath)) {
        try {
          unlinkSync(pkgPath)
        } catch {
          // Ignore
        }
      }
      marketStore.splice(idx, 1)
      saveMarket()
      return sendJson(res, 200, { ok: true })
    }

    // ======================================================================
    // App Auto-Update Endpoints
    // ======================================================================
    if ((pathname === '/api/latest.json' || pathname === '/latest.json') && req.method === 'GET') {
      const release = await scanLatestRelease()
      if (!release) {
        return sendJson(res, 404, { error: '暂无可用安装包，请先在服务端执行 pnpm dist:win' })
      }
      // If client reports its currentVersion and is older than minFullVersion while latest is
      // a patch-only release, serve latestFull first so it automatically runs full silent install.
      const clientVer = (url.searchParams.get('currentVersion') || '').trim()
      if (
        clientVer &&
        release.minFullVersion &&
        compareSemver(clientVer, release.minFullVersion) < 0 &&
        !release.artifacts.setup &&
        !release.artifacts.portable &&
        release.latestFull
      ) {
        return sendJson(res, 200, {
          ...release,
          version: release.latestFull.version,
          publishedAt: release.latestFull.publishedAt || release.publishedAt,
          updateMode: 'full',
          forceFull: true,
          artifacts: release.latestFull.artifacts
        })
      }
      return sendJson(res, 200, release)
    }

    if (pathname.startsWith('/downloads/') && (req.method === 'GET' || req.method === 'HEAD')) {
      const fileName = decodeURIComponent(pathname.slice('/downloads/'.length))
      if (!fileName || fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) {
        res.writeHead(400)
        res.end('Invalid filename')
        return
      }
      const targetPath = path.join(DIST_DIR, fileName)
      if (!existsSync(targetPath) || !statSync(targetPath).isFile()) {
        res.writeHead(404)
        res.end('File not found')
        return
      }

      const st = statSync(targetPath)
      const range = req.headers.range

      if (range) {
        const match = range.match(/bytes=(\d*)-(\d*)/)
        const start = match?.[1] ? Number(match[1]) : 0
        const end = match?.[2] ? Math.min(Number(match[2]), st.size - 1) : st.size - 1
        if (start >= st.size || start > end) {
          res.writeHead(416, { 'Content-Range': `bytes */${st.size}` })
          res.end()
          return
        }
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${st.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(end - start + 1),
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${encodeURIComponent(fileName)}"`
        })
        if (req.method === 'HEAD') {
          res.end()
          return
        }
        createReadStream(targetPath, { start, end }).pipe(res)
        return
      }

      res.writeHead(200, {
        'Accept-Ranges': 'bytes',
        'Content-Length': String(st.size),
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${encodeURIComponent(fileName)}"`
      })
      if (req.method === 'HEAD') {
        res.end()
        return
      }
      createReadStream(targetPath).pipe(res)
      return
    }

    if (pathname === '/' && req.method === 'GET') {
      const [release, gitRepos] = await Promise.all([scanLatestRelease(), gitService.listRepos()])
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store'
      })
      res.end(renderHtmlPage(release, req.headers.host || `172.168.1.52:${PORT}`, gitRepos))
      return
    }

    res.writeHead(404)
    res.end('Not Found')
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) })
  }
})

server.listen(PORT, HOST, async () => {
  const ifaces = os.networkInterfaces()
  const lanIps = []
  for (const addrs of Object.values(ifaces)) {
    if (!addrs) continue
    for (const a of addrs) {
      if (a.family === 'IPv4' && !a.internal) lanIps.push(a.address)
    }
  }
  const [latest, gitRepos] = await Promise.all([scanLatestRelease(), gitService.listRepos()])
  console.log(`[ToolBox Hub Server] Listening on http://${HOST}:${PORT}`)
  console.log(`[ToolBox Hub Server] App Dist: ${DIST_DIR} (${latest ? `v${latest.version}` : 'none'})`)
  console.log(`[ToolBox Hub Server] Data Dir: ${DATA_DIR} (${usersStore.length} users, ${marketStore.length} market plugins)`)
  console.log(
    `[ToolBox Hub Server] Git Service: ${gitService.available ? 'enabled' : 'unavailable'} | Repos: ${gitService.reposDir} (${gitRepos.map((r) => `${r.name}.git`).join(', ') || 'none'})`
  )
  for (const ip of lanIps) {
    console.log(`  → Hub: http://${ip}:${PORT}/`)
    console.log(`  → Git: http://${ip}:${PORT}/git  (clone: http://${ip}:${PORT}/git/tool-box.git)`)
  }
})
