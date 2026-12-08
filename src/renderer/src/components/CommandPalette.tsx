import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import {
  Cpu,
  FolderOpen,
  Moon,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Store,
  Sun,
  User,
  Zap
} from 'lucide-react'
import type { PluginActionManifest } from '@shared/types'
import { getPluginIcon } from '../lib/icons'
import type { RegisteredPlugin } from '../lib/plugin-registry'
import { cn } from '../lib/cn'
import { Kbd, RuntimeBadge } from './ui'

interface CommandItem {
  id: string
  title: string
  subtitle: string
  group: 'tools' | 'plugin-actions' | 'actions'
  plugin?: RegisteredPlugin
  badge?: string
  onSelect: () => void
  searchText: string
}

interface CommandPaletteProps {
  open: boolean
  onClose: () => void
  plugins: RegisteredPlugin[]
  theme: 'dark' | 'light'
  onSelectPlugin: (pluginId: string) => void
  onRunPluginAction: (pluginId: string, action: PluginActionManifest) => void
  onOpenSettings: () => void
  onOpenMarket: () => void
  onOpenAuth: () => void
  onOpenManager: () => void
  onOpenStudio: () => void
  onCheckUpdate: () => void
  onToggleTheme: () => void
  onReloadPlugins: () => void
  onOpenPluginsDir: () => void
}

export function CommandPalette({
  open,
  onClose,
  plugins,
  theme,
  onSelectPlugin,
  onRunPluginAction,
  onOpenSettings,
  onOpenMarket,
  onOpenAuth,
  onOpenManager,
  onOpenStudio,
  onCheckUpdate,
  onToggleTheme,
  onReloadPlugins,
  onOpenPluginsDir
}: CommandPaletteProps) {
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  const items = useMemo<CommandItem[]>(() => {
    const pluginItems: CommandItem[] = plugins.map((p) => ({
      id: `plugin:${p.manifest.id}`,
      title: p.manifest.name,
      subtitle: p.manifest.description,
      group: 'tools',
      plugin: p,
      onSelect: () => {
        onSelectPlugin(p.manifest.id)
        onClose()
      },
      searchText: [
        p.manifest.id,
        p.manifest.name,
        p.manifest.description,
        p.manifest.runtime,
        p.manifest.category,
        ...p.manifest.keywords
      ]
        .join(' ')
        .toLowerCase()
    }))

    const pluginActionItems: CommandItem[] = []
    for (const p of plugins) {
      for (const act of p.manifest.actions ?? []) {
        pluginActionItems.push({
          id: `plugin-action:${p.manifest.id}:${act.id}`,
          title: `${p.manifest.name} · ${act.name}`,
          subtitle: act.description || (act.mode === 'background' ? '后台静默执行无参动作' : '打开插件并直接执行动作'),
          group: 'plugin-actions',
          plugin: p,
          badge: act.mode === 'background' ? '后台静默' : '快速动作',
          onSelect: () => {
            onRunPluginAction(p.manifest.id, act)
            onClose()
          },
          searchText: [
            p.manifest.id,
            p.manifest.name,
            act.id,
            act.name,
            act.description || '',
            ...p.manifest.keywords,
            'action hotkey 快捷 动作 无参'
          ]
            .join(' ')
            .toLowerCase()
        })
      }
    }

    const actionItems: CommandItem[] = [
      {
        id: 'action:settings',
        title: '应用设置与全局热键',
        subtitle: '配置全局快捷键、绑定插件无参功能动作与外观主题 (Ctrl+,)',
        group: 'actions',
        onSelect: () => {
          onOpenSettings()
          onClose()
        },
        searchText: 'settings hotkey shortcut keybind 设置 热键 快捷键 绑定'
      },
      {
        id: 'action:market',
        title: '打开插件广场',
        subtitle: '浏览、安装与发布团队共享的插件工具',
        group: 'actions',
        onSelect: () => {
          onOpenMarket()
          onClose()
        },
        searchText: 'market plaza store plugin 广场 商店 市场 发布'
      },
      {
        id: 'action:auth',
        title: '账户登录 / 个人中心',
        subtitle: '登录或管理你的 ToolBox 账号资料',
        group: 'actions',
        onSelect: () => {
          onOpenAuth()
          onClose()
        },
        searchText: 'account login register user profile 账户 登录 注册 个人'
      },
      {
        id: 'action:studio',
        title: 'AI 生成插件 / 安装与导出插件包',
        subtitle: '复制 AI Prompt、拖拽安装 .tbplugin 或导出分享插件包',
        group: 'actions',
        onSelect: () => {
          onOpenStudio()
          onClose()
        },
        searchText: 'ai prompt plugin export install 生成 插件 导出 安装 打包'
      },
      {
        id: 'action:check-update',
        title: '检测应用更新',
        subtitle: '立即从局域网更新服务器检测新版本',
        group: 'actions',
        onSelect: () => {
          onCheckUpdate()
          onClose()
        },
        searchText: 'update upgrade version 更新 升级 检查版本'
      },
      {
        id: 'action:reload',
        title: '热重载外部插件',
        subtitle: '重新扫描 plugins 目录，无需重启应用',
        group: 'actions',
        onSelect: () => {
          onReloadPlugins()
          onClose()
        },
        searchText: 'reload refresh 重载 刷新 插件 plugins'
      },
      {
        id: 'action:open-plugins-dir',
        title: '打开外部插件目录',
        subtitle: '在文件资源管理器中打开 plugins 文件夹',
        group: 'actions',
        onSelect: () => {
          onOpenPluginsDir()
          onClose()
        },
        searchText: 'folder open dir 目录 文件夹 插件'
      },
      {
        id: 'action:manager',
        title: '插件与运行环境中心',
        subtitle: '查看 Python / uv 检测结果与插件清单',
        group: 'actions',
        onSelect: () => {
          onOpenManager()
          onClose()
        },
        searchText: 'manager settings python uv env 插件 管理 环境'
      },
      {
        id: 'action:theme',
        title: theme === 'dark' ? '切换浅色外观' : '切换深色外观',
        subtitle: '在黑曜石深色与暖白浅色主题间切换',
        group: 'actions',
        onSelect: () => {
          onToggleTheme()
          onClose()
        },
        searchText: 'theme dark light 主题 暗色 亮色 夜间'
      }
    ]

    return [...pluginItems, ...pluginActionItems, ...actionItems]
  }, [
    plugins,
    theme,
    onSelectPlugin,
    onRunPluginAction,
    onOpenSettings,
    onClose,
    onReloadPlugins,
    onOpenPluginsDir,
    onOpenMarket,
    onOpenAuth,
    onOpenManager,
    onOpenStudio,
    onCheckUpdate,
    onToggleTheme
  ])

  const filtered = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase()
    if (!q) return items
    return items.filter((item) => item.searchText.includes(q))
  }, [items, deferredQuery])

  useEffect(() => {
    if (open) {
      setQuery('')
      setActiveIndex(0)
      requestAnimationFrame(() => inputRef.current?.focus())
    }
  }, [open])

  useEffect(() => {
    setActiveIndex(0)
  }, [query])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActiveIndex((i) => (filtered.length === 0 ? 0 : (i + 1) % filtered.length))
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveIndex((i) =>
          filtered.length === 0 ? 0 : (i - 1 + filtered.length) % filtered.length
        )
      } else if (e.key === 'Enter') {
        e.preventDefault()
        filtered[activeIndex]?.onSelect()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, filtered, activeIndex, onClose])

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/58 pt-[14vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="w-full max-w-[560px] overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-1)] shadow-[0_24px_64px_-12px_rgba(0,0,0,0.65),var(--specular-top)]">
        {/* Search Input */}
        <div className="flex items-center gap-3 border-b border-[var(--border-hairline)] px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-[var(--text-3)]" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="输入工具名称、关键词或系统命令..."
            className="w-full bg-transparent text-[13.5px] text-[var(--text-1)] placeholder:text-[var(--text-3)] focus:outline-none"
          />
          <Kbd>ESC</Kbd>
        </div>

        {/* Results */}
        <div className="max-h-[52vh] overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <div className="py-12 text-center text-xs text-[var(--text-3)]">
              没有匹配的工具或命令
            </div>
          ) : (
            filtered.map((item, index) => {
              const prevGroup = index > 0 ? filtered[index - 1].group : null
              const showGroupHeader = item.group !== prevGroup
              const isActive = index === activeIndex
              const Icon =
                item.group === 'tools' && item.plugin
                  ? getPluginIcon(item.plugin.manifest.icon)
                  : item.group === 'plugin-actions'
                    ? Zap
                    : item.id === 'action:settings'
                      ? Settings
                      : item.id === 'action:market'
                        ? Store
                        : item.id === 'action:auth'
                          ? User
                          : item.id === 'action:studio'
                            ? Sparkles
                            : item.id === 'action:reload'
                              ? RefreshCw
                              : item.id === 'action:open-plugins-dir'
                                ? FolderOpen
                                : item.id === 'action:theme'
                                  ? theme === 'dark'
                                    ? Sun
                                    : Moon
                                  : Cpu

              return (
                <div key={item.id}>
                  {showGroupHeader && (
                    <div className="px-2.5 pb-1 pt-2 text-[10px] font-medium tracking-wider text-[var(--text-3)] uppercase">
                      {item.group === 'tools'
                        ? '工具'
                        : item.group === 'plugin-actions'
                          ? '插件快捷动作'
                          : '系统命令'}
                    </div>
                  )}

                  <button
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={item.onSelect}
                    className={cn(
                      'relative flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer',
                      isActive ? 'bg-[var(--surface-2)]' : 'hover:bg-[var(--surface-2)]/50'
                    )}
                  >
                    {isActive && (
                      <span className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-[var(--text-1)]" />
                    )}

                    <div
                      className={cn(
                        'flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-1)]',
                        isActive ? 'text-[var(--text-1)]' : 'text-[var(--text-3)]'
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" strokeWidth={1.75} />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[13px] font-medium text-[var(--text-1)]">
                          {item.title}
                        </span>
                        {item.plugin?.manifest.source === 'external' && (
                          <span className="font-mono text-[9.5px] text-[var(--text-3)]">EXT</span>
                        )}
                      </div>
                      <p className="truncate text-[11.5px] text-[var(--text-3)]">
                        {item.subtitle}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {item.badge && (
                        <span className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-3)]">
                          {item.badge}
                        </span>
                      )}
                      {item.group === 'tools' && item.plugin && (
                        <RuntimeBadge runtime={item.plugin.manifest.runtime} minimal />
                      )}
                      {isActive && <Kbd>↵</Kbd>}
                    </div>
                  </button>
                </div>
              )
            })
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-[var(--border-hairline)] bg-[var(--code-bg)] px-4 py-2 text-[11px] text-[var(--text-3)]">
          <span className="flex items-center gap-2">
            <span className="flex items-center gap-1">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd>
              导航
            </span>
            <span className="flex items-center gap-1">
              <Kbd>↵</Kbd>
              执行
            </span>
          </span>
          <span className="font-mono tabular-nums">{filtered.length} 项</span>
        </div>
      </div>
    </div>
  )
}
