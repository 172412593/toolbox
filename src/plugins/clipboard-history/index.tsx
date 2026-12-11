import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ClipboardList,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Files,
  FolderOpen,
  Globe,
  HardDrive,
  Image as ImageIcon,
  Palette,
  Pause,
  Pin,
  Play,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  X
} from 'lucide-react'
import type {
  AiChatContentPart,
  ClipboardHistoryEntry,
  ClipboardItemKind,
  ClipboardSnapshot
} from '@shared/types'
import { SendToMenu } from '@renderer/components/SendToMenu'
import { SplitPane } from '@renderer/components/SplitPane'
import { Button, Card, ToggleSwitch } from '@renderer/components/ui'
import { cn } from '@renderer/lib/cn'
import type { BuiltinPluginComponentProps } from '@renderer/lib/plugin-registry'

type FilterTab = 'all' | 'pinned' | ClipboardItemKind

interface AiPreset {
  id: string
  label: string
  prompt: string
}

const TEXT_AI_PRESETS: AiPreset[] = [
  {
    id: 'translate',
    label: '中英互译',
    prompt: '请将以下内容自然准确地进行中英互译（中文译为地道英文，英文或其他外文译为流畅中文），直接给出译文即可：'
  },
  {
    id: 'explain',
    label: '解释代码/报错',
    prompt: '请简洁清晰地解释以下代码、配置或报错信息的含义；如果是报错，请给出最可能的原因和排查/修复建议：'
  },
  {
    id: 'summarize',
    label: '提炼要点',
    prompt: '请用简洁的分点列表提炼以下内容的核心要点与关键结论：'
  },
  {
    id: 'mask',
    label: '一键脱敏',
    prompt:
      '请保持原文结构不变，将其中可能包含的 API Key、Token、密码、手机号、身份证号、邮箱、内网/公网 IP 等敏感信息替换为脱敏占位符（如 ****），直接输出脱敏后的文本：'
  },
  {
    id: 'md-table',
    label: '转 Markdown 表格',
    prompt: '请将以下信息整理为清晰易读的 Markdown 表格，直接输出表格：'
  }
]

const IMAGE_AI_PRESETS: AiPreset[] = [
  {
    id: 'img-ocr',
    label: '提取图中文字',
    prompt: '请准确提取这张图片中的所有文字内容，尽量保持原有排版结构，直接输出结果。'
  },
  {
    id: 'img-explain',
    label: '解读截图/报错',
    prompt: '请分析这张截图的内容；如果包含报错、图表或代码，请指出关键问题并给出清晰解释或建议。'
  },
  {
    id: 'img-summary',
    label: '概括图片要点',
    prompt: '请用简洁的中文分点概括这张图片表达的核心信息。'
  }
]

const IMAGE_FILE_RE = /\.(png|jpe?g|webp|gif|bmp|ico|avif|svg)$/i

function isImageFileRef(file: { name: string; path: string; isDirectory: boolean }): boolean {
  return !file.isDirectory && (IMAGE_FILE_RE.test(file.name) || IMAGE_FILE_RE.test(file.path))
}

function getEntryImageFiles(item: ClipboardHistoryEntry) {
  if (item.kind !== 'files' || !item.files) return []
  return item.files.filter(isImageFileRef)
}

function hasDirectImagePreview(item: ClipboardHistoryEntry): boolean {
  return item.kind === 'image' || getEntryImageFiles(item).length > 0
}

function toMediaPreviewUrl(filePath: string): string {
  return `toolbox-media://local?path=${encodeURIComponent(filePath)}`
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 10) return '刚刚'
  if (diffSec < 60) return `${diffSec} 秒前`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour} 小时前`
  const diffDay = Math.floor(diffHour / 24)
  if (diffDay < 7) return `${diffDay} 天前`
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function kindMeta(kind: ClipboardItemKind): { label: string; badgeClass: string } {
  switch (kind) {
    case 'code':
      return { label: '代码', badgeClass: 'text-sky-500 bg-sky-500/10 border-sky-500/25' }
    case 'url':
      return { label: '链接', badgeClass: 'text-indigo-500 bg-indigo-500/10 border-indigo-500/25' }
    case 'color':
      return { label: '色值', badgeClass: 'text-pink-500 bg-pink-500/10 border-pink-500/25' }
    case 'image':
      return { label: '图片', badgeClass: 'text-emerald-500 bg-emerald-500/10 border-emerald-500/25' }
    case 'files':
      return { label: '文件', badgeClass: 'text-amber-500 bg-amber-500/10 border-amber-500/25' }
    default:
      return { label: '文本', badgeClass: 'text-[var(--text-2)] bg-[var(--surface-3)] border-[var(--border-hairline)]' }
  }
}

function KindIcon({ kind, className }: { kind: ClipboardItemKind; className?: string }) {
  const cls = className || 'h-3.5 w-3.5 shrink-0'
  switch (kind) {
    case 'code':
      return <Code2 className={cn(cls, 'text-sky-500')} />
    case 'url':
      return <Globe className={cn(cls, 'text-indigo-500')} />
    case 'color':
      return <Palette className={cn(cls, 'text-pink-500')} />
    case 'image':
      return <ImageIcon className={cn(cls, 'text-emerald-500')} />
    case 'files':
      return <Files className={cn(cls, 'text-amber-500')} />
    default:
      return <FileText className={cn(cls, 'text-[var(--text-3)]')} />
  }
}

export default function ClipboardHistoryPlugin({ actionTrigger }: BuiltinPluginComponentProps) {
  const [snapshot, setSnapshot] = useState<ClipboardSnapshot | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<FilterTab>('all')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [fullImageUrl, setFullImageUrl] = useState<string | null>(null)
  const [loadingImage, setLoadingImage] = useState(false)
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  // AI Transform state (streaming)
  const [customAiPrompt, setCustomAiPrompt] = useState('')
  const [aiRunning, setAiRunning] = useState(false)
  const [aiOutput, setAiOutput] = useState('')
  const [aiError, setAiError] = useState<string | null>(null)
  const [aiCopied, setAiCopied] = useState(false)
  const activeStreamIdRef = useRef<string | null>(null)

  const searchInputRef = useRef<HTMLInputElement>(null)
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastActionSeqRef = useRef(0)

  const notify = useCallback((text: string, kind: 'ok' | 'err' = 'ok') => {
    setFeedback({ kind, text })
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current)
    feedbackTimerRef.current = setTimeout(() => {
      feedbackTimerRef.current = null
      setFeedback(null)
    }, 2400)
  }, [])

  useEffect(() => {
    let alive = true
    void window.toolbox.clipboard.getSnapshot().then((snap) => {
      if (!alive) return
      setSnapshot(snap)
      if (snap.items.length > 0) {
        setSelectedId((prev) => prev ?? snap.items[0].id)
      }
    })
    const off = window.toolbox.clipboard.onChange((next) => {
      if (!alive) return
      setSnapshot(next)
      setSelectedId((prev) => {
        if (prev && next.items.some((i) => i.id === prev)) return prev
        return next.items[0]?.id ?? null
      })
    })
    return () => {
      alive = false
      off()
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current)
      if (activeStreamIdRef.current) {
        void window.toolbox.ai.cancelChat(activeStreamIdRef.current)
        activeStreamIdRef.current = null
      }
    }
  }, [])

  // Handle plugin hotkey actions
  useEffect(() => {
    if (!actionTrigger || actionTrigger.seq === lastActionSeqRef.current) return
    lastActionSeqRef.current = actionTrigger.seq
    if (actionTrigger.actionId === 'open-and-search') {
      setTimeout(() => {
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
      }, 30)
    } else if (actionTrigger.actionId === 'toggle-pause' && snapshot) {
      const nextPaused = !snapshot.config.paused
      void window.toolbox.clipboard.updateConfig({ paused: nextPaused }).then((snap) => {
        setSnapshot(snap)
        notify(nextPaused ? '已暂停剪贴板监听' : '已恢复剪贴板监听')
      })
    }
  }, [actionTrigger, snapshot, notify])

  const filteredItems = useMemo(() => {
    const items = snapshot?.items ?? []
    const q = query.trim().toLowerCase()
    const list = items.filter((item) => {
      if (filter === 'pinned' && !item.pinned) return false
      if (filter === 'image') {
        if (!hasDirectImagePreview(item)) return false
      } else if (filter !== 'all' && filter !== 'pinned' && item.kind !== filter) {
        return false
      }
      if (!q) return true
      const hay = [
        item.preview,
        item.text || '',
        ...(item.files?.map((f) => `${f.name} ${f.path}`) ?? [])
      ]
        .join('\n')
        .toLowerCase()
      return hay.includes(q)
    })
    // Show pinned items first when viewing 'all'
    if (filter === 'all') {
      return [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
    }
    return list
  }, [snapshot, query, filter])

  const selectedItem: ClipboardHistoryEntry | null = useMemo(() => {
    if (!filteredItems.length) return null
    return filteredItems.find((i) => i.id === selectedId) ?? filteredItems[0]
  }, [filteredItems, selectedId])

  // Load full-res image from 200 MB RAM pool (or snapshot) for bitmap images and image files
  useEffect(() => {
    let active = true
    setFullImageUrl(null)
    setAiOutput('')
    setAiError(null)
    if (!selectedItem || !hasDirectImagePreview(selectedItem)) {
      setLoadingImage(false)
      return
    }
    setLoadingImage(true)
    void window.toolbox.clipboard
      .getImageDataUrl(selectedItem.id)
      .then((url) => {
        if (active) setFullImageUrl(url)
      })
      .finally(() => {
        if (active) setLoadingImage(false)
      })
    return () => {
      active = false
    }
  }, [selectedItem?.id, selectedItem?.kind])

  const handleCopyItem = useCallback(
    async (item: ClipboardHistoryEntry) => {
      const res = await window.toolbox.clipboard.copyItem(item.id)
      if (res.ok) {
        notify(
          item.kind === 'files'
            ? '已将文件写入系统剪贴板，可直接 Ctrl+V 粘贴'
            : item.kind === 'image'
              ? '已将原图写入系统剪贴板'
              : '已复制到剪贴板'
        )
      } else {
        notify(res.error || '回填失败', 'err')
      }
    },
    [notify]
  )

  const handleTogglePin = useCallback(async (id: string) => {
    const snap = await window.toolbox.clipboard.togglePin(id)
    setSnapshot(snap)
  }, [])

  const handleDeleteItem = useCallback(async (id: string) => {
    const snap = await window.toolbox.clipboard.deleteItem(id)
    setSnapshot(snap)
  }, [])

  const handleTogglePause = async () => {
    if (!snapshot) return
    const nextPaused = !snapshot.config.paused
    const snap = await window.toolbox.clipboard.updateConfig({ paused: nextPaused })
    setSnapshot(snap)
    notify(nextPaused ? '已暂停监听剪贴板' : '已恢复监听剪贴板')
  }

  const handleClearUnpinned = async () => {
    const snap = await window.toolbox.clipboard.clearUnpinned()
    setSnapshot(snap)
    notify('已清理全部未置顶历史')
  }

  const handleSaveImage = async (id: string) => {
    const res = await window.toolbox.clipboard.saveImage(id)
    if (res.ok && res.filePath) {
      notify(`图片已保存：${res.filePath}`)
    } else if (!res.canceled && res.error) {
      notify(res.error, 'err')
    }
  }

  const handleRestoreSnapshot = async (id: string, fileIndex: number) => {
    const res = await window.toolbox.clipboard.restoreFileSnapshot(id, fileIndex)
    if (res.ok && res.filePath) {
      notify(`已从内存快照恢复：${res.filePath}`)
    } else if (!res.canceled && res.error) {
      notify(res.error, 'err')
    }
  }

  const stopAiTransform = useCallback(() => {
    if (activeStreamIdRef.current) {
      void window.toolbox.ai.cancelChat(activeStreamIdRef.current)
      activeStreamIdRef.current = null
    }
    setAiRunning(false)
  }, [])

  const runAiTransform = async (instruction: string) => {
    if (!selectedItem || aiRunning) return
    const cleanInst = instruction.trim()
    if (!cleanInst) return

    stopAiTransform()
    setAiRunning(true)
    setAiOutput('')
    setAiError(null)
    setAiCopied(false)

    const streamId = `cb_ai_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
    activeStreamIdRef.current = streamId

    let userContent: string | AiChatContentPart[]
    if (hasDirectImagePreview(selectedItem)) {
      const dataUrl = fullImageUrl || (await window.toolbox.clipboard.getImageDataUrl(selectedItem.id))
      if (!dataUrl) {
        setAiError('图片缓存不可用，无法发送给 AI')
        setAiRunning(false)
        activeStreamIdRef.current = null
        return
      }
      userContent = [
        { type: 'text', text: cleanInst },
        { type: 'image_url', image_url: { url: dataUrl } }
      ]
    } else if (selectedItem.kind === 'files') {
      const fileLines = (selectedItem.files ?? [])
        .map(
          (f, i) =>
            `${i + 1}. ${f.name} (${f.isDirectory ? '文件夹' : formatBytes(f.sizeBytes)}) - ${f.path}`
        )
        .join('\n')
      userContent = `${cleanInst}\n\n剪贴板文件列表：\n${fileLines}`
    } else {
      userContent = `${cleanInst}\n\n---\n${(selectedItem.text || '').slice(0, 24000)}`
    }

    const offStream = window.toolbox.ai.onStream((evt) => {
      if (evt.streamId !== streamId) return
      if (evt.kind === 'delta' && evt.delta) {
        setAiOutput((prev) => prev + evt.delta)
      }
    })

    try {
      const res = await window.toolbox.ai.chat({
        stream: true,
        streamId,
        temperature: 0.3,
        messages: [
          {
            role: 'system',
            content: '你是 ToolBox 内置的剪贴板智能加工助手。回答务必准确、精炼、可直接复制使用，不要多余客套。'
          },
          { role: 'user', content: userContent }
        ]
      })
      if (!res.ok && !res.cancelled) {
        setAiError(res.error || 'AI 调用失败，请检查「设置 → AI 配置」')
      } else if (res.ok && res.content) {
        setAiOutput(res.content)
      }
    } catch (err) {
      setAiError(err instanceof Error ? err.message : String(err))
    } finally {
      offStream()
      if (activeStreamIdRef.current === streamId) {
        activeStreamIdRef.current = null
      }
      setAiRunning(false)
    }
  }

  // Keyboard navigation in search/list
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (filteredItems.length === 0) return
      e.preventDefault()
      const idx = filteredItems.findIndex((i) => i.id === selectedItem?.id)
      const nextIdx =
        e.key === 'ArrowDown'
          ? (idx + 1) % filteredItems.length
          : (idx - 1 + filteredItems.length) % filteredItems.length
      setSelectedId(filteredItems[nextIdx].id)
    } else if (e.key === 'Enter' && selectedItem && document.activeElement === searchInputRef.current) {
      e.preventDefault()
      void handleCopyItem(selectedItem)
    }
  }

  const usedMB = snapshot ? snapshot.totalMemoryBytes / 1024 / 1024 : 0
  const maxMB = snapshot?.config.maxMemoryMB ?? 200
  const memPercent = Math.min(100, (usedMB / Math.max(1, maxMB)) * 100)
  const memBarColor =
    memPercent >= 90 ? 'bg-red-500' : memPercent >= 70 ? 'bg-amber-500' : 'bg-emerald-500'

  const imageCount = useMemo(
    () => (snapshot?.items ?? []).filter(hasDirectImagePreview).length,
    [snapshot]
  )

  const filterTabs: Array<{ id: FilterTab; label: string; count: number }> = [
    { id: 'all', label: '全部', count: snapshot?.items.length ?? 0 },
    { id: 'pinned', label: '置顶', count: snapshot?.pinnedCount ?? 0 },
    { id: 'text', label: '文本', count: snapshot?.countsByKind.text ?? 0 },
    { id: 'code', label: '代码', count: snapshot?.countsByKind.code ?? 0 },
    { id: 'url', label: '链接', count: snapshot?.countsByKind.url ?? 0 },
    { id: 'image', label: '图片', count: imageCount },
    { id: 'files', label: '文件', count: snapshot?.countsByKind.files ?? 0 }
  ]

  return (
    <div className="flex h-full min-h-0 flex-col gap-3" onKeyDown={handleKeyDown}>
      {/* Top Toolbar */}
      <Card className="shrink-0 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {/* Search Input */}
          <div className="relative flex min-w-[220px] flex-1 items-center">
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--text-3)]" />
            <input
              ref={searchInputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索剪贴板历史（文本 / 代码 / 文件路径）… ↑↓ 选择，Enter 回填"
              className="h-8 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] pl-8 pr-7 text-xs text-[var(--text-1)] placeholder:text-[var(--text-3)] focus:border-[var(--border-strong)] focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2 rounded p-0.5 text-[var(--text-3)] hover:text-[var(--text-1)] cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          {/* Live 200MB Memory Pool Indicator */}
          <div
            className="flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] px-2.5 py-1.5"
            title="热队列内存池实时占用（图片以 PNG 压缩态 + 小文件快照计入配额，超出自动 LRU 淘汰未置顶项）"
          >
            <HardDrive className="h-3.5 w-3.5 text-[var(--text-3)]" />
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-1.5 font-mono text-[10.5px] tabular-nums text-[var(--text-2)]">
                <span>
                  {usedMB.toFixed(1)} / {maxMB} MB
                </span>
                <span className="text-[var(--text-3)]">·</span>
                <span>
                  {snapshot?.items.length ?? 0}/{snapshot?.config.maxItems ?? 500} 条
                </span>
              </div>
              <div className="h-1 w-28 overflow-hidden rounded-full bg-[var(--surface-3)]">
                <div
                  className={cn('h-full rounded-full transition-all duration-300', memBarColor)}
                  style={{ width: `${Math.max(memPercent, usedMB > 0 ? 3 : 0)}%` }}
                />
              </div>
            </div>
          </div>

          {/* Right Controls */}
          <div className="flex items-center gap-1.5">
            <Button
              size="xs"
              variant={snapshot?.config.paused ? 'primary' : 'secondary'}
              onClick={handleTogglePause}
              title={snapshot?.config.paused ? '点击恢复监听' : '暂停后台监听'}
            >
              {snapshot?.config.paused ? (
                <>
                  <Play className="h-3 w-3" />
                  已暂停
                </>
              ) : (
                <>
                  <Pause className="h-3 w-3" />
                  监听中
                </>
              )}
            </Button>
            <Button
              size="xs"
              variant={settingsOpen ? 'primary' : 'secondary'}
              onClick={() => setSettingsOpen((v) => !v)}
              title="队列内存配额与小文件快照配置"
            >
              <Settings2 className="h-3 w-3" />
              配额
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={handleClearUnpinned}
              disabled={!snapshot || snapshot.items.length === snapshot.pinnedCount}
              title="清理全部未置顶的历史记录"
            >
              <Trash2 className="h-3 w-3" />
              清理
            </Button>
          </div>
        </div>

        {/* Category Filter Strip */}
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1">
            {filterTabs.map((tab) => {
              const active = filter === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={cn(
                    'flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11.5px] transition-colors cursor-pointer',
                    active
                      ? 'border-[var(--border-strong)] bg-[var(--surface-2)] font-medium text-[var(--text-1)]'
                      : 'border-transparent text-[var(--text-3)] hover:bg-[var(--surface-2)]/60 hover:text-[var(--text-1)]'
                  )}
                >
                  <span>{tab.label}</span>
                  <span className="font-mono text-[10px] opacity-70">{tab.count}</span>
                </button>
              )
            })}
          </div>

          {feedback && (
            <span
              className={cn(
                'flex items-center gap-1 text-[11.5px] font-medium',
                feedback.kind === 'ok' ? 'text-emerald-500' : 'text-red-500'
              )}
            >
              {feedback.kind === 'ok' && <Check className="h-3 w-3" />}
              {feedback.text}
            </span>
          )}
        </div>

        {/* Collapsible Quota & Snapshot Settings Drawer */}
        {settingsOpen && snapshot && (
          <div className="mt-3 grid grid-cols-1 gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] p-3 md:grid-cols-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11.5px]">
                <span className="text-[var(--text-2)]">最大内存队列上限</span>
                <span className="font-mono font-semibold text-[var(--text-1)]">
                  {snapshot.config.maxMemoryMB} MB
                </span>
              </div>
              <div className="flex flex-wrap gap-1">
                {[50, 100, 200, 350, 512].map((mb) => (
                  <button
                    key={mb}
                    type="button"
                    onClick={() =>
                      void window.toolbox.clipboard
                        .updateConfig({ maxMemoryMB: mb })
                        .then(setSnapshot)
                    }
                    className={cn(
                      'rounded border px-2 py-0.5 font-mono text-[11px] cursor-pointer',
                      snapshot.config.maxMemoryMB === mb
                        ? 'border-[var(--text-1)] bg-[var(--surface-2)] text-[var(--text-1)]'
                        : 'border-[var(--border-hairline)] text-[var(--text-3)] hover:text-[var(--text-1)]'
                    )}
                  >
                    {mb}M
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11.5px]">
                <span className="text-[var(--text-2)]">最大历史条数</span>
                <span className="font-mono font-semibold text-[var(--text-1)]">
                  {snapshot.config.maxItems} 条
                </span>
              </div>
              <div className="flex flex-wrap gap-1">
                {[100, 200, 500, 1000].map((cnt) => (
                  <button
                    key={cnt}
                    type="button"
                    onClick={() =>
                      void window.toolbox.clipboard
                        .updateConfig({ maxItems: cnt })
                        .then(setSnapshot)
                    }
                    className={cn(
                      'rounded border px-2 py-0.5 font-mono text-[11px] cursor-pointer',
                      snapshot.config.maxItems === cnt
                        ? 'border-[var(--text-1)] bg-[var(--surface-2)] text-[var(--text-1)]'
                        : 'border-[var(--border-hairline)] text-[var(--text-3)] hover:text-[var(--text-1)]'
                    )}
                  >
                    {cnt}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <ToggleSwitch
                checked={snapshot.config.snapshotSmallFiles}
                onChange={(checked) =>
                  void window.toolbox.clipboard
                    .updateConfig({ snapshotSmallFiles: checked })
                    .then(setSnapshot)
                }
                label={`小文件自动内存快照（≤ ${snapshot.config.maxSnapshotFileMB} MB）`}
              />
              <p className="text-[10.5px] text-[var(--text-3)]">
                复制文件默认仅存路径引用；开启后小文件会在 200MB 内存池留快照，原文件删除也可恢复。
              </p>
            </div>
          </div>
        )}
      </Card>

      {/* Main Split View: History List + Inspector & AI Transform */}
      <div className="min-h-0 flex-1">
        <SplitPane
          direction="horizontal"
          initialRatio={0.44}
          minFirstPx={280}
          minSecondPx={340}
          first={
            <Card className="flex h-full min-h-0 flex-col overflow-hidden">
              <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-3 text-[11.5px] text-[var(--text-3)]">
                <span>历史记录 ({filteredItems.length})</span>
                <span className="font-mono text-[10.5px]">单击预览 · 双击复制</span>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto p-2">
                {filteredItems.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center gap-2 py-12 text-center text-[var(--text-3)]">
                    <ClipboardList className="h-8 w-8 opacity-35" />
                    <p className="text-xs">
                      {query ? '未匹配到相关剪贴板记录' : '复制任意文本、代码、截图或文件即可自动记录'}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {filteredItems.map((item) => {
                      const active = selectedItem?.id === item.id
                      const meta = kindMeta(item.kind)
                      const hasFileSnap = Boolean(item.files?.some((f) => f.hasSnapshot))
                      const firstImgFile = getEntryImageFiles(item)[0]
                      const rowThumbSrc =
                        item.thumbnailDataUrl ||
                        (firstImgFile && firstImgFile.exists !== false
                          ? toMediaPreviewUrl(firstImgFile.path)
                          : null)
                      return (
                        <div
                          key={item.id}
                          onClick={() => setSelectedId(item.id)}
                          onDoubleClick={() => void handleCopyItem(item)}
                          className={cn(
                            'group relative flex flex-col gap-1.5 rounded-lg border p-2.5 transition-colors cursor-pointer',
                            active
                              ? 'border-[var(--text-1)]/50 bg-[var(--surface-2)]'
                              : 'border-[var(--border-hairline)] bg-[var(--code-bg)] hover:border-[var(--border-strong)]'
                          )}
                        >
                          <div className="flex items-start gap-2.5">
                            {rowThumbSrc ? (
                              <img
                                src={rowThumbSrc}
                                alt=""
                                className="h-11 w-14 shrink-0 rounded border border-[var(--border-hairline)] bg-black/40 object-cover"
                              />
                            ) : item.kind === 'color' && item.text ? (
                              <span
                                className="mt-0.5 h-7 w-7 shrink-0 rounded-md border border-white/20 shadow-xs"
                                style={{ background: item.text.trim() }}
                              />
                            ) : (
                              <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-2)]">
                                <KindIcon kind={item.kind} />
                              </div>
                            )}

                            <div className="min-w-0 flex-1">
                              <div className="line-clamp-2 break-all text-xs leading-relaxed text-[var(--text-1)]">
                                {item.preview}
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[var(--text-3)]">
                                <span className={cn('rounded border px-1 py-0.2', meta.badgeClass)}>
                                  {meta.label}
                                </span>
                                <span>{formatRelativeTime(item.updatedAt)}</span>
                                <span>· {formatBytes(item.memoryBytes)}</span>
                                {item.copyCount > 1 && (
                                  <span className="text-[var(--text-2)]">×{item.copyCount}</span>
                                )}
                                {hasFileSnap && (
                                  <span className="text-emerald-500">· 内存快照</span>
                                )}
                              </div>
                            </div>

                            {/* Quick Item Ops */}
                            <div className="flex shrink-0 items-center gap-0.5 opacity-80 group-hover:opacity-100">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void handleCopyItem(item)
                                }}
                                title="回填到剪贴板"
                                className="rounded p-1 text-[var(--text-3)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)] cursor-pointer"
                              >
                                <Copy className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void handleTogglePin(item.id)
                                }}
                                title={item.pinned ? '取消置顶' : '置顶（不参与 LRU 淘汰）'}
                                className={cn(
                                  'rounded p-1 hover:bg-[var(--surface-3)] cursor-pointer',
                                  item.pinned
                                    ? 'text-amber-500'
                                    : 'text-[var(--text-3)] hover:text-[var(--text-1)]'
                                )}
                              >
                                <Pin className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void handleDeleteItem(item.id)
                                }}
                                title="删除此条"
                                className="rounded p-1 text-[var(--text-3)] hover:bg-[var(--surface-3)] hover:text-red-500 cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            </Card>
          }
          second={
            <Card className="flex h-full min-h-0 flex-col overflow-hidden">
              {!selectedItem ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-[var(--text-3)]">
                  <Sparkles className="h-6 w-6 opacity-35" />
                  <span>选择左侧任意一条剪贴板记录查看详情或进行 AI 快捷加工</span>
                </div>
              ) : (
                <>
                  {/* Detail Header */}
                  <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-3.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <KindIcon kind={selectedItem.kind} />
                      <span className="truncate text-xs font-semibold text-[var(--text-1)]">
                        {kindMeta(selectedItem.kind).label}详情
                      </span>
                      <span className="font-mono text-[10.5px] text-[var(--text-3)]">
                        {selectedItem.kind === 'image'
                          ? `${selectedItem.imageWidth}×${selectedItem.imageHeight} · ${formatBytes(selectedItem.imageBytes || selectedItem.memoryBytes)}`
                          : selectedItem.kind === 'files'
                            ? `${selectedItem.files?.length ?? 0} 项 · 内存 ${formatBytes(selectedItem.memoryBytes)}`
                            : `${selectedItem.charCount ?? 0} 字 · ${selectedItem.lineCount ?? 1} 行`}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <SendToMenu
                        buildPayload={async () => {
                          if (!selectedItem) return null
                          if (selectedItem.kind === 'image') {
                            const dataUrl =
                              fullImageUrl ||
                              (await window.toolbox.clipboard.getImageDataUrl(selectedItem.id))
                            if (!dataUrl) return null
                            return {
                              kind: 'image',
                              imageDataUrl: dataUrl,
                              sourcePluginId: 'clipboard-history'
                            }
                          }
                          if (selectedItem.kind === 'files' && selectedItem.files?.length) {
                            const paths = selectedItem.files.map((f) => f.path).filter(Boolean)
                            if (paths.length === 0) return null
                            return {
                              kind: paths.length > 1 ? 'files' : 'file',
                              filePaths: paths,
                              sourcePluginId: 'clipboard-history'
                            }
                          }
                          if (selectedItem.text) {
                            return {
                              kind: selectedItem.kind === 'url' ? 'url' : 'text',
                              text: selectedItem.text,
                              sourcePluginId: 'clipboard-history'
                            }
                          }
                          return null
                        }}
                        onDispatched={(label) => notify(`已发送到「${label}」`)}
                      />
                      {selectedItem.kind === 'url' && selectedItem.text && (
                        <Button
                          size="xs"
                          variant="secondary"
                          onClick={() => void window.toolbox.app.openExternal(selectedItem.text!.trim())}
                        >
                          <ExternalLink className="h-3 w-3" />
                          打开链接
                        </Button>
                      )}
                      {hasDirectImagePreview(selectedItem) && (
                        <Button
                          size="xs"
                          variant="secondary"
                          onClick={() => void handleSaveImage(selectedItem.id)}
                        >
                          <Download className="h-3 w-3" />
                          另存图片
                        </Button>
                      )}
                      {selectedItem.kind === 'files' && (
                        <Button
                          size="xs"
                          variant="secondary"
                          onClick={() =>
                            void window.toolbox.clipboard.refreshFileStates().then(setSnapshot)
                          }
                          title="重新检查原始路径是否仍存在"
                        >
                          <RefreshCw className="h-3 w-3" />
                          校验路径
                        </Button>
                      )}
                      <Button
                        size="xs"
                        variant="primary"
                        onClick={() => void handleCopyItem(selectedItem)}
                      >
                        <Copy className="h-3 w-3" />
                        回填剪贴板
                      </Button>
                    </div>
                  </div>

                  {/* Detail Content + AI Workbench */}
                  <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3.5">
                    {/* Content Preview */}
                    {selectedItem.kind === 'image' ? (
                      <div className="flex min-h-[180px] max-h-[340px] items-center justify-center overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[#09090c] p-3">
                        {fullImageUrl || selectedItem.thumbnailDataUrl ? (
                          <img
                            src={fullImageUrl || selectedItem.thumbnailDataUrl}
                            alt="剪贴板图片预览"
                            className="max-h-[310px] max-w-full rounded object-contain"
                          />
                        ) : loadingImage ? (
                          <span className="text-xs text-[var(--text-3)]">正在从内存池加载原图...</span>
                        ) : (
                          <span className="text-xs text-[var(--text-3)]">图片预览不可用</span>
                        )}
                      </div>
                    ) : selectedItem.kind === 'files' ? (
                      <div className="space-y-2.5">
                        {(() => {
                          const imgFiles = getEntryImageFiles(selectedItem)
                          if (imgFiles.length === 0) return null
                          if (imgFiles.length === 1) {
                            const previewSrc =
                              fullImageUrl ||
                              selectedItem.thumbnailDataUrl ||
                              (imgFiles[0].exists !== false ? toMediaPreviewUrl(imgFiles[0].path) : null)
                            return (
                              <div className="flex min-h-[180px] max-h-[340px] items-center justify-center overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[#09090c] p-3">
                                {previewSrc ? (
                                  <img
                                    src={previewSrc}
                                    alt={imgFiles[0].name}
                                    className="max-h-[310px] max-w-full rounded object-contain"
                                  />
                                ) : (
                                  <span className="text-xs text-[var(--text-3)]">图片预览不可用</span>
                                )}
                              </div>
                            )
                          }
                          return (
                            <div className="grid grid-cols-2 gap-2 rounded-lg border border-[var(--border-hairline)] bg-[#09090c] p-2.5 sm:grid-cols-3">
                              {imgFiles.slice(0, 9).map((imgF) => (
                                <button
                                  key={imgF.path}
                                  type="button"
                                  onClick={() => void window.toolbox.app.openPath(imgF.path)}
                                  title={`点击打开 ${imgF.name}`}
                                  className="group relative aspect-video overflow-hidden rounded border border-white/10 bg-black cursor-pointer"
                                >
                                  <img
                                    src={toMediaPreviewUrl(imgF.path)}
                                    alt={imgF.name}
                                    className="h-full w-full object-contain transition-transform group-hover:scale-105"
                                  />
                                  <span className="absolute inset-x-0 bottom-0 truncate bg-black/70 px-1.5 py-0.5 text-[10px] text-zinc-200">
                                    {imgF.name}
                                  </span>
                                </button>
                              ))}
                            </div>
                          )
                        })()}
                        <div className="space-y-1.5">
                        {(selectedItem.files ?? []).map((f, idx) => (
                          <div
                            key={`${f.path}_${idx}`}
                            className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] px-3 py-2"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-xs font-medium text-[var(--text-1)]">
                                  {f.isDirectory ? '📁' : '📄'} {f.name}
                                </span>
                                {f.exists === false ? (
                                  <span className="rounded border border-red-500/30 bg-red-500/10 px-1.5 py-0.5 font-mono text-[10px] text-red-400">
                                    原文件已删除
                                  </span>
                                ) : (
                                  <span className="font-mono text-[10px] text-[var(--text-3)]">
                                    {f.isDirectory ? '目录' : formatBytes(f.sizeBytes)}
                                  </span>
                                )}
                                {f.hasSnapshot && (
                                  <span
                                    className="inline-flex items-center gap-0.5 rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-500"
                                    title="该文件已在 200MB 内存队列中留有完整快照，即使原文件删除也可恢复或回填"
                                  >
                                    <ShieldCheck className="h-2.5 w-2.5" />
                                    内存快照
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 truncate font-mono text-[10.5px] text-[var(--text-3)]">
                                {f.path}
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-1">
                              {f.exists !== false && (
                                <>
                                  <Button
                                    size="xs"
                                    variant="ghost"
                                    onClick={() => void window.toolbox.app.showInFolder(f.path)}
                                    title="在资源管理器中定位"
                                  >
                                    <FolderOpen className="h-3 w-3" />
                                  </Button>
                                  <Button
                                    size="xs"
                                    variant="ghost"
                                    onClick={() => void window.toolbox.app.openPath(f.path)}
                                    title="打开文件"
                                  >
                                    <ExternalLink className="h-3 w-3" />
                                  </Button>
                                </>
                              )}
                              {f.hasSnapshot && (
                                <Button
                                  size="xs"
                                  variant="secondary"
                                  onClick={() => void handleRestoreSnapshot(selectedItem.id, idx)}
                                  title="从内存快照另存为新文件"
                                >
                                  <Download className="h-3 w-3" />
                                  恢复快照
                                </Button>
                              )}
                            </div>
                          </div>
                        ))}
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {selectedItem.kind === 'color' && selectedItem.text && (
                          <div className="flex items-center gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] p-3">
                            <div
                              className="h-12 w-12 shrink-0 rounded-lg border border-white/20 shadow-sm"
                              style={{ background: selectedItem.text.trim() }}
                            />
                            <div>
                              <div className="font-mono text-sm font-semibold text-[var(--text-1)]">
                                {selectedItem.text.trim()}
                              </div>
                              <div className="text-[11px] text-[var(--text-3)]">
                                已识别为 CSS 颜色值，双击列表或点击上方按钮可一键回填
                              </div>
                            </div>
                          </div>
                        )}
                        <pre className="max-h-[260px] overflow-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] p-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-all text-[var(--text-1)] select-text">
                          {selectedItem.text || ''}
                        </pre>
                        {selectedItem.textTruncated && (
                          <div className="text-[10.5px] text-amber-500">
                            原文本超过单条内存上限，已自动保留前 512K 字符。
                          </div>
                        )}
                      </div>
                    )}

                    {/* Streaming AI Quick Transform Panel */}
                    <div className="flex flex-col gap-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-2)]/40 p-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-1)]">
                          <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                          <span>AI 快捷加工（流式输出）</span>
                        </div>
                        {aiRunning && (
                          <Button size="xs" variant="secondary" onClick={stopAiTransform}>
                            <Square className="h-2.5 w-2.5 fill-current" />
                            停止生成
                          </Button>
                        )}
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {(hasDirectImagePreview(selectedItem) ? IMAGE_AI_PRESETS : TEXT_AI_PRESETS).map(
                          (preset) => (
                            <Button
                              key={preset.id}
                              size="xs"
                              variant="secondary"
                              disabled={aiRunning}
                              onClick={() => void runAiTransform(preset.prompt)}
                            >
                              {preset.label}
                            </Button>
                          )
                        )}
                      </div>

                      <form
                        className="flex items-center gap-1.5"
                        onSubmit={(e) => {
                          e.preventDefault()
                          if (customAiPrompt.trim()) {
                            void runAiTransform(customAiPrompt)
                          }
                        }}
                      >
                        <input
                          value={customAiPrompt}
                          onChange={(e) => setCustomAiPrompt(e.target.value)}
                          placeholder="输入自定义 AI 指令（如：转成 TypeScript 接口 / 提取所有邮箱）…"
                          disabled={aiRunning}
                          className="h-7.5 flex-1 rounded-md border border-[var(--border-hairline)] bg-[var(--code-bg)] px-2.5 text-xs text-[var(--text-1)] placeholder:text-[var(--text-3)] focus:border-[var(--border-strong)] focus:outline-none"
                        />
                        <Button
                          size="xs"
                          variant="primary"
                          type="submit"
                          disabled={aiRunning || !customAiPrompt.trim()}
                        >
                          执行
                        </Button>
                      </form>

                      {aiError && (
                        <div className="rounded-md border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-xs text-red-500">
                          {aiError}
                        </div>
                      )}

                      {(aiOutput || aiRunning) && (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <span className="font-mono text-[10.5px] text-[var(--text-3)]">
                              {aiRunning ? 'AI 正在流式生成...' : '加工结果'}
                            </span>
                            {aiOutput && (
                              <Button
                                size="xs"
                                variant="ghost"
                                onClick={async () => {
                                  await window.toolbox.app.copyText(aiOutput)
                                  setAiCopied(true)
                                  setTimeout(() => setAiCopied(false), 1600)
                                }}
                              >
                                {aiCopied ? (
                                  <>
                                    <Check className="h-3 w-3 text-emerald-500" />
                                    已复制
                                  </>
                                ) : (
                                  <>
                                    <Copy className="h-3 w-3" />
                                    复制结果
                                  </>
                                )}
                              </Button>
                            )}
                          </div>
                          <pre className="max-h-[240px] overflow-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] p-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-words text-[var(--text-1)] select-text">
                            {aiOutput || '正在连接全局 AI 模型...'}
                          </pre>
                        </div>
                      )}
                    </div>
                  </div>
                </>
              )}
            </Card>
          }
        />
      </div>
    </div>
  )
}
