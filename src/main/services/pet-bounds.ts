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

export interface SizeLike {
  width: number
  height: number
}

export interface PetDragState {
  offsetX: number
  offsetY: number
  lastCursorX: number
  lastCursorY: number
  lastWinX: number
  lastWinY: number
  baseWidth: number
  baseHeight: number
  scaleFactor: number
}

export interface PetDragMovePlan {
  moved: boolean
  x: number
  y: number
  width: number
  height: number
  scaleChanged: boolean
}

/**
 * Snapshot drag anchor & intended logical window size ONCE when drag starts.
 * Never re-read `win.getBounds()` width/height during drag on Windows fractional DPI,
 * because `setBounds()` round-trips can drift ±1 DIP and trigger a synthetic mousemove loop.
 */
export function createPetDragState(
  cursor: PointLike,
  winPos: PointLike,
  baseSize: SizeLike,
  scaleFactor = 1
): PetDragState {
  const cx = Math.round(cursor.x)
  const cy = Math.round(cursor.y)
  const wx = Math.round(winPos.x)
  const wy = Math.round(winPos.y)
  return {
    offsetX: cx - wx,
    offsetY: cy - wy,
    lastCursorX: cx,
    lastCursorY: cy,
    lastWinX: wx,
    lastWinY: wy,
    baseWidth: Math.round(baseSize.width),
    baseHeight: Math.round(baseSize.height),
    scaleFactor: Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1
  }
}

/**
 * Compute next drag move strictly from cursor screen delta.
 * Returns `moved: false` whenever the OS cursor did not move, making stationary-mouse drift impossible.
 */
export function stepPetDrag(
  state: PetDragState,
  cursor: PointLike,
  scaleFactor = state.scaleFactor
): PetDragMovePlan {
  const cx = Math.round(cursor.x)
  const cy = Math.round(cursor.y)
  const nextScale = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : state.scaleFactor

  if (cx === state.lastCursorX && cy === state.lastCursorY) {
    return {
      moved: false,
      x: state.lastWinX,
      y: state.lastWinY,
      width: state.baseWidth,
      height: state.baseHeight,
      scaleChanged: false
    }
  }

  state.lastCursorX = cx
  state.lastCursorY = cy

  const nextX = Math.round(cx - state.offsetX)
  const nextY = Math.round(cy - state.offsetY)
  const scaleChanged = Math.abs(nextScale - state.scaleFactor) > 0.001

  if (!scaleChanged && nextX === state.lastWinX && nextY === state.lastWinY) {
    return {
      moved: false,
      x: state.lastWinX,
      y: state.lastWinY,
      width: state.baseWidth,
      height: state.baseHeight,
      scaleChanged: false
    }
  }

  state.lastWinX = nextX
  state.lastWinY = nextY
  state.scaleFactor = nextScale

  return {
    moved: true,
    x: nextX,
    y: nextY,
    width: state.baseWidth,
    height: state.baseHeight,
    scaleChanged
  }
}

function clamp(n: number, min: number, max: number): number {
  if (max < min) return min
  return Math.max(min, Math.min(max, n))
}

/**
 * Compute a tight, proportional window size around Manbo's 3D body for a given user scale (0.6..1.6),
 * leaving just enough breathing margin for idle sway, jumping, dancing arms, and dropped-file glow.
 * At scale = 1.0: 240 x 276 (70% smaller than the legacy 440 x 500 container).
 */
export function computePetWindowSize(scale = 1.0): SizeLike {
  const s = clamp(Number.isFinite(scale) ? scale : 1.0, 0.6, 1.6)
  return {
    width: Math.round(210 * s + 30),
    height: Math.round(240 * s + 36)
  }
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

function getPetBodyAnchor(petBounds: RectLike): PointLike {
  return {
    x: petBounds.x + petBounds.width * 0.5,
    y: petBounds.y + petBounds.height * 0.58
  }
}

/**
 * Compute screen bounds for a floating window anchored above Manbo's head (chat drawer or speech bubble)
 * so it stays 100% inside the single display owning Manbo's 3D body — WITHOUT moving the pet window.
 * Flips cleanly below her feet if she is parked near the very top edge of the monitor.
 */
function computeAnchoredPopupBounds(
  petBounds: RectLike,
  popupSize: SizeLike,
  workAreas: RectLike[],
  margin = 8,
  gapAboveHead = 8
): RectLike {
  const anchor = getPetBodyAnchor(petBounds)
  const wa = pickOwningWorkArea(anchor, workAreas)

  const prefWidth = Math.max(120, Math.round(popupSize.width))
  const prefHeight = Math.max(56, Math.round(popupSize.height))

  // In the tight pet window, Manbo's hat/ears top sits at ~22% down from petBounds.y
  const headTopY = petBounds.y + Math.round(petBounds.height * 0.22)
  const aboveHeadY = headTopY - prefHeight - gapAboveHead
  const belowFeetY = petBounds.y + petBounds.height - 6

  if (!wa) {
    return {
      x: Math.round(anchor.x - prefWidth * 0.5),
      y: Math.round(aboveHeadY),
      width: prefWidth,
      height: prefHeight
    }
  }

  const width = Math.min(prefWidth, Math.max(120, Math.round(wa.width - margin * 2)))
  const height = Math.min(prefHeight, Math.max(56, Math.round(wa.height - margin * 2)))

  const minX = wa.x + margin
  const maxX = wa.x + wa.width - width - margin
  const x = Math.round(clamp(anchor.x - width * 0.5, minX, maxX))

  const minY = wa.y + margin
  const maxY = wa.y + wa.height - height - margin
  const adjustedAboveY = headTopY - height - gapAboveHead

  let desiredY = adjustedAboveY
  if (adjustedAboveY < minY && belowFeetY + height <= wa.y + wa.height - margin) {
    desiredY = belowFeetY
  }
  const y = Math.round(clamp(desiredY, minY, maxY))

  return { x, y, width, height }
}

export function computeChatWindowBounds(
  petBounds: RectLike,
  chatSize: SizeLike,
  workAreas: RectLike[],
  margin = 8
): RectLike {
  return computeAnchoredPopupBounds(
    petBounds,
    {
      width: Math.max(280, chatSize.width),
      height: Math.max(180, chatSize.height)
    },
    workAreas,
    margin,
    8
  )
}

export function computeBubbleWindowBounds(
  petBounds: RectLike,
  bubbleSize: SizeLike,
  workAreas: RectLike[],
  margin = 8
): RectLike {
  return computeAnchoredPopupBounds(petBounds, bubbleSize, workAreas, margin, 4)
}

/**
 * Compute screen bounds for the independent Right-Click Context Menu window.
 * Keeps the menu 100% inside the single display owning the pet/cursor and completely
 * above the OS taskbar — WITHOUT moving the pet window at all.
 */
export function computeMenuWindowBounds(
  cursorPoint: PointLike,
  menuSize: SizeLike,
  workAreas: RectLike[],
  petBounds?: RectLike | null,
  margin = 8
): RectLike {
  const anchor = petBounds ? getPetBodyAnchor(petBounds) : cursorPoint
  const wa = pickOwningWorkArea(anchor, workAreas)

  const prefWidth = Math.max(180, Math.round(menuSize.width))
  const prefHeight = Math.max(180, Math.round(menuSize.height))

  if (!wa) {
    return {
      x: Math.round(cursorPoint.x),
      y: Math.round(cursorPoint.y - 24),
      width: prefWidth,
      height: prefHeight
    }
  }

  const width = Math.min(prefWidth, Math.max(180, Math.round(wa.width - margin * 2)))
  const height = Math.min(prefHeight, Math.max(180, Math.round(wa.height - margin * 2)))

  const minX = wa.x + margin
  const maxX = wa.x + wa.width - width - margin
  // Open to the right of cursor by default; flip to the left if right side would cross bezel
  const desiredX =
    cursorPoint.x + width <= wa.x + wa.width - margin
      ? cursorPoint.x + 4
      : cursorPoint.x - width - 4
  const x = Math.round(clamp(desiredX, minX, maxX))

  const minY = wa.y + margin
  const maxY = wa.y + wa.height - height - margin
  const y = Math.round(clamp(cursorPoint.y - 24, minY, maxY))

  return { x, y, width, height }
}
