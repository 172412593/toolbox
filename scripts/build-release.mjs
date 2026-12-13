import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const mode = process.argv[2] || 'dir'
const rawPassArgs = process.argv.slice(3)
const withPatch = rawPassArgs.includes('--with-patch')
const passArgs = rawPassArgs.filter((a) => a !== '--with-patch')
const isMacMode = mode === 'mac' || mode.startsWith('mac-')

if (isMacMode && passArgs.includes('--no-uv')) {
  throw new Error('macOS 安装包必须包含 uv，不支持 --no-uv')
}

const env = {
  ...process.env,
  ELECTRON_MIRROR: process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/',
  ELECTRON_BUILDER_BINARIES_MIRROR:
    process.env.ELECTRON_BUILDER_BINARIES_MIRROR ||
    'https://npmmirror.com/mirrors/electron-builder-binaries/',
  CSC_IDENTITY_AUTO_DISCOVERY: 'false',
  ...(isMacMode && passArgs.includes('--no-pnpm') ? { TOOLBOX_MAC_SKIP_PNPM: '1' } : {})
}

function run(cmd, args) {
  console.log(`\n▶ ${cmd} ${args.join(' ')}`)
  const res = spawnSync(cmd, args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env
  })
  if (res.status !== 0) {
    process.exit(res.status ?? 1)
  }
}

function localBin(name) {
  const ext = process.platform === 'win32' ? '.cmd' : ''
  const candidate = path.resolve('node_modules', '.bin', `${name}${ext}`)
  return existsSync(candidate) ? candidate : name
}

// macOS resources are prepared by electron-builder's beforePack hook for each target architecture.
if (!isMacMode) run('node', ['scripts/prepare-binaries.mjs', ...passArgs])
run(localBin('electron-vite'), ['build'])

// Guard against Windows EBUSY lock on dist/win-unpacked (e.g. open Explorer tab)
let stagingOutDir = null
const unpackedDir = path.resolve('dist', isMacMode ? `mac-${process.arch}` : 'win-unpacked')
if (existsSync(unpackedDir)) {
  try {
    rmSync(unpackedDir, { recursive: true, force: true })
  } catch {
    stagingOutDir = `dist-staging-${Date.now()}`
    console.warn(
      `[build-release] 检测到 ${unpackedDir} 目录被系统占用，已自动切换至临时目录 ${stagingOutDir} 打包并同步成品至 dist/`
    )
  }
}

let builderArgs
if (isMacMode) {
  builderArgs = ['--mac']
  if (mode === 'mac-dir') {
    builderArgs.push('--dir')
  } else if (mode === 'mac-dmg') {
    builderArgs.push('dmg')
  } else if (mode === 'mac-zip') {
    builderArgs.push('zip')
  } else {
    builderArgs.push('dmg', 'zip')
  }
  builderArgs.push(`--${process.arch}`)
} else {
  builderArgs = ['--win']
  if (mode === 'dir') {
    builderArgs.push('--dir')
  } else if (mode === 'portable') {
    builderArgs.push('portable')
  } else if (mode === 'nsis') {
    builderArgs.push('nsis')
  }
}

if (stagingOutDir) {
  builderArgs.push(`--config.directories.output=${stagingOutDir}`)
}

run(localBin('electron-builder'), builderArgs)

if (stagingOutDir) {
  const stagePath = path.resolve(stagingOutDir)
  const distPath = path.resolve('dist')
  mkdirSync(distPath, { recursive: true })
  for (const name of readdirSync(stagePath)) {
    if (
      name.endsWith('.exe') ||
      name.endsWith('.dmg') ||
      name.endsWith('.zip') ||
      name.endsWith('.blockmap')
    ) {
      copyFileSync(path.join(stagePath, name), path.join(distPath, name))
      console.log(`[build-release] 已同步成品至 dist/${name}`)
    }
  }
  try {
    rmSync(stagePath, { recursive: true, force: true })
  } catch {
    // Keep staging dir if locked
  }
}

if (isMacMode && mode !== 'mac-dir') {
  const rootPkg = JSON.parse(readFileSync(path.resolve('package.json'), 'utf-8'))
  const version = String(rootPkg.version || '0.0.0').trim()
  const distDir = path.resolve('dist')
  mkdirSync(distDir, { recursive: true })
  const requiredBins = ['ffmpeg', 'ffprobe', 'uv']
  writeFileSync(
    path.join(distDir, 'full-release-meta-mac.json'),
    JSON.stringify({ minFullVersion: version, requiredBins, updatedAt: new Date().toISOString() }, null, 2),
    'utf-8'
  )
  console.log(`[build-release] 已写入 macOS 全量更新基线: v${version}, requiredBins=[${requiredBins.join(', ')}]`)
}

if (mode === 'all' || mode === 'nsis' || mode === 'portable') {
  const rootPkg = JSON.parse(readFileSync(path.resolve('package.json'), 'utf-8'))
  const version = String(rootPkg.version || '0.0.0').trim()
  const distDir = path.resolve('dist')
  mkdirSync(distDir, { recursive: true })

  // Record full-release baseline metadata so future Patch.zip releases still force
  // older clients missing new native binaries (e.g. pnpm.exe) to take this full update first.
  const binDir = path.resolve('resources', 'bin')
  const requiredBins = []
  for (const name of ['ffmpeg', 'ffprobe', 'uv', 'pnpm']) {
    const exeName = process.platform === 'win32' ? `${name}.exe` : name
    if (existsSync(path.join(binDir, exeName))) {
      requiredBins.push(name)
    }
  }
  const metaPath = path.join(distDir, 'full-release-meta.json')
  writeFileSync(
    metaPath,
    JSON.stringify(
      {
        minFullVersion: version,
        requiredBins,
        updatedAt: new Date().toISOString()
      },
      null,
      2
    ),
    'utf-8'
  )
  console.log(
    `[build-release] 已写入全量更新基线: minFullVersion=v${version}, requiredBins=[${requiredBins.join(', ')}]`
  )

  if (withPatch) {
    run('node', ['scripts/build-patch.mjs', '--skip-build'])
  } else {
    // Full releases omit Patch.zip by default so ALL existing clients automatically trigger
    // in-app silent full installer upgrade (Setup / Portable) without manual browser downloads.
    for (const stale of [`ToolBox-${version}-Patch.zip`, `ToolBox-${version}-Patch.json`]) {
      const p = path.join(distDir, stale)
      if (existsSync(p)) {
        try {
          rmSync(p, { force: true })
        } catch {
          // ignore
        }
      }
    }
    console.log(
      `[build-release] 本次为全量发版（未生成 Patch.zip），所有旧版客户端将直接在应用内触发全量静默更新`
    )
  }
}
