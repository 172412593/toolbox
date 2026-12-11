import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'

const skipUv = process.argv.includes('--no-uv')
const skipPnpm = process.argv.includes('--no-pnpm')
const isWin = process.platform === 'win32'
const isMac = process.platform === 'darwin'
const binDir = path.resolve('resources', 'bin')
mkdirSync(binDir, { recursive: true })

function isMacDynamicHomebrewBinary(filePath) {
  if (!isMac) return false
  try {
    const out = execFileSync('otool', ['-L', filePath], { encoding: 'utf-8' })
    const deps = out.split(/\r?\n/).slice(1).join('\n')
    return /\/(opt\/homebrew|usr\/local\/Cellar|usr\/local\/opt)\//.test(deps)
  } catch {
    return false
  }
}

function isMacStandaloneMachO(filePath) {
  if (!isMac || !existsSync(filePath)) return false
  try {
    if (statSync(filePath).size < 10 * 1024 * 1024) return false
    const out = execFileSync('file', ['-b', '-L', filePath], { encoding: 'utf-8' })
    if (!/Mach-O/i.test(out)) return false
    return !isMacDynamicHomebrewBinary(filePath)
  } catch {
    return false
  }
}

function locateOnPath(cmd) {
  try {
    const locator = isWin ? 'where.exe' : 'which'
    const out = execFileSync(locator, [cmd], { encoding: 'utf-8', windowsHide: true })
    const first = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean)
    return first && existsSync(first) ? first : null
  } catch {
    return null
  }
}

function stageBinary(name, required) {
  const exeName = isWin ? `${name}.exe` : name
  const destPath = path.join(binDir, exeName)

  const found = locateOnPath(name)
  if (isMac && found && isMacDynamicHomebrewBinary(found)) {
    if (existsSync(destPath)) {
      rmSync(destPath, { force: true })
    }
    console.log(
      `[prepare-bins] macOS 检测到 ${name} 依赖 Homebrew 动态库 (${found})，运行时将直接调用系统 PATH 中的 ${name}，避免 brew 升级或跨机运行时动态库失效`
    )
    return 0
  }

  if (existsSync(destPath)) {
    const destStat = statSync(destPath)
    if (!found || statSync(found).size === destStat.size) {
      if (!isWin) chmodSync(destPath, 0o755)
      console.log(
        `[prepare-bins] 已就绪 ${exeName} (${(destStat.size / 1024 / 1024).toFixed(1)} MB)`
      )
      return destStat.size
    }
  }

  if (!found) {
    if (required) {
      console.error(
        `[prepare-bins] 未在本机 PATH 找到 ${name}，请先安装或手动放入 resources/bin/${exeName}`
      )
      process.exit(1)
    } else {
      console.warn(`[prepare-bins] 未检测到可选工具 ${name}，已跳过`)
      return 0
    }
  }

  copyFileSync(found, destPath)
  if (!isWin) chmodSync(destPath, 0o755)
  let total = statSync(destPath).size
  console.log(
    `[prepare-bins] 已复制 ${exeName} (${(total / 1024 / 1024).toFixed(1)} MB) <- ${found}`
  )

  // If ffmpeg/ffprobe is a shared build with sibling DLLs, copy them as well
  if (isWin && (name === 'ffmpeg' || name === 'ffprobe')) {
    const srcDir = path.dirname(found)
    for (const file of readdirSync(srcDir)) {
      if (file.toLowerCase().endsWith('.dll')) {
        const dllSrc = path.join(srcDir, file)
        const dllDest = path.join(binDir, file)
        if (!existsSync(dllDest) || statSync(dllDest).size !== statSync(dllSrc).size) {
          copyFileSync(dllSrc, dllDest)
        }
        total += statSync(dllDest).size
      }
    }
  }

  return total
}

function stageVcRedistDlls() {
  if (!isWin) return 0
  const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')
  const vcDir = path.join(binDir, 'vcredist')
  mkdirSync(vcDir, { recursive: true })

  // Release MSVC x64 C/C++ runtime DLLs required by native Python wheels (PyMuPDF, ONNXRuntime, OpenCV, etc.)
  const dllNames = [
    'vcruntime140.dll',
    'vcruntime140_1.dll',
    'vcruntime140_threads.dll',
    'msvcp140.dll',
    'msvcp140_1.dll',
    'msvcp140_2.dll',
    'msvcp140_atomic_wait.dll',
    'msvcp140_codecvt_ids.dll',
    'concrt140.dll',
    'vcomp140.dll'
  ]

  let copied = 0
  let total = 0
  for (const dll of dllNames) {
    const src = path.join(system32, dll)
    const dest = path.join(vcDir, dll)
    if (existsSync(src)) {
      const srcSize = statSync(src).size
      if (!existsSync(dest) || statSync(dest).size !== srcSize) {
        copyFileSync(src, dest)
      }
      total += srcSize
      copied += 1
    } else if (existsSync(dest)) {
      total += statSync(dest).size
      copied += 1
    }
  }
  console.log(
    `[prepare-bins] 已内置 VC++ 运行库 (${copied} 个 DLL, ${(total / 1024 / 1024).toFixed(2)} MB) -> resources/bin/vcredist/`
  )
  return total
}

function compareSemverDesc(a, b) {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0)
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

function locateStandalonePnpm() {
  if (isWin) {
    // Prefer official standalone pnpm-exe binary (self-contained, no external Node needed)
    const localAppData = process.env.LOCALAPPDATA || ''
    if (localAppData) {
      const exeRoot = path.join(localAppData, 'pnpm', '.tools', 'pnpm-exe')
      if (existsSync(exeRoot)) {
        const versions = readdirSync(exeRoot, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name)
          .sort(compareSemverDesc)
        for (const ver of versions) {
          const candidate = path.join(exeRoot, ver, 'pnpm.exe')
          if (existsSync(candidate) && statSync(candidate).size > 10 * 1024 * 1024) {
            return candidate
          }
        }
      }
    }
    const onPath = locateOnPath('pnpm.exe')
    if (onPath && statSync(onPath).size > 10 * 1024 * 1024) {
      return onPath
    }
    return null
  }
  if (isMac) {
    const onPath = locateOnPath('pnpm')
    if (onPath && isMacStandaloneMachO(onPath)) {
      return onPath
    }
    return null
  }
  return locateOnPath('pnpm')
}

function stageStandalonePnpm() {
  const exeName = isWin ? 'pnpm.exe' : 'pnpm'
  const destPath = path.join(binDir, exeName)
  const found = locateStandalonePnpm()

  if (isMac && existsSync(destPath) && !isMacStandaloneMachO(destPath)) {
    rmSync(destPath, { force: true })
  }

  if (existsSync(destPath)) {
    const destStat = statSync(destPath)
    if (!found || statSync(found).size === destStat.size) {
      if (!isWin) chmodSync(destPath, 0o755)
      console.log(
        `[prepare-bins] 已就绪 ${exeName} (${(destStat.size / 1024 / 1024).toFixed(1)} MB)`
      )
      return destStat.size
    }
  }

  if (!found) {
    console.warn(
      `[prepare-bins] 未检测到独立单文件版 ${exeName}，已跳过（运行时将自动回退到本机 pnpm/bun/npm）`
    )
    return 0
  }

  copyFileSync(found, destPath)
  if (!isWin) chmodSync(destPath, 0o755)
  const total = statSync(destPath).size
  console.log(
    `[prepare-bins] 已复制 ${exeName} (${(total / 1024 / 1024).toFixed(1)} MB) <- ${found}`
  )
  return total
}

let totalBytes = 0
totalBytes += stageBinary('ffmpeg', true)
totalBytes += stageBinary('ffprobe', true)
if (!skipUv) {
  totalBytes += stageBinary('uv', false)
}
if (!skipPnpm) {
  totalBytes += stageStandalonePnpm()
}
totalBytes += stageVcRedistDlls()

console.log(
  `[prepare-bins] 完成，共内置 ${(totalBytes / 1024 / 1024).toFixed(1)} MB 到 resources/bin/`
)
