import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

if (process.env.ELECTRON_EXEC_PATH) {
  process.exit(0)
}

function readMirrorFromNpmrc() {
  const npmrcPath = path.resolve(__dirname, '..', '.npmrc')
  if (!existsSync(npmrcPath)) return null
  try {
    const content = readFileSync(npmrcPath, 'utf-8')
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#') || line.startsWith(';')) continue
      const match = line.match(/^electron_mirror\s*=\s*(.+)$/i)
      if (match) {
        return match[1].trim().replace(/^["']|["']$/g, '')
      }
    }
  } catch {
    // ignore
  }
  return null
}

let electronPkgPath
try {
  electronPkgPath = require.resolve('electron/package.json')
} catch {
  // Production install without devDependencies
  process.exit(0)
}

const electronDir = path.dirname(electronPkgPath)
const { version } = JSON.parse(readFileSync(electronPkgPath, 'utf-8'))
const pathFile = path.join(electronDir, 'path.txt')
const versionFile = path.join(electronDir, 'dist', 'version')

function isElectronReady() {
  try {
    const installedVersion = readFileSync(versionFile, 'utf-8').trim().replace(/^v/, '')
    if (installedVersion !== version) return false
    const execRelPath = readFileSync(pathFile, 'utf-8').trim()
    if (!execRelPath) return false
    const execPath = process.env.ELECTRON_OVERRIDE_DIST_PATH
      ? path.join(process.env.ELECTRON_OVERRIDE_DIST_PATH, execRelPath)
      : path.join(electronDir, 'dist', execRelPath)
    return existsSync(execPath)
  } catch {
    return false
  }
}

if (isElectronReady()) {
  process.exit(0)
}

const env = { ...process.env }
if (!env.ELECTRON_MIRROR && !env.npm_config_electron_mirror) {
  const mirror = readMirrorFromNpmrc()
  if (mirror) {
    env.ELECTRON_MIRROR = mirror
  }
}

console.log(`[ensure-electron] Electron v${version} 二进制未就绪，正在安装...`)
const installScript = path.join(electronDir, 'install.js')
const res = spawnSync(process.execPath, [installScript], {
  stdio: 'inherit',
  env
})

if (res.status !== 0) {
  process.exit(res.status ?? 1)
}
