import { app } from 'electron'
import { zipSync } from 'fflate'
import crypto from 'node:crypto'
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import type {
  HubAuthResult,
  HubAuthState,
  HubPublishResult,
  HubUser,
  MarketListResult,
  MarketPetInstallResult,
  MarketPetItem,
  MarketPetListResult,
  MarketPetPublishInput,
  MarketPetPublishResult,
  MarketPluginItem,
  PluginInstallResult
} from '@shared/types'
import {
  buildPluginZipBuffer,
  inspectPluginPackagePath,
  installPluginFromPath
} from './external-plugins'
import { MAX_PET_GLB_BYTES, validateGlbBuffer } from './pet-model-store'
import { importPetGlbFromBytes, listPetCustomModels } from './pet-service'
import { getUpdateStatus } from './updater-service'

interface StoredSession {
  token: string | null
  user: HubUser | null
}

let sessionCache: StoredSession | null = null

function getSessionPath(): string {
  return path.join(app.getPath('userData'), 'hub-session.json')
}

function loadSession(): StoredSession {
  if (sessionCache) return sessionCache
  try {
    const p = getSessionPath()
    if (existsSync(p)) {
      const parsed = JSON.parse(readFileSync(p, 'utf-8')) as Partial<StoredSession>
      sessionCache = {
        token: typeof parsed.token === 'string' ? parsed.token : null,
        user: parsed.user ?? null
      }
      return sessionCache
    }
  } catch {
    // Ignore corrupt session
  }
  sessionCache = { token: null, user: null }
  return sessionCache
}

function saveSession(next: StoredSession): void {
  sessionCache = next
  try {
    writeFileSync(getSessionPath(), JSON.stringify(next, null, 2), 'utf-8')
  } catch {
    // Ignore write failures
  }
}

function getHubBaseUrl(): string {
  return getUpdateStatus().serverUrl.trim().replace(/\/+$/, '')
}

function hubRequest<T>(
  method: string,
  endpoint: string,
  options?: { body?: unknown; token?: string | null; timeoutMs?: number }
): Promise<{ status: number; data: T }> {
  return new Promise((resolve, reject) => {
    const base = getHubBaseUrl()
    const target = new URL(endpoint, `${base}/`)
    const client = target.protocol === 'https:' ? https : http

    const payload = options?.body !== undefined ? JSON.stringify(options.body) : undefined
    const headers: Record<string, string> = {}
    if (payload !== undefined) {
      headers['Content-Type'] = 'application/json; charset=utf-8'
      headers['Content-Length'] = String(Buffer.byteLength(payload, 'utf-8'))
    }
    if (options?.token) {
      headers['Authorization'] = `Bearer ${options.token}`
    }

    const req = client.request(
      target,
      {
        method,
        headers,
        timeout: options?.timeoutMs ?? 20_000
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf-8')
          try {
            const data = raw ? (JSON.parse(raw) as T) : ({} as T)
            resolve({ status: res.statusCode ?? 500, data })
          } catch {
            resolve({
              status: res.statusCode ?? 500,
              data: { error: raw || `HTTP ${res.statusCode}` } as unknown as T
            })
          }
        })
      }
    )

    req.on('timeout', () => req.destroy(new Error('连接团队中心服务器超时')))
    req.on('error', (err) => reject(err))
    if (payload !== undefined) req.write(payload)
    req.end()
  })
}

function hubDownloadBuffer(
  endpoint: string
): Promise<{ status: number; buffer: Buffer; sha256Header: string | null }> {
  return new Promise((resolve, reject) => {
    const base = getHubBaseUrl()
    const target = new URL(endpoint, `${base}/`)
    const client = target.protocol === 'https:' ? https : http

    const req = client.get(target, { timeout: 30_000 }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => {
        const shaHeader = res.headers['x-plugin-sha256']
        resolve({
          status: res.statusCode ?? 500,
          buffer: Buffer.concat(chunks),
          sha256Header: typeof shaHeader === 'string' ? shaHeader : null
        })
      })
    })
    req.on('timeout', () => req.destroy(new Error('下载插件包超时')))
    req.on('error', reject)
  })
}

export async function getHubAuth(): Promise<HubAuthState> {
  const sess = loadSession()
  const serverUrl = getHubBaseUrl()

  if (!sess.token) {
    return { loggedIn: false, serverUrl, user: null }
  }

  try {
    const { status, data } = await hubRequest<{ user?: HubUser; error?: string }>(
      'GET',
      '/api/auth/me',
      { token: sess.token, timeoutMs: 5000 }
    )
    if (status === 200 && data.user) {
      saveSession({ token: sess.token, user: data.user })
      return { loggedIn: true, serverUrl, user: data.user }
    }
    if (status === 401) {
      saveSession({ token: null, user: null })
      return { loggedIn: false, serverUrl, user: null }
    }
  } catch {
    // Keep cached user when server is temporarily unreachable
  }

  return { loggedIn: Boolean(sess.user), serverUrl, user: sess.user }
}

export async function registerHubAccount(payload: {
  username: string
  password: string
  displayName?: string
}): Promise<HubAuthResult> {
  try {
    const { status, data } = await hubRequest<{
      token?: string
      user?: HubUser
      error?: string
    }>('POST', '/api/auth/register', { body: payload })

    if ((status === 200 || status === 201) && data.token && data.user) {
      saveSession({ token: data.token, user: data.user })
      return { ok: true, user: data.user }
    }
    return { ok: false, error: data.error || `注册失败 (HTTP ${status})` }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function loginHubAccount(payload: {
  username: string
  password: string
}): Promise<HubAuthResult> {
  try {
    const { status, data } = await hubRequest<{
      token?: string
      user?: HubUser
      error?: string
    }>('POST', '/api/auth/login', { body: payload })

    if (status === 200 && data.token && data.user) {
      saveSession({ token: data.token, user: data.user })
      return { ok: true, user: data.user }
    }
    return { ok: false, error: data.error || `登录失败 (HTTP ${status})` }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function logoutHubAccount(): Promise<void> {
  const sess = loadSession()
  if (sess.token) {
    await hubRequest('POST', '/api/auth/logout', { token: sess.token }).catch(() => undefined)
  }
  saveSession({ token: null, user: null })
}

export async function updateHubProfile(payload: {
  displayName: string
  bio: string
}): Promise<HubAuthResult> {
  const sess = loadSession()
  if (!sess.token) return { ok: false, error: '请先登录账号' }

  try {
    const { status, data } = await hubRequest<{ user?: HubUser; error?: string }>(
      'PATCH',
      '/api/auth/profile',
      { body: payload, token: sess.token }
    )
    if (status === 200 && data.user) {
      saveSession({ token: sess.token, user: data.user })
      return { ok: true, user: data.user }
    }
    return { ok: false, error: data.error || `更新资料失败 (HTTP ${status})` }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function listMarketPlugins(params?: {
  q?: string
  category?: string
  sort?: 'popular' | 'newest'
  authorId?: string
}): Promise<MarketListResult> {
  const serverUrl = getHubBaseUrl()
  const qs = new URLSearchParams()
  if (params?.q) qs.set('q', params.q)
  if (params?.category) qs.set('category', params.category)
  if (params?.sort) qs.set('sort', params.sort)
  if (params?.authorId) qs.set('authorId', params.authorId)
  const suffix = qs.toString() ? `?${qs.toString()}` : ''

  try {
    const { status, data } = await hubRequest<{ plugins?: MarketPluginItem[]; error?: string }>(
      'GET',
      `/api/market/plugins${suffix}`
    )
    if (status === 200 && Array.isArray(data.plugins)) {
      return { ok: true, serverUrl, plugins: data.plugins }
    }
    return {
      ok: false,
      serverUrl,
      plugins: [],
      error: data.error || `获取广场列表失败 (HTTP ${status})`
    }
  } catch (err) {
    return {
      ok: false,
      serverUrl,
      plugins: [],
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

async function uploadZipBufferToMarket(
  zipBuffer: Buffer,
  changelog?: string
): Promise<HubPublishResult> {
  const sess = loadSession()
  if (!sess.token) {
    return { ok: false, error: '请先登录账号后再发布插件' }
  }

  try {
    const { status, data } = await hubRequest<{
      ok?: boolean
      plugin?: MarketPluginItem
      error?: string
    }>('POST', '/api/market/plugins/publish', {
      token: sess.token,
      timeoutMs: 60_000,
      body: {
        packageBase64: zipBuffer.toString('base64'),
        changelog: changelog || ''
      }
    })

    if (status === 200 && data.ok && data.plugin) {
      return { ok: true, plugin: data.plugin }
    }
    return { ok: false, error: data.error || `发布失败 (HTTP ${status})` }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function publishLocalPluginToMarket(payload: {
  pluginId: string
  changelog?: string
}): Promise<HubPublishResult> {
  const built = await buildPluginZipBuffer(payload.pluginId)
  if (!built.ok || !built.buffer) {
    return { ok: false, error: built.error || '打包本地插件失败' }
  }
  return await uploadZipBufferToMarket(built.buffer, payload.changelog)
}

async function collectDirForZip(
  dir: string,
  prefix = '',
  out: Record<string, Uint8Array> = {}
): Promise<Record<string, Uint8Array>> {
  const entries = await readdir(dir, { withFileTypes: true })
  for (const e of entries) {
    if (e.name === '__pycache__' || e.name === '.venv' || e.name === 'node_modules') continue
    const full = path.join(dir, e.name)
    const rel = prefix ? `${prefix}/${e.name}` : e.name
    if (e.isDirectory()) {
      await collectDirForZip(full, rel, out)
    } else if (e.isFile()) {
      out[rel] = new Uint8Array(await readFile(full))
    }
  }
  return out
}

export async function publishPackageFileToMarket(payload: {
  filePath: string
  changelog?: string
}): Promise<HubPublishResult> {
  try {
    const inspected = await inspectPluginPackagePath(payload.filePath)
    if (!inspected.ok) {
      return { ok: false, error: inspected.error || '插件包校验失败' }
    }

    let zipBuf: Buffer
    const st = statSync(payload.filePath)
    if (st.isDirectory()) {
      const files = await collectDirForZip(payload.filePath)
      zipBuf = Buffer.from(zipSync(files, { level: 6 }))
    } else if (payload.filePath.toLowerCase().endsWith('.json')) {
      const raw = JSON.parse(await readFile(payload.filePath, 'utf-8')) as {
        manifest: Record<string, unknown>
        files?: Record<string, string>
      }
      const zipFiles: Record<string, Uint8Array> = {
        'manifest.json': new Uint8Array(Buffer.from(JSON.stringify(raw.manifest, null, 2), 'utf-8'))
      }
      if (raw.files) {
        for (const [k, v] of Object.entries(raw.files)) {
          zipFiles[k] = new Uint8Array(Buffer.from(v, 'utf-8'))
        }
      }
      zipBuf = Buffer.from(zipSync(zipFiles, { level: 6 }))
    } else {
      zipBuf = await readFile(payload.filePath)
    }

    return await uploadZipBufferToMarket(zipBuf, payload.changelog)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function installMarketPlugin(pluginId: string): Promise<PluginInstallResult> {
  const tempDir = path.join(os.tmpdir(), 'toolbox-market-downloads')
  await mkdir(tempDir, { recursive: true })
  const tempPkg = path.join(tempDir, `mkt_${Date.now()}_${pluginId.replace(/[^a-zA-Z0-9_-]/g, '')}.tbplugin`)

  try {
    const { status, buffer, sha256Header } = await hubDownloadBuffer(
      `/api/market/plugins/${encodeURIComponent(pluginId)}/download`
    )
    if (status !== 200 || buffer.length === 0) {
      return { ok: false, error: `下载插件失败 (HTTP ${status})` }
    }

    if (sha256Header) {
      const actual = crypto.createHash('sha256').update(buffer).digest('hex')
      if (actual.toLowerCase() !== sha256Header.toLowerCase()) {
        return { ok: false, error: '插件包 SHA-256 校验失败，已中止安装' }
      }
    }

    await writeFile(tempPkg, buffer)
    return await installPluginFromPath(tempPkg)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  } finally {
    unlink(tempPkg).catch(() => undefined)
  }
}

export async function deleteMarketPlugin(
  pluginId: string
): Promise<{ ok: boolean; error?: string }> {
  const sess = loadSession()
  if (!sess.token) return { ok: false, error: '请先登录账号' }

  try {
    const { status, data } = await hubRequest<{ ok?: boolean; error?: string }>(
      'DELETE',
      `/api/market/plugins/${encodeURIComponent(pluginId)}`,
      { token: sess.token }
    )
    if (status === 200 && data.ok) {
      return { ok: true }
    }
    return { ok: false, error: data.error || `下架失败 (HTTP ${status})` }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

// ============================================================================
// 3D Desktop Pet Marketplace Client
// ============================================================================

function normalizeMarketPetUrls(item: MarketPetItem, serverUrl: string): MarketPetItem {
  if (!item.thumbnailUrl) return item
  const thumb = item.thumbnailUrl.startsWith('http')
    ? item.thumbnailUrl
    : `${serverUrl}${item.thumbnailUrl.startsWith('/') ? '' : '/'}${item.thumbnailUrl}`
  return { ...item, thumbnailUrl: thumb }
}

function hubStreamUploadFile<T>(
  endpoint: string,
  filePath: string,
  token: string
): Promise<{ status: number; data: T }> {
  return new Promise((resolve, reject) => {
    const base = getHubBaseUrl()
    const target = new URL(endpoint, `${base}/`)
    const client = target.protocol === 'https:' ? https : http
    const size = statSync(filePath).size

    const req = client.request(
      target,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(size)
        },
        timeout: 120_000
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf-8')
          try {
            const data = raw ? (JSON.parse(raw) as T) : ({} as T)
            resolve({ status: res.statusCode ?? 500, data })
          } catch {
            resolve({
              status: res.statusCode ?? 500,
              data: { error: raw || `HTTP ${res.statusCode}` } as unknown as T
            })
          }
        })
      }
    )

    req.on('timeout', () => req.destroy(new Error('上传宠物模型超时')))
    req.on('error', reject)
    const src = createReadStream(filePath)
    src.on('error', (err) => {
      req.destroy(err)
      reject(err)
    })
    src.pipe(req)
  })
}

function hubDownloadBinaryWithHeaders(endpoint: string): Promise<{
  status: number
  buffer: Buffer
  headers: http.IncomingHttpHeaders
}> {
  return new Promise((resolve, reject) => {
    const base = getHubBaseUrl()
    const target = new URL(endpoint, `${base}/`)
    const client = target.protocol === 'https:' ? https : http

    const req = client.get(target, { timeout: 120_000 }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 500,
          buffer: Buffer.concat(chunks),
          headers: res.headers
        })
      })
    })
    req.on('timeout', () => req.destroy(new Error('下载宠物模型超时')))
    req.on('error', reject)
  })
}

export async function listMarketPets(params?: {
  q?: string
  tag?: string
  sort?: 'popular' | 'newest'
  authorId?: string
}): Promise<MarketPetListResult> {
  const serverUrl = getHubBaseUrl()
  const qs = new URLSearchParams()
  if (params?.q) qs.set('q', params.q)
  if (params?.tag && params.tag !== 'all') qs.set('tag', params.tag)
  if (params?.sort) qs.set('sort', params.sort)
  if (params?.authorId) qs.set('authorId', params.authorId)
  const suffix = qs.toString() ? `?${qs.toString()}` : ''

  try {
    const { status, data } = await hubRequest<{ pets?: MarketPetItem[]; error?: string }>(
      'GET',
      `/api/market/pets${suffix}`,
      { timeoutMs: 10_000 }
    )
    if (status === 200 && Array.isArray(data.pets)) {
      return {
        ok: true,
        serverUrl,
        pets: data.pets.map((p) => normalizeMarketPetUrls(p, serverUrl))
      }
    }
    return {
      ok: false,
      serverUrl,
      pets: [],
      error: data.error || `拉取宠物市场失败 (HTTP ${status})`
    }
  } catch (err) {
    return {
      ok: false,
      serverUrl,
      pets: [],
      error: `无法连接团队宠物市场 (${serverUrl}): ${err instanceof Error ? err.message : String(err)}`
    }
  }
}

export async function publishMarketPet(
  payload: MarketPetPublishInput
): Promise<MarketPetPublishResult> {
  const sess = loadSession()
  if (!sess.token) return { ok: false, error: '请先登录团队账号后再发布宠物' }

  const name = String(payload.name || '').trim()
  if (!name) return { ok: false, error: '请填写宠物名称' }

  let srcPath = String(payload.filePath || '').trim()
  if (!srcPath && payload.modelId) {
    const found = listPetCustomModels().find((m) => m.id === payload.modelId)
    if (found) srcPath = found.filePath
  }
  if (!srcPath || !existsSync(srcPath)) {
    return { ok: false, error: '找不到要发布的 .glb 模型文件' }
  }

  try {
    const st = statSync(srcPath)
    if (!st.isFile()) return { ok: false, error: '所选路径不是有效文件' }
    if (st.size > MAX_PET_GLB_BYTES) {
      return { ok: false, error: '模型文件超过 100 MB 上限' }
    }
    const checkBuf = await readFile(srcPath)
    const valid = validateGlbBuffer(checkBuf)
    if (!valid.ok) {
      return { ok: false, error: valid.error }
    }

    const qs = new URLSearchParams()
    qs.set('name', name)
    if (payload.description?.trim()) qs.set('description', payload.description.trim())
    if (Array.isArray(payload.tags) && payload.tags.length > 0) {
      qs.set('tags', payload.tags.map((t) => t.trim()).filter(Boolean).join(','))
    }
    if (typeof payload.yawOffsetDeg === 'number' && Number.isFinite(payload.yawOffsetDeg)) {
      qs.set('yawOffsetDeg', String(Math.round(payload.yawOffsetDeg)))
    }
    if (payload.petId?.trim()) qs.set('petId', payload.petId.trim())

    const { status, data } = await hubStreamUploadFile<{
      ok?: boolean
      pet?: MarketPetItem
      error?: string
    }>(`/api/market/pets/publish?${qs.toString()}`, srcPath, sess.token)

    if (status !== 200 || !data.ok || !data.pet) {
      return { ok: false, error: data.error || `发布宠物失败 (HTTP ${status})` }
    }

    let finalPet = data.pet
    if (payload.thumbnailDataUrl && payload.thumbnailDataUrl.startsWith('data:image/')) {
      try {
        const thumbRes = await hubRequest<{
          ok?: boolean
          pet?: MarketPetItem
          error?: string
        }>('POST', `/api/market/pets/${encodeURIComponent(finalPet.id)}/thumbnail`, {
          token: sess.token,
          body: { dataUrl: payload.thumbnailDataUrl },
          timeoutMs: 25_000
        })
        if (thumbRes.status === 200 && thumbRes.data.ok && thumbRes.data.pet) {
          finalPet = thumbRes.data.pet
        }
      } catch {
        // Non-fatal: model itself already published cleanly
      }
    }

    return { ok: true, pet: normalizeMarketPetUrls(finalPet, getHubBaseUrl()) }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function installMarketPet(
  petId: string,
  options?: { activate?: boolean }
): Promise<MarketPetInstallResult> {
  try {
    const { status, buffer, headers } = await hubDownloadBinaryWithHeaders(
      `/api/market/pets/${encodeURIComponent(petId)}/download`
    )
    if (status !== 200 || buffer.length === 0) {
      return { ok: false, error: `下载宠物模型失败 (HTTP ${status})` }
    }

    const shaHeader = typeof headers['x-pet-sha256'] === 'string' ? headers['x-pet-sha256'] : null
    if (shaHeader) {
      const actual = crypto.createHash('sha256').update(buffer).digest('hex')
      if (actual.toLowerCase() !== shaHeader.toLowerCase()) {
        return { ok: false, error: '宠物模型 SHA-256 校验失败，已中止导入' }
      }
    }

    const rawNameHeader =
      typeof headers['x-pet-name'] === 'string' ? headers['x-pet-name'] : `${petId}.glb`
    let displayName = rawNameHeader
    try {
      displayName = decodeURIComponent(rawNameHeader)
    } catch {
      // keep raw
    }
    if (!displayName.toLowerCase().endsWith('.glb')) {
      displayName = `${displayName}.glb`
    }

    const yawHeader = typeof headers['x-pet-yaw'] === 'string' ? Number(headers['x-pet-yaw']) : NaN
    const imported = importPetGlbFromBytes(buffer, displayName, {
      activate: options?.activate !== false,
      yawOffsetDeg: Number.isFinite(yawHeader) ? yawHeader : undefined
    })

    if (!imported.ok) {
      return { ok: false, error: imported.error || '导入宠物模型失败' }
    }

    return {
      ok: true,
      deduplicated: imported.deduplicated,
      entry: imported.entry,
      snapshot: imported.snapshot
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function deleteMarketPet(
  petId: string
): Promise<{ ok: boolean; error?: string }> {
  const sess = loadSession()
  if (!sess.token) return { ok: false, error: '请先登录账号' }

  try {
    const { status, data } = await hubRequest<{ ok?: boolean; error?: string }>(
      'DELETE',
      `/api/market/pets/${encodeURIComponent(petId)}`,
      { token: sess.token }
    )
    if (status === 200 && data.ok) {
      return { ok: true }
    }
    return { ok: false, error: data.error || `下架宠物失败 (HTTP ${status})` }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
