import { mkdir, readFile, writeFile } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

const MAX_RESPONSE_BYTES = 25 * 1024 * 1024 // 25 MB safety cap
const INLINE_TEXT_LIMIT = 400 * 1024 // 400 KB inline preview cap for instant UI rendering
const MAX_REDIRECTS = 10

async function readStdinJson() {
  let raw = ''
  process.stdin.setEncoding('utf-8')
  for await (const chunk of process.stdin) {
    raw += chunk
  }
  return raw.trim() ? JSON.parse(raw) : {}
}

function normalizeUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim()
  if (!trimmed) throw new Error('请输入有效的请求 URL')
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  return `http://${trimmed}`
}

const UPLOAD_MIME_MAP = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.html': 'text/html',
  '.xml': 'application/xml',
  '.zip': 'application/zip',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm'
}

async function buildMultipartBody(fields) {
  const boundary = `----ToolBoxFormBoundary${Date.now().toString(16)}${Math.random().toString(16).slice(2, 10)}`
  const chunks = []

  for (const field of fields || []) {
    if (!field || !field.enabled || !field.key) continue
    const safeName = String(field.key).replace(/"/g, '\\"')

    if (field.kind === 'file') {
      const filePath = String(field.value || '').trim()
      if (!filePath) continue
      const fileBuf = await readFile(filePath)
      const fileName = path.basename(filePath).replace(/"/g, '\\"')
      const ext = path.extname(filePath).toLowerCase()
      const fileMime = UPLOAD_MIME_MAP[ext] || 'application/octet-stream'
      chunks.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${safeName}"; filename="${fileName}"\r\nContent-Type: ${fileMime}\r\n\r\n`,
          'utf-8'
        )
      )
      chunks.push(fileBuf)
      chunks.push(Buffer.from('\r\n', 'utf-8'))
    } else {
      chunks.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${safeName}"\r\n\r\n${String(field.value ?? '')}\r\n`,
          'utf-8'
        )
      )
    }
  }

  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf-8'))
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    buffer: Buffer.concat(chunks)
  }
}

async function buildRequestPayload(input) {
  const method = String(input.method || 'GET').toUpperCase()
  const headers = {}

  if (Array.isArray(input.headers)) {
    for (const item of input.headers) {
      if (!item || !item.enabled) continue
      const k = String(item.key || '').trim()
      if (!k) continue
      headers[k] = String(item.value ?? '')
    }
  } else if (input.headers && typeof input.headers === 'object') {
    for (const [rawK, rawV] of Object.entries(input.headers)) {
      const k = String(rawK || '').trim()
      if (!k || rawV === undefined || rawV === null) continue
      headers[k] = String(rawV)
    }
  }

  const hasHeader = (name) =>
    Object.keys(headers).some((k) => k.toLowerCase() === name.toLowerCase())

  const auth = input.auth || { type: 'none' }
  if (auth.type === 'bearer' && auth.token && !hasHeader('authorization')) {
    headers['Authorization'] = `Bearer ${auth.token}`
  } else if (auth.type === 'basic' && (auth.username || auth.password) && !hasHeader('authorization')) {
    const token = Buffer.from(`${auth.username || ''}:${auth.password || ''}`, 'utf-8').toString('base64')
    headers['Authorization'] = `Basic ${token}`
  } else if (auth.type === 'apikey' && auth.apiKeyName && auth.apiKeyValue && auth.apiKeyIn === 'header') {
    if (!hasHeader(auth.apiKeyName)) {
      headers[auth.apiKeyName] = auth.apiKeyValue
    }
  }

  if (!hasHeader('user-agent')) {
    headers['User-Agent'] = 'ToolBox-API-Client/1.0'
  }
  if (!hasHeader('accept')) {
    headers['Accept'] = '*/*'
  }
  if (!hasHeader('accept-encoding')) {
    headers['Accept-Encoding'] = 'gzip, deflate, br'
  }
  // Avoid keep-alive socket lingering after response finishes
  if (!hasHeader('connection')) {
    headers['Connection'] = 'close'
  }

  let bodyBuffer = null
  const bodyMode = String(input.bodyMode || 'none')

  if (method !== 'GET' && method !== 'HEAD') {
    if (bodyMode === 'json' || bodyMode === 'raw') {
      const text = String(input.bodyText ?? '')
      if (text.length > 0) {
        bodyBuffer = Buffer.from(text, 'utf-8')
        if (!hasHeader('content-type')) {
          headers['Content-Type'] =
            bodyMode === 'json' ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8'
        }
      }
    } else if (bodyMode === 'urlencoded') {
      const params = new URLSearchParams()
      for (const row of input.formUrlEncoded || []) {
        if (!row || !row.enabled || !row.key) continue
        params.append(String(row.key), String(row.value ?? ''))
      }
      const encoded = params.toString()
      bodyBuffer = Buffer.from(encoded, 'utf-8')
      if (!hasHeader('content-type')) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=utf-8'
      }
    } else if (bodyMode === 'multipart') {
      const mp = await buildMultipartBody(input.formData || [])
      bodyBuffer = mp.buffer
      for (const k of Object.keys(headers)) {
        if (k.toLowerCase() === 'content-type') delete headers[k]
      }
      headers['Content-Type'] = mp.contentType
    }
  }

  if (bodyBuffer !== null && !hasHeader('content-length')) {
    headers['Content-Length'] = String(bodyBuffer.length)
  }

  return { method, headers, bodyBuffer }
}

function decompressBody(buffer, contentEncoding) {
  const enc = String(contentEncoding || '')
    .toLowerCase()
    .trim()
  try {
    if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzipSync(buffer)
    if (enc === 'deflate') {
      try {
        return zlib.inflateSync(buffer)
      } catch {
        return zlib.inflateRawSync(buffer)
      }
    }
    if (enc === 'br') return zlib.brotliDecompressSync(buffer)
  } catch {
    return buffer
  }
  return buffer
}

function parseSetCookies(rawHeaders) {
  const raw = rawHeaders['set-cookie']
  if (!raw) return []
  const list = Array.isArray(raw) ? raw : [raw]
  return list.map((line) => {
    const parts = line.split(';').map((s) => s.trim())
    const [nameVal, ...attrs] = parts
    const eqIdx = nameVal.indexOf('=')
    const name = eqIdx >= 0 ? nameVal.slice(0, eqIdx).trim() : nameVal
    const value = eqIdx >= 0 ? nameVal.slice(eqIdx + 1).trim() : ''
    const meta = {}
    for (const attr of attrs) {
      const idx = attr.indexOf('=')
      if (idx >= 0) {
        meta[attr.slice(0, idx).trim().toLowerCase()] = attr.slice(idx + 1).trim()
      } else if (attr) {
        meta[attr.toLowerCase()] = true
      }
    }
    return {
      name,
      value,
      domain: meta.domain || '',
      path: meta.path || '/',
      expires: meta.expires || (meta['max-age'] ? `Max-Age=${meta['max-age']}` : ''),
      httpOnly: Boolean(meta.httponly),
      secure: Boolean(meta.secure),
      sameSite: meta.samesite || ''
    }
  })
}

function guessExt(contentType, bodyKind) {
  const ct = String(contentType || '').toLowerCase().split(';')[0].trim()
  const map = {
    'application/json': 'json',
    'text/html': 'html',
    'text/xml': 'xml',
    'application/xml': 'xml',
    'text/plain': 'txt',
    'text/css': 'css',
    'text/javascript': 'js',
    'application/javascript': 'js',
    'application/pdf': 'pdf',
    'application/zip': 'zip',
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/svg+xml': 'svg'
  }
  if (map[ct]) return map[ct]
  if (bodyKind === 'json') return 'json'
  if (bodyKind === 'html') return 'html'
  if (bodyKind === 'xml') return 'xml'
  return bodyKind === 'binary' ? 'bin' : 'txt'
}

async function saveTempResponse(buffer, ext) {
  const dir = path.join(os.tmpdir(), 'toolbox-api-responses')
  await mkdir(dir, { recursive: true })
  const filePath = path.join(dir, `resp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${ext}`)
  await writeFile(filePath, buffer)
  return filePath
}

function executeSingleRequest(urlStr, method, headers, bodyBuffer, options) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr)
    const isHttps = parsed.protocol === 'https:'
    const transport = isHttps ? https : http

    const reqOptions = {
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method,
      headers,
      agent: false, // Disable keep-alive pooling so process exits immediately after response
      timeout: options.timeoutMs,
      ...(isHttps ? { rejectUnauthorized: !options.insecure } : {})
    }

    const req = transport.request(reqOptions, (res) => {
      const chunks = []
      let total = 0
      let truncated = false

      res.on('data', (chunk) => {
        if (total + chunk.length <= MAX_RESPONSE_BYTES) {
          chunks.push(chunk)
          total += chunk.length
        } else {
          truncated = true
          res.destroy()
        }
      })

      res.on('end', () => {
        resolve({
          statusCode: res.statusCode || 0,
          statusMessage: res.statusMessage || '',
          httpVersion: res.httpVersion || '1.1',
          headers: res.headers,
          rawHeaders: res.rawHeaders,
          rawBuffer: Buffer.concat(chunks),
          truncated
        })
      })

      res.on('close', () => {
        if (truncated) {
          resolve({
            statusCode: res.statusCode || 0,
            statusMessage: res.statusMessage || '',
            httpVersion: res.httpVersion || '1.1',
            headers: res.headers,
            rawHeaders: res.rawHeaders,
            rawBuffer: Buffer.concat(chunks),
            truncated: true
          })
        }
      })

      res.on('error', reject)
    })

    req.on('timeout', () => {
      req.destroy(new Error(`请求超时 (${options.timeoutMs} ms)`))
    })

    req.on('error', (err) => {
      reject(new Error(`网络请求失败: ${err.message}`))
    })

    if (bodyBuffer && bodyBuffer.length > 0) {
      req.write(bodyBuffer)
    }
    req.end()
  })
}

async function run() {
  const input = await readStdinJson()
  let currentUrl = normalizeUrl(input.url)

  const auth = input.auth || { type: 'none' }
  if (auth.type === 'apikey' && auth.apiKeyName && auth.apiKeyValue && auth.apiKeyIn === 'query') {
    const u = new URL(currentUrl)
    u.searchParams.set(auth.apiKeyName, auth.apiKeyValue)
    currentUrl = u.toString()
  }

  const options = {
    timeoutMs: Math.max(1000, Math.min(180000, Number(input.timeoutMs) || 30000)),
    followRedirects: input.followRedirects !== false,
    insecure: Boolean(input.insecure)
  }

  let { method, headers, bodyBuffer } = await buildRequestPayload(input)
  const redirects = []
  const startedAt = Date.now()
  let resp = null

  console.log(`→ ${method} ${currentUrl}`)

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    resp = await executeSingleRequest(currentUrl, method, headers, bodyBuffer, options)

    const isRedirect =
      options.followRedirects &&
      [301, 302, 303, 307, 308].includes(resp.statusCode) &&
      typeof resp.headers.location === 'string'

    if (!isRedirect) break

    const nextUrl = new URL(resp.headers.location, currentUrl).toString()
    redirects.push({ status: resp.statusCode, from: currentUrl, to: nextUrl })
    console.log(`↪ ${resp.statusCode} Redirect -> ${nextUrl}`)

    if (resp.statusCode === 303 || ((resp.statusCode === 301 || resp.statusCode === 302) && method === 'POST')) {
      method = 'GET'
      bodyBuffer = null
      for (const k of Object.keys(headers)) {
        if (k.toLowerCase() === 'content-length' || k.toLowerCase() === 'content-type') {
          delete headers[k]
        }
      }
    }
    currentUrl = nextUrl
  }

  const durationMs = Date.now() - startedAt
  const decodedBuf = decompressBody(resp.rawBuffer, resp.headers['content-encoding'])
  const contentType = String(resp.headers['content-type'] || '')
  const lowerCt = contentType.toLowerCase()

  const isImage = lowerCt.startsWith('image/') && !lowerCt.includes('svg')
  const isBinary =
    isImage ||
    lowerCt.includes('octet-stream') ||
    lowerCt.includes('application/pdf') ||
    lowerCt.includes('application/zip') ||
    lowerCt.includes('audio/') ||
    lowerCt.includes('video/') ||
    lowerCt.includes('font/')

  const headerPairs = []
  if (Array.isArray(resp.rawHeaders)) {
    for (let i = 0; i < resp.rawHeaders.length; i += 2) {
      headerPairs.push({ key: resp.rawHeaders[i], value: resp.rawHeaders[i + 1] ?? '' })
    }
  }

  let bodyKind = 'text'
  let bodyText = ''
  let previewTruncated = false
  let savedTempPath = null

  if (isImage) {
    bodyKind = 'image'
    savedTempPath = await saveTempResponse(decodedBuf, guessExt(contentType, 'image'))
  } else if (isBinary) {
    bodyKind = 'binary'
    savedTempPath = await saveTempResponse(decodedBuf, guessExt(contentType, 'binary'))
  } else {
    const fullText = decodedBuf.toString('utf-8').replace(/^\uFEFF/, '')
    const trimmed = fullText.trim()
    if (
      lowerCt.includes('json') ||
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
      try {
        JSON.parse(trimmed)
        bodyKind = 'json'
      } catch {
        bodyKind = 'text'
      }
    } else if (lowerCt.includes('html') || trimmed.startsWith('<!doctype html') || trimmed.startsWith('<html')) {
      bodyKind = 'html'
    } else if (lowerCt.includes('xml')) {
      bodyKind = 'xml'
    }

    if (decodedBuf.length > INLINE_TEXT_LIMIT) {
      savedTempPath = await saveTempResponse(decodedBuf, guessExt(contentType, bodyKind))
      bodyText = fullText.slice(0, INLINE_TEXT_LIMIT)
      previewTruncated = true
    } else {
      bodyText = fullText
    }
  }

  console.log(`← ${resp.statusCode} ${resp.statusMessage} (${durationMs}ms, ${decodedBuf.length} B)`)

  const result = {
    finalUrl: currentUrl,
    statusCode: resp.statusCode,
    statusMessage: resp.statusMessage,
    httpVersion: resp.httpVersion,
    durationMs,
    sizeBytes: decodedBuf.length,
    wireSizeBytes: resp.rawBuffer.length,
    truncated: resp.truncated,
    previewTruncated,
    savedTempPath,
    contentType,
    bodyKind,
    bodyText,
    headers: headerPairs,
    cookies: parseSetCookies(resp.headers),
    redirects
  }

  const line = '__TOOLBOX_RESULT__:' + JSON.stringify(result) + '\n'
  process.stdout.write(line, () => {
    process.exit(0)
  })
}

run().catch((err) => {
  console.error(`${err?.name || 'Error'}: ${err?.message || String(err)}`)
  process.exit(1)
})
