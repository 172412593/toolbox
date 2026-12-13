import {
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes
} from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Copy } from 'lucide-react'
import type { PluginRuntime } from '@shared/types'
import { cn } from '../lib/cn'

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger'
  size?: 'xs' | 'sm' | 'md' | 'icon'
}

export function Button({
  className,
  variant = 'secondary',
  size = 'md',
  ...props
}: ButtonProps) {
  return (
    <button
      className={cn(
        'inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-colors duration-150 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed select-none whitespace-nowrap',
        variant === 'primary' &&
          'bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]',
        variant === 'secondary' &&
          'bg-[var(--surface-2)] text-[var(--text-1)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-3)] shadow-[var(--specular-top)]',
        variant === 'ghost' &&
          'text-[var(--text-2)] hover:text-[var(--text-1)] hover:bg-[var(--surface-2)]',
        variant === 'danger' &&
          'bg-red-500/12 text-red-600 dark:text-red-400 border border-red-500/25 hover:bg-red-500/20',
        size === 'xs' && 'h-7 px-2 text-[11px]',
        size === 'sm' && 'h-8 px-2.5 text-xs',
        size === 'md' && 'h-9 px-3.5 text-[13px]',
        size === 'icon' && 'h-8 w-8 p-0',
        className
      )}
      {...props}
    />
  )
}

export function Card({
  className,
  children
}: {
  className?: string
  children: ReactNode
}) {
  return <div className={cn('surface-panel rounded-xl', className)}>{children}</div>
}

export function Input({
  className,
  ...props
}: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        'h-8.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] px-3 text-[13px] text-[var(--text-1)] placeholder:text-[var(--text-3)] transition-colors focus:border-[var(--border-focus)] focus:outline-none',
        className
      )}
      {...props}
    />
  )
}

export function Textarea({
  className,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={cn(
        'w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] p-3.5 font-mono text-[12.5px] leading-relaxed text-[var(--text-1)] placeholder:text-[var(--text-3)] transition-colors focus:border-[var(--border-focus)] focus:outline-none',
        className
      )}
      {...props}
    />
  )
}

export function Select({
  className,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        'h-8 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)] px-2.5 text-xs text-[var(--text-1)] transition-colors hover:border-[var(--border-strong)] focus:border-[var(--border-focus)] focus:outline-none cursor-pointer',
        className
      )}
      {...props}
    />
  )
}

export interface DropdownOption<T extends string = string> {
  value: T
  label: string
  hint?: string
}

export function DropdownSelect<T extends string = string>({
  options,
  value,
  onChange,
  placeholder = '请选择...',
  className,
  align = 'left',
  placement = 'bottom'
}: {
  options: DropdownOption<T>[]
  value: T
  onChange: (next: T) => void
  placeholder?: string
  className?: string
  align?: 'left' | 'right'
  placement?: 'bottom' | 'top'
}) {
  const [open, setOpen] = useState(false)
  const [menuStyle, setMenuStyle] = useState<{
    top?: number
    bottom?: number
    left?: number
    right?: number
    minWidth: number
    maxHeight: number
  } | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return

    const updatePos = () => {
      const el = rootRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const vw = window.innerWidth
      const vh = window.innerHeight
      const margin = 12
      const gap = 6
      const spaceBelow = vh - rect.bottom - margin - gap
      const spaceAbove = rect.top - margin - gap
      const openUp =
        placement === 'top' || (spaceBelow < 180 && spaceAbove > spaceBelow)

      const maxHeight = Math.max(
        120,
        Math.min(280, Math.floor(openUp ? spaceAbove : spaceBelow))
      )
      const minWidth = Math.max(170, Math.round(rect.width))

      if (align === 'right') {
        const right = Math.max(margin, vw - rect.right)
        setMenuStyle(
          openUp
            ? { bottom: vh - rect.top + gap, right, minWidth, maxHeight }
            : { top: rect.bottom + gap, right, minWidth, maxHeight }
        )
      } else {
        const left = Math.min(Math.max(margin, rect.left), Math.max(margin, vw - minWidth - margin))
        setMenuStyle(
          openUp
            ? { bottom: vh - rect.top + gap, left, minWidth, maxHeight }
            : { top: rect.bottom + gap, left, minWidth, maxHeight }
        )
      }
    }

    updatePos()

    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (
        rootRef.current &&
        !rootRef.current.contains(target) &&
        (!menuRef.current || !menuRef.current.contains(target))
      ) {
        setOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', updatePos)
    window.addEventListener('scroll', updatePos, true)
    return () => {
      window.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', updatePos)
      window.removeEventListener('scroll', updatePos, true)
    }
  }, [open, align, placement])

  const selected = options.find((o) => o.value === value)

  return (
    <div ref={rootRef} className={cn('relative inline-block', className)}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex h-8 w-full items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)] px-2.5 text-xs text-[var(--text-1)] shadow-[var(--specular-top)] transition-colors hover:border-[var(--border-strong)] cursor-pointer"
      >
        <span className="truncate">{selected?.label ?? placeholder}</span>
        <ChevronDown
          className={cn(
            'h-3.5 w-3.5 shrink-0 text-[var(--text-3)] transition-transform duration-150',
            open && 'rotate-180'
          )}
        />
      </button>

      {open &&
        menuStyle &&
        createPortal(
          <div
            ref={menuRef}
            style={{
              position: 'fixed',
              top: menuStyle.top,
              bottom: menuStyle.bottom,
              left: menuStyle.left,
              right: menuStyle.right,
              minWidth: menuStyle.minWidth,
              maxWidth: 'min(480px, calc(100vw - 24px))',
              maxHeight: menuStyle.maxHeight
            }}
            className="z-[90] overflow-y-auto overscroll-contain rounded-xl border border-[var(--border-strong)] bg-[var(--surface-1)] p-1 shadow-[0_14px_36px_-8px_rgba(0,0,0,0.55),var(--specular-top)]"
          >
            {options.map((opt) => {
              const isSelected = opt.value === value
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    onChange(opt.value)
                    setOpen(false)
                  }}
                  className={cn(
                    'flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer',
                    isSelected
                      ? 'bg-[var(--surface-2)] font-medium text-[var(--text-1)]'
                      : 'text-[var(--text-2)] hover:bg-[var(--surface-2)]/70 hover:text-[var(--text-1)]'
                  )}
                >
                  <span className="truncate">{opt.label}</span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {opt.hint && (
                      <span className="font-mono text-[10px] text-[var(--text-3)]">{opt.hint}</span>
                    )}
                    {isSelected && <Check className="h-3 w-3 text-[var(--text-1)]" />}
                  </span>
                </button>
              )
            })}
          </div>,
          document.body
        )}
    </div>
  )
}

export function ToggleSwitch({
  checked,
  onChange,
  label,
  disabled = false
}: {
  checked: boolean
  onChange: (next: boolean) => void
  label?: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="flex w-full items-center justify-between gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] px-3 py-2 text-left transition-colors hover:border-[var(--border-strong)] cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span className="text-xs text-[var(--text-2)]">{label || '启用选项'}</span>
      <span
        className={cn(
          'relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full transition-colors duration-150',
          checked
            ? 'bg-[var(--btn-primary-bg)]'
            : 'bg-[var(--surface-3)] border border-[var(--border-hairline)]'
        )}
      >
        <span
          className={cn(
            'inline-block h-3.5 w-3.5 rounded-full transition-transform duration-150',
            checked
              ? 'translate-x-4 bg-[var(--btn-primary-fg)]'
              : 'translate-x-0.5 bg-[var(--text-2)]'
          )}
        />
      </span>
    </button>
  )
}

export interface SegmentedOption<T extends string> {
  value: T
  label: string
  count?: number
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  className
}: {
  options: SegmentedOption<T>[]
  value: T
  onChange: (next: T) => void
  className?: string
}) {
  return (
    <div
      className={cn(
        'inline-flex items-center gap-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)] p-0.5',
        className
      )}
    >
      {options.map((opt) => {
        const active = opt.value === value
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => onChange(opt.value)}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors duration-150 cursor-pointer select-none',
              active
                ? 'bg-[var(--surface-1)] text-[var(--text-1)] shadow-xs border border-[var(--border-hairline)]'
                : 'border border-transparent text-[var(--text-2)] hover:text-[var(--text-1)]'
            )}
          >
            <span>{opt.label}</span>
            {opt.count !== undefined && (
              <span
                className={cn(
                  'font-mono text-[10px] tabular-nums',
                  active ? 'text-[var(--text-2)]' : 'text-[var(--text-3)]'
                )}
              >
                {opt.count}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}

const RUNTIME_META: Record<
  PluginRuntime,
  { label: string; dotClass: string }
> = {
  web: {
    label: 'Web',
    dotClass: 'bg-sky-500/80 dark:bg-sky-400/85'
  },
  node: {
    label: 'Node',
    dotClass: 'bg-emerald-500/85 dark:bg-emerald-400/85'
  },
  python: {
    label: 'Python',
    dotClass: 'bg-amber-500/85 dark:bg-amber-400/85'
  }
}

export function RuntimeBadge({
  runtime,
  minimal = false,
  className
}: {
  runtime: PluginRuntime
  minimal?: boolean
  className?: string
}) {
  const meta = RUNTIME_META[runtime]
  if (minimal) {
    return (
      <span
        className={cn(
          'inline-flex items-center gap-1.5 font-mono text-[11px] text-[var(--text-3)]',
          className
        )}
      >
        <span className={cn('h-1.5 w-1.5 rounded-full', meta.dotClass)} />
        {meta.label}
      </span>
    )
  }

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[10.5px] font-medium text-[var(--text-2)]',
        className
      )}
    >
      <span className={cn('h-1.5 w-1.5 rounded-full', meta.dotClass)} />
      {meta.label}
    </span>
  )
}

export function Kbd({
  children,
  className
}: {
  children: ReactNode
  className?: string
}) {
  return <kbd className={cn('kbd-cap', className)}>{children}</kbd>
}

export function CopyButton({
  text,
  label = '复制',
  className
}: {
  text: string
  label?: string
  className?: string
}) {
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    if (!text) return
    try {
      await window.toolbox.app.copyText(text)
    } catch {
      await navigator.clipboard.writeText(text)
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <Button
      size="xs"
      variant="secondary"
      onClick={handleCopy}
      disabled={!text}
      className={className}
    >
      {copied ? (
        <>
          <Check className="h-3 w-3 text-emerald-500" />
          已复制
        </>
      ) : (
        <>
          <Copy className="h-3 w-3 opacity-75" />
          {label}
        </>
      )}
    </Button>
  )
}

export function BrandLogoLoader({
  size = 34,
  className
}: {
  size?: number
  className?: string
}) {
  return (
    <div
      role="status"
      aria-label="加载中"
      className={cn(
        'flex h-full w-full items-center justify-center select-none',
        className
      )}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        fill="none"
        className="tb-logo-loader text-[var(--text-3)]"
        aria-hidden="true"
      >
        <rect
          x="2.5"
          y="2.5"
          width="11.5"
          height="11.5"
          rx="3"
          fill="currentColor"
          className="tb-logo-tile tb-logo-tile-1"
        />
        <g className="tb-logo-tile tb-logo-tile-2">
          <rect
            x="18"
            y="2.5"
            width="11.5"
            height="11.5"
            rx="3"
            stroke="currentColor"
            strokeWidth="2.1"
          />
          <circle cx="23.75" cy="8.25" r="2.75" fill="currentColor" />
        </g>
        <rect
          x="18"
          y="18"
          width="11.5"
          height="11.5"
          rx="3"
          fill="currentColor"
          className="tb-logo-tile tb-logo-tile-3"
        />
        <rect
          x="2.5"
          y="18"
          width="11.5"
          height="11.5"
          rx="3"
          stroke="currentColor"
          strokeWidth="2.1"
          className="tb-logo-tile tb-logo-tile-4"
        />
      </svg>
    </div>
  )
}
