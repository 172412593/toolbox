import path from 'node:path'
import type {
  TransferDataKind,
  TransferPayload,
  TransferTargetDescriptor
} from '@shared/types'

export type ParsedToolboxUri =
  | { kind: 'open'; pluginId: string }
  | { kind: 'settings'; tab?: string }
  | { kind: 'ask'; prompt: string }
  | { kind: 'send'; targetId: string; payload: TransferPayload }
  | { kind: 'launcher'; query?: string }
  | { kind: 'screenshot' }
  | { kind: 'unknown'; raw: string }

function normalizeExt(raw: string): string {
  const s = raw.trim().toLowerCase()
  if (!s) return ''
  return s.startsWith('.') ? s : `.${s}`
}

export function extractPayloadExtensions(payload: TransferPayload): string[] {
  const files = payload.filePaths || []
  const exts = new Set<string>()
  for (const f of files) {
    const ext = path.extname(String(f || '')).toLowerCase()
    if (ext) exts.add(ext)
  }
  return Array.from(exts)
}

/**
 * Filter and rank transfer targets that accept the given payload kind & file extensions.
 */
export function matchTransferTargets(
  payload: TransferPayload,
  targets: TransferTargetDescriptor[]
): TransferTargetDescriptor[] {
  const exts = extractPayloadExtensions(payload)
  const payloadKinds = new Set<TransferDataKind>([payload.kind])
  if (payload.kind === 'image' || payload.kind === 'video' || payload.kind === 'audio') {
    payloadKinds.add('file')
  }
  if (payload.kind === 'files') {
    payloadKinds.add('file')
  }
  if (payload.kind === 'json' || payload.kind === 'url') {
    payloadKinds.add('text')
  }

  const matched = targets.filter((t) => {
    if (payload.sourcePluginId && t.pluginId && t.pluginId === payload.sourcePluginId) {
      return false
    }
    const kindHit = t.kinds.some((k) => payloadKinds.has(k))
    if (!kindHit) return false
    if (t.extensions && t.extensions.length > 0 && exts.length > 0) {
      const allowed = new Set(t.extensions.map(normalizeExt))
      if (!exts.some((e) => allowed.has(e))) return false
    }
    return true
  })

  return matched.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.label.localeCompare(b.label, 'zh-CN'))
}

/**
 * Parse custom `toolbox://` deep links safely:
 * - `toolbox://open/<pluginId>`
 * - `toolbox://settings/<tab>`
 * - `toolbox://ask?q=...`
 * - `toolbox://send?target=<targetId>&kind=<kind>&text=...&path=...`
 * - `toolbox://launcher?q=...`
 * - `toolbox://screenshot`
 */
export function parseToolboxUri(rawUrl: string): ParsedToolboxUri {
  const trimmed = String(rawUrl || '').trim()
  if (!trimmed.toLowerCase().startsWith('toolbox://')) {
    return { kind: 'unknown', raw: trimmed }
  }
  try {
    const url = new URL(trimmed)
    const host = decodeURIComponent(url.hostname || '').toLowerCase()
    const segments = url.pathname
      .split('/')
      .map((s) => decodeURIComponent(s).trim())
      .filter(Boolean)

    if (host === 'open' && segments[0]) {
      return { kind: 'open', pluginId: segments[0] }
    }
    if (host === 'settings') {
      return { kind: 'settings', tab: segments[0] || url.searchParams.get('tab') || undefined }
    }
    if (host === 'ask') {
      const prompt = (url.searchParams.get('q') || segments.join('/') || '').trim()
      if (prompt) return { kind: 'ask', prompt }
    }
    if (host === 'send') {
      const targetId = (url.searchParams.get('target') || segments[0] || '').trim()
      const rawKind = (url.searchParams.get('kind') || '').trim().toLowerCase() as TransferDataKind
      const text = url.searchParams.get('text') || undefined
      const paths = url.searchParams.getAll('path').map((p) => p.trim()).filter(Boolean)
      const kind: TransferDataKind =
        rawKind || (paths.length > 1 ? 'files' : paths.length === 1 ? 'file' : 'text')
      if (targetId && (text || paths.length > 0)) {
        return {
          kind: 'send',
          targetId,
          payload: {
            kind,
            text,
            filePaths: paths.length > 0 ? paths : undefined
          }
        }
      }
    }
    if (host === 'launcher') {
      return { kind: 'launcher', query: url.searchParams.get('q') || undefined }
    }
    if (host === 'screenshot') {
      return { kind: 'screenshot' }
    }
  } catch {
    // Fall through to unknown
  }
  return { kind: 'unknown', raw: trimmed }
}
