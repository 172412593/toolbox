// Full-featured cURL (Bash & Windows CMD Chrome DevTools) parser + generator

function normalizeWindowsCmdCurl(raw) {
  let s = raw.trim()
  // Join Windows cmd caret line continuations: ^ followed by newline
  const looksLikeCmd = /\^\s*\r?\n/.test(s) || /curl(?:\.exe)?\s+\^"/i.test(s) || /\s-H\s+\^"/i.test(s)
  if (!looksLikeCmd) return s

  s = s.replace(/\^\s*\r?\n/g, ' ')
  // Chrome DevTools "Copy as cURL (cmd)" encodes quotes as ^" and inner escaped quotes as ^\^"
  // Step 1: convert escaped caret pairs ^^ -> placeholder
  const CARET_PH = '\uE000'
  s = s.replace(/\^\^/g, CARET_PH)
  // Step 2: convert ^\^" (JSON escaped quote in cmd) -> \"
  s = s.replace(/\^\\\^"/g, '\\"')
  // Step 3: convert ^" -> "
  s = s.replace(/\^"/g, '"')
  // Step 4: unescape remaining cmd ^<special> sequences like ^& ^{ ^} ^% ^! ^| ^< ^>
  s = s.replace(/\^([&|<>%!{}()[\],;=])/g, '$1')
  // Step 5: restore literal ^
  s = s.replaceAll(CARET_PH, '^')
  return s
}

function decodeAnsiCString(str) {
  return str.replace(/\\(n|r|t|\\|'|"|x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4})/g, (_, seq) => {
    if (seq === 'n') return '\n'
    if (seq === 'r') return '\r'
    if (seq === 't') return '\t'
    if (seq === '\\') return '\\'
    if (seq === "'") return "'"
    if (seq === '"') return '"'
    if (seq.startsWith('x')) return String.fromCharCode(parseInt(seq.slice(1), 16))
    if (seq.startsWith('u')) return String.fromCharCode(parseInt(seq.slice(1), 16))
    return seq
  })
}

export function tokenizeCurl(rawInput) {
  let s = normalizeWindowsCmdCurl(String(rawInput || ''))
  // Join bash backslash line continuations
  s = s.replace(/\\\r?\n/g, ' ')

  const tokens = []
  let i = 0
  const len = s.length

  while (i < len) {
    while (i < len && /\s/.test(s[i])) i++
    if (i >= len) break

    let token = ''
    let hasToken = false

    while (i < len && !/\s/.test(s[i])) {
      hasToken = true
      const ch = s[i]

      if (ch === '$' && s[i + 1] === "'") {
        // ANSI-C quoting $'...'
        i += 2
        let buf = ''
        while (i < len && s[i] !== "'") {
          if (s[i] === '\\' && i + 1 < len) {
            buf += s[i] + s[i + 1]
            i += 2
          } else {
            buf += s[i]
            i++
          }
        }
        if (s[i] === "'") i++
        token += decodeAnsiCString(buf)
      } else if (ch === "'") {
        i++
        while (i < len && s[i] !== "'") {
          token += s[i]
          i++
        }
        if (s[i] === "'") i++
      } else if (ch === '"') {
        i++
        while (i < len && s[i] !== '"') {
          if (s[i] === '\\' && i + 1 < len) {
            const next = s[i + 1]
            if (next === '"' || next === '\\' || next === '$' || next === '`') {
              token += next
              i += 2
            } else if (next === 'n') {
              token += '\n'
              i += 2
            } else if (next === 'r') {
              token += '\r'
              i += 2
            } else if (next === 't') {
              token += '\t'
              i += 2
            } else {
              token += s[i] + next
              i += 2
            }
          } else {
            token += s[i]
            i++
          }
        }
        if (s[i] === '"') i++
      } else if (ch === '\\' && i + 1 < len) {
        token += s[i + 1]
        i += 2
      } else {
        token += ch
        i++
      }
    }

    if (hasToken) tokens.push(token)
  }

  return tokens
}

const VALUE_IGNORE_FLAGS = new Set([
  '-o', '--output',
  '-x', '--proxy',
  '--connect-timeout',
  '--retry',
  '--retry-delay',
  '--resolve',
  '--cacert',
  '--cert',
  '--key',
  '-c', '--cookie-jar',
  '-w', '--write-out',
  '--interface',
  '--max-redirs',
  '-r', '--range'
])

const BOOL_IGNORE_FLAGS = new Set([
  '--compressed',
  '-s', '--silent',
  '-S', '--show-error',
  '-v', '--verbose',
  '-i', '--include',
  '-f', '--fail',
  '-g', '--globoff',
  '--http1.1',
  '--http2',
  '--http3',
  '-4', '--ipv4',
  '-6', '--ipv6',
  '-N', '--no-buffer',
  '--raw',
  '--tr-encoding'
])

export function parseUrlParams(rawUrl) {
  const params = []
  try {
    const normalized = /^https?:\/\//i.test(rawUrl) ? rawUrl : `http://${rawUrl}`
    const u = new URL(normalized)
    for (const [k, v] of u.searchParams.entries()) {
      params.push({ key: k, value: v, enabled: true })
    }
  } catch {
    // Fallback manual query parse
    const qIdx = rawUrl.indexOf('?')
    if (qIdx !== -1) {
      const qs = rawUrl.slice(qIdx + 1).split('#')[0]
      for (const pair of qs.split('&')) {
        if (!pair) continue
        const eq = pair.indexOf('=')
        if (eq === -1) params.push({ key: decodeURIComponent(pair), value: '', enabled: true })
        else {
          try {
            params.push({
              key: decodeURIComponent(pair.slice(0, eq).replace(/\+/g, ' ')),
              value: decodeURIComponent(pair.slice(eq + 1).replace(/\+/g, ' ')),
              enabled: true
            })
          } catch {
            params.push({ key: pair.slice(0, eq), value: pair.slice(eq + 1), enabled: true })
          }
        }
      }
    }
  }
  return params
}

export function parseCurl(rawInput) {
  const tokens = tokenizeCurl(rawInput)
  if (tokens.length === 0) {
    throw new Error('请输入 cURL 命令')
  }

  let idx = 0
  // Skip optional leading env vars or "curl" / "curl.exe"
  if (/^curl(?:\.exe)?$/i.test(tokens[0])) {
    idx = 1
  } else {
    const curlPos = tokens.findIndex((t) => /^curl(?:\.exe)?$/i.test(t))
    if (curlPos !== -1 && curlPos <= 3) {
      idx = curlPos + 1
    }
  }

  let url = ''
  let explicitMethod = ''
  let forceGet = false
  let insecure = false
  let followRedirects = true
  let timeoutMs = 30000
  let isJsonFlag = false
  let isUrlEncodedFlag = false

  const headers = []
  const dataParts = []
  const formData = []
  let auth = { type: 'none', token: '', username: '', password: '', apiKeyName: 'X-API-Key', apiKeyValue: '', apiKeyIn: 'header' }

  const addHeader = (key, value) => {
    const k = String(key || '').trim()
    if (!k) return
    headers.push({ key: k, value: String(value ?? '').trim(), enabled: true })
  }

  const nextVal = (inlineVal) => {
    if (inlineVal !== undefined) return inlineVal
    idx++
    return tokens[idx] ?? ''
  }

  for (; idx < tokens.length; idx++) {
    let tok = tokens[idx]
    let inlineVal

    // Split --flag=value
    if (tok.startsWith('--') && tok.includes('=')) {
      const eq = tok.indexOf('=')
      inlineVal = tok.slice(eq + 1)
      tok = tok.slice(0, eq)
    } else if (/^-[XHdbAeumF].+/.test(tok)) {
      // Attached short flag like -XPOST or -H"Accept: */*"
      inlineVal = tok.slice(2)
      tok = tok.slice(0, 2)
    }

    if (tok === '-X' || tok === '--request') {
      explicitMethod = nextVal(inlineVal).toUpperCase()
    } else if (tok === '--url') {
      url = nextVal(inlineVal)
    } else if (tok === '-H' || tok === '--header') {
      const h = nextVal(inlineVal)
      const colon = h.indexOf(':')
      if (colon > 0) {
        addHeader(h.slice(0, colon), h.slice(colon + 1))
      } else if (h.endsWith(';')) {
        // curl header removal syntax `-H "Accept:;"`
        addHeader(h.slice(0, -1), '')
      }
    } else if (tok === '-b' || tok === '--cookie') {
      const cookieVal = nextVal(inlineVal)
      if (cookieVal) addHeader('Cookie', cookieVal)
    } else if (tok === '-A' || tok === '--user-agent') {
      addHeader('User-Agent', nextVal(inlineVal))
    } else if (tok === '-e' || tok === '--referer') {
      addHeader('Referer', nextVal(inlineVal))
    } else if (tok === '-u' || tok === '--user') {
      const cred = nextVal(inlineVal)
      const sep = cred.indexOf(':')
      auth = {
        ...auth,
        type: 'basic',
        username: sep >= 0 ? cred.slice(0, sep) : cred,
        password: sep >= 0 ? cred.slice(sep + 1) : ''
      }
    } else if (
      tok === '-d' ||
      tok === '--data' ||
      tok === '--data-raw' ||
      tok === '--data-binary' ||
      tok === '--data-ascii'
    ) {
      dataParts.push(nextVal(inlineVal))
    } else if (tok === '--data-urlencode') {
      isUrlEncodedFlag = true
      dataParts.push(nextVal(inlineVal))
    } else if (tok === '--json') {
      isJsonFlag = true
      dataParts.push(nextVal(inlineVal))
      if (!headers.some((h) => h.key.toLowerCase() === 'content-type')) {
        addHeader('Content-Type', 'application/json')
      }
      if (!headers.some((h) => h.key.toLowerCase() === 'accept')) {
        addHeader('Accept', 'application/json')
      }
    } else if (tok === '-F' || tok === '--form' || tok === '--form-string') {
      const item = nextVal(inlineVal)
      const eq = item.indexOf('=')
      if (eq > 0) {
        const key = item.slice(0, eq).trim()
        let val = item.slice(eq + 1).trim()
        if (tok !== '--form-string' && val.startsWith('@')) {
          val = val.slice(1).replace(/^"|"$/g, '').split(';')[0]
          formData.push({ key, value: val, kind: 'file', enabled: true })
        } else {
          formData.push({ key, value: val, kind: 'text', enabled: true })
        }
      }
    } else if (tok === '-G' || tok === '--get') {
      forceGet = true
    } else if (tok === '-I' || tok === '--head') {
      explicitMethod = 'HEAD'
    } else if (tok === '-k' || tok === '--insecure') {
      insecure = true
    } else if (tok === '-L' || tok === '--location') {
      followRedirects = true
    } else if (tok === '-m' || tok === '--max-time') {
      const sec = Number(nextVal(inlineVal))
      if (Number.isFinite(sec) && sec > 0) timeoutMs = Math.round(sec * 1000)
    } else if (VALUE_IGNORE_FLAGS.has(tok)) {
      nextVal(inlineVal)
    } else if (BOOL_IGNORE_FLAGS.has(tok)) {
      // ignore
    } else if (!tok.startsWith('-')) {
      if (!url) url = tok
    } else if (/^-[sSvifgkLN]+$/.test(tok)) {
      // Combined short boolean flags like -sSLk
      if (tok.includes('k')) insecure = true
      if (tok.includes('L')) followRedirects = true
      if (tok.includes('G')) forceGet = true
    }
  }

  if (!url) {
    throw new Error('未在 cURL 命令中识别到请求 URL')
  }

  // Extract Bearer auth cleanly into Auth tab if present
  const cleanedHeaders = []
  for (const h of headers) {
    if (h.key.toLowerCase() === 'authorization' && auth.type === 'none') {
      const bearerMatch = h.value.match(/^Bearer\s+(.+)$/i)
      const basicMatch = h.value.match(/^Basic\s+([A-Za-z0-9+/=]+)$/i)
      if (bearerMatch) {
        auth = { ...auth, type: 'bearer', token: bearerMatch[1].trim() }
        continue
      }
      if (basicMatch) {
        try {
          const decoded = atob(basicMatch[1])
          const sep = decoded.indexOf(':')
          auth = {
            ...auth,
            type: 'basic',
            username: sep >= 0 ? decoded.slice(0, sep) : decoded,
            password: sep >= 0 ? decoded.slice(sep + 1) : ''
          }
          continue
        } catch {
          // keep as raw header
        }
      }
    }
    cleanedHeaders.push(h)
  }

  // Handle -G (--get): move data parts to URL query string
  let bodyMode = 'none'
  let bodyText = ''
  let formUrlEncoded = []

  if (forceGet && dataParts.length > 0) {
    const joined = dataParts.join('&')
    url += (url.includes('?') ? '&' : '?') + joined
  } else if (formData.length > 0) {
    bodyMode = 'multipart'
  } else if (dataParts.length > 0) {
    const rawBody = dataParts.join('&')
    const ctHeader = cleanedHeaders.find((h) => h.key.toLowerCase() === 'content-type')
    const ct = (ctHeader?.value || '').toLowerCase()

    if (isUrlEncodedFlag || ct.includes('application/x-www-form-urlencoded')) {
      bodyMode = 'urlencoded'
      const sp = new URLSearchParams(rawBody)
      for (const [k, v] of sp.entries()) {
        formUrlEncoded.push({ key: k, value: v, enabled: true })
      }
      if (formUrlEncoded.length === 0) {
        bodyMode = 'raw'
        bodyText = rawBody
      }
    } else if (isJsonFlag || ct.includes('json')) {
      bodyMode = 'json'
      try {
        bodyText = JSON.stringify(JSON.parse(rawBody), null, 2)
      } catch {
        bodyText = rawBody
      }
    } else {
      // Auto-detect JSON even if Content-Type wasn't explicitly passed
      const trimmed = rawBody.trim()
      if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        try {
          bodyText = JSON.stringify(JSON.parse(trimmed), null, 2)
          bodyMode = 'json'
        } catch {
          bodyMode = 'raw'
          bodyText = rawBody
        }
      } else {
        bodyMode = 'raw'
        bodyText = rawBody
      }
    }
  }

  let method = explicitMethod
  if (!method) {
    if (forceGet) method = 'GET'
    else if (bodyMode !== 'none') method = 'POST'
    else method = 'GET'
  }

  return {
    method,
    url,
    params: parseUrlParams(url),
    headers: cleanedHeaders,
    auth,
    bodyMode,
    bodyText,
    formUrlEncoded,
    formData,
    insecure,
    followRedirects,
    timeoutMs
  }
}

function sq(str) {
  return `'${String(str ?? '').replace(/'/g, `'\\''`)}'`
}

export function buildCurl(req) {
  const method = String(req.method || 'GET').toUpperCase()
  let finalUrl = String(req.url || '').trim()
  if (!finalUrl) return ''

  const auth = req.auth || { type: 'none' }
  if (auth.type === 'apikey' && auth.apiKeyName && auth.apiKeyValue && auth.apiKeyIn === 'query') {
    try {
      const u = new URL(/^https?:\/\//i.test(finalUrl) ? finalUrl : `http://${finalUrl}`)
      u.searchParams.set(auth.apiKeyName, auth.apiKeyValue)
      finalUrl = u.toString()
    } catch {
      // keep raw
    }
  }

  const lines = [`curl -X ${method} ${sq(finalUrl)}`]
  if (req.insecure) lines[0] += ' -k'
  if (req.followRedirects) lines[0] += ' -L'

  const headerList = (req.headers || []).filter((h) => h.enabled && h.key.trim())
  const hasHeader = (name) => headerList.some((h) => h.key.trim().toLowerCase() === name.toLowerCase())

  for (const h of headerList) {
    lines.push(`  -H ${sq(`${h.key.trim()}: ${h.value}`)}`)
  }

  if (auth.type === 'bearer' && auth.token && !hasHeader('authorization')) {
    lines.push(`  -H ${sq(`Authorization: Bearer ${auth.token}`)}`)
  } else if (auth.type === 'basic' && (auth.username || auth.password)) {
    lines.push(`  -u ${sq(`${auth.username || ''}:${auth.password || ''}`)}`)
  } else if (auth.type === 'apikey' && auth.apiKeyName && auth.apiKeyValue && auth.apiKeyIn === 'header' && !hasHeader(auth.apiKeyName)) {
    lines.push(`  -H ${sq(`${auth.apiKeyName}: ${auth.apiKeyValue}`)}`)
  }

  if (method !== 'GET' && method !== 'HEAD') {
    if (req.bodyMode === 'json' || req.bodyMode === 'raw') {
      if (req.bodyText) {
        if (req.bodyMode === 'json' && !hasHeader('content-type')) {
          lines.push(`  -H 'Content-Type: application/json'`)
        }
        lines.push(`  --data-raw ${sq(req.bodyText)}`)
      }
    } else if (req.bodyMode === 'urlencoded') {
      const sp = new URLSearchParams()
      for (const row of req.formUrlEncoded || []) {
        if (row.enabled && row.key.trim()) sp.append(row.key.trim(), row.value)
      }
      const encoded = sp.toString()
      if (encoded) {
        if (!hasHeader('content-type')) {
          lines.push(`  -H 'Content-Type: application/x-www-form-urlencoded'`)
        }
        lines.push(`  --data-raw ${sq(encoded)}`)
      }
    } else if (req.bodyMode === 'multipart') {
      for (const row of req.formData || []) {
        if (!row.enabled || !row.key.trim()) continue
        if (row.kind === 'file' && row.value.trim()) {
          lines.push(`  -F ${sq(`${row.key.trim()}=@${row.value.trim()}`)}`)
        } else {
          lines.push(`  -F ${sq(`${row.key.trim()}=${row.value}`)}`)
        }
      }
    }
  }

  return lines.join(' \\\n')
}
