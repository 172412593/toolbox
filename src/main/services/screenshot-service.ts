import {
  app,
  BrowserWindow,
  ClipboardItem,
  clipboard,
  desktopCapturer,
  dialog,
  nativeImage,
  screen
} from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  PinWindowData,
  ScreenshotActionPayload,
  ScreenshotDisplayCapture,
  ScreenshotResult
} from '@shared/types'
import { dispatchTransfer } from './transfer-service'

interface ActiveCaptureSession {
  id: number
  displays: Map<string, ScreenshotDisplayCapture>
  windows: BrowserWindow[]
}

let captureSeq = 0
let pinSeq = 0
let activeSession: ActiveCaptureSession | null = null
const pinStore = new Map<string, PinWindowData>()
const pinWindows = new Map<string, BrowserWindow>()

function loadRendererHash(win: BrowserWindow, hashWithQuery: string): void {
  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    const base = process.env['ELECTRON_RENDERER_URL'].replace(/\/+$/, '')
    void win.loadURL(`${base}/index.html#${hashWithQuery}`)
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'), { hash: hashWithQuery })
  }
}

export function closeScreenshotOverlays(): void {
  if (!activeSession) return
  const wins = activeSession.windows
  activeSession = null
  for (const w of wins) {
    if (!w.isDestroyed()) {
      try {
        w.destroy()
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}

export async function startRegionScreenshot(): Promise<boolean> {
  if (activeSession) {
    closeScreenshotOverlays()
    return false
  }

  const displays = screen.getAllDisplays()
  if (displays.length === 0) return false

  let maxW = 1920
  let maxH = 1080
  for (const d of displays) {
    maxW = Math.max(maxW, Math.round(d.bounds.width * d.scaleFactor))
    maxH = Math.max(maxH, Math.round(d.bounds.height * d.scaleFactor))
  }

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: maxW, height: maxH },
    fetchWindowIcons: false
  })
  if (sources.length === 0) return false

  const sessionId = ++captureSeq
  const displayMap = new Map<string, ScreenshotDisplayCapture>()
  const windows: BrowserWindow[] = []

  for (let i = 0; i < displays.length; i++) {
    const d = displays[i]
    const matched =
      sources.find((s) => s.display_id && String(s.display_id) === String(d.id)) ??
      sources[i] ??
      sources[0]
    if (!matched) continue
    const dataUrl = matched.thumbnail.toDataURL()
    const key = String(d.id)
    displayMap.set(key, {
      sessionId,
      displayId: key,
      bounds: { ...d.bounds },
      scaleFactor: d.scaleFactor || 1,
      dataUrl
    })
  }

  activeSession = { id: sessionId, displays: displayMap, windows }

  const cursorPt = screen.getCursorScreenPoint()
  const primaryCursorDisplay = screen.getDisplayNearestPoint(cursorPt)

  for (const d of displays) {
    const key = String(d.id)
    if (!displayMap.has(key)) continue
    const win = new BrowserWindow({
      x: d.bounds.x,
      y: d.bounds.y,
      width: d.bounds.width,
      height: d.bounds.height,
      frame: false,
      transparent: false,
      backgroundColor: '#09090b',
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      enableLargerThanScreen: true,
      hasShadow: false,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    })
    win.setAlwaysOnTop(true, 'screen-saver')
    if (process.platform === 'darwin') {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    }
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return
      // Re-enforce exact bounds on Windows mixed-DPI displays
      win.setBounds({
        x: d.bounds.x,
        y: d.bounds.y,
        width: d.bounds.width,
        height: d.bounds.height
      })
      if (d.id === primaryCursorDisplay.id) {
        win.show()
        win.focus()
      } else {
        win.showInactive()
      }
    })
    windows.push(win)
    loadRendererHash(win, `screenshot?displayId=${encodeURIComponent(key)}`)
  }

  return true
}

export function getScreenshotCaptureForDisplay(displayId: string): ScreenshotDisplayCapture | null {
  if (!activeSession) return null
  return activeSession.displays.get(String(displayId)) ?? null
}

function saveDataUrlToTempPng(dataUrl: string): string {
  const match = dataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/)
  const b64 = match ? match[2] : dataUrl
  const dir = path.join(os.tmpdir(), 'toolbox-screenshots')
  mkdirSync(dir, { recursive: true })
  const filePath = path.join(dir, `shot_${Date.now()}.png`)
  writeFileSync(filePath, Buffer.from(b64, 'base64'))
  return filePath
}

export function createPinImageWindow(
  dataUrl: string,
  screenBounds: { x: number; y: number; width: number; height: number }
): string {
  const pinId = `pin_${Date.now()}_${++pinSeq}`
  const pad = 12
  const w = Math.max(80, Math.round(screenBounds.width)) + pad * 2
  const h = Math.max(60, Math.round(screenBounds.height)) + pad * 2

  const data: PinWindowData = {
    id: pinId,
    dataUrl,
    naturalWidth: Math.max(80, Math.round(screenBounds.width)),
    naturalHeight: Math.max(60, Math.round(screenBounds.height))
  }
  pinStore.set(pinId, data)

  const win = new BrowserWindow({
    x: Math.round(screenBounds.x - pad),
    y: Math.round(screenBounds.y - pad),
    width: w,
    height: h,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  pinWindows.set(pinId, win)
  win.setAlwaysOnTop(true, 'screen-saver')
  if (process.platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  }

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.show()
    }
  })

  win.on('closed', () => {
    pinStore.delete(pinId)
    pinWindows.delete(pinId)
  })

  loadRendererHash(win, `pin?id=${encodeURIComponent(pinId)}`)
  return pinId
}

export function getPinWindowData(pinId: string): PinWindowData | null {
  return pinStore.get(pinId) ?? null
}

export function resizePinWindow(pinId: string, width: number, height: number): void {
  const win = pinWindows.get(pinId)
  if (!win || win.isDestroyed()) return
  const cur = win.getBounds()
  const nextW = Math.max(96, Math.min(2400, Math.round(width)))
  const nextH = Math.max(72, Math.min(1800, Math.round(height)))
  const cx = cur.x + cur.width * 0.5
  const cy = cur.y + cur.height * 0.5
  try {
    win.setResizable(true)
    win.setBounds({
      x: Math.round(cx - nextW * 0.5),
      y: Math.round(cy - nextH * 0.5),
      width: nextW,
      height: nextH
    })
    win.setResizable(false)
  } catch {
    // Ignore transient DWM errors
  }
}

export function closePinWindow(pinId: string): void {
  const win = pinWindows.get(pinId)
  if (win && !win.isDestroyed()) {
    win.close()
  }
  pinStore.delete(pinId)
  pinWindows.delete(pinId)
}

export async function completeScreenshotAction(
  payload: ScreenshotActionPayload
): Promise<ScreenshotResult> {
  closeScreenshotOverlays()

  if (payload.action === 'copy-color' && payload.colorHex) {
    await clipboard.writeText(payload.colorHex)
    return { ok: true, message: `已复制色值 ${payload.colorHex}` }
  }

  const dataUrl = payload.dataUrl || ''
  if (!dataUrl.startsWith('data:image/')) {
    return { ok: false, error: '无效的截图图像数据' }
  }

  if (payload.action === 'copy') {
    const img = nativeImage.createFromDataURL(dataUrl)
    const pngBuf = img.toPNG()
    const blob = new Blob([new Uint8Array(pngBuf)], { type: 'image/png' })
    await clipboard.write([new ClipboardItem({ 'image/png': blob })])
    return { ok: true, message: '截图已复制到剪贴板' }
  }

  if (payload.action === 'save') {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const saveRes = await dialog.showSaveDialog({
      title: '保存截图',
      defaultPath: path.join(app.getPath('desktop'), `ToolBox-Shot-${stamp}.png`),
      filters: [{ name: 'PNG 图像', extensions: ['png'] }]
    })
    if (saveRes.canceled || !saveRes.filePath) {
      return { ok: false, canceled: true }
    }
    const img = nativeImage.createFromDataURL(dataUrl)
    writeFileSync(saveRes.filePath, img.toPNG())
    return { ok: true, filePath: saveRes.filePath, message: '截图已保存' }
  }

  if (payload.action === 'pin') {
    const bounds = payload.regionScreenBounds || { x: 200, y: 200, width: 320, height: 240 }
    const pinId = createPinImageWindow(dataUrl, bounds)
    return { ok: true, pinId, message: '已钉在桌面最前' }
  }

  if (payload.action === 'send-to' && payload.targetId) {
    const tmpPath = saveDataUrlToTempPng(dataUrl)
    const res = await dispatchTransfer(payload.targetId, {
      kind: 'image',
      filePaths: [tmpPath],
      imageDataUrl: dataUrl,
      sourcePluginId: 'system-screenshot'
    })
    return {
      ok: res.ok,
      filePath: tmpPath,
      message: res.ok ? `已发送到 ${res.label}` : undefined,
      error: res.error
    }
  }

  return { ok: false, error: '未知的截图操作' }
}

export function disposeScreenshotService(): void {
  closeScreenshotOverlays()
  for (const [, win] of Array.from(pinWindows.entries())) {
    if (!win.isDestroyed()) {
      try {
        win.destroy()
      } catch {
        // Ignore
      }
    }
  }
  pinWindows.clear()
  pinStore.clear()
}
