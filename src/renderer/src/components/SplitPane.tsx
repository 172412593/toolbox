import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { cn } from '../lib/cn'

interface SplitPaneProps {
  direction?: 'horizontal' | 'vertical'
  initialRatio?: number
  minFirstPx?: number
  minSecondPx?: number
  first: ReactNode
  second: ReactNode
  className?: string
}

export function SplitPane({
  direction = 'horizontal',
  initialRatio = 0.5,
  minFirstPx = 180,
  minSecondPx = 180,
  first,
  second,
  className
}: SplitPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [ratio, setRatio] = useState(initialRatio)
  const [dragging, setDragging] = useState(false)

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault()
    setDragging(true)
  }, [])

  useEffect(() => {
    if (!dragging) return

    const cachedRect = containerRef.current?.getBoundingClientRect()
    if (!cachedRect) return

    let rafId: number | null = null
    let latestClientX = 0
    let latestClientY = 0

    const flush = () => {
      rafId = null
      const total = direction === 'horizontal' ? cachedRect.width : cachedRect.height
      if (total <= 0) return

      const offset =
        direction === 'horizontal'
          ? latestClientX - cachedRect.left
          : latestClientY - cachedRect.top
      const clampedPx = Math.min(Math.max(offset, minFirstPx), total - minSecondPx)
      setRatio(clampedPx / total)
    }

    const onPointerMove = (e: PointerEvent) => {
      latestClientX = e.clientX
      latestClientY = e.clientY
      if (rafId === null) {
        rafId = requestAnimationFrame(flush)
      }
    }

    const onPointerUp = () => {
      setDragging(false)
    }

    document.body.style.userSelect = 'none'
    document.body.style.cursor = direction === 'horizontal' ? 'col-resize' : 'row-resize'
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('pointerup', onPointerUp)

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId)
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
    }
  }, [dragging, direction, minFirstPx, minSecondPx])

  const isHorizontal = direction === 'horizontal'
  const firstPct = `${(ratio * 100).toFixed(2)}%`

  return (
    <div
      ref={containerRef}
      className={cn(
        'flex h-full w-full min-h-0 min-w-0',
        isHorizontal ? 'flex-row' : 'flex-col',
        className
      )}
    >
      <div
        style={{ flexBasis: firstPct }}
        className={cn(
          'flex min-h-0 min-w-0 shrink-0 grow-0 flex-col',
          dragging && 'pointer-events-none'
        )}
      >
        {first}
      </div>

      {/* Draggable Handle */}
      <div
        role="separator"
        aria-orientation={direction}
        onPointerDown={handlePointerDown}
        onDoubleClick={() => setRatio(initialRatio)}
        title="拖拽调整分栏大小，双击复位"
        className={cn(
          'group relative z-10 flex shrink-0 items-center justify-center transition-colors',
          isHorizontal ? 'w-3 cursor-col-resize' : 'h-3 cursor-row-resize'
        )}
      >
        <div
          className={cn(
            'rounded-full transition-colors duration-150',
            isHorizontal ? 'h-8 w-[3px]' : 'h-[3px] w-8',
            dragging
              ? 'bg-[var(--text-1)]'
              : 'bg-[var(--border-strong)] opacity-50 group-hover:bg-[var(--text-2)] group-hover:opacity-100'
          )}
        />
      </div>

      <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col', dragging && 'pointer-events-none')}>
        {second}
      </div>
    </div>
  )
}
