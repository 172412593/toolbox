import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import path from 'node:path'

const mode = process.argv[2] || 'dir'
const passArgs = process.argv.slice(3)

const env = {
  ...process.env,
  ELECTRON_MIRROR: process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/',
  ELECTRON_BUILDER_BINARIES_MIRROR:
    process.env.ELECTRON_BUILDER_BINARIES_MIRROR ||
    'https://npmmirror.com/mirrors/electron-builder-binaries/',
  CSC_IDENTITY_AUTO_DISCOVERY: 'false'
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

run('node', ['scripts/prepare-binaries.mjs', ...passArgs])
run('pnpm', ['run', 'build'])

// Guard against Windows EBUSY lock on dist/win-unpacked (e.g. open Explorer tab)
let stagingOutDir = null
const unpackedDir = path.resolve('dist', 'win-unpacked')
if (existsSync(unpackedDir)) {
  try {
    rmSync(unpackedDir, { recursive: true, force: true })
  } catch {
    stagingOutDir = `dist-staging-${Date.now()}`
    console.warn(
      `[build-release] 检测到 dist/win-unpacked 目录被系统占用，已自动切换至临时目录 ${stagingOutDir} 打包并同步成品至 dist/`
    )
  }
}

let builderArgs = ['exec', 'electron-builder', '--win']
if (mode === 'dir') {
  builderArgs.push('--dir')
} else if (mode === 'portable') {
  builderArgs.push('portable')
} else if (mode === 'nsis') {
  builderArgs.push('nsis')
}

if (stagingOutDir) {
  builderArgs.push(`--config.directories.output=${stagingOutDir}`)
}

run('pnpm', builderArgs)

if (stagingOutDir) {
  const stagePath = path.resolve(stagingOutDir)
  const distPath = path.resolve('dist')
  mkdirSync(distPath, { recursive: true })
  for (const name of readdirSync(stagePath)) {
    if (name.endsWith('.exe') || name.endsWith('.blockmap')) {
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

if (mode === 'all' || mode === 'nsis') {
  run('node', ['scripts/build-patch.mjs', '--skip-build'])
}
