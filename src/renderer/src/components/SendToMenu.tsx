import { useEffect, useRef, useState } from 'react'
import { Send } from 'lucide-react'
import type { TransferPayload, TransferTargetDescriptor } from '@shared/types'
import { cn } from '../lib/cn'
import { Button } from './ui'

interface SendToMenuProps {
  buildPayload: () => Promise<TransferPayload | null> | TransferPayload | null
  label?: string
  size?: 'xs' | 'sm'
  className?: string
  onDispatched?: (targetLabel: string) => void
}

export function SendToMenu({
  buildPayload,
  label = '发送到',
  size = 'xs',
  className,
  onDispatched
}: SendToMenuProps) {
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [targets, setTargets] = useState<TransferTargetDescriptor[]>([])
  const [cachedPayload, setCachedPayload] = useState<TransferPayload | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [open])

  const handleToggle = async () => {
    if (open) {
      setOpen(false)
      return
    }
    setOpen(true)
    setLoading(true)
    try {
      const payload = await buildPayload()
      setCachedPayload(payload)
      if (!payload) {
        setTargets([])
        return
      }
      const list = await window.toolbox.transfer.listTargets(payload)
      setTargets(list)
    } finally {
      setLoading(false)
    }
  }

  const handleSend = async (target: TransferTargetDescriptor) => {
    if (!cachedPayload) return
    setOpen(false)
    const res = await window.toolbox.transfer.dispatch(target.id, cachedPayload)
    if (res.ok) {
      onDispatched?.(res.label || target.label)
    }
  }

  return (
    <div ref={wrapRef} className={cn('relative inline-flex', className)}>
      <Button size={size} variant="ghost" onClick={() => void handleToggle()} title="发送到其他插件或曼波">
        <Send className="h-3 w-3" />
        {label}
      </Button>

      {open && (
        <div className="absolute right-0 top-full z-50 mt-1 w-60 overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--surface-1)] p-1.5 shadow-2xl">
          <div className="px-2 py-1 text-[10px] font-semibold text-[var(--text-3)]">
            发送到插件或曼波
          </div>
          {loading ? (
            <div className="px-2 py-3 text-center text-xs text-[var(--text-3)]">匹配目标中...</div>
          ) : targets.length === 0 ? (
            <div className="px-2 py-3 text-center text-xs text-[var(--text-3)]">暂无匹配的接收目标</div>
          ) : (
            <div className="max-h-64 space-y-0.5 overflow-y-auto">
              {targets.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => void handleSend(t)}
                  className="flex w-full flex-col rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--surface-2)] cursor-pointer"
                >
                  <span className="text-xs font-medium text-[var(--text-1)]">{t.label}</span>
                  {t.description && (
                    <span className="truncate text-[10.5px] text-[var(--text-3)]">
                      {t.description}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
