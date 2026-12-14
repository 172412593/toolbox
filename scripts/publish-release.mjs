import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'

function getArg(flag, fallback = '') {
  const idx = process.argv.indexOf(flag)
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback
}

function getMultiArg(flag) {
  const out = []
  for (let i = 0; i < process.argv.length; i++) {
    if (process.argv[i] === flag && process.argv[i + 1]) {
      out.push(process.argv[i + 1])
    }
  }
  return out
}

const SERVER_URL = (getArg('--server', process.env.TOOLBOX_HUB_SERVER || 'http://43.136.137.164:17890')).replace(/\/+$/, '')
const USERNAME = getArg('--user', process.env.TOOLBOX_HUB_USER || '')
const PASSWORD = getArg('--pass', process.env.TOOLBOX_HUB_PASS || '')
const ENV_TOKEN = getArg('--token', process.env.TOOLBOX_HUB_TOKEN || '')
const NOTES = getArg('--notes', '')
const PLATFORM_FILTER = getArg('--platform', '').toLowerCase() // optional: darwin | win32
const DIST_DIR = path.resolve(getArg('--dir', 'dist'))
const EXPLICIT_FILES = getMultiArg('--file')

const RELEASE_FILE_RE =
  /^ToolBox-\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?-(?:(?:Setup|Portable)\.exe|(?:(?:win|mac)-)?Patch\.(?:zip|json)|(?:mac-)?(?:arm64|x64|universal)\.dmg|(?:mac)?\.dmg|(?:mac-(?:arm64|x64|universal)|(?:arm64|x64|universal)-mac|mac)\.zip)$|^full-release-meta(?:-mac)?\.json$/i

async function loginForToken() {
  if (ENV_TOKEN) return ENV_TOKEN
  if (!USERNAME || !PASSWORD) {
    throw new Error(
      '请提供管理员凭据：--user <用户名> --pass <密码>（或设置环境变量 TOOLBOX_HUB_USER / TOOLBOX_HUB_PASS / TOOLBOX_HUB_TOKEN）'
    )
  }
  const resp = await fetch(`${SERVER_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USERNAME, password: PASSWORD })
  })
  const data = await resp.json().catch(() => ({}))
  if (!resp.ok || !data.token) {
    throw new Error(`登录失败 (HTTP ${resp.status}): ${data.error || '请检查账号密码'}`)
  }
  return data.token
}

function streamUploadFile(filePath, token) {
  return new Promise((resolve, reject) => {
    const fileName = path.basename(filePath)
    const size = statSync(filePath).size
    const target = new URL(`${SERVER_URL}/api/admin/releases/upload?fileName=${encodeURIComponent(fileName)}`)
    const client = target.protocol === 'https:' ? https : http

    let sent = 0
    let lastLog = 0
    const startedAt = Date.now()

    const req = client.request(
      target,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(size),
          'X-File-Name': encodeURIComponent(fileName)
        }
      },
      (res) => {
        let raw = ''
        res.setEncoding('utf-8')
        res.on('data', (c) => (raw += c))
        res.on('end', () => {
          process.stdout.write('\n')
          let parsed = {}
          try {
            parsed = JSON.parse(raw)
          } catch {
            // ignore
          }
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300 && parsed.ok) {
            resolve(parsed)
          } else {
            reject(new Error(`上传 ${fileName} 失败 (HTTP ${res.statusCode}): ${parsed.error || raw}`))
          }
        })
      }
    )

    req.on('error', reject)
    const src = createReadStream(filePath)
    src.on('data', (chunk) => {
      sent += chunk.length
      const now = Date.now()
      if (now - lastLog >= 200 || sent === size) {
        lastLog = now
        const pct = Math.min(100, Math.round((sent / Math.max(1, size)) * 100))
        const mb = (sent / 1024 / 1024).toFixed(1)
        const totalMb = (size / 1024 / 1024).toFixed(1)
        const speed = (sent / 1024 / 1024 / Math.max(0.1, (now - startedAt) / 1000)).toFixed(1)
        process.stdout.write(`\r  ↑ ${fileName}  ${pct}% (${mb}/${totalMb} MB, ${speed} MB/s)   `)
      }
    })
    src.on('error', reject)
    src.pipe(req)
  })
}

function collectFilesToUpload() {
  if (EXPLICIT_FILES.length > 0) {
    return EXPLICIT_FILES.map((f) => path.resolve(f)).filter((f) => {
      if (!existsSync(f)) throw new Error(`找不到指定文件: ${f}`)
      return true
    })
  }
  if (!existsSync(DIST_DIR)) {
    throw new Error(`找不到 dist 目录: ${DIST_DIR}`)
  }
  const pkgVer = JSON.parse(readFileSync(path.resolve('package.json'), 'utf-8')).version
  const candidates = readdirSync(DIST_DIR)
    .filter((name) => RELEASE_FILE_RE.test(name))
    .filter((name) => !pkgVer || name.includes(`-${pkgVer}-`) || name.startsWith('full-release-meta'))
    .filter((name) => {
      if (PLATFORM_FILTER === 'darwin' || PLATFORM_FILTER === 'mac') {
        return /^full-release-meta-mac\.json$/i.test(name) || (/\.(dmg|zip)$/i.test(name) && !/win-Patch/i.test(name) && (/mac|arm64|x64|universal|Patch/i.test(name) || name.endsWith('.dmg')))
      }
      if (PLATFORM_FILTER === 'win32' || PLATFORM_FILTER === 'win') {
        return /\.(exe|zip|json)$/i.test(name) && !/mac|arm64/i.test(name)
      }
      return true
    })
    .map((name) => path.join(DIST_DIR, name))

  if (candidates.length === 0) {
    throw new Error(`dist/ 中未找到匹配 v${pkgVer} 的发布产物，可通过 --file <路径> 显式指定`)
  }
  return candidates
}

async function main() {
  console.log(`[ToolBox Release Publisher] Target Hub: ${SERVER_URL}`)
  const files = collectFilesToUpload()
  const token = await loginForToken()
  console.log(`准备上传 ${files.length} 个文件：`)

  let detectedPlatform = PLATFORM_FILTER || (process.platform === 'darwin' ? 'darwin' : 'win32')
  for (const filePath of files) {
    const res = await streamUploadFile(filePath, token)
    if (res.parsed?.platform === 'darwin') detectedPlatform = 'darwin'
    console.log(`  ✓ ${res.fileName} (${(res.sizeBytes / 1024 / 1024).toFixed(1)} MB) SHA256=${res.sha256.slice(0, 16)}…`)
  }

  if (NOTES) {
    const resp = await fetch(`${SERVER_URL}/api/admin/releases/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ platform: detectedPlatform, notes: NOTES })
    })
    if (!resp.ok) throw new Error(`更新日志保存失败 HTTP ${resp.status}`)
    console.log(`  ✓ 已同步 ${detectedPlatform === 'darwin' ? 'macOS' : 'Windows'} 更新日志`)
  }

  console.log(`\n发布完成！访问 ${SERVER_URL}/ 即可下载，客户端将在 1 分钟内检测到新版本。`)
}

main().catch((err) => {
  console.error('\n[发布失败]', err instanceof Error ? err.message : String(err))
  process.exit(1)
})
