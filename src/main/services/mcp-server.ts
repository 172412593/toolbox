import { app, BrowserWindow, dialog } from 'electron'
import crypto from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import path from 'node:path'
import type {
  McpCallLogEntry,
  McpConfirmSummary,
  McpExposedToolInfo,
  McpServerConfig,
  McpServerSnapshot,
  PetMcpPreflightResult,
  PetMcpToolCallResult,
  PluginManifest,
  PluginMcpToolManifest
} from '@shared/types'
import {
  copyClipboardItem,
  copyPlainTextAndRecord,
  getClipboardSnapshot,
  searchClipboardHistory
} from './clipboard-service'
import { getCachedExternalPlugins, runExternalPlugin, scanExternalPlugins } from './external-plugins'
import { cancelRun } from './python-runner'

const DEFAULT_PORT = 17891
const DEFAULT_TIMEOUT_MS = 60_000
const MAX_BODY_BYTES = 8 * 1024 * 1024
const MAX_LOGS = 60
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']
const DEFAULT_PROTOCOL_VERSION = '2025-03-26'

interface ResolvedToolEntry {
  info: McpExposedToolInfo
  plugin: PluginManifest
  tool: PluginMcpToolManifest
  nativeHandler?: (args: Record<string, unknown>) => Promise<unknown> | unknown
}

const BUILTIN_CLIPBOARD_PLUGIN: PluginManifest = {
  id: 'clipboard-history',
  name: '剪贴板历史',
  description: '内置 200MB 内存热队列剪贴板历史，支持文本/代码/图片/多文件检索与回填',
  version: '1.0.0',
  category: 'utility',
  runtime: 'node',
  icon: 'ClipboardList',
  keywords: ['clipboard', '剪贴板']
}

function createBuiltinClipboardMcpTools(): Array<{
  tool: PluginMcpToolManifest
  handler: (args: Record<string, unknown>) => Promise<unknown> | unknown
}> {
  const formatEntry = (
    item: ReturnType<typeof searchClipboardHistory>[number],
    includeFullText: boolean
  ) => ({
    id: item.id,
    kind: item.kind,
    pinned: item.pinned,
    updatedAt: new Date(item.updatedAt).toISOString(),
    copyCount: item.copyCount,
    preview: item.preview,
    text: includeFullText ? item.text?.slice(0, 6000) : item.text?.slice(0, 500),
    imageWidth: item.imageWidth,
    imageHeight: item.imageHeight,
    imageFilePath: item.imageFilePath,
    files: item.files?.map((f) => ({
      path: f.path,
      name: f.name,
      sizeBytes: f.sizeBytes,
      isDirectory: f.isDirectory,
      hasSnapshot: f.hasSnapshot
    }))
  })

  return [
    {
      tool: {
        name: 'list_recent',
        title: '查看最近剪贴板历史',
        description:
          '读取用户最近复制过的文本、代码、链接、截图路径或文件列表（可用于回答“刚才复制了什么/帮我分析刚才复制的报错或图片”）',
        readOnly: true,
        inputSchema: {
          type: 'object',
          properties: {
            kind: {
              type: 'string',
              enum: ['all', 'pinned', 'text', 'code', 'url', 'color', 'image', 'files'],
              description: '按类型过滤，默认 all'
            },
            limit: {
              type: 'number',
              description: '返回条数（1~30，默认 10）'
            }
          }
        }
      },
      handler: (args) => {
        const kind = (typeof args.kind === 'string' ? args.kind : 'all') as
          | 'all'
          | 'pinned'
          | 'text'
          | 'code'
          | 'url'
          | 'color'
          | 'image'
          | 'files'
        const limit = Math.max(1, Math.min(30, Math.floor(Number(args.limit) || 10)))
        const snap = getClipboardSnapshot()
        const rows = searchClipboardHistory({ kind, limit })
        return {
          totalItems: snap.items.length,
          usedMemoryMB: Number((snap.totalMemoryBytes / 1024 / 1024).toFixed(2)),
          maxMemoryMB: snap.config.maxMemoryMB,
          items: rows.map((r) => formatEntry(r, limit <= 5))
        }
      }
    },
    {
      tool: {
        name: 'search',
        title: '搜索剪贴板历史',
        description: '按关键词搜索剪贴板历史记录并返回完整内容或文件路径',
        readOnly: true,
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '搜索关键词' },
            kind: {
              type: 'string',
              enum: ['all', 'pinned', 'text', 'code', 'url', 'color', 'image', 'files']
            },
            limit: { type: 'number', description: '返回条数（默认 10）' }
          },
          required: ['query']
        }
      },
      handler: (args) => {
        const query = String(args.query || '').trim()
        const kind = (typeof args.kind === 'string' ? args.kind : 'all') as
          | 'all'
          | 'pinned'
          | 'text'
          | 'code'
          | 'url'
          | 'color'
          | 'image'
          | 'files'
        const limit = Math.max(1, Math.min(30, Math.floor(Number(args.limit) || 10)))
        const rows = searchClipboardHistory({ query, kind, limit })
        return {
          query,
          count: rows.length,
          items: rows.map((r) => formatEntry(r, true))
        }
      }
    },
    {
      tool: {
        name: 'copy_item',
        title: '回填或写入剪贴板',
        description: '将指定历史记录 ID（或新文本）写入系统剪贴板供用户直接粘贴',
        readOnly: false,
        inputSchema: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '历史记录 ID（与 text 二选一）' },
            text: { type: 'string', description: '直接写入系统剪贴板的新文本' }
          }
        }
      },
      handler: async (args) => {
        if (typeof args.id === 'string' && args.id.trim()) {
          return await copyClipboardItem(args.id.trim())
        }
        if (typeof args.text === 'string' && args.text.length > 0) {
          return copyPlainTextAndRecord(args.text)
        }
        return { ok: false, error: '请提供 id 或 text 参数' }
      }
    }
  ]
}

interface McpSession {
  id: string
  clientName: string
  protocolVersion: string
  createdAt: number
  sseRes?: ServerResponse
  keepAliveTimer?: ReturnType<typeof setInterval>
}

interface JsonRpcRequest {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

type StatusEmitter = (snapshot: McpServerSnapshot) => void
type PluginDataChangedEmitter = (payload: { pluginId: string; toolName: string }) => void

let statusEmitter: StatusEmitter = () => undefined
let pluginDataChangedEmitter: PluginDataChangedEmitter = () => undefined

let config: McpServerConfig | null = null
let server: http.Server | null = null
let serverRunning = false
let serverError: string | null = null
let activeCalls = 0
let lastActiveTool: string | null = null
let recentLogs: McpCallLogEntry[] = []
const sessions = new Map<string, McpSession>()
let initialized = false

function getConfigPath(): string {
  return path.join(app.getPath('userData'), 'mcp-config.json')
}

function generateAuthToken(): string {
  return `tb_mcp_${crypto.randomBytes(18).toString('base64url')}`
}

function createDefaultConfig(): McpServerConfig {
  return {
    enabled: true,
    port: DEFAULT_PORT,
    requireAuth: false,
    authToken: generateAuthToken(),
    toolOverrides: {}
  }
}

function loadConfig(): McpServerConfig {
  if (config) return config
  const defaults = createDefaultConfig()
  const filePath = getConfigPath()
  if (!existsSync(filePath)) {
    config = defaults
    saveConfig(config)
    return config
  }
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf-8')) as Partial<McpServerConfig>
    const port =
      typeof raw.port === 'number' && Number.isInteger(raw.port) && raw.port >= 1024 && raw.port <= 65535
        ? raw.port
        : DEFAULT_PORT
    const toolOverrides: Record<string, boolean> = {}
    if (raw.toolOverrides && typeof raw.toolOverrides === 'object' && !Array.isArray(raw.toolOverrides)) {
      for (const [k, v] of Object.entries(raw.toolOverrides)) {
        if (typeof v === 'boolean') toolOverrides[k] = v
      }
    }
    config = {
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : defaults.enabled,
      port,
      requireAuth: typeof raw.requireAuth === 'boolean' ? raw.requireAuth : false,
      authToken:
        typeof raw.authToken === 'string' && raw.authToken.trim().length >= 8
          ? raw.authToken.trim()
          : defaults.authToken,
      toolOverrides
    }
  } catch {
    config = defaults
  }
  return config
}

function saveConfig(next: McpServerConfig): void {
  const filePath = getConfigPath()
  try {
    mkdirSync(path.dirname(filePath), { recursive: true })
    writeFileSync(filePath, JSON.stringify(next, null, 2), 'utf-8')
  } catch {
    // Ignore disk persistence errors
  }
}

function toPluginSlug(pluginId: string): string {
  const stripped = pluginId.replace(/^ext[-_]/i, '')
  const normalized = stripped
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()
  return normalized || 'plugin'
}

function buildExposedToolName(pluginId: string, toolName: string, used: Set<string>): string {
  const slug = toPluginSlug(pluginId)
  const cleanTool = toolName.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'tool'
  let candidate = `${slug}__${cleanTool}`.slice(0, 64)
  if (!used.has(candidate)) {
    used.add(candidate)
    return candidate
  }
  let idx = 2
  while (used.has(`${candidate.slice(0, 60)}_${idx}`)) idx++
  candidate = `${candidate.slice(0, 60)}_${idx}`
  used.add(candidate)
  return candidate
}

function resolveAllDeclaredTools(): ResolvedToolEntry[] {
  const cfg = loadConfig()
  const plugins = getCachedExternalPlugins()
  const usedNames = new Set<string>()
  const entries: ResolvedToolEntry[] = []

  // Built-in native clipboard history MCP tools
  for (const builtin of createBuiltinClipboardMcpTools()) {
    const exposedName = buildExposedToolName(
      BUILTIN_CLIPBOARD_PLUGIN.id,
      builtin.tool.name,
      usedNames
    )
    const readOnly = Boolean(builtin.tool.readOnly)
    const destructive = Boolean(builtin.tool.destructive)
    const defaultEnabled = readOnly && !destructive
    const override = cfg.toolOverrides[exposedName]
    const enabled = typeof override === 'boolean' ? override : defaultEnabled
    entries.push({
      plugin: BUILTIN_CLIPBOARD_PLUGIN,
      tool: builtin.tool,
      nativeHandler: builtin.handler,
      info: {
        exposedName,
        toolName: builtin.tool.name,
        pluginId: BUILTIN_CLIPBOARD_PLUGIN.id,
        pluginName: BUILTIN_CLIPBOARD_PLUGIN.name,
        pluginIcon: BUILTIN_CLIPBOARD_PLUGIN.icon,
        pluginRuntime: BUILTIN_CLIPBOARD_PLUGIN.runtime,
        title: builtin.tool.title || builtin.tool.name,
        description: builtin.tool.description,
        inputSchema: builtin.tool.inputSchema ?? { type: 'object', properties: {} },
        readOnly,
        destructive,
        requireConfirmation: false,
        timeoutMs: 15_000,
        enabled,
        defaultEnabled
      }
    })
  }

  for (const plugin of plugins) {
    if (!plugin.mcpTools || plugin.mcpTools.length === 0) continue
    if (plugin.runtime !== 'python' && plugin.runtime !== 'node') continue

    for (const tool of plugin.mcpTools) {
      const exposedName = buildExposedToolName(plugin.id, tool.name, usedNames)
      const readOnly = Boolean(tool.readOnly)
      const destructive = Boolean(tool.destructive)
      const requireConfirmation = Boolean(tool.requireConfirmation)
      // Safe-by-default: read-only tools default ON, write/destructive tools require explicit opt-in
      const defaultEnabled = readOnly && !destructive
      const override = cfg.toolOverrides[exposedName]
      const enabled = typeof override === 'boolean' ? override : defaultEnabled

      entries.push({
        plugin,
        tool,
        info: {
          exposedName,
          toolName: tool.name,
          pluginId: plugin.id,
          pluginName: plugin.name,
          pluginIcon: plugin.icon,
          pluginRuntime: plugin.runtime,
          title: tool.title || tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
          readOnly,
          destructive,
          requireConfirmation,
          timeoutMs: tool.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          enabled,
          defaultEnabled
        }
      })
    }
  }

  return entries
}

function getEndpointUrl(port: number): string {
  return `http://127.0.0.1:${port}/mcp`
}

export function getMcpSnapshot(): McpServerSnapshot {
  const cfg = loadConfig()
  const resolved = resolveAllDeclaredTools()
  const tools = resolved.map((r) => r.info)
  const enabledToolsCount = tools.filter((t) => t.enabled).length

  return {
    config: { ...cfg, toolOverrides: { ...cfg.toolOverrides } },
    running: serverRunning,
    endpointUrl: getEndpointUrl(cfg.port),
    error: serverError,
    activeCalls,
    lastActiveTool,
    connectedClients: sessions.size,
    tools,
    enabledToolsCount,
    totalToolsCount: tools.length,
    recentLogs: recentLogs.slice(0, MAX_LOGS)
  }
}

function emitStatus(): void {
  statusEmitter(getMcpSnapshot())
}

function pushLog(entry: McpCallLogEntry): void {
  recentLogs = [entry, ...recentLogs].slice(0, MAX_LOGS)
}

function summarizeValue(val: unknown, maxLen = 140): string {
  if (val === undefined || val === null) return ''
  let text = ''
  if (typeof val === 'string') {
    text = val
  } else {
    try {
      text = JSON.stringify(val)
    } catch {
      text = String(val)
    }
  }
  const singleLine = text.replace(/\s+/g, ' ').trim()
  return singleLine.length > maxLen ? `${singleLine.slice(0, maxLen)}…` : singleLine
}

function broadcastToolsListChanged(): void {
  const payload = JSON.stringify({
    jsonrpc: '2.0',
    method: 'notifications/tools/list_changed'
  })
  for (const sess of sessions.values()) {
    if (sess.sseRes && !sess.sseRes.writableEnded) {
      try {
        sess.sseRes.write(`event: message\ndata: ${payload}\n\n`)
      } catch {
        // Ignore broken SSE stream
      }
    }
  }
}

function isSafeHostHeader(hostHeader: string | undefined, expectedPort: number): boolean {
  if (!hostHeader) return true
  const normalized = hostHeader.trim().toLowerCase()
  return (
    normalized === `127.0.0.1:${expectedPort}` ||
    normalized === `localhost:${expectedPort}` ||
    normalized === `[::1]:${expectedPort}` ||
    normalized === '127.0.0.1' ||
    normalized === 'localhost'
  )
}

function isSafeOriginHeader(originHeader: string | undefined): boolean {
  // Native MCP clients (Antigravity, Claude Code, Cursor, Codex, CLI) normally omit Origin
  if (!originHeader || originHeader === 'null') return true
  try {
    const u = new URL(originHeader)
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1'
  } catch {
    return false
  }
}

function verifyBearerAuth(req: IncomingMessage, cfg: McpServerConfig): boolean {
  if (!cfg.requireAuth) return true
  const authHeader = String(req.headers.authorization || '').trim()
  const altToken = String(req.headers['x-mcp-token'] || '').trim()
  const provided = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : altToken
  if (!provided || !cfg.authToken) return false
  const a = Buffer.from(provided, 'utf-8')
  const b = Buffer.from(cfg.authToken, 'utf-8')
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>
): void {
  const json = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(extraHeaders ?? {})
  })
  res.end(json)
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Request payload too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8').trim()
      if (!raw) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(new Error('Invalid JSON body'))
      }
    })
    req.on('error', reject)
  })
}

function formatResultAsMcpContent(
  result: unknown,
  stdout: string
): Array<{ type: string; [key: string]: unknown }> {
  if (result && typeof result === 'object' && !Array.isArray(result)) {
    const rec = result as Record<string, unknown>
    if (Array.isArray(rec._mcpContent) && rec._mcpContent.length > 0) {
      const valid = rec._mcpContent.filter(
        (item): item is { type: string; [key: string]: unknown } =>
          Boolean(item) && typeof item === 'object' && typeof (item as { type?: unknown }).type === 'string'
      )
      if (valid.length > 0) return valid
    }
  }

  if (result !== undefined) {
    return [
      {
        type: 'text',
        text: typeof result === 'string' ? result : JSON.stringify(result, null, 2)
      }
    ]
  }

  const trimmedStdout = stdout.trim()
  return [{ type: 'text', text: trimmedStdout || 'OK' }]
}

async function buildConfirmationSummaryForTool(
  entry: ResolvedToolEntry,
  args: Record<string, unknown>,
  mergedInput: Record<string, unknown>,
  clientName?: string
): Promise<{ ok: boolean; summary?: Required<McpConfirmSummary>; validationError?: string }> {
  let summary: McpConfirmSummary | null = null

  // Two-phase preflight: ask the plugin to resolve defaults/drafts & validate parameters first
  // so confirmation UI (inline Manbo bubble or desktop dialog) shows exact URL, dates, and content.
  const preflightRunId = `mcp_preflight_${entry.plugin.id}_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`
  try {
    let preflightTimer: ReturnType<typeof setTimeout> | null = null
    const preflightPromise = runExternalPlugin(
      {
        pluginId: entry.plugin.id,
        runId: preflightRunId,
        input: { ...mergedInput, __mcpConfirmPreview: true },
        engine: 'auto',
        scriptOverride: entry.tool.script
      },
      () => undefined
    )
    const preRes = await new Promise<Awaited<typeof preflightPromise>>((resolve) => {
      preflightTimer = setTimeout(() => {
        cancelRun(preflightRunId)
      }, 15_000)
      preflightPromise.then(resolve).catch((err) => {
        resolve({
          runId: preflightRunId,
          ok: false,
          durationMs: 0,
          stdout: '',
          stderr: '',
          error: err instanceof Error ? err.message : String(err)
        })
      })
    })
    if (preflightTimer) clearTimeout(preflightTimer)

    if (!preRes.ok) {
      const errText = preRes.error || preRes.stderr.trim() || '参数校验失败'
      return { ok: false, validationError: errText }
    }
    if (preRes.result && typeof preRes.result === 'object' && !Array.isArray(preRes.result)) {
      const rec = preRes.result as Record<string, unknown>
      if (rec.__mcpConfirmSummary && typeof rec.__mcpConfirmSummary === 'object') {
        summary = rec.__mcpConfirmSummary as McpConfirmSummary
      }
    }
  } catch {
    // Fall back to raw parameter summary if preflight failed unexpectedly
  }

  const callerLabel = clientName || '外部 AI'
  const title = summary?.title || `确认执行：${entry.plugin.name} · ${entry.info.title}`
  const message =
    summary?.message || `「${callerLabel}」请求执行插件操作「${entry.info.title}」，请核对参数后确认：`
  let detail =
    summary?.detail ||
    (() => {
      try {
        return JSON.stringify(args, null, 2)
      } catch {
        return String(args)
      }
    })()
  if (detail.length > 2600) {
    detail = `${detail.slice(0, 2600)}\n...(内容过长已截断，共 ${detail.length} 字)`
  }
  const cancelLabel = summary?.cancelLabel || '取消执行'
  const confirmLabel = summary?.confirmLabel || '确认执行'

  return {
    ok: true,
    summary: { title, message, detail, cancelLabel, confirmLabel }
  }
}

async function promptUserConfirmationForTool(
  entry: ResolvedToolEntry,
  args: Record<string, unknown>,
  mergedInput: Record<string, unknown>,
  clientName?: string
): Promise<{ approved: boolean; validationError?: string }> {
  // Read-only parameter preview or browser highlight dryRun do not write anything; skip popup
  if (args.previewOnly === true || args.dryRun === true) {
    return { approved: true }
  }

  const pre = await buildConfirmationSummaryForTool(entry, args, mergedInput, clientName)
  if (!pre.ok || !pre.summary) {
    return { approved: false, validationError: pre.validationError || '参数校验失败' }
  }

  // Attach to visible normal main window if focused, otherwise open as top-level system dialog
  // so it always surfaces clearly even when ToolBox is minimized to tray or invoked from IDE.
  const focusedWin = BrowserWindow.getFocusedWindow()
  const parentWin =
    focusedWin && !focusedWin.isDestroyed() && focusedWin.isVisible() && !focusedWin.isAlwaysOnTop()
      ? focusedWin
      : undefined

  const dialogOpts: Electron.MessageBoxOptions = {
    type: 'question',
    buttons: [pre.summary.cancelLabel, pre.summary.confirmLabel],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: pre.summary.title,
    message: pre.summary.message,
    detail: pre.summary.detail
  }
  const choice = parentWin
    ? await dialog.showMessageBox(parentWin, dialogOpts)
    : await dialog.showMessageBox(dialogOpts)

  return { approved: choice.response === 1 }
}

async function executeResolvedTool(
  entry: ResolvedToolEntry,
  args: Record<string, unknown>,
  clientName?: string,
  execOpts?: { skipDialogConfirm?: boolean }
): Promise<{
  ok: boolean
  durationMs: number
  content: Array<{ type: string; [key: string]: unknown }>
  error?: string
}> {
  const startTime = Date.now()
  const runId = `mcp_${entry.plugin.id}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`
  const mergedInput: Record<string, unknown> = {
    ...args,
    ...(entry.tool.fixedInput ?? {}),
    __mcp: {
      exposedName: entry.info.exposedName,
      toolName: entry.tool.name,
      clientName: clientName || 'external-ai'
    }
  }

  activeCalls++
  lastActiveTool = entry.info.exposedName
  emitStatus()

  let timeoutHandle: ReturnType<typeof setTimeout> | null = null
  let timedOut = false
  const timeoutMs = entry.info.timeoutMs

  try {
    if (entry.info.requireConfirmation) {
      if (execOpts?.skipDialogConfirm) {
        // Already confirmed interactively via Manbo's in-chat confirmation bubble
        mergedInput.__mcpConfirmed = true
      } else {
        const confirmRes = await promptUserConfirmationForTool(entry, args, mergedInput, clientName)
        if (!confirmRes.approved) {
          const durationMs = Date.now() - startTime
          const error =
            confirmRes.validationError ||
            '用户已取消此次参数确认，操作未执行。请向用户确认或调整参数后再试。'
          pushLog({
            id: runId,
            timestamp: Date.now(),
            exposedName: entry.info.exposedName,
            pluginId: entry.plugin.id,
            pluginName: entry.plugin.name,
            ok: false,
            durationMs,
            argsSummary: summarizeValue(args),
            error,
            clientName
          })
          return {
            ok: false,
            durationMs,
            content: [{ type: 'text', text: error }],
            error
          }
        }
        mergedInput.__mcpConfirmed = true
      }
    }

    if (entry.nativeHandler) {
      const nativeResult = await entry.nativeHandler(args)
      const durationMs = Date.now() - startTime
      const content = formatResultAsMcpContent(nativeResult, '')
      const firstText = content.find((c) => c.type === 'text' && typeof c.text === 'string')?.text
      pushLog({
        id: runId,
        timestamp: Date.now(),
        exposedName: entry.info.exposedName,
        pluginId: entry.plugin.id,
        pluginName: entry.plugin.name,
        ok: true,
        durationMs,
        argsSummary: summarizeValue(args),
        resultSummary: summarizeValue(firstText ?? nativeResult ?? 'OK'),
        clientName
      })
      return { ok: true, durationMs, content }
    }

    const runPromise = runExternalPlugin(
      {
        pluginId: entry.plugin.id,
        runId,
        input: mergedInput,
        engine: 'auto',
        scriptOverride: entry.tool.script
      },
      () => undefined
    )

    const res = await new Promise<Awaited<typeof runPromise>>((resolve) => {
      timeoutHandle = setTimeout(() => {
        timedOut = true
        cancelRun(runId)
      }, timeoutMs)
      runPromise.then(resolve).catch((err) => {
        resolve({
          runId,
          ok: false,
          durationMs: Date.now() - startTime,
          stdout: '',
          stderr: '',
          error: err instanceof Error ? err.message : String(err)
        })
      })
    })

    if (timeoutHandle) clearTimeout(timeoutHandle)
    const durationMs = Date.now() - startTime

    if (timedOut) {
      const error = `工具执行超时（超过 ${Math.round(timeoutMs / 1000)}s 已中止）`
      pushLog({
        id: runId,
        timestamp: Date.now(),
        exposedName: entry.info.exposedName,
        pluginId: entry.plugin.id,
        pluginName: entry.plugin.name,
        ok: false,
        durationMs,
        argsSummary: summarizeValue(args),
        error,
        clientName
      })
      return {
        ok: false,
        durationMs,
        content: [{ type: 'text', text: error }],
        error
      }
    }

    if (!res.ok) {
      const error = res.error || res.stderr.trim() || '插件脚本执行失败'
      pushLog({
        id: runId,
        timestamp: Date.now(),
        exposedName: entry.info.exposedName,
        pluginId: entry.plugin.id,
        pluginName: entry.plugin.name,
        ok: false,
        durationMs,
        argsSummary: summarizeValue(args),
        error,
        clientName
      })
      return {
        ok: false,
        durationMs,
        content: [{ type: 'text', text: error }],
        error
      }
    }

    const content = formatResultAsMcpContent(res.result, res.stdout)
    const firstText = content.find((c) => c.type === 'text' && typeof c.text === 'string')?.text
    pushLog({
      id: runId,
      timestamp: Date.now(),
      exposedName: entry.info.exposedName,
      pluginId: entry.plugin.id,
      pluginName: entry.plugin.name,
      ok: true,
      durationMs,
      argsSummary: summarizeValue(args),
      resultSummary: summarizeValue(firstText ?? res.result ?? 'OK'),
      clientName
    })

    // Notify open plugin UI to refresh when a non-readOnly MCP tool mutates plugin state
    if (!entry.info.readOnly) {
      pluginDataChangedEmitter({
        pluginId: entry.plugin.id,
        toolName: entry.tool.name
      })
    }

    return { ok: true, durationMs, content }
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle)
    activeCalls = Math.max(0, activeCalls - 1)
    if (activeCalls === 0) lastActiveTool = null
    emitStatus()
  }
}

async function handleJsonRpcMessage(
  msg: JsonRpcRequest,
  session: McpSession | undefined
): Promise<{ response: Record<string, unknown> | null; newSession?: McpSession }> {
  const id = msg.id ?? null
  const method = String(msg.method || '')
  const params =
    msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params) ? msg.params : {}

  // Notifications have no id and expect HTTP 202 with no JSON-RPC response body
  if (msg.id === undefined && method.startsWith('notifications/')) {
    return { response: null }
  }

  if (method === 'initialize') {
    const requestedVersion =
      typeof params.protocolVersion === 'string' ? params.protocolVersion : DEFAULT_PROTOCOL_VERSION
    const negotiatedVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
      ? requestedVersion
      : DEFAULT_PROTOCOL_VERSION
    const clientInfo =
      params.clientInfo && typeof params.clientInfo === 'object'
        ? (params.clientInfo as Record<string, unknown>)
        : {}
    const clientName =
      typeof clientInfo.name === 'string' && clientInfo.name.trim()
        ? clientInfo.name.trim()
        : 'MCP Client'

    const sessId = crypto.randomUUID()
    const newSession: McpSession = {
      id: sessId,
      clientName,
      protocolVersion: negotiatedVersion,
      createdAt: Date.now()
    }
    sessions.set(sessId, newSession)
    emitStatus()

    return {
      newSession,
      response: {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: negotiatedVersion,
          capabilities: {
            tools: { listChanged: true }
          },
          serverInfo: {
            name: 'ToolBox',
            version: app.getVersion()
          },
          instructions:
            'ToolBox local desktop plugin MCP hub. Only tools enabled by the user in ToolBox Settings are exposed here.'
        }
      }
    }
  }

  if (method === 'ping') {
    return {
      response: { jsonrpc: '2.0', id, result: {} }
    }
  }

  if (method === 'tools/list') {
    if (getCachedExternalPlugins().length === 0) {
      await scanExternalPlugins()
    }
    const enabledEntries = resolveAllDeclaredTools().filter((e) => e.info.enabled)
    const tools = enabledEntries.map(({ info }) => ({
      name: info.exposedName,
      description: `[${info.pluginName}] ${info.description}`,
      inputSchema: info.inputSchema,
      annotations: {
        title: `${info.pluginName}: ${info.title}`,
        readOnlyHint: info.readOnly,
        destructiveHint: info.destructive,
        openWorldHint: false
      }
    }))
    return {
      response: {
        jsonrpc: '2.0',
        id,
        result: { tools }
      }
    }
  }

  if (method === 'tools/call') {
    const requestedName = typeof params.name === 'string' ? params.name.trim() : ''
    const rawArgs = params.arguments
    const args =
      rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
        ? (rawArgs as Record<string, unknown>)
        : {}

    if (!requestedName) {
      return {
        response: {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Missing required parameter: name' }
        }
      }
    }

    if (getCachedExternalPlugins().length === 0) {
      await scanExternalPlugins()
    }
    const entry = resolveAllDeclaredTools().find((e) => e.info.exposedName === requestedName)
    if (!entry) {
      return {
        response: {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: `Unknown tool: ${requestedName}` }
        }
      }
    }
    if (!entry.info.enabled) {
      return {
        response: {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32602,
            message: `Tool "${requestedName}" is disabled in ToolBox Settings. Ask the user to enable it first.`
          }
        }
      }
    }

    const exec = await executeResolvedTool(entry, args, session?.clientName)
    return {
      response: {
        jsonrpc: '2.0',
        id,
        result: {
          content: exec.content,
          isError: !exec.ok
        }
      }
    }
  }

  if (method === 'resources/list') {
    return { response: { jsonrpc: '2.0', id, result: { resources: [] } } }
  }

  if (method === 'prompts/list') {
    return { response: { jsonrpc: '2.0', id, result: { prompts: [] } } }
  }

  return {
    response: {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` }
    }
  }
}

async function handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const cfg = loadConfig()

  // Strict loopback Host & Origin validation (anti DNS rebinding / cross-site probing)
  if (!isSafeHostHeader(req.headers.host, cfg.port)) {
    sendJson(res, 403, { error: 'Forbidden Host header' })
    return
  }
  if (!isSafeOriginHeader(req.headers.origin)) {
    sendJson(res, 403, { error: 'Forbidden Origin header' })
    return
  }

  const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${cfg.port}`)
  const pathname = reqUrl.pathname

  // Unauthenticated lightweight health endpoint
  if ((pathname === '/health' || pathname === '/') && req.method === 'GET') {
    const snap = getMcpSnapshot()
    sendJson(res, 200, {
      ok: true,
      server: 'ToolBox MCP Server',
      version: app.getVersion(),
      endpoint: snap.endpointUrl,
      requireAuth: snap.config.requireAuth,
      enabledToolsCount: snap.enabledToolsCount,
      totalToolsCount: snap.totalToolsCount
    })
    return
  }

  if (pathname !== '/mcp') {
    sendJson(res, 404, { error: 'Not Found. Use /mcp for MCP Streamable HTTP.' })
    return
  }

  if (!verifyBearerAuth(req, cfg)) {
    sendJson(
      res,
      401,
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32001, message: 'Unauthorized: invalid or missing Bearer token' }
      },
      { 'WWW-Authenticate': 'Bearer realm="ToolBox MCP"' }
    )
    return
  }

  const sessionIdHeader = String(req.headers['mcp-session-id'] || '').trim()
  const existingSession = sessionIdHeader ? sessions.get(sessionIdHeader) : undefined

  if (req.method === 'DELETE') {
    if (existingSession) {
      if (existingSession.keepAliveTimer) clearInterval(existingSession.keepAliveTimer)
      if (existingSession.sseRes && !existingSession.sseRes.writableEnded) {
        existingSession.sseRes.end()
      }
      sessions.delete(existingSession.id)
      emitStatus()
    }
    res.writeHead(204)
    res.end()
    return
  }

  if (req.method === 'GET') {
    const accept = String(req.headers.accept || '')
    if (!accept.includes('text/event-stream')) {
      const snap = getMcpSnapshot()
      sendJson(res, 200, {
        ok: true,
        protocol: 'MCP Streamable HTTP',
        endpoint: snap.endpointUrl,
        enabledToolsCount: snap.enabledToolsCount
      })
      return
    }

    // Streamable HTTP SSE channel for server-initiated notifications (e.g. tools/list_changed)
    const sseSession: McpSession = existingSession ?? {
      id: sessionIdHeader || crypto.randomUUID(),
      clientName: 'MCP Stream Client',
      protocolVersion: DEFAULT_PROTOCOL_VERSION,
      createdAt: Date.now()
    }
    sessions.set(sseSession.id, sseSession)

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'Mcp-Session-Id': sseSession.id
    })
    res.write(': connected\n\n')
    sseSession.sseRes = res
    if (sseSession.keepAliveTimer) clearInterval(sseSession.keepAliveTimer)
    sseSession.keepAliveTimer = setInterval(() => {
      if (!res.writableEnded) {
        try {
          res.write(': ping\n\n')
        } catch {
          // Ignore
        }
      }
    }, 25_000)

    req.on('close', () => {
      if (sseSession.keepAliveTimer) clearInterval(sseSession.keepAliveTimer)
      sseSession.keepAliveTimer = undefined
      if (sseSession.sseRes === res) sseSession.sseRes = undefined
      sessions.delete(sseSession.id)
      emitStatus()
    })
    emitStatus()
    return
  }

  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method Not Allowed' }, { Allow: 'GET, POST, DELETE' })
    return
  }

  let parsedBody: unknown
  try {
    parsedBody = await readJsonBody(req)
  } catch (err) {
    sendJson(res, 400, {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: err instanceof Error ? err.message : 'Parse error' }
    })
    return
  }

  // Handle JSON-RPC batch or single message
  if (Array.isArray(parsedBody)) {
    const responses: Record<string, unknown>[] = []
    let createdSessionId: string | undefined
    for (const item of parsedBody) {
      if (!item || typeof item !== 'object') continue
      const out = await handleJsonRpcMessage(item as JsonRpcRequest, existingSession)
      if (out.newSession) createdSessionId = out.newSession.id
      if (out.response) responses.push(out.response)
    }
    if (responses.length === 0) {
      res.writeHead(202)
      res.end()
      return
    }
    sendJson(
      res,
      200,
      responses,
      createdSessionId
        ? { 'Mcp-Session-Id': createdSessionId }
        : existingSession
          ? { 'Mcp-Session-Id': existingSession.id }
          : undefined
    )
    return
  }

  if (!parsedBody || typeof parsedBody !== 'object') {
    sendJson(res, 400, {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid JSON-RPC request' }
    })
    return
  }

  const out = await handleJsonRpcMessage(parsedBody as JsonRpcRequest, existingSession)
  if (!out.response) {
    res.writeHead(202)
    res.end()
    return
  }

  const respHeaders: Record<string, string> = {}
  if (out.newSession) respHeaders['Mcp-Session-Id'] = out.newSession.id
  else if (existingSession) respHeaders['Mcp-Session-Id'] = existingSession.id

  sendJson(res, 200, out.response, respHeaders)
}

async function stopHttpServer(): Promise<void> {
  for (const sess of sessions.values()) {
    if (sess.keepAliveTimer) clearInterval(sess.keepAliveTimer)
    if (sess.sseRes && !sess.sseRes.writableEnded) {
      try {
        sess.sseRes.end()
      } catch {
        // Ignore
      }
    }
  }
  sessions.clear()

  if (!server) {
    serverRunning = false
    return
  }

  const closing = server
  server = null
  serverRunning = false
  await new Promise<void>((resolve) => {
    closing.close(() => resolve())
  })
}

async function startHttpServer(port: number): Promise<void> {
  await stopHttpServer()
  serverError = null

  await new Promise<void>((resolve) => {
    const srv = http.createServer((req, res) => {
      void handleHttpRequest(req, res).catch((err) => {
        if (!res.headersSent) {
          sendJson(res, 500, {
            jsonrpc: '2.0',
            id: null,
            error: {
              code: -32603,
              message: err instanceof Error ? err.message : 'Internal MCP server error'
            }
          })
        }
      })
    })

    srv.once('error', (err: NodeJS.ErrnoException) => {
      server = null
      serverRunning = false
      serverError =
        err.code === 'EADDRINUSE'
          ? `端口 ${port} 已被占用，请在设置中更换其他端口`
          : err.message || 'MCP 服务启动失败'
      resolve()
    })

    srv.listen(port, '127.0.0.1', () => {
      server = srv
      serverRunning = true
      serverError = null
      resolve()
    })
  })
}

export async function initMcpService(opts: {
  onStatus: StatusEmitter
  onPluginDataChanged: PluginDataChangedEmitter
}): Promise<McpServerSnapshot> {
  statusEmitter = opts.onStatus
  pluginDataChangedEmitter = opts.onPluginDataChanged

  if (!initialized) {
    initialized = true
    if (getCachedExternalPlugins().length === 0) {
      await scanExternalPlugins()
    }
    const cfg = loadConfig()
    if (cfg.enabled) {
      await startHttpServer(cfg.port)
    }
  }

  const snap = getMcpSnapshot()
  emitStatus()
  return snap
}

export async function updateMcpConfig(patch: {
  enabled?: boolean
  port?: number
  requireAuth?: boolean
  regenerateToken?: boolean
}): Promise<McpServerSnapshot> {
  const prev = loadConfig()
  const nextPort =
    typeof patch.port === 'number' && Number.isInteger(patch.port) && patch.port >= 1024 && patch.port <= 65535
      ? patch.port
      : prev.port
  const next: McpServerConfig = {
    ...prev,
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : prev.enabled,
    port: nextPort,
    requireAuth: typeof patch.requireAuth === 'boolean' ? patch.requireAuth : prev.requireAuth,
    authToken: patch.regenerateToken ? generateAuthToken() : prev.authToken
  }
  config = next
  saveConfig(next)

  const needsRestart = next.enabled && (!serverRunning || prev.port !== next.port)
  if (!next.enabled) {
    await stopHttpServer()
    serverError = null
  } else if (needsRestart) {
    await startHttpServer(next.port)
  }

  const snap = getMcpSnapshot()
  emitStatus()
  return snap
}

export function setMcpToolEnabled(exposedName: string, enabled: boolean): McpServerSnapshot {
  const cfg = loadConfig()
  const next: McpServerConfig = {
    ...cfg,
    toolOverrides: {
      ...cfg.toolOverrides,
      [exposedName]: enabled
    }
  }
  config = next
  saveConfig(next)
  broadcastToolsListChanged()
  const snap = getMcpSnapshot()
  emitStatus()
  return snap
}

export function setMcpPluginToolsEnabled(pluginId: string, enabled: boolean): McpServerSnapshot {
  const cfg = loadConfig()
  const nextOverrides = { ...cfg.toolOverrides }
  for (const entry of resolveAllDeclaredTools()) {
    if (entry.plugin.id === pluginId) {
      nextOverrides[entry.info.exposedName] = enabled
    }
  }
  const next: McpServerConfig = {
    ...cfg,
    toolOverrides: nextOverrides
  }
  config = next
  saveConfig(next)
  broadcastToolsListChanged()
  const snap = getMcpSnapshot()
  emitStatus()
  return snap
}

export function clearMcpLogs(): McpServerSnapshot {
  recentLogs = []
  const snap = getMcpSnapshot()
  emitStatus()
  return snap
}

export async function testMcpTool(
  exposedName: string,
  args: Record<string, unknown> = {}
): Promise<{ ok: boolean; durationMs: number; content?: unknown[]; error?: string }> {
  if (getCachedExternalPlugins().length === 0) {
    await scanExternalPlugins()
  }
  const entry = resolveAllDeclaredTools().find((e) => e.info.exposedName === exposedName)
  if (!entry) {
    return { ok: false, durationMs: 0, error: `未找到 MCP 工具: ${exposedName}` }
  }
  const res = await executeResolvedTool(entry, args, 'ToolBox 设置调试')
  return {
    ok: res.ok,
    durationMs: res.durationMs,
    content: res.content,
    error: res.error
  }
}

export async function listEnabledInternalMcpTools(): Promise<McpExposedToolInfo[]> {
  if (getCachedExternalPlugins().length === 0) {
    await scanExternalPlugins()
  }
  return resolveAllDeclaredTools()
    .map((e) => e.info)
    .filter((info) => info.enabled)
}

export async function preflightInternalMcpTool(
  exposedName: string,
  args: Record<string, unknown> = {},
  clientName = '桌面宠物 (曼波)'
): Promise<PetMcpPreflightResult> {
  if (getCachedExternalPlugins().length === 0) {
    await scanExternalPlugins()
  }
  const entry = resolveAllDeclaredTools().find((e) => e.info.exposedName === exposedName)
  if (!entry) {
    return { ok: false, needsConfirmation: false, error: `未找到 MCP 工具: ${exposedName}` }
  }
  if (!entry.info.enabled) {
    return {
      ok: false,
      needsConfirmation: false,
      error: `工具「${entry.info.pluginName} · ${entry.info.title}」未在 ToolBox MCP 设置中启用，请先前往「设置 → MCP 服务」勾选放行`,
      toolTitle: entry.info.title,
      pluginName: entry.info.pluginName
    }
  }
  if (!entry.info.requireConfirmation || args.previewOnly === true || args.dryRun === true) {
    return {
      ok: true,
      needsConfirmation: false,
      toolTitle: entry.info.title,
      pluginName: entry.info.pluginName
    }
  }

  const mergedInput: Record<string, unknown> = {
    ...args,
    ...(entry.tool.fixedInput ?? {}),
    __mcp: {
      exposedName: entry.info.exposedName,
      toolName: entry.tool.name,
      clientName
    }
  }
  const pre = await buildConfirmationSummaryForTool(entry, args, mergedInput, clientName)
  if (!pre.ok || !pre.summary) {
    return {
      ok: false,
      needsConfirmation: false,
      error: pre.validationError || '参数校验失败',
      toolTitle: entry.info.title,
      pluginName: entry.info.pluginName
    }
  }
  return {
    ok: true,
    needsConfirmation: true,
    summary: pre.summary,
    toolTitle: entry.info.title,
    pluginName: entry.info.pluginName
  }
}

export async function callInternalMcpTool(
  exposedName: string,
  args: Record<string, unknown> = {},
  clientName = '桌面宠物 (曼波)',
  options?: { skipDialogConfirm?: boolean }
): Promise<PetMcpToolCallResult> {
  if (getCachedExternalPlugins().length === 0) {
    await scanExternalPlugins()
  }
  const entry = resolveAllDeclaredTools().find((e) => e.info.exposedName === exposedName)
  if (!entry) {
    return { ok: false, text: '', error: `未找到 MCP 工具: ${exposedName}`, durationMs: 0 }
  }
  if (!entry.info.enabled) {
    return {
      ok: false,
      text: '',
      error: `工具「${entry.info.pluginName} · ${entry.info.title}」未在 ToolBox MCP 设置中启用，请先前往「设置 → MCP 服务」勾选放行`,
      toolTitle: entry.info.title,
      pluginName: entry.info.pluginName,
      durationMs: 0
    }
  }
  const res = await executeResolvedTool(entry, args, clientName, options)
  const textParts = (res.content ?? [])
    .map((item) => {
      if (item && typeof item === 'object' && 'type' in item) {
        const obj = item as { type?: string; text?: string; mimeType?: string }
        if (obj.type === 'text' && typeof obj.text === 'string') return obj.text
        if (obj.type === 'image') return `[返回图片: ${obj.mimeType || 'image/png'}]`
      }
      return ''
    })
    .filter(Boolean)

  return {
    ok: res.ok,
    text: textParts.join('\n').trim() || (res.ok ? '执行成功' : res.error || '执行失败'),
    error: res.error,
    toolTitle: entry.info.title,
    pluginName: entry.info.pluginName,
    durationMs: res.durationMs
  }
}

export function notifyMcpPluginsChanged(): void {
  if (!initialized) return
  broadcastToolsListChanged()
  emitStatus()
}

export async function disposeMcpService(): Promise<void> {
  await stopHttpServer()
  initialized = false
}
