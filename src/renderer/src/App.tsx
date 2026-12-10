import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronRight,
  Cpu,
  Download,
  FileArchive,
  LayoutGrid,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Sparkles,
  Star,
  Store,
  Sun,
  User,
  X
} from 'lucide-react'
import type {
  AiConfigSnapshot,
  ExternalPluginLoadError,
  HotkeyBinding,
  HotkeysSnapshot,
  HubAuthState,
  McpServerSnapshot,
  PetSnapshot,
  PluginActionManifest,
  PluginCategory,
  PluginPackagePreview,
  PythonEnvInfo,
  UpdateStatusSnapshot
} from '@shared/types'
import { AuthModal } from './components/AuthModal'
import { CommandPalette } from './components/CommandPalette'
import { ExternalPluginHost } from './components/ExternalPluginHost'
import { HomeView } from './components/HomeView'
import type { StudioTab } from './components/PluginStudioModal'
import { BrandLogoLoader, Button, Kbd, RuntimeBadge } from './components/ui'

const MarketplaceView = lazy(() =>
  import('./components/MarketplaceView').then((m) => ({ default: m.MarketplaceView }))
)
const PluginManagerView = lazy(() =>
  import('./components/PluginManagerView').then((m) => ({ default: m.PluginManagerView }))
)
const PluginStudioModal = lazy(() =>
  import('./components/PluginStudioModal').then((m) => ({ default: m.PluginStudioModal }))
)
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView }))
)

function ViewLoadingFallback() {
  return <BrandLogoLoader />
}
import { cn } from './lib/cn'
import { matchesAcceleratorEvent } from './lib/hotkeys'
import { getPluginIcon } from './lib/icons'
import {
  CATEGORY_META,
  loadBuiltinPlugins,
  type PluginActionTrigger,
  type RegisteredPlugin
} from './lib/plugin-registry'

type ActiveView =
  | { kind: 'home' }
  | { kind: 'market'; filter?: 'all' | 'mine' }
  | { kind: 'manager' }
  | { kind: 'settings'; tab?: 'pet' | 'hotkeys' | 'ai' | 'mcp' | 'general' }
  | { kind: 'plugin'; id: string }

const FAVORITES_KEY = 'toolbox.favorites.v1'
const THEME_KEY = 'toolbox.theme.v1'
const SIDEBAR_COLLAPSED_KEY = 'toolbox.sidebar.collapsed.v1'
const SIDEBAR_GROUPS_KEY = 'toolbox.sidebar.groups.v1'

function BrandMark() {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 16 16"
      fill="none"
      className="shrink-0 text-[var(--text-1)]"
      aria-hidden="true"
    >
      <rect x="1.2" y="1.2" width="5.8" height="5.8" rx="1.5" fill="currentColor" />
      <rect
        x="9"
        y="1.2"
        width="5.8"
        height="5.8"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.2"
        opacity="0.45"
      />
      <circle cx="11.9" cy="4.1" r="1.45" fill="#f59e0b" />
      <rect
        x="1.2"
        y="9"
        width="5.8"
        height="5.8"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.2"
        opacity="0.45"
      />
      <rect x="9" y="9" width="5.8" height="5.8" rx="1.5" fill="currentColor" opacity="0.88" />
    </svg>
  )
}

export default function App() {
  const builtinPlugins = useMemo(() => loadBuiltinPlugins(), [])
  const [externalPlugins, setExternalPlugins] = useState<RegisteredPlugin[]>([])
  const [pluginsDir, setPluginsDir] = useState('')
  const [externalErrors, setExternalErrors] = useState<ExternalPluginLoadError[]>([])
  const [pythonEnv, setPythonEnv] = useState<PythonEnvInfo | null>(null)
  const [reloading, setReloading] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [studioOpen, setStudioOpen] = useState(false)
  const [studioTab, setStudioTab] = useState<StudioTab>('prompt')
  const [dropPreview, setDropPreview] = useState<PluginPackagePreview | null>(null)
  const [globalPluginDrag, setGlobalPluginDrag] = useState(false)
  const [openTabs, setOpenTabs] = useState<string[]>([])
  const [activeView, setActiveView] = useState<ActiveView>({ kind: 'home' })
  const [toast, setToast] = useState<string | null>(null)
  const [updateStatus, setUpdateStatus] = useState<UpdateStatusSnapshot | null>(null)
  const [restartDismissedFor, setRestartDismissedFor] = useState<string | null>(null)
  const [restartingUpdate, setRestartingUpdate] = useState(false)
  const [authModalOpen, setAuthModalOpen] = useState(false)
  const [hubAuth, setHubAuth] = useState<HubAuthState>({
    loggedIn: false,
    serverUrl: 'http://172.168.1.52:17890',
    user: null
  })
  const [hotkeysSnapshot, setHotkeysSnapshot] = useState<HotkeysSnapshot>({
    bindings: [],
    statuses: {}
  })
  const [aiConfig, setAiConfig] = useState<AiConfigSnapshot | null>(null)
  const [mcpSnapshot, setMcpSnapshot] = useState<McpServerSnapshot | null>(null)
  const [petSnapshot, setPetSnapshot] = useState<PetSnapshot | null>(null)
  const [petOnboardingOpen, setPetOnboardingOpen] = useState(false)
  const [pluginActionTriggers, setPluginActionTriggers] = useState<
    Record<string, PluginActionTrigger>
  >({})
  const [pluginReloadVersions, setPluginReloadVersions] = useState<Record<string, number>>({})
  const actionSeqRef = useRef(0)

  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const saved = localStorage.getItem(THEME_KEY)
    return saved === 'light' ? 'light' : 'dark'
  })

  const [favorites, setFavorites] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(FAVORITES_KEY)
      return raw ? (JSON.parse(raw) as string[]) : []
    } catch {
      return []
    }
  })

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1'
    } catch {
      return false
    }
  })

  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem(SIDEBAR_GROUPS_KEY)
      const parsed = raw ? (JSON.parse(raw) as Record<string, boolean>) : {}
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  })

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev))
    }, 2200)
  }, [])

  const allPlugins = useMemo(
    () => [...builtinPlugins, ...externalPlugins],
    [builtinPlugins, externalPlugins]
  )

  const pluginById = useMemo(() => {
    const map = new Map<string, RegisteredPlugin>()
    for (const p of allPlugins) {
      map.set(p.manifest.id, p)
    }
    return map
  }, [allPlugins])

  const openPluginTab = useCallback((pluginId: string) => {
    setOpenTabs((prev) => (prev.includes(pluginId) ? prev : [...prev, pluginId]))
    setActiveView({ kind: 'plugin', id: pluginId })
  }, [])

  const openAiSettings = useCallback(() => {
    setActiveView({ kind: 'settings', tab: 'ai' })
  }, [])

  const dispatchPluginUiAction = useCallback(
    (pluginId: string, actionId: string, focusView = true) => {
      setOpenTabs((prev) => (prev.includes(pluginId) ? prev : [...prev, pluginId]))
      if (focusView) {
        setActiveView({ kind: 'plugin', id: pluginId })
      }
      actionSeqRef.current += 1
      const seq = actionSeqRef.current
      setPluginActionTriggers((prev) => ({
        ...prev,
        [pluginId]: { actionId, seq }
      }))
    },
    []
  )

  const handleSaveHotkeys = useCallback(
    async (bindings: HotkeyBinding[]) => {
      const next = await window.toolbox.hotkeys.saveBindings(bindings)
      setHotkeysSnapshot(next)
    },
    []
  )

  const handleTriggerHotkeyBinding = useCallback(
    async (bindingId: string) => {
      const res = await window.toolbox.hotkeys.triggerBinding(bindingId)
      if (!res.ok && res.error) {
        showToast(res.error)
      }
    },
    [showToast]
  )

  const handleRunPluginAction = useCallback(
    async (pluginId: string, action: PluginActionManifest) => {
      const plugin = pluginById.get(pluginId)
      const label = plugin ? `${plugin.manifest.name} · ${action.name}` : action.name
      if (action.mode === 'background') {
        const res = await window.toolbox.hotkeys.runPluginAction({
          pluginId,
          actionId: action.id,
          mode: 'background',
          defaultInput: action.defaultInput,
          copyResultField: action.copyResultField,
          focusWindow: action.focusWindow,
          label
        })
        if (!res.ok && res.error) {
          showToast(res.error)
        }
        return
      }
      dispatchPluginUiAction(pluginId, action.id, action.focusWindow !== false)
    },
    [pluginById, dispatchPluginUiAction, showToast]
  )

  const handleUpdateServerConfig = useCallback(
    async (patch: { serverUrl?: string; autoDownload?: boolean }) => {
      const next = await window.toolbox.updater.setConfig(patch)
      setUpdateStatus(next)
      showToast('更新与中心配置已保存')
    },
    [showToast]
  )

  const closePluginTab = useCallback((pluginId: string) => {
    setOpenTabs((prev) => {
      const idx = prev.indexOf(pluginId)
      if (idx === -1) return prev
      const next = prev.filter((id) => id !== pluginId)
      setActiveView((curr) => {
        if (curr.kind !== 'plugin' || curr.id !== pluginId) return curr
        const fallback = next[Math.min(idx, next.length - 1)]
        return fallback ? { kind: 'plugin', id: fallback } : { kind: 'home' }
      })
      return next
    })
  }, [])

  const loadExternal = useCallback(
    async (notify = false) => {
      setReloading(true)
      try {
        const snapshot = await window.toolbox.plugins.reloadExternal()
        setPluginsDir(snapshot.pluginsDir)
        setExternalErrors(snapshot.errors)
        setExternalPlugins(snapshot.plugins.map((manifest) => ({ manifest })))
        if (notify) {
          showToast(`已热重载外部插件 · 共 ${snapshot.plugins.length} 个`)
        }
      } catch (err) {
        if (notify) {
          showToast(`外部插件重载失败: ${err instanceof Error ? err.message : String(err)}`)
        }
      } finally {
        setReloading(false)
      }
    },
    [showToast]
  )

  const refreshPythonEnv = useCallback(async () => {
    try {
      const env = await window.toolbox.python.getEnv()
      setPythonEnv(env)
    } catch {
      setPythonEnv(null)
    }
  }, [])

  const refreshHubAuth = useCallback(async () => {
    try {
      const state = await window.toolbox.hub.getAuth()
      setHubAuth(state)
    } catch {
      // Ignore offline auth refresh errors
    }
  }, [])

  useEffect(() => {
    loadExternal(false)
    refreshPythonEnv()
    refreshHubAuth()
    window.toolbox.updater
      .getStatus()
      .then((s) => setUpdateStatus(s))
      .catch(() => undefined)
    window.toolbox.hotkeys
      .getSnapshot()
      .then((s) => setHotkeysSnapshot(s))
      .catch(() => undefined)
    window.toolbox.mcp
      .getSnapshot()
      .then((s) => setMcpSnapshot(s))
      .catch(() => undefined)
    window.toolbox.ai
      .getConfig()
      .then((s) => setAiConfig(s))
      .catch(() => undefined)
    window.toolbox.pet
      .getSnapshot()
      .then((s) => {
        setPetSnapshot(s)
        if (s.needsOnboarding) {
          setTimeout(() => setPetOnboardingOpen(true), 650)
        }
      })
      .catch(() => undefined)
    const offUpdate = window.toolbox.updater.onStatus((next) => {
      setUpdateStatus(next)
    })
    const offMcpStatus = window.toolbox.mcp.onStatus((next) => {
      setMcpSnapshot(next)
    })
    const offAiConfig = window.toolbox.ai.onConfigChange((next) => {
      setAiConfig(next)
    })
    const offPetState = window.toolbox.pet.onStateChange((next) => {
      setPetSnapshot(next)
      if (!next.needsOnboarding) {
        setPetOnboardingOpen(false)
      }
    })
    const offHotkeyTrigger = window.toolbox.hotkeys.onTrigger((ev) => {
      if (ev.targetKind === 'system') {
        if (ev.systemAction === 'command-palette') {
          setPaletteOpen(true)
        } else if (ev.systemAction === 'open-settings') {
          if (ev.bindingId === 'pet_open_settings_pet') {
            setActiveView({ kind: 'settings', tab: 'pet' })
          } else if (ev.bindingId === 'pet_open_settings_ai') {
            setActiveView({ kind: 'settings', tab: 'ai' })
          } else if (ev.bindingId === 'pet_open_settings_mcp') {
            setActiveView({ kind: 'settings', tab: 'mcp' })
          } else {
            setActiveView({ kind: 'settings' })
          }
        }
      } else if (ev.targetKind === 'open-plugin' && ev.pluginId) {
        openPluginTab(ev.pluginId)
      } else if (ev.targetKind === 'plugin-action' && ev.pluginId && ev.actionId) {
        dispatchPluginUiAction(ev.pluginId, ev.actionId, ev.focusWindow)
      }
    })
    const offHotkeyToast = window.toolbox.hotkeys.onToast((payload) => {
      if (payload?.message) {
        showToast(payload.message)
      }
    })
    return () => {
      offUpdate()
      offMcpStatus()
      offAiConfig()
      offPetState()
      offHotkeyTrigger()
      offHotkeyToast()
    }
  }, [loadExternal, refreshPythonEnv, refreshHubAuth, openPluginTab, dispatchPluginUiAction, showToast])

  const handleManualCheckUpdate = useCallback(async () => {
    const res = await window.toolbox.updater.checkNow()
    setUpdateStatus(res)
    if (res.state === 'up-to-date') {
      showToast(`当前已是最新版本 v${res.currentVersion}`)
    } else if (res.state === 'ready') {
      setRestartDismissedFor(null)
    } else if (res.state === 'error') {
      showToast(`检测更新失败: ${res.error || '无法连接更新服务器'}`)
    }
  }, [showToast])

  const handleRestartToUpdate = useCallback(async () => {
    setRestartingUpdate(true)
    const res = await window.toolbox.updater.restartAndInstall()
    if (!res.ok) {
      setRestartingUpdate(false)
      showToast(res.error || '重启更新失败')
    }
  }, [showToast])

  useEffect(() => {
    const root = document.documentElement
    if (theme === 'dark') {
      root.classList.add('dark')
    } else {
      root.classList.remove('dark')
    }
    localStorage.setItem(THEME_KEY, theme)
    window.toolbox?.app.setThemeOverlay(theme).catch(() => undefined)
  }, [theme])

  useEffect(() => {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites))
  }, [favorites])

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, sidebarCollapsed ? '1' : '0')
    } catch {
      // Ignore storage quota errors
    }
  }, [sidebarCollapsed])

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_GROUPS_KEY, JSON.stringify(collapsedGroups))
    } catch {
      // Ignore storage quota errors
    }
  }, [collapsedGroups])

  const toggleSidebarGroup = useCallback((groupKey: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }))
  }, [])

  const openPluginStudio = useCallback((tab: StudioTab = 'prompt') => {
    setDropPreview(null)
    setStudioTab(tab)
    setStudioOpen(true)
  }, [])

  useEffect(() => {
    const MEDIA_DROP_PLUGINS = new Set(['video-cover', 'video-to-gif', 'audio-extractor'])
    const isMediaDropView =
      activeView.kind === 'plugin' && MEDIA_DROP_PLUGINS.has(activeView.id)

    const hasVisibleFileDropPlugin = () =>
      Array.from(document.querySelectorAll('[data-plugin-file-drop="true"]')).some(
        (el) => (el as HTMLElement).offsetParent !== null
      )

    let depth = 0

    const onDragEnter = (e: DragEvent) => {
      e.preventDefault()
      if (!e.dataTransfer?.types?.includes('Files')) return
      depth += 1
      if (!isMediaDropView && !studioOpen && !hasVisibleFileDropPlugin()) {
        setGlobalPluginDrag(true)
      }
    }

    const onDragOver = (e: DragEvent) => {
      e.preventDefault()
    }

    const onDragLeave = () => {
      depth = Math.max(0, depth - 1)
      if (depth === 0) {
        setGlobalPluginDrag(false)
      }
    }

    const onDropCapture = async (e: DragEvent) => {
      depth = 0
      setGlobalPluginDrag(false)
      if (studioOpen) return

      const file = e.dataTransfer?.files?.[0]
      if (!file) return
      const filePath = window.toolbox.app.getFilePath(file)
      if (!filePath) return

      const lower = filePath.toLowerCase()
      const pluginHandlesDrop = hasVisibleFileDropPlugin()
      const isPluginExt = lower.endsWith('.tbplugin') || lower.endsWith('.tbplugin.json')
      const isExplicitPackage = isPluginExt || (!pluginHandlesDrop && lower.endsWith('.zip'))

      if (!isExplicitPackage && (isMediaDropView || pluginHandlesDrop)) {
        return
      }

      if (isExplicitPackage) {
        e.preventDefault()
        e.stopPropagation()
        const inspected = await window.toolbox.plugins.inspectPackagePath(filePath)
        setDropPreview(inspected)
        setStudioTab('install')
        setStudioOpen(true)
        return
      }

      // On non-media views, check if dropped folder / .json is a valid plugin package
      const inspected = await window.toolbox.plugins.inspectPackagePath(filePath)
      if (inspected.ok) {
        e.preventDefault()
        e.stopPropagation()
        setDropPreview(inspected)
        setStudioTab('install')
        setStudioOpen(true)
      }
    }

    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDropCapture, true)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDropCapture, true)
    }
  }, [activeView, studioOpen])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((open) => !open)
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        setSidebarCollapsed((prev) => !prev)
      } else if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault()
        setActiveView({ kind: 'settings' })
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'w') {
        if (activeView.kind === 'plugin') {
          e.preventDefault()
          closePluginTab(activeView.id)
        }
      } else if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault()
        setActiveView({ kind: 'home' })
      } else {
        for (const binding of hotkeysSnapshot.bindings) {
          if (!binding.enabled || binding.scope !== 'app' || !binding.accelerator) continue
          if (matchesAcceleratorEvent(e, binding.accelerator)) {
            e.preventDefault()
            void handleTriggerHotkeyBinding(binding.id)
            break
          }
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeView, closePluginTab, hotkeysSnapshot.bindings, handleTriggerHotkeyBinding])

  const toggleFavorite = useCallback((pluginId: string) => {
    setFavorites((prev) =>
      prev.includes(pluginId) ? prev.filter((id) => id !== pluginId) : [...prev, pluginId]
    )
  }, [])

  const favoritePlugins = useMemo(
    () => allPlugins.filter((p) => favorites.includes(p.manifest.id)),
    [allPlugins, favorites]
  )

  const groupedPlugins = useMemo(() => {
    const groups = new Map<PluginCategory, RegisteredPlugin[]>()
    for (const plugin of allPlugins) {
      const cat = plugin.manifest.category
      const list = groups.get(cat) ?? []
      list.push(plugin)
      groups.set(cat, list)
    }
    return Array.from(groups.entries()).sort(
      (a, b) => (CATEGORY_META[a[0]]?.order ?? 99) - (CATEGORY_META[b[0]]?.order ?? 99)
    )
  }, [allPlugins])

  const activePlugin =
    activeView.kind === 'plugin' ? pluginById.get(activeView.id) ?? null : null
  const isFavoriteActive = activePlugin ? favorites.includes(activePlugin.manifest.id) : false

  const pythonStatusLabel = pythonEnv?.uvAvailable
    ? pythonEnv.uvVersion?.split(' ').slice(0, 2).join(' ') || 'uv'
    : pythonEnv?.pythonAvailable
      ? pythonEnv.pythonVersion || 'Python'
      : 'No Python'

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--shell-bg)] text-[var(--text-1)]">
      {/* 38px Seamless Chassis Titlebar */}
      <header className="app-drag flex h-[38px] shrink-0 items-center justify-between pl-2.5 pr-[140px] select-none">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSidebarCollapsed((prev) => !prev)}
            title={sidebarCollapsed ? '展开左侧栏 (Ctrl+B)' : '收起左侧栏 (Ctrl+B)'}
            aria-label={sidebarCollapsed ? '展开左侧栏' : '收起左侧栏'}
            aria-expanded={!sidebarCollapsed}
            className="app-no-drag flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-3)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--text-1)] cursor-pointer"
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="h-3.5 w-3.5" strokeWidth={1.75} />
            ) : (
              <PanelLeftClose className="h-3.5 w-3.5" strokeWidth={1.75} />
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveView({ kind: 'home' })}
            className="app-no-drag flex items-center gap-2 rounded-md px-1 py-0.5 text-left transition-opacity hover:opacity-80 cursor-pointer"
          >
            <BrandMark />
            <span className="text-[12.5px] font-semibold tracking-[-0.01em]">ToolBox</span>
          </button>

          {activePlugin && (
            <div className="hidden items-center gap-2 text-xs text-[var(--text-3)] sm:flex">
              <span>/</span>
              <span className="font-medium text-[var(--text-2)]">{activePlugin.manifest.name}</span>
            </div>
          )}
          {activeView.kind === 'market' && (
            <div className="hidden items-center gap-2 text-xs text-[var(--text-3)] sm:flex">
              <span>/</span>
              <span className="font-medium text-[var(--text-2)]">插件广场</span>
            </div>
          )}
          {activeView.kind === 'manager' && (
            <div className="hidden items-center gap-2 text-xs text-[var(--text-3)] sm:flex">
              <span>/</span>
              <span className="font-medium text-[var(--text-2)]">插件与运行环境</span>
            </div>
          )}
          {activeView.kind === 'settings' && (
            <div className="hidden items-center gap-2 text-xs text-[var(--text-3)] sm:flex">
              <span>/</span>
              <span className="font-medium text-[var(--text-2)]">应用设置与热键</span>
            </div>
          )}
        </div>

        {/* Center Spotlight Trigger */}
        <button
          type="button"
          onClick={() => setPaletteOpen(true)}
          className="app-no-drag hidden h-[26px] w-[280px] items-center justify-between rounded-md border border-[var(--border-hairline)] bg-[var(--surface-1)]/75 px-2.5 text-[11.5px] text-[var(--text-3)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-2)] cursor-pointer sm:flex"
        >
          <span className="flex items-center gap-1.5">
            <Search className="h-3 w-3 opacity-80" />
            快速跳转工具或命令...
          </span>
          <span className="flex items-center gap-1">
            <Kbd>Ctrl</Kbd>
            <Kbd>K</Kbd>
          </span>
        </button>

        {/* Quiet Titlebar Utility Actions */}
        <div className="app-no-drag flex items-center gap-1">
          <button
            type="button"
            onClick={() => openPluginStudio('prompt')}
            title="获取 AI 生成插件 Prompt、拖拽安装或导出插件包"
            className="flex h-[26px] items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-1)]/85 px-2.5 text-[11.5px] font-medium text-[var(--text-2)] shadow-[var(--specular-top)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-1)] cursor-pointer"
          >
            <Sparkles className="h-3 w-3" />
            <span>AI 插件</span>
          </button>

          <button
            type="button"
            onClick={() => loadExternal(true)}
            title="热重载外部插件"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-3)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--text-1)] cursor-pointer"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', reloading && 'animate-spin')} />
          </button>
          <button
            type="button"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            title={theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-3)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--text-1)] cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>
        </div>
      </header>

      {/* Main Split: Recessed Sidebar + Inset Elevated Canvas */}
      <div className="flex min-h-0 flex-1">
        {/* 216px Seamless Collapsible Sidebar */}
        <aside
          aria-hidden={sidebarCollapsed}
          className={cn(
            'flex shrink-0 flex-col overflow-hidden pb-2 pt-1 select-none transition-[width,padding,opacity] duration-200 ease-out',
            sidebarCollapsed
              ? 'w-0 px-0 opacity-0 pointer-events-none'
              : 'w-[216px] px-2.5 opacity-100'
          )}
        >
          <div className="space-y-0.5">
            <button
              onClick={() => setActiveView({ kind: 'home' })}
              className={cn(
                'flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-[12.5px] transition-colors cursor-pointer',
                activeView.kind === 'home'
                  ? 'bg-[var(--surface-2)] font-medium text-[var(--text-1)] border border-[var(--border-hairline)] shadow-[var(--specular-top)]'
                  : 'border border-transparent text-[var(--text-2)] hover:bg-[var(--surface-2)]/65 hover:text-[var(--text-1)]'
              )}
            >
              <LayoutGrid className="h-3.5 w-3.5 opacity-80" strokeWidth={1.75} />
              <span>工作台</span>
              <span className="ml-auto font-mono text-[10.5px] tabular-nums text-[var(--text-3)]">
                {allPlugins.length}
              </span>
            </button>

            <button
              onClick={() => setActiveView({ kind: 'market', filter: 'all' })}
              className={cn(
                'flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-[12.5px] transition-colors cursor-pointer',
                activeView.kind === 'market'
                  ? 'bg-[var(--surface-2)] font-medium text-[var(--text-1)] border border-[var(--border-hairline)] shadow-[var(--specular-top)]'
                  : 'border border-transparent text-[var(--text-2)] hover:bg-[var(--surface-2)]/65 hover:text-[var(--text-1)]'
              )}
            >
              <Store className="h-3.5 w-3.5 opacity-80" strokeWidth={1.75} />
              <span>插件广场</span>
            </button>

            <button
              onClick={() => setActiveView({ kind: 'manager' })}
              className={cn(
                'flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-[12.5px] transition-colors cursor-pointer',
                activeView.kind === 'manager'
                  ? 'bg-[var(--surface-2)] font-medium text-[var(--text-1)] border border-[var(--border-hairline)] shadow-[var(--specular-top)]'
                  : 'border border-transparent text-[var(--text-2)] hover:bg-[var(--surface-2)]/65 hover:text-[var(--text-1)]'
              )}
            >
              <Cpu className="h-3.5 w-3.5 opacity-80" strokeWidth={1.75} />
              <span>插件与环境</span>
              <span
                className={cn(
                  'ml-auto h-1.5 w-1.5 rounded-full',
                  pythonEnv?.uvAvailable
                    ? 'bg-emerald-500'
                    : pythonEnv?.pythonAvailable
                      ? 'bg-amber-500'
                      : 'bg-red-500'
                )}
              />
            </button>
          </div>

          <div className="my-2.5 border-t border-[var(--border-hairline)]" />

          {/* Sidebar Navigation List */}
          <nav className="flex-1 space-y-3 overflow-y-auto pr-0.5">
            {favoritePlugins.length > 0 && (
              <div className="space-y-0.5">
                <button
                  type="button"
                  onClick={() => toggleSidebarGroup('__favorites__')}
                  aria-expanded={!collapsedGroups['__favorites__']}
                  className="group flex w-full items-center gap-1 rounded-md px-2 py-1 text-[10.5px] font-medium tracking-wider text-[var(--text-3)] uppercase transition-colors hover:bg-[var(--surface-2)]/50 hover:text-[var(--text-2)] cursor-pointer"
                >
                  <ChevronRight
                    className={cn(
                      'h-3 w-3 shrink-0 opacity-70 transition-transform duration-150',
                      !collapsedGroups['__favorites__'] && 'rotate-90'
                    )}
                    strokeWidth={2}
                  />
                  <span>收藏</span>
                  <span className="ml-auto font-mono text-[10px] tabular-nums opacity-60">
                    {favoritePlugins.length}
                  </span>
                </button>
                {!collapsedGroups['__favorites__'] &&
                  favoritePlugins.map((plugin) => (
                    <SidebarPluginRow
                      key={`fav-${plugin.manifest.id}`}
                      plugin={plugin}
                      active={activeView.kind === 'plugin' && activeView.id === plugin.manifest.id}
                      isOpen={openTabs.includes(plugin.manifest.id)}
                      onClick={() => openPluginTab(plugin.manifest.id)}
                    />
                  ))}
              </div>
            )}

            {groupedPlugins.map(([cat, list]) => {
              const isCollapsed = Boolean(collapsedGroups[cat])
              return (
                <div key={cat} className="space-y-0.5">
                  <button
                    type="button"
                    onClick={() => toggleSidebarGroup(cat)}
                    aria-expanded={!isCollapsed}
                    className="group flex w-full items-center gap-1 rounded-md px-2 py-1 text-[10.5px] font-medium tracking-wider text-[var(--text-3)] uppercase transition-colors hover:bg-[var(--surface-2)]/50 hover:text-[var(--text-2)] cursor-pointer"
                  >
                    <ChevronRight
                      className={cn(
                        'h-3 w-3 shrink-0 opacity-70 transition-transform duration-150',
                        !isCollapsed && 'rotate-90'
                      )}
                      strokeWidth={2}
                    />
                    <span>{CATEGORY_META[cat]?.label ?? cat}</span>
                    <span className="ml-auto font-mono text-[10px] tabular-nums opacity-60">
                      {list.length}
                    </span>
                  </button>
                  {!isCollapsed &&
                    list.map((plugin) => (
                      <SidebarPluginRow
                        key={plugin.manifest.id}
                        plugin={plugin}
                        active={activeView.kind === 'plugin' && activeView.id === plugin.manifest.id}
                        isOpen={openTabs.includes(plugin.manifest.id)}
                        onClick={() => openPluginTab(plugin.manifest.id)}
                      />
                    ))}
                </div>
              )
            })}
          </nav>

          {/* Sidebar Bottom Account Card + Settings Trigger */}
          <div className="mt-2 flex items-center gap-1 border-t border-[var(--border-hairline)] pt-2">
            <button
              type="button"
              onClick={() => setAuthModalOpen(true)}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-transparent px-2 py-1.5 text-left transition-colors hover:border-[var(--border-hairline)] hover:bg-[var(--surface-2)]/80 cursor-pointer"
            >
              {hubAuth.loggedIn && hubAuth.user ? (
                <>
                  <div className="relative flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] font-mono text-[10.5px] font-bold text-[var(--text-1)]">
                    {(hubAuth.user.displayName || hubAuth.user.username).slice(0, 2).toUpperCase()}
                    <span className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full border border-[var(--shell-bg)] bg-emerald-500" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-[var(--text-1)]">
                      {hubAuth.user.displayName}
                    </div>
                    <div className="truncate font-mono text-[10px] text-[var(--text-3)]">
                      @{hubAuth.user.username}
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-3)]">
                    <User className="h-3.5 w-3.5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-[var(--text-2)]">登录 / 注册</div>
                    <div className="truncate text-[10px] text-[var(--text-3)]">
                      共享团队插件
                    </div>
                  </div>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveView({ kind: 'settings', tab: 'pet' })}
              title={
                petSnapshot?.config.enabled
                  ? '3D 桌面宠物 · 曼波（已开启，点击管理设置）'
                  : '3D 桌面宠物 · 曼波（未开启，点击配置与启用）'
              }
              className={cn(
                'relative flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border transition-colors cursor-pointer',
                activeView.kind === 'settings' && activeView.tab === 'pet'
                  ? 'border-amber-500/45 bg-amber-500/12 text-amber-500 shadow-[var(--specular-top)]'
                  : petSnapshot?.config.enabled
                    ? 'border-transparent text-amber-500 hover:border-[var(--border-hairline)] hover:bg-[var(--surface-2)]/80'
                    : 'border-transparent text-[var(--text-3)] hover:border-[var(--border-hairline)] hover:bg-[var(--surface-2)]/80 hover:text-[var(--text-1)]'
              )}
            >
              <Sparkles className="h-4 w-4" strokeWidth={1.75} />
              {petSnapshot?.config.enabled && (
                <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-emerald-500" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveView({ kind: 'settings' })}
              title="应用设置与全局热键 (Ctrl+,)"
              className={cn(
                'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border transition-colors cursor-pointer',
                activeView.kind === 'settings' && activeView.tab !== 'pet'
                  ? 'border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-1)] shadow-[var(--specular-top)]'
                  : 'border-transparent text-[var(--text-3)] hover:border-[var(--border-hairline)] hover:bg-[var(--surface-2)]/80 hover:text-[var(--text-1)]'
              )}
            >
              <Settings className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>
        </aside>

        {/* Inset Elevated Workspace Plane */}
        <main
          className={cn(
            'mr-2 flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--canvas-bg)] shadow-[var(--card-shadow)] transition-[margin] duration-200 ease-out',
            sidebarCollapsed && 'ml-2'
          )}
        >
          {/* Persistent IDE Tab Strip (shown whenever any tool tab is open) */}
          {openTabs.length > 0 && (
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--shell-bg)]/45 px-2 select-none">
              <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1">
                <button
                  type="button"
                  onClick={() => setActiveView({ kind: 'home' })}
                  title="工作台"
                  className={cn(
                    'flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs transition-colors cursor-pointer',
                    activeView.kind === 'home'
                      ? 'bg-[var(--surface-1)] font-medium text-[var(--text-1)] border border-[var(--border-hairline)] shadow-xs'
                      : 'border border-transparent text-[var(--text-3)] hover:bg-[var(--surface-2)]/70 hover:text-[var(--text-1)]'
                  )}
                >
                  <LayoutGrid className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>

                <div className="mx-0.5 h-3.5 w-px shrink-0 bg-[var(--border-hairline)]" />

                {openTabs.map((tabId) => {
                  const plugin = pluginById.get(tabId)
                  if (!plugin) return null
                  const Icon = getPluginIcon(plugin.manifest.icon)
                  const isActive = activeView.kind === 'plugin' && activeView.id === tabId

                  return (
                    <div
                      key={tabId}
                      onClick={() => setActiveView({ kind: 'plugin', id: tabId })}
                      onAuxClick={(e) => {
                        if (e.button === 1) {
                          e.preventDefault()
                          closePluginTab(tabId)
                        }
                      }}
                      className={cn(
                        'group flex h-7 max-w-[200px] shrink-0 items-center gap-1.5 rounded-md pl-2.5 pr-1.5 text-xs transition-all cursor-pointer',
                        isActive
                          ? 'bg-[var(--surface-1)] font-medium text-[var(--text-1)] border border-[var(--border-hairline)] shadow-[var(--specular-top)]'
                          : 'border border-transparent text-[var(--text-2)] hover:bg-[var(--surface-2)]/60 hover:text-[var(--text-1)]'
                      )}
                    >
                      <Icon
                        className={cn(
                          'h-3.5 w-3.5 shrink-0',
                          isActive ? 'text-[var(--text-1)]' : 'text-[var(--text-3)]'
                        )}
                        strokeWidth={1.7}
                      />
                      <span className="truncate">{plugin.manifest.name}</span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          closePluginTab(tabId)
                        }}
                        title="关闭标签 (Ctrl+W)"
                        className={cn(
                          'flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded text-[var(--text-3)] transition-colors hover:bg-[var(--surface-3)] hover:text-[var(--text-1)] cursor-pointer',
                          isActive ? 'opacity-75 hover:opacity-100' : 'opacity-0 group-hover:opacity-100'
                        )}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  )
                })}
              </div>

              {/* Active Tool Quick Meta */}
              {activePlugin && (
                <div className="ml-2 flex shrink-0 items-center gap-2 pr-1">
                  {activePlugin.manifest.source === 'external' && (
                    <span className="hidden rounded border border-[var(--border-hairline)] bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-3)] md:inline">
                      HOT
                    </span>
                  )}
                  <RuntimeBadge runtime={activePlugin.manifest.runtime} />
                  <button
                    type="button"
                    onClick={() => toggleFavorite(activePlugin.manifest.id)}
                    title={isFavoriteActive ? '取消收藏' : '加入收藏'}
                    className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-3)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-1)] cursor-pointer"
                  >
                    <Star
                      className={cn(
                        'h-3.5 w-3.5',
                        isFavoriteActive && 'fill-amber-400 text-amber-400'
                      )}
                    />
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Workspace Views — Mounted Plugin Tabs Stay Alive */}
          <div className="relative min-h-0 flex-1 overflow-hidden">
            {activeView.kind === 'home' && (
              <div className="h-full overflow-y-auto px-6 py-5">
                <HomeView
                  plugins={allPlugins}
                  favorites={favorites}
                  onSelectPlugin={openPluginTab}
                  onToggleFavorite={toggleFavorite}
                />
              </div>
            )}

            {activeView.kind === 'market' && (
              <div className="h-full overflow-y-auto px-6 py-5">
                <Suspense fallback={<ViewLoadingFallback />}>
                  <MarketplaceView
                    auth={hubAuth}
                    installedExternal={externalPlugins.map((p) => p.manifest)}
                    initialAuthorFilter={activeView.filter}
                    onRequireAuth={() => setAuthModalOpen(true)}
                    onPluginInstalled={async (pluginId, pluginName, isUpdate) => {
                      await loadExternal(false)
                      if (isUpdate) {
                        setPluginReloadVersions((prev) => ({
                          ...prev,
                          [pluginId]: (prev[pluginId] ?? 0) + 1
                        }))
                        showToast(`已更新「${pluginName}」`)
                      } else {
                        showToast(`已从插件广场安装「${pluginName}」`)
                        openPluginTab(pluginId)
                      }
                    }}
                    onOpenPlugin={openPluginTab}
                  />
                </Suspense>
              </div>
            )}

            {activeView.kind === 'manager' && (
              <div className="h-full overflow-y-auto px-6 py-5">
                <Suspense fallback={<ViewLoadingFallback />}>
                  <PluginManagerView
                    plugins={allPlugins}
                    pluginsDir={pluginsDir}
                    externalErrors={externalErrors}
                    pythonEnv={pythonEnv}
                    updateStatus={updateStatus}
                    reloading={reloading}
                    onReloadPlugins={() => loadExternal(true)}
                    onRefreshEnv={refreshPythonEnv}
                    onCheckUpdate={handleManualCheckUpdate}
                    onRestartUpdate={handleRestartToUpdate}
                    onOpenPluginsDir={async () => {
                      await window.toolbox.plugins.openPluginsDir()
                    }}
                    onOpenStudio={(tab) => openPluginStudio(tab)}
                    onSelectPlugin={openPluginTab}
                  />
                </Suspense>
              </div>
            )}

            {activeView.kind === 'settings' && (
              <div className="h-full overflow-y-auto px-6 py-5">
                <Suspense fallback={<ViewLoadingFallback />}>
                  <SettingsView
                    plugins={allPlugins}
                    hotkeysSnapshot={hotkeysSnapshot}
                    aiConfig={aiConfig}
                    mcpSnapshot={mcpSnapshot}
                    petSnapshot={petSnapshot}
                    initialTab={activeView.tab}
                    theme={theme}
                    updateStatus={updateStatus}
                    onSaveHotkeys={handleSaveHotkeys}
                    onTriggerHotkeyBinding={handleTriggerHotkeyBinding}
                    onRunPluginAction={handleRunPluginAction}
                    onChangeTheme={setTheme}
                    onUpdateServerConfig={handleUpdateServerConfig}
                    onCheckUpdate={handleManualCheckUpdate}
                    onOpenPlugin={openPluginTab}
                    onOpenStudio={() => openPluginStudio('prompt')}
                  />
                </Suspense>
              </div>
            )}

            {openTabs.map((tabId) => {
              const plugin = pluginById.get(tabId)
              if (!plugin) return null
              const isVisible = activeView.kind === 'plugin' && activeView.id === tabId
              const actionTrigger = pluginActionTriggers[tabId] ?? null
              return (
                <MountedPluginPane
                  key={`${tabId}:${pluginReloadVersions[tabId] ?? 0}`}
                  plugin={plugin}
                  isVisible={isVisible}
                  actionTrigger={actionTrigger}
                  onFocusTab={openPluginTab}
                  onOpenAiSettings={openAiSettings}
                />
              )
            })}
          </div>
        </main>
      </div>

      {/* 26px Precision Bottom Status Rail */}
      <footer className="flex h-[26px] shrink-0 items-center justify-between px-3.5 font-mono text-[10.5px] text-[var(--text-3)] select-none">
        <div className="flex items-center gap-3.5">
          <button
            type="button"
            onClick={() => setActiveView({ kind: 'manager' })}
            className="flex items-center gap-1.5 transition-colors hover:text-[var(--text-1)] cursor-pointer"
          >
            <span
              className={cn(
                'h-1.5 w-1.5 rounded-full',
                pythonEnv?.uvAvailable
                  ? 'bg-emerald-500'
                  : pythonEnv?.pythonAvailable
                    ? 'bg-amber-500'
                    : 'bg-red-500'
              )}
            />
            <span className="tabular-nums">{pythonStatusLabel}</span>
          </button>

          <span className="opacity-30">|</span>

          <button
            type="button"
            onClick={() => loadExternal(true)}
            title="点击立即热重载外部插件"
            className="flex items-center gap-1.5 transition-colors hover:text-[var(--text-1)] cursor-pointer tabular-nums"
          >
            <span>外部插件 {externalPlugins.length}</span>
            {externalErrors.length > 0 && (
              <span className="text-amber-500">({externalErrors.length} 警告)</span>
            )}
          </button>

          <span className="opacity-30">|</span>

          <button
            type="button"
            onClick={() => setActiveView({ kind: 'settings', tab: 'mcp' })}
            title={
              mcpSnapshot?.running
                ? `本地 MCP 服务监听中：${mcpSnapshot.endpointUrl}（点击管理权限与接入配置）`
                : mcpSnapshot?.error
                  ? `MCP 服务异常：${mcpSnapshot.error}`
                  : '本地 MCP 服务已关闭（点击前往设置开启）'
            }
            className="flex items-center gap-1.5 transition-colors hover:text-[var(--text-1)] cursor-pointer tabular-nums"
          >
            <span
              className={cn(
                'h-1.5 w-1.5 rounded-full',
                mcpSnapshot?.activeCalls
                  ? 'animate-pulse bg-amber-400'
                  : mcpSnapshot?.running
                    ? 'bg-emerald-500'
                    : mcpSnapshot?.error
                      ? 'bg-red-500'
                      : 'bg-[var(--text-3)]/60'
              )}
            />
            {mcpSnapshot?.activeCalls ? (
              <span className="text-amber-500">
                MCP 调用中{mcpSnapshot.lastActiveTool ? `: ${mcpSnapshot.lastActiveTool}` : ''}
              </span>
            ) : mcpSnapshot?.running ? (
              <span>
                MCP :{mcpSnapshot.config.port} · {mcpSnapshot.enabledToolsCount} Tools
              </span>
            ) : mcpSnapshot?.error ? (
              <span className="text-red-500">MCP 异常</span>
            ) : (
              <span>MCP 已关闭</span>
            )}
          </button>

          <span className="opacity-30">|</span>

          <button
            type="button"
            onClick={() => setActiveView({ kind: 'settings', tab: 'ai' })}
            title="管理全局多 AI API 配置（供所有 AI 插件共享）"
            className="flex items-center gap-1.5 transition-colors hover:text-[var(--text-1)] cursor-pointer tabular-nums"
          >
            <span
              className={cn(
                'h-1.5 w-1.5 rounded-full',
                aiConfig?.defaultProfileId ? 'bg-sky-500' : 'bg-[var(--text-3)]/50'
              )}
            />
            <span>
              {aiConfig?.defaultProfileId
                ? `AI: ${
                    aiConfig.profiles.find((p) => p.id === aiConfig.defaultProfileId)?.name ||
                    '已配置'
                  }`
                : 'AI 未配置'}
            </span>
          </button>

          <span className="opacity-30">|</span>

          <button
            type="button"
            onClick={() => setActiveView({ kind: 'settings', tab: 'pet' })}
            title="管理 3D 桌面宠物（曼波）开关、舞蹈与 AI 对话配置"
            className="flex items-center gap-1.5 transition-colors hover:text-[var(--text-1)] cursor-pointer"
          >
            <span
              className={cn(
                'h-1.5 w-1.5 rounded-full',
                petSnapshot?.config.enabled ? 'bg-amber-400' : 'bg-[var(--text-3)]/50'
              )}
            />
            <span>{petSnapshot?.config.enabled ? '桌宠: 曼波' : '桌宠: 关闭'}</span>
          </button>
        </div>

        <div className="flex items-center gap-3.5">
          {updateStatus?.state === 'ready' ? (
            <button
              type="button"
              onClick={() => setRestartDismissedFor(null)}
              className="flex items-center gap-1.5 text-amber-500 transition-opacity hover:opacity-85 cursor-pointer"
            >
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" />
              <span>v{updateStatus.latestVersion} 已就绪 · 点击重启更新</span>
            </button>
          ) : updateStatus?.state === 'downloading' ? (
            <span className="flex items-center gap-1.5 text-[var(--text-2)] tabular-nums">
              <Download className="h-3 w-3 animate-bounce" />
              <span>
                下载更新 v{updateStatus.latestVersion} ({updateStatus.downloadPercent ?? 0}%)
              </span>
            </span>
          ) : updateStatus?.state === 'checking' ? (
            <span className="text-[var(--text-3)]">检测更新中...</span>
          ) : (
            <button
              type="button"
              onClick={handleManualCheckUpdate}
              title={`点击立即检测更新 (${updateStatus?.serverUrl || ''})`}
              className="transition-colors hover:text-[var(--text-1)] cursor-pointer tabular-nums"
            >
              v{updateStatus?.currentVersion || '0.1.0'}
            </button>
          )}

          <span className="opacity-30">|</span>

          {activePlugin && (
            <span className="hidden text-[var(--text-3)] sm:inline">
              {activePlugin.manifest.id} · Ctrl+W 关闭
            </span>
          )}
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            className="transition-colors hover:text-[var(--text-1)] cursor-pointer"
          >
            Ctrl+K 命令面板
          </button>
        </div>
      </footer>

      {/* Global Command Palette */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        plugins={allPlugins}
        theme={theme}
        onSelectPlugin={openPluginTab}
        onRunPluginAction={handleRunPluginAction}
        onOpenSettings={() => setActiveView({ kind: 'settings' })}
        onOpenMarket={() => setActiveView({ kind: 'market', filter: 'all' })}
        onOpenAuth={() => setAuthModalOpen(true)}
        onOpenManager={() => setActiveView({ kind: 'manager' })}
        onOpenStudio={() => openPluginStudio('prompt')}
        onCheckUpdate={handleManualCheckUpdate}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onReloadPlugins={() => loadExternal(true)}
        onOpenPluginsDir={() => {
          window.toolbox.plugins.openPluginsDir()
        }}
      />

      {/* Account Login / Register / Profile Modal */}
      <AuthModal
        open={authModalOpen}
        auth={hubAuth}
        onClose={() => setAuthModalOpen(false)}
        onAuthChanged={refreshHubAuth}
        onOpenMyPlugins={() => setActiveView({ kind: 'market', filter: 'mine' })}
      />

      {/* AI Plugin Prompt / Drag Install / Export Modal (Lazy-loaded so CodeMirror stays off startup chunk) */}
      {studioOpen && (
        <Suspense fallback={null}>
          <PluginStudioModal
            open={studioOpen}
            initialTab={studioTab}
            pendingDropPreview={dropPreview}
            externalPlugins={externalPlugins.map((p) => p.manifest)}
            onClose={() => {
              setStudioOpen(false)
              setDropPreview(null)
            }}
            onInstalled={async (pluginId, pluginName) => {
              await loadExternal(false)
              openPluginTab(pluginId)
              showToast(`已安装并打开插件「${pluginName}」`)
            }}
            onUninstalled={async (pluginId) => {
              closePluginTab(pluginId)
              await loadExternal(false)
            }}
          />
        </Suspense>
      )}

      {/* Global Plugin Drop Overlay (for non-media views) */}
      {globalPluginDrag && (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-black/50">
          <div className="flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-[var(--text-1)] bg-[var(--surface-1)] px-10 py-7 shadow-2xl">
            <FileArchive className="h-7 w-7 text-[var(--text-1)]" />
            <div className="text-sm font-semibold text-[var(--text-1)]">
              松开鼠标安装 ToolBox 插件包
            </div>
            <div className="font-mono text-xs text-[var(--text-3)]">
              支持 .tbplugin · .zip · .tbplugin.json · 插件文件夹
            </div>
          </div>
        </div>
      )}

      {/* Update Ready — Restart Confirmation Card */}
      {updateStatus?.state === 'ready' &&
        updateStatus.requiresRestart &&
        restartDismissedFor !== updateStatus.latestVersion && (
          <div className="fixed bottom-9 right-5 z-50 w-[340px] rounded-xl border border-[var(--border-strong)] bg-[var(--surface-1)] p-4 shadow-[0_20px_50px_-10px_rgba(0,0,0,0.65),var(--specular-top)]">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
                <span className="text-[13px] font-semibold text-[var(--text-1)]">
                  新版本 v{updateStatus.latestVersion} 已准备就绪
                </span>
              </div>
              <button
                type="button"
                onClick={() => setRestartDismissedFor(updateStatus.latestVersion || 'dismissed')}
                className="rounded p-0.5 text-[var(--text-3)] hover:bg-[var(--surface-2)] hover:text-[var(--text-1)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-2)]">
              {updateStatus.releaseNotes || '更新包已下载并校验完成，需要重启应用以完成安装。'}
            </p>
            <div className="mt-1 flex items-center gap-2 font-mono text-[10.5px] text-[var(--text-3)]">
              <span>
                当前 v{updateStatus.currentVersion} → v{updateStatus.latestVersion}
              </span>
              {updateStatus.artifactKind === 'patch' && (
                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] text-emerald-500">
                  极速热更新 · {((updateStatus.totalBytes ?? 0) / 1024 / 1024).toFixed(1)} MB
                </span>
              )}
            </div>

            <div className="mt-3.5 flex items-center justify-end gap-2">
              <Button
                size="xs"
                variant="ghost"
                onClick={() => setRestartDismissedFor(updateStatus.latestVersion || 'dismissed')}
              >
                稍后重启
              </Button>
              <Button
                size="xs"
                variant="primary"
                onClick={handleRestartToUpdate}
                disabled={restartingUpdate}
              >
                <RotateCcw className={cn('h-3 w-3', restartingUpdate && 'animate-spin')} />
                {restartingUpdate ? '正在重启更新...' : '立即重启并更新'}
              </Button>
            </div>
          </div>
        )}

      {/* First-Time Desktop Pet Discovery Onboarding Modal */}
      {petOnboardingOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-[440px] overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-1)] shadow-[0_28px_70px_-14px_rgba(0,0,0,0.75),var(--specular-top)]">
            <div className="relative border-b border-[var(--border-hairline)] bg-gradient-to-br from-amber-500/12 via-transparent to-sky-500/10 px-5 pt-5 pb-4">
              <div className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/35 bg-amber-500/15 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-amber-500">
                <Sparkles className="h-3 w-3" />
                NEW · THREE.JS 3D 桌宠上线
              </div>
              <h2 className="mt-2.5 text-[16px] font-semibold tracking-[-0.02em] text-[var(--text-1)]">
                是否启用默认 3D 桌面宠物「曼波」？
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-2)]">
                已将曼波桌宠原生移植为轻量 Three.js WebGL 版本，随时在桌面右下角陪你写代码、解闷与提醒休息。
              </p>
            </div>

            <div className="space-y-2.5 px-5 py-4 text-xs text-[var(--text-2)]">
              <div className="flex items-start gap-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] p-2.5">
                <span className="mt-0.5 text-amber-500">✦</span>
                <div>
                  <div className="font-medium text-[var(--text-1)]">像素级精准透明穿透</div>
                  <div className="mt-0.5 text-[11px] text-[var(--text-3)]">
                    仅点击到曼波真实渲染像素才响应，周围空白处完全穿透不挡任何窗口操作
                  </div>
                </div>
              </div>
              <div className="flex items-start gap-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] p-2.5">
                <span className="mt-0.5 text-sky-500">✦</span>
                <div>
                  <div className="font-medium text-[var(--text-1)]">原生接入全局 AI 配置</div>
                  <div className="mt-0.5 text-[11px] text-[var(--text-3)]">
                    双击曼波即可对话，直接复用 ToolBox「设置 → AI 配置」里的多组 API 模型
                  </div>
                </div>
              </div>
              <div className="flex items-start gap-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] p-2.5">
                <span className="mt-0.5 text-emerald-500">✦</span>
                <div>
                  <div className="font-medium text-[var(--text-1)]">原神风卡通着色 · 12 态动作 · 4 套 MMD 舞蹈</div>
                  <div className="mt-0.5 text-[11px] text-[var(--text-3)]">
                    支持头部平滑跟随鼠标、自由拖拽位置、右键随时换动作与定时喝水提醒
                  </div>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] bg-[var(--code-bg)]/60 px-5 py-3.5">
              <span className="text-[11px] text-[var(--text-3)]">
                之后可随时在「设置 → 桌面宠物」开关
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    setPetOnboardingOpen(false)
                    const snap = await window.toolbox.pet.completeOnboarding(false)
                    setPetSnapshot(snap)
                    showToast('已记住选择，随时可在「设置 → 桌面宠物」或左下角开启')
                  }}
                >
                  暂不启用
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={async () => {
                    setPetOnboardingOpen(false)
                    const snap = await window.toolbox.pet.completeOnboarding(true)
                    setPetSnapshot(snap)
                    showToast('✨ 曼波已出现在桌面右下角！双击聊天，右键换动作')
                  }}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  立即启用
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Minimal Floating Toast */}
      {toast && (
        <div className="fixed bottom-9 left-5 z-50 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-1)] px-3.5 py-2 text-xs font-medium text-[var(--text-1)] shadow-xl">
          {toast}
        </div>
      )}
    </div>
  )
}

const MountedPluginPane = memo(function MountedPluginPane({
  plugin,
  isVisible,
  actionTrigger,
  onFocusTab,
  onOpenAiSettings
}: {
  plugin: RegisteredPlugin
  isVisible: boolean
  actionTrigger: PluginActionTrigger | null
  onFocusTab: (pluginId: string) => void
  onOpenAiSettings: () => void
}) {
  const handleFocusSelf = useCallback(
    () => onFocusTab(plugin.manifest.id),
    [onFocusTab, plugin.manifest.id]
  )
  const BuiltinComp = plugin.component

  return (
    <div
      className={cn(
        'h-full w-full overflow-y-auto px-5 py-4 [contain:layout_style]',
        isVisible ? 'block' : 'hidden'
      )}
    >
      {BuiltinComp ? (
        <Suspense fallback={<ViewLoadingFallback />}>
          <BuiltinComp manifest={plugin.manifest} actionTrigger={actionTrigger} />
        </Suspense>
      ) : (
        <ExternalPluginHost
          manifest={plugin.manifest}
          actionTrigger={actionTrigger}
          onFocusSelf={handleFocusSelf}
          onOpenAiSettings={onOpenAiSettings}
        />
      )}
    </div>
  )
})

const SidebarPluginRow = memo(function SidebarPluginRow({
  plugin,
  active,
  isOpen,
  onClick
}: {
  plugin: RegisteredPlugin
  active: boolean
  isOpen: boolean
  onClick: () => void
}) {
  const Icon = getPluginIcon(plugin.manifest.icon)
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'relative flex h-7.5 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[12.5px] transition-colors cursor-pointer',
        active
          ? 'bg-[var(--surface-2)] font-medium text-[var(--text-1)] border border-[var(--border-hairline)] shadow-[var(--specular-top)]'
          : 'border border-transparent text-[var(--text-2)] hover:bg-[var(--surface-2)]/60 hover:text-[var(--text-1)]'
      )}
    >
      {active && (
        <span className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-[var(--text-1)]" />
      )}
      <Icon
        className={cn(
          'h-3.5 w-3.5 shrink-0',
          active ? 'text-[var(--text-1)]' : 'text-[var(--text-3)]'
        )}
        strokeWidth={1.7}
      />
      <span className="truncate flex-1">{plugin.manifest.name}</span>
      {isOpen && !active && (
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--text-3)]" title="已打开标签" />
      )}
      {plugin.manifest.source === 'external' && (
        <span className="font-mono text-[9.5px] tracking-tight text-[var(--text-3)]">
          EXT
        </span>
      )}
    </button>
  )
})
