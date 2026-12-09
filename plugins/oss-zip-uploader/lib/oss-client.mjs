import crypto from 'node:crypto'
import { statSync } from 'node:fs'
import { open } from 'node:fs/promises'
import https from 'node:https'
import { DEFAULT_REGION, getRegionEndpoint, isDomesticRegion, normalizeRegion } from './regions.mjs'

const httpsAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 16
})

const DEFAULT_TIMEOUT_MS = 120_000
const PART_SIZE_BYTES = 5 * 1024 * 1024 // 5 MB multipart chunk size

/**
 * Normalizes a custom domain string.
 * Removes trailing slashes; if protocol is omitted, defaults to https://
 */
export function normalizeDomain(domain, bucket, region) {
  const raw = String(domain || '').trim()
  if (raw) {
    const withProtocol = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
    return withProtocol.replace(/\/+$/, '')
  }
  if (bucket && region) {
    const ep = getRegionEndpoint(region, false)
    return `https://${bucket}.${ep}`
  }
  return ''
}

/**
 * Joins configured domain and OSS object key cleanly.
 * Returns both raw URL and URL with each path segment percent-encoded.
 */
export function buildObjectUrl(domain, objectPath, { bucket = '', region = DEFAULT_REGION } = {}) {
  const cleanDomain = normalizeDomain(domain, bucket, region)
  const cleanPath = String(objectPath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
  const encodedPath = cleanPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')

  return {
    domain: cleanDomain,
    path: cleanPath,
    url: cleanDomain ? `${cleanDomain}/${encodedPath}` : `/${encodedPath}`,
    rawUrl: cleanDomain ? `${cleanDomain}/${cleanPath}` : `/${cleanPath}`
  }
}

export function encodeOssObjectKey(key) {
  return String(key || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .map((seg) =>
      encodeURIComponent(seg).replace(
        /[!'()*]/g,
        (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
      )
    )
    .join('/')
}

/**
 * Builds CanonicalizedResource identical to ali-oss V1 spec.
 */
export function buildCanonicalizedResource(resourcePath, subresources) {
  let result = `${resourcePath}`
  let sep = '?'

  if (typeof subresources === 'string' && subresources.trim() !== '') {
    result += sep + subresources.trim()
  } else if (Array.isArray(subresources) && subresources.length > 0) {
    result += sep + [...subresources].sort().join('&')
  } else if (subresources && typeof subresources === 'object') {
    const keys = Object.keys(subresources).sort()
    for (const key of keys) {
      result += sep + key
      const val = subresources[key]
      if (val !== null && val !== undefined && val !== '') {
        result += `=${val}`
      }
      sep = '&'
    }
  }
  return result
}

/**
 * Builds OSS V1 CanonicalString & Authorization header (100% compatible with official ali-oss).
 */
export function buildCanonicalString(method, resourcePath, headers = {}, subresources = null) {
  const lowerHeaders = {}
  for (const [k, v] of Object.entries(headers || {})) {
    if (v !== undefined && v !== null) {
      lowerHeaders[k.toLowerCase()] = String(v)
    }
  }

  const signLines = [
    String(method || 'GET').toUpperCase(),
    lowerHeaders['content-md5'] || '',
    lowerHeaders['content-type'] || '',
    lowerHeaders['x-oss-date'] || lowerHeaders.date || ''
  ]

  const ossKeys = Object.keys(lowerHeaders)
    .filter((k) => k.startsWith('x-oss-'))
    .sort()
  for (const k of ossKeys) {
    signLines.push(`${k}:${lowerHeaders[k].trim()}`)
  }

  signLines.push(buildCanonicalizedResource(resourcePath, subresources))
  return signLines.join('\n')
}

export function signOssV1(accessKeyId, accessKeySecret, method, resourcePath, headers, subresources) {
  const canonical = buildCanonicalString(method, resourcePath, headers, subresources)
  const signature = crypto
    .createHmac('sha1', accessKeySecret)
    .update(Buffer.from(canonical, 'utf8'))
    .digest('base64')
  return `OSS ${accessKeyId}:${signature}`
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function extractXmlTag(xml, tagName) {
  const re = new RegExp(`<${tagName}>([\\s\\S]*?)</${tagName}>`, 'i')
  const m = String(xml || '').match(re)
  return m ? decodeXmlEntities(m[1].trim()) : ''
}

function extractXmlBlocks(xml, tagName) {
  const re = new RegExp(`<${tagName}>([\\s\\S]*?)</${tagName}>`, 'gi')
  const blocks = []
  let m
  while ((m = re.exec(String(xml || ''))) !== null) {
    blocks.push(m[1])
  }
  return blocks
}

export function formatOssError(err, region = DEFAULT_REGION) {
  const code = (err && (err.code || err.ossCode || err.name)) || ''
  const status = err && err.status
  const msg = (err && err.message) || String(err || '未知错误')
  const suggestedEndpoint = err && err.endpoint
  const areaLabel = isDomesticRegion(region) ? '阿里云国内 OSS' : '阿里云海外 OSS'

  if (code === 'InvalidAccessKeyId') {
    return 'AccessKey ID 不存在或填写错误，请检查阿里云 RAM 凭证'
  }
  if (code === 'SignatureDoesNotMatch') {
    return 'AccessKey Secret 校验失败（签名不匹配），请检查是否复制完整或包含多余空格'
  }
  if (code === 'NoSuchBucket') {
    return 'Bucket 不存在，请检查 Bucket 名称是否正确'
  }
  if (code === 'AccessDenied') {
    return '权限不足（AccessDenied）：请确认该 RAM 账号已授予目标 Bucket 的读写权限（AliyunOSSFullAccess 或对应自定义策略）'
  }
  if (code === 'FileAlreadyExists' || status === 409) {
    return '同名文件已存在（已开启禁止覆盖模式）'
  }
  if (code === 'RequestTimeTooSkewed') {
    return '本机系统时间与阿里云 OSS 服务器时间偏差超过 15 分钟，请校准系统时钟'
  }
  if (code === 'RequestTimeout' || code === 'ConnectionTimeoutError' || /timeout/i.test(msg)) {
    return `连接 ${areaLabel} 超时，请检查本地网络/代理，或尝试降低并发数${isDomesticRegion(region) ? '' : ' / 开启全球传输加速'}`
  }
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT/i.test(msg)) {
    return `网络连接失败（${code || 'NetworkError'}）：请检查当前网络是否可访问 ${areaLabel} 节点`
  }
  if ((/endpoint/i.test(msg) && /incorrect/i.test(msg)) || suggestedEndpoint) {
    const hint = suggestedEndpoint ? `（正确地域节点为 ${suggestedEndpoint}）` : `（${msg}）`
    return `地域不匹配：该 Bucket 不属于当前所选地域，请核对地域设置${hint}`
  }
  return code && !msg.startsWith(code) ? `${code}: ${msg}` : msg
}

function validateCreds(creds, requireBucket = true) {
  const accessKeyId = String(creds.accessKeyId || '').trim()
  const accessKeySecret = String(creds.accessKeySecret || '').trim()
  const region = normalizeRegion(creds.region || DEFAULT_REGION)
  const bucket = String(creds.bucket || '').trim()

  if (!accessKeyId || !accessKeySecret) {
    throw new Error('请先填写 AccessKey ID 和 AccessKey Secret')
  }
  if (requireBucket && !bucket) {
    throw new Error('请先填写目标 Bucket 名称')
  }
  return {
    accessKeyId,
    accessKeySecret,
    region,
    bucket,
    accelerate: Boolean(creds.accelerate)
  }
}

/**
 * Low-level signed HTTPS request to Alibaba Cloud OSS.
 */
function ossRequest({
  creds,
  method = 'GET',
  bucket = '',
  objectKey = '',
  subresources = null,
  query = null,
  headers = {},
  body = null,
  timeoutMs = DEFAULT_TIMEOUT_MS
}) {
  const endpointHost = getRegionEndpoint(creds.region, creds.accelerate)
  const host = bucket ? `${bucket}.${endpointHost}` : endpointHost

  const encodedKey = objectKey ? encodeOssObjectKey(objectKey) : ''
  const rawKey = objectKey ? String(objectKey).replace(/\\/g, '/').replace(/^\/+/, '') : ''

  // Build URL query string combining subresources & normal query params
  const qsParts = []
  if (typeof subresources === 'string' && subresources.trim()) {
    qsParts.push(encodeURIComponent(subresources.trim()))
  } else if (Array.isArray(subresources)) {
    for (const s of subresources) qsParts.push(encodeURIComponent(s))
  } else if (subresources && typeof subresources === 'object') {
    for (const [k, v] of Object.entries(subresources)) {
      if (v === null || v === undefined || v === '') {
        qsParts.push(encodeURIComponent(k))
      } else {
        qsParts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      }
    }
  }
  if (query && typeof query === 'object') {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null) {
        qsParts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      }
    }
  }
  const reqPath = `/${encodedKey}${qsParts.length > 0 ? `?${qsParts.join('&')}` : ''}`

  // Canonical resource path (UNENCODED object key per OSS V1 spec!)
  const resourcePath = bucket ? (rawKey ? `/${bucket}/${rawKey}` : `/${bucket}/`) : '/'

  const xOssDate = new Date().toUTCString()
  const reqHeaders = {
    'x-oss-date': xOssDate,
    'User-Agent': 'toolbox-oss-uploader/1.0.0',
    ...headers
  }

  let bodyBuf = null
  if (body !== null && body !== undefined) {
    bodyBuf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8')
    if (!reqHeaders['Content-MD5'] && !reqHeaders['content-md5']) {
      reqHeaders['Content-MD5'] = crypto.createHash('md5').update(bodyBuf).digest('base64')
    }
    reqHeaders['Content-Length'] = bodyBuf.length
  }

  // Delete empty Content-Type so signature string stays exact
  for (const k of Object.keys(reqHeaders)) {
    if (reqHeaders[k] === '' || reqHeaders[k] === undefined || reqHeaders[k] === null) {
      delete reqHeaders[k]
    }
  }

  reqHeaders.Authorization = signOssV1(
    creds.accessKeyId,
    creds.accessKeySecret,
    method,
    resourcePath,
    reqHeaders,
    subresources
  )

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: host,
        port: 443,
        path: reqPath,
        method: method.toUpperCase(),
        headers: reqHeaders,
        agent: httpsAgent,
        timeout: timeoutMs
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          const status = res.statusCode || 0
          if (status >= 200 && status < 300) {
            resolve({
              status,
              headers: res.headers,
              body: text
            })
            return
          }
          const ossCode = extractXmlTag(text, 'Code')
          const ossMsg = extractXmlTag(text, 'Message') || res.statusMessage || `HTTP ${status}`
          const ossEndpoint = extractXmlTag(text, 'Endpoint')
          const err = new Error(ossMsg)
          err.code = ossCode || (status === 404 ? 'NoSuchKey' : `HTTP_${status}`)
          err.status = status
          err.endpoint = ossEndpoint
          err.requestId = res.headers['x-oss-request-id'] || ''
          reject(err)
        })
      }
    )

    req.on('timeout', () => {
      const err = new Error('ConnectionTimeoutError: Request timed out')
      err.code = 'ConnectionTimeoutError'
      req.destroy(err)
    })

    req.on('error', (err) => {
      reject(err)
    })

    if (bodyBuf && bodyBuf.length > 0) {
      req.write(bodyBuf)
    }
    req.end()
  })
}

/**
 * Lists buckets accessible by the credentials.
 */
export async function listOssBuckets(rawCreds) {
  const creds = validateCreds(rawCreds, false)
  // ListBuckets works on any region endpoint (cannot use oss-accelerate for service-level listBuckets)
  const listCreds = { ...creds, accelerate: false }
  const res = await ossRequest({
    creds: listCreds,
    method: 'GET',
    query: { 'max-keys': 100 }
  })

  const blocks = extractXmlBlocks(res.body, 'Bucket')
  return blocks
    .map((block) => ({
      name: extractXmlTag(block, 'Name'),
      region: extractXmlTag(block, 'Location'),
      storageClass: extractXmlTag(block, 'StorageClass'),
      creationDate: extractXmlTag(block, 'CreationDate')
    }))
    .filter((b) => b.name)
}

/**
 * Tests credentials & bucket connectivity with graceful 3-tier fallback for restricted RAM policies.
 */
export async function testOssConnection(rawCreds) {
  const creds = validateCreds(rawCreds, false)

  if (!creds.bucket) {
    try {
      const buckets = await listOssBuckets(creds)
      const inRegion = buckets.filter((b) => b.region === creds.region)
      return {
        ok: true,
        mode: 'listBuckets',
        region: creds.region,
        buckets,
        message: `凭证校验通过！共找到 ${buckets.length} 个 Bucket（其中 ${creds.region} 地域 ${inRegion.length} 个），请选择一个 Bucket。`
      }
    } catch (err) {
      throw new Error(formatOssError(err, creds.region))
    }
  }

  // 1. Try GetBucketInfo (most informative)
  try {
    const res = await ossRequest({
      creds,
      method: 'GET',
      bucket: creds.bucket,
      subresources: 'bucketInfo'
    })
    const location = extractXmlTag(res.body, 'Location') || creds.region
    const name = extractXmlTag(res.body, 'Name') || creds.bucket
    const storageClass = extractXmlTag(res.body, 'StorageClass')
    const extranetEndpoint = extractXmlTag(res.body, 'ExtranetEndpoint') || `${location}.aliyuncs.com`
    return {
      ok: true,
      mode: 'getBucketInfo',
      region: location,
      bucket: name,
      storageClass,
      extranetEndpoint,
      message: `连接成功！Bucket「${name}」位于 ${location}，可正常上传。`
    }
  } catch (err) {
    if (err.code !== 'AccessDenied') {
      throw new Error(formatOssError(err, creds.region))
    }
  }

  // 2. Fallback: ListObjectsV2 (if RAM policy allows listing objects)
  try {
    await ossRequest({
      creds,
      method: 'GET',
      bucket: creds.bucket,
      query: { 'list-type': '2', 'max-keys': '1' }
    })
    return {
      ok: true,
      mode: 'listObjects',
      region: creds.region,
      bucket: creds.bucket,
      message: `连接成功！已验证 Bucket「${creds.bucket}」（${creds.region}）访问正常（RAM 账号为精简权限）。`
    }
  } catch (err) {
    if (err.code !== 'AccessDenied') {
      throw new Error(formatOssError(err, creds.region))
    }
  }

  // 3. Fallback: HEAD non-existent probe object (404 NoSuchKey still validates AK/SK & Bucket!)
  try {
    await ossRequest({
      creds,
      method: 'HEAD',
      bucket: creds.bucket,
      objectKey: `__oss_zip_uploader_probe_${Date.now()}__`
    })
    return {
      ok: true,
      mode: 'headProbe',
      region: creds.region,
      bucket: creds.bucket,
      message: `连接成功！Bucket「${creds.bucket}」（${creds.region}）认证有效。`
    }
  } catch (err) {
    if (err.code === 'NoSuchKey' || err.status === 404) {
      return {
        ok: true,
        mode: 'headProbe',
        region: creds.region,
        bucket: creds.bucket,
        message: `凭证与 Bucket「${creds.bucket}」（${creds.region}）校验通过（RAM 为受限权限，可直接尝试上传）。`
      }
    }
    throw new Error(formatOssError(err, creds.region))
  }
}

async function multipartUploadFile(creds, objectKey, filePath, headers, parallel = 3) {
  const totalSize = statSync(filePath).size
  const initRes = await ossRequest({
    creds,
    method: 'POST',
    bucket: creds.bucket,
    objectKey,
    subresources: 'uploads',
    headers
  })
  const uploadId = extractXmlTag(initRes.body, 'UploadId')
  if (!uploadId) {
    throw new Error('初始化分片上传失败：未返回 UploadId')
  }

  const partCount = Math.max(1, Math.ceil(totalSize / PART_SIZE_BYTES))
  const completedParts = []
  const fh = await open(filePath, 'r')

  try {
    let nextPartNumber = 1
    const uploadPartWorker = async () => {
      while (true) {
        const partNumber = nextPartNumber
        if (partNumber > partCount) return
        nextPartNumber += 1

        const start = (partNumber - 1) * PART_SIZE_BYTES
        const len = Math.min(PART_SIZE_BYTES, totalSize - start)
        const buf = Buffer.allocUnsafe(len)
        let readTotal = 0
        while (readTotal < len) {
          const { bytesRead } = await fh.read(buf, readTotal, len - readTotal, start + readTotal)
          if (bytesRead <= 0) break
          readTotal += bytesRead
        }
        const chunk = readTotal === len ? buf : buf.subarray(0, readTotal)

        let partRes = null
        let partErr = null
        for (let attempt = 1; attempt <= 3; attempt += 1) {
          try {
            partRes = await ossRequest({
              creds,
              method: 'PUT',
              bucket: creds.bucket,
              objectKey,
              subresources: { partNumber: String(partNumber), uploadId },
              body: chunk
            })
            break
          } catch (err) {
            partErr = err
            if (attempt < 3) {
              await new Promise((r) => setTimeout(r, 500 * attempt))
            }
          }
        }
        if (!partRes) throw partErr
        completedParts.push({
          partNumber,
          etag: partRes.headers.etag || ''
        })
      }
    }

    const workers = []
    for (let i = 0; i < Math.min(parallel, partCount); i += 1) {
      workers.push(uploadPartWorker())
    }
    await Promise.all(workers)

    completedParts.sort((a, b) => a.partNumber - b.partNumber)
    const xmlBody = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<CompleteMultipartUpload>',
      ...completedParts.map(
        (p) =>
          `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${p.etag}</ETag></Part>`
      ),
      '</CompleteMultipartUpload>'
    ].join('')

    const completeRes = await ossRequest({
      creds,
      method: 'POST',
      bucket: creds.bucket,
      objectKey,
      subresources: { uploadId },
      headers: { 'Content-Type': 'application/xml' },
      body: xmlBody
    })

    return {
      etag: extractXmlTag(completeRes.body, 'ETag') || completeRes.headers.etag || '',
      requestId: completeRes.headers['x-oss-request-id'] || ''
    }
  } catch (err) {
    // Best-effort abort so orphaned multipart uploads don't consume OSS storage
    await ossRequest({
      creds,
      method: 'DELETE',
      bucket: creds.bucket,
      objectKey,
      subresources: { uploadId }
    }).catch(() => {})
    throw err
  } finally {
    await fh.close()
  }
}

/**
 * Uploads a Buffer or local file path to OSS with exponential backoff retries.
 */
export async function uploadObjectWithRetry(
  rawCreds,
  objectKey,
  source,
  {
    contentType = 'application/octet-stream',
    cacheControl = '',
    forbidOverwrite = false,
    isFilePath = false,
    maxRetries = 3
  } = {}
) {
  const creds = validateCreds(rawCreds, true)
  const headers = {
    'Content-Type': contentType || 'application/octet-stream'
  }
  if (cacheControl) {
    headers['Cache-Control'] = cacheControl
  }
  if (forbidOverwrite) {
    headers['x-oss-forbid-overwrite'] = 'true'
  }

  const nonRetryable = new Set([
    'InvalidAccessKeyId',
    'SignatureDoesNotMatch',
    'AccessDenied',
    'NoSuchBucket',
    'FileAlreadyExists',
    'RequestTimeTooSkewed'
  ])

  let lastErr = null
  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    try {
      let res
      if (isFilePath) {
        res = await multipartUploadFile(creds, objectKey, source, headers, 3)
        return {
          etag: res.etag,
          requestId: res.requestId,
          attempts: attempt
        }
      }
      res = await ossRequest({
        creds,
        method: 'PUT',
        bucket: creds.bucket,
        objectKey,
        headers,
        body: source
      })
      return {
        etag: res.headers.etag || '',
        requestId: res.headers['x-oss-request-id'] || '',
        attempts: attempt
      }
    } catch (err) {
      lastErr = err
      if (nonRetryable.has(err.code) || err.status === 403 || err.status === 409) {
        break
      }
      if (attempt < maxRetries) {
        const delayMs = 600 * Math.pow(2, attempt - 1)
        await new Promise((r) => setTimeout(r, delayMs))
      }
    }
  }
  throw new Error(formatOssError(lastErr, creds.region))
}
