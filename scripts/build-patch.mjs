import { zipSync } from 'fflate'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { builtinModules, createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const BUILTINS = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`), 'electron'])
const IGNORED_PLUGIN_NAMES = new Set(['__pycache__', '.venv', 'venv', 'node_modules', '.DS_Store', '.git'])

function loadAsarModule() {
  try {
    return require('@electron/asar')
  } catch {
    // Fallback for strict pnpm layout where @electron/asar is nested under .pnpm
    const pnpmDir = path.resolve('node_modules', '.pnpm')
    if (existsSync(pnpmDir)) {
      const hit = readdirSync(pnpmDir).find((d) => d.startsWith('@electron+asar@'))
      if (hit) {
        return require(path.join(pnpmDir, hit, 'node_modules', '@electron', 'asar'))
      }
    }
    throw new Error('找不到 @electron/asar，请先执行 pnpm install')
  }
}

function resolveElectronVersion() {
  try {
    const pkgPath = require.resolve('electron/package.json')
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'))
    return String(pkg.version || '0.0.0')
  } catch {
    const rootPkg = JSON.parse(readFileSync(path.resolve('package.json'), 'utf-8'))
    const raw = String(rootPkg.devDependencies?.electron || '0.0.0').replace(/^[^0-9]*/, '')
    return raw || '0.0.0'
  }
}

function extractExternalPackages(outDir) {
  const pkgs = new Set()
  const scanFile = (filePath) => {
    if (!existsSync(filePath)) return
    const code = readFileSync(filePath, 'utf-8')
    const re = /\brequire\(\s*["']([^"']+)["']\s*\)/g
    let m
    while ((m = re.exec(code)) !== null) {
      const spec = m[1]
      if (spec.startsWith('.') || spec.startsWith('/') || BUILTINS.has(spec)) continue
      const pkgName = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]
      if (pkgName && !BUILTINS.has(pkgName)) pkgs.add(pkgName)
    }
  }

  for (const sub of ['main', 'preload']) {
    const dir = path.join(outDir, sub)
    if (!existsSync(dir)) continue
    for (const entry of readdirSync(dir)) {
      if (entry.endsWith('.js') || entry.endsWith('.cjs') || entry.endsWith('.mjs')) {
        scanFile(path.join(dir, entry))
      }
    }
  }
  return Array.from(pkgs)
}

function copyRuntimePackageWithDeps(pkgName, targetNodeModules, copied = new Set(), fromDir = process.cwd()) {
  if (copied.has(pkgName) || BUILTINS.has(pkgName)) return
  copied.add(pkgName)

  const localReq = createRequire(path.join(fromDir, 'package.json'))
  let pkgJsonPath
  try {
    pkgJsonPath = localReq.resolve(`${pkgName}/package.json`)
  } catch {
    pkgJsonPath = require.resolve(`${pkgName}/package.json`)
  }
  const pkgRoot = path.dirname(pkgJsonPath)
  const dest = path.join(targetNodeModules, ...pkgName.split('/'))
  mkdirSync(path.dirname(dest), { recursive: true })
  cpSync(pkgRoot, dest, { recursive: true, dereference: true })

  try {
    const pkgMeta = JSON.parse(readFileSync(pkgJsonPath, 'utf-8'))
    for (const dep of Object.keys(pkgMeta.dependencies || {})) {
      copyRuntimePackageWithDeps(dep, targetNodeModules, copied, pkgRoot)
    }
  } catch {
    // Ignore nested pkg parse errors
  }
}

function collectPluginFilesForZip(pluginsDir, outMap) {
  if (!existsSync(pluginsDir)) return
  const walk = (dir, relPrefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_PLUGIN_NAMES.has(entry.name) || entry.name.endsWith('.pyc')) continue
      const full = path.join(dir, entry.name)
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        walk(full, rel)
      } else if (entry.isFile()) {
        outMap[`default-plugins/${rel}`] = new Uint8Array(readFileSync(full))
      }
    }
  }
  for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const folder = path.join(pluginsDir, entry.name)
    if (!existsSync(path.join(folder, 'manifest.json'))) continue
    walk(folder, entry.name)
  }
}

async function main() {
  const startedAt = Date.now()
  const skipBuild = process.argv.includes('--skip-build')

  if (!skipBuild) {
    console.log('\n▶ pnpm run build')
    const buildRes = spawnSync('pnpm', ['run', 'build'], {
      stdio: 'inherit',
      shell: process.platform === 'win32'
    })
    if (buildRes.status !== 0) {
      process.exit(buildRes.status ?? 1)
    }
  }

  const rootPkg = JSON.parse(readFileSync(path.resolve('package.json'), 'utf-8'))
  const version = String(rootPkg.version || '0.0.0').trim()
  const electronVersion = resolveElectronVersion()
  const electronMajor = Number.parseInt(electronVersion.split('.')[0], 10) || 0

  const outDir = path.resolve('out')
  if (!existsSync(path.join(outDir, 'main', 'index.js'))) {
    throw new Error('缺少编译产物 out/main/index.js，请先执行 pnpm run build')
  }

  const asar = loadAsarModule()
  const tmpStage = mkdtempSync(path.join(os.tmpdir(), 'toolbox-patch-'))

  try {
    const appDir = path.join(tmpStage, 'app')
    mkdirSync(appDir, { recursive: true })

    // Copy compiled main / preload / renderer bundles
    cpSync(outDir, path.join(appDir, 'out'), { recursive: true })

    // Minimal package.json required by Electron app.getVersion() & main entry
    const minimalPkg = {
      name: rootPkg.name,
      version,
      description: rootPkg.description,
      main: rootPkg.main || './out/main/index.js',
      private: true
    }
    writeFileSync(path.join(appDir, 'package.json'), JSON.stringify(minimalPkg, null, 2), 'utf-8')

    // Copy any external runtime packages required by main/preload (e.g., fflate)
    const extPkgs = extractExternalPackages(outDir)
    if (extPkgs.length > 0) {
      const nmDir = path.join(appDir, 'node_modules')
      mkdirSync(nmDir, { recursive: true })
      const copied = new Set()
      for (const pkgName of extPkgs) {
        copyRuntimePackageWithDeps(pkgName, nmDir, copied)
      }
      console.log(`[build-patch] 已打包主进程运行时依赖: ${Array.from(copied).join(', ')}`)
    }

    // Create official app.asar archive
    const asarPath = path.join(tmpStage, 'app.asar')
    await asar.createPackage(appDir, asarPath)
    const asarBuf = readFileSync(asarPath)

    // Carry forward full-release baseline requirements (if any) so clients on older
    // base installs auto-upgrade via Setup/Portable first instead of applying an incomplete patch.
    let minFullVersion
    let requiredBins
    const fullMetaPath = path.resolve('dist', 'full-release-meta.json')
    if (existsSync(fullMetaPath)) {
      try {
        const meta = JSON.parse(readFileSync(fullMetaPath, 'utf-8'))
        if (typeof meta.minFullVersion === 'string' && meta.minFullVersion.trim()) {
          minFullVersion = meta.minFullVersion.trim()
        }
        if (Array.isArray(meta.requiredBins) && meta.requiredBins.length > 0) {
          requiredBins = meta.requiredBins.map(String)
        }
      } catch {
        // ignore invalid metadata
      }
    }

    // Assemble lightweight Patch ZIP (app.asar + default-plugins + patch-manifest.json)
    const patchManifest = {
      version,
      electronVersion,
      electronMajor,
      ...(minFullVersion ? { minFullVersion } : {}),
      ...(requiredBins ? { requiredBins } : {}),
      builtAt: new Date().toISOString(),
      asarSizeBytes: asarBuf.length,
      includesDefaultPlugins: true
    }

    const zipEntries = {
      'patch-manifest.json': new Uint8Array(Buffer.from(JSON.stringify(patchManifest, null, 2), 'utf-8')),
      'app.asar': new Uint8Array(asarBuf)
    }
    collectPluginFilesForZip(path.resolve('plugins'), zipEntries)

    const zipBuf = Buffer.from(zipSync(zipEntries, { level: 6 }))
    const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex')

    const distDir = path.resolve('dist')
    mkdirSync(distDir, { recursive: true })

    const patchFileName = `ToolBox-${version}-Patch.zip`
    const patchZipPath = path.join(distDir, patchFileName)
    writeFileSync(patchZipPath, zipBuf)

    const sidecarPath = path.join(distDir, `ToolBox-${version}-Patch.json`)
    writeFileSync(
      sidecarPath,
      JSON.stringify(
        {
          ...patchManifest,
          fileName: patchFileName,
          sizeBytes: zipBuf.length,
          sha256
        },
        null,
        2
      ),
      'utf-8'
    )

    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2)
    console.log(
      `[build-patch] 极速热更新包已生成: dist/${patchFileName} (${(zipBuf.length / 1024 / 1024).toFixed(2)} MB, asar ${(asarBuf.length / 1024 / 1024).toFixed(2)} MB, Electron v${electronVersion}, 耗时 ${elapsedSec}s)`
    )
  } finally {
    rmSync(tmpStage, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error('[build-patch] 失败:', err instanceof Error ? err.message : err)
  process.exit(1)
})
