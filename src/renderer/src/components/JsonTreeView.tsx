import { memo, useCallback, useMemo, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Copy } from 'lucide-react'
import { cn } from '../lib/cn'

interface JsonTreeViewProps {
  data: unknown
  className?: string
}

const NODE_PAGE_SIZE = 100

export const JsonTreeView = memo(function JsonTreeView({ data, className }: JsonTreeViewProps) {
  return (
    <div
      className={cn(
        'h-full overflow-auto bg-[var(--code-bg)] p-3 font-mono text-[12px] leading-[1.7]',
        className
      )}
    >
      <JsonNode name="$" path="$" value={data} depth={0} />
    </div>
  )
})

const JsonNode = memo(function JsonNode({
  name,
  path,
  value,
  depth
}: {
  name: string
  path: string
  value: unknown
  depth: number
}) {
  const isObject = value !== null && typeof value === 'object'
  const isArray = Array.isArray(value)
  const [expanded, setExpanded] = useState(depth < 2)
  const [visibleLimit, setVisibleLimit] = useState(NODE_PAGE_SIZE)
  const [copiedKind, setCopiedKind] = useState<'path' | 'val' | null>(null)

  const handleCopy = useCallback(async (text: string, kind: 'path' | 'val') => {
    try {
      await window.toolbox.app.copyText(text)
    } catch {
      await navigator.clipboard.writeText(text)
    }
    setCopiedKind(kind)
    setTimeout(() => {
      setCopiedKind((prev) => (prev === kind ? null : prev))
    }, 1200)
  }, [])

  const entries = useMemo(() => {
    if (!isObject || !expanded) return []
    if (isArray) {
      return (value as unknown[]).map((item, index) => ({
        key: `[${index}]`,
        childPath: `${path}[${index}]`,
        val: item
      }))
    }
    return Object.entries(value as Record<string, unknown>).map(([k, v]) => ({
      key: k,
      childPath: /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k)
        ? `${path}.${k}`
        : `${path}[${JSON.stringify(k)}]`,
      val: v
    }))
  }, [isObject, isArray, value, path, expanded])

  const totalCount = useMemo(() => {
    if (!isObject) return 0
    return isArray ? (value as unknown[]).length : Object.keys(value as Record<string, unknown>).length
  }, [isObject, isArray, value])

  if (!isObject) {
    const valStr = typeof value === 'string' ? JSON.stringify(value) : String(value)
    const valColor =
      typeof value === 'string'
        ? 'text-[var(--syn-string)]'
        : typeof value === 'number'
          ? 'text-[var(--syn-number)]'
          : typeof value === 'boolean' || value === null
            ? 'text-[var(--syn-bool)]'
            : 'text-[var(--text-1)]'

    return (
      <div className="group flex items-center gap-1.5 rounded px-1.5 py-[1px] [contain:content] hover:bg-[var(--surface-2)]/60">
        <span className="w-3.5 shrink-0" />
        <span className="text-[var(--syn-property)]">{name}</span>
        <span className="text-[var(--syn-punct)]">:</span>
        <span className={cn('truncate', valColor)}>{valStr}</span>

        <span className="ml-auto flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
          <button
            type="button"
            onClick={() => void handleCopy(path, 'path')}
            title={`复制路径 ${path}`}
            className="rounded px-1.5 py-0.5 text-[10px] text-[var(--text-3)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)] cursor-pointer"
          >
            {copiedKind === 'path' ? '已复制路径' : 'Path'}
          </button>
          <button
            type="button"
            onClick={() => void handleCopy(typeof value === 'string' ? value : valStr, 'val')}
            title="复制值"
            className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-3)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)] cursor-pointer"
          >
            {copiedKind === 'val' ? (
              <Check className="h-3 w-3 text-emerald-500" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
          </button>
        </span>
      </div>
    )
  }

  const displayedEntries = entries.length > visibleLimit ? entries.slice(0, visibleLimit) : entries
  const remaining = entries.length - displayedEntries.length

  return (
    <div>
      <div
        onClick={() => setExpanded((e) => !e)}
        className="group flex items-center gap-1.5 rounded px-1.5 py-[1px] hover:bg-[var(--surface-2)]/60 cursor-pointer select-none"
      >
        <span className="flex w-3.5 shrink-0 items-center justify-center text-[var(--text-3)]">
          {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        </span>
        <span className="text-[var(--syn-property)]">{name}</span>
        <span className="text-[var(--syn-punct)]">{isArray ? '[' : '{'}</span>
        <span className="text-[11px] tabular-nums text-[var(--text-3)]">
          {totalCount} {isArray ? 'items' : 'keys'}
        </span>
        {!expanded && <span className="text-[var(--syn-punct)]">{isArray ? ']' : '}'}</span>}

        <span
          className="ml-auto flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => void handleCopy(path, 'path')}
            className="rounded px-1.5 py-0.5 text-[10px] text-[var(--text-3)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)] cursor-pointer"
          >
            {copiedKind === 'path' ? '已复制路径' : 'Path'}
          </button>
          <button
            type="button"
            onClick={() => void handleCopy(JSON.stringify(value, null, 2), 'val')}
            title="复制子树 JSON"
            className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-3)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)] cursor-pointer"
          >
            {copiedKind === 'val' ? (
              <Check className="h-3 w-3 text-emerald-500" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
          </button>
        </span>
      </div>

      {expanded && (
        <div className="ml-3.5 border-l border-[var(--border-hairline)] pl-2">
          {displayedEntries.map((entry) => (
            <JsonNode
              key={entry.childPath}
              name={entry.key}
              path={entry.childPath}
              value={entry.val}
              depth={depth + 1}
            />
          ))}
          {remaining > 0 && (
            <button
              type="button"
              onClick={() => setVisibleLimit((n) => n + NODE_PAGE_SIZE)}
              className="my-1 ml-5 rounded border border-[var(--border-hairline)] bg-[var(--surface-2)] px-2 py-0.5 text-[11px] text-[var(--text-2)] hover:border-[var(--border-strong)] hover:text-[var(--text-1)] cursor-pointer"
            >
              展开更多 (+{Math.min(NODE_PAGE_SIZE, remaining)} / 剩余 {remaining} 项)
            </button>
          )}
          <div className="px-1.5 text-[var(--syn-punct)]">{isArray ? ']' : '}'}</div>
        </div>
      )}
    </div>
  )
})
