import { useEffect, useMemo, useState } from 'react'
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  KeyRound,
  Play,
  Plug,
  RefreshCw,
  Shield,
  Sparkles,
  Terminal,
  Trash2
} from 'lucide-react'
import type { McpExposedToolInfo, McpServerSnapshot } from '@shared/types'
import { cn } from '../lib/cn'
import { getPluginIcon } from '../lib/icons'
import { Button, Card, CopyButton, Input, RuntimeBadge, SegmentedControl, ToggleSwitch } from './ui'

type ClientSnippetKind = 'json' | 'claude-cli' | 'codex'

interface McpSettingsPanelProps {
  snapshot: McpServerSnapshot | null
  onOpenPlugin: (pluginId: string) => void
  onOpenStudio: () => void
}

function formatClockTime(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

export function McpSettingsPanel({
  snapshot,
  onOpenPlugin,
  onOpenStudio
}: McpSettingsPanelProps) {
  const [portInput, setPortInput] = useState(String(snapshot?.config.port ?? 17891))
  const [savingPort, setSavingPort] = useState(false)
  const [showToken, setShowToken] = useState(false)
  const [snippetKind, setSnippetKind] = useState<ClientSnippetKind>('json')
  const [expandedTool, setExpandedTool] = useState<string | null>(null)
  const [testingTool, setTestingTool] = useState<string | null>(null)
  const [testResultByTool, setTestResultByTool] = useState<
    Record<string, { ok: boolean; durationMs: number; preview: string }>
  >({})

  useEffect(() => {
    if (snapshot?.config.port) {
      setPortInput(String(snapshot.config.port))
    }
  }, [snapshot?.config.port])

  const groupedPlugins = useMemo(() => {
    const groups = new Map<
      string,
      {
        pluginId: string
        pluginName: string
        pluginIcon: string
        pluginRuntime: McpExposedToolInfo['pluginRuntime']
        tools: McpExposedToolInfo[]
      }
    >()
    for (const tool of snapshot?.tools ?? []) {
      let g = groups.get(tool.pluginId)
      if (!g) {
        g = {
          pluginId: tool.pluginId,
          pluginName: tool.pluginName,
          pluginIcon: tool.pluginIcon,
          pluginRuntime: tool.pluginRuntime,
          tools: []
        }
        groups.set(tool.pluginId, g)
      }
      g.tools.push(tool)
    }
    return Array.from(groups.values())
  }, [snapshot?.tools])

  const clientSnippet = useMemo(() => {
    const url = snapshot?.endpointUrl || 'http://127.0.0.1:17891/mcp'
    const requireAuth = Boolean(snapshot?.config.requireAuth)
    const token = snapshot?.config.authToken || '<YOUR_TOKEN>'

    if (snippetKind === 'claude-cli') {
      return requireAuth
        ? `claude mcp add --transport http toolbox ${url} --header "Authorization: Bearer ${token}"`
        : `claude mcp add --transport http toolbox ${url}`
    }
    if (snippetKind === 'codex') {
      if (requireAuth) {
        return `[mcp_servers.toolbox]\nurl = "${url}"\nhttp_headers = { Authorization = "Bearer ${token}" }`
      }
      return `[mcp_servers.toolbox]\nurl = "${url}"`
    }
    const serverObj: Record<string, unknown> = { url }
    if (requireAuth) {
      serverObj.headers = { Authorization: `Bearer ${token}` }
    }
    return JSON.stringify({ mcpServers: { toolbox: serverObj } }, null, 2)
  }, [snapshot?.endpointUrl, snapshot?.config.requireAuth, snapshot?.config.authToken, snippetKind])

  const handleSavePort = async () => {
    const parsed = Number.parseInt(portInput.trim(), 10)
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) return
    setSavingPort(true)
    try {
      await window.toolbox.mcp.updateConfig({ port: parsed })
    } finally {
      setSavingPort(false)
    }
  }

  const handleTestTool = async (tool: McpExposedToolInfo) => {
    setTestingTool(tool.exposedName)
    try {
      const res = await window.toolbox.mcp.testTool(tool.exposedName, {})
      const firstText = Array.isArray(res.content)
        ? res.content
            .map((c) =>
              c && typeof c === 'object' && 'text' in c
                ? String((c as { text?: unknown }).text ?? '')
                : JSON.stringify(c)
            )
            .join('\n')
        : ''
      setTestResultByTool((prev) => ({
        ...prev,
        [tool.exposedName]: {
          ok: res.ok,
          durationMs: res.durationMs,
          preview: res.ok ? firstText || 'OK' : res.error || '执行失败'
        }
      }))
      setExpandedTool(tool.exposedName)
    } finally {
      setTestingTool(null)
    }
  }

  if (!snapshot) {
    return (
      <Card className="p-8 text-center text-xs text-[var(--text-3)]">
        正在初始化本地 MCP 服务状态...
      </Card>
    )
  }

  const parsedPort = Number.parseInt(portInput.trim(), 10)
  const portValid = Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535
  const portDirty = portValid && parsedPort !== snapshot.config.port

  return (
    <div className="space-y-5">
      {/* Service Status & Endpoint Control */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div
              className={cn(
                'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border',
                snapshot.running
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-500'
                  : snapshot.error
                    ? 'border-red-500/35 bg-red-500/10 text-red-500'
                    : 'border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-3)]'
              )}
            >
              <Plug className="h-4.5 w-4.5" strokeWidth={1.8} />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-[14px] font-semibold text-[var(--text-1)]">
                  本地 MCP 服务（Streamable HTTP）
                </h3>
                {snapshot.running ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10.5px] font-medium text-emerald-600 dark:text-emerald-400">
                    <span
                      className={cn(
                        'h-1.5 w-1.5 rounded-full bg-emerald-500',
                        snapshot.activeCalls > 0 && 'animate-pulse bg-amber-400'
                      )}
                    />
                    {snapshot.activeCalls > 0
                      ? `执行中 (${snapshot.activeCalls})`
                      : '监听中 · 仅本机回环'}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--text-3)]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--text-3)]" />
                    已停止
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-[var(--text-3)]">
                将已启用插件的能力以标准 MCP Tool 形式开放给 Antigravity、Cursor、Claude Code、Codex 等外部 AI 客户端。
              </p>
            </div>
          </div>

          <ToggleSwitch
            checked={snapshot.config.enabled}
            onChange={(enabled) => void window.toolbox.mcp.updateConfig({ enabled })}
            label={snapshot.config.enabled ? '服务已开启' : '服务已关闭'}
          />
        </div>

        {snapshot.error && (
          <div className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/[0.06] px-3 py-2 text-xs text-red-500 dark:text-red-400">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{snapshot.error}</span>
          </div>
        )}

        {/* Endpoint + Port + Metrics */}
        <div className="grid grid-cols-1 gap-3 border-t border-[var(--border-hairline)] pt-4 md:grid-cols-12">
          <div className="md:col-span-6">
            <label className="mb-1 block text-[11px] font-medium text-[var(--text-2)]">
              MCP 接入地址（Endpoint URL）
            </label>
            <div className="flex items-center gap-2">
              <div className="flex h-8.5 flex-1 items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] px-3 font-mono text-xs text-[var(--text-1)] select-all">
                {snapshot.endpointUrl}
              </div>
              <CopyButton text={snapshot.endpointUrl} label="复制地址" />
            </div>
          </div>

          <div className="md:col-span-3">
            <label className="mb-1 block text-[11px] font-medium text-[var(--text-2)]">
              监听端口（1024-65535）
            </label>
            <div className="flex items-center gap-1.5">
              <Input
                value={portInput}
                onChange={(e) => setPortInput(e.target.value.replace(/[^\d]/g, ''))}
                className="h-8.5 font-mono text-xs tabular-nums"
                maxLength={5}
              />
              <Button
                size="sm"
                variant={portDirty ? 'primary' : 'secondary'}
                className="h-8.5 shrink-0"
                disabled={!portDirty || savingPort}
                onClick={handleSavePort}
              >
                应用
              </Button>
            </div>
          </div>

          <div className="md:col-span-3">
            <label className="mb-1 block text-[11px] font-medium text-[var(--text-2)]">
              当前开放统计
            </label>
            <div className="flex h-8.5 items-center justify-between rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] px-3 font-mono text-xs tabular-nums">
              <span className="text-[var(--text-2)]">已启用工具</span>
              <span className="font-semibold text-[var(--text-1)]">
                {snapshot.enabledToolsCount} / {snapshot.totalToolsCount}
              </span>
            </div>
          </div>
        </div>

        {/* Auth Token Controls */}
        <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <ToggleSwitch
              checked={snapshot.config.requireAuth}
              onChange={(requireAuth) => void window.toolbox.mcp.updateConfig({ requireAuth })}
              label="启用 Bearer Token 鉴权（仅允许携带令牌的客户端调用）"
            />
            <span className="font-mono text-[10.5px] text-[var(--text-3)]">
              已内置 127.0.0.1 回环锁定 + Origin/Host 防护
            </span>
          </div>

          {snapshot.config.requireAuth && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] px-3 py-2">
              <KeyRound className="h-3.5 w-3.5 shrink-0 text-amber-500" />
              <code className="flex-1 truncate font-mono text-xs text-[var(--text-1)]">
                {showToken
                  ? snapshot.config.authToken
                  : `${snapshot.config.authToken.slice(0, 10)}${'•'.repeat(18)}`}
              </code>
              <button
                type="button"
                onClick={() => setShowToken((v) => !v)}
                className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-3)] hover:bg-[var(--surface-2)] hover:text-[var(--text-1)] cursor-pointer"
                title={showToken ? '隐藏 Token' : '显示 Token'}
              >
                {showToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
              <CopyButton text={snapshot.config.authToken} label="复制 Token" />
              <Button
                size="xs"
                variant="ghost"
                onClick={() => void window.toolbox.mcp.updateConfig({ regenerateToken: true })}
              >
                <RefreshCw className="h-3 w-3" />
                重置
              </Button>
            </div>
          )}
        </div>
      </Card>

      {/* AI Client Config Snippet */}
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[13px] font-semibold text-[var(--text-1)]">外部 AI 客户端接入配置</h3>
            <p className="mt-0.5 text-[11.5px] text-[var(--text-3)]">
              复制下方配置到你的 AI 编程工具中即可立即发现并调用 ToolBox 插件工具
            </p>
          </div>
          <div className="flex items-center gap-2">
            <SegmentedControl<ClientSnippetKind>
              value={snippetKind}
              onChange={setSnippetKind}
              options={[
                { value: 'json', label: 'Antigravity / Cursor' },
                { value: 'claude-cli', label: 'Claude Code' },
                { value: 'codex', label: 'Codex' }
              ]}
            />
            <CopyButton text={clientSnippet} label="复制配置" />
          </div>
        </div>
        <pre className="overflow-x-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] p-3 font-mono text-[11.5px] leading-relaxed text-[var(--text-1)] select-all">
          {clientSnippet}
        </pre>
      </Card>

      {/* Plugin Tools Permission Matrix */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-[var(--text-2)]" />
            <h3 className="text-[13.5px] font-semibold text-[var(--text-1)]">
              插件 MCP 工具权限管理
            </h3>
            <span className="font-mono text-[11px] text-[var(--text-3)]">
              只读工具默认开启 · 写操作需手动勾选放行后直接生效
            </span>
          </div>
          <Button size="xs" variant="secondary" onClick={onOpenStudio}>
            <Sparkles className="h-3 w-3" />
            用 AI 制作支持 MCP 的插件
          </Button>
        </div>

        {groupedPlugins.length === 0 ? (
          <Card className="p-8 text-center">
            <p className="text-xs text-[var(--text-2)]">
              当前已安装的外部插件中还没有声明 <code className="font-mono">mcpTools</code>。
            </p>
            <p className="mt-1 text-[11.5px] text-[var(--text-3)]">
              可在插件的 <code className="font-mono">manifest.json</code> 中添加{' '}
              <code className="font-mono">mcpTools</code> 数组，或点击右上角「AI 插件」一键生成。
            </p>
          </Card>
        ) : (
          <div className="space-y-3">
            {groupedPlugins.map((group) => {
              const Icon = getPluginIcon(group.pluginIcon)
              const enabledInGroup = group.tools.filter((t) => t.enabled).length
              const allEnabled = enabledInGroup === group.tools.length

              return (
                <Card key={group.pluginId} className="overflow-hidden">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--code-bg)] px-4 py-2.5">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-1)] text-[var(--text-1)]">
                        <Icon className="h-3.5 w-3.5" strokeWidth={1.75} />
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenPlugin(group.pluginId)}
                        className="text-[12.5px] font-semibold text-[var(--text-1)] hover:underline cursor-pointer"
                      >
                        {group.pluginName}
                      </button>
                      <RuntimeBadge runtime={group.pluginRuntime} minimal />
                      <span className="font-mono text-[10.5px] text-[var(--text-3)] tabular-nums">
                        {enabledInGroup}/{group.tools.length} 已放行
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() =>
                          void window.toolbox.mcp.setPluginToolsEnabled(
                            group.pluginId,
                            !allEnabled
                          )
                        }
                      >
                        {allEnabled ? '全部关闭' : '全部放行'}
                      </Button>
                    </div>
                  </div>

                  <div className="divide-y divide-[var(--border-hairline)]">
                    {group.tools.map((tool) => {
                      const isExpanded = expandedTool === tool.exposedName
                      const testRes = testResultByTool[tool.exposedName]
                      const requiredFields = Array.isArray(tool.inputSchema?.required)
                        ? (tool.inputSchema.required as string[])
                        : []

                      return (
                        <div key={tool.exposedName} className="px-4 py-3">
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex min-w-0 items-start gap-3">
                              <input
                                type="checkbox"
                                checked={tool.enabled}
                                onChange={(e) =>
                                  void window.toolbox.mcp.setToolEnabled(
                                    tool.exposedName,
                                    e.target.checked
                                  )
                                }
                                className="mt-1 h-4 w-4 shrink-0 accent-[var(--text-1)] cursor-pointer"
                                aria-label={`启用 ${tool.exposedName}`}
                              />

                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <code className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[11.5px] font-semibold text-[var(--text-1)]">
                                    {tool.exposedName}
                                  </code>
                                  <span className="text-xs font-medium text-[var(--text-2)]">
                                    {tool.title}
                                  </span>
                                  {tool.destructive ? (
                                    <span className="rounded border border-red-500/30 bg-red-500/10 px-1.5 py-0.5 font-mono text-[10px] text-red-500 dark:text-red-400">
                                      破坏性写操作
                                    </span>
                                  ) : tool.readOnly ? (
                                    <span className="rounded border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                                      只读
                                    </span>
                                  ) : (
                                    <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-600 dark:text-amber-400">
                                      写操作{!tool.enabled ? ' · 勾选后放行' : ''}
                                    </span>
                                  )}
                                  {tool.requireConfirmation && (
                                    <span className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] text-sky-600 dark:text-sky-400">
                                      执行前弹窗确认
                                    </span>
                                  )}
                                </div>
                                <p className="mt-1 text-xs leading-relaxed text-[var(--text-3)]">
                                  {tool.description}
                                </p>
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5">
                              {requiredFields.length === 0 && (
                                <Button
                                  size="xs"
                                  variant="secondary"
                                  disabled={testingTool === tool.exposedName}
                                  onClick={() => void handleTestTool(tool)}
                                  title="以空参数本地试跑一次该 MCP 工具"
                                >
                                  <Play className="h-3 w-3" />
                                  {testingTool === tool.exposedName ? '运行中' : '试跑'}
                                </Button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedTool(isExpanded ? null : tool.exposedName)
                                }
                                className="flex h-6.5 items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2 font-mono text-[10.5px] text-[var(--text-3)] hover:bg-[var(--surface-2)] hover:text-[var(--text-1)] cursor-pointer"
                              >
                                {isExpanded ? (
                                  <ChevronDown className="h-3 w-3" />
                                ) : (
                                  <ChevronRight className="h-3 w-3" />
                                )}
                                Schema
                              </button>
                            </div>
                          </div>

                          {isExpanded && (
                            <div className="mt-2.5 ml-7 space-y-2">
                              <pre className="max-h-44 overflow-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--text-2)]">
                                {JSON.stringify(tool.inputSchema, null, 2)}
                              </pre>
                              {testRes && (
                                <div
                                  className={cn(
                                    'rounded-lg border p-2.5 font-mono text-[11px]',
                                    testRes.ok
                                      ? 'border-emerald-500/25 bg-emerald-500/[0.05] text-emerald-600 dark:text-emerald-400'
                                      : 'border-red-500/25 bg-red-500/[0.05] text-red-500 dark:text-red-400'
                                  )}
                                >
                                  <div className="mb-1 flex items-center justify-between text-[10.5px] opacity-85">
                                    <span>{testRes.ok ? '试跑成功' : '试跑失败'}</span>
                                    <span>{testRes.durationMs} ms</span>
                                  </div>
                                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap text-[var(--text-1)]">
                                    {testRes.preview}
                                  </pre>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </Card>
              )
            })}
          </div>
        )}
      </div>

      {/* Audit Log */}
      <Card className="overflow-hidden">
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--code-bg)] px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Activity className="h-3.5 w-3.5 text-[var(--text-2)]" />
            <span className="text-xs font-semibold text-[var(--text-1)]">最近外部调用记录</span>
            <span className="font-mono text-[10.5px] text-[var(--text-3)] tabular-nums">
              ({snapshot.recentLogs.length})
            </span>
          </div>
          {snapshot.recentLogs.length > 0 && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void window.toolbox.mcp.clearLogs()}
            >
              <Trash2 className="h-3 w-3" />
              清空
            </Button>
          )}
        </div>

        {snapshot.recentLogs.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-7 text-xs text-[var(--text-3)]">
            <Terminal className="h-3.5 w-3.5 opacity-60" />
            <span>暂无外部 AI 调用记录；接入客户端或点击上方「试跑」后会实时显示。</span>
          </div>
        ) : (
          <div className="max-h-64 divide-y divide-[var(--border-hairline)] overflow-y-auto">
            {snapshot.recentLogs.map((log) => (
              <div
                key={log.id}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 font-mono text-[11px]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  {log.ok ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                  ) : (
                    <AlertCircle className="h-3.5 w-3.5 shrink-0 text-red-500" />
                  )}
                  <span className="text-[var(--text-3)] tabular-nums">
                    {formatClockTime(log.timestamp)}
                  </span>
                  <span className="font-semibold text-[var(--text-1)]">{log.exposedName}</span>
                  {log.clientName && (
                    <span className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 text-[10px] text-[var(--text-3)]">
                      {log.clientName}
                    </span>
                  )}
                  {log.argsSummary && log.argsSummary !== '{}' && (
                    <span className="truncate text-[var(--text-3)]" title={log.argsSummary}>
                      args: {log.argsSummary}
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {log.error && (
                    <span className="max-w-[260px] truncate text-red-500" title={log.error}>
                      {log.error}
                    </span>
                  )}
                  <span className="text-[var(--text-3)] tabular-nums">{log.durationMs}ms</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  )
}
