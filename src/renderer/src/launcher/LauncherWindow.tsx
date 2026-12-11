import { useEffect, useRef, useState } from 'react'
import {
  Calculator,
  Clipboard,
  Command,
  Database,
  Puzzle,
  Search,
  Send,
  Sparkles,
  Zap
} from 'lucide-react'
import type { LauncherResultItem, TransferTargetDescriptor } from '@shared/types'

function CategoryIcon({ category }: { category: LauncherResultItem['category'] }) {
  if (category === 'instant') return <Calculator className="h-4 w-4 text-amber-400" />
  if (category === 'manbo') return <Sparkles className="h-4 w-4 text-amber-400" />
  if (category === 'clipboard') return <Clipboard className="h-4 w-4 text-sky-400" />
  if (category === 'storage') return <Database className="h-4 w-4 text-emerald-400" />
  if (category === 'action') return <Zap className="h-4 w-4 text-violet-400" />
  if (category === 'system') return <Command className="h-4 w-4 text-zinc-300" />
  return <Puzzle className="h-4 w-4 text-zinc-300" />
}

export function LauncherWindow() {
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<LauncherResultItem[]>([])
  const [selectedIdx, setSelectedIdx] = useState(0)
  const [sendToOpen, setSendToOpen] = useState(false)
  const [sendTargets, setSendTargets] = useState<TransferTargetDescriptor[]>([])

  useEffect(() => {
    document.documentElement.classList.add('dark', 'tb-transparent-window')
    const offOpen = window.toolbox.launcher.onOpened((ev) => {
      setQuery(ev?.query || '')
      setSelectedIdx(0)
      setSendToOpen(false)
      setTimeout(() => {
        inputRef.current?.focus()
        inputRef.current?.select()
      }, 20)
    })
    return () => {
      offOpen()
      document.documentElement.classList.remove('tb-transparent-window')
    }
  }, [])

  useEffect(() => {
    let alive = true
    void window.toolbox.launcher.query(query).then((list) => {
      if (!alive) return
      setItems(list || [])
      setSelectedIdx(0)
      setSendToOpen(false)
    })
    return () => {
      alive = false
    }
  }, [query])

  const selectedItem = items[selectedIdx] ?? null

  const openSendToForSelected = async () => {
    if (!selectedItem) return
    const payloadText = selectedItem.copyText || selectedItem.prompt || selectedItem.title
    const list = await window.toolbox.transfer.listTargets({ kind: 'text', text: payloadText })
    setSendTargets(list.slice(0, 6))
    setSendToOpen(true)
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      if (sendToOpen) {
        setSendToOpen(false)
      } else {
        window.toolbox.launcher.hide()
      }
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSendToOpen(false)
      setSelectedIdx((i) => (items.length ? (i + 1) % items.length : 0))
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSendToOpen(false)
      setSelectedIdx((i) => (items.length ? (i - 1 + items.length) % items.length : 0))
      return
    }
    if (e.key === 'Tab') {
      e.preventDefault()
      if (sendToOpen) {
        setSendToOpen(false)
      } else if (selectedItem) {
        void openSendToForSelected()
      }
      return
    }
    if (e.key === 'Enter' && selectedItem) {
      e.preventDefault()
      void window.toolbox.launcher.execute(selectedItem)
    }
  }

  return (
    <div
      className="flex h-screen w-screen flex-col p-2.5 select-none"
      onKeyDown={handleKeyDown}
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#121218]/96 text-zinc-100 shadow-[0_24px_60px_rgba(0,0,0,0.65)] backdrop-blur-xl">
        {/* Search Bar */}
        <div className="flex items-center gap-3 border-b border-white/10 px-4 py-3">
          <Search className="h-4.5 w-4.5 shrink-0 text-amber-400" />
          <input
            ref={inputRef}
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜插件、算术、时间戳、uuid、cb 剪贴板、kv 存储、@曼波 指令..."
            className="w-full bg-transparent text-[14px] text-zinc-100 placeholder:text-zinc-500 outline-none"
          />
          <span className="shrink-0 rounded-md border border-white/10 bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
            ESC
          </span>
        </div>

        {/* Mode Quick Pills */}
        <div className="flex items-center gap-1.5 border-b border-white/6 bg-white/[0.02] px-4 py-1.5 text-[11px]">
          {[
            { label: '全部', prefix: '' },
            { label: 'cb 剪贴板', prefix: 'cb ' },
            { label: 'kv 统一数据', prefix: 'kv ' },
            { label: '@曼波 Agent', prefix: '@曼波 ' },
            { label: 'ts 时间戳', prefix: 'ts' },
            { label: 'uuid', prefix: 'uuid' }
          ].map((pill) => (
            <button
              key={pill.label}
              type="button"
              onClick={() => {
                setQuery(pill.prefix)
                inputRef.current?.focus()
              }}
              className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 text-zinc-300 transition-colors hover:border-amber-400/50 hover:text-amber-300 cursor-pointer"
            >
              {pill.label}
            </button>
          ))}
        </div>

        {/* Results List */}
        <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-2">
          {items.length === 0 ? (
            <div className="py-12 text-center text-xs text-zinc-500">
              未找到匹配结果 · 可直接输入 <span className="text-amber-400">@曼波 你的问题</span> 交给 Agent 处理
            </div>
          ) : (
            items.map((item, idx) => {
              const active = idx === selectedIdx
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onClick={() => void window.toolbox.launcher.execute(item)}
                  className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors cursor-pointer ${
                    active ? 'bg-amber-500/16 ring-1 ring-amber-400/40' : 'hover:bg-white/6'
                  }`}
                >
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/5">
                    <CategoryIcon category={item.category} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium text-zinc-100">
                      {item.title}
                    </div>
                    {item.subtitle && (
                      <div className="truncate text-[11px] text-zinc-400">{item.subtitle}</div>
                    )}
                  </div>
                  {item.badge && (
                    <span className="shrink-0 rounded-md border border-white/10 bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                      {item.badge}
                    </span>
                  )}
                </button>
              )
            })
          )}
        </div>

        {/* Inline Tab Send-To Bar */}
        {sendToOpen && selectedItem && (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-amber-400/25 bg-amber-500/10 px-3.5 py-2">
            <span className="flex items-center gap-1 text-[11px] font-medium text-amber-300">
              <Send className="h-3 w-3" />
              发送到：
            </span>
            {sendTargets.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => void window.toolbox.launcher.sendTo(selectedItem, t.id)}
                className="rounded-md border border-amber-400/35 bg-black/30 px-2 py-0.5 text-[11px] text-amber-100 hover:bg-amber-500/30 cursor-pointer"
              >
                {t.label}
              </button>
            ))}
          </div>
        )}

        {/* Footer Hints */}
        <div className="flex items-center justify-between border-t border-white/8 bg-black/25 px-4 py-1.5 font-mono text-[10.5px] text-zinc-500">
          <span>↑↓ 选择 · Enter 执行 · Tab 发送到插件/曼波</span>
          <span>ToolBox Global Launcher</span>
        </div>
      </div>
    </div>
  )
}
