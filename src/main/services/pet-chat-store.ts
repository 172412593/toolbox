import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type {
  PetChatHistoryArtifact,
  PetChatHistoryItem,
  PetChatHistoryStep
} from '@shared/types'

export const MAX_PERSISTED_PET_MESSAGES = 80
const MAX_CONTENT_CHARS = 16_000
const MAX_STEPS_PER_MESSAGE = 32

interface StoredPetChatHistory {
  version: 1
  updatedAt: string
  messages: PetChatHistoryItem[]
}

function sanitizeStep(raw: unknown, idx: number): PetChatHistoryStep | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const kind = r.kind
  const status = r.status
  if (
    kind !== 'builtin' &&
    kind !== 'mcp' &&
    kind !== 'reaction' &&
    kind !== 'wait' &&
    kind !== 'nudge'
  ) {
    return null
  }
  const normalizedStatus: PetChatHistoryStep['status'] =
    status === 'ok' || status === 'error' || status === 'aborted' ? status : 'ok'
  const toolName = String(r.toolName || '').trim()
  const label = String(r.label || '').trim()
  if (!toolName && !label) return null

  return {
    id: String(r.id || `step_${idx}`),
    stepIndex: typeof r.stepIndex === 'number' && Number.isFinite(r.stepIndex) ? r.stepIndex : idx + 1,
    kind,
    toolName: toolName || 'tool',
    label: label || toolName || '步骤',
    status: normalizedStatus,
    argsSummary: typeof r.argsSummary === 'string' ? r.argsSummary.slice(0, 240) : undefined,
    resultSummary: typeof r.resultSummary === 'string' ? r.resultSummary.slice(0, 320) : undefined,
    durationMs:
      typeof r.durationMs === 'number' && Number.isFinite(r.durationMs) && r.durationMs >= 0
        ? Math.round(r.durationMs)
        : undefined
  }
}

function sanitizeArtifact(raw: unknown): PetChatHistoryArtifact | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const kind = r.kind === 'url' ? 'url' : r.kind === 'file' ? 'file' : null
  const value = typeof r.value === 'string' ? r.value.trim() : ''
  const label = typeof r.label === 'string' ? r.label.trim() : ''
  if (!kind || !value) return null
  const mediaKind =
    r.mediaKind === 'video' ||
    r.mediaKind === 'image' ||
    r.mediaKind === 'audio' ||
    r.mediaKind === 'doc' ||
    r.mediaKind === 'file'
      ? r.mediaKind
      : undefined
  return {
    kind,
    value: value.slice(0, 2000),
    label: (label || value).slice(0, 240),
    mediaKind
  }
}

export function sanitizePetChatHistory(rawItems: unknown): PetChatHistoryItem[] {
  if (!Array.isArray(rawItems)) return []
  const cleaned: PetChatHistoryItem[] = []
  for (let i = 0; i < rawItems.length; i++) {
    const raw = rawItems[i]
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const role = r.role === 'user' ? 'user' : r.role === 'assistant' ? 'assistant' : null
    if (!role) continue
    const content = typeof r.content === 'string' ? r.content.slice(0, MAX_CONTENT_CHARS) : ''
    const steps = Array.isArray(r.steps)
      ? r.steps
          .slice(0, MAX_STEPS_PER_MESSAGE)
          .map((s, idx) => sanitizeStep(s, idx))
          .filter((s): s is PetChatHistoryStep => s !== null)
      : undefined
    const artifacts = Array.isArray(r.artifacts)
      ? r.artifacts
          .slice(0, 12)
          .map((a) => sanitizeArtifact(a))
          .filter((a): a is PetChatHistoryArtifact => a !== null)
      : undefined

    // Skip empty placeholder messages (e.g. transient confirm-card-only entries)
    if (!content.trim() && (!steps || steps.length === 0) && (!artifacts || artifacts.length === 0)) {
      continue
    }

    cleaned.push({
      id: String(r.id || `hist_${Date.now()}_${i}`),
      role,
      content,
      reactionBadge: typeof r.reactionBadge === 'string' ? r.reactionBadge.slice(0, 160) : undefined,
      attachedLabel: typeof r.attachedLabel === 'string' ? r.attachedLabel.slice(0, 240) : undefined,
      memorySummary: typeof r.memorySummary === 'string' ? r.memorySummary.slice(0, 1200) : undefined,
      totalDurationMs:
        typeof r.totalDurationMs === 'number' && Number.isFinite(r.totalDurationMs)
          ? Math.round(r.totalDurationMs)
          : undefined,
      timestamp:
        typeof r.timestamp === 'number' && Number.isFinite(r.timestamp) ? r.timestamp : undefined,
      steps: steps && steps.length > 0 ? steps : undefined,
      artifacts: artifacts && artifacts.length > 0 ? artifacts : undefined
    })
  }
  return cleaned.slice(-MAX_PERSISTED_PET_MESSAGES)
}

export function loadPetChatHistoryFromFile(filePath: string): PetChatHistoryItem[] {
  if (!existsSync(filePath)) return []
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf-8')) as Partial<StoredPetChatHistory>
    return sanitizePetChatHistory(raw.messages)
  } catch {
    return []
  }
}

export function savePetChatHistoryToFile(filePath: string, items: PetChatHistoryItem[]): boolean {
  try {
    const dir = path.dirname(filePath)
    mkdirSync(dir, { recursive: true })
    const sanitized = sanitizePetChatHistory(items)
    const payload: StoredPetChatHistory = {
      version: 1,
      updatedAt: new Date().toISOString(),
      messages: sanitized
    }
    const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`
    writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf-8')
    renameSync(tmpPath, filePath)
    return true
  } catch {
    return false
  }
}

export function clearPetChatHistoryFile(filePath: string): boolean {
  try {
    if (existsSync(filePath)) {
      rmSync(filePath, { force: true })
    }
    return true
  } catch {
    return false
  }
}
