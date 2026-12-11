import { app, BrowserWindow } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import type {
  ManagedBrowserEvalResult,
  ManagedBrowserProfile,
  ManagedBrowserScreenshotResult,
  ManagedBrowserSnapshot,
  ManagedBrowserTab,
  ManagedBrowserTextResult
} from '@shared/types'
import {
  buildBrowserLaunchArgs,
  buildClickExpression,
  buildFillExpression,
  buildReadTextExpression,
  CdpSessionClient,
  detectSystemChromiumExecutables,
  sanitizeBrowserProfileId,
  validateNavigationUrl
} from './cdp-core'

interface StoredProfileRecord {
  id: string
  name: string
  description?: string
  createdAt: number
  lastUsedAt?: number
}

interface StoredBrowserConfig {
  version: number
  customExecutablePath: string
  profiles: StoredProfileRecord[]
}

interface RunningProfileState {
  profileId: string
  child: ChildProcess
  port: number
  headless: boolean
  startedAt: number
}

const DEFAULT_PROFILE_ID = 'default'
const runningProfiles = new Map<string, RunningProfileState>()

function getConfigPath(): string {
  return path.join(app.getPath('userData'), 'managed-browser-config.json')
}

function getProfilesRootDir(): string {
  const dir = path.join(app.getPath('userData'), 'managed-browser', 'profiles')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

function getProfileUserDataDir(profileId: string): string {
  const safeId = sanitizeBrowserProfileId(profileId)
  const dir = path.join(getProfilesRootDir(), safeId)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

function createDefaultConfig(): StoredBrowserConfig {
  return {
    version: 1,
    customExecutablePath: '',
    profiles: [
      {
        id: DEFAULT_PROFILE_ID,
        name: '默认办公账号',
        description: '供周报填写、内网系统查询、曼波和外部插件共享的持久化登录会话',
        createdAt: Date.now()
      }
    ]
  }
}

function loadConfig(): StoredBrowserConfig {
  const filePath = getConfigPath()
  if (!existsSync(filePath)) {
    const initial = createDefaultConfig()
    saveConfig(initial)
    return initial
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8')) as Partial<StoredBrowserConfig>
    const profiles = Array.isArray(parsed.profiles) ? parsed.profiles : []
    if (!profiles.some((p) => p.id === DEFAULT_PROFILE_ID)) {
      profiles.unshift(createDefaultConfig().profiles[0])
    }
    return {
      version: 1,
      customExecutablePath:
        typeof parsed.customExecutablePath === 'string' ? parsed.customExecutablePath.trim() : '',
      profiles
    }
  } catch {
    const fallback = createDefaultConfig()
    saveConfig(fallback)
    return fallback
  }
}

function saveConfig(cfg: StoredBrowserConfig): void {
  const filePath = getConfigPath()
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, JSON.stringify(cfg, null, 2), 'utf-8')
}

function resolveExecutablePath(cfg: StoredBrowserConfig): {
  executablePath: string | null
  detected: { label: string; path: string }[]
} {
  const detected = detectSystemChromiumExecutables()
  if (cfg.customExecutablePath && existsSync(cfg.customExecutablePath)) {
    return { executablePath: cfg.customExecutablePath, detected }
  }
  return { executablePath: detected[0]?.path ?? null, detected }
}

async function allocateFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => {
        if (port > 0) resolve(port)
        else reject(new Error('无法分配本地调试端口'))
      })
    })
  })
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init?: RequestInit,
  timeoutMs = 3500
): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { ...init, signal: controller.signal })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`)
    }
    return (await res.json()) as T
  } finally {
    clearTimeout(timer)
  }
}

async function fetchCdpTabs(port: number): Promise<ManagedBrowserTab[]> {
  try {
    const list = await fetchJsonWithTimeout<
      Array<{
        id?: string
        title?: string
        url?: string
        type?: string
        webSocketDebuggerUrl?: string
      }>
    >(`http://127.0.0.1:${port}/json/list`, undefined, 2500)

    if (!Array.isArray(list)) return []
    return list
      .filter((t) => t && t.type === 'page' && typeof t.id === 'string')
      .filter((t) => !(t.url || '').startsWith('devtools://'))
      .map((t) => ({
        id: t.id!,
        title: t.title || '(无标题)',
        url: t.url || 'about:blank',
        type: t.type || 'page',
        webSocketDebuggerUrl: t.webSocketDebuggerUrl
      }))
  } catch {
    return []
  }
}

async function isPortResponsive(port: number): Promise<boolean> {
  try {
    await fetchJsonWithTimeout(`http://127.0.0.1:${port}/json/version`, undefined, 1500)
    return true
  } catch {
    return false
  }
}

async function buildSnapshotAsync(): Promise<ManagedBrowserSnapshot> {
  const cfg = loadConfig()
  const { executablePath, detected } = resolveExecutablePath(cfg)

  const profiles: ManagedBrowserProfile[] = []
  for (const rec of cfg.profiles) {
    const running = runningProfiles.get(rec.id)
    let isAlive = false
    let tabsCount = 0
    if (running && running.child.exitCode === null && !running.child.killed) {
      const tabs = await fetchCdpTabs(running.port)
      isAlive = tabs.length > 0 || (await isPortResponsive(running.port))
      tabsCount = tabs.length
      if (!isAlive) {
        runningProfiles.delete(rec.id)
      }
    } else if (running) {
      runningProfiles.delete(rec.id)
    }

    profiles.push({
      id: rec.id,
      name: rec.name,
      description: rec.description,
      createdAt: rec.createdAt,
      lastUsedAt: rec.lastUsedAt,
      userDataDir: getProfileUserDataDir(rec.id),
      running: isAlive,
      headless: isAlive ? running?.headless : undefined,
      port: isAlive ? running?.port : undefined,
      pid: isAlive ? running?.child.pid : undefined,
      tabsCount: isAlive ? tabsCount : 0
    })
  }

  return {
    executablePath,
    customExecutablePath: cfg.customExecutablePath,
    detectedExecutables: detected,
    profiles
  }
}

function broadcastSnapshot(): void {
  void buildSnapshotAsync().then((snapshot) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('browser:changed', snapshot)
      }
    }
  })
}

export async function getManagedBrowserSnapshot(): Promise<ManagedBrowserSnapshot> {
  return await buildSnapshotAsync()
}

export async function updateManagedBrowserConfig(patch: {
  customExecutablePath?: string
}): Promise<ManagedBrowserSnapshot> {
  const cfg = loadConfig()
  if (typeof patch.customExecutablePath === 'string') {
    cfg.customExecutablePath = patch.customExecutablePath.trim()
  }
  saveConfig(cfg)
  const snapshot = await buildSnapshotAsync()
  broadcastSnapshot()
  return snapshot
}

export async function createBrowserProfile(input: {
  id?: string
  name: string
  description?: string
}): Promise<{
  ok: boolean
  profile?: ManagedBrowserProfile
  snapshot?: ManagedBrowserSnapshot
  error?: string
}> {
  const name = String(input.name || '').trim()
  if (!name) return { ok: false, error: '配置名称不能为空' }

  let id = ''
  try {
    id = input.id?.trim()
      ? sanitizeBrowserProfileId(input.id)
      : sanitizeBrowserProfileId(`profile-${Date.now().toString(36)}`)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }

  const cfg = loadConfig()
  if (cfg.profiles.some((p) => p.id === id)) {
    return { ok: false, error: `配置 ID "${id}" 已存在` }
  }

  const record: StoredProfileRecord = {
    id,
    name,
    description: input.description?.trim() || undefined,
    createdAt: Date.now()
  }
  cfg.profiles.push(record)
  saveConfig(cfg)
  getProfileUserDataDir(id)

  const snapshot = await buildSnapshotAsync()
  broadcastSnapshot()
  return {
    ok: true,
    profile: snapshot.profiles.find((p) => p.id === id),
    snapshot
  }
}

export async function deleteBrowserProfile(
  profileId: string
): Promise<{ ok: boolean; snapshot?: ManagedBrowserSnapshot; error?: string }> {
  const id = String(profileId || '').trim()
  if (!id || id === DEFAULT_PROFILE_ID) {
    return { ok: false, error: '默认办公账号配置不可删除' }
  }
  await stopBrowserProfile(id)

  const cfg = loadConfig()
  cfg.profiles = cfg.profiles.filter((p) => p.id !== id)
  saveConfig(cfg)

  try {
    const dir = path.join(getProfilesRootDir(), sanitizeBrowserProfileId(id))
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true })
    }
  } catch {
    // ignore cleanup lock error
  }

  const snapshot = await buildSnapshotAsync()
  broadcastSnapshot()
  return { ok: true, snapshot }
}

async function waitForCdpReady(child: ChildProcess, port: number, timeoutMs = 12_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let exitedCode: number | null = null
  const onExit = (code: number | null) => {
    exitedCode = code ?? -1
  }
  child.once('exit', onExit)
  try {
    while (Date.now() < deadline) {
      if (exitedCode !== null) {
        throw new Error(
          `浏览器进程提前退出 (code=${exitedCode})，请确认浏览器可执行路径有效且无残留锁`
        )
      }
      if (await isPortResponsive(port)) {
        return
      }
      await new Promise((r) => setTimeout(r, 180))
    }
    throw new Error(`等待浏览器 CDP 端口 ${port} 就绪超时`)
  } finally {
    child.removeListener('exit', onExit)
  }
}

export async function stopBrowserProfile(profileId: string): Promise<ManagedBrowserSnapshot> {
  const id = String(profileId || DEFAULT_PROFILE_ID).trim() || DEFAULT_PROFILE_ID
  const state = runningProfiles.get(id)
  if (state) {
    runningProfiles.delete(id)
    try {
      if (state.child.exitCode === null && !state.child.killed) {
        state.child.kill()
      }
    } catch {
      // ignore kill error
    }
    // Brief grace delay so profile lock file is released
    await new Promise((r) => setTimeout(r, 250))
  }
  const snapshot = await buildSnapshotAsync()
  broadcastSnapshot()
  return snapshot
}

export async function launchBrowserProfile(
  profileId: string,
  options?: { headless?: boolean; url?: string }
): Promise<{
  ok: boolean
  port?: number
  snapshot?: ManagedBrowserSnapshot
  error?: string
}> {
  const id = String(profileId || DEFAULT_PROFILE_ID).trim() || DEFAULT_PROFILE_ID
  const cfg = loadConfig()
  const rec = cfg.profiles.find((p) => p.id === id)
  if (!rec) {
    return { ok: false, error: `未找到浏览器配置: ${id}` }
  }

  const { executablePath } = resolveExecutablePath(cfg)
  if (!executablePath) {
    return {
      ok: false,
      error: '未检测到系统安装的 Edge 或 Chrome，请在「设置 → 托管浏览器」手动指定浏览器路径'
    }
  }

  const requestedHeadless = options?.headless ?? false
  const existing = runningProfiles.get(id)
  if (existing && existing.child.exitCode === null && !existing.child.killed) {
    if (await isPortResponsive(existing.port)) {
      // If user explicitly requests headed mode while running headless, restart in headed mode so they can log in
      if (!requestedHeadless && existing.headless) {
        await stopBrowserProfile(id)
      } else {
        if (options?.url) {
          await createNewTabOnPort(existing.port, options.url).catch(() => {})
        }
        rec.lastUsedAt = Date.now()
        saveConfig(cfg)
        const snapshot = await buildSnapshotAsync()
        broadcastSnapshot()
        return { ok: true, port: existing.port, snapshot }
      }
    } else {
      runningProfiles.delete(id)
    }
  }

  let safeStartUrl: string | undefined
  if (options?.url) {
    try {
      safeStartUrl = validateNavigationUrl(options.url)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  const port = await allocateFreePort()
  const userDataDir = getProfileUserDataDir(id)
  const launchArgs = buildBrowserLaunchArgs({
    port,
    userDataDir,
    headless: requestedHeadless,
    startUrl: safeStartUrl
  })

  let child: ChildProcess
  try {
    child = spawn(executablePath, launchArgs, {
      stdio: 'ignore',
      detached: false,
      windowsHide: requestedHeadless
    })
  } catch (err) {
    return { ok: false, error: `启动浏览器失败: ${err instanceof Error ? err.message : String(err)}` }
  }

  const state: RunningProfileState = {
    profileId: id,
    child,
    port,
    headless: requestedHeadless,
    startedAt: Date.now()
  }
  runningProfiles.set(id, state)

  child.once('exit', () => {
    if (runningProfiles.get(id)?.child === child) {
      runningProfiles.delete(id)
      broadcastSnapshot()
    }
  })

  try {
    await waitForCdpReady(child, port, 12_000)
  } catch (err) {
    runningProfiles.delete(id)
    try {
      child.kill()
    } catch {
      // ignore
    }
    broadcastSnapshot()
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }

  rec.lastUsedAt = Date.now()
  saveConfig(cfg)
  const snapshot = await buildSnapshotAsync()
  broadcastSnapshot()
  return { ok: true, port, snapshot }
}

async function ensureRunningPort(
  profileId?: string,
  defaultHeadless = true
): Promise<{ port: number; profileId: string }> {
  const id = String(profileId || DEFAULT_PROFILE_ID).trim() || DEFAULT_PROFILE_ID
  const existing = runningProfiles.get(id)
  if (existing && existing.child.exitCode === null && !existing.child.killed) {
    if (await isPortResponsive(existing.port)) {
      return { port: existing.port, profileId: id }
    }
    runningProfiles.delete(id)
  }

  const launched = await launchBrowserProfile(id, { headless: defaultHeadless })
  if (!launched.ok || !launched.port) {
    throw new Error(launched.error || `启动浏览器配置 ${id} 失败`)
  }
  return { port: launched.port, profileId: id }
}

async function createNewTabOnPort(port: number, rawUrl: string): Promise<ManagedBrowserTab> {
  const safeUrl = validateNavigationUrl(rawUrl)
  const endpoint = `http://127.0.0.1:${port}/json/new?${encodeURIComponent(safeUrl)}`

  // Chromium 115+ prefers PUT for /json/new; fallback to GET if older build rejects PUT
  for (const method of ['PUT', 'GET'] as const) {
    try {
      const created = await fetchJsonWithTimeout<{
        id?: string
        title?: string
        url?: string
        type?: string
        webSocketDebuggerUrl?: string
      }>(endpoint, { method }, 5000)

      if (created?.id) {
        return {
          id: created.id,
          title: created.title || '(加载中)',
          url: created.url || safeUrl,
          type: created.type || 'page',
          webSocketDebuggerUrl: created.webSocketDebuggerUrl
        }
      }
    } catch {
      // try next method
    }
  }

  // Fallback: reuse first tab and navigate via CDP Page.navigate
  const tabs = await fetchCdpTabs(port)
  const first = tabs.find((t) => t.webSocketDebuggerUrl)
  if (!first?.webSocketDebuggerUrl) {
    throw new Error('无法创建新标签页，也未找到可用页面会话')
  }
  const client = new CdpSessionClient()
  try {
    await client.connect(first.webSocketDebuggerUrl)
    await client.navigate(safeUrl, 800)
    return { ...first, url: safeUrl }
  } finally {
    client.close()
  }
}

async function pickTargetTab(port: number, tabId?: string): Promise<ManagedBrowserTab> {
  const tabs = await fetchCdpTabs(port)
  if (tabs.length === 0) {
    throw new Error('当前浏览器配置没有打开任何可用标签页，请先调用 openPage 打开网址')
  }
  if (tabId) {
    const matched = tabs.find((t) => t.id === tabId)
    if (matched) return matched
    throw new Error(`未找到指定标签页: ${tabId}`)
  }
  const nonBlank = tabs.find((t) => t.url && t.url !== 'about:blank' && t.webSocketDebuggerUrl)
  return nonBlank || tabs[0]
}

async function withTabCdp<T>(
  port: number,
  tabId: string | undefined,
  fn: (client: CdpSessionClient, tab: ManagedBrowserTab) => Promise<T>
): Promise<T> {
  const tab = await pickTargetTab(port, tabId)
  if (!tab.webSocketDebuggerUrl) {
    throw new Error(`标签页 "${tab.title}" 未暴露 CDP WebSocket 地址`)
  }
  const client = new CdpSessionClient()
  try {
    await client.connect(tab.webSocketDebuggerUrl, 10_000)
    return await fn(client, tab)
  } finally {
    client.close()
  }
}

export async function listBrowserTabs(
  profileId?: string
): Promise<{ ok: boolean; tabs: ManagedBrowserTab[]; error?: string }> {
  const id = String(profileId || DEFAULT_PROFILE_ID).trim() || DEFAULT_PROFILE_ID
  const state = runningProfiles.get(id)
  if (!state || state.child.exitCode !== null || state.child.killed) {
    return { ok: true, tabs: [] }
  }
  const tabs = await fetchCdpTabs(state.port)
  return { ok: true, tabs }
}

export async function openBrowserPage(
  profileId: string,
  url: string,
  options?: { headless?: boolean; waitMs?: number }
): Promise<{ ok: boolean; tab?: ManagedBrowserTab; error?: string }> {
  try {
    const safeUrl = validateNavigationUrl(url)
    const { port } = await ensureRunningPort(profileId, options?.headless ?? true)
    const existingTabs = await fetchCdpTabs(port)

    // Reuse an existing about:blank tab to prevent cluttering tabs
    const blankTab = existingTabs.find(
      (t) => t.url === 'about:blank' && Boolean(t.webSocketDebuggerUrl)
    )
    let tab: ManagedBrowserTab
    if (blankTab?.webSocketDebuggerUrl) {
      const client = new CdpSessionClient()
      try {
        await client.connect(blankTab.webSocketDebuggerUrl, 10_000)
        await client.navigate(safeUrl, options?.waitMs ?? 1500)
      } finally {
        client.close()
      }
      const refreshed = await fetchCdpTabs(port)
      tab = refreshed.find((t) => t.id === blankTab.id) ?? { ...blankTab, url: safeUrl }
    } else {
      tab = await createNewTabOnPort(port, safeUrl)
      const waitMs = Math.max(200, Math.min(10_000, options?.waitMs ?? 1500))
      await new Promise((r) => setTimeout(r, waitMs))
      const refreshed = await fetchCdpTabs(port)
      tab = refreshed.find((t) => t.id === tab.id) ?? tab
    }

    broadcastSnapshot()
    return { ok: true, tab }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function readBrowserPageText(
  profileId: string,
  options?: { tabId?: string; url?: string; selector?: string; maxLength?: number }
): Promise<ManagedBrowserTextResult> {
  try {
    let targetTabId = options?.tabId
    if (options?.url) {
      const safeUrl = validateNavigationUrl(options.url)
      const { port } = await ensureRunningPort(profileId, true)
      const tabs = await fetchCdpTabs(port)
      const exact = tabs.find((t) => t.url === safeUrl && Boolean(t.webSocketDebuggerUrl))
      if (exact) {
        targetTabId = exact.id
      } else {
        const opened = await openBrowserPage(profileId, safeUrl, { headless: true, waitMs: 1800 })
        if (!opened.ok || !opened.tab) {
          return { ok: false, error: opened.error || '打开目标网址失败' }
        }
        targetTabId = opened.tab.id
      }
    }

    const { port } = await ensureRunningPort(profileId, true)
    return await withTabCdp(port, targetTabId, async (client, tab) => {
      const expr = buildReadTextExpression(options?.selector, options?.maxLength ?? 8000)
      const raw = (await client.evaluate(expr, { awaitPromise: true })) as
        | { ok?: boolean; title?: string; url?: string; text?: string; truncated?: boolean; error?: string }
        | undefined

      if (!raw || raw.ok === false) {
        return {
          ok: false,
          tabId: tab.id,
          url: raw?.url || tab.url,
          title: raw?.title || tab.title,
          error: raw?.error || '未能提取页面正文'
        }
      }

      return {
        ok: true,
        tabId: tab.id,
        url: raw.url || tab.url,
        title: raw.title || tab.title,
        text: raw.text || '',
        truncated: Boolean(raw.truncated)
      }
    })
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function evalBrowserScript(
  profileId: string,
  expression: string,
  options?: { tabId?: string; awaitPromise?: boolean }
): Promise<ManagedBrowserEvalResult> {
  try {
    if (!String(expression || '').trim()) {
      return { ok: false, error: 'expression 不能为空' }
    }
    const { port } = await ensureRunningPort(profileId, true)
    return await withTabCdp(port, options?.tabId, async (client, tab) => {
      const value = await client.evaluate(expression, {
        awaitPromise: options?.awaitPromise !== false
      })
      return {
        ok: true,
        value,
        tabId: tab.id,
        url: tab.url,
        title: tab.title
      }
    })
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function clickBrowserSelector(
  profileId: string,
  selector: string,
  options?: { tabId?: string }
): Promise<{ ok: boolean; matched?: boolean; error?: string }> {
  try {
    if (!String(selector || '').trim()) {
      return { ok: false, matched: false, error: 'selector 不能为空' }
    }
    const { port } = await ensureRunningPort(profileId, true)
    return await withTabCdp(port, options?.tabId, async (client) => {
      const res = (await client.evaluate(buildClickExpression(selector))) as
        | { ok?: boolean; matched?: boolean; error?: string }
        | undefined
      return {
        ok: Boolean(res?.ok),
        matched: Boolean(res?.matched),
        error: res?.error
      }
    })
  } catch (err) {
    return { ok: false, matched: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function fillBrowserSelector(
  profileId: string,
  selector: string,
  value: string,
  options?: { tabId?: string }
): Promise<{ ok: boolean; matched?: boolean; error?: string }> {
  try {
    if (!String(selector || '').trim()) {
      return { ok: false, matched: false, error: 'selector 不能为空' }
    }
    const { port } = await ensureRunningPort(profileId, true)
    return await withTabCdp(port, options?.tabId, async (client) => {
      const res = (await client.evaluate(buildFillExpression(selector, value))) as
        | { ok?: boolean; matched?: boolean; error?: string }
        | undefined
      return {
        ok: Boolean(res?.ok),
        matched: Boolean(res?.matched),
        error: res?.error
      }
    })
  } catch (err) {
    return { ok: false, matched: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function captureBrowserScreenshot(
  profileId: string,
  options?: { tabId?: string; fullPage?: boolean }
): Promise<ManagedBrowserScreenshotResult> {
  try {
    const { port } = await ensureRunningPort(profileId, true)
    return await withTabCdp(port, options?.tabId, async (client, tab) => {
      const dataUrl = await client.captureScreenshot(Boolean(options?.fullPage))
      return {
        ok: true,
        tabId: tab.id,
        url: tab.url,
        title: tab.title,
        dataUrl
      }
    })
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function disposeManagedBrowserService(): void {
  for (const [, state] of runningProfiles) {
    try {
      if (state.child.exitCode === null && !state.child.killed) {
        state.child.kill()
      }
    } catch {
      // ignore
    }
  }
  runningProfiles.clear()
}
