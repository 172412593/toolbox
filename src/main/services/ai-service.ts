import { app, safeStorage } from 'electron'
import crypto from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type {
  AiChatContentPart,
  AiChatMessage,
  AiChatRequest,
  AiChatResponse,
  AiConfigSnapshot,
  AiModelsFetchResult,
  AiProfile,
  AiProfilePublic,
  AiProfileUpsertInput,
  AiProviderKind,
  AiPublicSnapshot,
  AiReasoningEffort,
  AiToolCall
} from '@shared/types'

interface StoredAiProfile extends Omit<AiProfile, 'apiKey'> {
  apiKey?: string
  encryptedApiKey?: string
}

interface StoredAiConfig {
  version: 1
  defaultProfileId: string | null
  profiles: StoredAiProfile[]
}

type ConfigListener = (snapshot: AiConfigSnapshot) => void

let cachedConfig: AiConfigSnapshot | null = null
let configListener: ConfigListener = () => undefined

function getStorePath(): string {
  return path.join(app.getPath('userData'), 'ai-profiles.json')
}

function canEncrypt(): boolean {
  try {
    return Boolean(safeStorage && safeStorage.isEncryptionAvailable())
  } catch {
    return false
  }
}

function encryptSecret(plain: string): { encryptedApiKey?: string; apiKey?: string } {
  if (!plain) return { apiKey: '' }
  if (canEncrypt()) {
    try {
      const buf = safeStorage.encryptString(plain)
      return { encryptedApiKey: `dpapi:${buf.toString('base64')}` }
    } catch {
      // Fallback to plain storage if safeStorage throws
    }
  }
  return { apiKey: plain }
}

function decryptSecret(stored: StoredAiProfile): string {
  if (typeof stored.encryptedApiKey === 'string' && stored.encryptedApiKey.startsWith('dpapi:')) {
    try {
      const buf = Buffer.from(stored.encryptedApiKey.slice(6), 'base64')
      return safeStorage.decryptString(buf)
    } catch {
      return ''
    }
  }
  return typeof stored.apiKey === 'string' ? stored.apiKey : ''
}

export function maskApiKey(key: string): string {
  const trimmed = key.trim()
  if (!trimmed) return ''
  if (trimmed.length <= 8) return '••••••'
  return `${trimmed.slice(0, 4)}••••••${trimmed.slice(-4)}`
}

function normalizeProvider(raw: unknown): AiProviderKind {
  if (raw === 'anthropic' || raw === 'gemini') return raw
  return 'openai-compatible'
}

const VALID_REASONING_EFFORTS = new Set<AiReasoningEffort>([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh'
])

function normalizeReasoningEffort(raw: unknown): AiReasoningEffort | undefined {
  if (typeof raw !== 'string') return undefined
  const v = raw.trim().toLowerCase() as AiReasoningEffort
  return VALID_REASONING_EFFORTS.has(v) ? v : undefined
}

function normalizeStringList(list: unknown): string[] {
  if (!Array.isArray(list)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of list) {
    const s = String(item ?? '').trim()
    if (s && !seen.has(s)) {
      seen.add(s)
      out.push(s)
    }
  }
  return out
}

function normalizeHeaders(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim()
    if (!key || v === undefined || v === null) continue
    out[key] = String(v).trim()
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function loadConfig(): AiConfigSnapshot {
  if (cachedConfig) return cachedConfig
  const filePath = getStorePath()
  if (!existsSync(filePath)) {
    cachedConfig = { defaultProfileId: null, profiles: [] }
    return cachedConfig
  }
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf-8')) as Partial<StoredAiConfig>
    const profiles: AiProfile[] = []
    for (const item of Array.isArray(raw.profiles) ? raw.profiles : []) {
      if (!item || typeof item !== 'object' || !item.id || !item.name) continue
      const model = String(item.model || '').trim()
      const models = normalizeStringList(item.models)
      if (model && !models.includes(model)) models.unshift(model)
      profiles.push({
        id: String(item.id),
        name: String(item.name).trim(),
        provider: normalizeProvider(item.provider),
        baseUrl: String(item.baseUrl || '').trim().replace(/\/+$/, ''),
        apiKey: decryptSecret(item),
        model,
        models,
        temperature:
          typeof item.temperature === 'number' && Number.isFinite(item.temperature)
            ? item.temperature
            : undefined,
        maxTokens:
          typeof item.maxTokens === 'number' && Number.isFinite(item.maxTokens)
            ? Math.round(item.maxTokens)
            : undefined,
        reasoningEffort: normalizeReasoningEffort(item.reasoningEffort),
        headers: normalizeHeaders(item.headers),
        tags: normalizeStringList(item.tags),
        enabled: item.enabled !== false,
        createdAt: String(item.createdAt || new Date().toISOString()),
        updatedAt: String(item.updatedAt || new Date().toISOString())
      })
    }

    let defaultProfileId =
      typeof raw.defaultProfileId === 'string' &&
      profiles.some((p) => p.id === raw.defaultProfileId && p.enabled)
        ? raw.defaultProfileId
        : null
    if (!defaultProfileId) {
      defaultProfileId = profiles.find((p) => p.enabled)?.id ?? null
    }
    cachedConfig = { defaultProfileId, profiles }
  } catch {
    cachedConfig = { defaultProfileId: null, profiles: [] }
  }
  return cachedConfig
}

function saveConfig(next: AiConfigSnapshot): AiConfigSnapshot {
  // Ensure defaultProfileId always points to an enabled profile if any exist
  let defaultProfileId =
    next.defaultProfileId && next.profiles.some((p) => p.id === next.defaultProfileId && p.enabled)
      ? next.defaultProfileId
      : (next.profiles.find((p) => p.enabled)?.id ?? null)

  const normalized: AiConfigSnapshot = {
    defaultProfileId,
    profiles: next.profiles
  }

  const stored: StoredAiConfig = {
    version: 1,
    defaultProfileId: normalized.defaultProfileId,
    profiles: normalized.profiles.map((p) => {
      const { apiKey, ...rest } = p
      return {
        ...rest,
        ...encryptSecret(apiKey)
      }
    })
  }

  const filePath = getStorePath()
  try {
    mkdirSync(path.dirname(filePath), { recursive: true })
    writeFileSync(filePath, JSON.stringify(stored, null, 2), 'utf-8')
  } catch {
    // Ignore disk write failure
  }

  cachedConfig = normalized
  const cloned = cloneSnapshot(normalized)
  configListener(cloned)
  return cloned
}

function cloneSnapshot(snap: AiConfigSnapshot): AiConfigSnapshot {
  return {
    defaultProfileId: snap.defaultProfileId,
    profiles: snap.profiles.map((p) => ({
      ...p,
      models: [...(p.models ?? [])],
      tags: [...(p.tags ?? [])],
      headers: p.headers ? { ...p.headers } : undefined
    }))
  }
}

export function initAiService(onConfigChange: ConfigListener): void {
  configListener = onConfigChange
  loadConfig()
}

export function getAiConfigSnapshot(): AiConfigSnapshot {
  return cloneSnapshot(loadConfig())
}

export function toPublicProfile(profile: AiProfile, defaultProfileId: string | null): AiProfilePublic {
  const models = normalizeStringList([profile.model, ...(profile.models ?? [])])
  return {
    id: profile.id,
    name: profile.name,
    provider: profile.provider,
    baseUrl: profile.baseUrl,
    model: profile.model,
    models,
    hasApiKey: profile.apiKey.trim().length > 0,
    apiKeyMasked: maskApiKey(profile.apiKey),
    temperature: profile.temperature,
    maxTokens: profile.maxTokens,
    reasoningEffort: profile.reasoningEffort,
    tags: [...(profile.tags ?? [])],
    enabled: profile.enabled,
    isDefault: profile.id === defaultProfileId
  }
}

export function getAiPublicSnapshot(onlyEnabled = true): AiPublicSnapshot {
  const cfg = loadConfig()
  const list = onlyEnabled ? cfg.profiles.filter((p) => p.enabled) : cfg.profiles
  return {
    defaultProfileId: cfg.defaultProfileId,
    profiles: list.map((p) => toPublicProfile(p, cfg.defaultProfileId))
  }
}

export function upsertAiProfile(input: AiProfileUpsertInput): AiConfigSnapshot {
  const cfg = loadConfig()
  const now = new Date().toISOString()
  const name = String(input.name || '').trim()
  const baseUrl = String(input.baseUrl || '').trim().replace(/\/+$/, '')
  const model = String(input.model || '').trim()
  if (!name) throw new Error('请填写 AI 配置名称')
  if (!baseUrl) throw new Error('请填写 API Base URL')
  if (!model) throw new Error('请填写默认模型名称')

  const models = normalizeStringList([model, ...(input.models ?? [])])
  const tags = normalizeStringList(input.tags)
  const headers = normalizeHeaders(input.headers)
  const enabled = input.enabled !== false

  const existingIdx = input.id ? cfg.profiles.findIndex((p) => p.id === input.id) : -1
  let savedId: string

  const nextProfiles = [...cfg.profiles]
  if (existingIdx !== -1) {
    const existing = nextProfiles[existingIdx]
    savedId = existing.id
    nextProfiles[existingIdx] = {
      ...existing,
      name,
      provider: normalizeProvider(input.provider),
      baseUrl,
      apiKey: typeof input.apiKey === 'string' ? input.apiKey.trim() : existing.apiKey,
      model,
      models,
      temperature:
        typeof input.temperature === 'number' && Number.isFinite(input.temperature)
          ? input.temperature
          : undefined,
      maxTokens:
        typeof input.maxTokens === 'number' && Number.isFinite(input.maxTokens)
          ? Math.round(input.maxTokens)
          : undefined,
      reasoningEffort: normalizeReasoningEffort(input.reasoningEffort),
      headers,
      tags,
      enabled,
      updatedAt: now
    }
  } else {
    savedId = `ai_${crypto.randomBytes(6).toString('hex')}`
    nextProfiles.push({
      id: savedId,
      name,
      provider: normalizeProvider(input.provider),
      baseUrl,
      apiKey: String(input.apiKey || '').trim(),
      model,
      models,
      temperature:
        typeof input.temperature === 'number' && Number.isFinite(input.temperature)
          ? input.temperature
          : undefined,
      maxTokens:
        typeof input.maxTokens === 'number' && Number.isFinite(input.maxTokens)
          ? Math.round(input.maxTokens)
          : undefined,
      reasoningEffort: normalizeReasoningEffort(input.reasoningEffort),
      headers,
      tags,
      enabled,
      createdAt: now,
      updatedAt: now
    })
  }

  let defaultProfileId = cfg.defaultProfileId
  if (input.setAsDefault && enabled) {
    defaultProfileId = savedId
  } else if (!defaultProfileId && enabled) {
    defaultProfileId = savedId
  }

  return saveConfig({ defaultProfileId, profiles: nextProfiles })
}

export function deleteAiProfile(profileId: string): AiConfigSnapshot {
  const cfg = loadConfig()
  const nextProfiles = cfg.profiles.filter((p) => p.id !== profileId)
  const defaultProfileId = cfg.defaultProfileId === profileId ? null : cfg.defaultProfileId
  return saveConfig({ defaultProfileId, profiles: nextProfiles })
}

export function setDefaultAiProfile(profileId: string | null): AiConfigSnapshot {
  const cfg = loadConfig()
  if (profileId && !cfg.profiles.some((p) => p.id === profileId && p.enabled)) {
    throw new Error('目标 AI 配置不存在或未启用')
  }
  return saveConfig({ ...cfg, defaultProfileId: profileId })
}

export function resolveAiProfile(profileId?: string): AiProfile | null {
  const cfg = loadConfig()
  if (profileId) {
    const exact = cfg.profiles.find((p) => p.id === profileId && p.enabled)
    if (exact) return exact
  }
  if (cfg.defaultProfileId) {
    const def = cfg.profiles.find((p) => p.id === cfg.defaultProfileId && p.enabled)
    if (def) return def
  }
  return cfg.profiles.find((p) => p.enabled) ?? null
}

/**
 * Builds TOOLBOX_AI_* environment variables injected ONLY into backend scripts of plugins
 * that explicitly declare `usesAi: true` in manifest.json.
 */
export function buildPluginAiEnv(requestedProfileId?: string): Record<string, string> {
  const pub = getAiPublicSnapshot(true)
  const env: Record<string, string> = {
    TOOLBOX_AI_PROFILES_JSON: JSON.stringify(pub.profiles)
  }
  const active = resolveAiProfile(requestedProfileId)
  if (!active) return env

  env.TOOLBOX_AI_PROFILE_ID = active.id
  env.TOOLBOX_AI_PROFILE_NAME = active.name
  env.TOOLBOX_AI_PROVIDER = active.provider
  env.TOOLBOX_AI_BASE_URL = active.baseUrl
  env.TOOLBOX_AI_API_KEY = active.apiKey
  env.TOOLBOX_AI_MODEL = active.model
  if (active.temperature !== undefined) {
    env.TOOLBOX_AI_TEMPERATURE = String(active.temperature)
  }
  if (active.maxTokens !== undefined) {
    env.TOOLBOX_AI_MAX_TOKENS = String(active.maxTokens)
  }
  if (active.reasoningEffort) {
    env.TOOLBOX_AI_REASONING_EFFORT = active.reasoningEffort
  }
  if (active.headers && Object.keys(active.headers).length > 0) {
    env.TOOLBOX_AI_HEADERS_JSON = JSON.stringify(active.headers)
  }
  return env
}

// ============================================================================
// Unified Multi-Provider AI Chat & Model Discovery Gateway
// ============================================================================

function resolveOpenAiEndpoint(baseUrl: string, suffix: 'chat/completions' | 'models'): string {
  const clean = baseUrl.trim().replace(/\/+$/, '')
  if (suffix === 'chat/completions') {
    if (clean.endsWith('/chat/completions')) return clean
    if (/\/v\d+(?:alpha|beta)?$/i.test(clean) || /\/compatible-mode\/v\d+$/i.test(clean)) {
      return `${clean}/chat/completions`
    }
    if (clean.includes('/v1/') || clean.includes('/api/paas/v')) {
      return `${clean}/chat/completions`
    }
    return `${clean}/v1/chat/completions`
  }
  const withoutChat = clean.replace(/\/chat\/completions$/i, '')
  if (withoutChat.endsWith('/models')) return withoutChat
  if (/\/v\d+(?:alpha|beta)?$/i.test(withoutChat) || /\/compatible-mode\/v\d+$/i.test(withoutChat) || withoutChat.includes('/api/paas/v')) {
    return `${withoutChat}/models`
  }
  return `${withoutChat}/v1/models`
}

function parseDataUrl(url: string): { mimeType: string; data: string } | null {
  const m = url.match(/^data:([^;]+);base64,(.+)$/i)
  if (!m) return null
  return { mimeType: m[1].trim(), data: m[2].trim() }
}

function extractTextFromParts(content: string | AiChatContentPart[]): string {
  if (typeof content === 'string') return content
  return content
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('\n')
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

function safeParseToolArgs(raw: unknown): { args: Record<string, unknown>; rawText?: string } {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return { args: raw as Record<string, unknown>, rawText: JSON.stringify(raw) }
  }
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) return { args: {} }
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { args: parsed as Record<string, unknown>, rawText: text }
    }
  } catch {
    // Ignore malformed JSON from model
  }
  return { args: {}, rawText: text }
}

type ProviderChatOut = {
  content: string
  toolCalls?: AiToolCall[]
  usage?: AiChatResponse['usage']
}

async function callOpenAiCompatible(
  profile: AiProfile,
  model: string,
  request: AiChatRequest,
  timeoutMs: number
): Promise<ProviderChatOut> {
  const endpoint = resolveOpenAiEndpoint(profile.baseUrl, 'chat/completions')
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(profile.headers ?? {})
  }
  if (profile.apiKey) {
    headers.Authorization = `Bearer ${profile.apiKey}`
  }

  const openAiMessages = request.messages.map((msg) => {
    if (msg.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: msg.toolCallId || 'call_0',
        content: typeof msg.content === 'string' ? msg.content : extractTextFromParts(msg.content)
      }
    }
    if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      return {
        role: 'assistant',
        content: typeof msg.content === 'string' && msg.content.length > 0 ? msg.content : null,
        tool_calls: msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: tc.rawArguments ?? JSON.stringify(tc.arguments ?? {})
          }
        }))
      }
    }
    return { role: msg.role, content: msg.content }
  })

  const body: Record<string, unknown> = {
    model,
    messages: openAiMessages
  }
  const temp = request.temperature ?? profile.temperature
  if (temp !== undefined) body.temperature = temp
  const maxTokens = request.maxTokens ?? profile.maxTokens
  if (maxTokens !== undefined) body.max_tokens = maxTokens
  const reasoningEffort = request.reasoningEffort ?? profile.reasoningEffort
  if (reasoningEffort) {
    body.reasoning_effort = reasoningEffort
  }
  if (request.responseFormat === 'json') {
    body.response_format = { type: 'json_object' }
  }
  if (request.tools && request.tools.length > 0) {
    body.tools = request.tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters
      }
    }))
    if (request.toolChoice) {
      body.tool_choice =
        typeof request.toolChoice === 'string'
          ? request.toolChoice
          : { type: 'function', function: { name: request.toolChoice.name } }
    }
  }

  const resp = await fetchWithTimeout(
    endpoint,
    { method: 'POST', headers, body: JSON.stringify(body) },
    timeoutMs
  )
  const raw = await resp.text()
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}: ${raw.slice(0, 500) || resp.statusText}`)
  }

  const data = JSON.parse(raw) as {
    choices?: Array<{
      message?: {
        content?: string | Array<{ type?: string; text?: string }> | null
        reasoning_content?: string
        tool_calls?: Array<{
          id?: string
          function?: { name?: string; arguments?: string | Record<string, unknown> }
        }>
      }
    }>
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
  }
  const msg = data.choices?.[0]?.message
  let content = ''
  if (typeof msg?.content === 'string') {
    content = msg.content
  } else if (Array.isArray(msg?.content)) {
    content = msg.content.map((c) => c.text || '').join('')
  } else if (typeof msg?.reasoning_content === 'string' && !(msg.tool_calls?.length)) {
    content = msg.reasoning_content
  }

  const toolCalls: AiToolCall[] = []
  if (Array.isArray(msg?.tool_calls)) {
    for (let i = 0; i < msg.tool_calls.length; i++) {
      const tc = msg.tool_calls[i]
      const name = String(tc?.function?.name || '').trim()
      if (!name) continue
      const parsed = safeParseToolArgs(tc?.function?.arguments)
      toolCalls.push({
        id: String(tc?.id || `call_${Date.now()}_${i}`),
        name,
        arguments: parsed.args,
        rawArguments: parsed.rawText
      })
    }
  }

  return {
    content,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    usage: data.usage
      ? {
          promptTokens: data.usage.prompt_tokens,
          completionTokens: data.usage.completion_tokens,
          totalTokens: data.usage.total_tokens
        }
      : undefined
  }
}

async function callAnthropic(
  profile: AiProfile,
  model: string,
  request: AiChatRequest,
  timeoutMs: number
): Promise<ProviderChatOut> {
  const clean = profile.baseUrl.trim().replace(/\/+$/, '')
  const endpoint = clean.endsWith('/v1/messages')
    ? clean
    : clean.endsWith('/v1')
      ? `${clean}/messages`
      : `${clean}/v1/messages`

  const systemParts: string[] = []
  const messages: Array<{ role: 'user' | 'assistant'; content: unknown }> = []

  for (const msg of request.messages) {
    if (msg.role === 'system') {
      systemParts.push(extractTextFromParts(msg.content))
      continue
    }
    if (msg.role === 'tool') {
      messages.push({
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: msg.toolCallId || 'call_0',
            content: typeof msg.content === 'string' ? msg.content : extractTextFromParts(msg.content)
          }
        ]
      })
      continue
    }
    if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      const blocks: Array<Record<string, unknown>> = []
      const txt = extractTextFromParts(msg.content)
      if (txt) blocks.push({ type: 'text', text: txt })
      for (const tc of msg.toolCalls) {
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments ?? {} })
      }
      messages.push({ role: 'assistant', content: blocks })
      continue
    }
    if (typeof msg.content === 'string') {
      messages.push({ role: msg.role, content: msg.content })
    } else {
      const blocks: Array<Record<string, unknown>> = []
      for (const part of msg.content) {
        if (part.type === 'text') {
          blocks.push({ type: 'text', text: part.text })
        } else if (part.type === 'image_url') {
          const parsed = parseDataUrl(part.image_url.url)
          if (parsed) {
            blocks.push({
              type: 'image',
              source: { type: 'base64', media_type: parsed.mimeType, data: parsed.data }
            })
          }
        }
      }
      messages.push({ role: msg.role, content: blocks })
    }
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'anthropic-version': '2023-06-01',
    ...(profile.headers ?? {})
  }
  if (profile.apiKey) headers['x-api-key'] = profile.apiKey

  const body: Record<string, unknown> = {
    model,
    max_tokens: request.maxTokens ?? profile.maxTokens ?? 4096,
    messages
  }
  if (systemParts.length > 0) body.system = systemParts.join('\n\n')
  const reasoningEffort = request.reasoningEffort ?? profile.reasoningEffort
  const temp = request.temperature ?? profile.temperature
  if (reasoningEffort === 'none') {
    body.thinking = { type: 'disabled' }
    if (temp !== undefined) body.temperature = temp
  } else if (reasoningEffort) {
    const budgetMap: Record<Exclude<AiReasoningEffort, 'none'>, number> = {
      minimal: 1024,
      low: 2048,
      medium: 8192,
      high: 16384,
      xhigh: 32768
    }
    const budgetTokens = budgetMap[reasoningEffort]
    body.thinking = { type: 'enabled', budget_tokens: budgetTokens }
    // Anthropic requires max_tokens > thinking.budget_tokens and forbids non-default temperature
    const curMax = Number(body.max_tokens) || 4096
    if (curMax <= budgetTokens) {
      body.max_tokens = budgetTokens + 2048
    }
  } else if (temp !== undefined) {
    body.temperature = temp
  }
  if (request.tools && request.tools.length > 0) {
    body.tools = request.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters
    }))
    if (request.toolChoice === 'required') {
      body.tool_choice = { type: 'any' }
    } else if (request.toolChoice && typeof request.toolChoice === 'object') {
      body.tool_choice = { type: 'tool', name: request.toolChoice.name }
    }
  }

  const resp = await fetchWithTimeout(
    endpoint,
    { method: 'POST', headers, body: JSON.stringify(body) },
    timeoutMs
  )
  const raw = await resp.text()
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}: ${raw.slice(0, 500) || resp.statusText}`)
  }

  const data = JSON.parse(raw) as {
    content?: Array<{ type?: string; text?: string; id?: string; name?: string; input?: unknown }>
    usage?: { input_tokens?: number; output_tokens?: number }
  }
  const content = (data.content ?? [])
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('')

  const toolCalls: AiToolCall[] = []
  for (let i = 0; i < (data.content ?? []).length; i++) {
    const b = data.content![i]
    if (b.type === 'tool_use' && b.name) {
      const parsed = safeParseToolArgs(b.input)
      toolCalls.push({
        id: String(b.id || `toolu_${Date.now()}_${i}`),
        name: b.name,
        arguments: parsed.args,
        rawArguments: parsed.rawText
      })
    }
  }

  return {
    content,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    usage: data.usage
      ? {
          promptTokens: data.usage.input_tokens,
          completionTokens: data.usage.output_tokens,
          totalTokens: (data.usage.input_tokens ?? 0) + (data.usage.output_tokens ?? 0)
        }
      : undefined
  }
}

async function callGemini(
  profile: AiProfile,
  model: string,
  request: AiChatRequest,
  timeoutMs: number
): Promise<ProviderChatOut> {
  const clean = profile.baseUrl.trim().replace(/\/+$/, '')
  const baseWithVer = /\/v\d+(?:beta)?$/i.test(clean) ? clean : `${clean}/v1beta`
  const modelPath = model.startsWith('models/') ? model : `models/${model}`
  const endpoint = `${baseWithVer}/${modelPath}:generateContent`

  const systemParts: string[] = []
  const contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> = []

  for (const msg of request.messages) {
    if (msg.role === 'system') {
      systemParts.push(extractTextFromParts(msg.content))
      continue
    }
    if (msg.role === 'tool') {
      contents.push({
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: msg.name || 'tool',
              response: {
                result: typeof msg.content === 'string' ? msg.content : extractTextFromParts(msg.content)
              }
            }
          }
        ]
      })
      continue
    }
    const parts: Array<Record<string, unknown>> = []
    if (typeof msg.content === 'string') {
      if (msg.content) parts.push({ text: msg.content })
    } else {
      for (const part of msg.content) {
        if (part.type === 'text') {
          parts.push({ text: part.text })
        } else if (part.type === 'image_url') {
          const parsed = parseDataUrl(part.image_url.url)
          if (parsed) {
            parts.push({ inlineData: { mimeType: parsed.mimeType, data: parsed.data } })
          }
        }
      }
    }
    if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      for (const tc of msg.toolCalls) {
        parts.push({ functionCall: { name: tc.name, args: tc.arguments ?? {} } })
      }
    }
    if (parts.length > 0) {
      contents.push({ role: msg.role === 'assistant' ? 'model' : 'user', parts })
    }
  }

  const generationConfig: Record<string, unknown> = {}
  const temp = request.temperature ?? profile.temperature
  if (temp !== undefined) generationConfig.temperature = temp
  const maxTokens = request.maxTokens ?? profile.maxTokens
  if (maxTokens !== undefined) generationConfig.maxOutputTokens = maxTokens
  const reasoningEffort = request.reasoningEffort ?? profile.reasoningEffort
  if (reasoningEffort) {
    if (reasoningEffort === 'none') {
      generationConfig.thinkingConfig = { thinkingBudget: 0 }
    } else if (/gemini-3/i.test(model)) {
      const levelMap: Record<Exclude<AiReasoningEffort, 'none'>, string> = {
        minimal: 'MINIMAL',
        low: 'LOW',
        medium: 'MEDIUM',
        high: 'HIGH',
        xhigh: 'HIGH'
      }
      generationConfig.thinkingConfig = { thinkingLevel: levelMap[reasoningEffort] }
    } else {
      const budgetMap: Record<Exclude<AiReasoningEffort, 'none'>, number> = {
        minimal: 512,
        low: 2048,
        medium: 8192,
        high: 16384,
        xhigh: 24576
      }
      generationConfig.thinkingConfig = { thinkingBudget: budgetMap[reasoningEffort] }
    }
  }
  if (request.responseFormat === 'json') {
    generationConfig.responseMimeType = 'application/json'
  }

  const body: Record<string, unknown> = { contents }
  if (systemParts.length > 0) {
    body.systemInstruction = { parts: [{ text: systemParts.join('\n\n') }] }
  }
  if (Object.keys(generationConfig).length > 0) {
    body.generationConfig = generationConfig
  }
  if (request.tools && request.tools.length > 0) {
    body.tools = [
      {
        functionDeclarations: request.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters
        }))
      }
    ]
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(profile.headers ?? {})
  }
  if (profile.apiKey) headers['x-goog-api-key'] = profile.apiKey

  const resp = await fetchWithTimeout(
    endpoint,
    { method: 'POST', headers, body: JSON.stringify(body) },
    timeoutMs
  )
  const raw = await resp.text()
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}: ${raw.slice(0, 500) || resp.statusText}`)
  }

  const data = JSON.parse(raw) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{
          text?: string
          functionCall?: { name?: string; args?: Record<string, unknown> }
        }>
      }
    }>
    usageMetadata?: {
      promptTokenCount?: number
      candidatesTokenCount?: number
      totalTokenCount?: number
    }
  }
  const respParts = data.candidates?.[0]?.content?.parts ?? []
  const content = respParts.map((p) => p.text || '').join('')
  const toolCalls: AiToolCall[] = []
  for (let i = 0; i < respParts.length; i++) {
    const fc = respParts[i].functionCall
    if (fc?.name) {
      const parsed = safeParseToolArgs(fc.args)
      toolCalls.push({
        id: `gem_call_${Date.now()}_${i}`,
        name: fc.name,
        arguments: parsed.args,
        rawArguments: parsed.rawText
      })
    }
  }

  return {
    content,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    usage: data.usageMetadata
      ? {
          promptTokens: data.usageMetadata.promptTokenCount,
          completionTokens: data.usageMetadata.candidatesTokenCount,
          totalTokens: data.usageMetadata.totalTokenCount
        }
      : undefined
  }
}

async function runChatAgainstProfile(
  profile: AiProfile,
  request: AiChatRequest
): Promise<AiChatResponse> {
  const started = Date.now()
  const model = (request.model || profile.model || '').trim()
  if (!model) {
    return {
      ok: false,
      durationMs: 0,
      error: `AI 配置「${profile.name}」未设置模型名称`
    }
  }
  if (!Array.isArray(request.messages) || request.messages.length === 0) {
    return { ok: false, durationMs: 0, error: 'messages 不能为空' }
  }

  const timeoutMs = Math.min(Math.max(request.timeoutMs ?? 90_000, 5000), 300_000)

  try {
    let out: ProviderChatOut
    if (profile.provider === 'anthropic') {
      out = await callAnthropic(profile, model, request, timeoutMs)
    } else if (profile.provider === 'gemini') {
      out = await callGemini(profile, model, request, timeoutMs)
    } else {
      out = await callOpenAiCompatible(profile, model, request, timeoutMs)
    }
    return {
      ok: true,
      content: out.content,
      toolCalls: out.toolCalls,
      model,
      profileId: profile.id,
      profileName: profile.name,
      provider: profile.provider,
      usage: out.usage,
      durationMs: Date.now() - started
    }
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError'
    return {
      ok: false,
      model,
      profileId: profile.id,
      profileName: profile.name,
      provider: profile.provider,
      durationMs: Date.now() - started,
      error: isAbort
        ? `请求超时（超过 ${Math.round(timeoutMs / 1000)}s）`
        : err instanceof Error
          ? err.message
          : String(err)
    }
  }
}

export async function chatWithGlobalAi(request: AiChatRequest): Promise<AiChatResponse> {
  const profile = resolveAiProfile(request.profileId)
  if (!profile) {
    return {
      ok: false,
      durationMs: 0,
      error: '尚未配置全局 AI 接口，请先前往 ToolBox「设置 → AI 配置」添加一个模型配置'
    }
  }
  return await runChatAgainstProfile(profile, request)
}

function coerceProfileTarget(profileIdOrDraft: string | AiProfileUpsertInput): AiProfile | null {
  if (typeof profileIdOrDraft === 'string') {
    const cfg = loadConfig()
    return cfg.profiles.find((p) => p.id === profileIdOrDraft) ?? null
  }
  const now = new Date().toISOString()
  return {
    id: profileIdOrDraft.id || 'draft',
    name: String(profileIdOrDraft.name || '临时测试配置').trim(),
    provider: normalizeProvider(profileIdOrDraft.provider),
    baseUrl: String(profileIdOrDraft.baseUrl || '').trim().replace(/\/+$/, ''),
    apiKey: String(profileIdOrDraft.apiKey || '').trim(),
    model: String(profileIdOrDraft.model || '').trim(),
    models: normalizeStringList(profileIdOrDraft.models),
    temperature: profileIdOrDraft.temperature,
    maxTokens: profileIdOrDraft.maxTokens,
    reasoningEffort: normalizeReasoningEffort(profileIdOrDraft.reasoningEffort),
    headers: normalizeHeaders(profileIdOrDraft.headers),
    tags: normalizeStringList(profileIdOrDraft.tags),
    enabled: true,
    createdAt: now,
    updatedAt: now
  }
}

export async function testAiProfile(
  profileIdOrDraft: string | AiProfileUpsertInput
): Promise<AiChatResponse> {
  const profile = coerceProfileTarget(profileIdOrDraft)
  if (!profile) {
    return { ok: false, durationMs: 0, error: '找不到目标 AI 配置' }
  }
  if (!profile.baseUrl) {
    return { ok: false, durationMs: 0, error: '请先填写 API Base URL' }
  }
  if (!profile.model) {
    return { ok: false, durationMs: 0, error: '请先填写模型名称' }
  }
  const probeMessages: AiChatMessage[] = [
    { role: 'user', content: 'Reply with OK only.' }
  ]
  const usesReasoning = Boolean(profile.reasoningEffort && profile.reasoningEffort !== 'none')
  return await runChatAgainstProfile(profile, {
    messages: probeMessages,
    temperature: usesReasoning ? undefined : 0,
    maxTokens: usesReasoning ? undefined : 16,
    timeoutMs: usesReasoning ? 45_000 : 25_000
  })
}

export async function fetchAiProfileModels(
  profileIdOrDraft: string | AiProfileUpsertInput
): Promise<AiModelsFetchResult> {
  const profile = coerceProfileTarget(profileIdOrDraft)
  if (!profile || !profile.baseUrl) {
    return { ok: false, models: [], error: '请先填写 API Base URL' }
  }

  try {
    const headers: Record<string, string> = { ...(profile.headers ?? {}) }
    let url = ''

    if (profile.provider === 'gemini') {
      const clean = profile.baseUrl.replace(/\/+$/, '')
      const baseWithVer = /\/v\d+(?:beta)?$/i.test(clean) ? clean : `${clean}/v1beta`
      url = `${baseWithVer}/models`
      if (profile.apiKey) headers['x-goog-api-key'] = profile.apiKey
    } else if (profile.provider === 'anthropic') {
      const clean = profile.baseUrl.replace(/\/+$/, '')
      url = clean.endsWith('/v1') ? `${clean}/models` : `${clean}/v1/models`
      headers['anthropic-version'] = '2023-06-01'
      if (profile.apiKey) headers['x-api-key'] = profile.apiKey
    } else {
      url = resolveOpenAiEndpoint(profile.baseUrl, 'models')
      if (profile.apiKey) headers.Authorization = `Bearer ${profile.apiKey}`
    }

    const resp = await fetchWithTimeout(url, { method: 'GET', headers }, 15_000)
    const raw = await resp.text()
    if (!resp.ok) {
      return {
        ok: false,
        models: [],
        error: `拉取模型失败 (HTTP ${resp.status}): ${raw.slice(0, 240)}`
      }
    }

    const parsed = JSON.parse(raw) as {
      data?: Array<{ id?: string }>
      models?: Array<{ name?: string; id?: string }>
    }

    const found: string[] = []
    if (Array.isArray(parsed.data)) {
      for (const item of parsed.data) {
        if (typeof item?.id === 'string' && item.id.trim()) found.push(item.id.trim())
      }
    } else if (Array.isArray(parsed.models)) {
      for (const item of parsed.models) {
        const rawName = String(item?.id || item?.name || '').trim()
        if (rawName) found.push(rawName.replace(/^models\//, ''))
      }
    }

    const unique = Array.from(new Set(found)).sort((a, b) => a.localeCompare(b))
    return {
      ok: true,
      models: unique,
      error: unique.length === 0 ? '接口返回成功但未解析到模型列表' : undefined
    }
  } catch (err) {
    return {
      ok: false,
      models: [],
      error: err instanceof Error ? err.message : String(err)
    }
  }
}
