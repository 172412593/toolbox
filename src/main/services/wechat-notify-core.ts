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

export interface WechatUiaUnreadItem {
  sender: string
  unreadCount: number
  preview: string
  source: 'tray-popup' | 'main-window' | 'tray-badge'
}

const WECHAT_CHROME_LABELS = new Set([
  '暂不处理',
  '忽略全部',
  '全部忽略',
  '取消',
  '关闭',
  '最小化',
  '最大化',
  '还原',
  '微信',
  'wechat',
  'weixin',
  '新消息',
  '新通知',
  '打开微信',
  '聊天',
  '通讯录',
  '收藏',
  '朋友圈',
  '视频号',
  '看一看',
  '搜一搜',
  '小程序',
  '小程序面板',
  '手机',
  '设置',
  '设置及其他',
  '搜索',
  '锁定',
  '折叠置顶聊天',
  '展开置顶聊天',
  '置顶'
])

function isWechatChromeText(text: string): boolean {
  const clean = String(text || '').trim()
  if (!clean) return true
  if (WECHAT_CHROME_LABELS.has(clean.toLowerCase())) return true
  if (/^(?:\d{1,2}:\d{2}|昨天|前天|星期[一二三四五六日天]|\d{2,4}[/-]\d{1,2}[/-]\d{1,2})$/.test(clean)) {
    return true
  }
  return false
}

function stripTrailingTimeToken(text: string): string {
  return String(text || '')
    .replace(
      /\s+(?:\d{1,2}:\d{2}|昨天(?:\s+\d{1,2}:\d{2})?|前天(?:\s+\d{1,2}:\d{2})?|星期[一二三四五六日天]|\d{2,4}[/-]\d{1,2}[/-]\d{1,2})$/,
      ''
    )
    .trim()
}

/**
 * Parses accessible text nodes from WeChat 4.x / 3.x tray message popup
 * (e.g. ["1", "雷永麟", "暂不处理"] or ["雷永麟", "2", "在吗", "暂不处理"]).
 */
export function parseTrayPopupTexts(rawTexts: readonly string[]): WechatUiaUnreadItem[] {
  const tokens = rawTexts
    .map((t) => String(t || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)

  const out: WechatUiaUnreadItem[] = []
  const seenSenders = new Set<string>()
  const firstMeaningful = tokens.find((t) => !isWechatChromeText(t))
  const prefixBadgeLayout = Boolean(firstMeaningful && /^(\d{1,3})\+?$/.test(firstMeaningful))
  let pendingCount: number | null = null

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (isWechatChromeText(tok)) continue

    // Pure unread count badge like "1", "12", "99+"
    const pureNum = tok.match(/^(\d{1,3})\+?$/)
    if (pureNum) {
      const cnt = Number.parseInt(pureNum[1], 10)
      if (cnt > 0) {
        if (prefixBadgeLayout) {
          pendingCount = cnt
        } else if (out.length > 0 && out[out.length - 1].unreadCount === 1) {
          out[out.length - 1].unreadCount = cnt
        } else {
          pendingCount = cnt
        }
      }
      continue
    }

    // Combined format like "雷永麟 1条未读 你好"
    const combined = parseWechatSessionLabel(tok)
    if (combined) {
      const key = combined.sender.toLowerCase()
      if (!seenSenders.has(key)) {
        seenSenders.add(key)
        out.push({
          ...combined,
          unreadCount: Math.max(combined.unreadCount, pendingCount ?? 1),
          source: 'tray-popup'
        })
      }
      pendingCount = null
      continue
    }

    // Standard sender name token
    const sender = tok.slice(0, 48)
    const key = sender.toLowerCase()
    if (seenSenders.has(key)) {
      pendingCount = null
      continue
    }

    let unreadCount = pendingCount ?? 1
    pendingCount = null

    // In suffix-badge layout (e.g. ["雷永麟", "3", "产品讨论群", "5"]), consume the immediately following badge count
    if (!prefixBadgeLayout) {
      const after = tokens[i + 1]
      if (after && /^(\d{1,3})\+?$/.test(after)) {
        unreadCount = Number.parseInt(after, 10) || unreadCount
        i++
      }
    }

    seenSenders.add(key)
    out.push({
      sender,
      unreadCount,
      preview: '',
      source: 'tray-popup'
    })
  }

  return out
}

/**
 * Parses a single WeChat 3.x / 4.x main window session ListItem accessible name,
 * e.g. "雷永麟 1条未读 刚才那个需求看下 14:42" or "产品群 3条新消息 [图片] 14:43".
 */
export function parseWechatSessionLabel(rawName: string): WechatUiaUnreadItem | null {
  const normalized = String(rawName || '')
    .replace(/\r\n/g, '\n')
    .replace(/\t+/g, ' ')
    .trim()
  if (!normalized) return null

  // Pattern A: "<sender> <N>条未读|新消息 <optional preview> <optional time>"
  const m1 = normalized.match(
    /^([^\n]+?)\s+(\d{1,4})\s*条(?:未读|新消息)(?:消息)?(?:\s+([\s\S]*))?$/
  )
  if (m1) {
    const sender = m1[1].replace(/\s*已置顶\s*$/, '').trim()
    const count = Number.parseInt(m1[2], 10)
    const preview = stripTrailingTimeToken((m1[3] || '').replace(/\s+/g, ' ').trim())
    if (sender && !isWechatChromeText(sender) && count > 0) {
      return { sender, unreadCount: count, preview, source: 'main-window' }
    }
  }

  // Pattern B: "<sender> [<N>条] <preview>" or "<sender> (<N>条未读)"
  const m2 = normalized.match(
    /^([^\n]+?)\s*[[(（](\d{1,4})\s*条(?:未读|新消息)?[\])）]\s*([\s\S]*)$/
  )
  if (m2) {
    const sender = m2[1].replace(/\s*已置顶\s*$/, '').trim()
    const count = Number.parseInt(m2[2], 10)
    const preview = stripTrailingTimeToken((m2[3] || '').replace(/\s+/g, ' ').trim())
    if (sender && !isWechatChromeText(sender) && count > 0) {
      return { sender, unreadCount: count, preview, source: 'main-window' }
    }
  }

  // Pattern C: Multi-line ListItem name with unread badge line
  const parts = normalized
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  if (parts.length >= 2) {
    const countIdx = parts.findIndex((p) => /^(\d{1,4})\s*条(?:未读|新消息)/.test(p))
    if (countIdx >= 1) {
      const sender = parts[0].replace(/\s*已置顶\s*$/, '').trim()
      const cntMatch = parts[countIdx].match(/^(\d{1,4})/)
      const count = cntMatch ? Number.parseInt(cntMatch[1], 10) : 1
      const rest = parts
        .slice(countIdx + 1)
        .filter((p) => !isWechatChromeText(p))
        .join(' ')
      if (sender && !isWechatChromeText(sender) && count > 0) {
        return {
          sender,
          unreadCount: count,
          preview: stripTrailingTimeToken(rest),
          source: 'main-window'
        }
      }
    }
  }

  return null
}

/**
 * Tracks currently unread WeChat conversations across UIA polls and emits ONLY newly arrived
 * messages (new unread sender, increased unread count, or changed preview text),
 * while avoiding startup spam on pre-existing unread items.
 */
export class WechatUnreadTracker {
  private initialized = false
  private tracked = new Map<
    string,
    { sender: string; unreadCount: number; preview: string; lastSeenAt: number }
  >()
  private lastTrayBadgeCount = 0

  public reset(): void {
    this.initialized = false
    this.tracked.clear()
    this.lastTrayBadgeCount = 0
  }

  public ingest(
    items: readonly WechatUiaUnreadItem[],
    options?: {
      sourceKind?: 'tray-popup' | 'main-window' | 'tray-badge'
      totalUnreadBadge?: number
      now?: number
      /** When true, treat items as a full snapshot so missing senders are considered read. */
      authoritativeSnapshot?: boolean
    }
  ): WechatUiaUnreadItem[] {
    const now = options?.now ?? Date.now()

    // First snapshot establishes baseline without spamming pre-existing unread chats
    if (!this.initialized) {
      this.initialized = true
      for (const item of items) {
        const key = item.sender.trim().toLowerCase()
        if (!key) continue
        this.tracked.set(key, {
          sender: item.sender.trim(),
          unreadCount: Math.max(1, item.unreadCount),
          preview: item.preview.trim(),
          lastSeenAt: now
        })
      }
      if (typeof options?.totalUnreadBadge === 'number') {
        this.lastTrayBadgeCount = Math.max(0, options.totalUnreadBadge)
      }
      return []
    }

    const alerts: WechatUiaUnreadItem[] = []
    const currentKeys = new Set<string>()

    for (const item of items) {
      const sender = item.sender.trim()
      const key = sender.toLowerCase()
      if (!key) continue
      currentKeys.add(key)

      const count = Math.max(1, item.unreadCount)
      const preview = item.preview.trim()
      const prev = this.tracked.get(key)

      if (!prev) {
        this.tracked.set(key, { sender, unreadCount: count, preview, lastSeenAt: now })
        alerts.push({ ...item, sender, unreadCount: count, preview })
      } else {
        const countIncreased = count > prev.unreadCount
        const previewChanged = Boolean(preview && prev.preview && preview !== prev.preview)
        const gainedPreview = Boolean(preview && !prev.preview && count >= prev.unreadCount)
        if (countIncreased || previewChanged) {
          this.tracked.set(key, {
            sender,
            unreadCount: count,
            preview: preview || prev.preview,
            lastSeenAt: now
          })
          alerts.push({ ...item, sender, unreadCount: count, preview: preview || prev.preview })
        } else {
          this.tracked.set(key, {
            sender,
            unreadCount: count,
            preview: gainedPreview ? preview : prev.preview,
            lastSeenAt: now
          })
        }
      }
    }

    // Clear read senders when receiving an authoritative snapshot (main window or cleared popup)
    if (options?.authoritativeSnapshot) {
      for (const key of Array.from(this.tracked.keys())) {
        if (!currentKeys.has(key)) {
          this.tracked.delete(key)
        }
      }
    } else {
      // Expire stale tray-popup entries after 45s of absence so future messages from the same sender re-trigger
      for (const [key, val] of Array.from(this.tracked.entries())) {
        if (!currentKeys.has(key) && now - val.lastSeenAt > 45_000) {
          this.tracked.delete(key)
        }
      }
    }

    // Fallback: if total badge increased without detailed sender items (e.g. minimized tray badge)
    if (typeof options?.totalUnreadBadge === 'number') {
      const nextBadge = Math.max(0, options.totalUnreadBadge)
      if (alerts.length === 0 && nextBadge > this.lastTrayBadgeCount) {
        alerts.push({
          sender: '',
          unreadCount: nextBadge - this.lastTrayBadgeCount,
          preview: `有 ${nextBadge} 条未读微信消息`,
          source: 'tray-badge'
        })
      }
      this.lastTrayBadgeCount = nextBadge
    }

    return alerts
  }
}
