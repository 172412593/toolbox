import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { Clock, Trash2 } from 'lucide-react'
import type { PythonStreamEvent } from '@shared/types'
import { cn } from '../lib/cn'
import { Button, Card, CopyButton, SegmentedControl } from './ui'

interface TerminalConsoleProps {
  logs: PythonStreamEvent[]
  running?: boolean
  status?: { ok: boolean; label: string; durationMs: number } | null
  onClear: () => void
  placeholder?: string
  className?: string
}

type StreamFilter = 'all' | 'stdout' | 'stderr'

const DEFAULT_MAX_RENDER_LINES = 1200

function formatTime(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  const ms = String(d.getMilliseconds()).padStart(3, '0')
  return `${hh}:${mm}:${ss}.${ms}`
}

/** Isolated 10Hz timer so ticking never re-renders the console log lines */
const RunningTimerBadge = memo(function RunningTimerBadge() {
  const [elapsedMs, setElapsedMs] = useState(0)
  const startRef = useRef<number>(Date.now())

  useEffect(() => {
    startRef.current = Date.now()
    setElapsedMs(0)
    const timer = window.setInterval(() => {
      setElapsedMs(Date.now() - startRef.current)
    }, 100)
    return () => window.clearInterval(timer)
  }, [])

  return (
    <span className="inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-amber-500">
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" />
      RUNNING {(elapsedMs / 1000).toFixed(1)}s
    </span>
  )
})

export const TerminalConsole = memo(function TerminalConsole({
  logs,
  running = false,
  status,
  onClear,
  placeholder = '等待执行输出...',
  className
}: TerminalConsoleProps) {
  const [filter, setFilter] = useState<StreamFilter>('all')
  const [showTime, setShowTime] = useState(false)
  const [showAllLines, setShowAllLines] = useState(false)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)

  useEffect(() => {
    if (logs.length === 0) {
      setShowAllLines(false)
      stickToBottomRef.current = true
    }
  }, [logs.length])

  useEffect(() => {
    if (!stickToBottomRef.current) return
    const rafId = requestAnimationFrame(() => {
      const el = scrollerRef.current
      if (el) el.scrollTop = el.scrollHeight
    })
    return () => cancelAnimationFrame(rafId)
  }, [logs])

  const handleScroll = () => {
    const el = scrollerRef.current
    if (!el) return
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    stickToBottomRef.current = distFromBottom < 48
  }

  const lines = useMemo(() => {
    const expanded: { stream: PythonStreamEvent['stream']; text: string; timestamp: number }[] = []
    for (const ev of logs) {
      const parts = ev.data.split(/\r?\n/)
      for (let idx = 0; idx < parts.length; idx++) {
        const part = parts[idx]
        if (idx === parts.length - 1 && part === '') continue
        expanded.push({ stream: ev.stream, text: part, timestamp: ev.timestamp })
      }
    }
    return expanded
  }, [logs])

  const stderrCount = useMemo(() => {
    let count = 0
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].stream === 'stderr') count += 1
    }
    return count
  }, [lines])

  const visibleLines = useMemo(() => {
    if (filter === 'all') return lines
    return lines.filter((l) => l.stream === filter)
  }, [lines, filter])

  const truncatedCount =
    !showAllLines && visibleLines.length > DEFAULT_MAX_RENDER_LINES
      ? visibleLines.length - DEFAULT_MAX_RENDER_LINES
      : 0

  const renderedLines = useMemo(
    () => (truncatedCount > 0 ? visibleLines.slice(truncatedCount) : visibleLines),
    [visibleLines, truncatedCount]
  )

  const rawText = useMemo(() => visibleLines.map((l) => l.text).join('\n'), [visibleLines])

  return (
    <Card className={cn('flex h-full min-h-0 flex-col overflow-hidden', className)}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-3.5 py-2">
        <div className="flex items-center gap-2.5">
          <span className="font-mono text-[11px] font-medium uppercase tracking-wider text-[var(--text-3)]">
            Console
          </span>

          {running ? (
            <RunningTimerBadge />
          ) : (
            status && (
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-[var(--text-2)]">
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    status.ok ? 'bg-emerald-500' : 'bg-red-500'
                  )}
                />
                {status.label} · {status.durationMs}ms
              </span>
            )
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <SegmentedControl<StreamFilter>
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: '全部', count: lines.length },
              { value: 'stdout', label: 'out' },
              { value: 'stderr', label: 'err', count: stderrCount > 0 ? stderrCount : undefined }
            ]}
          />

          <Button
            size="xs"
            variant={showTime ? 'secondary' : 'ghost'}
            onClick={() => setShowTime((v) => !v)}
            title="显示时间戳"
          >
            <Clock className="h-3 w-3" />
          </Button>
          <CopyButton text={rawText} label="复制" />
          <Button size="xs" variant="ghost" onClick={onClear} title="清空日志">
            <Trash2 className="h-3 w-3" />
          </Button>
        </div>
      </div>

      <div
        ref={scrollerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto bg-[var(--code-bg)] py-2 font-mono text-[11.5px] leading-[1.65]"
      >
        {truncatedCount > 0 && (
          <div className="mb-1.5 flex items-center justify-between border-b border-[var(--border-hairline)] px-3.5 pb-1.5 text-[11px] text-[var(--text-3)]">
            <span>已折叠较早的 {truncatedCount} 行日志以保持流畅</span>
            <button
              type="button"
              onClick={() => setShowAllLines(true)}
              className="text-[var(--text-2)] underline hover:text-[var(--text-1)] cursor-pointer"
            >
              展开全部 ({visibleLines.length} 行)
            </button>
          </div>
        )}

        {renderedLines.length === 0 ? (
          <div className="px-4 py-2 text-[var(--text-3)]">{placeholder}</div>
        ) : (
          renderedLines.map((line, idx) => (
            <div
              key={truncatedCount + idx}
              className="flex gap-3 px-3.5 py-[1px] [contain:content] hover:bg-[var(--surface-2)]/40"
            >
              <span className="w-6 shrink-0 select-none text-right text-[10.5px] tabular-nums text-[var(--text-3)]/70">
                {truncatedCount + idx + 1}
              </span>
              {showTime && (
                <span className="shrink-0 select-none text-[10.5px] tabular-nums text-[var(--text-3)]">
                  {formatTime(line.timestamp)}
                </span>
              )}
              <span
                className={cn(
                  'min-w-0 flex-1 whitespace-pre-wrap break-all',
                  line.stream === 'stdout' && 'text-[var(--text-1)]',
                  line.stream === 'stderr' && 'text-red-500 dark:text-red-400',
                  line.stream === 'system' && 'text-[var(--text-3)]'
                )}
              >
                {line.text || ' '}
              </span>
            </div>
          ))
        )}
      </div>
    </Card>
  )
})
