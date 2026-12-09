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
  return path.join(process.cwd(), 'resources', 'bin')
}

export function resolveManagedBinary(name: ManagedBinaryName): ResolvedBinary {
  const exeName = withPlatformExt(name)

  // 1. Packaged app resources/bin/
  if (app.isPackaged) {
    const packagedPath = path.join(process.resourcesPath, 'bin', exeName)
    if (existsSync(packagedPath)) {
      return {
        command: packagedPath,
        bundled: true,
        bundledPath: packagedPath
      }
    }
  }

  // 2. Dev workspace staged resources/bin/
  const devStagedPath = path.join(process.cwd(), 'resources', 'bin', exeName)
  if (existsSync(devStagedPath)) {
    return {
      command: devStagedPath,
      bundled: true,
      bundledPath: devStagedPath
    }
  }

  // 3. Fallback to system PATH
  return {
    command: name,
    bundled: false,
    bundledPath: null
  }
}
