import { app } from 'electron'
import { existsSync } from 'node:fs'
import path from 'node:path'

export type ManagedBinaryName = 'ffmpeg' | 'ffprobe' | 'uv' | 'pnpm'

export interface ResolvedBinary {
  command: string
  bundled: boolean
  bundledPath: string | null
}

function withPlatformExt(name: string): string {
  return process.platform === 'win32' ? `${name}.exe` : name
}

export function getBundledBinDir(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'bin')
  }
  const binDir = path.join(process.cwd(), 'resources', 'bin')
  const macBinDir = path.join(binDir, `mac-${process.arch}`)
  return process.platform === 'darwin' && existsSync(macBinDir) ? macBinDir : binDir
}

export function resolveManagedBinary(name: ManagedBinaryName): ResolvedBinary {
  const exeName = withPlatformExt(name)

  const bundledPath = path.join(getBundledBinDir(), exeName)
  if (existsSync(bundledPath)) {
    return {
      command: bundledPath,
      bundled: true,
      bundledPath
    }
  }

  // Fallback to system PATH
  return {
    command: name,
    bundled: false,
    bundledPath: null
  }
}
