import { useState } from 'react'
import { Check, ChevronDown, ChevronRight, Copy } from 'lucide-react'
import { cn } from '../lib/cn'

interface JsonTreeViewProps {
  data: unknown
  className?: string
}

export function JsonTreeView({ data, className }: JsonTreeViewProps) {
  const [copiedPath, setCopiedPath] = useState<string | null>(null)

  const copyText = async (text: string, marker: string) => {
    try {
      await window.toolbox.app.copyText(text)
    } catch {
      await navigator.clipboard.writeText(text)
    }
    setCopiedPath(marker)
    setTimeout(() => {
      setCopiedPath((prev) => (prev === marker ? null : prev))
    }, 1200)
  }

  return (
    <div
      className={cn(
        'h-full overflow-auto bg-[var(--code-bg)] p-3 font-mono text-[12px] leading-[1.7]',
        className
      )}
    >
      <JsonNode
        name="$"
        path="$"
        value={data}
        depth={0}
        copiedPath={copiedPath}
        onCopy={copyText}
      />
    </div>
  )
}

function JsonNode({
  name,
  path,
  value,
  depth,
  copiedPath,
  onCopy
}: {
  name: string
  path: string
  value: unknown
  depth: number
  copiedPath: string | null
  onCopy: (text: string, marker: string) => void
}) {
  const isObject = value !== null && typeof value === 'object'
  const isArray = Array.isArray(value)
  const [expanded, setExpanded] = useState(depth < 2)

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
      <div className="group flex items-center gap-1.5 rounded px-1.5 py-[1px] hover:bg-[var(--surface-2)]/60">
        <span className="w-3.5 shrink-0" />
        <span className="text-[var(--syn-property)]">{name}</span>
        <span className="text-[var(--syn-punct)]">:</span>
        <span className={cn('truncate', valColor)}>{valStr}</span>

        <span className="ml-auto flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
          <button
            type="button"
            onClick={() => onCopy(path, `path:${path}`)}
            title={`复制路径 ${path}`}
            className="rounded px-1.5 py-0.5 text-[10px] text-[var(--text-3)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)] cursor-pointer"
          >
            {copiedPath === `path:${path}` ? '已复制路径' : 'Path'}
          </button>
          <button
            type="button"
            onClick={() =>
              onCopy(typeof value === 'string' ? value : valStr, `val:${path}`)
            }
            title="复制值"
            className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-3)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)] cursor-pointer"
          >
            {copiedPath === `val:${path}` ? (
              <Check className="h-3 w-3 text-emerald-500" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
          </button>
        </span>
      </div>
    )
  }

  const entries = isArray
    ? value.map((item, index) => ({
        key: `[${index}]`,
        childPath: `${path}[${index}]`,
        val: item
      }))
    : Object.entries(value as Record<string, unknown>).map(([k, v]) => ({
        key: k,
        childPath: /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k)
          ? `${path}.${k}`
          : `${path}[${JSON.stringify(k)}]`,
        val: v
      }))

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
          {entries.length} {isArray ? 'items' : 'keys'}
        </span>
        {!expanded && <span className="text-[var(--syn-punct)]">{isArray ? ']' : '}'}</span>}

        <span
          className="ml-auto flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => onCopy(path, `path:${path}`)}
            className="rounded px-1.5 py-0.5 text-[10px] text-[var(--text-3)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)] cursor-pointer"
          >
            {copiedPath === `path:${path}` ? '已复制路径' : 'Path'}
          </button>
          <button
            type="button"
            onClick={() => onCopy(JSON.stringify(value, null, 2), `val:${path}`)}
            title="复制子树 JSON"
            className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-3)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)] cursor-pointer"
          >
            {copiedPath === `val:${path}` ? (
              <Check className="h-3 w-3 text-emerald-500" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
          </button>
        </span>
      </div>

      {expanded && (
        <div className="ml-3.5 border-l border-[var(--border-hairline)] pl-2">
          {entries.map((entry) => (
            <JsonNode
              key={entry.childPath}
              name={entry.key}
              path={entry.childPath}
              value={entry.val}
              depth={depth + 1}
              copiedPath={copiedPath}
              onCopy={onCopy}
            />
          ))}
        </div>
      )}
    </div>
  )
}
