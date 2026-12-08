import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, LayoutGrid, List, Search, Star } from 'lucide-react'
import type { PluginCategory } from '@shared/types'
import { cn } from '../lib/cn'
import { getPluginIcon } from '../lib/icons'
import { CATEGORY_META, type RegisteredPlugin } from '../lib/plugin-registry'
import { Kbd, RuntimeBadge, SegmentedControl, type SegmentedOption } from './ui'

interface HomeViewProps {
  plugins: RegisteredPlugin[]
  favorites: string[]
  onSelectPlugin: (id: string) => void
  onToggleFavorite: (id: string) => void
}

const VIEW_MODE_KEY = 'toolbox.home.viewmode.v1'

export const HomeView = memo(function HomeView({
  plugins,
  favorites,
  onSelectPlugin,
  onToggleFavorite
}: HomeViewProps) {
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  const [category, setCategory] = useState<PluginCategory | 'all'>('all')
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(() => {
    return localStorage.getItem(VIEW_MODE_KEY) === 'list' ? 'list' : 'grid'
  })
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    localStorage.setItem(VIEW_MODE_KEY, viewMode)
  }, [viewMode])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA'
      ) {
        e.preventDefault()
        searchRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const favoriteSet = useMemo(() => new Set(favorites), [favorites])

  const categoryOptions = useMemo<SegmentedOption<PluginCategory | 'all'>[]>(() => {
    const counts = new Map<PluginCategory, number>()
    for (const p of plugins) {
      counts.set(p.manifest.category, (counts.get(p.manifest.category) ?? 0) + 1)
    }

    const opts: SegmentedOption<PluginCategory | 'all'>[] = [
      { value: 'all', label: '全部', count: plugins.length }
    ]

    for (const cat of Object.keys(CATEGORY_META) as PluginCategory[]) {
      const count = counts.get(cat) ?? 0
      if (count > 0) {
        opts.push({
          value: cat,
          label: CATEGORY_META[cat].label.replace('工具', ''),
          count
        })
      }
    }
    return opts
  }, [plugins])

  const filtered = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase()
    return plugins.filter((item) => {
      if (category !== 'all' && item.manifest.category !== category) return false
      if (!q) return true
      const haystack = [
        item.manifest.id,
        item.manifest.name,
        item.manifest.description,
        item.manifest.runtime,
        ...item.manifest.keywords
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(q)
    })
  }, [plugins, deferredQuery, category])

  const favoritePlugins = useMemo(
    () => plugins.filter((p) => favoriteSet.has(p.manifest.id)),
    [plugins, favoriteSet]
  )

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-8">
      {/* Quiet Editorial Header */}
      <div className="flex flex-col gap-4 border-b border-[var(--border-hairline)] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-[19px] font-semibold tracking-[-0.02em] text-[var(--text-1)]">
            工作台
          </h1>
          <p className="mt-1 text-xs text-[var(--text-3)] tabular-nums">
            共 {plugins.length} 个工具 · 支持内置 React 模块与外部 Python / Node 热加载插件
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-3)]" />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="筛选工具..."
              className="h-8 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] pl-8 pr-8 text-xs text-[var(--text-1)] placeholder:text-[var(--text-3)] transition-colors focus:border-[var(--border-focus)] focus:outline-none"
            />
            {!query && (
              <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2">
                <Kbd>/</Kbd>
              </span>
            )}
          </div>

          <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              title="网格视图"
              className={cn(
                'flex h-7 w-7 items-center justify-center rounded-md transition-colors cursor-pointer',
                viewMode === 'grid'
                  ? 'bg-[var(--surface-1)] text-[var(--text-1)] shadow-xs'
                  : 'text-[var(--text-3)] hover:text-[var(--text-1)]'
              )}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              title="紧凑列表视图"
              className={cn(
                'flex h-7 w-7 items-center justify-center rounded-md transition-colors cursor-pointer',
                viewMode === 'list'
                  ? 'bg-[var(--surface-1)] text-[var(--text-1)] shadow-xs'
                  : 'text-[var(--text-3)] hover:text-[var(--text-1)]'
              )}
            >
              <List className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Category Filter Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          options={categoryOptions}
          value={category}
          onChange={setCategory}
        />

        {query && (
          <button
            type="button"
            onClick={() => setQuery('')}
            className="text-xs text-[var(--text-3)] transition-colors hover:text-[var(--text-1)] cursor-pointer"
          >
            清除筛选 ({filtered.length})
          </button>
        )}
      </div>

      {/* Pinned Favorites Bar */}
      {favoritePlugins.length > 0 && !query && category === 'all' && (
        <section className="space-y-2.5">
          <div className="text-[11px] font-medium tracking-wider text-[var(--text-3)] uppercase">
            置顶收藏
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {favoritePlugins.map((plugin) => {
              const Icon = getPluginIcon(plugin.manifest.icon)
              return (
                <button
                  key={`pin-${plugin.manifest.id}`}
                  type="button"
                  onClick={() => onSelectPlugin(plugin.manifest.id)}
                  className="surface-card group flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-left cursor-pointer"
                >
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-2)] transition-colors group-hover:text-[var(--text-1)]">
                    <Icon className="h-3.5 w-3.5" strokeWidth={1.75} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium text-[var(--text-1)]">
                      {plugin.manifest.name}
                    </div>
                  </div>
                  <RuntimeBadge runtime={plugin.manifest.runtime} minimal />
                </button>
              )
            })}
          </div>
        </section>
      )}

      {/* Main Tool Collection */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between text-[11px] font-medium tracking-wider text-[var(--text-3)] uppercase">
          <span>
            {category === 'all' ? '全部工具' : CATEGORY_META[category].label}
          </span>
          <span className="font-mono tabular-nums">{filtered.length}</span>
        </div>

        {filtered.length === 0 ? (
          <div className="surface-panel rounded-xl py-14 text-center text-xs text-[var(--text-3)]">
            未找到匹配的工具，可按 <Kbd>Ctrl</Kbd> <Kbd>K</Kbd> 搜索或往{' '}
            <code className="font-mono text-[var(--text-2)]">plugins/</code> 目录放入新插件。
          </div>
        ) : viewMode === 'grid' ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((plugin) => (
              <ToolGridCard
                key={plugin.manifest.id}
                plugin={plugin}
                isFavorite={favoriteSet.has(plugin.manifest.id)}
                onOpen={() => onSelectPlugin(plugin.manifest.id)}
                onToggleFavorite={() => onToggleFavorite(plugin.manifest.id)}
              />
            ))}
          </div>
        ) : (
          <div className="surface-panel divide-y divide-[var(--border-hairline)] overflow-hidden rounded-xl">
            {filtered.map((plugin) => (
              <ToolListRow
                key={plugin.manifest.id}
                plugin={plugin}
                isFavorite={favoriteSet.has(plugin.manifest.id)}
                onOpen={() => onSelectPlugin(plugin.manifest.id)}
                onToggleFavorite={() => onToggleFavorite(plugin.manifest.id)}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  )
})

function ToolGridCard({
  plugin,
  isFavorite,
  onOpen,
  onToggleFavorite
}: {
  plugin: RegisteredPlugin
  isFavorite: boolean
  onOpen: () => void
  onToggleFavorite: () => void
}) {
  const { manifest } = plugin
  const Icon = getPluginIcon(manifest.icon)

  return (
    <div
      onClick={onOpen}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen()
        }
      }}
      className="surface-card group flex flex-col justify-between rounded-xl p-4 cursor-pointer"
    >
      <div>
        <div className="flex items-start justify-between gap-2">
          <div className="flex h-8.5 w-8.5 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-2)] transition-colors group-hover:border-[var(--border-strong)] group-hover:text-[var(--text-1)]">
            <Icon className="h-4 w-4" strokeWidth={1.7} />
          </div>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onToggleFavorite()
            }}
            title={isFavorite ? '取消收藏' : '加入收藏'}
            className={cn(
              'flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-3)] transition-[color,background-color,opacity] hover:bg-[var(--surface-2)] hover:text-[var(--text-1)] cursor-pointer',
              isFavorite ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
            )}
          >
            <Star
              className={cn(
                'h-3.5 w-3.5',
                isFavorite && 'fill-amber-400 text-amber-400'
              )}
            />
          </button>
        </div>

        <h3 className="mt-3.5 text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text-1)]">
          {manifest.name}
        </h3>
        <p className="mt-1 line-clamp-2 text-[12px] leading-[1.6] text-[var(--text-2)]">
          {manifest.description}
        </p>
      </div>

      <div className="mt-4 flex items-center justify-between border-t border-[var(--border-hairline)] pt-2.5">
        <div className="flex items-center gap-2.5">
          <RuntimeBadge runtime={manifest.runtime} minimal />
          {manifest.source === 'external' && (
            <span className="font-mono text-[10px] text-[var(--text-3)]">
              · 热加载
            </span>
          )}
        </div>

        <ArrowUpRight className="h-3.5 w-3.5 -translate-x-0.5 text-[var(--text-3)] opacity-0 transition-[transform,opacity,color] duration-150 group-hover:translate-x-0 group-hover:text-[var(--text-1)] group-hover:opacity-100" />
      </div>
    </div>
  )
}

function ToolListRow({
  plugin,
  isFavorite,
  onOpen,
  onToggleFavorite
}: {
  plugin: RegisteredPlugin
  isFavorite: boolean
  onOpen: () => void
  onToggleFavorite: () => void
}) {
  const { manifest } = plugin
  const Icon = getPluginIcon(manifest.icon)

  return (
    <div
      onClick={onOpen}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen()
        }
      }}
      className="group flex items-center gap-3.5 px-4 py-2.5 transition-colors hover:bg-[var(--surface-2)]/70 cursor-pointer"
    >
      <div className="flex h-7.5 w-7.5 shrink-0 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-2)] group-hover:text-[var(--text-1)]">
        <Icon className="h-3.5 w-3.5" strokeWidth={1.75} />
      </div>

      <div className="flex min-w-0 flex-1 items-baseline gap-3">
        <span className="shrink-0 text-[13px] font-medium text-[var(--text-1)]">
          {manifest.name}
        </span>
        <span className="truncate text-xs text-[var(--text-3)]">
          {manifest.description}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-3">
        {manifest.source === 'external' && (
          <span className="font-mono text-[10px] text-[var(--text-3)]">EXT</span>
        )}
        <RuntimeBadge runtime={manifest.runtime} minimal />
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onToggleFavorite()
          }}
          className={cn(
            'flex h-6 w-6 items-center justify-center rounded text-[var(--text-3)] transition hover:text-[var(--text-1)] cursor-pointer',
            isFavorite ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
          )}
        >
          <Star
            className={cn(
              'h-3.5 w-3.5',
              isFavorite && 'fill-amber-400 text-amber-400'
            )}
          />
        </button>
      </div>
    </div>
  )
}
