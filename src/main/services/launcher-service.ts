import { app, BrowserWindow, screen } from 'electron'
import path from 'node:path'
import type { LauncherExecuteResult, LauncherResultItem } from '@shared/types'
import { copyClipboardItem, copyPlainTextAndRecord, searchClipboardHistory } from './clipboard-service'
import { scanExternalPlugins } from './external-plugins'
import { runPluginAction } from './hotkey-service'
import {
  computeLauncherBounds,
  evaluateInstantQuery,
  parseLauncherQuery
} from './launcher-core'
import { sendPetChatPrompt, setPetChatOpen } from './pet-service'
import { getPluginDataStore } from './plugin-store-service'
import { dispatchTransfer } from './transfer-service'

interface LauncherServiceHooks {
  getMainWindow: () => BrowserWindow | null
  onOpenPlugin: (pluginId: string) => void
  onOpenSettings: (tab?: string) => void
  onOpenMarket: () => void
  onStartScreenshot?: () => void
}

const BUILTIN_PLUGIN_CATALOG: { id: string; name: string; desc: string; keywords: string[] }[] = [
  { id: 'clipboard-history', name: '剪贴板历史', desc: '200MB 文本/图片/文件历史与 AI 加工', keywords: ['clipboard', 'cb', '剪贴板', '历史'] },
  { id: 'screen-recorder', name: '屏幕录制', desc: '高帧率录屏与区域/窗口采集', keywords: ['screen', 'record', '录屏', '视频'] },
  { id: 'audio-recorder', name: '音频录制', desc: '麦克风与系统内录、响度标准化', keywords: ['audio', 'mic', '录音', '音频'] },
  { id: 'video-to-gif', name: '视频转 GIF', desc: '高质量 FFmpeg 视频转透明/循环动图', keywords: ['gif', 'video', '动图'] },
  { id: 'audio-extractor', name: '音频提取', desc: '从视频无损或转码提取音轨', keywords: ['audio', 'mp3', '提取音频'] },
  { id: 'video-cover', name: '视频封面截取', desc: '逐帧抽取高清视频封面', keywords: ['cover', 'frame', '封面', '截帧'] },
  { id: 'json-studio', name: 'JSON 工作台', desc: '格式化、树视图、键排序与 TS 类型生成', keywords: ['json', 'format', 'ts'] },
  { id: 'codec-kit', name: '编解码工具箱', desc: 'Base64 / URL / JWT / 时间戳 / 哈希', keywords: ['codec', 'base64', 'jwt', 'md5', 'sha'] },
  { id: 'dev-env-inspector', name: '开发环境巡检', desc: 'Node / Python / uv / FFmpeg 环境检测', keywords: ['env', 'node', 'python', 'uv'] },
  { id: 'python-lab', name: 'Python 实验台', desc: 'uv 内联依赖运行 Python 脚本', keywords: ['python', 'py', 'uv', '脚本'] }
]

const LAUNCHER_SIZE = { width: 660, height: 470 }

let hooks: LauncherServiceHooks | null = null
let launcherWin: BrowserWindow | null = null
let launcherReady = false
let pendingShow = false
let pendingInitialQuery: string | undefined
let lastOpenedAt = 0

export function initLauncherService(nextHooks: LauncherServiceHooks): void {
  hooks = nextHooks
}

function loadLauncherView(win: BrowserWindow): void {
  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    const base = process.env['ELECTRON_RENDERER_URL'].replace(/\/+$/, '')
    void win.loadURL(`${base}/index.html#launcher`)
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'), { hash: 'launcher' })
  }
}

function ensureLauncherWindow(): BrowserWindow {
  if (launcherWin && !launcherWin.isDestroyed()) return launcherWin

  const workAreas = screen.getAllDisplays().map((d) => d.workArea)
  const initialBounds = computeLauncherBounds(screen.getCursorScreenPoint(), workAreas, LAUNCHER_SIZE)
  launcherReady = false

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
    alwaysOnTop: true,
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

  launcherWin = win
  win.setAlwaysOnTop(true, 'screen-saver')
  if (process.platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  }

  win.on('blur', () => {
    if (Date.now() - lastOpenedAt > 180) {
      hideLauncherWindow()
    }
  })

  win.webContents.once('did-finish-load', () => {
    launcherReady = true
    if (win.isDestroyed()) return
    if (pendingShow) {
      pendingShow = false
      const q = pendingInitialQuery
      pendingInitialQuery = undefined
      showReadyLauncher(q)
    }
  })

  win.on('closed', () => {
    if (launcherWin === win) {
      launcherWin = null
      launcherReady = false
    }
  })

  loadLauncherView(win)
  return win
}

function showReadyLauncher(initialQuery?: string): void {
  if (!launcherWin || launcherWin.isDestroyed()) return
  const workAreas = screen.getAllDisplays().map((d) => d.workArea)
  const bounds = computeLauncherBounds(screen.getCursorScreenPoint(), workAreas, LAUNCHER_SIZE)
  launcherWin.setBounds(bounds)
  lastOpenedAt = Date.now()
  launcherWin.show()
  launcherWin.focus()
  launcherWin.webContents.send('launcher:opened', { query: initialQuery ?? '' })
}

export function openLauncherWindow(initialQuery?: string): void {
  ensureLauncherWindow()
  if (launcherReady) {
    showReadyLauncher(initialQuery)
  } else {
    pendingShow = true
    pendingInitialQuery = initialQuery
  }
}

export function hideLauncherWindow(): void {
  pendingShow = false
  if (launcherWin && !launcherWin.isDestroyed() && launcherWin.isVisible()) {
    launcherWin.hide()
  }
}

export function toggleLauncherWindow(initialQuery?: string): void {
  if (launcherWin && !launcherWin.isDestroyed() && launcherWin.isVisible()) {
    hideLauncherWindow()
  } else {
    openLauncherWindow(initialQuery)
  }
}

export function prewarmLauncherWindow(): void {
  ensureLauncherWindow()
}

export function disposeLauncherService(): void {
  if (launcherWin && !launcherWin.isDestroyed()) {
    try {
      launcherWin.destroy()
    } catch {
      // Ignore
    }
  }
  launcherWin = null
  launcherReady = false
}

function matchesText(haystack: string, tokens: string[]): boolean {
  if (tokens.length === 0) return true
  const low = haystack.toLowerCase()
  return tokens.every((t) => low.includes(t))
}

export async function queryLauncherItems(rawQuery: string): Promise<LauncherResultItem[]> {
  const parsed = parseLauncherQuery(rawQuery)
  const tokens = parsed.term
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
  const results: LauncherResultItem[] = []

  // 1. Direct Manbo AI mode (`@曼波 ...` or `ai ...`)
  if (parsed.mode === 'manbo') {
    results.push({
      id: 'manbo:direct',
      category: 'manbo',
      title: parsed.term ? `让曼波执行：${parsed.term}` : '打开曼波独立对话窗',
      subtitle: '通过曼波自主 Agent 调动全局 AI 与已放行 MCP 工具直接执行',
      badge: '曼波 Agent',
      actionKind: 'ask-manbo',
      prompt: parsed.term
    })
    return results
  }

  // 2. Instant zero-latency utilities (calculator / timestamp / UUID / Base64 / URL)
  if (parsed.mode === 'all' && parsed.term) {
    results.push(...evaluateInstantQuery(parsed.term))
  }

  // 3. Clipboard History search (`cb ...` or integrated in `all`)
  if (parsed.mode === 'clipboard' || (parsed.mode === 'all' && parsed.term.length >= 2)) {
    const clipLimit = parsed.mode === 'clipboard' ? 15 : 4
    const clipItems = searchClipboardHistory({
      query: parsed.term || undefined,
      limit: clipLimit
    })
    for (const item of clipItems) {
      results.push({
        id: `clip:${item.id}`,
        category: 'clipboard',
        title: item.preview.replace(/\s+/g, ' ').slice(0, 72) || `[${item.kind}]`,
        subtitle: `剪贴板历史 · ${item.kind} · 回车回填剪贴板（Tab 发送到插件/曼波）`,
        badge: item.pinned ? '置顶剪贴板' : '剪贴板',
        actionKind: 'clipboard',
        clipboardId: item.id,
        copyText: item.text
      })
    }
    if (parsed.mode === 'clipboard') return results
  }

  // 4. Unified Plugin Storage full-text search (`kv ...` or integrated in `all`)
  if (parsed.mode === 'storage' || (parsed.mode === 'all' && parsed.term.length >= 2)) {
    const hits = getPluginDataStore().search(parsed.term, {
      limit: parsed.mode === 'storage' ? 15 : 4
    })
    for (const h of hits) {
      results.push({
        id: `storage:${h.scope}:${h.key}`,
        category: 'storage',
        title: h.title,
        subtitle: `${h.scope} / ${h.key}${h.snippet ? ` · ${h.snippet}` : ''}`,
        badge: '统一数据',
        actionKind: 'storage-item',
        storageScope: h.scope,
        storageKey: h.key,
        copyText: h.snippet
      })
    }
    if (parsed.mode === 'storage') return results
  }

  // 5. Built-in + External plugins & declared quickActions
  const extSnap = await scanExternalPlugins()
  const externalPlugins = extSnap.plugins || []

  for (const bp of BUILTIN_PLUGIN_CATALOG) {
    const hay = `${bp.id} ${bp.name} ${bp.desc} ${bp.keywords.join(' ')}`
    if (matchesText(hay, tokens)) {
      results.push({
        id: `plugin:${bp.id}`,
        category: 'plugin',
        title: bp.name,
        subtitle: bp.desc,
        badge: '内置插件',
        actionKind: 'open-plugin',
        pluginId: bp.id
      })
    }
  }

  for (const ep of externalPlugins) {
    const hay = `${ep.id} ${ep.name} ${ep.description || ''} ${(ep.keywords || []).join(' ')}`
    if (matchesText(hay, tokens)) {
      results.push({
        id: `plugin:${ep.id}`,
        category: 'plugin',
        title: ep.name,
        subtitle: ep.description || `外部插件 v${ep.version}`,
        badge: '外部插件',
        actionKind: 'open-plugin',
        pluginId: ep.id
      })
    }
    // Declared plugin quickActions & actions
    for (const qa of ep.quickActions || []) {
      const qHay = `${ep.name} ${qa.title} ${qa.description || ''} ${(qa.keywords || []).join(' ')}`
      if (matchesText(qHay, tokens)) {
        results.push({
          id: `qa:${ep.id}:${qa.id}`,
          category: 'action',
          title: `${ep.name} · ${qa.title}`,
          subtitle: qa.description || '快捷动作',
          badge: '插件动作',
          actionKind: 'plugin-action',
          pluginId: ep.id,
          actionId: qa.actionId || qa.id
        })
      }
    }
    for (const act of ep.actions || []) {
      const aHay = `${ep.name} ${act.name} ${act.description || ''}`
      if (tokens.length > 0 && matchesText(aHay, tokens)) {
        results.push({
          id: `act:${ep.id}:${act.id}`,
          category: 'action',
          title: `${ep.name} · ${act.name}`,
          subtitle: act.description || (act.mode === 'background' ? '后台静默动作' : '界面动作'),
          badge: act.mode === 'background' ? '静默动作' : '快捷动作',
          actionKind: 'plugin-action',
          pluginId: ep.id,
          actionId: act.id
        })
      }
    }
  }

  // 6. System quick commands
  const systemItems: LauncherResultItem[] = [
    {
      id: 'sys:manbo-chat',
      category: 'manbo',
      title: '打开 3D 桌宠曼波对话',
      subtitle: '独立悬浮窗聊天与自主工具调用',
      badge: '曼波',
      actionKind: 'ask-manbo',
      prompt: ''
    },
    {
      id: 'sys:screenshot',
      category: 'system',
      title: '跨多屏框选截屏与贴图 (Alt+A)',
      subtitle: '冻结屏幕选区，支持复制、桌面置顶贴图、OCR 与问曼波',
      badge: '系统能力',
      actionKind: 'system',
      systemCommand: 'screenshot'
    },
    {
      id: 'sys:settings-storage',
      category: 'system',
      title: '安全存储与环境加密备份',
      subtitle: '管理 safeStorage 凭据库、统一插件数据与 .tbbackup 迁移',
      badge: '设置',
      actionKind: 'system',
      systemCommand: 'settings:storage'
    },
    {
      id: 'sys:market',
      category: 'system',
      title: '打开内网插件广场',
      subtitle: '浏览、一键安装与更新团队外部插件',
      badge: '广场',
      actionKind: 'system',
      systemCommand: 'market'
    }
  ]

  for (const s of systemItems) {
    if (matchesText(`${s.title} ${s.subtitle} ${s.badge || ''}`, tokens)) {
      results.push(s)
    }
  }

  // 7. Always offer "Ask Manbo" fallback when user typed non-empty freeform query
  if (parsed.term.length >= 2) {
    results.push({
      id: 'manbo:fallback',
      category: 'manbo',
      title: `问曼波：${parsed.term}`,
      subtitle: '将输入直接作为指令发给曼波 Agent 处理',
      badge: '@曼波',
      actionKind: 'ask-manbo',
      prompt: parsed.term
    })
  }

  return results.slice(0, 24)
}

function bringMainToFront(): void {
  const win = hooks?.getMainWindow()
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) win.show()
  win.focus()
}

export async function executeLauncherItem(item: LauncherResultItem): Promise<LauncherExecuteResult> {
  hideLauncherWindow()

  if (item.actionKind === 'copy' && item.copyText !== undefined) {
    await copyPlainTextAndRecord(item.copyText)
    return { ok: true, message: '已复制到剪贴板' }
  }

  if (item.actionKind === 'clipboard' && item.clipboardId) {
    const res = await copyClipboardItem(item.clipboardId)
    return { ok: res.ok, message: res.ok ? '已回填到系统剪贴板' : undefined, error: res.error }
  }

  if (item.actionKind === 'storage-item' && item.storageScope && item.storageKey) {
    const entry = getPluginDataStore().get(item.storageScope, item.storageKey)
    if (entry) {
      const text = typeof entry.value === 'string' ? entry.value : JSON.stringify(entry.value, null, 2)
      await copyPlainTextAndRecord(text)
      return { ok: true, message: `已复制 ${entry.title || entry.key}` }
    }
    return { ok: false, error: '该存储条目不存在' }
  }

  if (item.actionKind === 'open-plugin' && item.pluginId) {
    bringMainToFront()
    hooks?.onOpenPlugin(item.pluginId)
    return { ok: true }
  }

  if (item.actionKind === 'plugin-action' && item.pluginId && item.actionId) {
    const res = await runPluginAction({
      pluginId: item.pluginId,
      actionId: item.actionId,
      mode: 'ui',
      focusWindow: true,
      label: item.title
    })
    return { ok: res.ok, message: res.message, error: res.error }
  }

  if (item.actionKind === 'ask-manbo') {
    if (item.prompt && item.prompt.trim()) {
      sendPetChatPrompt(item.prompt.trim(), { autoSend: true })
    } else {
      setPetChatOpen(true, { focus: true })
    }
    return { ok: true }
  }

  if (item.actionKind === 'system') {
    if (item.systemCommand === 'screenshot') {
      hooks?.onStartScreenshot?.()
      return { ok: true }
    }
    if (item.systemCommand === 'market') {
      bringMainToFront()
      hooks?.onOpenMarket()
      return { ok: true }
    }
    if (item.systemCommand?.startsWith('settings:')) {
      bringMainToFront()
      hooks?.onOpenSettings(item.systemCommand.slice('settings:'.length))
      return { ok: true }
    }
  }

  return { ok: false, error: '不支持的启动项动作' }
}

export async function sendLauncherItemToTarget(
  item: LauncherResultItem,
  targetId: string
): Promise<LauncherExecuteResult> {
  hideLauncherWindow()
  let text = item.copyText || item.prompt || item.title
  if (item.actionKind === 'storage-item' && item.storageScope && item.storageKey) {
    const entry = getPluginDataStore().get(item.storageScope, item.storageKey)
    if (entry) {
      text = typeof entry.value === 'string' ? entry.value : JSON.stringify(entry.value, null, 2)
    }
  }
  const res = await dispatchTransfer(targetId, { kind: 'text', text })
  return { ok: res.ok, message: res.ok ? `已发送到 ${res.label}` : undefined, error: res.error }
}
