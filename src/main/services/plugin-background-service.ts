import { app } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import type {
  BackgroundJobArtifact,
  BackgroundJobCreateInput,
  BackgroundJobUpdatePatch,
  PetNotifyRequest,
  PetReactRequest,
  PluginBackgroundEvent,
  PluginBackgroundRpcResult,
  PluginBackgroundServiceInfo,
  PluginBackgroundSnapshot,
  PluginManifest,
  PluginStorageSetMeta
} from '@shared/types'
import { buildPluginAiEnv } from './ai-service'
import { getBundledBinDir } from './bin-resolver'
import { getCachedExternalPlugins, scanExternalPlugins } from './external-plugins'
import {
  completeBackgroundJob,
  createBackgroundJob,
  failBackgroundJob,
  updateBackgroundJob
} from './job-service'
import { ensureNodePluginDependencies } from './node-deps-service'
import {
  getPetPluginStatus,
  notifyPetFromPlugin,
  reactPetFromPlugin
} from './pet-service'
import {
  BACKGROUND_CRASH_WINDOW_MS,
  computeRestartBackoffMs,
  parseBackgroundChildMessage,
  splitNdjsonBuffer
} from './plugin-background-core'
import { getPluginDataStore } from './plugin-store-service'
import { getSecretVault } from './secret-service'

interface BackgroundRuntimeEntry {
  pluginId: string
  pluginName: string
  pluginDir: string
  scriptRel: string
  scriptAbs: string
  autoStart: boolean
  usesAi: boolean
  nodeDependencies?: Record<string, string>
  child: ChildProcess | null
  running: boolean
  manuallyStopped: boolean
  startedAt?: number
  restartCount: number
  recentCrashTimestamps: number[]
  restartTimer: NodeJS.Timeout | null
  lastError?: string
  lastEventAt?: number
  stdoutBuf: string
  pendingRpcs: Map<
    string,
    {
      resolve: (res: PluginBackgroundRpcResult) => void
      timer: NodeJS.Timeout
    }
  >
}

interface BackgroundServiceHooks {
  onStatusChanged?: (snapshot: PluginBackgroundSnapshot) => void
  onPluginEvent?: (event: PluginBackgroundEvent) => void
}

const entries = new Map<string, BackgroundRuntimeEntry>()
let hooks: BackgroundServiceHooks = {}
let disposed = false
let rpcSeq = 0

function resolveSafeBackgroundScript(pluginDir: string, scriptRel: string): string | null {
  const clean = String(scriptRel || '').trim()
  if (!clean) return null
  const resolved = path.resolve(pluginDir, clean)
  const normalizedBase = path.resolve(pluginDir) + path.sep
  if (!resolved.startsWith(normalizedBase)) return null
  if (!existsSync(resolved)) return null
  return resolved
}

function toServiceInfo(entry: BackgroundRuntimeEntry): PluginBackgroundServiceInfo {
  return {
    pluginId: entry.pluginId,
    pluginName: entry.pluginName,
    script: entry.scriptRel,
    autoStart: entry.autoStart,
    running: entry.running,
    pid: entry.child?.pid,
    startedAt: entry.startedAt,
    restartCount: entry.restartCount,
    lastError: entry.lastError,
    lastEventAt: entry.lastEventAt
  }
}

function emitStatus(): void {
  hooks.onStatusChanged?.(getPluginBackgroundSnapshot())
}

function writeJsonLine(entry: BackgroundRuntimeEntry, payload: unknown): boolean {
  if (!entry.child || !entry.running || !entry.child.stdin || entry.child.stdin.destroyed) {
    return false
  }
  try {
    entry.child.stdin.write(`${JSON.stringify(payload)}\n`, 'utf-8')
    return true
  } catch {
    return false
  }
}

async function handleChildHostCall(
  entry: BackgroundRuntimeEntry,
  method: string,
  params: Record<string, unknown>
): Promise<unknown> {
  entry.lastEventAt = Date.now()
  switch (method) {
    case 'pet.notify': {
      const req = params as unknown as PetNotifyRequest
      return notifyPetFromPlugin({
        ...req,
        // Enforce strict identity binding so a plugin cannot spoof another pluginId
        pluginId: entry.pluginId,
        pluginName:
          typeof req.pluginName === 'string' && req.pluginName.trim()
            ? req.pluginName.trim()
            : entry.pluginName
      })
    }
    case 'pet.react': {
      const req = params as unknown as PetReactRequest
      return reactPetFromPlugin({
        ...req,
        pluginId: entry.pluginId
      })
    }
    case 'pet.getStatus': {
      return getPetPluginStatus(entry.pluginId)
    }
    case 'storage.get': {
      return getPluginDataStore().get(entry.pluginId, String(params.key ?? ''))
    }
    case 'storage.set': {
      return getPluginDataStore().set(
        entry.pluginId,
        String(params.key ?? ''),
        params.value,
        params.meta as PluginStorageSetMeta | undefined
      )
    }
    case 'storage.delete': {
      return getPluginDataStore().delete(entry.pluginId, String(params.key ?? ''))
    }
    case 'storage.list': {
      return getPluginDataStore().list(entry.pluginId, {
        prefix: typeof params.prefix === 'string' ? params.prefix : undefined,
        limit: typeof params.limit === 'number' ? params.limit : undefined
      })
    }
    case 'secrets.get': {
      return getSecretVault().get(entry.pluginId, String(params.key ?? ''))
    }
    case 'secrets.has': {
      return getSecretVault().has(entry.pluginId, String(params.key ?? ''))
    }
    case 'secrets.listKeys': {
      return getSecretVault().listKeys(entry.pluginId)
    }
    case 'jobs.create': {
      const input = params as unknown as BackgroundJobCreateInput
      return createBackgroundJob({
        ...input,
        pluginId: entry.pluginId
      })
    }
    case 'jobs.update': {
      return updateBackgroundJob(
        String(params.jobId ?? ''),
        (params.patch as BackgroundJobUpdatePatch) || {}
      )
    }
    case 'jobs.complete': {
      return completeBackgroundJob(
        String(params.jobId ?? ''),
        params.result as { summary?: string; artifacts?: BackgroundJobArtifact[] } | undefined
      )
    }
    case 'jobs.fail': {
      return failBackgroundJob(
        String(params.jobId ?? ''),
        String(params.error ?? '后台任务失败')
      )
    }
    case 'ui.emit': {
      const eventName = String(params.event ?? '').trim()
      if (!eventName) return false
      hooks.onPluginEvent?.({
        pluginId: entry.pluginId,
        event: eventName,
        data: params.data,
        timestamp: Date.now()
      })
      return true
    }
    default:
      throw new Error(`后台服务不支持的宿主方法: ${method}`)
  }
}

function rejectAllPendingRpcs(entry: BackgroundRuntimeEntry, reason: string): void {
  for (const [id, pending] of entry.pendingRpcs.entries()) {
    clearTimeout(pending.timer)
    pending.resolve({ ok: false, error: reason })
    entry.pendingRpcs.delete(id)
  }
}

function stopChildProcess(entry: BackgroundRuntimeEntry): void {
  if (entry.restartTimer) {
    clearTimeout(entry.restartTimer)
    entry.restartTimer = null
  }
  const child = entry.child
  entry.child = null
  entry.running = false
  rejectAllPendingRpcs(entry, '后台服务已停止')
  if (!child) return

  try {
    if (child.stdin && !child.stdin.destroyed) {
      child.stdin.write(`${JSON.stringify({ type: 'shutdown' })}\n`, 'utf-8')
      child.stdin.end()
    }
  } catch {
    // Ignore pipe errors during shutdown
  }

  const killTimer = setTimeout(() => {
    try {
      if (!child.killed) {
        child.kill('SIGKILL')
      }
    } catch {
      // Ignore already exited
    }
  }, 800)
  killTimer.unref?.()

  try {
    child.kill('SIGTERM')
  } catch {
    // Ignore already exited
  }
}

async function launchEntry(entry: BackgroundRuntimeEntry): Promise<boolean> {
  if (disposed || entry.running) return entry.running
  if (entry.restartTimer) {
    clearTimeout(entry.restartTimer)
    entry.restartTimer = null
  }

  if (!existsSync(entry.scriptAbs)) {
    entry.lastError = `找不到后台脚本: ${entry.scriptRel}`
    emitStatus()
    return false
  }

  let nodeModulesDir: string | undefined
  if (entry.nodeDependencies && Object.keys(entry.nodeDependencies).length > 0) {
    const deps = await ensureNodePluginDependencies({
      pluginId: entry.pluginId,
      pluginDir: entry.pluginDir,
      manifestDeps: entry.nodeDependencies,
      runId: `bg_deps_${entry.pluginId}_${Date.now()}`,
      onStream: () => undefined
    })
    if (!deps.ok) {
      entry.lastError = deps.error || '后台插件依赖安装失败'
      emitStatus()
      return false
    }
    nodeModulesDir = deps.nodeModulesDir
  }

  const aiEnv = entry.usesAi ? buildPluginAiEnv() : {}
  const dataDir = path.join(app.getPath('userData'), 'plugin-bg-data', entry.pluginId)
  mkdirSync(dataDir, { recursive: true })

  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ...aiEnv,
    ELECTRON_RUN_AS_NODE: '1',
    TOOLBOX_PLUGIN_ID: entry.pluginId,
    TOOLBOX_PLUGIN_NAME: entry.pluginName,
    TOOLBOX_PLUGIN_DIR: entry.pluginDir,
    TOOLBOX_PLUGIN_DATA_DIR: dataDir,
    TOOLBOX_BACKGROUND_SERVICE: '1'
  }
  if (nodeModulesDir) {
    childEnv.NODE_PATH = childEnv.NODE_PATH
      ? `${nodeModulesDir}${path.delimiter}${childEnv.NODE_PATH}`
      : nodeModulesDir
  }
  const bundledBinDir = getBundledBinDir()
  if (existsSync(bundledBinDir)) {
    const pathKey =
      Object.keys(childEnv).find((k) => k.toLowerCase() === 'path') ??
      (process.platform === 'win32' ? 'Path' : 'PATH')
    childEnv[pathKey] = childEnv[pathKey]
      ? `${bundledBinDir}${path.delimiter}${childEnv[pathKey]}`
      : bundledBinDir
  }

  const child = spawn(process.execPath, [entry.scriptAbs], {
    cwd: entry.pluginDir,
    windowsHide: true,
    env: childEnv,
    stdio: ['pipe', 'pipe', 'pipe']
  })

  entry.child = child
  entry.running = true
  entry.startedAt = Date.now()
  entry.lastError = undefined
  entry.stdoutBuf = ''
  emitStatus()

  child.stdout?.setEncoding('utf-8')
  child.stdout?.on('data', (chunk: string) => {
    const { lines, rest } = splitNdjsonBuffer(entry.stdoutBuf, chunk)
    entry.stdoutBuf = rest
    for (const line of lines) {
      const msg = parseBackgroundChildMessage(line)
      if (!msg) continue
      if (msg.kind === 'rpc-response') {
        const pending = entry.pendingRpcs.get(msg.id)
        if (pending) {
          clearTimeout(pending.timer)
          entry.pendingRpcs.delete(msg.id)
          pending.resolve({ ok: msg.ok, result: msg.result, error: msg.error })
        }
      } else if (msg.kind === 'call') {
        void handleChildHostCall(entry, msg.method, msg.params)
          .then((result) => {
            if (msg.id) {
              writeJsonLine(entry, { type: 'call-response', id: msg.id, ok: true, result })
            }
          })
          .catch((err) => {
            if (msg.id) {
              writeJsonLine(entry, {
                type: 'call-response',
                id: msg.id,
                ok: false,
                error: err instanceof Error ? err.message : String(err)
              })
            }
          })
      } else if (msg.kind === 'log' && msg.level === 'error') {
        entry.lastError = msg.message
        emitStatus()
      }
    }
  })

  let stderrTail = ''
  child.stderr?.setEncoding('utf-8')
  child.stderr?.on('data', (chunk: string) => {
    stderrTail = (stderrTail + chunk).slice(-1500)
  })

  child.on('error', (err) => {
    if (entry.child !== child) return
    entry.lastError = err.message
    entry.running = false
    entry.child = null
    rejectAllPendingRpcs(entry, err.message)
    emitStatus()
  })

  child.on('close', (code) => {
    if (entry.child !== child) return
    entry.child = null
    entry.running = false
    rejectAllPendingRpcs(entry, `后台进程已退出 (code: ${code ?? 'null'})`)

    if (!disposed && !entry.manuallyStopped && entry.autoStart) {
      const now = Date.now()
      entry.recentCrashTimestamps = entry.recentCrashTimestamps.filter(
        (ts) => now - ts < BACKGROUND_CRASH_WINDOW_MS
      )
      entry.recentCrashTimestamps.push(now)
      const errMsg = stderrTail.trim() || (code !== 0 ? `进程异常退出 (code: ${code})` : undefined)
      if (errMsg) entry.lastError = errMsg.slice(-300)

      const delayMs = computeRestartBackoffMs(entry.recentCrashTimestamps.length)
      if (delayMs !== null) {
        entry.restartCount += 1
        entry.restartTimer = setTimeout(() => {
          entry.restartTimer = null
          if (!disposed && !entry.manuallyStopped) {
            void launchEntry(entry)
          }
        }, delayMs)
      } else {
        entry.lastError = `${entry.lastError || '后台服务连续崩溃'}（已暂停自动重启，请在设置中手动重启）`
      }
    }
    emitStatus()
  })

  // Send initial handshake payload to background script
  writeJsonLine(entry, {
    type: 'init',
    pluginId: entry.pluginId,
    pluginName: entry.pluginName,
    pluginDir: entry.pluginDir,
    dataDir
  })

  return true
}

export function initPluginBackgroundService(nextHooks: BackgroundServiceHooks): void {
  disposed = false
  hooks = nextHooks
}

export async function syncPluginBackgroundServices(plugins?: PluginManifest[]): Promise<PluginBackgroundSnapshot> {
  if (disposed) return getPluginBackgroundSnapshot()
  let list = plugins ?? getCachedExternalPlugins()
  if (list.length === 0) {
    const snap = await scanExternalPlugins()
    list = snap.plugins
  }

  const desiredIds = new Set<string>()
  for (const manifest of list) {
    if (!manifest.backgroundScript || !manifest.dirPath) continue
    const scriptAbs = resolveSafeBackgroundScript(manifest.dirPath, manifest.backgroundScript)
    if (!scriptAbs) continue
    desiredIds.add(manifest.id)

    const autoStart = manifest.backgroundAutoStart !== false
    const existing = entries.get(manifest.id)
    if (existing) {
      const scriptChanged = existing.scriptAbs !== scriptAbs
      existing.pluginName = manifest.name
      existing.pluginDir = manifest.dirPath
      existing.scriptRel = manifest.backgroundScript
      existing.scriptAbs = scriptAbs
      existing.autoStart = autoStart
      existing.usesAi = manifest.usesAi === true
      existing.nodeDependencies = manifest.nodeDependencies
      if (scriptChanged && existing.running) {
        stopChildProcess(existing)
        if (autoStart && !existing.manuallyStopped) {
          void launchEntry(existing)
        }
      } else if (autoStart && !existing.running && !existing.manuallyStopped && !existing.restartTimer) {
        void launchEntry(existing)
      }
    } else {
      const entry: BackgroundRuntimeEntry = {
        pluginId: manifest.id,
        pluginName: manifest.name,
        pluginDir: manifest.dirPath,
        scriptRel: manifest.backgroundScript,
        scriptAbs,
        autoStart,
        usesAi: manifest.usesAi === true,
        nodeDependencies: manifest.nodeDependencies,
        child: null,
        running: false,
        manuallyStopped: false,
        restartCount: 0,
        recentCrashTimestamps: [],
        restartTimer: null,
        stdoutBuf: '',
        pendingRpcs: new Map()
      }
      entries.set(manifest.id, entry)
      if (autoStart) {
        void launchEntry(entry)
      }
    }
  }

  // Stop & remove entries whose plugins were uninstalled or removed backgroundScript
  for (const [pluginId, entry] of Array.from(entries.entries())) {
    if (!desiredIds.has(pluginId)) {
      entry.manuallyStopped = true
      stopChildProcess(entry)
      entries.delete(pluginId)
    }
  }

  emitStatus()
  return getPluginBackgroundSnapshot()
}

export function getPluginBackgroundSnapshot(): PluginBackgroundSnapshot {
  const services = Array.from(entries.values())
    .map(toServiceInfo)
    .sort((a, b) => a.pluginName.localeCompare(b.pluginName))
  return { services }
}

export async function startPluginBackgroundService(pluginId: string): Promise<PluginBackgroundSnapshot> {
  const entry = entries.get(pluginId)
  if (!entry) {
    await syncPluginBackgroundServices()
  }
  const target = entries.get(pluginId)
  if (target) {
    target.manuallyStopped = false
    target.recentCrashTimestamps = []
    await launchEntry(target)
  }
  return getPluginBackgroundSnapshot()
}

export function stopPluginBackgroundService(pluginId: string): PluginBackgroundSnapshot {
  const entry = entries.get(pluginId)
  if (entry) {
    entry.manuallyStopped = true
    stopChildProcess(entry)
    emitStatus()
  }
  return getPluginBackgroundSnapshot()
}

export async function restartPluginBackgroundService(pluginId: string): Promise<PluginBackgroundSnapshot> {
  const entry = entries.get(pluginId)
  if (entry) {
    entry.manuallyStopped = false
    entry.recentCrashTimestamps = []
    stopChildProcess(entry)
    await launchEntry(entry)
  } else {
    await syncPluginBackgroundServices()
  }
  return getPluginBackgroundSnapshot()
}

export function dispatchActionToBackgroundService(
  pluginId: string,
  actionId: string,
  payload?: Record<string, unknown>
): boolean {
  const entry = entries.get(pluginId)
  if (!entry || !entry.running) return false
  return writeJsonLine(entry, {
    type: 'action',
    actionId,
    payload: payload ?? {}
  })
}

export async function callPluginBackgroundRpc(
  pluginId: string,
  method: string,
  params?: Record<string, unknown>,
  timeoutMs = 15000
): Promise<PluginBackgroundRpcResult> {
  const entry = entries.get(pluginId)
  if (!entry) {
    return { ok: false, error: `插件 ${pluginId} 未声明后台常驻服务 (backgroundScript)` }
  }
  if (!entry.running) {
    return { ok: false, error: `插件 ${entry.pluginName} 后台服务当前未运行` }
  }
  const id = `rpc_${++rpcSeq}_${Date.now()}`
  const safeTimeout = Math.max(1000, Math.min(60000, Math.round(timeoutMs)))

  return await new Promise<PluginBackgroundRpcResult>((resolve) => {
    const timer = setTimeout(() => {
      entry.pendingRpcs.delete(id)
      resolve({ ok: false, error: `后台服务方法 ${method} 响应超时` })
    }, safeTimeout)

    entry.pendingRpcs.set(id, { resolve, timer })
    const sent = writeJsonLine(entry, {
      type: 'rpc',
      id,
      method: String(method || ''),
      params: params ?? {}
    })
    if (!sent) {
      clearTimeout(timer)
      entry.pendingRpcs.delete(id)
      resolve({ ok: false, error: '无法向后台服务进程写入请求' })
    }
  })
}

export function disposePluginBackgroundServices(): void {
  disposed = true
  for (const entry of entries.values()) {
    entry.manuallyStopped = true
    stopChildProcess(entry)
  }
  entries.clear()
}
