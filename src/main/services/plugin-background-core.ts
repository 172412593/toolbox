import type { PetNotifyRequest, PetReactRequest } from '@shared/types'

const MAX_NDJSON_BUFFER_CHARS = 4 * 1024 * 1024

export const BACKGROUND_MAX_CRASHES_PER_WINDOW = 5
export const BACKGROUND_CRASH_WINDOW_MS = 5 * 60 * 1000

const BACKOFF_SCHEDULE_MS = [2000, 5000, 10000, 20000, 30000] as const

export function computeRestartBackoffMs(recentCrashCount: number): number | null {
  if (!Number.isFinite(recentCrashCount) || recentCrashCount <= 0) return BACKOFF_SCHEDULE_MS[0]
  if (recentCrashCount > BACKGROUND_MAX_CRASHES_PER_WINDOW) return null
  const idx = Math.min(BACKOFF_SCHEDULE_MS.length - 1, Math.max(0, Math.floor(recentCrashCount) - 1))
  return BACKOFF_SCHEDULE_MS[idx]
}

export function splitNdjsonBuffer(
  existing: string,
  chunk: string
): { lines: string[]; rest: string } {
  const combined = existing + chunk
  const safe =
    combined.length > MAX_NDJSON_BUFFER_CHARS
      ? combined.slice(combined.length - MAX_NDJSON_BUFFER_CHARS)
      : combined
  const parts = safe.split(/\r?\n/)
  const rest = parts.pop() ?? ''
  return { lines: parts, rest }
}

export type ParsedBackgroundChildMessage =
  | {
      kind: 'call'
      id?: string
      method: string
      params: Record<string, unknown>
    }
  | {
      kind: 'rpc-response'
      id: string
      ok: boolean
      result?: unknown
      error?: string
    }
  | {
      kind: 'log'
      level: 'info' | 'warn' | 'error'
      message: string
    }

export function parseBackgroundChildMessage(line: string): ParsedBackgroundChildMessage | null {
  const trimmed = String(line || '').trim()
  if (!trimmed || trimmed[0] !== '{') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const rec = parsed as Record<string, unknown>

  if (rec.type === 'rpc-response' && typeof rec.id === 'string' && rec.id.trim()) {
    return {
      kind: 'rpc-response',
      id: rec.id.trim(),
      ok: rec.ok !== false,
      result: rec.result,
      error: typeof rec.error === 'string' ? rec.error : undefined
    }
  }

  if (rec.type === 'log' && typeof rec.message === 'string') {
    const lvl = rec.level === 'error' || rec.level === 'warn' ? rec.level : 'info'
    return {
      kind: 'log',
      level: lvl,
      message: rec.message.slice(0, 1000)
    }
  }

  if (typeof rec.method === 'string' && rec.method.trim()) {
    const rawParams = rec.params
    const params =
      rawParams && typeof rawParams === 'object' && !Array.isArray(rawParams)
        ? (rawParams as Record<string, unknown>)
        : {}
    return {
      kind: 'call',
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : undefined,
      method: rec.method.trim(),
      params
    }
  }

  return null
}

export type OneShotScriptPetEvent =
  | { kind: 'notify'; request: PetNotifyRequest }
  | { kind: 'react'; request: PetReactRequest }

const EVENT_PREFIXES = ['__TOOLBOX_EVENT__:', '__TOOLBOX_PET_NOTIFY__:'] as const

export function parseOneShotPetEventLine(line: string): OneShotScriptPetEvent | null {
  const trimmed = String(line || '').trim()
  if (!trimmed) return null

  let jsonPart = ''
  let implicitNotify = false

  for (const prefix of EVENT_PREFIXES) {
    if (trimmed.startsWith(prefix)) {
      jsonPart = trimmed.slice(prefix.length).trim()
      implicitNotify = prefix === '__TOOLBOX_PET_NOTIFY__:'
      break
    }
  }
  if (!jsonPart) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(jsonPart)
  } catch {
    if (implicitNotify && jsonPart) {
      return { kind: 'notify', request: { text: jsonPart } }
    }
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const rec = parsed as Record<string, unknown>

  if (implicitNotify || rec.type === 'pet.notify' || rec.type === 'pet_notify') {
    const payload =
      rec.payload && typeof rec.payload === 'object' && !Array.isArray(rec.payload)
        ? (rec.payload as Record<string, unknown>)
        : rec
    const text = typeof payload.text === 'string' ? payload.text.trim() : ''
    if (!text) return null
    return {
      kind: 'notify',
      request: payload as unknown as PetNotifyRequest
    }
  }

  if (rec.type === 'pet.react' || rec.type === 'pet_react') {
    const payload =
      rec.payload && typeof rec.payload === 'object' && !Array.isArray(rec.payload)
        ? (rec.payload as Record<string, unknown>)
        : rec
    return {
      kind: 'react',
      request: payload as unknown as PetReactRequest
    }
  }

  return null
}

export function extractPetNotifyFromScriptResult(result: unknown): PetNotifyRequest | null {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return null
  const rec = result as Record<string, unknown>
  if (typeof rec.petSpeak === 'string' && rec.petSpeak.trim()) {
    return { text: rec.petSpeak.trim() }
  }
  if (typeof rec.petNotify === 'string' && rec.petNotify.trim()) {
    return { text: rec.petNotify.trim() }
  }
  if (rec.petNotify && typeof rec.petNotify === 'object' && !Array.isArray(rec.petNotify)) {
    const notifyObj = rec.petNotify as Record<string, unknown>
    if (typeof notifyObj.text === 'string' && notifyObj.text.trim()) {
      return notifyObj as unknown as PetNotifyRequest
    }
  }
  return null
}
