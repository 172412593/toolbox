import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BUILTIN_PET_NAME, resolveActivePetIdentity } from '@shared/pet-meta'
import type { PetBubbleState, PetSnapshot } from '@shared/types'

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

  return (
    <div className="pet-bubble-window-shell">
      <div
        key={bubble.id}
        ref={cardRef}
        className="pet-bubble pet-bubble-standalone"
        onClick={() => window.toolbox.pet.dismissBubble()}
        title="点击关闭气泡"
      >
        <div className="pet-bubble-name">
          <span>✨ {petName}</span>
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
      </div>
    </div>
  )
}
