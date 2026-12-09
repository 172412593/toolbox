import { app } from 'electron'
import { execFile, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, readdir, readFile, readlink, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import type { NodeEnvInfo, PythonStreamEvent } from '@shared/types'
import { resolveManagedBinary } from './bin-resolver'
import { registerExternalChild, unregisterExternalChild } from './python-runner'

const execFileAsync = promisify(execFile)

const DEFAULT_NPM_REGISTRY = 'https://registry.npmmirror.com'
const READY_MARKER_FILE = '.tb-deps-ready.json'

type PackageManagerKind = 'pnpm' | 'bun' | 'npm'

interface ResolvedManager {
  kind: PackageManagerKind
  command: string
  bundled: boolean
  version: string | null
  resolvedPath: string | null
}

const inFlightInstalls = new Map<string, Promise<EnsureNodeDepsResult>>()

export interface EnsureNodeDepsResult {
  ok: boolean
  hasDependencies: boolean
  cacheHit?: boolean
  nodeModulesDir?: string
  managerUsed?: PackageManagerKind
  error?: string
  cancelled?: boolean
}

export function getNodeDepsRootDir(): string {
  return path.join(app.getPath('userData'), 'node-deps')
}

export function getPnpmStoreDir(): string {
  return path.join(app.getPath('userData'), 'pnpm-store')
}

export function getEffectiveNpmRegistry(): string {
  return (
    process.env.TOOLBOX_NPM_REGISTRY?.trim() ||
    process.env.NPM_CONFIG_REGISTRY?.trim() ||
    DEFAULT_NPM_REGISTRY
  )
}

function sanitizeSlug(raw: string): string {
  return String(raw || 'plugin')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'plugin'
}

function isValidNpmPackageName(name: string): boolean {
  const trimmed = name.trim()
  if (!trimmed || trimmed.length > 214) return false
  if (trimmed.includes('..') || /[\s;|&$`<>]/.test(trimmed)) return false
  return /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(trimmed)
}

function isValidVersionRange(range: string): boolean {
  const trimmed = range.trim()
  if (!trimmed || trimmed.length > 128) return false
  if (/^(?:file:|link:|portal:)/i.test(trimmed)) return false
  if (/[\r\n;|&$`<>]/.test(trimmed)) return false
  return true
}

/**
 * Normalizes manifest.nodeDependencies from either:
 * - Record<string, string> (e.g. { "marked": "^15.0.0" })
 * - string[] shorthand (e.g. ["marked@^15.0.0", "@types/node", "lodash"])
 */
export function normalizeNodeDependencies(raw: unknown): Record<string, string> | undefined {
  if (!raw) return undefined
  const out: Record<string, string> = {}

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item !== 'string') continue
      const spec = item.trim()
      if (!spec) continue
      let name = spec
      let version = 'latest'
      if (spec.startsWith('@')) {
        const atIdx = spec.indexOf('@', 1)
        if (atIdx !== -1) {
          name = spec.slice(0, atIdx).trim()
          version = spec.slice(atIdx + 1).trim() || 'latest'
        }
      } else {
        const atIdx = spec.indexOf('@')
        if (atIdx !== -1) {
          name = spec.slice(0, atIdx).trim()
          version = spec.slice(atIdx + 1).trim() || 'latest'
        }
      }
      if (isValidNpmPackageName(name) && isValidVersionRange(version)) {
        out[name] = version
      }
    }
  } else if (typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const name = k.trim()
      const version = String(v ?? 'latest').trim() || 'latest'
      if (isValidNpmPackageName(name) && isValidVersionRange(version)) {
        out[name] = version
      }
    }
  }

  const keys = Object.keys(out).sort()
  if (keys.length === 0) return undefined
  const sorted: Record<string, string> = {}
  for (const k of keys) sorted[k] = out[k]
  return sorted
}

/**
 * Merges `<pluginDir>/package.json` dependencies with `manifest.nodeDependencies` (manifest wins).
 */
export async function collectPluginNodeDependencies(
  pluginDir: string,
  manifestDeps?: Record<string, string>
): Promise<Record<string, string> | null> {
  let pkgDeps: Record<string, string> | undefined
  const pkgJsonPath = path.join(pluginDir, 'package.json')
  if (existsSync(pkgJsonPath)) {
    try {
      const raw = JSON.parse(await readFile(pkgJsonPath, 'utf-8')) as {
        dependencies?: unknown
      }
      pkgDeps = normalizeNodeDependencies(raw.dependencies)
    } catch {
      // Ignore malformed package.json
    }
  }

  const merged = normalizeNodeDependencies({
    ...(pkgDeps ?? {}),
    ...(manifestDeps ?? {})
  })
  return merged ?? null
}

async function probeCmd(
  cmd: string,
  args: string[]
): Promise<{ ok: boolean; output: string | null }> {
  try {
    const useShell = process.platform === 'win32' && !cmd.toLowerCase().endsWith('.exe')
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      timeout: 8000,
      windowsHide: true,
      shell: useShell
    })
    const out = (stdout || stderr || '').trim()
    return { ok: true, output: out || null }
  } catch {
    return { ok: false, output: null }
  }
}

async function locateOnSystemPath(cmd: string): Promise<string | null> {
  const locator = process.platform === 'win32' ? 'where.exe' : 'which'
  const res = await probeCmd(locator, [cmd])
  if (!res.ok || !res.output) return null
  return res.output.split(/\r?\n/)[0]?.trim() || null
}

async function resolvePackageManager(): Promise<ResolvedManager | null> {
  // 1. Bundled standalone pnpm.exe in resources/bin/
  const pnpmBin = resolveManagedBinary('pnpm')
  if (pnpmBin.bundled && pnpmBin.bundledPath) {
    const ver = await probeCmd(pnpmBin.bundledPath, ['--version'])
    if (ver.ok) {
      return {
        kind: 'pnpm',
        command: pnpmBin.bundledPath,
        bundled: true,
        version: ver.output?.split(/\r?\n/)[0]?.trim() ?? null,
        resolvedPath: pnpmBin.bundledPath
      }
    }
  }

  // 2. Fallback to system pnpm -> bun -> npm
  for (const kind of ['pnpm', 'bun', 'npm'] as const) {
    const ver = await probeCmd(kind, ['--version'])
    if (ver.ok) {
      const sysPath = await locateOnSystemPath(kind)
      return {
        kind,
        command: kind,
        bundled: false,
        version: ver.output?.split(/\r?\n/)[0]?.trim() ?? null,
        resolvedPath: sysPath
      }
    }
  }

  return null
}

async function computeDirSizeBytes(dirPath: string): Promise<number> {
  if (!existsSync(dirPath)) return 0
  let total = 0
  const stack: string[] = [dirPath]
  while (stack.length > 0) {
    const cur = stack.pop()!
    let entries
    try {
      entries = await readdir(cur, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(cur, entry.name)
      try {
        if (entry.isSymbolicLink()) continue
        if (entry.isDirectory()) {
          stack.push(full)
        } else if (entry.isFile()) {
          const st = await stat(full)
          total += st.size
        }
      } catch {
        // Ignore transient or locked files
      }
    }
  }
  return total
}

export async function getNodeEnv(): Promise<NodeEnvInfo> {
  const manager = await resolvePackageManager()
  const cacheDir = getNodeDepsRootDir()
  let cachedEnvCount = 0
  if (existsSync(cacheDir)) {
    try {
      const entries = await readdir(cacheDir, { withFileTypes: true })
      cachedEnvCount = entries.filter((e) => e.isDirectory()).length
    } catch {
      cachedEnvCount = 0
    }
  }
  const cacheSizeBytes = await computeDirSizeBytes(cacheDir)

  return {
    nodeVersion: process.versions.node || process.version,
    managerAvailable: Boolean(manager),
    managerName: manager?.kind ?? null,
    managerBundled: Boolean(manager?.bundled),
    managerVersion: manager?.version ?? null,
    managerPath: manager?.resolvedPath ?? null,
    registry: getEffectiveNpmRegistry(),
    cacheDir,
    cachedEnvCount,
    cacheSizeBytes
  }
}

export async function clearNodeDepsCache(): Promise<{
  ok: boolean
  removedEnvs: number
  error?: string
}> {
  const cacheDir = getNodeDepsRootDir()
  const storeDir = getPnpmStoreDir()
  let removedEnvs = 0
  try {
    if (existsSync(cacheDir)) {
      const entries = await readdir(cacheDir, { withFileTypes: true })
      removedEnvs = entries.filter((e) => e.isDirectory()).length
      await rm(cacheDir, { recursive: true, force: true })
    }
    if (existsSync(storeDir)) {
      await rm(storeDir, { recursive: true, force: true })
    }
    return { ok: true, removedEnvs }
  } catch (err) {
    return {
      ok: false,
      removedEnvs,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export async function cleanupPluginNodeDepsCache(pluginId: string): Promise<void> {
  const cacheDir = getNodeDepsRootDir()
  if (!existsSync(cacheDir)) return
  const prefix = `${sanitizeSlug(pluginId)}-`
  try {
    const entries = await readdir(cacheDir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name.startsWith(prefix)) {
        await rm(path.join(cacheDir, entry.name), { recursive: true, force: true }).catch(() => {})
      }
    }
  } catch {
    // Ignore cleanup errors
  }
}

async function linkPluginNodeModules(pluginDir: string, cacheNodeModulesDir: string): Promise<void> {
  const linkPath = path.join(pluginDir, 'node_modules')
  const normalizedTarget = path.resolve(cacheNodeModulesDir)

  try {
    const st = await lstat(linkPath)
    if (st.isSymbolicLink()) {
      try {
        const currentTarget = path.resolve(path.dirname(linkPath), await readlink(linkPath))
        if (
          process.platform === 'win32'
            ? currentTarget.toLowerCase() === normalizedTarget.toLowerCase()
            : currentTarget === normalizedTarget
        ) {
          return
        }
      } catch {
        // Broken link; recreate below
      }
      await unlink(linkPath)
    } else {
      // A real non-symlink node_modules directory exists (e.g. local dev manual install); leave intact
      return
    }
  } catch {
    // Does not exist yet; create below
  }

  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  await symlink(normalizedTarget, linkPath, linkType)
}

async function runInstallProcess(
  runId: string,
  manager: ResolvedManager,
  cacheDir: string,
  onStream: (event: PythonStreamEvent) => void
): Promise<{ ok: boolean; cancelled: boolean; error?: string }> {
  const registry = getEffectiveNpmRegistry()
  const storeDir = getPnpmStoreDir()
  await mkdir(storeDir, { recursive: true })

  // .npmrc works consistently across pnpm (8/9/10) and npm fallback
  const npmrcLines = [
    `registry=${registry}`,
    'node-linker=hoisted',
    'prefer-offline=true',
    'fetch-retries=3',
    'fetch-retry-mintimeout=2000',
    `store-dir=${storeDir.replace(/\\/g, '/')}`
  ]
  await writeFile(path.join(cacheDir, '.npmrc'), `${npmrcLines.join('\n')}\n`, 'utf-8')

  let args: string[]
  if (manager.kind === 'pnpm') {
    args = [
      'install',
      '--prod',
      '--no-frozen-lockfile',
      '--reporter=append-only',
      `--registry=${registry}`
    ]
  } else if (manager.kind === 'bun') {
    args = ['install', '--production', '--registry', registry]
  } else {
    args = ['install', '--omit=dev', '--no-audit', '--no-fund', `--registry=${registry}`]
  }

  const useShell =
    process.platform === 'win32' && !manager.command.toLowerCase().endsWith('.exe')

  onStream({
    runId,
    stream: 'system',
    data: `📦 首次运行，正在使用 ${manager.kind}${manager.bundled ? ' (内置)' : ''} 按需安装 Node 插件依赖（镜像: ${registry}）...\n`,
    timestamp: Date.now()
  })

  return await new Promise((resolve) => {
    const child = spawn(manager.command, args, {
      cwd: cacheDir,
      windowsHide: true,
      shell: useShell,
      env: {
        ...process.env,
        NPM_CONFIG_REGISTRY: registry,
        npm_config_registry: registry,
        CI: 'true'
      }
    })

    const record = registerExternalChild(runId, child)
    let stderrBuf = ''
    let stdoutBuf = ''

    child.stdout?.setEncoding('utf-8')
    child.stdout?.on('data', (chunk: string) => {
      stdoutBuf += chunk
      onStream({ runId, stream: 'system', data: chunk, timestamp: Date.now() })
    })

    child.stderr?.setEncoding('utf-8')
    child.stderr?.on('data', (chunk: string) => {
      stderrBuf += chunk
      onStream({ runId, stream: 'stderr', data: chunk, timestamp: Date.now() })
    })

    child.on('error', (err) => {
      unregisterExternalChild(runId)
      resolve({ ok: false, cancelled: false, error: err.message })
    })

    child.on('close', (code) => {
      unregisterExternalChild(runId)
      if (record.cancelled) {
        resolve({ ok: false, cancelled: true, error: '依赖安装已被手动中止' })
        return
      }
      if (code !== 0) {
        const detail = (stderrBuf || stdoutBuf).trim().slice(-600)
        resolve({
          ok: false,
          cancelled: false,
          error: detail || `${manager.kind} 安装依赖失败 (code: ${code})`
        })
        return
      }
      resolve({ ok: true, cancelled: false })
    })
  })
}

async function cleanupOldPluginHashes(pluginSlug: string, keepDirName: string): Promise<void> {
  const root = getNodeDepsRootDir()
  const prefix = `${pluginSlug}-`
  try {
    const entries = await readdir(root, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name.startsWith(prefix) && entry.name !== keepDirName) {
        await rm(path.join(root, entry.name), { recursive: true, force: true }).catch(() => {})
      }
    }
  } catch {
    // Best-effort cleanup
  }
}

/**
 * Ensures all npm dependencies declared by a Node plugin (`manifest.nodeDependencies` and/or `package.json`)
 * are installed in an isolated per-hash cache under `userData/node-deps/` and junction-linked into `pluginDir/node_modules`.
 */
export async function ensureNodePluginDependencies(options: {
  pluginId: string
  pluginDir: string
  manifestDeps?: Record<string, string>
  runId: string
  onStream: (event: PythonStreamEvent) => void
}): Promise<EnsureNodeDepsResult> {
  const deps = await collectPluginNodeDependencies(options.pluginDir, options.manifestDeps)
  if (!deps || Object.keys(deps).length === 0) {
    return { ok: true, hasDependencies: false }
  }

  const slug = sanitizeSlug(options.pluginId)
  const depsJson = JSON.stringify(deps)
  const depsHash = crypto.createHash('sha256').update(depsJson).digest('hex').slice(0, 16)
  const cacheDirName = `${slug}-${depsHash}`
  const cacheDir = path.join(getNodeDepsRootDir(), cacheDirName)
  const cacheNodeModulesDir = path.join(cacheDir, 'node_modules')
  const markerPath = path.join(cacheDir, READY_MARKER_FILE)

  // Fast cache hit (< 1ms)
  if (existsSync(markerPath) && existsSync(cacheNodeModulesDir)) {
    try {
      const marker = JSON.parse(await readFile(markerPath, 'utf-8')) as {
        depsHash?: string
        manager?: PackageManagerKind
      }
      if (marker.depsHash === depsHash) {
        await linkPluginNodeModules(options.pluginDir, cacheNodeModulesDir)
        return {
          ok: true,
          hasDependencies: true,
          cacheHit: true,
          nodeModulesDir: cacheNodeModulesDir,
          managerUsed: marker.manager
        }
      }
    } catch {
      // Corrupt marker; re-verify install below
    }
  }

  // Deduplicate concurrent installs for the exact same cache directory
  const existingPromise = inFlightInstalls.get(cacheDir)
  if (existingPromise) {
    options.onStream({
      runId: options.runId,
      stream: 'system',
      data: '⏳ 等待正在进行的 Node 插件依赖安装完成...\n',
      timestamp: Date.now()
    })
    const sharedRes = await existingPromise
    if (sharedRes.ok && sharedRes.nodeModulesDir) {
      await linkPluginNodeModules(options.pluginDir, sharedRes.nodeModulesDir)
    }
    return sharedRes
  }

  const installTask = (async (): Promise<EnsureNodeDepsResult> => {
    const manager = await resolvePackageManager()
    if (!manager) {
      return {
        ok: false,
        hasDependencies: true,
        error:
          '该 Node 插件需要安装第三方依赖，但未检测到内置 pnpm 或本机 pnpm / bun / npm。请使用最新完整安装包更新 ToolBox，或在本机安装 pnpm / Node.js。'
      }
    }

    await mkdir(cacheDir, { recursive: true })
    await writeFile(
      path.join(cacheDir, 'package.json'),
      JSON.stringify(
        {
          name: `tb-deps-${slug}`,
          version: '1.0.0',
          private: true,
          dependencies: deps
        },
        null,
        2
      ),
      'utf-8'
    )

    const depListStr = Object.entries(deps)
      .map(([k, v]) => `${k}@${v}`)
      .join(', ')
    options.onStream({
      runId: options.runId,
      stream: 'system',
      data: `📦 依赖清单: ${depListStr}\n`,
      timestamp: Date.now()
    })

    const installed = await runInstallProcess(options.runId, manager, cacheDir, options.onStream)
    if (!installed.ok) {
      return {
        ok: false,
        hasDependencies: true,
        cancelled: installed.cancelled,
        error: installed.error
      }
    }

    if (!existsSync(cacheNodeModulesDir)) {
      return {
        ok: false,
        hasDependencies: true,
        error: `${manager.kind} 安装结束但未生成 node_modules 目录`
      }
    }

    await writeFile(
      markerPath,
      JSON.stringify(
        {
          pluginId: options.pluginId,
          depsHash,
          dependencies: deps,
          manager: manager.kind,
          installedAt: new Date().toISOString()
        },
        null,
        2
      ),
      'utf-8'
    )

    await linkPluginNodeModules(options.pluginDir, cacheNodeModulesDir)
    await cleanupOldPluginHashes(slug, cacheDirName)

    options.onStream({
      runId: options.runId,
      stream: 'system',
      data: '✅ Node 插件依赖安装就绪（已缓存，后续启动秒级复用）\n',
      timestamp: Date.now()
    })

    return {
      ok: true,
      hasDependencies: true,
      cacheHit: false,
      nodeModulesDir: cacheNodeModulesDir,
      managerUsed: manager.kind
    }
  })()

  inFlightInstalls.set(cacheDir, installTask)
  try {
    return await installTask
  } finally {
    inFlightInstalls.delete(cacheDir)
  }
}
