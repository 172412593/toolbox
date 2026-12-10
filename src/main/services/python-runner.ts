import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type {
  PythonEnvInfo,
  PythonRunRequest,
  PythonRunResult,
  PythonStreamEvent
} from '@shared/types'
import { getBundledBinDir, resolveManagedBinary } from './bin-resolver'

const execFileAsync = promisify(execFile)

const DEFAULT_PYPI_MIRROR = 'https://mirrors.aliyun.com/pypi/simple'
const DEFAULT_PYTHON_INSTALL_MIRROR =
  'https://registry.npmmirror.com/-/binary/python-build-standalone'

const SITECUSTOMIZE_SOURCE = `# ToolBox Python runtime bootstrap
import os
import sys

_TB_DLL_HANDLES = []

if sys.platform == "win32":
    _vc_dir = os.environ.get("TOOLBOX_VCREDIST_DIR", "")
    _bin_dir = os.environ.get("TOOLBOX_BIN_DIR", "")
    for _dir in (_vc_dir, _bin_dir):
        if _dir and os.path.isdir(_dir):
            try:
                _TB_DLL_HANDLES.append(os.add_dll_directory(_dir))
            except Exception:
                pass
    if _vc_dir and os.path.isdir(_vc_dir):
        try:
            import ctypes
            _k32 = ctypes.windll.kernel32
            _k32.GetModuleHandleW.argtypes = [ctypes.c_wchar_p]
            _k32.GetModuleHandleW.restype = ctypes.c_void_p
            # Preload bundled C++ runtime DLLs so wheels like PyMuPDF / ONNXRuntime / OpenCV
            # load reliably even on Windows machines missing or running an old VC++ Redistributable.
            for _dll in (
                "vcruntime140.dll",
                "vcruntime140_1.dll",
                "vcruntime140_threads.dll",
                "msvcp140.dll",
                "msvcp140_1.dll",
                "msvcp140_2.dll",
                "msvcp140_atomic_wait.dll",
                "msvcp140_codecvt_ids.dll",
                "concrt140.dll",
                "vcomp140.dll",
            ):
                _p = os.path.join(_vc_dir, _dll)
                if os.path.isfile(_p) and not _k32.GetModuleHandleW(_dll):
                    try:
                        ctypes.WinDLL(_p)
                    except Exception:
                        pass
        except Exception:
            pass
`

let cachedBootstrapDir: string | null = null

async function ensurePythonBootstrapDir(): Promise<string> {
  if (cachedBootstrapDir && existsSync(path.join(cachedBootstrapDir, 'sitecustomize.py'))) {
    return cachedBootstrapDir
  }
  const dir = path.join(os.tmpdir(), 'toolbox-py-bootstrap')
  await mkdir(dir, { recursive: true })
  const target = path.join(dir, 'sitecustomize.py')
  let needWrite = true
  if (existsSync(target)) {
    try {
      const existing = await readFile(target, 'utf-8')
      if (existing === SITECUSTOMIZE_SOURCE) needWrite = false
    } catch {
      needWrite = true
    }
  }
  if (needWrite) {
    await writeFile(target, SITECUSTOMIZE_SOURCE, 'utf-8')
  }
  cachedBootstrapDir = dir
  return dir
}

function buildPythonChildEnv(bootstrapDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  const bundledBinDir = getBundledBinDir()
  const vcRedistDir = path.join(bundledBinDir, 'vcredist')

  // Prepend bundled binaries (ffmpeg/ffprobe/uv) and vcredist to PATH safely on Windows
  const pathKey =
    Object.keys(env).find((k) => k.toLowerCase() === 'path') ??
    (process.platform === 'win32' ? 'Path' : 'PATH')
  const extraPaths: string[] = []
  if (existsSync(bundledBinDir)) extraPaths.push(bundledBinDir)
  if (existsSync(vcRedistDir)) extraPaths.push(vcRedistDir)
  if (extraPaths.length > 0) {
    const existingPath = env[pathKey] || ''
    env[pathKey] = existingPath
      ? `${extraPaths.join(path.delimiter)}${path.delimiter}${existingPath}`
      : extraPaths.join(path.delimiter)
  }

  // Prepend bootstrapDir to PYTHONPATH so sitecustomize.py runs automatically
  const existingPyPath = env.PYTHONPATH || ''
  env.PYTHONPATH = existingPyPath
    ? `${bootstrapDir}${path.delimiter}${existingPyPath}`
    : bootstrapDir

  if (existsSync(bundledBinDir)) {
    env.TOOLBOX_BIN_DIR = bundledBinDir
  }
  if (existsSync(vcRedistDir)) {
    env.TOOLBOX_VCREDIST_DIR = vcRedistDir
  }

  // Fast domestic mirrors for uv unless user explicitly configured custom index/mirror
  if (!env.UV_DEFAULT_INDEX && !env.UV_INDEX_URL) {
    env.UV_DEFAULT_INDEX = DEFAULT_PYPI_MIRROR
  }
  if (!env.UV_PYTHON_INSTALL_MIRROR) {
    env.UV_PYTHON_INSTALL_MIRROR = DEFAULT_PYTHON_INSTALL_MIRROR
  }

  env.PYTHONIOENCODING = 'utf-8'
  env.PYTHONUTF8 = '1'
  env.PYTHONUNBUFFERED = '1'
  return env
}

interface ActiveRun {
  child: ChildProcess
  cancelled: boolean
}

const activeRuns = new Map<string, ActiveRun>()
const RESULT_PREFIX = '__TOOLBOX_RESULT__:'

async function probeCommand(
  cmd: string,
  args: string[]
): Promise<{ ok: boolean; output: string | null }> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      timeout: 5000,
      windowsHide: true
    })
    const out = (stdout || stderr || '').trim()
    return { ok: true, output: out || null }
  } catch {
    return { ok: false, output: null }
  }
}

async function resolveExecutablePath(cmd: string): Promise<string | null> {
  const locator = process.platform === 'win32' ? 'where' : 'which'
  const res = await probeCommand(locator, [cmd])
  if (!res.ok || !res.output) return null
  return res.output.split(/\r?\n/)[0]?.trim() || null
}

export async function getPythonEnv(): Promise<PythonEnvInfo> {
  const uvBin = resolveManagedBinary('uv')
  const [uvVer, uvPathFromWhich, pyVer, pyPath] = await Promise.all([
    probeCommand(uvBin.command, ['--version']),
    uvBin.bundled ? Promise.resolve(uvBin.bundledPath) : resolveExecutablePath('uv'),
    probeCommand('python', ['--version']),
    resolveExecutablePath('python')
  ])

  let pythonAvailable = pyVer.ok
  let pythonVersion = pyVer.output
  let pythonPath = pyPath

  if (!pythonAvailable && process.platform !== 'win32') {
    const [py3Ver, py3Path] = await Promise.all([
      probeCommand('python3', ['--version']),
      resolveExecutablePath('python3')
    ])
    pythonAvailable = py3Ver.ok
    pythonVersion = py3Ver.output
    pythonPath = py3Path
  }

  return {
    uvAvailable: uvVer.ok,
    uvBundled: uvBin.bundled && uvVer.ok,
    uvVersion: uvVer.output,
    uvPath: uvPathFromWhich,
    pythonAvailable,
    pythonVersion,
    pythonPath
  }
}

function killProcessTree(child: ChildProcess): void {
  if (!child.pid) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
      windowsHide: true
    })
  } else {
    child.kill('SIGTERM')
  }
}

const MAX_STDOUT_CHARS = 16 * 1024 * 1024
const MAX_STDERR_CHARS = 2 * 1024 * 1024

export function appendCappedOutput(current: string, chunk: string, maxChars: number): string {
  const next = current + chunk
  if (next.length <= maxChars) return next
  return next.slice(next.length - maxChars)
}

export function cancelRun(runId: string): boolean {
  const active = activeRuns.get(runId)
  if (!active) return false
  active.cancelled = true
  killProcessTree(active.child)
  return true
}

export function disposeAllActiveRuns(): void {
  for (const [runId, active] of Array.from(activeRuns.entries())) {
    active.cancelled = true
    killProcessTree(active.child)
    activeRuns.delete(runId)
  }
}

export function registerExternalChild(runId: string, child: ChildProcess): ActiveRun {
  const record: ActiveRun = { child, cancelled: false }
  activeRuns.set(runId, record)
  return record
}

export function unregisterExternalChild(runId: string): void {
  activeRuns.delete(runId)
}

export function extractStructuredResult(stdout: string): unknown {
  const lines = stdout.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim()
    if (line.startsWith(RESULT_PREFIX)) {
      const payload = line.slice(RESULT_PREFIX.length).trim()
      try {
        return JSON.parse(payload)
      } catch {
        return payload
      }
    }
  }

  const trimmed = stdout.trim()
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      return JSON.parse(trimmed)
    } catch {
      return undefined
    }
  }
  return undefined
}

export async function runPython(
  request: PythonRunRequest,
  onStream: (event: PythonStreamEvent) => void
): Promise<PythonRunResult> {
  const startTime = Date.now()
  const envInfo = await getPythonEnv()

  const requestedEngine = request.engine ?? 'auto'
  let engineUsed: 'uv' | 'python'

  if (requestedEngine === 'uv') {
    if (!envInfo.uvAvailable) {
      return {
        runId: request.runId,
        ok: false,
        exitCode: null,
        durationMs: Date.now() - startTime,
        engineUsed: 'uv',
        stdout: '',
        stderr: '',
        error: '未检测到 uv，请先安装 uv 或切换为系统 Python 引擎。'
      }
    }
    engineUsed = 'uv'
  } else if (requestedEngine === 'python') {
    if (!envInfo.pythonAvailable) {
      return {
        runId: request.runId,
        ok: false,
        exitCode: null,
        durationMs: Date.now() - startTime,
        engineUsed: 'python',
        stdout: '',
        stderr: '',
        error: '未检测到系统 Python，请先安装 Python 或使用 uv 引擎。'
      }
    }
    engineUsed = 'python'
  } else {
    if (envInfo.uvAvailable) {
      engineUsed = 'uv'
    } else if (envInfo.pythonAvailable) {
      engineUsed = 'python'
    } else {
      return {
        runId: request.runId,
        ok: false,
        exitCode: null,
        durationMs: Date.now() - startTime,
        engineUsed: 'uv',
        stdout: '',
        stderr: '',
        error: '未检测到 uv 或 Python 环境，请先安装其中之一。'
      }
    }
  }

  let tempFilePath: string | null = null
  let targetScriptPath = request.scriptPath

  try {
    if (!targetScriptPath) {
      if (typeof request.code !== 'string') {
        throw new Error('缺少 scriptPath 或 code 参数')
      }
      const tempDir = path.join(os.tmpdir(), 'toolbox-python-runs')
      await mkdir(tempDir, { recursive: true })
      const safeId = request.runId.replace(/[^a-zA-Z0-9_-]/g, '') || String(Date.now())
      tempFilePath = path.join(tempDir, `run_${safeId}.py`)
      await writeFile(tempFilePath, request.code, 'utf-8')
      targetScriptPath = tempFilePath
    }

    const uvBin = resolveManagedBinary('uv')
    const command =
      engineUsed === 'uv'
        ? uvBin.command
        : process.platform === 'win32'
          ? 'python'
          : envInfo.pythonPath || 'python3'

    const args =
      engineUsed === 'uv'
        ? ['run', '--no-project', targetScriptPath, ...(request.args ?? [])]
        : ['-u', targetScriptPath, ...(request.args ?? [])]

    onStream({
      runId: request.runId,
      stream: 'system',
      data: `▶ [${engineUsed}] ${command} ${args.join(' ')}\n`,
      timestamp: Date.now()
    })

    const bootstrapDir = await ensurePythonBootstrapDir()
    const childEnv: NodeJS.ProcessEnv = {
      ...buildPythonChildEnv(bootstrapDir),
      ...(request.extraEnv ?? {})
    }

    return await new Promise<PythonRunResult>((resolve) => {
      const child = spawn(command, args, {
        cwd: request.cwd || path.dirname(targetScriptPath!),
        windowsHide: true,
        env: childEnv
      })

      const runRecord: ActiveRun = { child, cancelled: false }
      activeRuns.set(request.runId, runRecord)

      let stdout = ''
      let stderr = ''
      let timedOut = false

      const timeoutMs = request.timeoutMs ?? 600_000
      const timer = setTimeout(() => {
        timedOut = true
        killProcessTree(child)
      }, timeoutMs)

      child.stdout.setEncoding('utf-8')
      child.stdout.on('data', (chunk: string) => {
        stdout = appendCappedOutput(stdout, chunk, MAX_STDOUT_CHARS)
        onStream({
          runId: request.runId,
          stream: 'stdout',
          data: chunk,
          timestamp: Date.now()
        })
      })

      child.stderr.setEncoding('utf-8')
      child.stderr.on('data', (chunk: string) => {
        stderr = appendCappedOutput(stderr, chunk, MAX_STDERR_CHARS)
        onStream({
          runId: request.runId,
          stream: 'stderr',
          data: chunk,
          timestamp: Date.now()
        })
      })

      child.on('error', (err) => {
        clearTimeout(timer)
        activeRuns.delete(request.runId)
        resolve({
          runId: request.runId,
          ok: false,
          exitCode: null,
          durationMs: Date.now() - startTime,
          engineUsed,
          stdout,
          stderr,
          error: `启动进程失败: ${err.message}`
        })
      })

      child.on('close', (code) => {
        clearTimeout(timer)
        activeRuns.delete(request.runId)
        const cancelled = runRecord.cancelled
        const ok = !cancelled && !timedOut && code === 0
        const result = ok ? extractStructuredResult(stdout) : undefined

        resolve({
          runId: request.runId,
          ok,
          exitCode: code,
          cancelled,
          durationMs: Date.now() - startTime,
          engineUsed,
          stdout,
          stderr,
          result,
          error: cancelled
            ? '任务已被手动中止'
            : timedOut
              ? `任务执行超时 (${Math.round(timeoutMs / 1000)}s)`
              : code !== 0
                ? stderr.trim() || `脚本异常退出 (exit code: ${code})`
                : undefined
        })
      })

      if (request.input !== undefined) {
        child.stdin.write(JSON.stringify(request.input), 'utf-8')
      }
      child.stdin.end()
    })
  } finally {
    if (tempFilePath) {
      unlink(tempFilePath).catch(() => undefined)
    }
  }
}
