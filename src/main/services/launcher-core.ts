import crypto from 'node:crypto'
import type { LauncherResultItem } from '@shared/types'

export interface LauncherPoint {
  x: number
  y: number
}

export interface LauncherRect {
  x: number
  y: number
  width: number
  height: number
}

export interface LauncherSize {
  width: number
  height: number
}

function pickCursorWorkArea(cursor: LauncherPoint, workAreas: LauncherRect[]): LauncherRect | null {
  if (!workAreas || workAreas.length === 0) return null
  for (const wa of workAreas) {
    if (
      cursor.x >= wa.x &&
      cursor.x <= wa.x + wa.width &&
      cursor.y >= wa.y &&
      cursor.y <= wa.y + wa.height
    ) {
      return wa
    }
  }
  return workAreas[0]
}

export type LauncherQueryMode = 'all' | 'clipboard' | 'storage' | 'manbo'

export interface ParsedLauncherQuery {
  mode: LauncherQueryMode
  term: string
  raw: string
}

export function parseLauncherQuery(raw: string): ParsedLauncherQuery {
  const trimmed = String(raw || '').trim()
  if (/^(?:@曼波|@manbo|ai)\s+/i.test(trimmed)) {
    return {
      mode: 'manbo',
      term: trimmed.replace(/^(?:@曼波|@manbo|ai)\s+/i, '').trim(),
      raw: trimmed
    }
  }
  if (/^(?:@曼波|@manbo)$/i.test(trimmed)) {
    return { mode: 'manbo', term: '', raw: trimmed }
  }
  if (/^(?:cb|clip|剪贴板)(?:\s+(.*))?$/i.test(trimmed)) {
    const m = trimmed.match(/^(?:cb|clip|剪贴板)(?:\s+(.*))?$/i)
    return { mode: 'clipboard', term: (m?.[1] || '').trim(), raw: trimmed }
  }
  if (/^(?:kv|db|s|存储)(?:\s+(.*))?$/i.test(trimmed)) {
    const m = trimmed.match(/^(?:kv|db|s|存储)(?:\s+(.*))?$/i)
    return { mode: 'storage', term: (m?.[1] || '').trim(), raw: trimmed }
  }
  return { mode: 'all', term: trimmed, raw: trimmed }
}

/**
 * Safe zero-eval recursive-descent arithmetic evaluator supporting + - * / % ^ ( ) and 0x hex literals.
 */
export function evaluateMathExpression(expr: string): number | null {
  const clean = expr.trim()
  if (!clean || clean.length > 120) return null
  // Must contain at least one arithmetic operator or 0x prefix so plain numbers/timestamps aren't echoed
  if (!/[+\-*/%^()]|^0x[0-9a-f]+$/i.test(clean)) return null
  if (!/^[0-9a-fA-FxX.+\-*/%^()\s]+$/.test(clean)) return null

  type Token = { kind: 'num'; value: number } | { kind: 'op'; value: string }
  const tokens: Token[] = []
  let i = 0
  while (i < clean.length) {
    const ch = clean[i]
    if (/\s/.test(ch)) {
      i++
      continue
    }
    if (ch === '0' && (clean[i + 1] === 'x' || clean[i + 1] === 'X')) {
      const m = clean.slice(i).match(/^0[xX][0-9a-fA-F]+/)
      if (!m) return null
      tokens.push({ kind: 'num', value: parseInt(m[0], 16) })
      i += m[0].length
      continue
    }
    if (/[0-9.]/.test(ch)) {
      const m = clean.slice(i).match(/^\d+(?:\.\d+)?|^\.\d+/)
      if (!m) return null
      const num = Number(m[0])
      if (!Number.isFinite(num)) return null
      tokens.push({ kind: 'num', value: num })
      i += m[0].length
      continue
    }
    if ('+-*/%^()'.includes(ch)) {
      tokens.push({ kind: 'op', value: ch })
      i++
      continue
    }
    return null
  }
  if (tokens.length === 0) return null

  let pos = 0
  const peek = () => tokens[pos]
  const consume = () => tokens[pos++]

  const parseExpr = (): number => {
    let left = parseTerm()
    while (peek()?.kind === 'op' && (peek()!.value === '+' || peek()!.value === '-')) {
      const op = consume().value
      const right = parseTerm()
      left = op === '+' ? left + right : left - right
    }
    return left
  }

  const parseTerm = (): number => {
    let left = parsePower()
    while (
      peek()?.kind === 'op' &&
      (peek()!.value === '*' || peek()!.value === '/' || peek()!.value === '%')
    ) {
      const op = consume().value
      const right = parsePower()
      if ((op === '/' || op === '%') && right === 0) {
        throw new Error('DIV_ZERO')
      }
      left = op === '*' ? left * right : op === '/' ? left / right : left % right
    }
    return left
  }

  const parsePower = (): number => {
    let base = parseUnary()
    if (peek()?.kind === 'op' && peek()!.value === '^') {
      consume()
      const exp = parsePower()
      base = Math.pow(base, exp)
    }
    return base
  }

  const parseUnary = (): number => {
    if (peek()?.kind === 'op' && (peek()!.value === '+' || peek()!.value === '-')) {
      const op = consume().value
      const val = parseUnary()
      return op === '-' ? -val : val
    }
    return parsePrimary()
  }

  const parsePrimary = (): number => {
    const tok = peek()
    if (!tok) throw new Error('EOF')
    if (tok.kind === 'num') {
      consume()
      return tok.value
    }
    if (tok.kind === 'op' && tok.value === '(') {
      consume()
      const val = parseExpr()
      if (peek()?.kind !== 'op' || peek()!.value !== ')') throw new Error('UNCLOSED')
      consume()
      return val
    }
    throw new Error('BAD_TOK')
  }

  try {
    const result = parseExpr()
    if (pos !== tokens.length || !Number.isFinite(result)) return null
    return Math.round(result * 1e10) / 1e10
  } catch {
    return null
  }
}

function formatLocalTimestamp(ms: number): string {
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/**
 * Evaluate instant zero-latency utility queries (calculator, timestamps, UUID, Base64, URL codec).
 */
export function evaluateInstantQuery(rawQuery: string, nowMs = Date.now()): LauncherResultItem[] {
  const q = String(rawQuery || '').trim()
  if (!q) return []
  const items: LauncherResultItem[] = []

  // 1. UUID generator
  if (/^uuid$/i.test(q)) {
    const u = crypto.randomUUID()
    items.push({
      id: `instant:uuid:${u}`,
      category: 'instant',
      title: u,
      subtitle: '全新随机 UUID v4 · 回车直接复制',
      badge: 'UUID',
      actionKind: 'copy',
      copyText: u
    })
  }

  // 2. Current timestamp / time
  if (/^(?:ts|now|time|时间戳)$/i.test(q)) {
    const sec = String(Math.floor(nowMs / 1000))
    const ms = String(nowMs)
    const fmt = formatLocalTimestamp(nowMs)
    items.push(
      {
        id: 'instant:ts:sec',
        category: 'instant',
        title: sec,
        subtitle: `当前 Unix 秒级时间戳（${fmt}）· 回车复制`,
        badge: '秒级 TS',
        actionKind: 'copy',
        copyText: sec
      },
      {
        id: 'instant:ts:ms',
        category: 'instant',
        title: ms,
        subtitle: `当前 Unix 毫秒时间戳（${new Date(nowMs).toISOString()}）· 回车复制`,
        badge: '毫秒 TS',
        actionKind: 'copy',
        copyText: ms
      }
    )
  }

  // 3. 10-digit or 13-digit Unix timestamp decoding
  if (/^\d{10}$/.test(q) || /^\d{13}$/.test(q)) {
    const ms = q.length === 10 ? Number(q) * 1000 : Number(q)
    const local = formatLocalTimestamp(ms)
    if (local) {
      items.push({
        id: `instant:ts-decode:${q}`,
        category: 'instant',
        title: local,
        subtitle: `ISO: ${new Date(ms).toISOString()} · 回车复制本地时间`,
        badge: q.length === 10 ? '秒级时间' : '毫秒时间',
        actionKind: 'copy',
        copyText: local
      })
    }
  }

  // 4. Base64 encode/decode
  const b64Enc = q.match(/^b64\s+(.+)$/i)
  if (b64Enc) {
    const out = Buffer.from(b64Enc[1], 'utf-8').toString('base64')
    items.push({
      id: 'instant:b64:enc',
      category: 'instant',
      title: out,
      subtitle: 'Base64 编码结果 · 回车复制',
      badge: 'Base64',
      actionKind: 'copy',
      copyText: out
    })
  }
  const b64Dec = q.match(/^b64d\s+(.+)$/i)
  if (b64Dec) {
    try {
      const out = Buffer.from(b64Dec[1].trim(), 'base64').toString('utf-8')
      items.push({
        id: 'instant:b64:dec',
        category: 'instant',
        title: out,
        subtitle: 'Base64 解码结果 · 回车复制',
        badge: 'Base64 解码',
        actionKind: 'copy',
        copyText: out
      })
    } catch {
      // Ignore invalid base64
    }
  }

  // 5. URL encode/decode
  const urlEnc = q.match(/^url\s+(.+)$/i)
  if (urlEnc) {
    const out = encodeURIComponent(urlEnc[1])
    items.push({
      id: 'instant:url:enc',
      category: 'instant',
      title: out,
      subtitle: 'URL 编码结果 · 回车复制',
      badge: 'URL 编码',
      actionKind: 'copy',
      copyText: out
    })
  }
  const urlDec = q.match(/^urld\s+(.+)$/i)
  if (urlDec) {
    try {
      const out = decodeURIComponent(urlDec[1])
      items.push({
        id: 'instant:url:dec',
        category: 'instant',
        title: out,
        subtitle: 'URL 解码结果 · 回车复制',
        badge: 'URL 解码',
        actionKind: 'copy',
        copyText: out
      })
    } catch {
      // Ignore invalid URI encoding
    }
  }

  // 6. Safe arithmetic calculator
  const mathVal = evaluateMathExpression(q)
  if (mathVal !== null) {
    const str = String(mathVal)
    items.push({
      id: `instant:math:${str}`,
      category: 'instant',
      title: `= ${str}`,
      subtitle: `计算表达式：${q} · 回车复制结果`,
      badge: '计算器',
      actionKind: 'copy',
      copyText: str
    })
  }

  return items
}

/**
 * Center the global launcher window cleanly in the upper-third of whichever single display
 * currently contains the user's cursor, guaranteed never to split across monitors.
 */
export function computeLauncherBounds(
  cursorPoint: LauncherPoint,
  workAreas: LauncherRect[],
  size: LauncherSize = { width: 660, height: 470 },
  margin = 12
): LauncherRect {
  const wa = pickCursorWorkArea(cursorPoint, workAreas)
  if (!wa) {
    return { x: 200, y: 140, width: size.width, height: size.height }
  }
  const width = Math.min(size.width, Math.max(360, wa.width - margin * 2))
  const height = Math.min(size.height, Math.max(280, wa.height - margin * 2))
  const x = Math.round(wa.x + (wa.width - width) * 0.5)
  const prefY = Math.round(wa.y + Math.min(180, wa.height * 0.16))
  const y = Math.max(wa.y + margin, Math.min(wa.y + wa.height - height - margin, prefY))
  return { x, y, width, height }
}
