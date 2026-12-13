import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync, closeSync, copyFileSync, existsSync,
  mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, statSync
} from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { checkMacBinary } = require('./mac-binary-check.cjs')
const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const archIndex = args.indexOf('--arch')
const arch = archIndex < 0 ? process.arch : args[archIndex + 1]
const skipPnpm = args.includes('--no-pnpm')

if (process.platform !== 'darwin') throw new Error('macOS 二进制资源必须在 macOS 上准备')
if (!['arm64', 'x64'].includes(arch)) throw new Error(`不支持的 macOS 架构: ${arch}`)
if (args.includes('--no-uv')) throw new Error('macOS 安装包必须包含 uv，不支持 --no-uv')

// Pinned standalone FFmpeg builds and the official uv release. Both cache and
// downloads are checked so a stale binary from another build cannot be reused.
const ffmpegBase = {
  arm64: 'https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1',
  x64: 'https://ffmpeg.martin-riedl.de/download/macos/amd64/1795212433_9.1'
}
const uvBase = 'https://github.com/astral-sh/uv/releases/download/0.10.5'
const assets = {
  arm64: {
    ffmpeg: ['1f66e9a690a7f1c9e60b012379f8869c11818d1797f45b21dbb2f2564ba61ae1', 'bc18dd239c4e699e080f0d92d3707004a160da54e12f8d4946e4145080143d40'],
    ffprobe: ['6ef2df5f575042923a28537ab37adf936f28bf3e7b85de23a1447ed447ec1dbd', '9f0f5582b5d59c26279309b71fa8d7e2cec23910a2dfb0212e6724f2e18a521d'],
    uv: ['796c2d264c6aba3e1179249438a9fa2fe64140748f0e5b6681e38218ab6238f1', '1265031b066f96313ab5756c6c7fadb36f4724b0d3ede73ecd8db0d53aab242e', 'aarch64']
  },
  x64: {
    ffmpeg: ['35b3d82cccc2c1d644d49d15f5e57eb913a08ef68f798042c90eecec62c51f1e', '1d6e304464619a50c36dfc9a6a2f08bc124cef7f7901fa66158b9d5df1da9be2'],
    ffprobe: ['41ca7b7cba7992e33f1da3f1bf54db8ec103a4d387b1bfac3162062e8b1074ad', '08628babfba2b69c83f5071586d75207feb698594304e4bee0c5c134a258f1d1'],
    uv: ['84c4ce2902e2e840a54a75360b00f06ceffc6c26894bc5e73151a2c55d5fd043', '5de7c342c9586125e9527356cd5a8889581094a91579b6ff85e20734de41cd51', 'x86_64']
  }
}

const binDir = path.join(projectDir, 'resources', 'bin', `mac-${arch}`)
mkdirSync(binDir, { recursive: true })
const tempDir = mkdtempSync(path.join(os.tmpdir(), 'toolbox-mac-bins-'))

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function cachedBinaryIsValid(file, hash) {
  try {
    if (sha256(file) !== hash) return false
    chmodSync(file, 0o755)
    checkMacBinary(file, arch)
    return true
  } catch {
    return false
  }
}

async function stageRequired(name) {
  const [archiveHash, binaryHash, uvArch] = assets[arch][name]
  const dest = path.join(binDir, name)
  if (cachedBinaryIsValid(dest, binaryHash)) {
    console.log(`[prepare-bins] 已就绪 ${name} (${arch})`)
    return
  }

  const asset = name === 'uv' ? `uv-${uvArch}-apple-darwin.tar.gz` : `${name}.zip`
  const url = `${name === 'uv' ? uvBase : ffmpegBase[arch]}/${asset}`
  const archive = path.join(tempDir, asset)
  const extracted = path.join(tempDir, name)
  console.log(`[prepare-bins] 下载 ${name} (${arch}): ${url}`)
  execFileSync('curl', ['--fail', '--location', '--silent', '--show-error', '--retry', '2', '--connect-timeout', '20', '--max-time', '300', '--output', archive, url], { stdio: 'inherit' })
  if (sha256(archive) !== archiveHash) throw new Error(`${asset} 下载校验失败 (SHA-256)`)

  const fd = openSync(extracted, 'w')
  try {
    if (name === 'uv') {
      execFileSync('tar', ['-xOzf', archive, `uv-${uvArch}-apple-darwin/uv`], { stdio: ['ignore', fd, 'inherit'] })
    } else {
      execFileSync('unzip', ['-p', archive, name], { stdio: ['ignore', fd, 'inherit'] })
    }
  } finally {
    closeSync(fd)
  }
  if (sha256(extracted) !== binaryHash) throw new Error(`${name} 解压校验失败 (SHA-256)`)
  chmodSync(extracted, 0o755)
  checkMacBinary(extracted, arch)
  // Rename within the destination filesystem so an interrupted download never
  // replaces a usable cached binary with a partial file.
  const staged = `${dest}.tmp-${process.pid}`
  try {
    copyFileSync(extracted, staged)
    chmodSync(staged, 0o755)
    renameSync(staged, dest)
  } finally {
    rmSync(staged, { force: true })
  }
  console.log(`[prepare-bins] 已内置 ${name} (${arch}, ${(statSync(dest).size / 1024 / 1024).toFixed(1)} MB)`)
}

function stageOptionalPnpm() {
  const dest = path.join(binDir, 'pnpm')
  if (skipPnpm) {
    rmSync(dest, { force: true })
    return
  }
  let onPath = ''
  try {
    onPath = execFileSync('which', ['pnpm'], { encoding: 'utf-8' }).trim().split(/\r?\n/)[0]
  } catch {
    // Optional: pnpm may not be installed on the build machine.
  }
  for (const candidate of [path.join(projectDir, 'resources', 'bin', 'pnpm'), onPath, dest]) {
    if (!candidate || !existsSync(candidate)) continue
    try {
      if (statSync(candidate).size < 10 * 1024 * 1024) continue
      checkMacBinary(candidate, arch)
      if (candidate !== dest) copyFileSync(candidate, dest)
      chmodSync(dest, 0o755)
      console.log(`[prepare-bins] 已内置独立版 pnpm (${arch})`)
      return
    } catch {
      // Ignore scripts, incompatible architectures, and binaries with external libraries.
    }
  }
  rmSync(dest, { force: true })
  console.warn(`[prepare-bins] 未找到 ${arch} 独立版 pnpm，运行时将回退到系统包管理器`)
}

try {
  for (const name of ['ffmpeg', 'ffprobe', 'uv']) await stageRequired(name)
  stageOptionalPnpm()
  console.log(`[prepare-bins] macOS ${arch} 运行时准备完成: ${binDir}`)
} finally {
  rmSync(tempDir, { recursive: true, force: true })
}
