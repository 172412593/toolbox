import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  clampWindowToSingleDisplay,
  pickOwningWorkArea,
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

describe('pet-bounds single-display clamping', () => {
  it('picks the display owning Manbo body center and falls back to nearest when outside', () => {
    const onLeft = pickOwningWorkArea({ x: 1860, y: 928 }, DUAL_SIDE_BY_SIDE)
    assert.deepEqual(onLeft, DUAL_SIDE_BY_SIDE[0])

    const onRight = pickOwningWorkArea({ x: 2000, y: 928 }, DUAL_SIDE_BY_SIDE)
    assert.deepEqual(onRight, DUAL_SIDE_BY_SIDE[1])

    const slightlyBelowTaskbar = pickOwningWorkArea({ x: 1860, y: 1060 }, DUAL_SIDE_BY_SIDE)
    assert.deepEqual(slightlyBelowTaskbar, DUAL_SIDE_BY_SIDE[0])

    assert.equal(pickOwningWorkArea({ x: 100, y: 100 }, []), null)
  })

  it('clamps a chat popup near Monitor 1 right seam completely inside Monitor 1 without jumping vertically', () => {
    const res = clampWindowToSingleDisplay(
      { x: 1640, y: 568, width: 440, height: 500 },
      DUAL_SIDE_BY_SIDE,
      4,
      360,
      408
    )
    assert.equal(res.changed, true)
    assert.equal(res.x, 1476)
    assert.equal(res.x + 440 <= 1920 - 4, true)
    assert.equal(res.y, 568)
  })

  it('clamps a popup near Monitor 2 left seam completely inside Monitor 2', () => {
    const res = clampWindowToSingleDisplay(
      { x: 1780, y: 568, width: 440, height: 500 },
      DUAL_SIDE_BY_SIDE,
      4,
      360,
      408
    )
    assert.equal(res.changed, true)
    assert.equal(res.x, 1924)
    assert.equal(res.x >= 1920 + 4, true)
    assert.equal(res.y, 568)
  })

  it('lifts full-height popups (context menu) above the Windows taskbar', () => {
    const res = clampWindowToSingleDisplay(
      { x: 1468, y: 568, width: 440, height: 500 },
      DUAL_SIDE_BY_SIDE,
      4,
      360,
      500
    )
    assert.equal(res.changed, true)
    assert.equal(res.x, 1468)
    assert.equal(res.y, 536)
    assert.equal(res.y + 500 <= 1040 - 4, true)
  })

  it('keeps speech bubble completely motionless when Manbo is already well inside Monitor 1', () => {
    const res = clampWindowToSingleDisplay(
      { x: 1468, y: 568, width: 440, height: 500 },
      DUAL_SIDE_BY_SIDE,
      4,
      360,
      360
    )
    assert.equal(res.changed, false)
    assert.equal(res.x, 1468)
    assert.equal(res.y, 568)
  })

  it('prevents popups from spilling upward across stacked dual-monitor seams', () => {
    const res = clampWindowToSingleDisplay(
      { x: 800, y: -120, width: 440, height: 500 },
      STACKED_MONITORS,
      4,
      360,
      408
    )
    assert.equal(res.changed, true)
    assert.equal(res.x, 800)
    assert.equal(res.y, 4)
  })
})
