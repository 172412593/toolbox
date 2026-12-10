import { app, BrowserWindow, nativeImage } from 'electron'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { MediaProgressEvent, PythonStreamEvent } from '@shared/types'

export interface IpcContext {
  getMainWindow: () => BrowserWindow | null
  emitStream: (event: PythonStreamEvent) => void
  emitMediaProgress: (event: MediaProgressEvent) => void
}

export function resolveNonCollidingPath(dir: string, fileName: string): string {
  const parsed = path.parse(fileName)
  let candidate = path.join(dir, fileName)
  let counter = 1
  while (existsSync(candidate)) {
    candidate = path.join(dir, `${parsed.name}_${counter}${parsed.ext}`)
    counter += 1
  }
  return candidate
}

const dragIconCache = new Map<string, Electron.NativeImage>()
let cachedFallbackDragIcon: Electron.NativeImage | null = null

function getFallbackDragIcon(): Electron.NativeImage {
  if (cachedFallbackDragIcon && !cachedFallbackDragIcon.isEmpty()) {
    return cachedFallbackDragIcon
  }
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(process.cwd(), 'resources', 'icon.png')
  if (existsSync(iconPath)) {
    const img = nativeImage.createFromPath(iconPath)
    if (!img.isEmpty()) {
      cachedFallbackDragIcon = img.resize({ width: 32, height: 32 })
      return cachedFallbackDragIcon
    }
  }
  cachedFallbackDragIcon = nativeImage.createFromDataURL(
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAACXBIWXMAAAsTAAALEwEAmpwYAAAAOElEQVRYhe3OMQ0AIAwDMe5fGi/wEIoS0u7r2jMzAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgF8c3w4BA2Q7eWQAAAAASUVORK5CYII='
  )
  return cachedFallbackDragIcon
}

export function getCachedDragIconForPath(filePath: string): Electron.NativeImage {
  const ext = path.extname(filePath).toLowerCase() || '__dir__'
  const hit = dragIconCache.get(ext)
  if (hit && !hit.isEmpty()) return hit
  void app
    .getFileIcon(filePath, { size: 'normal' })
    .then((img) => {
      if (img && !img.isEmpty()) {
        dragIconCache.set(ext, img.resize({ width: 32, height: 32 }))
      }
    })
    .catch(() => undefined)
  return getFallbackDragIcon()
}
