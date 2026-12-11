export interface RectLike {
  x: number
  y: number
  width: number
  height: number
}

export interface PointLike {
  x: number
  y: number
}

function clamp(n: number, min: number, max: number): number {
  if (max < min) return min
  return Math.max(min, Math.min(max, n))
}

/**
 * Pick the single display workArea that owns the given anchor point (e.g. Manbo's 3D body center).
 * Falls back to the nearest workArea by squared distance if the point sits slightly outside all workAreas.
 */
export function pickOwningWorkArea(anchor: PointLike, workAreas: RectLike[]): RectLike | null {
  if (!workAreas || workAreas.length === 0) return null

  for (const wa of workAreas) {
    if (
      anchor.x >= wa.x &&
      anchor.x <= wa.x + wa.width &&
      anchor.y >= wa.y &&
      anchor.y <= wa.y + wa.height
    ) {
      return wa
    }
  }

  let best = workAreas[0]
  let bestDistSq = Number.POSITIVE_INFINITY
  for (const wa of workAreas) {
    const cx = clamp(anchor.x, wa.x, wa.x + wa.width)
    const cy = clamp(anchor.y, wa.y, wa.y + wa.height)
    const dx = anchor.x - cx
    const dy = anchor.y - cy
    const distSq = dx * dx + dy * dy
    if (distSq < bestDistSq) {
      bestDistSq = distSq
      best = wa
    }
  }
  return best
}

/**
 * Clamp the pet window completely inside a single display's workArea
 * so popups (chat drawer, speech bubble, context menu) NEVER split across two monitors
 * and NEVER get clipped behind the OS taskbar.
 *
 * `visibleHeight` lets upper-half popups (chat drawer / speech bubble) keep Manbo's
 * feet grounded on the taskbar when she sits at the default bottom overhang, while
 * still lifting the window if the popup itself would overlap the taskbar or another monitor.
 */
export function clampWindowToSingleDisplay(
  bounds: RectLike,
  workAreas: RectLike[],
  margin = 4,
  bodyCenterOffsetY = 360,
  visibleHeight = bounds.height
): { x: number; y: number; changed: boolean } {
  const anchor: PointLike = {
    x: bounds.x + bounds.width * 0.5,
    y: bounds.y + Math.min(bounds.height - 20, bodyCenterOffsetY)
  }
  const wa = pickOwningWorkArea(anchor, workAreas)
  if (!wa) {
    return { x: Math.round(bounds.x), y: Math.round(bounds.y), changed: false }
  }

  const effectiveH = Math.max(1, Math.min(bounds.height, visibleHeight))
  const maxX = wa.x + wa.width - bounds.width - margin
  const maxY = wa.y + wa.height - effectiveH - margin
  const clampedX = Math.round(
    maxX >= wa.x + margin ? clamp(bounds.x, wa.x + margin, maxX) : wa.x
  )
  const clampedY = Math.round(
    maxY >= wa.y + margin ? clamp(bounds.y, wa.y + margin, maxY) : wa.y
  )

  return {
    x: clampedX,
    y: clampedY,
    changed: clampedX !== Math.round(bounds.x) || clampedY !== Math.round(bounds.y)
  }
}
