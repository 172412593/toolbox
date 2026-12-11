import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PetBubbleState } from '@shared/types'

export function PetBubbleWindow() {
  const cardRef = useRef<HTMLDivElement | null>(null)
  const [bubble, setBubble] = useState<PetBubbleState | null>(null)

  useEffect(() => {
    let alive = true
    void window.toolbox.pet
      .getBubbleState()
      .then((initial) => {
        if (alive) setBubble(initial)
      })
      .catch(() => {
        // Ignore load errors
      })

    const offBubble = window.toolbox.pet.onBubbleChange((next) => {
      setBubble(next)
    })
    return () => {
      alive = false
      offBubble()
    }
  }, [])

  useLayoutEffect(() => {
    const el = cardRef.current
    if (!el || !bubble) return
    const syncSize = () => {
      const w = Math.ceil(el.offsetWidth) + 20
      const h = Math.ceil(el.offsetHeight) + 22
      if (w >= 120 && h >= 56) {
        window.toolbox.pet.resizeBubbleWindow(w, h)
      }
    }
    syncSize()
    const ro = new ResizeObserver(syncSize)
    ro.observe(el)
    return () => ro.disconnect()
  }, [bubble])

  if (!bubble) return null

  const isWechat = bubble.kind === 'wechat'

  const handleCardClick = () => {
    if (bubble.actionType === 'open-wechat') {
      void window.toolbox.pet.activateWechat()
    }
    window.toolbox.pet.dismissBubble()
  }

  return (
    <div className="pet-bubble-window-shell">
      <div
        key={bubble.id}
        ref={cardRef}
        className={`pet-bubble pet-bubble-standalone${isWechat ? ' pet-bubble-wechat' : ''}`}
        onClick={handleCardClick}
        title={isWechat ? '点击打开微信窗口' : '点击关闭气泡'}
      >
        <div className={`pet-bubble-name${isWechat ? ' pet-bubble-name-wechat' : ''}`}>
          <span className="pet-bubble-title-wrap">
            {isWechat && <span className="pet-bubble-wechat-dot" />}
            <span>{bubble.title ? (isWechat ? `💬 ${bubble.title}` : bubble.title) : '✨ 曼波 Manbo'}</span>
          </span>
          <button
            type="button"
            className="pet-bubble-close"
            title="关闭气泡"
            onClick={(e) => {
              e.stopPropagation()
              window.toolbox.pet.dismissBubble()
            }}
          >
            ✕
          </button>
        </div>
        <div className="pet-bubble-text">{bubble.text}</div>
        {isWechat && bubble.actionLabel && (
          <div className="pet-bubble-action-row">
            <span className="pet-bubble-action-pill">{bubble.actionLabel}</span>
          </div>
        )}
      </div>
    </div>
  )
}
