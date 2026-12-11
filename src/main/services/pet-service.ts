import { app, BrowserWindow, screen } from 'electron'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import type {
  AiConfigSnapshot,
  PetChatHistoryItem,
  PetCommandEvent,
  PetConfig,
  PetCursorEvent,
  PetDanceId,
  PetDirEntryInfo,
  PetDirListResult,
  PetDroppedFileInfo,
  PetFileReadResult,
  PetShaderMode,
  PetSnapshot
} from '@shared/types'
import { clampWindowToSingleDisplay } from './pet-bounds'
import {
  clearPetChatHistoryFile,
  loadPetChatHistoryFromFile,
  savePetChatHistoryToFile
} from './pet-chat-store'

export const PET_WIN_WIDTH = 440
export const PET_WIN_HEIGHT = 500
export const PET_ONBOARDING_VERSION = '1'

const DEFAULT_SYSTEM_PROMPT =
  '你是曼波（Manbo），一只住在用户电脑桌面上的元气可爱 3D 赛马娘桌宠小助手。性格活泼温暖、略带小俏皮，回答简洁有趣（尽量控制在 2~4 句话以内），偶尔带一点可爱的语气词，帮主人解闷、解答问题或提醒休息。'

const VALID_DANCES = new Set<PetDanceId>(['shakeit', 'mmd1', 'robot', 'walk', 'procedural'])
const VALID_SHADERS = new Set<PetShaderMode>(['toon', 'standard'])

interface PetServiceCallbacks {
  getMainWindow: () => BrowserWindow | null
  onStateChanged?: (snapshot: PetSnapshot) => void
  onOpenMainSettings?: (tab: 'pet' | 'ai' | 'mcp') => void
}

let callbacks: PetServiceCallbacks | null = null
let petWindow: BrowserWindow | null = null
let petConfig: PetConfig | null = null
let pendingCommands: PetCommandEvent[] = []
let petReady = false

let isDragging = false
let dragOffsetX = 0
let dragOffsetY = 0
let overlayActive = false
type PetPopupMode = 'none' | 'bubble' | 'chat' | 'full'
let popupMode: PetPopupMode = 'none'
let prePopupPos: { x: number; y: number } | null = null
let lastIgnored = true
let lastCursorX = -99999
let lastCursorY = -99999
let lastRendererPointerAt = 0
let externalDragWakeActive = false

let cursorTimer: NodeJS.Timeout | null = null
let reminderTimer: NodeJS.Timeout | null = null

function getConfigPath(): string {
  return path.join(app.getPath('userData'), 'pet-config.json')
}

function defaultPetConfig(): PetConfig {
  return {
    enabled: false,
    onboardingPromptedVersion: null,
    aiProfileId: null,
    aiSystemPrompt: DEFAULT_SYSTEM_PROMPT,
    aiTemperature: 0.75,
    aiMaxHistory: 12,
    mcpEnabled: true,
    scale: 1.0,
    shaderMode: 'toon',
    defaultDance: 'procedural',
    headFollowsCursor: true,
    lockedPosition: false,
    alwaysOnTop: true,
    reminderEnabled: false,
    reminderIntervalMinutes: 45,
    reminderMessage: '休息一下、喝口水啦~'
  }
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n))
}

function normalizeConfig(raw: Partial<PetConfig> | null | undefined): PetConfig {
  const base = defaultPetConfig()
  if (!raw || typeof raw !== 'object') return base

  const dance = VALID_DANCES.has(raw.defaultDance as PetDanceId)
    ? (raw.defaultDance as PetDanceId)
    : base.defaultDance
  const shaderMode = VALID_SHADERS.has(raw.shaderMode as PetShaderMode)
    ? (raw.shaderMode as PetShaderMode)
    : base.shaderMode

  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    onboardingPromptedVersion:
      typeof raw.onboardingPromptedVersion === 'string' && raw.onboardingPromptedVersion.trim()
        ? raw.onboardingPromptedVersion.trim()
        : null,
    aiProfileId:
      typeof raw.aiProfileId === 'string' && raw.aiProfileId.trim()
        ? raw.aiProfileId.trim()
        : null,
    aiSystemPrompt:
      typeof raw.aiSystemPrompt === 'string' && raw.aiSystemPrompt.trim()
        ? raw.aiSystemPrompt.trim().slice(0, 2000)
        : base.aiSystemPrompt,
    aiTemperature:
      typeof raw.aiTemperature === 'number' && Number.isFinite(raw.aiTemperature)
        ? clamp(Math.round(raw.aiTemperature * 100) / 100, 0, 2)
        : base.aiTemperature,
    aiMaxHistory:
      typeof raw.aiMaxHistory === 'number' && Number.isFinite(raw.aiMaxHistory)
        ? clamp(Math.round(raw.aiMaxHistory), 2, 40)
        : base.aiMaxHistory,
    mcpEnabled: typeof raw.mcpEnabled === 'boolean' ? raw.mcpEnabled : base.mcpEnabled,
    scale:
      typeof raw.scale === 'number' && Number.isFinite(raw.scale)
        ? clamp(Math.round(raw.scale * 100) / 100, 0.6, 1.6)
        : base.scale,
    shaderMode,
    defaultDance: dance,
    headFollowsCursor:
      typeof raw.headFollowsCursor === 'boolean' ? raw.headFollowsCursor : base.headFollowsCursor,
    lockedPosition:
      typeof raw.lockedPosition === 'boolean' ? raw.lockedPosition : base.lockedPosition,
    alwaysOnTop: typeof raw.alwaysOnTop === 'boolean' ? raw.alwaysOnTop : base.alwaysOnTop,
    reminderEnabled:
      typeof raw.reminderEnabled === 'boolean' ? raw.reminderEnabled : base.reminderEnabled,
    reminderIntervalMinutes:
      typeof raw.reminderIntervalMinutes === 'number' &&
      Number.isFinite(raw.reminderIntervalMinutes)
        ? clamp(Math.round(raw.reminderIntervalMinutes), 1, 480)
        : base.reminderIntervalMinutes,
    reminderMessage:
      typeof raw.reminderMessage === 'string' && raw.reminderMessage.trim()
        ? raw.reminderMessage.trim().slice(0, 120)
        : base.reminderMessage,
    windowX:
      typeof raw.windowX === 'number' && Number.isFinite(raw.windowX)
        ? Math.round(raw.windowX)
        : undefined,
    windowY:
      typeof raw.windowY === 'number' && Number.isFinite(raw.windowY)
        ? Math.round(raw.windowY)
        : undefined
  }
}

function loadConfig(): PetConfig {
  if (petConfig) return petConfig
  const cfgPath = getConfigPath()
  if (existsSync(cfgPath)) {
    try {
      const parsed = JSON.parse(readFileSync(cfgPath, 'utf-8')) as Partial<PetConfig>
      petConfig = normalizeConfig(parsed)
      return petConfig
    } catch {
      // Fallback to default on corrupt JSON
    }
  }
  petConfig = defaultPetConfig()
  return petConfig
}

function saveConfig(): void {
  if (!petConfig) return
  try {
    const cfgPath = getConfigPath()
    mkdirSync(path.dirname(cfgPath), { recursive: true })
    writeFileSync(cfgPath, JSON.stringify(petConfig, null, 2), 'utf-8')
  } catch {
    // Ignore write failure
  }
}

function computeDefaultWindowPosition(): { x: number; y: number } {
  const workArea = screen.getPrimaryDisplay().workArea
  return {
    x: Math.round(workArea.x + workArea.width - PET_WIN_WIDTH - 12),
    y: Math.round(workArea.y + workArea.height - PET_WIN_HEIGHT + 28)
  }
}

function resolveInitialWindowPosition(cfg: PetConfig): { x: number; y: number } {
  if (typeof cfg.windowX === 'number' && typeof cfg.windowY === 'number') {
    const cx = cfg.windowX + PET_WIN_WIDTH / 2
    const cy = cfg.windowY + PET_WIN_HEIGHT / 2
    const displays = screen.getAllDisplays()
    const visibleOnSomeDisplay = displays.some((d) => {
      const wa = d.workArea
      return cx >= wa.x - 80 && cx <= wa.x + wa.width + 80 && cy >= wa.y - 80 && cy <= wa.y + wa.height + 80
    })
    if (visibleOnSomeDisplay) {
      return { x: cfg.windowX, y: cfg.windowY }
    }
  }
  return computeDefaultWindowPosition()
}

export function getPetSnapshot(): PetSnapshot {
  const cfg = loadConfig()
  return {
    config: { ...cfg },
    windowOpen: Boolean(petWindow && !petWindow.isDestroyed()),
    needsOnboarding: cfg.onboardingPromptedVersion !== PET_ONBOARDING_VERSION
  }
}

function broadcastState(): void {
  const snapshot = getPetSnapshot()
  const mainWin = callbacks?.getMainWindow()
  if (mainWin && !mainWin.isDestroyed()) {
    mainWin.webContents.send('pet:stateChanged', snapshot)
  }
  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.webContents.send('pet:stateChanged', snapshot)
  }
  callbacks?.onStateChanged?.(snapshot)
}

function applyIgnoreMouse(ignore: boolean): void {
  if (!petWindow || petWindow.isDestroyed()) return
  const next = isDragging || overlayActive ? false : ignore
  if (next === lastIgnored) return
  lastIgnored = next
  try {
    if (next) {
      petWindow.setIgnoreMouseEvents(true, { forward: true })
    } else {
      petWindow.setIgnoreMouseEvents(false)
    }
  } catch {
    // Ignore transient window errors
  }
}

function startCursorLoop(): void {
  stopCursorLoop()
  cursorTimer = setInterval(() => {
    if (!petWindow || petWindow.isDestroyed() || !petWindow.isVisible()) return
    try {
      const pt = screen.getCursorScreenPoint()
      const bounds = petWindow.getBounds()
      const relX = pt.x - bounds.x
      const relY = pt.y - bounds.y
      const inside = relX >= 0 && relX <= bounds.width && relY >= 0 && relY <= bounds.height
      const cursorMoved = pt.x !== lastCursorX || pt.y !== lastCursorY
      const cfg = loadConfig()

      // Windows OLE file drag (from Explorer/Desktop) suspends Chromium forwarded mousemove events.
      // When the cursor moves into Manbo's compact body silhouette while renderer mousemove went silent,
      // temporarily enable hit-testing so Chromium's IDropTarget accepts file drops seamlessly!
      const s = cfg.scale || 1.0
      const halfW = 78 * s
      const topY = Math.max(80, 445 - 230 * s)
      const inBodyBox =
        relX >= bounds.width * 0.5 - halfW &&
        relX <= bounds.width * 0.5 + halfW &&
        relY >= topY &&
        relY <= 460
      const rendererSilent = Date.now() - lastRendererPointerAt > 110

      if (inBodyBox && cursorMoved && rendererSilent && lastIgnored && !isDragging && !overlayActive) {
        externalDragWakeActive = true
        applyIgnoreMouse(false)
      } else if (externalDragWakeActive && !inBodyBox && !isDragging && !overlayActive) {
        externalDragWakeActive = false
        applyIgnoreMouse(true)
      } else if (!inside && !isDragging && !overlayActive && !lastIgnored) {
        // Safety watchdog: if cursor left the transparent window and nothing is dragged/open,
        // guarantee click-through is immediately restored.
        externalDragWakeActive = false
        applyIgnoreMouse(true)
      }

      if (cfg.headFollowsCursor && cursorMoved) {
        lastCursorX = pt.x
        lastCursorY = pt.y
        const payload: PetCursorEvent = {
          relX,
          relY,
          winW: bounds.width,
          winH: bounds.height,
          inside
        }
        petWindow.webContents.send('pet:cursor', payload)
      } else if (cursorMoved) {
        lastCursorX = pt.x
        lastCursorY = pt.y
      }
    } catch {
      // Ignore display query errors during sleep/lock
    }
  }, 33)
}

function stopCursorLoop(): void {
  if (cursorTimer) {
    clearInterval(cursorTimer)
    cursorTimer = null
  }
}

function rescheduleReminderTimer(): void {
  if (reminderTimer) {
    clearInterval(reminderTimer)
    reminderTimer = null
  }
  const cfg = loadConfig()
  if (!cfg.enabled || !cfg.reminderEnabled || !petWindow || petWindow.isDestroyed()) return
  const ms = Math.max(1, cfg.reminderIntervalMinutes) * 60_000
  reminderTimer = setInterval(() => {
    if (!petWindow || petWindow.isDestroyed()) return
    sendPetCommand({ type: 'trigger-reminder' })
  }, ms)
}

function createPetWindow(): void {
  if (petWindow && !petWindow.isDestroyed()) {
    if (!petWindow.isVisible()) petWindow.showInactive()
    return
  }

  const cfg = loadConfig()
  const { x, y } = resolveInitialWindowPosition(cfg)
  petReady = false
  isDragging = false
  overlayActive = false
  popupMode = 'none'
  prePopupPos = null
  lastIgnored = true

  const win = new BrowserWindow({
    width: PET_WIN_WIDTH,
    height: PET_WIN_HEIGHT,
    x,
    y,
    transparent: true,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: cfg.alwaysOnTop,
    hasShadow: false,
    backgroundColor: '#00000000',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  petWindow = win
  win.setIgnoreMouseEvents(true, { forward: true })
  if (cfg.alwaysOnTop) {
    win.setAlwaysOnTop(true, 'screen-saver')
  }
  if (process.platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  }

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.showInactive()
    }
  })

  win.webContents.once('did-finish-load', () => {
    petReady = true
    if (!win.isDestroyed()) {
      win.webContents.send('pet:stateChanged', getPetSnapshot())
      const queued = pendingCommands.splice(0, pendingCommands.length)
      for (const cmd of queued) {
        win.webContents.send('pet:command', cmd)
      }
    }
  })

  win.on('closed', () => {
    if (petWindow === win) {
      petWindow = null
      petReady = false
      isDragging = false
      overlayActive = false
      popupMode = 'none'
      prePopupPos = null
      stopCursorLoop()
      rescheduleReminderTimer()
      broadcastState()
    }
  })

  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    const base = process.env['ELECTRON_RENDERER_URL'].replace(/\/+$/, '')
    void win.loadURL(`${base}/pet.html`)
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/pet.html'))
  }

  startCursorLoop()
  rescheduleReminderTimer()
  broadcastState()
}

function destroyPetWindow(): void {
  stopCursorLoop()
  if (reminderTimer) {
    clearInterval(reminderTimer)
    reminderTimer = null
  }
  pendingCommands = []
  petReady = false
  isDragging = false
  overlayActive = false
  popupMode = 'none'
  prePopupPos = null
  if (petWindow && !petWindow.isDestroyed()) {
    const win = petWindow
    petWindow = null
    win.destroy()
  }
  broadcastState()
}

export function initPetService(cbs: PetServiceCallbacks): void {
  callbacks = cbs
  const cfg = loadConfig()
  if (cfg.enabled) {
    createPetWindow()
  }
}

export function updatePetConfig(patch: Partial<PetConfig>): PetSnapshot {
  const prev = loadConfig()
  const next = normalizeConfig({ ...prev, ...patch })
  petConfig = next
  saveConfig()

  if (next.enabled && (!petWindow || petWindow.isDestroyed())) {
    createPetWindow()
  } else if (!next.enabled && petWindow && !petWindow.isDestroyed()) {
    destroyPetWindow()
  } else if (petWindow && !petWindow.isDestroyed()) {
    if (prev.alwaysOnTop !== next.alwaysOnTop) {
      petWindow.setAlwaysOnTop(next.alwaysOnTop, next.alwaysOnTop ? 'screen-saver' : 'normal')
    }
    rescheduleReminderTimer()
  }

  broadcastState()
  return getPetSnapshot()
}

export function completePetOnboarding(enablePet: boolean): PetSnapshot {
  const snapshot = updatePetConfig({
    enabled: Boolean(enablePet),
    onboardingPromptedVersion: PET_ONBOARDING_VERSION
  })
  if (enablePet) {
    sendPetCommand({ type: 'set-anim', anim: 'wave' })
    sendPetCommand({
      type: 'say',
      text: '主人好呀！我是曼波~ 双击我可以聊天，右键可以换舞蹈和动作，空白处不会挡住操作哦！',
      durationMs: 7000
    })
  }
  return snapshot
}

export function resetPetPosition(): PetSnapshot {
  const pos = computeDefaultWindowPosition()
  const cfg = loadConfig()
  cfg.windowX = pos.x
  cfg.windowY = pos.y
  saveConfig()
  prePopupPos = null

  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.setBounds({
      x: pos.x,
      y: pos.y,
      width: PET_WIN_WIDTH,
      height: PET_WIN_HEIGHT
    })
    if (popupMode !== 'none') {
      const moved = clampPetWindowIntoSingleDisplay(popupMode)
      if (moved.changed) {
        prePopupPos = pos
      }
    }
  }
  broadcastState()
  return getPetSnapshot()
}

export function sendPetCommand(command: PetCommandEvent): boolean {
  const cfg = loadConfig()
  if (!cfg.enabled) return false
  if (!petWindow || petWindow.isDestroyed()) {
    createPetWindow()
  }
  if (petWindow && !petWindow.isDestroyed() && petReady) {
    petWindow.webContents.send('pet:command', command)
    return true
  }
  pendingCommands.push(command)
  return true
}

export function setPetIgnoreMouseEvents(ignore: boolean): void {
  lastRendererPointerAt = Date.now()
  externalDragWakeActive = false
  applyIgnoreMouse(Boolean(ignore))
}

export function notifyPetPointerHeartbeat(): void {
  lastRendererPointerAt = Date.now()
  if (externalDragWakeActive) {
    externalDragWakeActive = false
  }
}

const TEXT_PREVIEW_EXTS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.json',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.env',
  '.log',
  '.csv',
  '.xml',
  '.html',
  '.css',
  '.js',
  '.ts',
  '.tsx',
  '.jsx',
  '.py',
  '.java',
  '.go',
  '.rs',
  '.c',
  '.cpp',
  '.h',
  '.sh',
  '.ps1',
  '.sql'
])

export function inspectDroppedFiles(filePaths: string[]): PetDroppedFileInfo[] {
  const results: PetDroppedFileInfo[] = []
  const seen = new Set<string>()
  for (const raw of filePaths || []) {
    const p = String(raw || '').trim()
    if (!p || seen.has(p) || !existsSync(p)) continue
    seen.add(p)
    try {
      const st = statSync(p)
      const isDirectory = st.isDirectory()
      const name = path.basename(p) || p
      const ext = isDirectory ? '' : path.extname(name).toLowerCase()
      let previewText: string | undefined
      if (!isDirectory && st.size > 0 && st.size <= 512 * 1024 && TEXT_PREVIEW_EXTS.has(ext)) {
        try {
          const fd = openSync(p, 'r')
          try {
            const buf = Buffer.alloc(Math.min(st.size, 1800))
            const bytesRead = readSync(fd, buf, 0, buf.length, 0)
            const text = buf.subarray(0, bytesRead).toString('utf8').replace(/\0/g, '').trim()
            if (text) previewText = text
          } finally {
            closeSync(fd)
          }
        } catch {
          // Ignore unreadable text preview
        }
      }
      results.push({
        path: p,
        name,
        ext,
        sizeBytes: isDirectory ? 0 : st.size,
        isDirectory,
        previewText
      })
    } catch {
      // Skip inaccessible paths
    }
  }
  return results
}

export function readPetFileSnippet(
  filePath: string,
  offset = 0,
  maxBytes = 16_384
): PetFileReadResult {
  const cleanPath = String(filePath || '').trim()
  if (!cleanPath) return { ok: false, filePath: '', error: '缺少文件路径 filePath' }
  if (!existsSync(cleanPath)) return { ok: false, filePath: cleanPath, error: '文件不存在' }
  try {
    const st = statSync(cleanPath)
    if (st.isDirectory()) {
      return { ok: false, filePath: cleanPath, error: '目标路径是文件夹，请改用 agent_list_dir 查看目录' }
    }
    const safeOffset = Math.max(0, Math.min(st.size, Math.floor(Number(offset) || 0)))
    const safeLimit = Math.max(512, Math.min(32_768, Math.floor(Number(maxBytes) || 16_384)))
    const toRead = Math.min(safeLimit, Math.max(0, st.size - safeOffset))
    const buf = Buffer.alloc(toRead)
    let bytesRead = 0
    if (toRead > 0) {
      const fd = openSync(cleanPath, 'r')
      try {
        bytesRead = readSync(fd, buf, 0, toRead, safeOffset)
      } finally {
        closeSync(fd)
      }
    }
    const content = buf.subarray(0, bytesRead).toString('utf8').replace(/\0/g, '')
    return {
      ok: true,
      filePath: cleanPath,
      content,
      sizeBytes: st.size,
      offset: safeOffset,
      hasMore: safeOffset + bytesRead < st.size
    }
  } catch (err) {
    return {
      ok: false,
      filePath: cleanPath,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export function listPetDirectory(dirPath: string, limit = 80): PetDirListResult {
  const cleanDir = String(dirPath || '').trim()
  if (!cleanDir) return { ok: false, dirPath: '', entries: [], error: '缺少目录路径 dirPath' }
  if (!existsSync(cleanDir)) {
    return { ok: false, dirPath: cleanDir, entries: [], error: '目录不存在' }
  }
  try {
    const st = statSync(cleanDir)
    if (!st.isDirectory()) {
      return { ok: false, dirPath: cleanDir, entries: [], error: '目标路径不是文件夹' }
    }
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 80)))
    const rawNames = readdirSync(cleanDir)
    const entries: PetDirEntryInfo[] = []
    for (const name of rawNames.slice(0, safeLimit)) {
      const full = path.join(cleanDir, name)
      try {
        const est = statSync(full)
        entries.push({
          name,
          path: full,
          isDirectory: est.isDirectory(),
          sizeBytes: est.isDirectory() ? 0 : est.size,
          mtimeMs: Math.round(est.mtimeMs)
        })
      } catch {
        entries.push({
          name,
          path: full,
          isDirectory: false,
          sizeBytes: 0,
          mtimeMs: 0
        })
      }
    }
    entries.sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name))
    return {
      ok: true,
      dirPath: cleanDir,
      entries,
      truncated: rawNames.length > safeLimit
    }
  } catch (err) {
    return {
      ok: false,
      dirPath: cleanDir,
      entries: [],
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

function resolvePopupVisibleHeight(mode: Exclude<PetPopupMode, 'none'>): number {
  if (mode === 'bubble') return 360
  if (mode === 'chat') return 408
  return PET_WIN_HEIGHT
}

function clampPetWindowIntoSingleDisplay(
  mode: Exclude<PetPopupMode, 'none'> = 'full'
): {
  prev: { x: number; y: number }
  next: { x: number; y: number }
  changed: boolean
} {
  if (!petWindow || petWindow.isDestroyed()) {
    return { prev: { x: 0, y: 0 }, next: { x: 0, y: 0 }, changed: false }
  }
  const bounds = petWindow.getBounds()
  const workAreas = screen.getAllDisplays().map((d) => d.workArea)
  const clamped = clampWindowToSingleDisplay(
    { x: bounds.x, y: bounds.y, width: PET_WIN_WIDTH, height: PET_WIN_HEIGHT },
    workAreas,
    4,
    360,
    resolvePopupVisibleHeight(mode)
  )
  if (clamped.changed) {
    petWindow.setBounds({
      x: clamped.x,
      y: clamped.y,
      width: PET_WIN_WIDTH,
      height: PET_WIN_HEIGHT
    })
  }
  return {
    prev: { x: bounds.x, y: bounds.y },
    next: { x: clamped.x, y: clamped.y },
    changed: clamped.changed
  }
}

export function setPetPopupOpen(
  open: boolean,
  mode: 'bubble' | 'chat' | 'full' = 'full'
): void {
  const nextMode: PetPopupMode = open
    ? mode === 'bubble' || mode === 'chat'
      ? mode
      : 'full'
    : 'none'
  if (!petWindow || petWindow.isDestroyed()) {
    popupMode = nextMode
    prePopupPos = null
    return
  }
  if (nextMode !== 'none') {
    popupMode = nextMode
    if (isDragging) return
    const moved = clampPetWindowIntoSingleDisplay(nextMode)
    if (moved.changed && !prePopupPos) {
      prePopupPos = moved.prev
    }
    return
  }

  popupMode = 'none'
  if (prePopupPos && !isDragging) {
    const restore = prePopupPos
    prePopupPos = null
    petWindow.setBounds({
      x: restore.x,
      y: restore.y,
      width: PET_WIN_WIDTH,
      height: PET_WIN_HEIGHT
    })
  } else {
    prePopupPos = null
  }
}

export function setPetOverlayActive(active: boolean): void {
  overlayActive = Boolean(active)
  if (overlayActive) {
    applyIgnoreMouse(false)
  }
}

export function startPetDrag(): void {
  if (!petWindow || petWindow.isDestroyed()) return
  const cfg = loadConfig()
  if (cfg.lockedPosition) return
  const pt = screen.getCursorScreenPoint()
  const bounds = petWindow.getBounds()
  isDragging = true
  prePopupPos = null
  dragOffsetX = pt.x - bounds.x
  dragOffsetY = pt.y - bounds.y
  applyIgnoreMouse(false)
}

export function movePetDrag(): void {
  if (!isDragging || !petWindow || petWindow.isDestroyed()) return
  const pt = screen.getCursorScreenPoint()
  const nextX = Math.round(pt.x - dragOffsetX)
  const nextY = Math.round(pt.y - dragOffsetY)
  petWindow.setBounds({
    x: nextX,
    y: nextY,
    width: PET_WIN_WIDTH,
    height: PET_WIN_HEIGHT
  })
}

export function endPetDrag(): void {
  if (!isDragging) return
  isDragging = false
  if (petWindow && !petWindow.isDestroyed()) {
    if (popupMode !== 'none') {
      clampPetWindowIntoSingleDisplay(popupMode)
    }
    const bounds = petWindow.getBounds()
    const cfg = loadConfig()
    cfg.windowX = bounds.x
    cfg.windowY = bounds.y
    saveConfig()
  }
}

export function openPetSettingsInMain(tab: 'pet' | 'ai' | 'mcp' = 'pet'): void {
  callbacks?.onOpenMainSettings?.(tab)
}

export function notifyPetAiConfigChanged(snapshot: AiConfigSnapshot): void {
  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.webContents.send('ai:configChanged', snapshot)
  }
}

export function getPetWindow(): BrowserWindow | null {
  return petWindow
}

export function disposePetService(): void {
  destroyPetWindow()
}

function getChatHistoryPath(): string {
  return path.join(app.getPath('userData'), 'pet-chat-history.json')
}

export function loadPetChatHistory(): PetChatHistoryItem[] {
  return loadPetChatHistoryFromFile(getChatHistoryPath())
}

export function savePetChatHistory(items: PetChatHistoryItem[]): boolean {
  return savePetChatHistoryToFile(getChatHistoryPath(), items)
}

export function clearPetChatHistory(): boolean {
  return clearPetChatHistoryFile(getChatHistoryPath())
}
