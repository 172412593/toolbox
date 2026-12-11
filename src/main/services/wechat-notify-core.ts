export type WechatPrivacyMode = 'full' | 'sender-only' | 'minimal'

export interface ParsedToastMessage {
  sender: string
  body: string
  lines: string[]
}

export interface FormattedWechatBubble {
  title: string
  text: string
}

const XML_ENTITY_MAP: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'"
}

export function decodeXmlEntities(input: string): string {
  return String(input || '').replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, entity) => {
    const key = String(entity)
    if (key.startsWith('#x') || key.startsWith('#X')) {
      const code = Number.parseInt(key.slice(2), 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : full
    }
    if (key.startsWith('#')) {
      const code = Number.parseInt(key.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : full
    }
    return XML_ENTITY_MAP[key] ?? full
  })
}

export function parseWindowsToastPayload(payload: Buffer | Uint8Array | string | null | undefined): ParsedToastMessage {
  if (!payload) return { sender: '', body: '', lines: [] }
  const xml =
    typeof payload === 'string'
      ? payload
      : Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).toString('utf-8')

  const lines: string[] = []
  const textTagRe = /<text\b[^>]*>([\s\S]*?)<\/text>/gi
  let match: RegExpExecArray | null
  while ((match = textTagRe.exec(xml)) !== null) {
    const rawInner = match[1].replace(/<[^>]+>/g, '')
    const decoded = decodeXmlEntities(rawInner).replace(/\s+/g, ' ').trim()
    if (decoded) lines.push(decoded)
  }

  if (lines.length === 0) {
    return { sender: '', body: '', lines: [] }
  }

  // Some WeChat notification templates put app title ("微信" / "WeChat") as line 0
  const normalizedLines =
    lines.length >= 3 && /^(?:微信|wechat|weixin)$/i.test(lines[0]) ? lines.slice(1) : lines

  if (normalizedLines.length >= 2) {
    return {
      sender: normalizedLines[0],
      body: normalizedLines.slice(1).join(' '),
      lines: normalizedLines
    }
  }

  const single = normalizedLines[0]
  const colonIdx = single.search(/[:：]\s*/)
  if (colonIdx > 0 && colonIdx <= 28) {
    const left = single.slice(0, colonIdx).trim()
    const right = single.slice(colonIdx + 1).trim()
    if (left && right) {
      return { sender: left, body: right, lines: normalizedLines }
    }
  }

  return { sender: '', body: single, lines: normalizedLines }
}

export function expandKnownFolderPath(rawPath: string, env: Record<string, string | undefined> = process.env): string {
  const s = String(rawPath || '').trim()
  if (!s) return ''
  const pf = env['ProgramFiles'] || 'C:\\Program Files'
  const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
  const local = env['LOCALAPPDATA'] || ''
  return s
    .replace(/^\{6D809377-6AF0-444B-8957-A3773F02200E\}/i, pf)
    .replace(/^\{7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E\}/i, pf86)
    .replace(/^\{F1B32785-6FBA-4FCF-9D55-7B8E7F157091\}/i, local)
}

export function parseNotifyIconWechatMapping(
  regOutput: string,
  env: Record<string, string | undefined> = process.env
): { aumids: string[]; exePaths: string[] } {
  const aumids = new Set<string>()
  const exePaths = new Set<string>()
  let currentKeyId = ''

  for (const rawLine of String(regOutput || '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const keyMatch = line.match(/\\NotifyIconSettings\\([0-9A-Za-z_-]+)$/i)
    if (keyMatch) {
      currentKeyId = keyMatch[1]
      continue
    }
    const valMatch = line.match(/^ExecutablePath\s+REG_(?:EXPAND_)?SZ\s+(.+)$/i)
    if (valMatch && currentKeyId) {
      const exeRaw = valMatch[1].trim()
      if (/\\(?:Weixin|WeChat)\.exe$/i.test(exeRaw)) {
        aumids.add(`NotifyIconGeneratedAumid_${currentKeyId}`)
        const expanded = expandKnownFolderPath(exeRaw, env)
        if (expanded) exePaths.add(expanded)
      }
    }
  }

  return {
    aumids: Array.from(aumids),
    exePaths: Array.from(exePaths)
  }
}

export function isWechatNotificationHandler(
  primaryId: string,
  knownNotifyIconAumids: ReadonlySet<string>,
  extraAppIds: readonly string[] = []
): boolean {
  const raw = String(primaryId || '').trim()
  if (!raw) return false
  const lower = raw.toLowerCase()

  if (extraAppIds.some((id) => String(id || '').trim().toLowerCase() === lower)) {
    return true
  }

  if (knownNotifyIconAumids.has(lower)) {
    return true
  }

  // Exclude share targets / input methods / mini-program runtimes
  if (/(?:share|wetype|输入法|wxwork|wecom|企业微信|appex)/i.test(raw)) {
    return false
  }

  return /(?:^|[\\/.!_-])(?:weixin|wechat)(?:\.exe)?(?:$|[!._-])|微信/i.test(raw)
}

function clipText(text: string, maxLen: number): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, Math.max(4, maxLen - 1))}…`
}

export function formatWechatBubbleText(
  msg: { sender: string; body: string },
  privacyMode: WechatPrivacyMode = 'full'
): FormattedWechatBubble {
  const sender = String(msg.sender || '').trim()
  const body = String(msg.body || '').trim()

  if (privacyMode === 'minimal') {
    return {
      title: '微信新消息',
      text: '收到一条新的微信消息'
    }
  }

  if (privacyMode === 'sender-only') {
    return {
      title: '微信新消息',
      text: sender ? `收到来自「${clipText(sender, 24)}」的新消息` : '收到一条新的微信消息'
    }
  }

  if (sender && body) {
    return {
      title: '微信新消息',
      text: `${clipText(sender, 22)}：${clipText(body, 88)}`
    }
  }

  return {
    title: '微信新消息',
    text: clipText(body || sender || '收到一条新的微信消息', 92)
  }
}

export class WechatNotificationDeduper {
  private seenIds = new Set<string>()
  private recentContent = new Map<string, number>()
  private readonly windowMs: number

  constructor(windowMs = 4000) {
    this.windowMs = windowMs
  }

  shouldEmit(
    key: { order?: number; id?: number; sender: string; body: string },
    now = Date.now()
  ): boolean {
    if (key.order !== undefined || key.id !== undefined) {
      const idSig = `${key.order ?? ''}:${key.id ?? ''}`
      if (this.seenIds.has(idSig)) return false
      this.seenIds.add(idSig)
      if (this.seenIds.size > 500) {
        const first = this.seenIds.values().next().value
        if (first) this.seenIds.delete(first)
      }
    }

    // Prune stale entries
    for (const [k, ts] of this.recentContent) {
      if (now - ts > this.windowMs) {
        this.recentContent.delete(k)
      }
    }

    const contentSig = `${key.sender.trim()}|${key.body.trim()}`
    if (contentSig !== '|') {
      const prevTs = this.recentContent.get(contentSig)
      if (prevTs !== undefined && now - prevTs <= this.windowMs) {
        return false
      }
      this.recentContent.set(contentSig, now)
    }

    return true
  }
}
