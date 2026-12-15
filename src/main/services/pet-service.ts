import { app, BrowserWindow, dialog, Notification, screen, shell } from 'electron'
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
  PetAnimState,
  PetBubbleAction,
  PetBubbleState,
  PetChatHistoryItem,
  PetCommandEvent,
  PetConfig,
  PetCursorEvent,
  PetCustomModelEntry,
  PetDanceId,
  PetDirEntryInfo,
  PetDirListResult,
  PetDroppedFileInfo,
  PetExpressionId,
  PetFileReadResult,
  PetHeldFilesEvent,
  PetModelImportResult,
  PetNotifyRequest,
  PetNotifyResult,
  PetPluginStatus,
  PetPromptEvent,
  PetReactRequest,
  PetShaderMode,
  PetSnapshot,
  PetUiState
} from '@shared/types'
import {
  DEFAULT_MANBO_SYSTEM_PROMPT,
  normalizePetPersonasMap,
  resolveActivePetIdentity,
  resolvePetModelKey,
  VALID_PET_SHADERS
} from '@shared/pet-meta'
import {
  computeBubbleWindowBounds,
  computeChatWindowBounds,
  computeMenuWindowBounds,
  computePetWindowSize,
  createPetDragState,
  stepPetDrag,
  type PetDragState,
  type PointLike,
  type RectLike,
  type SizeLike
} from './pet-bounds'
import {
  clearPetChatHistoryFile,
  loadPetChatHistoryFromFile,
  savePetChatHistoryToFile
} from './pet-chat-store'
import { PetModelRepository } from './pet-model-store'
import { PetNotificationQueue, resolveToneReaction } from './pet-notify-core'

export const PET_ONBOARDING_VERSION = '1'
const PET_BOUNDS_VERSION = 2

const DEFAULT_CHAT_SIZE: SizeLike = { width: 424, height: 268 }
const DEFAULT_MENU_SIZE: SizeLike = { width: 264, height: 444 }
const DEFAULT_BUBBLE_SIZE: SizeLike = { width: 292, height: 112 }

const DEFAULT_SYSTEM_PROMPT = DEFAULT_MANBO_SYSTEM_PROMPT

const VALID_DANCES = new Set<PetDanceId>(['shakeit', 'mmd1', 'robot', 'walk', 'procedural'])
const VALID_SHADERS = VALID_PET_SHADERS

interface PetServiceCallbacks {
  getMainWindow: () => BrowserWindow | null
  onStateChanged?: (snapshot: PetSnapshot) => void
  onOpenMainSettings?: (tab: 'pet' | 'ai' | 'mcp') => void
  onOpenPluginAction?: (
    pluginId: string,
    actionId?: string,
    payload?: Record<string, unknown>,
    focusWindow?: boolean
  ) => void
  onBackgroundPluginAction?: (
    pluginId: string,
    actionId: string,
    payload?: Record<string, unknown>
  ) => boolean
}

let callbacks: PetServiceCallbacks | null = null
const notifyQueue = new PetNotificationQueue()
let petWindow: BrowserWindow | null = null
let petChatWindow: BrowserWindow | null = null
let petMenuWindow: BrowserWindow | null = null
let petBubbleWindow: BrowserWindow | null = null

let petConfig: PetConfig | null = null
let pendingCommands: PetCommandEvent[] = []
let petReady = false
let chatWindowReady = false
let menuWindowReady = false
let bubbleWindowReady = false

let chatOpen = false
let pendingShowChat = false
let pendingFocusChat = true
let chatWinSize: SizeLike = { ...DEFAULT_CHAT_SIZE }
let pendingChatPrompt: PetPromptEvent | null = null
let chatPromptSeq = 0

let menuOpen = false
let pendingShowMenu = false
let menuWinSize: SizeLike = { ...DEFAULT_MENU_SIZE }
let lastMenuCursor: PointLike = { x: 0, y: 0 }
let lastMenuOpenedAt = 0

let bubbleSeq = 0
let currentBubble: PetBubbleState | null = null
let pendingShowBubble = false
let bubbleWinSize: SizeLike = { ...DEFAULT_BUBBLE_SIZE }
let bubbleDismissTimer: NodeJS.Timeout | null = null

let currentAnimState: PetAnimState = 'idle'
let currentActiveExpr: PetExpressionId = 'normal'
let currentHeldFiles: PetDroppedFileInfo[] = []

let isDragging = false
let dragState: PetDragState | null = null
let overlayActive = false
let lastIgnored = true
let lastCursorX = -99999
let lastCursorY = -99999
let lastRendererPointerAt = 0
let externalDragWakeActive = false

let cursorTimer: NodeJS.Timeout | null = null
let reminderTimer: NodeJS.Timeout | null = null
let prewarmTimer: NodeJS.Timeout | null = null
let displayListenersAttached = false

let modelRepo: PetModelRepository | null = null

function getModelRepository(): PetModelRepository {
  if (!modelRepo) {
    modelRepo = new PetModelRepository(path.join(app.getPath('userData'), 'pet-models'))
  }
  return modelRepo
}

function getConfigPath(): string {
  return path.join(app.getPath('userData'), 'pet-config.json')
}

function defaultPetConfig(): PetConfig {
  return {
    enabled: false,
    onboardingPromptedVersion: null,
    aiProfileId: null,
    aiSystemPrompt: DEFAULT_SYSTEM_PROMPT,
    petPersonas: {},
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
    reminderMessage: '休息一下、喝口水啦~',
    pluginNotificationsEnabled: true,
    pluginNotificationPrivacyMode: false,
    mutedNotificationPlugins: [],
    notifyBackgroundJobs: true,
    activeModelId: null,
    customModelYawDeg: 0,
    windowBoundsVersion: PET_BOUNDS_VERSION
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

  const scale =
    typeof raw.scale === 'number' && Number.isFinite(raw.scale)
      ? clamp(Math.round(raw.scale * 100) / 100, 0.6, 1.6)
      : base.scale

  let windowX =
    typeof raw.windowX === 'number' && Number.isFinite(raw.windowX)
      ? Math.round(raw.windowX)
      : undefined
  let windowY =
    typeof raw.windowY === 'number' && Number.isFinite(raw.windowY)
      ? Math.round(raw.windowY)
      : undefined

  // Migrate legacy 440x500 window origin so Manbo stands at the exact same feet coordinate
  const rawBoundsVer =
    typeof raw.windowBoundsVersion === 'number' && Number.isFinite(raw.windowBoundsVersion)
      ? raw.windowBoundsVersion
      : 1
  if (typeof windowX === 'number' && typeof windowY === 'number' && rawBoundsVer < PET_BOUNDS_VERSION) {
    const size = computePetWindowSize(scale)
    const legacyCenterX = windowX + 220
    const legacyFeetY = windowY + 468
    windowX = Math.round(legacyCenterX - size.width * 0.5)
    windowY = Math.round(legacyFeetY - (size.height - 18))
  }

  const activeModelId =
    typeof raw.activeModelId === 'string' && raw.activeModelId.trim()
      ? raw.activeModelId.trim()
      : null

  const petPersonas = normalizePetPersonasMap(raw.petPersonas)
  // One-time migration for legacy pet-config.json that customized aiSystemPrompt without petPersonas
  if (
    raw.petPersonas === undefined &&
    typeof raw.aiSystemPrompt === 'string' &&
    raw.aiSystemPrompt.trim() &&
    raw.aiSystemPrompt.trim() !== DEFAULT_SYSTEM_PROMPT
  ) {
    const legacyKey = resolvePetModelKey(activeModelId)
    petPersonas[legacyKey] = {
      ...petPersonas[legacyKey],
      customSystemPrompt: raw.aiSystemPrompt.trim().slice(0, 2000)
    }
  }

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
    petPersonas,
    aiTemperature:
      typeof raw.aiTemperature === 'number' && Number.isFinite(raw.aiTemperature)
        ? clamp(Math.round(raw.aiTemperature * 100) / 100, 0, 2)
        : base.aiTemperature,
    aiMaxHistory:
      typeof raw.aiMaxHistory === 'number' && Number.isFinite(raw.aiMaxHistory)
        ? clamp(Math.round(raw.aiMaxHistory), 2, 40)
        : base.aiMaxHistory,
    mcpEnabled: typeof raw.mcpEnabled === 'boolean' ? raw.mcpEnabled : base.mcpEnabled,
    scale,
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
    pluginNotificationsEnabled:
      typeof raw.pluginNotificationsEnabled === 'boolean'
        ? raw.pluginNotificationsEnabled
        : true,
    pluginNotificationPrivacyMode:
      typeof raw.pluginNotificationPrivacyMode === 'boolean'
        ? raw.pluginNotificationPrivacyMode
        : false,
    mutedNotificationPlugins: Array.isArray(raw.mutedNotificationPlugins)
      ? Array.from(
          new Set(
            raw.mutedNotificationPlugins
              .map((s) => String(s || '').trim())
              .filter(Boolean)
          )
        )
      : [],
    notifyBackgroundJobs:
      typeof raw.notifyBackgroundJobs === 'boolean' ? raw.notifyBackgroundJobs : true,
    activeModelId,
    customModelYawDeg:
      typeof raw.customModelYawDeg === 'number' && Number.isFinite(raw.customModelYawDeg)
        ? clamp(Math.round(raw.customModelYawDeg), -180, 180)
        : base.customModelYawDeg,
    windowX,
    windowY,
    windowBoundsVersion: PET_BOUNDS_VERSION
  }
}

function loadConfig(): PetConfig {
  if (petConfig) return petConfig
  const cfgPath = getConfigPath()
  if (existsSync(cfgPath)) {
    try {
      const parsed = JSON.parse(readFileSync(cfgPath, 'utf-8')) as Partial<PetConfig>
      petConfig = normalizeConfig(parsed)
      if ((parsed.windowBoundsVersion ?? 1) < PET_BOUNDS_VERSION) {
        saveConfig()
      }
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

function getAllWorkAreas(): RectLike[] {
  try {
    return screen.getAllDisplays().map((d) => d.workArea)
  } catch {
    return []
  }
}

const appliedWindowLogicalSize = new WeakMap<BrowserWindow, SizeLike>()
const popupRevealEpoch = new WeakMap<BrowserWindow, number>()

function nextPopupRevealEpoch(win: BrowserWindow): number {
  const next = (popupRevealEpoch.get(win) ?? 0) + 1
  popupRevealEpoch.set(win, next)
  return next
}

function hidePopupWindow(win: BrowserWindow | null): void {
  if (!win || win.isDestroyed()) return
  nextPopupRevealEpoch(win)
  try {
    if (process.platform === 'win32') {
      // Zero opacity before hide() so Windows DWM never plays a fade-out animation
      // that collides with a rapid re-open.
      win.setOpacity(0)
    }
    if (win.isVisible()) {
      win.hide()
    }
  } catch {
    // Ignore transient window errors
  }
}

function revealPopupWindow(
  win: BrowserWindow,
  options: { focus: boolean; isStillOpen: () => boolean; relativeLevel: 1 | 2 }
): void {
  if (win.isDestroyed()) return
  const alreadyVisible = win.isVisible()

  if (process.platform !== 'win32') {
    if (options.focus) {
      if (!alreadyVisible) win.show()
      if (!win.isFocused()) win.focus()
    } else if (!alreadyVisible) {
      win.showInactive()
    }
    enforceWindowZOrder(win, options.relativeLevel)
    return
  }

  // Already visible and opaque: just ensure focus without hiding/flashing
  if (alreadyVisible && win.getOpacity() >= 0.99) {
    if (options.focus && !win.isFocused()) {
      win.focus()
    }
    return
  }

  const epoch = nextPopupRevealEpoch(win)
  try {
    // Keep HWND invisible while ShowWindow() + Chromium GPU surface wakeup complete
    // after a previous hide() (WasHidden -> WasShown), then reveal in one crisp frame.
    win.setOpacity(0)
    if (options.focus) {
      if (!alreadyVisible) win.show()
      if (!win.isFocused()) win.focus()
    } else {
      if (!alreadyVisible) win.showInactive()
      enforceWindowZOrder(win, options.relativeLevel)
    }
  } catch {
    return
  }

  let revealed = false
  const finishReveal = (): void => {
    if (revealed) return
    revealed = true
    if (win.isDestroyed()) return
    if (popupRevealEpoch.get(win) !== epoch || !options.isStillOpen()) return
    try {
      if (win.isVisible()) {
        win.setOpacity(1)
      }
    } catch {
      // Ignore transient DWM errors
    }
  }

  const fallbackTimer = setTimeout(finishReveal, 64)
  win.webContents
    .executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))')
    .then(() => {
      clearTimeout(fallbackTimer)
      finishReveal()
    })
    .catch(() => {
      clearTimeout(fallbackTimer)
      finishReveal()
    })
}

function applyWindowBounds(
  win: BrowserWindow,
  bounds: RectLike,
  options?: { forceResize?: boolean }
): void {
  if (win.isDestroyed()) return
  const targetX = Math.round(bounds.x)
  const targetY = Math.round(bounds.y)
  const targetW = Math.round(bounds.width)
  const targetH = Math.round(bounds.height)
  const [curX, curY] = win.getPosition()
  const prevSize = appliedWindowLogicalSize.get(win)
  const [curW, curH] = prevSize ? [prevSize.width, prevSize.height] : win.getContentSize()
  const sizeChanged = Boolean(options?.forceResize) || curW !== targetW || curH !== targetH
  const posChanged = curX !== targetX || curY !== targetY
  if (!sizeChanged && !posChanged) return
  try {
    // On Windows, win.setBounds() resizes frameless non-resizable windows directly;
    // toggling setResizable(true/false) mutates GWL_STYLE (WS_THICKFRAME) and triggers
    // 4x WM_STYLECHANGED + DWM frame re-animation on show(). Only toggle on non-Windows.
    const toggleResizable = sizeChanged && process.platform !== 'win32'
    if (toggleResizable) {
      win.setResizable(true)
    }
    // Always pass explicit logical width/height to setBounds; never use win.setPosition()
    // on Windows fractional DPI (Electron's SetPosition feeds rounded GetBounds() size
    // back into SetBounds, causing +1 DIP growth per move on odd coordinates).
    win.setBounds({
      x: targetX,
      y: targetY,
      width: targetW,
      height: targetH
    })
    if (toggleResizable) {
      win.setResizable(false)
    }
    appliedWindowLogicalSize.set(win, { width: targetW, height: targetH })
  } catch {
    // Ignore transient DWM errors
  }
}

function loadPetView(win: BrowserWindow, view: 'pet' | 'chat' | 'menu' | 'bubble'): void {
  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    const base = process.env['ELECTRON_RENDERER_URL'].replace(/\/+$/, '')
    const suffix = view === 'pet' ? '' : `#${view}`
    void win.loadURL(`${base}/pet.html${suffix}`)
  } else {
    void win.loadFile(
      path.join(__dirname, '../renderer/pet.html'),
      view === 'pet' ? undefined : { hash: view }
    )
  }
}

function computeDefaultWindowPosition(scale: number): RectLike {
  const workArea = screen.getPrimaryDisplay().workArea
  const size = computePetWindowSize(scale)
  return {
    x: Math.round(workArea.x + workArea.width - size.width - 24),
    y: Math.round(workArea.y + workArea.height - size.height + 16),
    width: size.width,
    height: size.height
  }
}

function resolveInitialWindowBounds(cfg: PetConfig): RectLike {
  const size = computePetWindowSize(cfg.scale)
  if (typeof cfg.windowX === 'number' && typeof cfg.windowY === 'number') {
    const cx = cfg.windowX + size.width * 0.5
    const cy = cfg.windowY + size.height * 0.58
    const displays = screen.getAllDisplays()
    const visibleOnSomeDisplay = displays.some((d) => {
      const wa = d.workArea
      return (
        cx >= wa.x - 60 &&
        cx <= wa.x + wa.width + 60 &&
        cy >= wa.y - 60 &&
        cy <= wa.y + wa.height + 60
      )
    })
    if (visibleOnSomeDisplay) {
      return { x: cfg.windowX, y: cfg.windowY, width: size.width, height: size.height }
    }
  }
  return computeDefaultWindowPosition(cfg.scale)
}

export function getPetSnapshot(): PetSnapshot {
  const cfg = loadConfig()
  const customModels = getModelRepository().list()
  let dirty = false
  if (cfg.activeModelId && !customModels.some((item) => item.id === cfg.activeModelId)) {
    cfg.activeModelId = null
    dirty = true
  }
  const identity = resolveActivePetIdentity(cfg, customModels)
  if (cfg.aiSystemPrompt !== identity.systemPrompt) {
    cfg.aiSystemPrompt = identity.systemPrompt
    dirty = true
  }
  if (dirty) {
    saveConfig()
  }
  return {
    config: { ...cfg, petPersonas: { ...(cfg.petPersonas || {}) } },
    windowOpen: Boolean(petWindow && !petWindow.isDestroyed()),
    needsOnboarding: cfg.onboardingPromptedVersion !== PET_ONBOARDING_VERSION,
    customModels
  }
}

export function getActivePetDisplayName(): string {
  const cfg = loadConfig()
  const customModels = getModelRepository().list()
  return resolveActivePetIdentity(cfg, customModels).displayName
}

export function getPetUiState(): PetUiState {
  return {
    chatOpen,
    menuOpen,
    animState: currentAnimState,
    activeExpr: currentActiveExpr,
    heldFiles: currentHeldFiles.map((f) => ({ ...f }))
  }
}

export function getPetBubbleState(): PetBubbleState | null {
  return currentBubble ? { ...currentBubble } : null
}

function forEachPetChildWindow(fn: (win: BrowserWindow) => void): void {
  for (const win of [petWindow, petChatWindow, petMenuWindow, petBubbleWindow]) {
    if (win && !win.isDestroyed()) {
      fn(win)
    }
  }
}

function broadcastState(): void {
  const snapshot = getPetSnapshot()
  const mainWin = callbacks?.getMainWindow()
  if (mainWin && !mainWin.isDestroyed()) {
    mainWin.webContents.send('pet:stateChanged', snapshot)
  }
  forEachPetChildWindow((win) => {
    win.webContents.send('pet:stateChanged', snapshot)
  })
  callbacks?.onStateChanged?.(snapshot)
}

function broadcastUiState(): void {
  const state = getPetUiState()
  forEachPetChildWindow((win) => {
    win.webContents.send('pet:uiStateChanged', state)
  })
}

function enforceWindowZOrder(win: BrowserWindow | null, relativeLevel: 0 | 1 | 2): void {
  if (!win || win.isDestroyed()) return
  const cfg = loadConfig()
  try {
    if (cfg.alwaysOnTop) {
      // On Windows, avoid redundantly re-applying setAlwaysOnTop() when already topmost
      // (relativeLevel is macOS-only; re-calling SetAlwaysOnTop + moveTop on Windows
      // during a popup's show transition causes visible double-pop / DWM recomposition).
      if (process.platform !== 'win32' || !win.isAlwaysOnTop()) {
        win.setAlwaysOnTop(true, 'screen-saver', relativeLevel)
      }
    }
    win.moveTop()
  } catch {
    // Ignore transient DWM errors
  }
}

function applyAlwaysOnTopToAll(alwaysOnTop: boolean): void {
  const ordered: Array<[BrowserWindow | null, 0 | 1 | 2]> = [
    [petWindow, 0],
    [petBubbleWindow, 1],
    [petChatWindow, 1],
    [petMenuWindow, 2]
  ]
  for (const [win, level] of ordered) {
    if (!win || win.isDestroyed()) continue
    try {
      win.setAlwaysOnTop(alwaysOnTop, alwaysOnTop ? 'screen-saver' : 'normal', alwaysOnTop ? level : 0)
      if (alwaysOnTop && win.isVisible()) {
        win.moveTop()
      }
    } catch {
      // Ignore transient errors
    }
  }
}

function repositionOpenAuxWindows(petBoundsOverride?: RectLike): void {
  if (!petWindow || petWindow.isDestroyed()) return
  const petBounds = petBoundsOverride ?? petWindow.getBounds()
  const workAreas = getAllWorkAreas()

  if (chatOpen && petChatWindow && !petChatWindow.isDestroyed()) {
    const nextBounds = computeChatWindowBounds(petBounds, chatWinSize, workAreas)
    applyWindowBounds(petChatWindow, nextBounds)
  }

  if (currentBubble && petBubbleWindow && !petBubbleWindow.isDestroyed() && petBubbleWindow.isVisible()) {
    const nextBounds = computeBubbleWindowBounds(petBounds, bubbleWinSize, workAreas)
    applyWindowBounds(petBubbleWindow, nextBounds)
  }

  if (menuOpen && petMenuWindow && !petMenuWindow.isDestroyed() && petMenuWindow.isVisible()) {
    const nextBounds = computeMenuWindowBounds(lastMenuCursor, menuWinSize, workAreas, petBounds)
    applyWindowBounds(petMenuWindow, nextBounds)
  }
}

const onDisplayLayoutChanged = (): void => {
  repositionOpenAuxWindows()
}

function attachDisplayListeners(): void {
  if (displayListenersAttached) return
  displayListenersAttached = true
  screen.on('display-metrics-changed', onDisplayLayoutChanged)
  screen.on('display-added', onDisplayLayoutChanged)
  screen.on('display-removed', onDisplayLayoutChanged)
}

function detachDisplayListeners(): void {
  if (!displayListenersAttached) return
  displayListenersAttached = false
  screen.removeListener('display-metrics-changed', onDisplayLayoutChanged)
  screen.removeListener('display-added', onDisplayLayoutChanged)
  screen.removeListener('display-removed', onDisplayLayoutChanged)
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
      if (isDragging) {
        movePetDrag()
      }
      const pt = screen.getCursorScreenPoint()
      const bounds = petWindow.getBounds()
      const relX = pt.x - bounds.x
      const relY = pt.y - bounds.y
      const inside = relX >= 0 && relX <= bounds.width && relY >= 0 && relY <= bounds.height
      const cursorMoved = pt.x !== lastCursorX || pt.y !== lastCursorY
      const cfg = loadConfig()

      // Windows OLE file drag (from Explorer/Desktop) suspends Chromium forwarded mousemove events.
      // When the cursor enters Manbo's compact body box while renderer mousemove went silent,
      // temporarily enable hit-testing so Chromium's IDropTarget accepts file drops seamlessly!
      const inBodyBox =
        relX >= bounds.width * 0.12 &&
        relX <= bounds.width * 0.88 &&
        relY >= bounds.height * 0.14 &&
        relY <= bounds.height * 0.94
      const rendererSilent = Date.now() - lastRendererPointerAt > 110

      if (inBodyBox && cursorMoved && rendererSilent && lastIgnored && !isDragging && !overlayActive) {
        externalDragWakeActive = true
        applyIgnoreMouse(false)
      } else if (externalDragWakeActive && !inBodyBox && !isDragging && !overlayActive) {
        externalDragWakeActive = false
        applyIgnoreMouse(true)
      } else if (!inside && !isDragging && !overlayActive && !lastIgnored) {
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

function ensurePetChatWindow(): BrowserWindow {
  if (petChatWindow && !petChatWindow.isDestroyed()) {
    return petChatWindow
  }
  const cfg = loadConfig()
  const initialBounds =
    petWindow && !petWindow.isDestroyed()
      ? computeChatWindowBounds(petWindow.getBounds(), chatWinSize, getAllWorkAreas())
      : { x: 120, y: 120, width: chatWinSize.width, height: chatWinSize.height }

  chatWindowReady = false
  const win = new BrowserWindow({
    width: initialBounds.width,
    height: initialBounds.height,
    x: initialBounds.x,
    y: initialBounds.y,
    ...(process.platform === 'win32' ? { type: 'toolbar' as const } : {}),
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
      sandbox: false,
      backgroundThrottling: false
    }
  })

  petChatWindow = win
  if (process.platform === 'win32') {
    win.setOpacity(0)
  }
  appliedWindowLogicalSize.set(win, {
    width: initialBounds.width,
    height: initialBounds.height
  })
  if (cfg.alwaysOnTop) {
    win.setAlwaysOnTop(true, 'screen-saver', 1)
  }
  if (process.platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  }

  win.webContents.once('did-finish-load', () => {
    chatWindowReady = true
    if (win.isDestroyed()) return
    win.webContents.send('pet:stateChanged', getPetSnapshot())
    win.webContents.send('pet:uiStateChanged', getPetUiState())
    if (currentHeldFiles.length > 0) {
      const payload: PetHeldFilesEvent = {
        files: currentHeldFiles.map((f) => ({ ...f })),
        announce: false
      }
      win.webContents.send('pet:heldFilesChanged', payload)
    }
    if (pendingShowChat) {
      pendingShowChat = false
      showReadyChatWindow(pendingFocusChat)
    }
    if (pendingChatPrompt) {
      const queued = pendingChatPrompt
      pendingChatPrompt = null
      win.webContents.send('pet:incomingPrompt', queued)
    }
  })

  win.on('closed', () => {
    if (petChatWindow === win) {
      petChatWindow = null
      chatWindowReady = false
      if (chatOpen) {
        chatOpen = false
        broadcastUiState()
      }
    }
  })

  loadPetView(win, 'chat')
  return win
}

function showReadyChatWindow(focus: boolean): void {
  if (!petChatWindow || petChatWindow.isDestroyed()) return
  const cfg = loadConfig()
  if (petWindow && !petWindow.isDestroyed()) {
    const bounds = computeChatWindowBounds(petWindow.getBounds(), chatWinSize, getAllWorkAreas())
    applyWindowBounds(petChatWindow, bounds)
  }
  if (cfg.alwaysOnTop && (process.platform !== 'win32' || !petChatWindow.isAlwaysOnTop())) {
    petChatWindow.setAlwaysOnTop(true, 'screen-saver', 1)
  }
  revealPopupWindow(petChatWindow, {
    focus,
    isStillOpen: () => chatOpen,
    relativeLevel: 1
  })
}

function ensurePetMenuWindow(): BrowserWindow {
  if (petMenuWindow && !petMenuWindow.isDestroyed()) {
    return petMenuWindow
  }
  const cfg = loadConfig()
  const initialBounds = computeMenuWindowBounds(
    lastMenuCursor,
    menuWinSize,
    getAllWorkAreas(),
    petWindow && !petWindow.isDestroyed() ? petWindow.getBounds() : null
  )

  menuWindowReady = false
  const win = new BrowserWindow({
    width: initialBounds.width,
    height: initialBounds.height,
    x: initialBounds.x,
    y: initialBounds.y,
    ...(process.platform === 'win32' ? { type: 'toolbar' as const } : {}),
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
      sandbox: false,
      backgroundThrottling: false
    }
  })

  petMenuWindow = win
  if (process.platform === 'win32') {
    win.setOpacity(0)
  }
  appliedWindowLogicalSize.set(win, {
    width: initialBounds.width,
    height: initialBounds.height
  })
  if (cfg.alwaysOnTop) {
    win.setAlwaysOnTop(true, 'screen-saver', 2)
  }
  if (process.platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  }

  win.on('blur', () => {
    if (menuOpen && Date.now() - lastMenuOpenedAt > 160) {
      closePetMenuWindow()
    }
  })

  win.webContents.once('did-finish-load', () => {
    menuWindowReady = true
    if (win.isDestroyed()) return
    win.webContents.send('pet:stateChanged', getPetSnapshot())
    win.webContents.send('pet:uiStateChanged', getPetUiState())
    if (pendingShowMenu) {
      pendingShowMenu = false
      showReadyMenuWindow()
    }
  })

  win.on('closed', () => {
    if (petMenuWindow === win) {
      petMenuWindow = null
      menuWindowReady = false
      if (menuOpen) {
        menuOpen = false
        broadcastUiState()
      }
    }
  })

  loadPetView(win, 'menu')
  return win
}

function showReadyMenuWindow(): void {
  if (!petMenuWindow || petMenuWindow.isDestroyed()) return
  const cfg = loadConfig()
  const bounds = computeMenuWindowBounds(
    lastMenuCursor,
    menuWinSize,
    getAllWorkAreas(),
    petWindow && !petWindow.isDestroyed() ? petWindow.getBounds() : null
  )
  applyWindowBounds(petMenuWindow, bounds)
  if (cfg.alwaysOnTop && (process.platform !== 'win32' || !petMenuWindow.isAlwaysOnTop())) {
    petMenuWindow.setAlwaysOnTop(true, 'screen-saver', 2)
  }
  lastMenuOpenedAt = Date.now()
  revealPopupWindow(petMenuWindow, {
    focus: true,
    isStillOpen: () => menuOpen,
    relativeLevel: 2
  })
}

function ensurePetBubbleWindow(): BrowserWindow {
  if (petBubbleWindow && !petBubbleWindow.isDestroyed()) {
    return petBubbleWindow
  }
  const cfg = loadConfig()
  const initialBounds =
    petWindow && !petWindow.isDestroyed()
      ? computeBubbleWindowBounds(petWindow.getBounds(), bubbleWinSize, getAllWorkAreas())
      : { x: 120, y: 120, width: bubbleWinSize.width, height: bubbleWinSize.height }

  bubbleWindowReady = false
  const win = new BrowserWindow({
    width: initialBounds.width,
    height: initialBounds.height,
    x: initialBounds.x,
    y: initialBounds.y,
    ...(process.platform === 'win32' ? { type: 'toolbar' as const } : {}),
    transparent: true,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: cfg.alwaysOnTop,
    hasShadow: false,
    backgroundColor: '#00000000',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    }
  })

  petBubbleWindow = win
  if (process.platform === 'win32') {
    win.setOpacity(0)
  }
  appliedWindowLogicalSize.set(win, {
    width: initialBounds.width,
    height: initialBounds.height
  })
  if (cfg.alwaysOnTop) {
    win.setAlwaysOnTop(true, 'screen-saver', 1)
  }
  if (process.platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  }

  win.webContents.once('did-finish-load', () => {
    bubbleWindowReady = true
    if (win.isDestroyed()) return
    win.webContents.send('pet:bubbleChanged', currentBubble)
    if (pendingShowBubble && currentBubble && !chatOpen) {
      pendingShowBubble = false
      showReadyBubbleWindow()
    }
  })

  win.on('closed', () => {
    if (petBubbleWindow === win) {
      petBubbleWindow = null
      bubbleWindowReady = false
    }
  })

  loadPetView(win, 'bubble')
  return win
}

function showReadyBubbleWindow(): void {
  if (!petBubbleWindow || petBubbleWindow.isDestroyed() || !currentBubble || chatOpen) return
  if (petWindow && !petWindow.isDestroyed()) {
    const bounds = computeBubbleWindowBounds(petWindow.getBounds(), bubbleWinSize, getAllWorkAreas())
    applyWindowBounds(petBubbleWindow, bounds)
  }
  revealPopupWindow(petBubbleWindow, {
    focus: false,
    isStillOpen: () => Boolean(currentBubble && !chatOpen),
    relativeLevel: 1
  })
  // Re-assert once after Windows DWM finishes activating the transparent layered popup
  setTimeout(() => {
    if (petBubbleWindow && !petBubbleWindow.isDestroyed() && petBubbleWindow.isVisible()) {
      enforceWindowZOrder(petBubbleWindow, 1)
    }
  }, 40)
}

function createPetWindow(): void {
  if (petWindow && !petWindow.isDestroyed()) {
    if (!petWindow.isVisible()) petWindow.showInactive()
    return
  }

  const cfg = loadConfig()
  const initialBounds = resolveInitialWindowBounds(cfg)
  petReady = false
  isDragging = false
  dragState = null
  overlayActive = false
  lastIgnored = true

  const win = new BrowserWindow({
    width: initialBounds.width,
    height: initialBounds.height,
    x: initialBounds.x,
    y: initialBounds.y,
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
  appliedWindowLogicalSize.set(win, {
    width: initialBounds.width,
    height: initialBounds.height
  })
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
      win.webContents.send('pet:uiStateChanged', getPetUiState())
      const queued = pendingCommands.splice(0, pendingCommands.length)
      for (const cmd of queued) {
        win.webContents.send('pet:command', cmd)
      }
      // Pre-warm independent Chat & Context Menu windows in the background so opening is instant
      if (prewarmTimer) clearTimeout(prewarmTimer)
      prewarmTimer = setTimeout(() => {
        prewarmTimer = null
        if (petWindow && !petWindow.isDestroyed()) {
          ensurePetChatWindow()
          ensurePetMenuWindow()
        }
      }, 450)
    }
  })

  win.on('closed', () => {
    if (petWindow === win) {
      petWindow = null
      petReady = false
      isDragging = false
      dragState = null
      overlayActive = false
      stopCursorLoop()
      destroyAuxWindows()
      detachDisplayListeners()
      rescheduleReminderTimer()
      broadcastState()
    }
  })

  loadPetView(win, 'pet')
  attachDisplayListeners()
  startCursorLoop()
  rescheduleReminderTimer()
  broadcastState()
}

function destroyAuxWindows(): void {
  if (prewarmTimer) {
    clearTimeout(prewarmTimer)
    prewarmTimer = null
  }
  if (bubbleDismissTimer) {
    clearTimeout(bubbleDismissTimer)
    bubbleDismissTimer = null
  }
  chatOpen = false
  pendingShowChat = false
  menuOpen = false
  pendingShowMenu = false
  notifyQueue.clear()
  currentBubble = null
  pendingShowBubble = false
  currentHeldFiles = []

  for (const ref of [petChatWindow, petMenuWindow, petBubbleWindow]) {
    if (ref && !ref.isDestroyed()) {
      try {
        ref.destroy()
      } catch {
        // Ignore cleanup errors
      }
    }
  }
  petChatWindow = null
  petMenuWindow = null
  petBubbleWindow = null
  chatWindowReady = false
  menuWindowReady = false
  bubbleWindowReady = false
}

function destroyPetWindow(): void {
  stopCursorLoop()
  detachDisplayListeners()
  if (reminderTimer) {
    clearInterval(reminderTimer)
    reminderTimer = null
  }
  pendingCommands = []
  petReady = false
  isDragging = false
  dragState = null
  overlayActive = false
  destroyAuxWindows()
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
  const customModels = getModelRepository().list()
  const mergedRaw: Partial<PetConfig> = { ...prev, ...patch, windowBoundsVersion: PET_BOUNDS_VERSION }

  // Keep per-pet persona map in sync when callers update aiSystemPrompt directly
  if (patch.petPersonas === undefined && patch.aiSystemPrompt !== undefined && patch.activeModelId === undefined) {
    const personas = normalizePetPersonasMap(prev.petPersonas)
    const activeIdentity = resolveActivePetIdentity(prev, customModels)
    const trimmedPrompt = String(patch.aiSystemPrompt || '').trim().slice(0, 2000)
    const cur = { ...(personas[activeIdentity.modelKey] || {}) }
    if (!trimmedPrompt || trimmedPrompt === activeIdentity.defaultSystemPrompt) {
      delete cur.customSystemPrompt
    } else {
      cur.customSystemPrompt = trimmedPrompt
    }
    if (cur.customName || cur.customSystemPrompt) {
      personas[activeIdentity.modelKey] = cur
    } else {
      delete personas[activeIdentity.modelKey]
    }
    mergedRaw.petPersonas = personas
  }

  const next = normalizeConfig(mergedRaw)
  const resolvedIdentity = resolveActivePetIdentity(next, customModels)
  next.aiSystemPrompt = resolvedIdentity.systemPrompt
  petConfig = next
  saveConfig()

  if (next.enabled && (!petWindow || petWindow.isDestroyed())) {
    createPetWindow()
  } else if (!next.enabled && petWindow && !petWindow.isDestroyed()) {
    destroyPetWindow()
  } else if (petWindow && !petWindow.isDestroyed()) {
    if (prev.alwaysOnTop !== next.alwaysOnTop) {
      applyAlwaysOnTopToAll(next.alwaysOnTop)
    }
    // Dynamically resize the tight pet window when user changes scale, keeping Manbo's feet grounded!
    if (prev.scale !== next.scale) {
      const curBounds = petWindow.getBounds()
      const nextSize = computePetWindowSize(next.scale)
      const anchorCenterX = curBounds.x + curBounds.width * 0.5
      const anchorBottomY = curBounds.y + curBounds.height
      const resizedBounds: RectLike = {
        x: Math.round(anchorCenterX - nextSize.width * 0.5),
        y: Math.round(anchorBottomY - nextSize.height),
        width: nextSize.width,
        height: nextSize.height
      }
      applyWindowBounds(petWindow, resizedBounds)
      next.windowX = resizedBounds.x
      next.windowY = resizedBounds.y
      saveConfig()
      repositionOpenAuxWindows()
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
    const identity = resolveActivePetIdentity(snapshot.config, snapshot.customModels)
    sendPetCommand({ type: 'set-anim', anim: 'wave' })
    sendPetCommand({
      type: 'say',
      text: `主人好呀！我是${identity.displayName}~ 双击我可以聊天，右键可以换舞蹈和动作，空白处不会挡住操作哦！`,
      durationMs: 7000
    })
  }
  return snapshot
}

export function resetPetPosition(): PetSnapshot {
  const cfg = loadConfig()
  const bounds = computeDefaultWindowPosition(cfg.scale)
  cfg.windowX = bounds.x
  cfg.windowY = bounds.y
  cfg.windowBoundsVersion = PET_BOUNDS_VERSION
  saveConfig()

  if (petWindow && !petWindow.isDestroyed()) {
    applyWindowBounds(petWindow, bounds)
    repositionOpenAuxWindows()
  }
  broadcastState()
  return getPetSnapshot()
}

export function setPetChatOpen(open: boolean, options?: { focus?: boolean }): void {
  const next = Boolean(open)
  if (!next) {
    pendingShowChat = false
    if (chatOpen) {
      chatOpen = false
      hidePopupWindow(petChatWindow)
      broadcastUiState()
    }
    return
  }

  if (!petWindow || petWindow.isDestroyed()) return
  closePetMenuWindow()
  dismissPetBubbleWindow(true)

  const focus = options?.focus !== false
  chatOpen = true
  ensurePetChatWindow()
  if (chatWindowReady) {
    showReadyChatWindow(focus)
  } else {
    pendingShowChat = true
    pendingFocusChat = focus
  }
  broadcastUiState()
}

export function togglePetChatWindow(): void {
  setPetChatOpen(!chatOpen, { focus: true })
}

export function sendPetChatPrompt(text: string, options?: { autoSend?: boolean }): void {
  const clean = String(text || '').trim()
  if (!clean) return
  if (!petWindow || petWindow.isDestroyed()) {
    const cfg = loadConfig()
    if (!cfg.enabled) {
      updatePetConfig({ enabled: true })
    } else {
      createPetWindow()
    }
  }
  const event: PetPromptEvent = {
    id: ++chatPromptSeq,
    text: clean,
    autoSend: Boolean(options?.autoSend)
  }
  setPetChatOpen(true, { focus: true })
  if (chatWindowReady && petChatWindow && !petChatWindow.isDestroyed()) {
    petChatWindow.webContents.send('pet:incomingPrompt', event)
  } else {
    pendingChatPrompt = event
  }
}

export function resizePetChatWindow(width: number, height: number): void {
  const w = clamp(Math.round(Number(width) || DEFAULT_CHAT_SIZE.width), 280, 560)
  const h = clamp(Math.round(Number(height) || DEFAULT_CHAT_SIZE.height), 180, 640)
  if (chatWinSize.width === w && chatWinSize.height === h) return
  chatWinSize = { width: w, height: h }
  if (petChatWindow && !petChatWindow.isDestroyed() && petWindow && !petWindow.isDestroyed()) {
    // Also pre-size while hidden so showReadyChatWindow() never resizes during show()
    const bounds = computeChatWindowBounds(petWindow.getBounds(), chatWinSize, getAllWorkAreas())
    applyWindowBounds(petChatWindow, bounds)
  }
}

export function openPetMenuWindow(screenX?: number, screenY?: number): void {
  if (!petWindow || petWindow.isDestroyed()) return
  const cursor =
    typeof screenX === 'number' &&
    Number.isFinite(screenX) &&
    typeof screenY === 'number' &&
    Number.isFinite(screenY)
      ? { x: Math.round(screenX), y: Math.round(screenY) }
      : screen.getCursorScreenPoint()

  lastMenuCursor = cursor
  menuOpen = true
  ensurePetMenuWindow()
  if (menuWindowReady) {
    showReadyMenuWindow()
  } else {
    pendingShowMenu = true
  }
  broadcastUiState()
}

export function closePetMenuWindow(): void {
  pendingShowMenu = false
  hidePopupWindow(petMenuWindow)
  if (menuOpen) {
    menuOpen = false
    broadcastUiState()
  }
}

export function resizePetMenuWindow(width: number, height: number): void {
  const w = clamp(Math.round(Number(width) || DEFAULT_MENU_SIZE.width), 200, 360)
  const h = clamp(Math.round(Number(height) || DEFAULT_MENU_SIZE.height), 180, 640)
  if (menuWinSize.width === w && menuWinSize.height === h) return
  menuWinSize = { width: w, height: h }
  if (petMenuWindow && !petMenuWindow.isDestroyed()) {
    // Also pre-size while hidden so showReadyMenuWindow() never resizes during show()
    const bounds = computeMenuWindowBounds(
      lastMenuCursor,
      menuWinSize,
      getAllWorkAreas(),
      petWindow && !petWindow.isDestroyed() ? petWindow.getBounds() : null
    )
    applyWindowBounds(petMenuWindow, bounds)
  }
}

function presentBubbleState(bubble: PetBubbleState, durationMs: number): void {
  if (!petWindow || petWindow.isDestroyed() || chatOpen) return
  if (bubbleDismissTimer) {
    clearTimeout(bubbleDismissTimer)
    bubbleDismissTimer = null
  }
  currentBubble = bubble
  ensurePetBubbleWindow()
  if (bubbleWindowReady && petBubbleWindow && !petBubbleWindow.isDestroyed()) {
    petBubbleWindow.webContents.send('pet:bubbleChanged', currentBubble)
    showReadyBubbleWindow()
  } else {
    pendingShowBubble = true
  }
  const safeDur = clamp(Math.round(Number(durationMs) || 5200), 1200, 30000)
  bubbleDismissTimer = setTimeout(() => {
    bubbleDismissTimer = null
    dismissPetBubbleWindow(false)
  }, safeDur)
}

function applyPetReaction(
  expression?: PetExpressionId | null,
  anim?: PetAnimState,
  expressionDurationMs = 4200
): void {
  if (!petWindow || petWindow.isDestroyed()) return
  if (expression) {
    sendPetCommand({
      type: 'set-expression',
      expression,
      durationMs: clamp(Math.round(expressionDurationMs), 1000, 15000)
    })
  }
  // Never rudely interrupt dance, sleep, or hold_file with notification animations
  if (anim && currentAnimState === 'idle') {
    sendPetCommand({
      type: 'set-anim',
      anim,
      loop: false,
      duration: anim === 'thinking' ? 2.6 : 2.1
    })
  }
}

export function showPetBubbleWindow(text: string, durationMs = 5200): void {
  const clean = String(text || '').trim()
  if (!clean || !petWindow || petWindow.isDestroyed() || chatOpen) return
  notifyQueue.clear()
  presentBubbleState({ id: ++bubbleSeq, text: clean }, durationMs)
}

export function dismissPetBubbleWindow(clearQueue = false): void {
  pendingShowBubble = false
  if (bubbleDismissTimer) {
    clearTimeout(bubbleDismissTimer)
    bubbleDismissTimer = null
  }
  if (clearQueue) {
    notifyQueue.clear()
    currentBubble = null
    if (petBubbleWindow && !petBubbleWindow.isDestroyed()) {
      petBubbleWindow.webContents.send('pet:bubbleChanged', null)
      hidePopupWindow(petBubbleWindow)
    }
    return
  }

  const cfg = loadConfig()
  const next = notifyQueue.advance(Date.now(), cfg.pluginNotificationPrivacyMode === true)
  if (next && petWindow && !petWindow.isDestroyed() && !chatOpen) {
    presentBubbleState(next.bubble, next.durationMs)
    applyPetReaction(next.reaction.expression, next.reaction.anim, next.reaction.expressionDurationMs)
    return
  }

  currentBubble = null
  if (petBubbleWindow && !petBubbleWindow.isDestroyed()) {
    petBubbleWindow.webContents.send('pet:bubbleChanged', null)
    hidePopupWindow(petBubbleWindow)
  }
}

export function resizePetBubbleWindow(width: number, height: number): void {
  const w = clamp(Math.round(Number(width) || DEFAULT_BUBBLE_SIZE.width), 120, 360)
  const h = clamp(Math.round(Number(height) || DEFAULT_BUBBLE_SIZE.height), 56, 320)
  if (bubbleWinSize.width === w && bubbleWinSize.height === h) return
  bubbleWinSize = { width: w, height: h }
  if (
    currentBubble &&
    !chatOpen &&
    petBubbleWindow &&
    !petBubbleWindow.isDestroyed() &&
    petWindow &&
    !petWindow.isDestroyed()
  ) {
    const bounds = computeBubbleWindowBounds(petWindow.getBounds(), bubbleWinSize, getAllWorkAreas())
    applyWindowBounds(petBubbleWindow, bounds)
    enforceWindowZOrder(petBubbleWindow, 1)
  }
}

async function executeBubbleAction(action: PetBubbleAction): Promise<boolean> {
  const kind = action.kind || 'plugin-action'
  if (kind === 'dismiss') return true

  if (kind === 'open-path' && action.targetPath) {
    const err = await shell.openPath(action.targetPath)
    return !err
  }
  if (kind === 'show-in-folder' && action.targetPath) {
    shell.showItemInFolder(action.targetPath)
    return true
  }
  if (kind === 'open-url' && action.url && /^https?:\/\//i.test(action.url)) {
    await shell.openExternal(action.url)
    return true
  }
  if (kind === 'open-plugin' && action.pluginId) {
    callbacks?.onOpenPluginAction?.(action.pluginId, undefined, undefined, true)
    return true
  }
  if (kind === 'plugin-action' && action.pluginId) {
    const actId = action.actionId || action.id
    const deliveredBg =
      callbacks?.onBackgroundPluginAction?.(action.pluginId, actId, action.payload) ?? false
    if (action.focusWindow !== false || !deliveredBg) {
      callbacks?.onOpenPluginAction?.(
        action.pluginId,
        actId,
        action.payload,
        action.focusWindow !== false
      )
    }
    return true
  }
  return false
}

export async function invokePetBubbleAction(bubbleId: number, actionId: string): Promise<boolean> {
  const action =
    notifyQueue.findActiveAction(bubbleId, actionId) ??
    (currentBubble?.id === bubbleId
      ? currentBubble.actions?.find((a) => a.id === actionId) ?? null
      : null)
  if (!action) return false
  dismissPetBubbleWindow(false)
  try {
    return await executeBubbleAction(action)
  } catch {
    return false
  }
}

export function getPetPluginStatus(pluginId?: string): PetPluginStatus {
  const cfg = loadConfig()
  const customModels = getModelRepository().list()
  const identity = resolveActivePetIdentity(cfg, customModels)
  const mutedList = cfg.mutedNotificationPlugins ?? []
  return {
    enabled: Boolean(cfg.enabled),
    windowOpen: Boolean(petWindow && !petWindow.isDestroyed()),
    petName: identity.displayName,
    pluginNotificationsEnabled: cfg.pluginNotificationsEnabled !== false,
    privacyMode: cfg.pluginNotificationPrivacyMode === true,
    muted: Boolean(pluginId && mutedList.includes(pluginId))
  }
}

export function reactPetFromPlugin(req: PetReactRequest): boolean {
  const cfg = loadConfig()
  if (!cfg.enabled || !petWindow || petWindow.isDestroyed()) return false
  if (req.pluginId) {
    if (cfg.pluginNotificationsEnabled === false) return false
    if ((cfg.mutedNotificationPlugins ?? []).includes(req.pluginId)) return false
  }
  const reaction = resolveToneReaction('info', req.expression ?? undefined, req.anim)
  applyPetReaction(
    req.expression === null ? null : req.expression ?? reaction.expression,
    req.anim,
    req.durationMs ?? reaction.expressionDurationMs
  )
  return true
}

export function notifyPetFromPlugin(req: PetNotifyRequest): PetNotifyResult {
  const cfg = loadConfig()
  const outcome = notifyQueue.enqueue(req, {
    now: Date.now(),
    petWindowReady: Boolean(cfg.enabled && petWindow && !petWindow.isDestroyed()),
    chatOpen,
    pluginNotificationsEnabled: cfg.pluginNotificationsEnabled !== false,
    privacyMode: cfg.pluginNotificationPrivacyMode === true,
    mutedPlugins: cfg.mutedNotificationPlugins ?? []
  })

  if (outcome.display) {
    presentBubbleState(outcome.display.bubble, outcome.display.durationMs)
    applyPetReaction(
      outcome.display.reaction.expression,
      outcome.display.reaction.anim,
      outcome.display.reaction.expressionDurationMs
    )
  } else if (outcome.updatedActiveBubble && currentBubble) {
    currentBubble = outcome.updatedActiveBubble
    if (bubbleWindowReady && petBubbleWindow && !petBubbleWindow.isDestroyed()) {
      petBubbleWindow.webContents.send('pet:bubbleChanged', currentBubble)
    }
  } else if (outcome.fallbackNotification) {
    const fb = outcome.fallbackNotification
    try {
      if (Notification.isSupported()) {
        const n = new Notification({ title: fb.title, body: fb.body })
        n.on('click', () => {
          if (fb.action) {
            void executeBubbleAction(fb.action)
          } else if (fb.pluginId) {
            callbacks?.onOpenPluginAction?.(fb.pluginId, undefined, undefined, true)
          } else {
            const win = callbacks?.getMainWindow()
            if (win && !win.isDestroyed()) {
              if (win.isMinimized()) win.restore()
              win.show()
              win.focus()
            }
          }
        })
        n.show()
      }
    } catch {
      // Ignore OS notification failures
    }
  }

  return outcome.result
}

export function syncPetRuntimeState(patch: {
  animState?: PetAnimState
  activeExpr?: PetExpressionId
}): void {
  let changed = false
  if (patch.animState && patch.animState !== currentAnimState) {
    currentAnimState = patch.animState
    changed = true
  }
  if (patch.activeExpr && patch.activeExpr !== currentActiveExpr) {
    currentActiveExpr = patch.activeExpr
    changed = true
  }
  if (changed) {
    broadcastUiState()
  }
}

export function setPetHeldFiles(
  files: PetDroppedFileInfo[],
  options?: { openChat?: boolean; announce?: boolean }
): void {
  currentHeldFiles = Array.isArray(files) ? files.map((f) => ({ ...f })) : []
  const payload: PetHeldFilesEvent = {
    files: currentHeldFiles.map((f) => ({ ...f })),
    announce: Boolean(options?.announce)
  }
  if (options?.openChat && currentHeldFiles.length > 0) {
    setPetChatOpen(true, { focus: true })
  }
  forEachPetChildWindow((win) => {
    win.webContents.send('pet:heldFilesChanged', payload)
  })
  broadcastUiState()
}

export function sendPetCommand(command: PetCommandEvent): boolean {
  const cfg = loadConfig()
  if (!cfg.enabled) return false
  if (!petWindow || petWindow.isDestroyed()) {
    createPetWindow()
  }
  if (command.type === 'toggle-chat') {
    togglePetChatWindow()
    return true
  }
  if (command.type === 'say' && command.text) {
    showPetBubbleWindow(command.text, command.durationMs ?? 5500)
    return true
  }
  if (command.type === 'trigger-reminder') {
    const msg = cfg.reminderMessage || '休息一下、喝口水啦~'
    showPetBubbleWindow(`⏰ 主人，该${msg}`, 8000)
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
      return {
        ok: false,
        filePath: cleanPath,
        error: '目标路径是文件夹，请改用 agent_list_dir 查看目录'
      }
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
  closePetMenuWindow()
  const pt = screen.getCursorScreenPoint()
  const [winX, winY] = petWindow.getPosition()
  const baseSize = computePetWindowSize(cfg.scale)
  const scaleFactor = screen.getDisplayNearestPoint(pt)?.scaleFactor ?? 1
  isDragging = true
  dragState = createPetDragState(pt, { x: winX, y: winY }, baseSize, scaleFactor)
  appliedWindowLogicalSize.set(petWindow, {
    width: dragState.baseWidth,
    height: dragState.baseHeight
  })
  applyIgnoreMouse(false)
}

export function movePetDrag(): void {
  if (!isDragging || !dragState || !petWindow || petWindow.isDestroyed()) return
  const pt = screen.getCursorScreenPoint()
  const scaleFactor = screen.getDisplayNearestPoint(pt)?.scaleFactor ?? dragState.scaleFactor
  const plan = stepPetDrag(dragState, pt, scaleFactor)
  if (!plan.moved) return

  if (plan.scaleChanged) {
    applyWindowBounds(
      petWindow,
      {
        x: plan.x,
        y: plan.y,
        width: plan.width,
        height: plan.height
      },
      { forceResize: true }
    )
  } else {
    // Pass fixed logical width/height directly to setBounds; never use setPosition() or
    // re-read getBounds() width/height on Windows fractional DPI (125%/150%/175%).
    petWindow.setBounds({
      x: plan.x,
      y: plan.y,
      width: plan.width,
      height: plan.height
    })
  }

  // Keep open independent chat/bubble smoothly tracking Manbo while staying inside one monitor!
  repositionOpenAuxWindows({
    x: plan.x,
    y: plan.y,
    width: plan.width,
    height: plan.height
  })
}

export function endPetDrag(): void {
  if (!isDragging) return
  isDragging = false
  const finalState = dragState
  dragState = null
  if (petWindow && !petWindow.isDestroyed()) {
    const bounds = finalState
      ? { x: finalState.lastWinX, y: finalState.lastWinY }
      : petWindow.getBounds()
    const cfg = loadConfig()
    cfg.windowX = bounds.x
    cfg.windowY = bounds.y
    cfg.windowBoundsVersion = PET_BOUNDS_VERSION
    saveConfig()
    repositionOpenAuxWindows()
  }
}

export function openPetSettingsInMain(tab: 'pet' | 'ai' | 'mcp' = 'pet'): void {
  callbacks?.onOpenMainSettings?.(tab)
}

export function notifyPetAiConfigChanged(snapshot: AiConfigSnapshot): void {
  forEachPetChildWindow((win) => {
    win.webContents.send('ai:configChanged', snapshot)
  })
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

export function listPetCustomModels(): PetCustomModelEntry[] {
  return getModelRepository().list()
}

function finalizeImportedModel(
  outcome: ReturnType<PetModelRepository['importFromBuffer']>,
  options?: { activate?: boolean; yawOffsetDeg?: number }
): PetModelImportResult {
  if (!outcome.ok) {
    return { ok: false, error: outcome.error }
  }
  const shouldActivate = options?.activate !== false
  let snapshot: PetSnapshot
  if (shouldActivate) {
    const patch: Partial<PetConfig> = { activeModelId: outcome.entry.id }
    if (typeof options?.yawOffsetDeg === 'number' && Number.isFinite(options.yawOffsetDeg)) {
      patch.customModelYawDeg = Math.max(-180, Math.min(180, Math.round(options.yawOffsetDeg)))
    }
    snapshot = updatePetConfig(patch)
  } else {
    broadcastState()
    snapshot = getPetSnapshot()
  }
  return {
    ok: true,
    deduplicated: outcome.deduplicated,
    entry: outcome.entry,
    snapshot
  }
}

export async function pickAndImportPetGlbModel(): Promise<PetModelImportResult> {
  const mainWin = callbacks?.getMainWindow()
  const dialogOptions: Electron.OpenDialogOptions = {
    title: '选择 3D 桌宠模型 (.glb)',
    properties: ['openFile'],
    filters: [{ name: 'glTF Binary 3D 模型', extensions: ['glb'] }]
  }
  const picked =
    mainWin && !mainWin.isDestroyed()
      ? await dialog.showOpenDialog(mainWin, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions)

  if (picked.canceled || picked.filePaths.length === 0) {
    return { ok: false, canceled: true }
  }
  return importPetGlbFromPath(picked.filePaths[0])
}

export function importPetGlbFromPath(
  filePath: string,
  displayName?: string
): PetModelImportResult {
  const outcome = getModelRepository().importFromPath(filePath, displayName)
  return finalizeImportedModel(outcome)
}

export function importPetGlbFromBytes(
  rawBytes: Uint8Array,
  fileName: string,
  options?: { activate?: boolean; yawOffsetDeg?: number }
): PetModelImportResult {
  const outcome = getModelRepository().importFromBuffer(rawBytes, fileName)
  return finalizeImportedModel(outcome, options)
}

export function selectPetModel(modelId: string | null): PetSnapshot {
  if (!modelId) {
    return updatePetConfig({ activeModelId: null })
  }
  const found = getModelRepository().resolveById(modelId)
  return updatePetConfig({ activeModelId: found ? found.id : null })
}

export function deletePetCustomModel(modelId: string): PetSnapshot {
  const repo = getModelRepository()
  const cfg = loadConfig()
  repo.delete(modelId)
  const nextPersonas = normalizePetPersonasMap(cfg.petPersonas)
  const hadPersona = Boolean(nextPersonas[modelId])
  if (hadPersona) {
    delete nextPersonas[modelId]
  }
  if (cfg.activeModelId === modelId) {
    return updatePetConfig({ activeModelId: null, petPersonas: nextPersonas })
  }
  if (hadPersona) {
    return updatePetConfig({ petPersonas: nextPersonas })
  }
  broadcastState()
  return getPetSnapshot()
}
