import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BUILTIN_PET_NAME, resolveActivePetIdentity } from '@shared/pet-meta'
import type { PetBubbleState, PetNotificationTone, PetSnapshot } from '@shared/types'

const TONE_ICON: Record<PetNotificationTone, string> = {
  info: '✨',
  success: '🎉',
  warning: '⚡',
  error: '⚠️',
  message: '💬'
}

export function PetBubbleWindow() {
  const cardRef = useRef<HTMLDivElement | null>(null)
  const [bubble, setBubble] = useState<PetBubbleState | null>(null)
  const [petName, setPetName] = useState<string>(BUILTIN_PET_NAME)

  useEffect(() => {
    let alive = true
    void Promise.all([
      window.toolbox.pet.getBubbleState(),
      window.toolbox.pet.getSnapshot()
    ])
      .then(([initial, snap]) => {
        if (!alive) return
        setBubble(initial)
        setPetName(resolveActivePetIdentity(snap.config, snap.customModels).displayName)
      })
      .catch(() => {
        // Ignore load errors
      })

    const offBubble = window.toolbox.pet.onBubbleChange((next) => {
      setBubble(next)
    })
    const offState = window.toolbox.pet.onStateChange((snap: PetSnapshot) => {
      setPetName(resolveActivePetIdentity(snap.config, snap.customModels).displayName)
    })
    return () => {
      alive = false
      offBubble()
      offState()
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

  const tone: PetNotificationTone = bubble.tone || 'info'
  const hasActions = Array.isArray(bubble.actions) && bubble.actions.length > 0

  return (
    <div className="pet-bubble-window-shell">
      <div
        key={bubble.id}
        ref={cardRef}
        className={`pet-bubble pet-bubble-standalone pet-bubble-tone-${tone}${hasActions ? ' has-actions' : ''}`}
        onClick={() => {
          if (!hasActions) {
            window.toolbox.pet.dismissBubble()
          }
        }}
        title={hasActions ? undefined : '点击关闭气泡'}
      >
        <div className="pet-bubble-name">
          <div className="pet-bubble-header-left">
            <span className="pet-bubble-pet-label">
              {TONE_ICON[tone]} {petName}
            </span>
            {bubble.sourcePluginName && (
              <span className="pet-bubble-source-badge">{bubble.sourcePluginName}</span>
            )}
          </div>
          <div className="pet-bubble-header-right">
            {bubble.queuePending && bubble.queuePending > 0 && (
              <span
                className="pet-bubble-queue-badge"
                title={`还有 ${bubble.queuePending} 条待播报提醒`}
              >
                +{bubble.queuePending}
              </span>
            )}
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
        </div>

        {bubble.title && (
          <div className="pet-bubble-title">
            <span>{bubble.title}</span>
            {bubble.collapsedCount && bubble.collapsedCount > 1 && (
              <span className="pet-bubble-count-pill">×{bubble.collapsedCount}</span>
            )}
          </div>
        )}

        <div className="pet-bubble-text">
          {bubble.text}
          {!bubble.title && bubble.collapsedCount && bubble.collapsedCount > 1 && (
            <span className="pet-bubble-count-pill inline">×{bubble.collapsedCount}</span>
          )}
        </div>

        {hasActions && (
          <div className="pet-bubble-actions">
            {bubble.actions!.map((act) => (
              <button
                key={act.id}
                type="button"
                className={`pet-bubble-action-btn${act.primary ? ' is-primary' : ''}`}
                onClick={(e) => {
                  e.stopPropagation()
                  void window.toolbox.pet.invokeBubbleAction(bubble.id, act.id)
                }}
              >
                {act.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
