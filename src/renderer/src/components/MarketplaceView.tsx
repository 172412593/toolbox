import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react'
import {
  ArrowUpRight,
  Award,
  Check,
  Clock,
  Crown,
  Download,
  Flame,
  FolderOpen,
  Medal,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  User,
  X
} from 'lucide-react'
import type {
  HubAuthState,
  MarketPluginItem,
  PluginCategory,
  PluginManifest
} from '@shared/types'
import { cn } from '../lib/cn'
import { getPluginIcon } from '../lib/icons'
import { CATEGORY_META } from '../lib/plugin-registry'
import {
  BrandLogoLoader,
  Button,
  Card,
  DropdownSelect,
  Input,
  RuntimeBadge,
  SegmentedControl,
  Textarea,
  type SegmentedOption
} from './ui'

interface MarketplaceViewProps {
  auth: HubAuthState
  installedExternal: PluginManifest[]
  initialAuthorFilter?: 'all' | 'mine'
  onRequireAuth: () => void
  onPluginInstalled: (pluginId: string, pluginName: string, isUpdate: boolean) => Promise<void>
  onOpenPlugin: (pluginId: string) => void
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0)
  const pb = b.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return ''
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 60) return '刚刚更新'
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`
  const diffDays = Math.floor(diffSec / 86400)
  if (diffDays < 7) return `${diffDays} 天前`
  const d = new Date(ts)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return d.getFullYear() === new Date().getFullYear()
    ? `${mm}-${dd}`
    : `${d.getFullYear()}-${mm}-${dd}`
}

type PodiumRank = 1 | 2 | 3

const PODIUM_STYLES: Record<
  PodiumRank,
  {
    cardClass: string
    badgeClass: string
    iconBoxClass: string
    downloadsClass: string
    watermarkClass: string
    label: string
    numeral: string
    Icon: typeof Crown
  }
> = {
  1: {
    cardClass: 'market-podium-card market-podium-1',
    badgeClass:
      'border-amber-500/40 bg-gradient-to-r from-amber-500/20 via-yellow-400/15 to-amber-500/10 text-amber-700 dark:border-amber-400/35 dark:text-amber-300',
    iconBoxClass:
      'border-amber-500/35 bg-gradient-to-br from-amber-500/20 to-amber-500/5 text-amber-600 dark:border-amber-400/35 dark:text-amber-300 shadow-[inset_0_1px_0_rgba(255,255,255,0.22)]',
    downloadsClass: 'text-amber-700 dark:text-amber-300 font-semibold',
    watermarkClass: 'text-amber-500/10 dark:text-amber-300/[0.08]',
    label: 'TOP 1',
    numeral: '01',
    Icon: Crown
  },
  2: {
    cardClass: 'market-podium-card market-podium-2',
    badgeClass:
      'border-slate-400/45 bg-gradient-to-r from-slate-400/20 via-slate-300/15 to-slate-400/10 text-slate-700 dark:border-slate-300/32 dark:text-slate-200',
    iconBoxClass:
      'border-slate-400/40 bg-gradient-to-br from-slate-400/20 to-slate-400/5 text-slate-700 dark:border-slate-300/30 dark:text-slate-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.2)]',
    downloadsClass: 'text-slate-700 dark:text-slate-200 font-semibold',
    watermarkClass: 'text-slate-500/10 dark:text-slate-200/[0.07]',
    label: 'TOP 2',
    numeral: '02',
    Icon: Medal
  },
  3: {
    cardClass: 'market-podium-card market-podium-3',
    badgeClass:
      'border-orange-500/38 bg-gradient-to-r from-orange-500/18 via-amber-600/12 to-orange-500/10 text-orange-700 dark:border-orange-400/32 dark:text-orange-300',
    iconBoxClass:
      'border-orange-500/34 bg-gradient-to-br from-orange-500/18 to-orange-500/5 text-orange-700 dark:border-orange-400/30 dark:text-orange-300 shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]',
    downloadsClass: 'text-orange-700 dark:text-orange-300 font-semibold',
    watermarkClass: 'text-orange-500/10 dark:text-orange-300/[0.07]',
    label: 'TOP 3',
    numeral: '03',
    Icon: Award
  }
}

export function MarketplaceView({
  auth,
  installedExternal,
  initialAuthorFilter = 'all',
  onRequireAuth,
  onPluginInstalled,
  onOpenPlugin
}: MarketplaceViewProps) {
  const [items, setItems] = useState<MarketPluginItem[]>([])
  const [serverUrl, setServerUrl] = useState(auth.serverUrl)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)

  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  const [category, setCategory] = useState<PluginCategory | 'all' | 'mine'>(
    initialAuthorFilter === 'mine' ? 'mine' : 'all'
  )
  const [sort, setSort] = useState<'popular' | 'newest'>('popular')

  const [installingId, setInstallingId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  // Publish Modal state
  const [publishOpen, setPublishOpen] = useState(false)
  const [publishSource, setPublishSource] = useState<'local' | 'file'>('local')
  const [selectedLocalId, setSelectedLocalId] = useState('')
  const [selectedFilePath, setSelectedFilePath] = useState('')
  const [changelog, setChangelog] = useState('')
  const [publishing, setPublishing] = useState(false)
  const [publishError, setPublishError] = useState<string | null>(null)

  useEffect(() => {
    if (initialAuthorFilter === 'mine') {
      setCategory('mine')
    }
  }, [initialAuthorFilter])

  const fetchMarket = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const res = await window.toolbox.hub.listMarketPlugins({ sort: 'popular' })
      setServerUrl(res.serverUrl)
      if (res.ok) {
        setItems(res.plugins)
      } else {
        setLoadError(res.error || '无法连接到插件广场服务器')
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchMarket()
  }, [fetchMarket])

  useEffect(() => {
    if (!selectedLocalId && installedExternal.length > 0) {
      setSelectedLocalId(installedExternal[0].id)
    }
  }, [installedExternal, selectedLocalId])

  const installedById = useMemo(() => {
    const map = new Map<string, PluginManifest>()
    for (const p of installedExternal) {
      const prev = map.get(p.id)
      if (!prev || compareSemver(p.version, prev.version) > 0) {
        map.set(p.id, p)
      }
    }
    return map
  }, [installedExternal])

  // Global Top 3 hot ranking across the marketplace (by downloads DESC, then updatedAt DESC)
  const popularRankById = useMemo(() => {
    const ranked = [...items].sort(
      (a, b) => b.downloads - a.downloads || b.updatedAt.localeCompare(a.updatedAt)
    )
    const map = new Map<string, PodiumRank>()
    ranked.slice(0, 3).forEach((item, idx) => {
      map.set(item.id, (idx + 1) as PodiumRank)
    })
    return map
  }, [items])

  const filtered = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase()
    const matched = items.filter((item) => {
      if (category === 'mine') {
        if (!auth.user || item.authorId !== auth.user.id) return false
      } else if (category !== 'all' && item.category !== category) {
        return false
      }
      if (!q) return true
      return [
        item.id,
        item.name,
        item.description,
        item.authorName,
        item.authorUsername,
        item.runtime,
        ...item.keywords
      ]
        .join(' ')
        .toLowerCase()
        .includes(q)
    })

    return matched.sort((a, b) =>
      sort === 'popular'
        ? b.downloads - a.downloads || b.updatedAt.localeCompare(a.updatedAt)
        : b.updatedAt.localeCompare(a.updatedAt) || b.downloads - a.downloads
    )
  }, [items, deferredQuery, category, auth.user, sort])

  const categoryOptions = useMemo<SegmentedOption<PluginCategory | 'all' | 'mine'>[]>(() => {
    const opts: SegmentedOption<PluginCategory | 'all' | 'mine'>[] = [
      { value: 'all', label: '全部', count: items.length }
    ]
    if (auth.loggedIn && auth.user) {
      const myCount = items.filter((i) => i.authorId === auth.user?.id).length
      opts.push({ value: 'mine', label: '我发布的', count: myCount })
    }
    for (const cat of Object.keys(CATEGORY_META) as PluginCategory[]) {
      const count = items.filter((i) => i.category === cat).length
      if (count > 0) {
        opts.push({ value: cat, label: CATEGORY_META[cat].label.replace('工具', ''), count })
      }
    }
    return opts
  }, [items, auth.loggedIn, auth.user])

  const handleOpenPublish = () => {
    if (!auth.loggedIn) {
      onRequireAuth()
      return
    }
    setPublishError(null)
    setChangelog('')
    if (installedExternal.length > 0) {
      setPublishSource('local')
      setSelectedLocalId((prev) => prev || installedExternal[0].id)
    } else {
      setPublishSource('file')
    }
    setPublishOpen(true)
  }

  const handlePickPublishFile = async () => {
    const picked = await window.toolbox.app.pickPath({
      title: '选择要发布的插件包 (.tbplugin / .zip / .tbplugin.json)',
      mode: 'file',
      filters: [{ name: 'ToolBox 插件包', extensions: ['tbplugin', 'zip', 'json'] }]
    })
    if (picked) setSelectedFilePath(picked)
  }

  const handleDoPublish = async () => {
    setPublishError(null)
    setPublishing(true)
    try {
      const res =
        publishSource === 'local'
          ? await window.toolbox.hub.publishLocalPlugin({
              pluginId: selectedLocalId,
              changelog
            })
          : await window.toolbox.hub.publishPackageFile({
              filePath: selectedFilePath,
              changelog
            })

      if (res.ok && res.plugin) {
        setPublishOpen(false)
        setBanner({
          kind: 'ok',
          text: `已成功发布「${res.plugin.name}」v${res.plugin.version} 到插件广场`
        })
        await fetchMarket()
      } else {
        setPublishError(res.error || '发布失败')
      }
    } finally {
      setPublishing(false)
    }
  }

  const handleInstall = async (item: MarketPluginItem) => {
    const isUpdate = installedById.has(item.id)
    setInstallingId(item.id)
    setBanner(null)
    try {
      const res = await window.toolbox.hub.installMarketPlugin(item.id)
      if (res.ok && res.pluginId) {
        await onPluginInstalled(res.pluginId, res.pluginName || item.name, isUpdate)
        setBanner({
          kind: 'ok',
          text: isUpdate
            ? `已更新「${item.name}」至 v${item.version}`
            : `已安装「${item.name}」v${item.version}`
        })
        await fetchMarket()
      } else {
        setBanner({ kind: 'err', text: res.error || (isUpdate ? '更新失败' : '安装失败') })
      }
    } finally {
      setInstallingId(null)
    }
  }

  const handleDelete = async (item: MarketPluginItem) => {
    setDeletingId(item.id)
    setBanner(null)
    try {
      const res = await window.toolbox.hub.deleteMarketPlugin(item.id)
      if (res.ok) {
        setBanner({ kind: 'ok', text: `已从插件广场下架「${item.name}」` })
        await fetchMarket()
      } else {
        setBanner({ kind: 'err', text: res.error || '下架失败' })
      }
    } finally {
      setDeletingId(null)
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-5 pb-8">
      {/* Editorial Header */}
      <div className="flex flex-col gap-4 border-b border-[var(--border-hairline)] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-[19px] font-semibold tracking-[-0.02em]">插件广场</h1>
            <span className="rounded border border-[var(--border-hairline)] bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-3)]">
              {serverUrl}
            </span>
          </div>
          <p className="mt-1 text-xs text-[var(--text-3)]">
            浏览团队成员发布的工具插件，一键热加载安装或将你本地的插件发布共享。
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" onClick={fetchMarket} disabled={loading}>
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            刷新
          </Button>
          <Button size="sm" variant="primary" onClick={handleOpenPublish}>
            <Upload className="h-3.5 w-3.5" />
            {auth.loggedIn ? '发布插件' : '登录后发布'}
          </Button>
        </div>
      </div>

      {/* Filter & Sort Controls */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <SegmentedControl
          options={categoryOptions}
          value={category}
          onChange={setCategory}
        />

        <div className="flex items-center gap-2">
          <div className="relative flex-1 sm:w-56">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-3)]" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索插件、作者或关键词..."
              className="h-8 pl-8 text-xs"
            />
          </div>
          <div
            role="tablist"
            aria-label="插件排序方式"
            className="inline-flex h-8 shrink-0 items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)] p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={sort === 'popular'}
              onClick={() => setSort('popular')}
              className={cn(
                'inline-flex h-full items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer select-none',
                sort === 'popular'
                  ? 'border border-[var(--border-hairline)] bg-[var(--surface-1)] text-[var(--text-1)] shadow-xs'
                  : 'border border-transparent text-[var(--text-2)] hover:text-[var(--text-1)]'
              )}
            >
              <Flame
                className={cn(
                  'h-3.5 w-3.5',
                  sort === 'popular' ? 'text-amber-500 dark:text-amber-400' : 'text-[var(--text-3)]'
                )}
              />
              热门
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sort === 'newest'}
              onClick={() => setSort('newest')}
              className={cn(
                'inline-flex h-full items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer select-none',
                sort === 'newest'
                  ? 'border border-[var(--border-hairline)] bg-[var(--surface-1)] text-[var(--text-1)] shadow-xs'
                  : 'border border-transparent text-[var(--text-2)] hover:text-[var(--text-1)]'
              )}
            >
              <Clock
                className={cn(
                  'h-3.5 w-3.5',
                  sort === 'newest' ? 'text-[var(--text-1)]' : 'text-[var(--text-3)]'
                )}
              />
              最近更新
            </button>
          </div>
        </div>
      </div>

      {banner && (
        <div
          className={cn(
            'flex items-center justify-between gap-2 rounded-lg border px-3.5 py-2 text-xs',
            banner.kind === 'ok'
              ? 'border-emerald-500/25 bg-emerald-500/[0.06] text-emerald-600 dark:text-emerald-400'
              : 'border-red-500/25 bg-red-500/[0.06] text-red-500 dark:text-red-400'
          )}
        >
          <span className="flex items-center gap-1.5">
            {banner.kind === 'ok' && <Check className="h-3.5 w-3.5" />}
            {banner.text}
          </span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-[var(--text-3)] hover:text-[var(--text-1)] cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {loadError && (
        <Card className="p-6 text-center">
          <div className="text-sm font-medium text-red-500 dark:text-red-400">
            无法连接到插件广场服务器
          </div>
          <p className="mt-1 font-mono text-xs text-[var(--text-3)]">{loadError}</p>
          <div className="mt-3">
            <Button size="xs" variant="secondary" onClick={fetchMarket}>
              重试连接
            </Button>
          </div>
        </Card>
      )}

      {/* Marketplace Grid */}
      {!loadError && (
        <>
          {filtered.length === 0 ? (
            <Card className="py-14 text-center text-xs text-[var(--text-3)]">
              {loading ? (
                <div className="h-14">
                  <BrandLogoLoader size={28} />
                </div>
              ) : category === 'mine' ? (
                '你还没有发布过插件，点击右上角「发布插件」分享第一个工具吧。'
              ) : (
                '没有匹配的插件'
              )}
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
              {filtered.map((item) => {
                const Icon = getPluginIcon(item.icon)
                const local = installedById.get(item.id)
                const hasUpdate = local ? compareSemver(item.version, local.version) > 0 : false
                const isMine = Boolean(auth.user && item.authorId === auth.user.id)
                const isInstalling = installingId === item.id
                const podiumRank = sort === 'popular' ? popularRankById.get(item.id) : undefined
                const podium = podiumRank ? PODIUM_STYLES[podiumRank] : null
                const PodiumIcon = podium?.Icon
                const updatedLabel = formatRelativeTime(item.updatedAt)

                return (
                  <div
                    key={item.id}
                    className={cn(
                      'flex flex-col justify-between rounded-xl p-4',
                      podium ? podium.cardClass : 'surface-card'
                    )}
                  >
                    {/* Subtle oversized rank numeral watermark for Top 3 */}
                    {podium && (
                      <span
                        aria-hidden="true"
                        className={cn(
                          'pointer-events-none absolute right-3.5 top-9 select-none font-mono text-[42px] leading-none font-bold tracking-tighter',
                          podium.watermarkClass
                        )}
                      >
                        {podium.numeral}
                      </span>
                    )}

                    <div className="relative z-10">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <div
                            className={cn(
                              'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border',
                              podium
                                ? podium.iconBoxClass
                                : 'border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-1)]'
                            )}
                          >
                            <Icon className="h-4 w-4" strokeWidth={1.7} />
                          </div>
                          {podium && PodiumIcon && (
                            <span
                              className={cn(
                                'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold tracking-wide',
                                podium.badgeClass
                              )}
                            >
                              <PodiumIcon className="h-3 w-3" strokeWidth={2.1} />
                              {podium.label}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[10.5px] tabular-nums text-[var(--text-3)]">
                            v{item.version}
                          </span>
                          <RuntimeBadge runtime={item.runtime} />
                          {isMine && (
                            <button
                              type="button"
                              onClick={() => handleDelete(item)}
                              disabled={deletingId === item.id}
                              title="从插件广场下架"
                              className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-3)] hover:bg-[var(--surface-2)] hover:text-red-500 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      <h3 className="mt-3 text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text-1)]">
                        {item.name}
                      </h3>
                      <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[var(--text-2)]">
                        {item.description}
                      </p>

                      {item.changelog && (
                        <div className="mt-2.5 truncate rounded-md border border-[var(--border-hairline)] bg-[var(--code-bg)] px-2 py-1 text-[11px] text-[var(--text-3)]">
                          {item.changelog}
                        </div>
                      )}
                    </div>

                    <div className="relative z-10 mt-4 flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-3">
                      <div className="min-w-0 font-mono text-[10.5px] text-[var(--text-3)]">
                        <div className="flex items-center gap-1.5 truncate text-[var(--text-2)]">
                          <User className="h-3 w-3 shrink-0 opacity-70" />
                          <span className="truncate">{item.authorName}</span>
                          {updatedLabel && (
                            <span
                              className={cn(
                                'shrink-0 text-[10px]',
                                sort === 'newest'
                                  ? 'text-[var(--text-2)]'
                                  : 'text-[var(--text-3)]'
                              )}
                              title={new Date(item.updatedAt).toLocaleString()}
                            >
                              · {updatedLabel}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1 tabular-nums">
                          {podium ? (
                            <span
                              className={cn(
                                'inline-flex items-center gap-1',
                                podium.downloadsClass
                              )}
                            >
                              <Flame className="h-3 w-3" />
                              {item.downloads} 次下载
                            </span>
                          ) : (
                            <span>{item.downloads} 次下载</span>
                          )}
                          <span>· {formatBytes(item.sizeBytes)}</span>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {local && !hasUpdate ? (
                          <Button
                            size="xs"
                            variant="secondary"
                            onClick={() => onOpenPlugin(item.id)}
                          >
                            打开
                            <ArrowUpRight className="h-3 w-3" />
                          </Button>
                        ) : (
                          <Button
                            size="xs"
                            variant="primary"
                            onClick={() => handleInstall(item)}
                            disabled={isInstalling}
                          >
                            <Download className="h-3 w-3" />
                            {isInstalling
                              ? hasUpdate
                                ? '更新中...'
                                : '安装中...'
                              : hasUpdate
                                ? `更新 v${item.version}`
                                : '安装'}
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}

      {/* Publish Plugin Modal */}
      {publishOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/62 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setPublishOpen(false)
          }}
        >
          <div className="w-full max-w-[480px] overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-1)] shadow-[0_24px_64px_-12px_rgba(0,0,0,0.7),var(--specular-top)]">
            <div className="flex h-12 items-center justify-between border-b border-[var(--border-hairline)] px-5">
              <span className="text-[13.5px] font-semibold">发布插件到广场</span>
              <button
                type="button"
                onClick={() => setPublishOpen(false)}
                className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-3)] hover:bg-[var(--surface-2)] hover:text-[var(--text-1)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              <SegmentedControl<'local' | 'file'>
                className="w-full justify-between"
                value={publishSource}
                onChange={setPublishSource}
                options={[
                  {
                    value: 'local',
                    label: '从本机已装插件发布',
                    count: installedExternal.length
                  },
                  { value: 'file', label: '选择插件包文件发布' }
                ]}
              />

              {publishSource === 'local' ? (
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--text-2)]">
                    选择本地外部插件
                  </label>
                  {installedExternal.length > 0 ? (
                    <DropdownSelect
                      className="w-full"
                      value={selectedLocalId}
                      onChange={setSelectedLocalId}
                      options={installedExternal.map((p) => ({
                        value: p.id,
                        label: `${p.name} (${p.id})`,
                        hint: `v${p.version}`
                      }))}
                    />
                  ) : (
                    <div className="rounded-lg border border-dashed border-[var(--border-hairline)] bg-[var(--code-bg)] p-3 text-xs text-[var(--text-3)]">
                      本机暂无外部插件，请先在右上角「AI 插件」安装或切换到「选择插件包文件发布」。
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--text-2)]">
                    插件包路径（.tbplugin / .zip / .tbplugin.json）
                  </label>
                  <div className="flex gap-2">
                    <Input
                      value={selectedFilePath}
                      onChange={(e) => setSelectedFilePath(e.target.value)}
                      placeholder="点击右侧浏览选择插件包..."
                      className="font-mono text-xs"
                    />
                    <Button size="sm" variant="secondary" onClick={handlePickPublishFile}>
                      <FolderOpen className="h-3.5 w-3.5" />
                      浏览
                    </Button>
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[var(--text-2)]">
                  版本说明 / 更新日志（可选）
                </label>
                <Textarea
                  rows={3}
                  value={changelog}
                  onChange={(e) => setChangelog(e.target.value)}
                  placeholder="例如：支持批量拖拽处理，新增 Excel 导出选项..."
                />
              </div>

              {publishError && (
                <div className="rounded-lg border border-red-500/25 bg-red-500/[0.06] px-3 py-2 text-xs text-red-500 dark:text-red-400">
                  {publishError}
                </div>
              )}

              <div className="flex items-center justify-between border-t border-[var(--border-hairline)] pt-3.5">
                <span className="font-mono text-[11px] text-[var(--text-3)]">
                  发布者：{auth.user?.displayName} (@{auth.user?.username})
                </span>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setPublishOpen(false)}>
                    取消
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={handleDoPublish}
                    disabled={
                      publishing ||
                      (publishSource === 'local' ? !selectedLocalId : !selectedFilePath.trim())
                    }
                  >
                    <Upload className="h-3.5 w-3.5" />
                    {publishing ? '正在发布...' : '立即发布'}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
