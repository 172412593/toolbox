import crypto from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  appendHistory,
  clearHistory,
  deleteProfile,
  duplicateProfile,
  getPublicConfigState,
  loadHistory,
  resolveCredentials,
  saveProfileConfig,
  setActiveProfile,
  updateProfileDefaultPrefix
} from './lib/config-store.mjs'
import {
  buildObjectUrl,
  formatOssError,
  listOssBuckets,
  testOssConnection,
  uploadObjectWithRetry
} from './lib/oss-client.mjs'
import {
  computeRelativePath,
  extractZipEntryToFile,
  inspectLocalPaths,
  inspectZipFile,
  normalizeFolderPrefix,
  readZipEntryBuffer
} from './lib/zip-reader.mjs'

const MULTIPART_THRESHOLD_BYTES = 15 * 1024 * 1024 // 15 MB
const TMP_DIR = path.join(os.tmpdir(), 'toolbox-oss-uploader-parts')

function emitStreamEvent(payload) {
  process.stdout.write(`__OSS_EVENT__:${JSON.stringify(payload)}\n`)
}

function emitResult(result) {
  process.stdout.write(`__TOOLBOX_RESULT__:${JSON.stringify(result)}\n`)
}

function safeUnlink(p) {
  if (!p) return
  try {
    if (existsSync(p)) unlinkSync(p)
  } catch {
    // ignore
  }
}

async function readStdinJson() {
  const chunks = []
  for await (const chunk of process.stdin) {
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  return JSON.parse(raw)
}

async function handleInspect(payload) {
  const rawPaths = Array.isArray(payload.paths)
    ? payload.paths
    : payload.zipPath
      ? [payload.zipPath]
      : []

  const cleaned = rawPaths.map((p) => String(p || '').trim()).filter(Boolean)
  if (cleaned.length === 0) {
    throw new Error('请选择一个 .zip 压缩包或本地文件/文件夹')
  }

  let inspection
  if (
    cleaned.length === 1 &&
    existsSync(cleaned[0]) &&
    statSync(cleaned[0]).isFile() &&
    cleaned[0].toLowerCase().endsWith('.zip')
  ) {
    inspection = await inspectZipFile(cleaned[0])
  } else {
    inspection = inspectLocalPaths(cleaned)
  }

  // Strip internal zip byte offsets before returning lightweight preview payload to UI
  const publicFiles = inspection.files.map((f) => ({
    id: f.id,
    path: f.path,
    name: f.name,
    size: f.size,
    compressedSize: f.compressedSize,
    contentType: f.contentType,
    isJunk: f.isJunk,
    encrypted: Boolean(f.encrypted)
  }))

  return {
    ok: true,
    sourceType: inspection.sourceType,
    sourcePaths: inspection.sourcePaths || [inspection.zipPath],
    zipPath: inspection.zipPath,
    zipName: inspection.zipName,
    zipSize: inspection.zipSize,
    files: publicFiles,
    totalFiles: inspection.totalFiles,
    allEntryCount: inspection.allEntryCount,
    junkCount: inspection.junkCount,
    skippedUnsafeCount: inspection.skippedUnsafeCount,
    totalUncompressedSize: inspection.totalUncompressedSize,
    commonRootFolder: inspection.commonRootFolder
  }
}

async function handleUpload(payload) {
  const {
    sourceType,
    zipPath = '',
    sourcePaths = [],
    folder,
    customDomain,
    profileId = '',
    selectedFileIds,
    ignoreJunk = true,
    stripRoot = true,
    flatten = false,
    concurrency = 5,
    cacheControl = '',
    forbidOverwrite = false,
    dryRun = false,
    mcpCompact = false,
    __mcpConfirmPreview = false,
    credentials = {}
  } = payload

  const creds = resolveCredentials(
    {
      ...credentials,
      customDomain: customDomain !== undefined ? customDomain : credentials.customDomain
    },
    profileId
  )

  if (!dryRun) {
    if (!creds.accessKeyId || !creds.accessKeySecret) {
      throw new Error('请先填写并保存 AccessKey ID 和 AccessKey Secret')
    }
    if (!creds.bucket) {
      throw new Error('请先填写目标 Bucket 名称')
    }
  }

  // Re-inspect source directly from disk (zero-copy, always fresh)
  let inspection
  const isZipSource =
    sourceType === 'zip' ||
    (!sourceType && zipPath && zipPath.toLowerCase().endsWith('.zip') && existsSync(zipPath) && statSync(zipPath).isFile())

  if (isZipSource) {
    inspection = await inspectZipFile(zipPath)
  } else {
    const paths = Array.isArray(sourcePaths) && sourcePaths.length > 0 ? sourcePaths : [zipPath]
    inspection = inspectLocalPaths(paths)
  }

  const allFiles = inspection.files || []
  const selectedSet = new Set()
  if (Array.isArray(selectedFileIds) && selectedFileIds.length > 0) {
    for (const id of selectedFileIds) selectedSet.add(Number(id))
  } else {
    for (const f of allFiles) {
      if (!ignoreJunk || !f.isJunk) selectedSet.add(f.id)
    }
  }

  const queue = allFiles.filter((f) => selectedSet.has(f.id))
  if (queue.length === 0) {
    throw new Error('没有选中任何可上传的文件')
  }

  const trimmedFolder = typeof folder === 'string' ? folder.trim() : ''
  const zipStem = normalizeFolderPrefix(
    path.basename(String(inspection.zipName || ''), path.extname(String(inspection.zipName || '')))
  )
  const normalizedTrimmedFolder = normalizeFolderPrefix(trimmedFolder)
  const overrideDefaultPrefix = Boolean(payload.overrideDefaultPrefix)
  let rawFolder = ''
  let usedDefaultPrefix = false
  if (mcpCompact || __mcpConfirmPreview) {
    if (trimmedFolder === '/' || trimmedFolder === '__ROOT__') {
      rawFolder = ''
    } else if (
      trimmedFolder &&
      creds.defaultPrefix &&
      zipStem &&
      !overrideDefaultPrefix &&
      normalizedTrimmedFolder.toLowerCase() === zipStem.toLowerCase()
    ) {
      // Guard against LLMs auto-inventing folder from the zip filename (e.g. 54.zip -> "54")
      // when the active profile already has a saved defaultPrefix configured in the UI.
      rawFolder = creds.defaultPrefix
      usedDefaultPrefix = true
    } else if (trimmedFolder) {
      rawFolder = trimmedFolder
    } else {
      rawFolder = creds.defaultPrefix || ''
      usedDefaultPrefix = Boolean(rawFolder)
    }
  } else {
    rawFolder = folder !== undefined ? folder : creds.defaultPrefix || ''
    usedDefaultPrefix = folder === undefined && Boolean(rawFolder)
  }
  const folderPrefix = normalizeFolderPrefix(rawFolder)
  const stripRootFolder = stripRoot ? inspection.commonRootFolder || '' : ''

  // Two-phase MCP confirmation preview: return exact profile, bucket, folder & preview URLs without uploading
  if (__mcpConfirmPreview) {
    const formatSize = (bytes) => {
      if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
      if (bytes < 1024) return `${bytes} B`
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
      return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
    }
    const totalBytes = queue.reduce((acc, it) => acc + (Number(it.size) || 0), 0)
    const sampleDomain = buildObjectUrl(creds.customDomain, '', {
      bucket: creds.bucket,
      region: creds.region
    }).domain
    const previewLimit = 8
    const previewLines = queue.slice(0, previewLimit).map((item, i) => {
      let rel = computeRelativePath(item.path, { stripRootFolder, flatten })
      if (!rel) rel = item.name
      const objectKey = folderPrefix ? `${folderPrefix}/${rel}` : rel
      const urlInfo = buildObjectUrl(creds.customDomain, objectKey, {
        bucket: creds.bucket,
        region: creds.region
      })
      return `  ${i + 1}. ${item.name} (${formatSize(item.size)})\n     → ${urlInfo.url}`
    })
    if (queue.length > previewLimit) {
      previewLines.push(`  … 其余 ${queue.length - previewLimit} 个文件省略展示`)
    }
    return {
      ok: true,
      __mcpConfirmSummary: {
        title: `确认上传到阿里云 OSS（${creds.profileName}）`,
        message: `请核对目标 OSS 方案、上传目录与文件预览链接，确认后开始上传：`,
        detail: [
          `配置方案：${creds.profileName} (${creds.region})`,
          `目标 Bucket：${creds.bucket}`,
          `访问域名：${sampleDomain}`,
          `目标目录：${folderPrefix ? `${folderPrefix}/` : '（Bucket 根目录 /）'}${usedDefaultPrefix ? '（沿用界面默认前缀）' : ''}`,
          `源文件：${inspection.zipName}`,
          `待上传文件（共 ${queue.length} 个，${formatSize(totalBytes)}）：`,
          ...previewLines
        ].join('\n'),
        confirmLabel: '确认上传',
        cancelLabel: '取消上传'
      }
    }
  }
  const limit = Math.max(1, Math.min(10, Number(concurrency) || 5))
  const plannedCount = queue.length
  const startedAt = Date.now()
  const succeeded = []
  const failed = []
  let completedCount = 0

  mkdirSync(TMP_DIR, { recursive: true })

  emitStreamEvent({
    type: 'start',
    total: plannedCount,
    folder: folderPrefix,
    region: creds.region,
    bucket: creds.bucket,
    dryRun: Boolean(dryRun)
  })

  let cursor = 0
  const worker = async () => {
    while (true) {
      const idx = cursor
      if (idx >= queue.length) return
      cursor += 1

      const item = queue[idx]
      let rel = computeRelativePath(item.path, { stripRootFolder, flatten })
      if (!rel) rel = item.name
      const objectKey = folderPrefix ? `${folderPrefix}/${rel}` : rel
      const urlInfo = buildObjectUrl(creds.customDomain, objectKey, {
        bucket: creds.bucket,
        region: creds.region
      })

      emitStreamEvent({
        type: 'file_start',
        id: item.id,
        name: item.name,
        path: urlInfo.path,
        size: item.size
      })

      const fileStartMs = Date.now()
      let tempExtractPath = null

      try {
        let uploadMeta
        if (dryRun) {
          let buf
          if (inspection.sourceType === 'zip') {
            buf = await readZipEntryBuffer(inspection.zipPath, item)
          } else {
            buf = readFileSync(item.diskPath)
          }
          const digest = crypto.createHash('md5').update(buf).digest('hex')
          uploadMeta = { etag: `"${digest}"`, requestId: 'dry-run', attempts: 1 }
        } else if (item.size > MULTIPART_THRESHOLD_BYTES) {
          let uploadFilePath = item.diskPath
          if (inspection.sourceType === 'zip') {
            tempExtractPath = path.join(
              TMP_DIR,
              `part-${process.pid}-${item.id}-${Date.now()}.bin`
            )
            await extractZipEntryToFile(inspection.zipPath, item, tempExtractPath)
            uploadFilePath = tempExtractPath
          }
          uploadMeta = await uploadObjectWithRetry(creds, urlInfo.path, uploadFilePath, {
            contentType: item.contentType,
            cacheControl,
            forbidOverwrite,
            isFilePath: true
          })
        } else {
          const buf =
            inspection.sourceType === 'zip'
              ? await readZipEntryBuffer(inspection.zipPath, item)
              : readFileSync(item.diskPath)
          uploadMeta = await uploadObjectWithRetry(creds, urlInfo.path, buf, {
            contentType: item.contentType,
            cacheControl,
            forbidOverwrite,
            isFilePath: false
          })
        }

        const durationMs = Date.now() - fileStartMs
        completedCount += 1

        const record = {
          id: item.id,
          name: item.name,
          sourcePath: item.path,
          path: urlInfo.path,
          url: urlInfo.url,
          rawUrl: urlInfo.rawUrl,
          domain: urlInfo.domain,
          size: item.size,
          contentType: item.contentType,
          etag: uploadMeta.etag,
          attempts: uploadMeta.attempts,
          durationMs
        }
        succeeded.push(record)

        emitStreamEvent({
          type: 'file_done',
          completed: completedCount,
          total: plannedCount,
          file: record
        })
      } catch (uploadErr) {
        completedCount += 1
        const errMsg = uploadErr.message || formatOssError(uploadErr, creds.region)
        const failure = {
          id: item.id,
          name: item.name,
          sourcePath: item.path,
          path: urlInfo.path,
          size: item.size,
          error: errMsg
        }
        failed.push(failure)

        emitStreamEvent({
          type: 'file_error',
          completed: completedCount,
          total: plannedCount,
          file: failure
        })
      } finally {
        if (tempExtractPath) {
          safeUnlink(tempExtractPath)
        }
      }
    }
  }

  const workers = []
  for (let i = 0; i < Math.min(limit, queue.length); i += 1) {
    workers.push(worker())
  }
  await Promise.all(workers)

  succeeded.sort((a, b) => a.id - b.id)
  failed.sort((a, b) => a.id - b.id)

  const sampleDomain =
    succeeded[0]?.domain ||
    buildObjectUrl(creds.customDomain, '', { bucket: creds.bucket, region: creds.region }).domain

  const batchResult = {
    ok: failed.length === 0,
    zipPath: inspection.zipPath,
    zipName: inspection.zipName,
    sourceType: inspection.sourceType,
    domain: sampleDomain,
    folder: folderPrefix,
    region: creds.region,
    bucket: creds.bucket,
    profileName: creds.profileName,
    dryRun: Boolean(dryRun),
    total: plannedCount,
    succeededCount: succeeded.length,
    failedCount: failed.length,
    durationMs: Date.now() - startedAt,
    files: succeeded,
    urls: succeeded.map((f) => f.url),
    rawUrls: succeeded.map((f) => f.rawUrl),
    failed
  }

  let history = null
  if (!dryRun && succeeded.length > 0) {
    history = appendHistory({
      id: `${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      time: new Date().toLocaleString('zh-CN'),
      zipName: inspection.zipName,
      domain: sampleDomain,
      folder: folderPrefix,
      region: creds.region,
      bucket: creds.bucket,
      profileName: creds.profileName,
      count: succeeded.length,
      files: succeeded.map((f) => ({
        name: f.name,
        path: f.path,
        url: f.url,
        rawUrl: f.rawUrl,
        size: f.size,
        contentType: f.contentType
      }))
    })
  }

  emitStreamEvent({
    type: 'complete',
    succeededCount: succeeded.length,
    failedCount: failed.length,
    durationMs: batchResult.durationMs,
    dryRun: batchResult.dryRun
  })

  if (mcpCompact) {
    return {
      ok: batchResult.ok,
      zipName: batchResult.zipName,
      profileName: batchResult.profileName,
      region: batchResult.region,
      bucket: batchResult.bucket,
      folder: batchResult.folder,
      dryRun: batchResult.dryRun,
      total: batchResult.total,
      succeededCount: batchResult.succeededCount,
      failedCount: batchResult.failedCount,
      durationMs: batchResult.durationMs,
      files: succeeded.map((f) => ({
        name: f.name,
        path: f.path,
        url: f.url,
        size: f.size,
        contentType: f.contentType
      })),
      urls: batchResult.urls,
      failed: batchResult.failed
    }
  }

  return {
    ...batchResult,
    ...(history ? { history } : {})
  }
}

async function main() {
  const payload = await readStdinJson()
  const action = String(payload.action || 'get_config')

  let result
  switch (action) {
    case 'get_config': {
      const pub = getPublicConfigState()
      if (payload.mcpCompact) {
        result = {
          ok: true,
          activeProfileId: pub.activeProfileId,
          config: pub.config,
          profiles: pub.profiles.map((p) => ({
            id: p.id,
            name: p.name,
            region: p.region,
            bucket: p.bucket,
            customDomain: p.customDomain,
            defaultPrefix: p.defaultPrefix,
            hasAccessKeySecret: p.hasAccessKeySecret
          }))
        }
      } else {
        result = {
          ok: true,
          ...pub,
          history: loadHistory()
        }
      }
      break
    }
    case 'save_config': {
      const next = saveProfileConfig(payload.profile || payload)
      result = {
        ok: true,
        ...next,
        message: `方案「${next.config.name}」已保存至本机安全配置`
      }
      break
    }
    case 'switch_profile': {
      const next = setActiveProfile(String(payload.profileId || ''))
      result = {
        ok: true,
        ...next
      }
      break
    }
    case 'save_default_prefix': {
      const next = updateProfileDefaultPrefix(
        String(payload.profileId || ''),
        String(payload.defaultPrefix ?? '')
      )
      result = {
        ok: true,
        ...next
      }
      break
    }
    case 'delete_profile': {
      const next = deleteProfile(String(payload.profileId || ''))
      result = {
        ok: true,
        ...next,
        message: '已删除配置方案'
      }
      break
    }
    case 'duplicate_profile': {
      const next = duplicateProfile(String(payload.profileId || ''), String(payload.name || ''))
      result = {
        ok: true,
        ...next,
        message: `已复制方案为「${next.config.name}」（已保留原 AccessKey 密钥）`
      }
      break
    }
    case 'test_connection': {
      const creds = resolveCredentials(payload.credentials || payload, payload.profileId || '')
      result = await testOssConnection(creds)
      break
    }
    case 'list_buckets': {
      const creds = resolveCredentials(payload.credentials || payload, payload.profileId || '')
      const buckets = await listOssBuckets(creds)
      result = { ok: true, buckets }
      break
    }
    case 'inspect': {
      result = await handleInspect(payload)
      break
    }
    case 'upload': {
      result = await handleUpload(payload)
      break
    }
    case 'clear_history': {
      result = { ok: true, history: clearHistory() }
      break
    }
    default:
      throw new Error(`未知操作: ${action}`)
  }

  emitResult(result)
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err)
  emitResult({ ok: false, error: msg })
  process.exitCode = 0
})
