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
import { fileURLToPath } from 'node:url'
import { createGitService } from './git-http.mjs'
import { renderAdminPage } from './admin-page.mjs'
import { renderHubLandingPage } from './hub-page.mjs'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const HUB_ASSETS_DIR = path.join(SCRIPT_DIR, 'hub-assets')
const RESOURCES_DIR = path.resolve(SCRIPT_DIR, '..', 'resources')
const ASSET_MIME_MAP = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
}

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
const AVATARS_DIR = path.join(DATA_DIR, 'uploads', 'avatars')
const USERS_FILE = path.join(DATA_DIR, 'users.json')
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json')
const MARKET_FILE = path.join(DATA_DIR, 'marketplace.json')
const CONTRIBUTORS_FILE = path.join(DATA_DIR, 'contributors.json')
const ADMIN_CONFIG_FILE = path.join(DATA_DIR, 'admin-config.json')

mkdirSync(PACKAGES_DIR, { recursive: true })
mkdirSync(AVATARS_DIR, { recursive: true })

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

const VALID_ACCENTS = new Set(['amber', 'emerald', 'sky', 'violet', 'rose'])
const AVATAR_MIME_TO_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif'
}

let adminConfig = (() => {
  const envAdmins = String(process.env.TOOLBOX_ADMIN_USERS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
  const loaded = readJsonStore(ADMIN_CONFIG_FILE, null)
  if (loaded && Array.isArray(loaded.adminUsernames) && loaded.adminUsernames.length > 0) {
    const merged = Array.from(new Set([...loaded.adminUsernames.map((s) => String(s).trim().toLowerCase()), ...envAdmins]))
    return { adminUsernames: merged }
  }
  const defaults = ['172412593', 'zenghaoran', ...envAdmins]
  if (usersStore.length > 0 && !usersStore.some((u) => defaults.includes(String(u.username).toLowerCase()))) {
    defaults.unshift(String(usersStore[0].username).toLowerCase())
  }
  const init = { adminUsernames: Array.from(new Set(defaults)) }
  writeJsonStore(ADMIN_CONFIG_FILE, init)
  return init
})()

let contributorsStore = (() => {
  if (existsSync(CONTRIBUTORS_FILE)) {
    const loaded = readJsonStore(CONTRIBUTORS_FILE, [])
    return Array.isArray(loaded) ? loaded : []
  }
  // Bootstrap cleanly from top real plugin contributors (editable anytime in /admin)
  const counts = new Map()
  for (const p of marketStore) {
    if (!p.authorUsername || p.authorUsername === 'toolbox') continue
    const key = String(p.authorUsername).toLowerCase()
    const prev = counts.get(key) || { handle: p.authorUsername, name: p.authorName || p.authorUsername, count: 0 }
    prev.count += 1
    counts.set(key, prev)
  }
  const sorted = Array.from(counts.values()).sort((a, b) => b.count - a.count).slice(0, 4)
  const now = new Date().toISOString()
  const seeded = sorted.map((item, idx) => ({
    id: `ctb_${crypto.randomBytes(6).toString('hex')}`,
    name: item.name,
    handle: item.handle,
    role: idx === 0 ? '核心作者 · 架构维护' : '核心贡献者 · 插件研发',
    bio: idx === 0 ? '主导 ToolBox 桌面底座架构、运行环境与高频效率插件开发。' : '参与 ToolBox 团队效率插件生态共建与体验打磨。',
    avatarUrl: '',
    accent: idx === 0 ? 'amber' : idx === 1 ? 'sky' : 'emerald',
    featured: true,
    order: idx,
    tags: idx === 0 ? ['核心架构', '插件生态', '自动更新'] : ['插件贡献', '团队效率'],
    createdAt: now,
    updatedAt: now
  }))
  writeJsonStore(CONTRIBUTORS_FILE, seeded)
  return seeded
})()

function saveUsers() {
  writeJsonStore(USERS_FILE, usersStore)
}
function saveSessions() {
  writeJsonStore(SESSIONS_FILE, sessionsStore)
}
function saveMarket() {
  writeJsonStore(MARKET_FILE, marketStore)
}
function saveContributors() {
  writeJsonStore(CONTRIBUTORS_FILE, contributorsStore)
}
function saveAdminConfig() {
  writeJsonStore(ADMIN_CONFIG_FILE, adminConfig)
}

function isAdminUser(user) {
  if (!user || !user.username) return false
  return adminConfig.adminUsernames.includes(String(user.username).trim().toLowerCase())
}

function authenticateAdmin(req, res) {
  const auth = authenticateRequest(req)
  if (!auth) {
    sendJson(res, 401, { error: '请先登录管理员账号' })
    return null
  }
  if (!isAdminUser(auth.user)) {
    sendJson(res, 403, { error: `账号 @${auth.user.username} 没有后台管理权限，请联系管理员授权` })
    return null
  }
  return auth
}

function enrichContributors(list = contributorsStore) {
  const statsByHandle = new Map()
  for (const p of marketStore) {
    const key = String(p.authorUsername || '').trim().toLowerCase()
    if (!key) continue
    const cur = statsByHandle.get(key) || { pluginCount: 0, pluginDownloads: 0 }
    cur.pluginCount += 1
    cur.pluginDownloads += Number(p.downloads) || 0
    statsByHandle.set(key, cur)
  }
  return [...list]
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
    .map((c) => {
      const stats = statsByHandle.get(String(c.handle || '').trim().toLowerCase()) || {
        pluginCount: 0,
        pluginDownloads: 0
      }
      return {
        ...c,
        tags: Array.isArray(c.tags) ? c.tags : [],
        pluginCount: stats.pluginCount,
        pluginDownloads: stats.pluginDownloads
      }
    })
}

function sanitizeContributorInput(body, existing = null) {
  const name = String(body.name ?? existing?.name ?? '').trim().slice(0, 32)
  if (!name) throw new Error('展示昵称不能为空')
  const handle = String(body.handle ?? existing?.handle ?? '')
    .trim()
    .replace(/^@+/, '')
    .slice(0, 32)
  const role = String(body.role ?? existing?.role ?? '核心贡献者').trim().slice(0, 48)
  const bio = String(body.bio ?? existing?.bio ?? '').trim().slice(0, 140)
  const rawAvatar = String(body.avatarUrl ?? existing?.avatarUrl ?? '').trim().slice(0, 500)
  const avatarUrl =
    !rawAvatar ||
    rawAvatar.startsWith('/uploads/avatars/') ||
    /^https?:\/\//i.test(rawAvatar)
      ? rawAvatar
      : existing?.avatarUrl || ''
  const accentRaw = String(body.accent ?? existing?.accent ?? 'amber').trim()
  const accent = VALID_ACCENTS.has(accentRaw) ? accentRaw : 'amber'
  const featured = typeof body.featured === 'boolean' ? body.featured : existing ? existing.featured !== false : true
  const rawTags = Array.isArray(body.tags)
    ? body.tags
    : typeof body.tags === 'string'
      ? body.tags.split(/[,，]/)
      : existing?.tags || []
  const tags = rawTags
    .map((t) => String(t || '').trim().slice(0, 16))
    .filter(Boolean)
    .slice(0, 4)

  return { name, handle, role, bio, avatarUrl, accent, featured, tags }
}

function cleanupLocalAvatarIfUnused(avatarUrl, excludingId = null) {
  if (!avatarUrl || !avatarUrl.startsWith('/uploads/avatars/')) return
  const stillUsed = contributorsStore.some((c) => c.id !== excludingId && c.avatarUrl === avatarUrl)
  if (stillUsed) return
  const fileName = path.basename(avatarUrl)
  const fullPath = path.resolve(AVATARS_DIR, fileName)
  const baseWithSep = path.resolve(AVATARS_DIR) + path.sep
  if (fullPath.startsWith(baseWithSep) && existsSync(fullPath)) {
    try {
      unlinkSync(fullPath)
    } catch {
      // ignore
    }
  }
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

function renderHtmlPage(release, hostHeader, gitRepos = []) {
  return renderHubLandingPage({
    release,
    hostHeader,
    gitRepos,
    marketStore,
    usersCount: usersStore.length,
    contributors: enrichContributors(contributorsStore)
  })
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

    // Web Admin Portal UI
    if ((pathname === '/admin' || pathname === '/admin/') && req.method === 'GET') {
      const hint = adminConfig.adminUsernames.slice(0, 3).map((u) => `@${u}`).join(' / ')
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store'
      })
      res.end(renderAdminPage({ hostHeader: req.headers.host || `172.168.1.52:${PORT}`, adminHint: hint }))
      return
    }

    // Uploaded Contributor Avatars (/uploads/avatars/<file>)
    if (pathname.startsWith('/uploads/avatars/') && (req.method === 'GET' || req.method === 'HEAD')) {
      const fileName = decodeURIComponent(pathname.slice('/uploads/avatars/'.length))
      if (!fileName || fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) {
        res.writeHead(400)
        res.end('Invalid avatar path')
        return
      }
      const resolved = path.resolve(AVATARS_DIR, fileName)
      const baseWithSep = path.resolve(AVATARS_DIR) + path.sep
      if (!resolved.startsWith(baseWithSep) || !existsSync(resolved) || !statSync(resolved).isFile()) {
        res.writeHead(404)
        res.end('Avatar not found')
        return
      }
      const st = statSync(resolved)
      const ext = path.extname(resolved).toLowerCase()
      res.writeHead(200, {
        'Content-Type': ASSET_MIME_MAP[ext] || 'application/octet-stream',
        'Content-Length': String(st.size),
        'Cache-Control': 'public, max-age=86400'
      })
      if (req.method === 'HEAD') {
        res.end()
        return
      }
      createReadStream(resolved).pipe(res)
      return
    }

    // Public Contributors API
    if (pathname === '/api/contributors' && req.method === 'GET') {
      return sendJson(res, 200, { contributors: enrichContributors(contributorsStore) })
    }

    // ======================================================================
    // Admin Management API Endpoints (/api/admin/*)
    // ======================================================================
    if (pathname === '/api/admin/bootstrap' && req.method === 'GET') {
      const auth = authenticateAdmin(req, res)
      if (!auth) return
      const [release, gitRepos] = await Promise.all([scanLatestRelease(), gitService.listRepos()])
      const totalDownloads = marketStore.reduce((s, p) => s + (Number(p.downloads) || 0), 0)
      return sendJson(res, 200, {
        me: publicUser(auth.user),
        overview: {
          uptimeSeconds: Math.round(process.uptime()),
          latestVersion: release?.version ?? null,
          updateMode: release?.updateMode ?? 'full',
          releaseNotes: release?.notes ?? '',
          pluginsCount: marketStore.length,
          totalDownloads,
          usersCount: usersStore.length,
          gitReposCount: gitRepos.length
        },
        contributors: enrichContributors(contributorsStore),
        plugins: marketStore.map((p) => {
          const copy = { ...p }
          delete copy.packageFile
          return copy
        }),
        users: usersStore.map(publicUser),
        adminUsernames: adminConfig.adminUsernames
      })
    }

    if (pathname === '/api/admin/upload-avatar' && req.method === 'POST') {
      const auth = authenticateAdmin(req, res)
      if (!auth) return
      const body = await readJsonBody(req)
      const dataUrl = String(body.dataUrl || '').trim()
      const match = dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i)
      if (!match) {
        return sendJson(res, 400, { error: '仅支持上传 PNG / JPG / WEBP / GIF 格式图片' })
      }
      const mime = match[1].toLowerCase()
      const ext = AVATAR_MIME_TO_EXT[mime] || 'png'
      const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64')
      if (buf.length === 0 || buf.length > 4 * 1024 * 1024) {
        return sendJson(res, 400, { error: '头像图片大小需在 4 MB 以内' })
      }
      const fileName = `av_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}.${ext}`
      writeFileSync(path.join(AVATARS_DIR, fileName), buf)
      return sendJson(res, 200, { ok: true, avatarUrl: `/uploads/avatars/${fileName}`, sizeBytes: buf.length })
    }

    if (pathname === '/api/admin/contributors' && req.method === 'POST') {
      const auth = authenticateAdmin(req, res)
      if (!auth) return
      const body = await readJsonBody(req)
      let clean
      try {
        clean = sanitizeContributorInput(body)
      } catch (err) {
        return sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
      }
      const now = new Date().toISOString()
      const maxOrder = contributorsStore.reduce((m, c) => Math.max(m, Number(c.order) || 0), -1)
      const record = {
        id: `ctb_${crypto.randomBytes(6).toString('hex')}`,
        ...clean,
        order: maxOrder + 1,
        createdAt: now,
        updatedAt: now
      }
      contributorsStore.push(record)
      saveContributors()
      return sendJson(res, 201, { ok: true, contributor: record, contributors: enrichContributors(contributorsStore) })
    }

    if (pathname === '/api/admin/contributors/reorder' && req.method === 'POST') {
      const auth = authenticateAdmin(req, res)
      if (!auth) return
      const body = await readJsonBody(req)
      const ids = Array.isArray(body.ids) ? body.ids.map(String) : []
      const rank = new Map(ids.map((id, i) => [id, i]))
      let tail = ids.length
      for (const c of contributorsStore) {
        c.order = rank.has(c.id) ? rank.get(c.id) : tail++
      }
      contributorsStore.sort((a, b) => a.order - b.order)
      saveContributors()
      return sendJson(res, 200, { ok: true, contributors: enrichContributors(contributorsStore) })
    }

    const adminCtbMatch = pathname.match(/^\/api\/admin\/contributors\/([^/]+)$/)
    if (adminCtbMatch && req.method === 'PATCH') {
      const auth = authenticateAdmin(req, res)
      if (!auth) return
      const id = decodeURIComponent(adminCtbMatch[1])
      const idx = contributorsStore.findIndex((c) => c.id === id)
      if (idx === -1) return sendJson(res, 404, { error: '未找到该核心贡献者' })
      const body = await readJsonBody(req)
      const existing = contributorsStore[idx]
      let clean
      try {
        clean = sanitizeContributorInput(body, existing)
      } catch (err) {
        return sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
      }
      const oldAvatar = existing.avatarUrl
      const updated = {
        ...existing,
        ...clean,
        updatedAt: new Date().toISOString()
      }
      contributorsStore[idx] = updated
      saveContributors()
      if (oldAvatar && oldAvatar !== updated.avatarUrl) {
        cleanupLocalAvatarIfUnused(oldAvatar, updated.id)
      }
      return sendJson(res, 200, { ok: true, contributor: updated, contributors: enrichContributors(contributorsStore) })
    }

    if (adminCtbMatch && req.method === 'DELETE') {
      const auth = authenticateAdmin(req, res)
      if (!auth) return
      const id = decodeURIComponent(adminCtbMatch[1])
      const idx = contributorsStore.findIndex((c) => c.id === id)
      if (idx === -1) return sendJson(res, 404, { error: '未找到该核心贡献者' })
      const [removed] = contributorsStore.splice(idx, 1)
      contributorsStore.forEach((c, i) => {
        c.order = i
      })
      saveContributors()
      if (removed?.avatarUrl) cleanupLocalAvatarIfUnused(removed.avatarUrl, null)
      return sendJson(res, 200, { ok: true, contributors: enrichContributors(contributorsStore) })
    }

    const adminDelPluginMatch = pathname.match(/^\/api\/admin\/plugins\/([^/]+)$/)
    if (adminDelPluginMatch && req.method === 'DELETE') {
      const auth = authenticateAdmin(req, res)
      if (!auth) return
      const pluginId = decodeURIComponent(adminDelPluginMatch[1])
      const idx = marketStore.findIndex((p) => p.id === pluginId)
      if (idx === -1) return sendJson(res, 404, { error: '插件不存在' })
      const item = marketStore[idx]
      if (item.packageFile) {
        const pkgPath = path.join(PACKAGES_DIR, item.packageFile)
        if (existsSync(pkgPath)) {
          try {
            unlinkSync(pkgPath)
          } catch {
            // ignore
          }
        }
      }
      marketStore.splice(idx, 1)
      saveMarket()
      return sendJson(res, 200, { ok: true })
    }

    const adminUserRoleMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/role$/)
    if (adminUserRoleMatch && req.method === 'PATCH') {
      const auth = authenticateAdmin(req, res)
      if (!auth) return
      const uid = decodeURIComponent(adminUserRoleMatch[1])
      const targetUser = usersStore.find((u) => u.id === uid)
      if (!targetUser) return sendJson(res, 404, { error: '用户不存在' })
      const body = await readJsonBody(req)
      const uname = String(targetUser.username).toLowerCase()
      const nextAdmin = Boolean(body.isAdmin)
      if (nextAdmin) {
        if (!adminConfig.adminUsernames.includes(uname)) {
          adminConfig.adminUsernames.push(uname)
        }
      } else {
        const remaining = adminConfig.adminUsernames.filter((x) => x !== uname)
        if (remaining.length === 0) {
          return sendJson(res, 400, { error: '至少需要保留一位后台管理员' })
        }
        adminConfig.adminUsernames = remaining
      }
      saveAdminConfig()
      return sendJson(res, 200, { ok: true, adminUsernames: adminConfig.adminUsernames })
    }

    // Static Hub Assets (/assets/* and /favicon.ico)
    if ((pathname === '/favicon.ico' || pathname === '/assets/icon.png') && (req.method === 'GET' || req.method === 'HEAD')) {
      const target =
        pathname === '/favicon.ico' && existsSync(path.join(RESOURCES_DIR, 'icon.ico'))
          ? path.join(RESOURCES_DIR, 'icon.ico')
          : path.join(RESOURCES_DIR, 'icon.png')
      if (!existsSync(target)) {
        res.writeHead(404)
        res.end('Not Found')
        return
      }
      const st = statSync(target)
      const mime = target.endsWith('.ico') ? 'image/x-icon' : 'image/png'
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': String(st.size),
        'Cache-Control': 'public, max-age=3600'
      })
      if (req.method === 'HEAD') {
        res.end()
        return
      }
      createReadStream(target).pipe(res)
      return
    }

    if (pathname.startsWith('/assets/') && (req.method === 'GET' || req.method === 'HEAD')) {
      const rel = decodeURIComponent(pathname.slice('/assets/'.length)).replace(/\\/g, '/')
      if (!rel || rel.startsWith('/') || rel.split('/').includes('..')) {
        res.writeHead(400)
        res.end('Invalid asset path')
        return
      }
      const resolved = path.resolve(HUB_ASSETS_DIR, rel)
      const baseWithSep = path.resolve(HUB_ASSETS_DIR) + path.sep
      if (!resolved.startsWith(baseWithSep) || !existsSync(resolved) || !statSync(resolved).isFile()) {
        res.writeHead(404)
        res.end('Asset not found')
        return
      }
      const st = statSync(resolved)
      const ext = path.extname(resolved).toLowerCase()
      res.writeHead(200, {
        'Content-Type': ASSET_MIME_MAP[ext] || 'application/octet-stream',
        'Content-Length': String(st.size),
        'Cache-Control': 'public, max-age=3600'
      })
      if (req.method === 'HEAD') {
        res.end()
        return
      }
      createReadStream(resolved).pipe(res)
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
    console.log(`  → Hub:   http://${ip}:${PORT}/`)
    console.log(`  → Admin: http://${ip}:${PORT}/admin`)
    console.log(`  → Git:   http://${ip}:${PORT}/git  (clone: http://${ip}:${PORT}/git/tool-box.git)`)
  }
})
