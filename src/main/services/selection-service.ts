import { app, BrowserWindow, clipboard, screen } from 'electron'
import { execFile } from 'node:child_process'
import path from 'node:path'
import type { SelectionContextState } from '@shared/types'
import { computeMenuWindowBounds } from './pet-bounds'
import { sendPetChatPrompt } from './pet-service'
import { dispatchTransfer } from './transfer-service'

const POPOVER_SIZE = { width: 320, height: 256 }

let selectionWin: BrowserWindow | null = null
let selectionReady = false
let currentState: SelectionContextState | null = null
let pendingShow = false
let lastOpenedAt = 0
let lastCursor = { x: 200, y: 200 }
let captureInFlight = false

function simulateSystemCopy(): Promise<void> {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-WindowStyle',
          'Hidden',
          '-Command',
          "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^c')"
        ],
        { timeout: 1500, windowsHide: true },
        () => resolve()
      )
      return
    }
    if (process.platform === 'darwin') {
      execFile(
        'osascript',
        ['-e', 'tell application "System Events" to keystroke "c" using command down'],
        { timeout: 1500 },
        () => resolve()
      )
      return
    }
    resolve()
  })
}

async function captureForegroundSelectionText(): Promise<string> {
  const prevText = await clipboard.readText().catch(() => '')
  const sentinel = `__TB_SEL_${Date.now()}__`

  try {
    await clipboard.writeText(sentinel).catch(() => undefined)
    await simulateSystemCopy()
    await new Promise((r) => setTimeout(r, 150))
    const grabbed = await clipboard.readText().catch(() => '')
    const captured = grabbed && grabbed !== sentinel ? grabbed.trim() : ''
    return captured
  } finally {
    try {
      await clipboard.writeText(prevText)
    } catch {
      // Ignore clipboard restore failures
    }
  }
}

function loadSelectionView(win: BrowserWindow): void {
  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    const base = process.env['ELECTRON_RENDERER_URL'].replace(/\/+$/, '')
    void win.loadURL(`${base}/index.html#selection`)
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'), { hash: 'selection' })
  }
}

function ensureSelectionWindow(): BrowserWindow {
  if (selectionWin && !selectionWin.isDestroyed()) return selectionWin
  const workAreas = screen.getAllDisplays().map((d) => d.workArea)
  const bounds = computeMenuWindowBounds(lastCursor, POPOVER_SIZE, workAreas)
  selectionReady = false

  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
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

  selectionWin = win
  win.setAlwaysOnTop(true, 'screen-saver')
  if (process.platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  }

  win.on('blur', () => {
    if (Date.now() - lastOpenedAt > 200) {
      hideSelectionPopover()
    }
  })

  win.webContents.once('did-finish-load', () => {
    selectionReady = true
    if (win.isDestroyed()) return
    if (currentState) {
      win.webContents.send('selection:stateChanged', currentState)
    }
    if (pendingShow) {
      pendingShow = false
      showReadyPopover()
    }
  })

  win.on('closed', () => {
    if (selectionWin === win) {
      selectionWin = null
      selectionReady = false
    }
  })

  loadSelectionView(win)
  return win
}

function showReadyPopover(): void {
  if (!selectionWin || selectionWin.isDestroyed()) return
  const workAreas = screen.getAllDisplays().map((d) => d.workArea)
  const bounds = computeMenuWindowBounds(lastCursor, POPOVER_SIZE, workAreas)
  selectionWin.setBounds(bounds)
  lastOpenedAt = Date.now()
  selectionWin.show()
  selectionWin.focus()
}

export function hideSelectionPopover(): void {
  pendingShow = false
  if (selectionWin && !selectionWin.isDestroyed() && selectionWin.isVisible()) {
    selectionWin.hide()
  }
}

export function getSelectionState(): SelectionContextState | null {
  return currentState
}

export async function triggerSelectionQuickAction(): Promise<boolean> {
  if (captureInFlight) return false
  captureInFlight = true
  try {
    lastCursor = screen.getCursorScreenPoint()
    const text = await captureForegroundSelectionText()
    const fallbackClip = await clipboard.readText().catch(() => '')
    const effectiveText = text || fallbackClip.trim()
    if (!effectiveText) {
      sendPetChatPrompt('你好曼波~', { autoSend: false })
      return false
    }
    currentState = {
      id: Date.now(),
      text: effectiveText.slice(0, 12000),
      fromSelection: Boolean(text)
    }
    ensureSelectionWindow()
    if (selectionReady && selectionWin && !selectionWin.isDestroyed()) {
      selectionWin.webContents.send('selection:stateChanged', currentState)
      showReadyPopover()
    } else {
      pendingShow = true
    }
    return true
  } finally {
    captureInFlight = false
  }
}

export async function runSelectionPreset(
  preset: 'ask' | 'explain' | 'translate' | 'summarize' | 'json' | 'codec' | 'todo',
  textOverride?: string
): Promise<boolean> {
  const text = (textOverride ?? currentState?.text ?? '').trim()
  hideSelectionPopover()
  if (!text) return false

  if (preset === 'ask') {
    sendPetChatPrompt(text, { autoSend: false })
    return true
  }
  if (preset === 'explain') {
    sendPetChatPrompt(`请帮我分析解释以下内容（如果是报错或代码请给出原因和修复建议）：\n\n${text}`, {
      autoSend: true
    })
    return true
  }
  if (preset === 'translate') {
    sendPetChatPrompt(`请将以下内容自然准确地翻译（中文翻英文，外文翻简体中文）：\n\n${text}`, {
      autoSend: true
    })
    return true
  }
  if (preset === 'summarize') {
    sendPetChatPrompt(`请用简洁的要点提炼总结以下内容：\n\n${text}`, { autoSend: true })
    return true
  }
  if (preset === 'json') {
    await dispatchTransfer('builtin:json-studio', { kind: 'json', text })
    return true
  }
  if (preset === 'codec') {
    await dispatchTransfer('builtin:codec-kit', { kind: 'text', text })
    return true
  }
  if (preset === 'todo') {
    sendPetChatPrompt(`请帮我把以下内容整理并创建为待办事项：\n\n${text}`, { autoSend: true })
    return true
  }
  return false
}

export function disposeSelectionService(): void {
  if (selectionWin && !selectionWin.isDestroyed()) {
    try {
      selectionWin.destroy()
    } catch {
      // Ignore
    }
  }
  selectionWin = null
  selectionReady = false
}
