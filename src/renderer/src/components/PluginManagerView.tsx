import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  ArrowUpRight,
  Download,
  FolderOpen,
  Play,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2
} from 'lucide-react'
import type {
  ExternalPluginLoadError,
  NodeEnvInfo,
  PythonEnvInfo,
  UpdateStatusSnapshot
} from '@shared/types'
import { cn } from '../lib/cn'
import { getPluginIcon } from '../lib/icons'
import type { RegisteredPlugin } from '../lib/plugin-registry'
import { CodeEditor } from './CodeEditor'
import {
  Button,
  Card,
  CopyButton,
  Input,
  RuntimeBadge,
  ToggleSwitch
} from './ui'

interface PluginManagerViewProps {
  plugins: RegisteredPlugin[]
  pluginsDir: string
  externalErrors: ExternalPluginLoadError[]
  pythonEnv: PythonEnvInfo | null
  updateStatus: UpdateStatusSnapshot | null
  reloading: boolean
  onReloadPlugins: () => Promise<void>
  onRefreshEnv: () => Promise<void>
  onCheckUpdate: () => Promise<void>
  onRestartUpdate: () => Promise<void>
  onOpenPluginsDir: () => Promise<void>
  onOpenStudio: (tab: 'prompt' | 'install' | 'export') => void
  onSelectPlugin: (id: string) => void
}

export function PluginManagerView({
  plugins,
  pluginsDir,
  externalErrors,
  pythonEnv,
  updateStatus,
  reloading,
  onReloadPlugins,
  onRefreshEnv,
  onCheckUpdate,
  onRestartUpdate,
  onOpenPluginsDir,
  onOpenStudio,
  onSelectPlugin
}: PluginManagerViewProps) {
  const [testingPy, setTestingPy] = useState(false)
  const [serverInput, setServerInput] = useState(
    updateStatus?.serverUrl || 'http://43.136.137.164:17890'
  )
  const [savingServer, setSavingServer] = useState(false)

  useEffect(() => {
    if (updateStatus?.serverUrl) {
      setServerInput(updateStatus.serverUrl)
    }
  }, [updateStatus?.serverUrl])
  const [ffmpegEnv, setFfmpegEnv] = useState<{
    available: boolean
    bundled: boolean
    version: string | null
    path: string | null
  } | null>(null)
  const [nodeEnv, setNodeEnv] = useState<NodeEnvInfo | null>(null)
  const [clearingNodeCache, setClearingNodeCache] = useState(false)
  const [pyTestOutput, setPyTestOutput] = useState<{
    ok: boolean
    text: string
    durationMs: number
  } | null>(null)

  const refreshFfmpeg = async () => {
    try {
      const info = await window.toolbox.media.checkFfmpeg()
      setFfmpegEnv(info)
    } catch {
      setFfmpegEnv(null)
    }
  }

  const refreshNodeEnv = async () => {
    try {
      const info = await window.toolbox.plugins.getNodeEnv()
      setNodeEnv(info)
    } catch {
      setNodeEnv(null)
    }
  }

  useEffect(() => {
    refreshFfmpeg()
    refreshNodeEnv()
  }, [])

  const runPythonHealthCheck = async () => {
    setTestingPy(true)
    setPyTestOutput(null)
    try {
      const res = await window.toolbox.python.run({
        runId: `health_${Date.now()}`,
        engine: 'auto',
        code: [
          'import sys, platform, json',
          'print("Python 引擎连通性检测通过")',
          'print("__TOOLBOX_RESULT__:" + json.dumps({"python": sys.version.split()[0], "executable": sys.executable, "platform": platform.platform()}, ensure_ascii=False))'
        ].join('\n')
      })
      setPyTestOutput({
        ok: res.ok,
        durationMs: res.durationMs,
        text: res.ok
          ? JSON.stringify(res.result ?? res.stdout, null, 2)
          : res.error || res.stderr || '检测失败'
      })
    } finally {
      setTestingPy(false)
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-8">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-hairline)] pb-5">
        <div>
          <h1 className="text-[19px] font-semibold tracking-[-0.02em]">插件与运行环境</h1>
          <p className="mt-1 text-xs text-[var(--text-3)]">
            诊断本机 Python / uv 工具链，管理内置 React 模块与外部热加载脚本插件。
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => onOpenStudio('prompt')}>
            <Sparkles className="h-3.5 w-3.5" />
            AI 生成 / 导入导出
          </Button>
          <Button size="sm" variant="secondary" onClick={onOpenPluginsDir}>
            <FolderOpen className="h-3.5 w-3.5" />
            打开插件目录
          </Button>
          <Button size="sm" variant="primary" onClick={onReloadPlugins} disabled={reloading}>
            <RefreshCw className={cn('h-3.5 w-3.5', reloading && 'animate-spin')} />
            热重载外部插件
          </Button>
        </div>
      </div>

      {/* App Auto-Update Panel */}
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-5 py-3.5">
          <div>
            <div className="flex items-center gap-2.5">
              <h2 className="text-[13.5px] font-semibold">应用自动更新</h2>
              <span className="rounded border border-[var(--border-hairline)] bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-[var(--text-2)]">
                v{updateStatus?.currentVersion || '0.1.0'}
              </span>
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[var(--text-2)]">
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    updateStatus?.state === 'ready'
                      ? 'bg-amber-500 animate-pulse'
                      : updateStatus?.state === 'error'
                        ? 'bg-red-500'
                        : updateStatus?.state === 'downloading'
                          ? 'bg-sky-500 animate-pulse'
                          : 'bg-emerald-500'
                  )}
                />
                {updateStatus?.state === 'checking'
                  ? '检测中...'
                  : updateStatus?.state === 'downloading'
                    ? `${updateStatus.artifactKind === 'patch' ? '热更新' : '全量包'}下载中 ${updateStatus.downloadPercent ?? 0}%`
                    : updateStatus?.state === 'ready'
                      ? `v${updateStatus.latestVersion} ${updateStatus.artifactKind === 'patch' ? '热更新' : '全量静默更新'}就绪`
                      : updateStatus?.state === 'available'
                        ? `发现 v${updateStatus.latestVersion} (${updateStatus.artifactKind === 'patch' ? '热更新' : '全量更新'})`
                        : updateStatus?.state === 'error'
                          ? '连接失败'
                          : '已是最新'}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-[var(--text-3)]">
              应用启动时及每隔 {updateStatus?.checkIntervalSeconds ?? 60} 秒自动轮询更新服务
              {updateStatus?.lastCheckedAt
                ? ` · 上次检测 ${new Date(updateStatus.lastCheckedAt).toLocaleTimeString('zh-CN', { hour12: false })}`
                : ''}
            </p>
          </div>

          <div className="flex items-center gap-2">
            {updateStatus?.state === 'ready' && (
              <Button size="xs" variant="primary" onClick={onRestartUpdate}>
                <RotateCcw className="h-3 w-3" />
                立即重启并更新
              </Button>
            )}
            {updateStatus?.state === 'available' && (
              <Button
                size="xs"
                variant="primary"
                onClick={() => window.toolbox.updater.downloadUpdate()}
              >
                <Download className="h-3 w-3" />
                下载 v{updateStatus.latestVersion}
              </Button>
            )}
            <Button
              size="xs"
              variant="secondary"
              onClick={onCheckUpdate}
              disabled={
                updateStatus?.state === 'checking' || updateStatus?.state === 'downloading'
              }
            >
              <RefreshCw
                className={cn('h-3 w-3', updateStatus?.state === 'checking' && 'animate-spin')}
              />
              立即检测更新
            </Button>
          </div>
        </div>

        <div className="space-y-3 p-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Input
              value={serverInput}
              onChange={(e) => setServerInput(e.target.value)}
              placeholder="http://43.136.137.164:17890"
              className="flex-1 font-mono text-xs"
            />
            <div className="flex items-center gap-1.5">
              <Button
                size="xs"
                variant="secondary"
                disabled={savingServer}
                onClick={async () => {
                  setSavingServer(true)
                  try {
                    await window.toolbox.updater.setConfig({ serverUrl: serverInput })
                    await onCheckUpdate()
                  } finally {
                    setSavingServer(false)
                  }
                }}
              >
                保存并检测
              </Button>
              {updateStatus?.defaultServerUrl &&
                serverInput !== updateStatus.defaultServerUrl && (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={async () => {
                      setServerInput(updateStatus.defaultServerUrl)
                      await window.toolbox.updater.setConfig({
                        serverUrl: updateStatus.defaultServerUrl
                      })
                    }}
                  >
                    恢复默认
                  </Button>
                )}
            </div>
          </div>

          <ToggleSwitch
            checked={updateStatus?.autoDownload ?? true}
            onChange={(next) => {
              window.toolbox.updater.setConfig({ autoDownload: next })
            }}
            label="检测到新版本时自动在后台静默下载（完成后提示重启）"
          />

          {updateStatus?.state === 'downloading' && (
            <div className="space-y-1">
              <div className="flex justify-between font-mono text-[11px] tabular-nums text-[var(--text-2)]">
                <span>正在下载 {updateStatus.artifactName}</span>
                <span>{updateStatus.downloadPercent ?? 0}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-3)]">
                <div
                  className="h-full rounded-full bg-[var(--text-1)] transition-all duration-150"
                  style={{ width: `${Math.max(4, updateStatus.downloadPercent ?? 0)}%` }}
                />
              </div>
            </div>
          )}

          {updateStatus?.state === 'error' && updateStatus.error && (
            <div className="rounded-lg border border-red-500/25 bg-red-500/[0.06] px-3 py-2 font-mono text-xs text-red-500 dark:text-red-400">
              {updateStatus.error}
            </div>
          )}
        </div>
      </Card>

      {/* Runtime Diagnostics: FFmpeg / uv / Python / Node pnpm */}
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-5 py-3.5">
          <div>
            <h2 className="text-[13.5px] font-semibold">本地运行引擎与依赖托管（FFmpeg / uv / pnpm）</h2>
            <p className="mt-0.5 text-xs text-[var(--text-3)]">
              Python 插件通过 <code className="font-mono text-[var(--text-2)]">uv</code> 自动安装 PEP 723 依赖；Node 插件通过 <code className="font-mono text-[var(--text-2)]">pnpm</code> 自动按需安装 <code className="font-mono text-[var(--text-2)]">nodeDependencies</code> / <code className="font-mono text-[var(--text-2)]">package.json</code> 依赖。
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Button
              size="xs"
              variant="secondary"
              onClick={() => {
                onRefreshEnv()
                refreshFfmpeg()
                refreshNodeEnv()
              }}
            >
              <RefreshCw className="h-3 w-3" />
              重新探测
            </Button>
            <Button size="xs" variant="primary" onClick={runPythonHealthCheck} disabled={testingPy}>
              <Play className="h-3 w-3 fill-current" />
              {testingPy ? '检测中...' : '连通性检测'}
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 divide-y divide-[var(--border-hairline)] md:grid-cols-2 xl:grid-cols-4 md:divide-x md:divide-y-0">
          <div className="p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-medium text-[var(--text-2)]">FFmpeg 媒体引擎</span>
                {ffmpegEnv?.bundled && (
                  <span className="rounded border border-[var(--border-hairline)] bg-[var(--surface-2)] px-1.5 py-0.2 font-mono text-[9.5px] text-[var(--text-2)]">
                    内置
                  </span>
                )}
              </div>
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[var(--text-2)]">
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    ffmpegEnv?.available ? 'bg-emerald-500' : 'bg-red-500'
                  )}
                />
                {ffmpegEnv?.available ? 'Ready' : 'Missing'}
              </span>
            </div>
            <div className="mt-2 truncate font-mono text-xs text-[var(--text-1)] tabular-nums">
              {ffmpegEnv?.version?.split(' ').slice(0, 3).join(' ') || '未检测到 ffmpeg'}
            </div>
            <div className="mt-1 truncate font-mono text-[11px] text-[var(--text-3)]">
              {ffmpegEnv?.path || '—'}
            </div>
          </div>

          <div className="p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-medium text-[var(--text-2)]">uv 工具链</span>
                {pythonEnv?.uvBundled && (
                  <span className="rounded border border-[var(--border-hairline)] bg-[var(--surface-2)] px-1.5 py-0.2 font-mono text-[9.5px] text-[var(--text-2)]">
                    内置
                  </span>
                )}
              </div>
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[var(--text-2)]">
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    pythonEnv?.uvAvailable ? 'bg-emerald-500' : 'bg-red-500'
                  )}
                />
                {pythonEnv?.uvAvailable ? 'Ready' : 'Missing'}
              </span>
            </div>
            <div className="mt-2 font-mono text-xs text-[var(--text-1)] tabular-nums">
              {pythonEnv?.uvVersion || '未检测到 uv'}
            </div>
            <div className="mt-1 truncate font-mono text-[11px] text-[var(--text-3)]">
              {pythonEnv?.uvPath || '—'}
            </div>
          </div>

          <div className="p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[var(--text-2)]">系统 Python（回退）</span>
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[var(--text-2)]">
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    pythonEnv?.pythonAvailable ? 'bg-emerald-500' : 'bg-amber-500'
                  )}
                />
                {pythonEnv?.pythonAvailable ? 'Ready' : 'Optional'}
              </span>
            </div>
            <div className="mt-2 font-mono text-xs text-[var(--text-1)] tabular-nums">
              {pythonEnv?.pythonVersion || '内置 uv 可自动托管'}
            </div>
            <div className="mt-1 truncate font-mono text-[11px] text-[var(--text-3)]">
              {pythonEnv?.pythonPath || '—'}
            </div>
          </div>

          <div className="p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-medium text-[var(--text-2)]">Node 依赖引擎</span>
                {nodeEnv?.managerBundled && (
                  <span className="rounded border border-[var(--border-hairline)] bg-[var(--surface-2)] px-1.5 py-0.2 font-mono text-[9.5px] text-[var(--text-2)]">
                    内置
                  </span>
                )}
              </div>
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[var(--text-2)]">
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    nodeEnv?.managerAvailable ? 'bg-emerald-500' : 'bg-amber-500'
                  )}
                />
                {nodeEnv?.managerAvailable ? 'Ready' : 'Fallback'}
              </span>
            </div>
            <div className="mt-2 truncate font-mono text-xs text-[var(--text-1)] tabular-nums">
              {nodeEnv?.managerAvailable
                ? `${nodeEnv.managerName} ${nodeEnv.managerVersion || ''}`.trim()
                : '未检测到 pnpm / npm'}
            </div>
            <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-[var(--text-3)]">
              <span className="truncate font-mono" title={nodeEnv?.cacheDir || ''}>
                缓存 {nodeEnv?.cachedEnvCount ?? 0} 个 ·{' '}
                {((nodeEnv?.cacheSizeBytes ?? 0) / 1024 / 1024).toFixed(1)} MB
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  className="rounded px-1.5 py-0.5 text-[10.5px] text-[var(--text-2)] hover:bg-[var(--surface-2)] hover:text-[var(--text-1)] cursor-pointer"
                  onClick={() => void window.toolbox.plugins.openNodeDepsDir()}
                  title="打开 Node 插件依赖缓存目录"
                >
                  目录
                </button>
                <button
                  type="button"
                  disabled={clearingNodeCache || (nodeEnv?.cachedEnvCount ?? 0) === 0}
                  className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] text-[var(--text-2)] hover:bg-red-500/10 hover:text-red-400 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                  onClick={async () => {
                    setClearingNodeCache(true)
                    try {
                      await window.toolbox.plugins.clearNodeDepsCache()
                      await refreshNodeEnv()
                    } finally {
                      setClearingNodeCache(false)
                    }
                  }}
                  title="清空已缓存的 Node 插件第三方依赖（下次运行会自动重装）"
                >
                  <Trash2 className="h-2.5 w-2.5" />
                  清理
                </button>
              </span>
            </div>
          </div>
        </div>

        {pyTestOutput && (
          <div className="border-t border-[var(--border-hairline)]">
            <div className="flex items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--surface-1)] px-4 py-2 font-mono text-[11px]">
              <span className={pyTestOutput.ok ? 'text-emerald-500' : 'text-red-400'}>
                {pyTestOutput.ok ? '● 连通性检测通过' : '● 检测失败'}
              </span>
              <span className="text-[var(--text-3)] tabular-nums">{pyTestOutput.durationMs} ms</span>
            </div>
            <div className="h-36">
              <CodeEditor
                value={pyTestOutput.text}
                language={pyTestOutput.ok ? 'json' : 'plain'}
                readOnly
              />
            </div>
          </div>
        )}
      </Card>

      {/* External Plugins Directory */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-[var(--text-2)]">外部热加载插件目录</div>
            <div className="mt-1 truncate font-mono text-xs text-[var(--text-1)]">
              {pluginsDir || '—'}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <CopyButton text={pluginsDir} label="复制路径" />
            <Button size="xs" variant="secondary" onClick={onOpenPluginsDir}>
              <FolderOpen className="h-3 w-3" />
              打开
            </Button>
          </div>
        </div>

        {externalErrors.length > 0 && (
          <div className="mt-3.5 space-y-1.5 rounded-lg border border-amber-500/25 bg-amber-500/[0.06] p-3">
            <div className="flex items-center gap-1.5 text-xs font-medium text-amber-500">
              <AlertTriangle className="h-3.5 w-3.5" />
              发现 {externalErrors.length} 个插件清单解析警告
            </div>
            {externalErrors.map((err, idx) => (
              <div key={idx} className="font-mono text-[11.5px] text-[var(--text-2)]">
                [{err.folder}] {err.message}
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Registered Plugins Table */}
      <Card className="overflow-hidden">
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-3">
          <span className="text-[13px] font-semibold">已注册插件</span>
          <span className="font-mono text-[11px] tabular-nums text-[var(--text-3)]">
            {plugins.length} total
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border-hairline)] bg-[var(--code-bg)] text-[10.5px] uppercase tracking-wider text-[var(--text-3)]">
              <tr>
                <th className="px-5 py-2.5 font-medium">插件</th>
                <th className="px-4 py-2.5 font-medium">类型</th>
                <th className="px-4 py-2.5 font-medium">运行时</th>
                <th className="px-4 py-2.5 font-medium">版本</th>
                <th className="px-5 py-2.5 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {plugins.map((plugin) => {
                const { manifest } = plugin
                const Icon = getPluginIcon(manifest.icon)
                return (
                  <tr
                    key={manifest.id}
                    className="transition-colors hover:bg-[var(--surface-2)]/50"
                  >
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-3">
                        <div className="flex h-7.5 w-7.5 shrink-0 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-2)]">
                          <Icon className="h-3.5 w-3.5" strokeWidth={1.75} />
                        </div>
                        <div className="min-w-0">
                          <div className="font-medium text-[var(--text-1)]">{manifest.name}</div>
                          <div className="max-w-md truncate text-[11.5px] text-[var(--text-3)]">
                            {manifest.description}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-[var(--text-2)]">
                      {manifest.source === 'external' ? '外部热加载' : '内置模块'}
                    </td>
                    <td className="px-4 py-3">
                      <RuntimeBadge runtime={manifest.runtime} minimal />
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] tabular-nums text-[var(--text-3)]">
                      v{manifest.version}
                    </td>
                    <td className="px-5 py-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        {manifest.source === 'external' && (
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => window.toolbox.plugins.exportPackage(manifest.id)}
                            title="导出为 .tbplugin 插件包"
                          >
                            <Download className="h-3 w-3" />
                            导出
                          </Button>
                        )}
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => onSelectPlugin(manifest.id)}
                        >
                          打开
                          <ArrowUpRight className="h-3 w-3" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  )
}
