import { execFile, execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const REPO_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const REF_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,120}$/
const SHA_RE = /^[0-9a-fA-F]{6,40}$/
const MAX_BLOB_BYTES = 512 * 1024 // 512 KB
const MAX_DIFF_BYTES = 300 * 1024 // 300 KB

function resolveGitHttpBackend() {
  if (process.env.GIT_HTTP_BACKEND && existsSync(process.env.GIT_HTTP_BACKEND)) {
    return process.env.GIT_HTTP_BACKEND
  }
  try {
    const execPath = execFileSync('git', ['--exec-path'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
    const binName = process.platform === 'win32' ? 'git-http-backend.exe' : 'git-http-backend'
    const candidate = path.join(execPath, binName)
    if (existsSync(candidate)) return candidate
  } catch {
    // git not in PATH
  }
  return null
}

function buildSafeGitEnv(extra = {}) {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'safe.directory',
    GIT_CONFIG_VALUE_0: '*',
    ...extra
  }
}

function runGitAsync(repoDir, args, maxBuffer = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-C', repoDir, ...args],
      {
        encoding: 'utf-8',
        maxBuffer,
        env: buildSafeGitEnv()
      },
      (err, stdout, stderr) => {
        if (err) {
          const msg = (stderr || err.message || '').trim()
          reject(new Error(msg || `git ${args[0]} failed`))
          return
        }
        resolve(stdout)
      }
    )
  })
}

function runGitBufferAsync(repoDir, args, maxBuffer = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-C', repoDir, ...args],
      {
        encoding: 'buffer',
        maxBuffer,
        env: buildSafeGitEnv()
      },
      (err, stdout, stderr) => {
        if (err) {
          const msg = (stderr ? stderr.toString('utf-8') : err.message || '').trim()
          reject(new Error(msg || `git ${args[0]} failed`))
          return
        }
        resolve(stdout)
      }
    )
  })
}

function validateRepoName(rawName) {
  const name = String(rawName || '')
    .trim()
    .replace(/\.git$/i, '')
  if (!REPO_NAME_RE.test(name) || name.includes('..')) {
    throw new Error('仓库名仅支持字母、数字、点、下划线和连字符（1~64 位）')
  }
  return name
}

function validateRef(rawRef) {
  const ref = String(rawRef || '').trim()
  if (!ref || !REF_NAME_RE.test(ref) || ref.includes('..') || ref.startsWith('-') || ref.endsWith('/')) {
    throw new Error('无效的分支或引用名')
  }
  return ref
}

function validateSubpath(rawPath) {
  const clean = String(rawPath || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
  if (!clean) return ''
  if (clean.includes('\0') || clean.startsWith('-')) {
    throw new Error('非法文件路径')
  }
  const parts = clean.split('/')
  if (parts.some((p) => !p || p === '.' || p === '..')) {
    throw new Error('非法文件路径')
  }
  return clean
}

function computeDirSize(dirPath) {
  let total = 0
  try {
    for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
      const full = path.join(dirPath, entry.name)
      if (entry.isDirectory()) {
        total += computeDirSize(full)
      } else if (entry.isFile()) {
        total += statSync(full).size
      }
    }
  } catch {
    // ignore transient git pack locks
  }
  return total
}

function parseBasicAuth(req) {
  const header = req.headers.authorization || ''
  if (!header.startsWith('Basic ')) return null
  try {
    const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf-8')
    const idx = decoded.indexOf(':')
    if (idx === -1) return null
    return {
      username: decoded.slice(0, idx),
      password: decoded.slice(idx + 1)
    }
  } catch {
    return null
  }
}

export function createGitService({ dataDir, workspaceDir, autoSeed = true, verifyBasicAuth }) {
  const reposDir = path.join(dataDir, 'repos')
  mkdirSync(reposDir, { recursive: true })
  const backendPath = resolveGitHttpBackend()
  const available = Boolean(backendPath)

  function getBareRepoPath(rawName) {
    const name = validateRepoName(rawName)
    const dir = path.join(reposDir, `${name}.git`)
    if (!existsSync(dir) || !existsSync(path.join(dir, 'HEAD'))) {
      return null
    }
    return { name, dir }
  }

  function ensureDefaultRepo() {
    if (!available || !autoSeed) return
    const defaultRepoDir = path.join(reposDir, 'tool-box.git')
    if (existsSync(path.join(defaultRepoDir, 'HEAD'))) {
      // Make sure receive-pack is always enabled
      try {
        execFileSync('git', ['-C', defaultRepoDir, 'config', 'http.receivepack', 'true'], {
          env: buildSafeGitEnv(),
          stdio: 'ignore'
        })
      } catch {
        // ignore
      }
      return
    }

    try {
      const srcGitDir = workspaceDir ? path.join(workspaceDir, '.git') : null
      if (srcGitDir && existsSync(srcGitDir)) {
        execFileSync('git', ['clone', '--bare', '--no-hardlinks', workspaceDir, defaultRepoDir], {
          env: buildSafeGitEnv(),
          stdio: 'pipe'
        })
        try {
          execFileSync('git', ['-C', defaultRepoDir, 'remote', 'remove', 'origin'], {
            env: buildSafeGitEnv(),
            stdio: 'ignore'
          })
        } catch {
          // ignore if no origin
        }
      } else {
        execFileSync('git', ['init', '--bare', '-b', 'main', defaultRepoDir], {
          env: buildSafeGitEnv(),
          stdio: 'pipe'
        })
      }

      execFileSync('git', ['-C', defaultRepoDir, 'config', 'http.receivepack', 'true'], {
        env: buildSafeGitEnv(),
        stdio: 'ignore'
      })
      writeFileSync(
        path.join(defaultRepoDir, 'description'),
        'ToolBox 桌面端万能工具箱 (Electron + React + TypeScript + Python/uv)\n',
        'utf-8'
      )
    } catch (err) {
      console.error('[ToolBox Git] 自动初始化 tool-box.git 失败:', err instanceof Error ? err.message : err)
    }
  }

  function createBareRepo(rawName, description = '') {
    if (!available) throw new Error('本机未检测到 git-http-backend，无法创建仓库')
    const name = validateRepoName(rawName)
    const dir = path.join(reposDir, `${name}.git`)
    if (existsSync(dir)) {
      const err = new Error(`仓库 "${name}" 已存在`)
      err.statusCode = 409
      throw err
    }

    execFileSync('git', ['init', '--bare', '-b', 'main', dir], {
      env: buildSafeGitEnv(),
      stdio: 'pipe'
    })
    execFileSync('git', ['-C', dir, 'config', 'http.receivepack', 'true'], {
      env: buildSafeGitEnv(),
      stdio: 'ignore'
    })
    const desc = String(description || '').trim().slice(0, 200) || `${name} 团队协作仓库`
    writeFileSync(path.join(dir, 'description'), `${desc}\n`, 'utf-8')
    return { name, dir, description: desc }
  }

  async function readRepoSummary(name, dir, baseUrl = '') {
    let description = ''
    try {
      const rawDesc = readFileSync(path.join(dir, 'description'), 'utf-8').trim()
      if (rawDesc && !rawDesc.startsWith('Unnamed repository')) {
        description = rawDesc
      }
    } catch {
      // ignore
    }

    let defaultBranch = 'main'
    try {
      const sym = (await runGitAsync(dir, ['symbolic-ref', '--short', 'HEAD'])).trim()
      if (sym) defaultBranch = sym
    } catch {
      // ignore
    }

    let branches = []
    try {
      const out = await runGitAsync(dir, [
        'for-each-ref',
        '--sort=-committerdate',
        '--format=%(refname:short)\x1f%(objectname:short)\x1f%(committerdate:iso-strict)\x1f%(authorname)\x1f%(subject)',
        'refs/heads'
      ])
      branches = out
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const [bName, shortSha, date, author, subject] = line.split('\x1f')
          return { name: bName, shortSha, date, author, subject }
        })
    } catch {
      branches = []
    }

    if (branches.length > 0 && !branches.some((b) => b.name === defaultBranch)) {
      defaultBranch = branches[0].name
    }

    const empty = branches.length === 0
    let latestCommit = null
    let commitCount = 0

    if (!empty) {
      try {
        const countOut = (await runGitAsync(dir, ['rev-list', '--count', defaultBranch])).trim()
        commitCount = Number.parseInt(countOut, 10) || 0
      } catch {
        commitCount = 0
      }

      try {
        const logOut = (
          await runGitAsync(dir, [
            'log',
            '-n',
            '1',
            '--format=%H\x1f%h\x1f%an\x1f%ae\x1f%aI\x1f%s',
            defaultBranch,
            '--'
          ])
        ).trim()
        if (logOut) {
          const [sha, shortSha, author, email, date, subject] = logOut.split('\x1f')
          latestCommit = { sha, shortSha, author, email, date, subject }
        }
      } catch {
        latestCommit = null
      }
    }

    const clonePath = `/git/${encodeURIComponent(name)}.git`
    return {
      name,
      description,
      clonePath,
      cloneUrl: baseUrl ? `${baseUrl}${clonePath}` : clonePath,
      defaultBranch,
      empty,
      branchCount: branches.length,
      branches,
      commitCount,
      latestCommit,
      sizeBytes: computeDirSize(dir)
    }
  }

  async function listRepos(baseUrl = '') {
    if (!existsSync(reposDir)) return []
    const entries = readdirSync(reposDir, { withFileTypes: true })
    const repos = []
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.endsWith('.git')) continue
      const dir = path.join(reposDir, entry.name)
      if (!existsSync(path.join(dir, 'HEAD'))) continue
      const name = entry.name.slice(0, -4)
      if (!REPO_NAME_RE.test(name)) continue
      repos.push(await readRepoSummary(name, dir, baseUrl))
    }
    repos.sort((a, b) => {
      if (a.name === 'tool-box') return -1
      if (b.name === 'tool-box') return 1
      const da = a.latestCommit?.date || ''
      const db = b.latestCommit?.date || ''
      return db.localeCompare(da) || a.name.localeCompare(b.name)
    })
    return repos
  }

  async function getRepoDetail(rawName, requestedBranch = '', baseUrl = '') {
    const found = getBareRepoPath(rawName)
    if (!found) return null
    const summary = await readRepoSummary(found.name, found.dir, baseUrl)

    let activeBranch = summary.defaultBranch
    if (requestedBranch) {
      const candidate = validateRef(requestedBranch)
      if (summary.branches.some((b) => b.name === candidate)) {
        activeBranch = candidate
      }
    }

    let tags = []
    try {
      const out = await runGitAsync(found.dir, [
        'for-each-ref',
        '--sort=-creatordate',
        '--format=%(refname:short)\x1f%(objectname:short)\x1f%(creatordate:iso-strict)',
        'refs/tags'
      ])
      tags = out
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => {
          const [tName, shortSha, date] = l.split('\x1f')
          return { name: tName, shortSha, date }
        })
    } catch {
      tags = []
    }

    let commits = []
    if (!summary.empty) {
      try {
        const out = await runGitAsync(found.dir, [
          'log',
          '-n',
          '40',
          '--format=%H\x1f%h\x1f%an\x1f%ae\x1f%aI\x1f%s\x1f%P',
          activeBranch,
          '--'
        ])
        commits = out
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .map((l) => {
            const [sha, shortSha, author, email, date, subject, parentsRaw] = l.split('\x1f')
            return {
              sha,
              shortSha,
              author,
              email,
              date,
              subject,
              parents: parentsRaw ? parentsRaw.split(' ').filter(Boolean) : []
            }
          })
      } catch {
        commits = []
      }
    }

    const tree = summary.empty ? [] : await getRepoTree(found.name, activeBranch, '')

    return {
      ...summary,
      activeBranch,
      tags,
      commits,
      tree
    }
  }

  async function getRepoTree(rawName, rawRef, rawSubpath = '') {
    const found = getBareRepoPath(rawName)
    if (!found) return null
    const ref = validateRef(rawRef)
    const subpath = validateSubpath(rawSubpath)
    const spec = subpath ? `${ref}:${subpath}` : ref

    const out = await runGitAsync(found.dir, ['ls-tree', '-l', spec])
    const items = out
      .split('\n')
      .map((l) => l.trimEnd())
      .filter(Boolean)
      .map((line) => {
        const tabIdx = line.indexOf('\t')
        if (tabIdx === -1) return null
        const meta = line.slice(0, tabIdx).trim().split(/\s+/)
        const entryName = line.slice(tabIdx + 1)
        const mode = meta[0] || ''
        const type = meta[1] || 'blob'
        const sha = meta[2] || ''
        const sizeStr = meta[3] || '-'
        const sizeBytes = sizeStr === '-' ? null : Number.parseInt(sizeStr, 10)
        return {
          name: entryName,
          path: subpath ? `${subpath}/${entryName}` : entryName,
          type,
          mode,
          sha,
          sizeBytes: Number.isNaN(sizeBytes) ? null : sizeBytes
        }
      })
      .filter(Boolean)

    items.sort((a, b) => {
      if (a.type === 'tree' && b.type !== 'tree') return -1
      if (a.type !== 'tree' && b.type === 'tree') return 1
      return a.name.localeCompare(b.name)
    })
    return items
  }

  async function getRepoBlob(rawName, rawRef, rawFilePath) {
    const found = getBareRepoPath(rawName)
    if (!found) return null
    const ref = validateRef(rawRef)
    const filePath = validateSubpath(rawFilePath)
    if (!filePath) throw new Error('请指定文件路径')

    const spec = `${ref}:${filePath}`
    const sizeOut = (await runGitAsync(found.dir, ['cat-file', '-s', spec])).trim()
    const sizeBytes = Number.parseInt(sizeOut, 10) || 0

    if (sizeBytes > MAX_BLOB_BYTES) {
      return {
        path: filePath,
        ref,
        sizeBytes,
        binary: false,
        truncated: true,
        content: ''
      }
    }

    const buf = await runGitBufferAsync(found.dir, ['cat-file', 'blob', spec], MAX_BLOB_BYTES + 65536)
    // Detect binary by scanning first 8KB for NUL byte
    const sampleLen = Math.min(buf.length, 8192)
    let isBinary = false
    for (let i = 0; i < sampleLen; i++) {
      if (buf[i] === 0) {
        isBinary = true
        break
      }
    }

    return {
      path: filePath,
      ref,
      sizeBytes: buf.length,
      binary: isBinary,
      truncated: false,
      content: isBinary ? '' : buf.toString('utf-8')
    }
  }

  async function getCommitDetail(rawName, rawSha) {
    const found = getBareRepoPath(rawName)
    if (!found) return null
    const sha = String(rawSha || '').trim()
    if (!SHA_RE.test(sha)) {
      throw new Error('无效的 Commit SHA')
    }

    const metaRaw = (
      await runGitAsync(found.dir, [
        'show',
        '-s',
        '--format=%H\x1f%h\x1f%an\x1f%ae\x1f%aI\x1f%P\x1f%B',
        sha
      ])
    ).trimEnd()
    const parts = metaRaw.split('\x1f')
    const [fullSha, shortSha, author, email, date, parentsRaw] = parts
    const message = parts.slice(6).join('\x1f').trim()

    const numstatRaw = await runGitAsync(found.dir, [
      'show',
      '--format=',
      '--numstat',
      sha
    ])
    const files = numstatRaw
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const [addStr, delStr, ...fileParts] = line.split('\t')
        const filePath = fileParts.join('\t')
        return {
          path: filePath,
          additions: addStr === '-' ? null : Number.parseInt(addStr, 10) || 0,
          deletions: delStr === '-' ? null : Number.parseInt(delStr, 10) || 0,
          binary: addStr === '-' && delStr === '-'
        }
      })

    let diff = ''
    let diffTruncated = false
    try {
      const rawDiff = await runGitAsync(
        found.dir,
        ['show', '--format=', '--patch', '--no-color', sha],
        10 * 1024 * 1024
      )
      if (rawDiff.length > MAX_DIFF_BYTES) {
        diff = `${rawDiff.slice(0, MAX_DIFF_BYTES)}\n\n... [Diff 过大，已截断显示前 300 KB]`
        diffTruncated = true
      } else {
        diff = rawDiff
      }
    } catch {
      diff = ''
      diffTruncated = true
    }

    return {
      sha: fullSha,
      shortSha,
      author,
      email,
      date,
      parents: parentsRaw ? parentsRaw.split(' ').filter(Boolean) : [],
      message,
      files,
      diff,
      diffTruncated
    }
  }

  function handleSmartHttp(req, res, url) {
    const pathname = url.pathname
    // Match /git/<repo>[.git]/<git-endpoint>
    const match = pathname.match(
      /^\/git\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,63}?)(\.git)?\/(info\/refs|HEAD|git-upload-pack|git-receive-pack|objects\/.+)$/
    )
    if (!match) return false

    if (!available || !backendPath) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Git HTTP backend is unavailable on this server.\n')
      return true
    }

    const repoName = match[1]
    const subpath = match[3]

    if (repoName.includes('..') || subpath.includes('..')) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Invalid git path\n')
      return true
    }

    const found = getBareRepoPath(repoName)
    if (!found) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(`Repository "${repoName}" not found\n`)
      return true
    }

    const service = url.searchParams.get('service') || ''
    const isWriteOp =
      subpath === 'git-receive-pack' || (subpath === 'info/refs' && service === 'git-receive-pack')

    let remoteUser = ''
    const basicCreds = parseBasicAuth(req)
    if (basicCreds && typeof verifyBasicAuth === 'function') {
      const matchedUser = verifyBasicAuth(basicCreds.username, basicCreds.password)
      if (matchedUser) {
        remoteUser = matchedUser.username
      }
    }

    if (isWriteOp && !remoteUser) {
      res.writeHead(401, {
        'WWW-Authenticate': 'Basic realm="ToolBox Git Server"',
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store'
      })
      res.end('Push requires authentication. Use your ToolBox Hub username & password.\n')
      return true
    }

    const cgiEnv = buildSafeGitEnv({
      GIT_PROJECT_ROOT: reposDir.replace(/\\/g, '/'),
      GIT_HTTP_EXPORT_ALL: '1',
      PATH_INFO: `/${found.name}.git/${subpath}`,
      REQUEST_METHOD: req.method || 'GET',
      QUERY_STRING: url.search.startsWith('?') ? url.search.slice(1) : '',
      CONTENT_TYPE: req.headers['content-type'] || '',
      REMOTE_ADDR: req.socket?.remoteAddress || '127.0.0.1',
      REMOTE_USER: remoteUser,
      SERVER_PROTOCOL: 'HTTP/1.1',
      GATEWAY_INTERFACE: 'CGI/1.1',
      HTTP_ACCEPT: req.headers.accept || '*/*',
      HTTP_USER_AGENT: req.headers['user-agent'] || ''
    })

    if (req.headers['content-length']) {
      cgiEnv.CONTENT_LENGTH = String(req.headers['content-length'])
    }
    if (req.headers['git-protocol']) {
      cgiEnv.HTTP_GIT_PROTOCOL = String(req.headers['git-protocol'])
    }
    if (req.headers['content-encoding']) {
      cgiEnv.HTTP_CONTENT_ENCODING = String(req.headers['content-encoding'])
    }
    if (req.headers['accept-encoding']) {
      cgiEnv.HTTP_ACCEPT_ENCODING = String(req.headers['accept-encoding'])
    }

    const cgi = spawn(backendPath, [], {
      env: cgiEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })

    let headersSent = false
    let headerBuf = Buffer.alloc(0)
    const stderrChunks = []

    cgi.stderr.on('data', (chunk) => {
      stderrChunks.push(chunk)
    })

    cgi.stdin.on('error', () => {
      // Ignore EPIPE when git-http-backend exits early
    })

    req.pipe(cgi.stdin)

    const onClientClose = () => {
      if (!res.writableEnded && !cgi.killed) {
        try {
          cgi.kill()
        } catch {
          // ignore
        }
      }
    }
    res.on('close', onClientClose)

    cgi.stdout.on('data', (chunk) => {
      if (headersSent) {
        if (!res.write(chunk)) {
          cgi.stdout.pause()
          res.once('drain', () => cgi.stdout.resume())
        }
        return
      }

      headerBuf = Buffer.concat([headerBuf, chunk])
      const crlfIdx = headerBuf.indexOf('\r\n\r\n')
      const lfIdx = headerBuf.indexOf('\n\n')
      let sepIdx = -1
      let sepLen = 0

      if (crlfIdx !== -1 && (lfIdx === -1 || crlfIdx < lfIdx)) {
        sepIdx = crlfIdx
        sepLen = 4
      } else if (lfIdx !== -1) {
        sepIdx = lfIdx
        sepLen = 2
      }

      if (sepIdx === -1) return

      headersSent = true
      const rawHeaders = headerBuf.subarray(0, sepIdx).toString('utf-8')
      const bodyRemainder = headerBuf.subarray(sepIdx + sepLen)
      headerBuf = Buffer.alloc(0)

      let statusCode = 200
      const outHeaders = {}
      for (const line of rawHeaders.split(/\r?\n/)) {
        const colon = line.indexOf(':')
        if (colon === -1) continue
        const key = line.slice(0, colon).trim()
        const val = line.slice(colon + 1).trim()
        const lower = key.toLowerCase()
        if (lower === 'status') {
          const parsed = Number.parseInt(val.split(/\s+/)[0], 10)
          if (!Number.isNaN(parsed)) statusCode = parsed
        } else if (outHeaders[key]) {
          outHeaders[key] = Array.isArray(outHeaders[key])
            ? [...outHeaders[key], val]
            : [outHeaders[key], val]
        } else {
          outHeaders[key] = val
        }
      }

      res.writeHead(statusCode, outHeaders)
      if (bodyRemainder.length > 0) {
        if (!res.write(bodyRemainder)) {
          cgi.stdout.pause()
          res.once('drain', () => cgi.stdout.resume())
        }
      }
    })

    cgi.on('error', (err) => {
      res.off('close', onClientClose)
      if (!headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end(`Git backend spawn error: ${err.message}\n`)
      } else if (!res.writableEnded) {
        res.end()
      }
    })

    cgi.on('close', (code) => {
      res.off('close', onClientClose)
      if (!headersSent) {
        const stderrText = Buffer.concat(stderrChunks).toString('utf-8').trim()
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end(`Git backend failed (code ${code})${stderrText ? `: ${stderrText}` : ''}\n`)
        return
      }
      if (!res.writableEnded) {
        res.end()
      }
    })

    return true
  }

  function renderGitBrowserHtml(hostHeader) {
    const baseUrl = `http://${hostHeader}`
    return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>ToolBox Git · 局域网协作代码仓库</title>
  <style>
    :root {
      --bg: #09090b;
      --surface: #131317;
      --surface-2: #19191f;
      --border: rgba(255,255,255,0.09);
      --border-strong: rgba(255,255,255,0.16);
      --text: #f4f4f6;
      --muted: #9e9ea9;
      --subtle: #696975;
      --green: #10b981;
      --green-bg: rgba(16,185,129,0.14);
      --red: #f87171;
      --red-bg: rgba(248,113,113,0.14);
      --blue: #60a5fa;
      --mono: 'JetBrains Mono', 'Cascadia Code', Consolas, ui-monospace, monospace;
    }
    * { box-sizing: border-box; }
    body { margin: 0; background: var(--bg); color: var(--text); font-family: -apple-system, 'Segoe UI', 'Microsoft YaHei UI', sans-serif; font-size: 13.5px; line-height: 1.5; }
    a { color: inherit; text-decoration: none; }
    button, input, select { font: inherit; color: inherit; }
    .topbar { border-bottom: 1px solid var(--border); background: #0d0d10; position: sticky; top: 0; z-index: 20; }
    .topbar-inner { max-width: 1120px; margin: 0 auto; padding: 12px 20px; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
    .brand { display: flex; align-items: center; gap: 12px; }
    .back-link { font-size: 12px; color: var(--muted); padding: 5px 10px; border-radius: 7px; border: 1px solid var(--border); background: var(--surface); }
    .back-link:hover { color: var(--text); border-color: var(--border-strong); }
    .brand-title { font-size: 15px; font-weight: 600; display: flex; align-items: center; gap: 8px; }
    .dot { width: 7px; height: 7px; border-radius: 99px; background: var(--green); display: inline-block; }
    .top-actions { display: flex; align-items: center; gap: 8px; }
    .btn { cursor: pointer; border: 1px solid var(--border); background: var(--surface); color: var(--text); font-size: 12.5px; font-weight: 500; padding: 6px 12px; border-radius: 8px; display: inline-flex; align-items: center; gap: 6px; transition: background 0.15s, border-color 0.15s; }
    .btn:hover { background: var(--surface-2); border-color: var(--border-strong); }
    .btn-primary { background: #f4f4f6; color: #09090b; border-color: #f4f4f6; font-weight: 600; }
    .btn-primary:hover { background: #ffffff; border-color: #ffffff; }
    .btn-sm { padding: 4px 10px; font-size: 12px; }
    .wrap { max-width: 1120px; margin: 24px auto 72px; padding: 0 20px; }
    .repo-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 18px; }
    .repo-pills { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .repo-pill { cursor: pointer; padding: 6px 12px; border-radius: 9px; border: 1px solid var(--border); background: var(--surface); font-family: var(--mono); font-size: 12.5px; color: var(--muted); }
    .repo-pill.active { background: #f4f4f6; color: #09090b; border-color: #f4f4f6; font-weight: 600; }
    .clone-card { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px; margin-bottom: 18px; display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
    .clone-meta h2 { margin: 0 0 4px; font-size: 17px; font-weight: 600; display: flex; align-items: center; gap: 8px; }
    .clone-meta p { margin: 0; color: var(--muted); font-size: 12.5px; }
    .clone-box { display: flex; align-items: center; gap: 6px; background: #0a0a0d; border: 1px solid var(--border); border-radius: 9px; padding: 5px 6px 5px 12px; max-width: 100%; }
    .clone-box code { font-family: var(--mono); font-size: 12px; color: #e4e4e7; white-space: nowrap; overflow-x: auto; max-width: 440px; }
    .toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
    .tabs { display: inline-flex; background: var(--surface); border: 1px solid var(--border); border-radius: 9px; padding: 3px; gap: 2px; }
    .tab { cursor: pointer; border: none; background: transparent; color: var(--muted); font-size: 12.5px; font-weight: 500; padding: 5px 14px; border-radius: 7px; }
    .tab.active { background: #26262e; color: var(--text); }
    .branch-wrap { display: flex; align-items: center; gap: 8px; }
    .select { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 5px 10px; font-family: var(--mono); font-size: 12px; }
    .panel { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; overflow: hidden; }
    .panel-head { padding: 10px 16px; border-bottom: 1px solid var(--border); background: #101014; display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 12.5px; color: var(--muted); }
    .breadcrumbs { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-family: var(--mono); font-size: 12px; }
    .crumb { cursor: pointer; color: var(--text); }
    .crumb:hover { text-decoration: underline; }
    .list-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 16px; border-bottom: 1px solid rgba(255,255,255,0.05); cursor: pointer; transition: background 0.1s; }
    .list-row:last-child { border-bottom: none; }
    .list-row:hover { background: rgba(255,255,255,0.03); }
    .file-name { display: flex; align-items: center; gap: 9px; font-family: var(--mono); font-size: 12.5px; }
    .file-icon { color: var(--muted); width: 16px; text-align: center; }
    .file-size { font-family: var(--mono); font-size: 11.5px; color: var(--subtle); }
    .commit-main { min-width: 0; flex: 1; }
    .commit-subject { font-weight: 500; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .commit-meta { font-size: 12px; color: var(--muted); margin-top: 2px; }
    .sha-pill { font-family: var(--mono); font-size: 11.5px; padding: 3px 8px; border-radius: 6px; background: #1d1d24; border: 1px solid var(--border); color: #d4d4d8; flex-shrink: 0; }
    .code-view { margin: 0; padding: 14px 16px; font-family: var(--mono); font-size: 12px; line-height: 1.55; overflow-x: auto; background: #0c0c0f; color: #e4e4e7; tab-size: 2; max-height: 70vh; }
    .diff-line { display: block; padding: 0 12px; white-space: pre; }
    .diff-add { background: var(--green-bg); color: #86efac; }
    .diff-del { background: var(--red-bg); color: #fca5a5; }
    .diff-hunk { background: rgba(96,165,250,0.12); color: var(--blue); }
    .diff-file { color: #f4f4f6; font-weight: 600; background: rgba(255,255,255,0.05); margin-top: 8px; padding-top: 4px; padding-bottom: 4px; }
    .stat-list { padding: 10px 16px; border-bottom: 1px solid var(--border); display: flex; flex-direction: column; gap: 4px; background: #0f0f13; }
    .stat-item { display: flex; align-items: center; justify-content: space-between; font-family: var(--mono); font-size: 12px; }
    .add-num { color: var(--green); margin-right: 8px; }
    .del-num { color: var(--red); }
    .guide-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 14px; padding: 16px; }
    .guide-card { background: #0e0e12; border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; }
    .guide-card h3 { margin: 0 0 8px; font-size: 14px; font-weight: 600; }
    .guide-card p { margin: 0 0 10px; font-size: 12.5px; color: var(--muted); }
    .cmd-block { position: relative; background: #070709; border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; font-family: var(--mono); font-size: 11.5px; color: #e4e4e7; white-space: pre-wrap; word-break: break-all; margin: 8px 0 0; }
    .empty { padding: 36px 20px; text-align: center; color: var(--muted); }
    .badge-sm { font-family: var(--mono); font-size: 11px; padding: 2px 7px; border-radius: 99px; background: rgba(16,185,129,0.14); color: #6ee7b7; border: 1px solid rgba(16,185,129,0.28); }
    .modal-mask { position: fixed; inset: 0; background: rgba(0,0,0,0.68); display: none; align-items: center; justify-content: center; z-index: 50; padding: 16px; }
    .modal-mask.open { display: flex; }
    .modal { width: 100%; max-width: 400px; background: var(--surface); border: 1px solid var(--border-strong); border-radius: 14px; padding: 20px; }
    .modal h3 { margin: 0 0 6px; font-size: 16px; }
    .modal .sub { margin: 0 0 16px; font-size: 12.5px; color: var(--muted); }
    .field { margin-bottom: 12px; }
    .field label { display: block; font-size: 12px; color: var(--muted); margin-bottom: 5px; }
    .field input { width: 100%; background: #0b0b0e; border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; font-size: 13px; }
    .field input:focus { outline: none; border-color: rgba(255,255,255,0.34); }
    .modal-err { color: var(--red); font-size: 12px; margin-bottom: 10px; min-height: 16px; }
    .modal-foot { display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin-top: 14px; }
    .toast { position: fixed; bottom: 20px; right: 20px; background: #f4f4f6; color: #09090b; font-size: 12.5px; font-weight: 600; padding: 8px 14px; border-radius: 9px; opacity: 0; transform: translateY(8px); transition: all 0.18s; pointer-events: none; z-index: 60; }
    .toast.show { opacity: 1; transform: translateY(0); }
  </style>
</head>
<body>
  <div class="topbar">
    <div class="topbar-inner">
      <div class="brand">
        <a class="back-link" href="/">← 局域网中心</a>
        <div class="brand-title"><span class="dot"></span>ToolBox 本地 Git 服务</div>
      </div>
      <div class="top-actions" id="authBar"></div>
    </div>
  </div>

  <div class="wrap">
    <div class="repo-bar">
      <div class="repo-pills" id="repoPills"></div>
      <button class="btn btn-sm" id="btnRefresh">刷新仓库</button>
    </div>

    <div class="clone-card" id="cloneCard" style="display:none;">
      <div class="clone-meta">
        <h2><span id="repoTitle"></span><span class="badge-sm" id="repoStats"></span></h2>
        <p id="repoDesc"></p>
      </div>
      <div class="clone-box">
        <code id="cloneCmd"></code>
        <button class="btn btn-primary btn-sm" id="btnCopyClone">复制命令</button>
      </div>
    </div>

    <div class="toolbar" id="toolbar" style="display:none;">
      <div class="tabs">
        <button class="tab active" data-tab="files">代码文件</button>
        <button class="tab" data-tab="commits">提交记录</button>
        <button class="tab" data-tab="guide">同事协作指南</button>
      </div>
      <div class="branch-wrap">
        <span style="font-size:12px;color:var(--muted);">分支</span>
        <select class="select" id="branchSelect"></select>
      </div>
    </div>

    <div id="mainContent"></div>
  </div>

  <!-- Auth Modal -->
  <div class="modal-mask" id="authModal">
    <div class="modal">
      <h3 id="authModalTitle">登录 ToolBox 账号</h3>
      <p class="sub">账号与 ToolBox 插件广场通用，也是 <code>git push</code> 推送代码时使用的用户名和密码。</p>
      <div class="field">
        <label>用户名（3~24 位英文/数字）</label>
        <input id="authUser" autocomplete="username" placeholder="例如 zhangsan" />
      </div>
      <div class="field" id="authDisplayWrap" style="display:none;">
        <label>显示昵称（选填）</label>
        <input id="authDisplay" placeholder="例如 张三" />
      </div>
      <div class="field">
        <label>密码（至少 6 位）</label>
        <input id="authPass" type="password" autocomplete="current-password" placeholder="••••••" />
      </div>
      <div class="modal-err" id="authErr"></div>
      <div class="modal-foot">
        <button class="btn btn-sm" id="btnSwitchAuthMode" style="margin-right:auto;">没有账号？去注册</button>
        <button class="btn btn-sm" id="btnCancelAuth">取消</button>
        <button class="btn btn-primary btn-sm" id="btnSubmitAuth">登录</button>
      </div>
    </div>
  </div>

  <!-- New Repo Modal -->
  <div class="modal-mask" id="newRepoModal">
    <div class="modal">
      <h3>新建裸仓库</h3>
      <p class="sub">将在局域网 Git 服务中创建一个新的空仓库，团队成员均可克隆和推送。</p>
      <div class="field">
        <label>仓库名称</label>
        <input id="newRepoName" placeholder="例如 my-plugin 或 team-scripts" />
      </div>
      <div class="field">
        <label>简介（选填）</label>
        <input id="newRepoDesc" placeholder="简单描述这个仓库的用途" />
      </div>
      <div class="modal-err" id="newRepoErr"></div>
      <div class="modal-foot">
        <button class="btn btn-sm" id="btnCancelRepo">取消</button>
        <button class="btn btn-primary btn-sm" id="btnSubmitRepo">创建仓库</button>
      </div>
    </div>
  </div>

  <div class="toast" id="toast"></div>

  <script>
    const BASE_URL = ${JSON.stringify(baseUrl)};
    const state = {
      token: localStorage.getItem('tb_hub_token') || '',
      user: null,
      authMode: 'login',
      repos: [],
      activeRepo: new URLSearchParams(location.search).get('repo') || '',
      detail: null,
      activeTab: 'files',
      currentPath: '',
      treeItems: [],
      blobView: null,
      commitView: null
    };

    const $ = (id) => document.getElementById(id);

    function esc(s) {
      return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function toast(msg) {
      const el = $('toast');
      el.textContent = msg;
      el.classList.add('show');
      clearTimeout(toast._t);
      toast._t = setTimeout(() => el.classList.remove('show'), 2000);
    }

    async function copyText(text) {
      try {
        await navigator.clipboard.writeText(text);
        toast('已复制到剪贴板');
      } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        toast('已复制到剪贴板');
      }
    }

    function fmtSize(bytes) {
      if (bytes == null) return '';
      if (bytes < 1024) return bytes + ' B';
      if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
      return (bytes / 1024 / 1024).toFixed(2) + ' MB';
    }

    function fmtTime(iso) {
      if (!iso) return '';
      try {
        const d = new Date(iso);
        return d.toLocaleString('zh-CN', { hour12: false });
      } catch {
        return iso;
      }
    }

    async function apiFetch(url, opts = {}) {
      const headers = { ...(opts.headers || {}) };
      if (state.token) headers['Authorization'] = 'Bearer ' + state.token;
      const res = await fetch(url, { ...opts, headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || ('请求失败: HTTP ' + res.status));
      return data;
    }

    async function loadMe() {
      if (!state.token) {
        state.user = null;
        renderAuthBar();
        return;
      }
      try {
        const data = await apiFetch('/api/auth/me');
        state.user = data.user;
      } catch {
        state.token = '';
        state.user = null;
        localStorage.removeItem('tb_hub_token');
      }
      renderAuthBar();
    }

    function renderAuthBar() {
      const bar = $('authBar');
      if (state.user) {
        bar.innerHTML =
          '<span style="font-size:12.5px;color:var(--muted);">已登录 <strong style="color:var(--text);">' + esc(state.user.displayName) + '</strong> (@' + esc(state.user.username) + ')</span>' +
          '<button class="btn btn-primary btn-sm" id="btnOpenNewRepo">+ 新建仓库</button>' +
          '<button class="btn btn-sm" id="btnLogout">退出</button>';
        $('btnOpenNewRepo').onclick = () => {
          $('newRepoName').value = '';
          $('newRepoDesc').value = '';
          $('newRepoErr').textContent = '';
          $('newRepoModal').classList.add('open');
        };
        $('btnLogout').onclick = async () => {
          try { await apiFetch('/api/auth/logout', { method: 'POST' }); } catch {}
          state.token = '';
          state.user = null;
          localStorage.removeItem('tb_hub_token');
          renderAuthBar();
          toast('已退出登录');
        };
      } else {
        bar.innerHTML =
          '<button class="btn btn-sm" id="btnOpenLogin">登录</button>' +
          '<button class="btn btn-primary btn-sm" id="btnOpenRegister">注册推送账号</button>';
        $('btnOpenLogin').onclick = () => openAuthModal('login');
        $('btnOpenRegister').onclick = () => openAuthModal('register');
      }
    }

    function openAuthModal(mode) {
      state.authMode = mode;
      $('authModalTitle').textContent = mode === 'register' ? '注册 ToolBox 协作账号' : '登录 ToolBox 账号';
      $('authDisplayWrap').style.display = mode === 'register' ? 'block' : 'none';
      $('btnSubmitAuth').textContent = mode === 'register' ? '注册并登录' : '登录';
      $('btnSwitchAuthMode').textContent = mode === 'register' ? '已有账号？去登录' : '没有账号？去注册';
      $('authErr').textContent = '';
      $('authModal').classList.add('open');
      $('authUser').focus();
    }

    async function loadRepos() {
      try {
        const data = await apiFetch('/api/git/repos');
        state.repos = data.repos || [];
        if (!state.activeRepo || !state.repos.some((r) => r.name === state.activeRepo)) {
          state.activeRepo = state.repos[0]?.name || '';
        }
        renderRepoPills();
        if (state.activeRepo) {
          await loadRepoDetail(state.activeRepo);
        } else {
          $('cloneCard').style.display = 'none';
          $('toolbar').style.display = 'none';
          $('mainContent').innerHTML = '<div class="panel"><div class="empty">暂无 Git 仓库，登录后可点击右上角「+ 新建仓库」。</div></div>';
        }
      } catch (err) {
        $('mainContent').innerHTML = '<div class="panel"><div class="empty">加载仓库列表失败：' + esc(err.message) + '</div></div>';
      }
    }

    function renderRepoPills() {
      const box = $('repoPills');
      box.innerHTML = state.repos.map((r) =>
        '<button class="repo-pill' + (r.name === state.activeRepo ? ' active' : '') + '" data-repo="' + esc(r.name) + '">' +
        esc(r.name) + '.git' +
        '</button>'
      ).join('');
      box.querySelectorAll('.repo-pill').forEach((btn) => {
        btn.onclick = () => {
          state.activeRepo = btn.dataset.repo;
          state.currentPath = '';
          state.blobView = null;
          state.commitView = null;
          const nextUrl = new URL(location.href);
          nextUrl.searchParams.set('repo', state.activeRepo);
          history.replaceState(null, '', nextUrl);
          renderRepoPills();
          loadRepoDetail(state.activeRepo);
        };
      });
    }

    async function loadRepoDetail(name, branch = '') {
      const q = branch ? '?branch=' + encodeURIComponent(branch) : '';
      const data = await apiFetch('/api/git/repos/' + encodeURIComponent(name) + q);
      state.detail = data;
      state.currentPath = '';
      state.treeItems = data.tree || [];
      state.blobView = null;
      state.commitView = null;

      $('cloneCard').style.display = 'flex';
      $('toolbar').style.display = 'flex';
      $('repoTitle').textContent = data.name + '.git';
      $('repoStats').textContent = data.empty ? '空仓库' : (data.branchCount + ' 分支 · ' + data.commitCount + ' 提交 · ' + fmtSize(data.sizeBytes));
      $('repoDesc').textContent = data.description || '局域网 Git 协作仓库（克隆免密，推送需 ToolBox 账号验证）';
      const cloneCmd = 'git clone ' + BASE_URL + data.clonePath;
      $('cloneCmd').textContent = cloneCmd;
      $('btnCopyClone').onclick = () => copyText(cloneCmd);

      const sel = $('branchSelect');
      if (data.branches.length > 0) {
        sel.disabled = false;
        sel.innerHTML = data.branches.map((b) =>
          '<option value="' + esc(b.name) + '"' + (b.name === data.activeBranch ? ' selected' : '') + '>' + esc(b.name) + '</option>'
        ).join('');
      } else {
        sel.disabled = true;
        sel.innerHTML = '<option>main (空)</option>';
      }

      renderMain();
    }

    async function openTreePath(subpath) {
      if (!state.detail) return;
      state.blobView = null;
      state.currentPath = subpath;
      const data = await apiFetch(
        '/api/git/repos/' + encodeURIComponent(state.detail.name) +
        '/tree?ref=' + encodeURIComponent(state.detail.activeBranch) +
        '&path=' + encodeURIComponent(subpath)
      );
      state.treeItems = data.items || [];
      renderMain();
    }

    async function openBlob(filePath) {
      if (!state.detail) return;
      const data = await apiFetch(
        '/api/git/repos/' + encodeURIComponent(state.detail.name) +
        '/blob?ref=' + encodeURIComponent(state.detail.activeBranch) +
        '&path=' + encodeURIComponent(filePath)
      );
      state.blobView = data;
      renderMain();
    }

    async function openCommit(sha) {
      if (!state.detail) return;
      const data = await apiFetch(
        '/api/git/repos/' + encodeURIComponent(state.detail.name) +
        '/commit/' + encodeURIComponent(sha)
      );
      state.commitView = data;
      renderMain();
    }

    function renderDiffHtml(diffText) {
      if (!diffText) return '<div class="empty">无文本差异内容</div>';
      return '<pre class="code-view">' + diffText.split('\\n').map((line) => {
        let cls = 'diff-line';
        if (line.startsWith('diff --git ')) cls += ' diff-file';
        else if (line.startsWith('@@')) cls += ' diff-hunk';
        else if (line.startsWith('+') && !line.startsWith('+++')) cls += ' diff-add';
        else if (line.startsWith('-') && !line.startsWith('---')) cls += ' diff-del';
        return '<span class="' + cls + '">' + esc(line) + '</span>';
      }).join('') + '</pre>';
    }

    function renderMain() {
      const box = $('mainContent');
      const d = state.detail;
      if (!d) return;

      document.querySelectorAll('.tab').forEach((t) => {
        t.classList.toggle('active', t.dataset.tab === state.activeTab);
      });

      if (state.activeTab === 'guide') {
        const cloneUrl = BASE_URL + d.clonePath;
        const userHint = state.user ? state.user.username : '<你的用户名>';
        box.innerHTML =
          '<div class="panel">' +
          '<div class="panel-head"><span>团队协作快速上手（拉取免密，推送验证 ToolBox 账号）</span></div>' +
          '<div class="guide-grid">' +
          '<div class="guide-card">' +
          '<h3>1. 注册推送账号</h3>' +
          '<p>点击页面右上角「注册推送账号」（或直接在 ToolBox 客户端插件广场注册），记住你的用户名与密码。首次 <code>git push</code> 时 Git 会弹出登录框，输入一次后 Windows 会自动记住凭据。</p>' +
          '</div>' +
          '<div class="guide-card">' +
          '<h3>2. 同事首次拉取并运行</h3>' +
          '<p>克隆本仓库并安装依赖即可启动本地开发：</p>' +
          '<pre class="cmd-block">git clone ' + esc(cloneUrl) + '\\ncd ' + esc(d.name) + '\\npnpm install\\npnpm dev</pre>' +
          '</div>' +
          '<div class="guide-card">' +
          '<h3>3. 分支开发与推送代码</h3>' +
          '<p>建议每位同事在自己的功能分支上开发，避免直接覆盖 <code>main</code>：</p>' +
          '<pre class="cmd-block">git checkout -b feat/' + esc(userHint) + '-my-feature\\n# 修改代码后提交\\ngit add .\\ngit commit -m "feat: 新增某某功能"\\ngit push -u origin feat/' + esc(userHint) + '-my-feature</pre>' +
          '</div>' +
          '<div class="guide-card">' +
          '<h3>4. 已有本地仓库关联 &amp; 代理排错</h3>' +
          '<p>绑定远端地址即可同步；如果本机开了科学上网全局 <code>http.proxy</code> 导致克隆报 <code>503</code>，只需为本局域网地址单独关闭代理（不影响 GitHub）：</p>' +
          '<pre class="cmd-block">git config --global http.' + esc(BASE_URL) + '.proxy ""\\ngit remote add origin ' + esc(cloneUrl) + '\\ngit push -u origin main</pre>' +
          '</div>' +
          '</div></div>';
        return;
      }

      if (d.empty) {
        const cloneUrl = BASE_URL + d.clonePath;
        box.innerHTML =
          '<div class="panel"><div class="empty">' +
          '<p style="margin-top:0;color:var(--text);font-weight:600;">这是一个空仓库</p>' +
          '<p>在本地项目目录执行以下命令完成首次推送：</p>' +
          '<pre class="cmd-block" style="max-width:540px;margin:12px auto;text-align:left;">git init -b main\\ngit add .\\ngit commit -m "init"\\ngit remote add origin ' + esc(cloneUrl) + '\\ngit push -u origin main</pre>' +
          '</div></div>';
        return;
      }

      if (state.activeTab === 'files') {
        const parts = (state.blobView ? state.blobView.path : state.currentPath).split('/').filter(Boolean);
        let acc = '';
        const crumbs = ['<span class="crumb" data-path="">' + esc(d.name) + '</span>'];
        parts.forEach((p, idx) => {
          acc = acc ? acc + '/' + p : p;
          const isLastBlob = state.blobView && idx === parts.length - 1;
          crumbs.push('<span style="color:var(--subtle);">/</span>');
          if (isLastBlob) {
            crumbs.push('<span style="color:var(--muted);">' + esc(p) + '</span>');
          } else {
            crumbs.push('<span class="crumb" data-path="' + esc(acc) + '">' + esc(p) + '</span>');
          }
        });

        if (state.blobView) {
          const b = state.blobView;
          let bodyHtml = '';
          if (b.binary) {
            bodyHtml = '<div class="empty">二进制文件（' + fmtSize(b.sizeBytes) + '），不支持网页文本预览。</div>';
          } else if (b.truncated) {
            bodyHtml = '<div class="empty">文件较大（' + fmtSize(b.sizeBytes) + '），超过 512 KB 网页预览上限。</div>';
          } else {
            bodyHtml = '<pre class="code-view">' + esc(b.content) + '</pre>';
          }
          box.innerHTML =
            '<div class="panel">' +
            '<div class="panel-head"><div class="breadcrumbs">' + crumbs.join('') + '</div><span>' + fmtSize(b.sizeBytes) + '</span></div>' +
            bodyHtml +
            '</div>';
        } else {
          let rowsHtml = '';
          if (state.currentPath) {
            const parent = state.currentPath.split('/').slice(0, -1).join('/');
            rowsHtml += '<div class="list-row" data-dir="' + esc(parent) + '"><div class="file-name"><span class="file-icon">↩</span><span>..</span></div><span class="file-size"></span></div>';
          }
          rowsHtml += state.treeItems.map((item) => {
            const isDir = item.type === 'tree';
            return (
              '<div class="list-row" data-' + (isDir ? 'dir' : 'file') + '="' + esc(item.path) + '">' +
              '<div class="file-name"><span class="file-icon">' + (isDir ? '📁' : '📄') + '</span><span>' + esc(item.name) + (isDir ? '/' : '') + '</span></div>' +
              '<span class="file-size">' + (isDir ? '' : fmtSize(item.sizeBytes)) + '</span>' +
              '</div>'
            );
          }).join('');

          const latest = d.latestCommit
            ? '<span style="font-family:var(--mono);font-size:11.5px;">' + esc(d.latestCommit.shortSha) + ' · ' + esc(d.latestCommit.author) + ': ' + esc(d.latestCommit.subject) + '</span>'
            : '';

          box.innerHTML =
            '<div class="panel">' +
            '<div class="panel-head"><div class="breadcrumbs">' + crumbs.join('') + '</div>' + latest + '</div>' +
            (rowsHtml || '<div class="empty">目录为空</div>') +
            '</div>';
        }

        box.querySelectorAll('.crumb').forEach((el) => {
          el.onclick = () => openTreePath(el.dataset.path);
        });
        box.querySelectorAll('[data-dir]').forEach((el) => {
          el.onclick = () => openTreePath(el.dataset.dir);
        });
        box.querySelectorAll('[data-file]').forEach((el) => {
          el.onclick = () => openBlob(el.dataset.file);
        });
        return;
      }

      if (state.activeTab === 'commits') {
        if (state.commitView) {
          const c = state.commitView;
          const statsHtml = c.files.map((f) =>
            '<div class="stat-item"><span>' + esc(f.path) + '</span><span>' +
            (f.binary ? '<span style="color:var(--muted);">binary</span>' : '<span class="add-num">+' + f.additions + '</span><span class="del-num">-' + f.deletions + '</span>') +
            '</span></div>'
          ).join('');
          box.innerHTML =
            '<div class="panel">' +
            '<div class="panel-head">' +
            '<div><strong style="color:var(--text);">' + esc(c.message.split('\\n')[0]) + '</strong> · ' + esc(c.author) + ' · ' + esc(fmtTime(c.date)) + '</div>' +
            '<button class="btn btn-sm" id="btnBackCommits">← 返回提交列表</button>' +
            '</div>' +
            (statsHtml ? '<div class="stat-list">' + statsHtml + '</div>' : '') +
            renderDiffHtml(c.diff) +
            '</div>';
          $('btnBackCommits').onclick = () => {
            state.commitView = null;
            renderMain();
          };
          return;
        }

        const rows = d.commits.map((c) =>
          '<div class="list-row" data-sha="' + esc(c.sha) + '">' +
          '<div class="commit-main">' +
          '<div class="commit-subject">' + esc(c.subject) + '</div>' +
          '<div class="commit-meta">' + esc(c.author) + ' 提交于 ' + esc(fmtTime(c.date)) + '</div>' +
          '</div>' +
          '<span class="sha-pill">' + esc(c.shortSha) + '</span>' +
          '</div>'
        ).join('');

        box.innerHTML =
          '<div class="panel">' +
          '<div class="panel-head"><span>分支 <code>' + esc(d.activeBranch) + '</code> 最近 ' + d.commits.length + ' 条提交（点击查看 Diff）</span></div>' +
          (rows || '<div class="empty">暂无提交记录</div>') +
          '</div>';

        box.querySelectorAll('[data-sha]').forEach((el) => {
          el.onclick = () => openCommit(el.dataset.sha);
        });
      }
    }

    // Bind static events
    document.querySelectorAll('.tab').forEach((t) => {
      t.onclick = () => {
        state.activeTab = t.dataset.tab;
        state.commitView = null;
        renderMain();
      };
    });

    $('branchSelect').onchange = (e) => {
      if (state.activeRepo) loadRepoDetail(state.activeRepo, e.target.value);
    };
    $('btnRefresh').onclick = () => loadRepos();

    $('btnSwitchAuthMode').onclick = () => openAuthModal(state.authMode === 'login' ? 'register' : 'login');
    $('btnCancelAuth').onclick = () => $('authModal').classList.remove('open');
    $('btnSubmitAuth').onclick = async () => {
      $('authErr').textContent = '';
      const username = $('authUser').value.trim();
      const password = $('authPass').value;
      const displayName = $('authDisplay').value.trim();
      try {
        const endpoint = state.authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
        const data = await apiFetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password, displayName })
        });
        state.token = data.token;
        state.user = data.user;
        localStorage.setItem('tb_hub_token', data.token);
        $('authModal').classList.remove('open');
        $('authPass').value = '';
        renderAuthBar();
        if (state.activeTab === 'guide') renderMain();
        toast(state.authMode === 'register' ? '注册成功，现在可用此账号 git push' : '登录成功');
      } catch (err) {
        $('authErr').textContent = err.message;
      }
    };

    $('btnCancelRepo').onclick = () => $('newRepoModal').classList.remove('open');
    $('btnSubmitRepo').onclick = async () => {
      $('newRepoErr').textContent = '';
      const name = $('newRepoName').value.trim();
      const description = $('newRepoDesc').value.trim();
      try {
        const data = await apiFetch('/api/git/repos', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, description })
        });
        $('newRepoModal').classList.remove('open');
        state.activeRepo = data.repo.name;
        await loadRepos();
        toast('仓库 ' + data.repo.name + '.git 已创建');
      } catch (err) {
        $('newRepoErr').textContent = err.message;
      }
    };

    loadMe();
    loadRepos();
  </script>
</body>
</html>`
  }

  ensureDefaultRepo()

  return {
    reposDir,
    available,
    backendPath,
    ensureDefaultRepo,
    listRepos,
    createBareRepo,
    getRepoDetail,
    getRepoTree,
    getRepoBlob,
    getCommitDetail,
    handleSmartHttp,
    renderGitBrowserHtml
  }
}
