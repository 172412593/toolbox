import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  computeBubbleWindowBounds,
  computeChatWindowBounds,
  computeMenuWindowBounds,
  computePetWindowSize,
  createPetDragState,
  pickOwningWorkArea,
  stepPetDrag,
  type RectLike
} from '../src/main/services/pet-bounds.ts'

const DUAL_SIDE_BY_SIDE: RectLike[] = [
  { x: 0, y: 0, width: 1920, height: 1040 },
  { x: 1920, y: 0, width: 1920, height: 1040 }
]

const STACKED_MONITORS: RectLike[] = [
  { x: 0, y: -1080, width: 1920, height: 1080 },
  { x: 0, y: 0, width: 1920, height: 1040 }
]

describe('pet-bounds dynamic sizing & independent popup placement', () => {
  it('computes tight proportional pet window sizes across scale range 0.6..1.6', () => {
    assert.deepEqual(computePetWindowSize(1.0), { width: 240, height: 276 })
    assert.deepEqual(computePetWindowSize(0.6), { width: 156, height: 180 })
    assert.deepEqual(computePetWindowSize(1.6), { width: 366, height: 420 })
    // Clamps out-of-range scales safely
    assert.deepEqual(computePetWindowSize(0.2), { width: 156, height: 180 })
    assert.deepEqual(computePetWindowSize(3.0), { width: 366, height: 420 })
  })

  it('picks the display owning Manbo body center and falls back to nearest when outside', () => {
    assert.deepEqual(pickOwningWorkArea({ x: 1860, y: 928 }, DUAL_SIDE_BY_SIDE), DUAL_SIDE_BY_SIDE[0])
    assert.deepEqual(pickOwningWorkArea({ x: 2000, y: 928 }, DUAL_SIDE_BY_SIDE), DUAL_SIDE_BY_SIDE[1])
    assert.deepEqual(pickOwningWorkArea({ x: 1860, y: 1060 }, DUAL_SIDE_BY_SIDE), DUAL_SIDE_BY_SIDE[0])
    assert.equal(pickOwningWorkArea({ x: 100, y: 100 }, []), null)
  })

  it('places independent chat window 100% inside Monitor 1 without moving pet near right bezel', () => {
    // Tight 240x276 pet parked right against Monitor 1 right bezel (center x = 1860)
    const petBounds: RectLike = { x: 1740, y: 780, width: 240, height: 276 }
    const chat = computeChatWindowBounds(petBounds, { width: 424, height: 268 }, DUAL_SIDE_BY_SIDE)
    assert.equal(chat.x >= 8, true)
    assert.equal(chat.x + chat.width <= 1920 - 8, true)
    assert.equal(chat.y >= 8, true)
    assert.equal(chat.y + chat.height <= 1040 - 8, true)
    // Positioned cleanly above Manbo's head
    assert.equal(chat.y + chat.height <= petBounds.y + Math.round(petBounds.height * 0.22), true)
  })

  it('places independent chat window 100% inside Monitor 2 when pet sits near Monitor 2 left bezel', () => {
    // Tight 240x276 pet near Monitor 2 left bezel (center x = 1980)
    const petBounds: RectLike = { x: 1860, y: 780, width: 240, height: 276 }
    const chat = computeChatWindowBounds(petBounds, { width: 440, height: 412 }, DUAL_SIDE_BY_SIDE)
    assert.equal(chat.x, 1928)
    assert.equal(chat.x + chat.width <= 3840 - 8, true)
    assert.equal(chat.y >= 8, true)
    assert.equal(chat.y + chat.height <= 1040 - 8, true)
  })

  it('flips chat & bubble windows cleanly below Manbo feet when she is parked near the top bezel', () => {
    const petAtTop: RectLike = { x: 800, y: -20, width: 240, height: 276 }
    const chat = computeChatWindowBounds(petAtTop, { width: 424, height: 268 }, STACKED_MONITORS)
    assert.equal(chat.y, 250) // petAtTop.y + 276 - 6 = 250, cleanly below feet on bottom monitor!
    assert.equal(chat.y >= 8, true)
    assert.equal(chat.y + chat.height <= 1040 - 8, true)

    const bubble = computeBubbleWindowBounds(petAtTop, { width: 260, height: 92 }, STACKED_MONITORS)
    assert.equal(bubble.y, 250)
    assert.equal(bubble.y >= 8, true)
  })

  it('keeps independent right-click menu 100% on one monitor and completely above Windows taskbar', () => {
    const petBounds: RectLike = { x: 1740, y: 780, width: 240, height: 276 }
    const menu = computeMenuWindowBounds(
      { x: 1875, y: 940 },
      { width: 264, height: 440 },
      DUAL_SIDE_BY_SIDE,
      petBounds
    )
    // Flips left of cursor so it never spills onto Monitor 2
    assert.equal(menu.x >= 8, true)
    assert.equal(menu.x + menu.width <= 1920 - 8, true)
    // Lifts completely above Windows taskbar (workArea bottom = 1040)
    assert.equal(menu.y >= 8, true)
    assert.equal(menu.y + menu.height <= 1040 - 8, true)
  })

  it('prevents stationary-cursor drift during Windows fractional-DPI pet drag', () => {
    const baseSize = computePetWindowSize(1.0)
    const drag = createPetDragState({ x: 1106, y: 620 }, { x: 1000, y: 500 }, baseSize, 1.5)

    // Identical cursor coordinates (synthetic mousemove) must produce zero moves
    const idle1 = stepPetDrag(drag, { x: 1106, y: 620 }, 1.5)
    assert.equal(idle1.moved, false)
    assert.equal(idle1.x, 1000)
    assert.equal(idle1.y, 500)

    // Genuine cursor move shifts by exact delta while keeping fixed logical size
    const moved = stepPetDrag(drag, { x: 1140, y: 655 }, 1.5)
    assert.equal(moved.moved, true)
    assert.equal(moved.scaleChanged, false)
    assert.equal(moved.x, 1034)
    assert.equal(moved.y, 535)
    assert.equal(moved.width, baseSize.width)
    assert.equal(moved.height, baseSize.height)

    // Holding mouse still after dragging must NEVER drift even after repeated ticks
    for (let i = 0; i < 20; i++) {
      const held = stepPetDrag(drag, { x: 1140, y: 655 }, 1.5)
      assert.equal(held.moved, false)
      assert.equal(held.x, 1034)
      assert.equal(held.y, 535)
    }

    // Crossing onto a monitor with a different DPI flags scaleChanged so size stays locked
    const crossDpi = stepPetDrag(drag, { x: 1960, y: 655 }, 1.0)
    assert.equal(crossDpi.moved, true)
    assert.equal(crossDpi.scaleChanged, true)
    assert.equal(crossDpi.x, 1854)
    assert.equal(crossDpi.width, baseSize.width)
    assert.equal(crossDpi.height, baseSize.height)
  })
})
