import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  classifyHumanoidBoneRole,
  computeNormalizedModelTransform,
  computeProceduralFallbackMotion,
  matchAnimationClipForState,
  matchIdleRoutineClip,
  parsePetBlinkMaterialName,
  parsePetExpressionMaterialName,
  PET_TARGET_WORLD_HEIGHT,
  resolveGlbAutoExpression,
  resolveMorphTargetWeight
} from '../src/renderer/src/pet/models/glbModelAdapter.ts'
import { PetModelDriverRegistry } from '../src/renderer/src/pet/models/modelDriverFactory.ts'

describe('glbModelAdapter', () => {
  it('normalizes meter-scale, centimeter-scale, wide, and degenerate bounding boxes', () => {
    // 1.7m tall humanoid standing on y=0..1.7
    const meterFit = computeNormalizedModelTransform(
      { x: 0.6, y: 1.7, z: 0.4 },
      { x: 0, y: 0.85, z: 0 }
    )
    assert.ok(Math.abs(meterFit.scale * 1.7 - PET_TARGET_WORLD_HEIGHT) < 1e-4)
    assert.deepEqual(meterFit.localOffset, { x: 0, y: -0.85, z: 0 })

    // 170cm tall FBX-derived GLB scales down by 100x to identical world height
    const cmFit = computeNormalizedModelTransform(
      { x: 60, y: 170, z: 40 },
      { x: 10, y: 85, z: -5 }
    )
    assert.ok(Math.abs(cmFit.scale * 170 - PET_TARGET_WORLD_HEIGHT) < 1e-4)
    assert.deepEqual(cmFit.localOffset, { x: -10, y: -85, z: 5 })

    // Extra-wide model (e.g., lying pet or car) respects maxWidth cap
    const wideFit = computeNormalizedModelTransform(
      { x: 4.0, y: 0.8, z: 1.0 },
      { x: 0, y: 0.4, z: 0 },
      1.05,
      0.95
    )
    assert.ok(wideFit.scale * 4.0 <= 0.95 + 1e-4)

    // Degenerate zero-size bounding box stays finite and positive
    const emptyFit = computeNormalizedModelTransform(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 }
    )
    assert.equal(emptyFit.scale, 1)
  })

  it('matches embedded GLB animation clips by semantic PetAnimState with idle fallback and idle routine variants', () => {
    const clips = ['Armature|Walk_Cycle', 'Armature|Idle_Breathing', 'Samba_Dance', 'Wave_Hello']
    assert.equal(matchAnimationClipForState(clips, 'idle'), 1)
    assert.equal(matchAnimationClipForState(clips, 'walk'), 0)
    assert.equal(matchAnimationClipForState(clips, 'dance'), 2)
    assert.equal(matchAnimationClipForState(clips, 'wave'), 3)
    // Unmatched state falls back to idle clip (index 1)
    assert.equal(matchAnimationClipForState(clips, 'sleep'), 1)

    // Prefers exact `idle` over `idle_happy` even if `idle_happy` appears earlier alphabetically
    const richClips = ['dance', 'idle_happy', 'idle_look', 'idle_stretch', 'idle_sway', 'idle']
    assert.equal(matchAnimationClipForState(richClips, 'idle'), 5)
    assert.equal(matchIdleRoutineClip(richClips, 'breathe'), 5)
    assert.equal(matchIdleRoutineClip(richClips, 'happy_bounce'), 1)
    assert.equal(matchIdleRoutineClip(richClips, 'look_around'), 2)
    assert.equal(matchIdleRoutineClip(richClips, 'stretch'), 3)
    assert.equal(matchIdleRoutineClip(richClips, 'sway_hum'), 4)
    assert.equal(matchIdleRoutineClip(richClips, 'playful_tilt'), -1)

    // When no idle keyword exists, falls back to first clip
    assert.equal(matchAnimationClipForState(['Take 001', 'ActionB'], 'idle'), 0)
    assert.equal(matchAnimationClipForState([], 'idle'), -1)
  })

  it('classifies humanoid head and hand/wrist bones across conventions without false positives', () => {
    assert.equal(classifyHumanoidBoneRole('Head'), 'head')
    assert.equal(classifyHumanoidBoneRole('head.x'), 'head')
    assert.equal(classifyHumanoidBoneRole('headx'), 'head')
    assert.equal(classifyHumanoidBoneRole('neck.x'), 'neck')
    assert.equal(classifyHumanoidBoneRole('neckx'), 'neck')
    assert.equal(classifyHumanoidBoneRole('mixamorig:Neck'), 'neck')
    assert.equal(classifyHumanoidBoneRole('mixamorigHead'), 'head')
    assert.equal(classifyHumanoidBoneRole('mixamorig:Head'), 'head')
    assert.equal(classifyHumanoidBoneRole('J_Bip_C_Head'), 'head')
    assert.equal(classifyHumanoidBoneRole('Bip001 Head'), 'head')

    assert.equal(classifyHumanoidBoneRole('Wrist_L'), 'wristL')
    assert.equal(classifyHumanoidBoneRole('mixamorig:LeftHand'), 'wristL')
    assert.equal(classifyHumanoidBoneRole('hand.L'), 'wristL')
    assert.equal(classifyHumanoidBoneRole('handl'), 'wristL')
    assert.equal(classifyHumanoidBoneRole('RightHand'), 'wristR')
    assert.equal(classifyHumanoidBoneRole('Wrist_R'), 'wristR')
    assert.equal(classifyHumanoidBoneRole('handr'), 'wristR')
    assert.equal(classifyHumanoidBoneRole('Bip001 R Hand'), 'wristR')

    // Avoid false positives on accessories / endpoints / fingers
    assert.equal(classifyHumanoidBoneRole('Head_end'), null)
    assert.equal(classifyHumanoidBoneRole('Headband_01'), null)
    assert.equal(classifyHumanoidBoneRole('Headphone_L'), null)
    assert.equal(classifyHumanoidBoneRole('LeftHandThumb1'), null)
    assert.equal(classifyHumanoidBoneRole('Handle_01'), null)
  })

  it('produces finite, state-distinct procedural fallback motion for unrigged static GLB models', () => {
    const idleA = computeProceduralFallbackMotion('idle', 0.5)
    const jumpPeak = computeProceduralFallbackMotion('jump', 0.35)
    const danceA = computeProceduralFallbackMotion('dance', 0.4)
    const talkA = computeProceduralFallbackMotion('talking', 0.25)

    for (const m of [idleA, jumpPeak, danceA, talkA]) {
      assert.ok(Number.isFinite(m.yOffset))
      assert.ok(Number.isFinite(m.scaleY) && m.scaleY > 0.8 && m.scaleY < 1.2)
      assert.ok(Number.isFinite(m.scaleXZ) && m.scaleXZ > 0.8 && m.scaleXZ < 1.2)
      assert.ok(Number.isFinite(m.rotX) && Number.isFinite(m.rotY) && Number.isFinite(m.rotZ))
    }
    assert.ok(jumpPeak.yOffset > idleA.yOffset)
    assert.notEqual(danceA.rotZ, 0)
  })

  it('parses embedded PetExpr_* & PetExpr_blink materials and resolves Manbo-parity auto expressions', () => {
    assert.equal(parsePetExpressionMaterialName('PetExpr_happy'), 'happy')
    assert.equal(parsePetExpressionMaterialName('PetExpr_starry'), 'starry')
    assert.equal(parsePetExpressionMaterialName('expr_sleepy'), 'sleepy')
    assert.equal(parsePetExpressionMaterialName('PetExpr_blink'), null)
    assert.equal(parsePetBlinkMaterialName('PetExpr_blink'), true)
    assert.equal(parsePetBlinkMaterialName('expr_blink'), true)
    assert.equal(parsePetBlinkMaterialName('PetExpr_sleepy'), false)
    assert.equal(parsePetExpressionMaterialName('Dafeiyu_Face_Body'), null)
    assert.equal(parsePetExpressionMaterialName('PetExpr_unknown'), null)

    assert.equal(resolveGlbAutoExpression('idle', 'breathe', 1, 6, 1), 'normal')
    assert.equal(resolveGlbAutoExpression('idle', 'sway_hum', 1, 6, 1), 'smile')
    assert.equal(resolveGlbAutoExpression('idle', 'look_around', 1, 6, 1), 'thinking')
    assert.equal(resolveGlbAutoExpression('idle', 'stretch', 2.5, 5, 2.5), 'shy')
    assert.equal(resolveGlbAutoExpression('idle', 'playful_tilt', 1, 5, 1), 'smug')
    assert.equal(resolveGlbAutoExpression('idle', 'happy_bounce', 1, 4, 1), 'starry')
    assert.equal(resolveGlbAutoExpression('dance', 'breathe', 0, 5, 0.5), 'happy')
    assert.equal(resolveGlbAutoExpression('dance', 'breathe', 0, 5, 2.5), 'starry')
    assert.equal(resolveGlbAutoExpression('dance', 'breathe', 0, 5, 4.8), 'smile')

    assert.equal(resolveMorphTargetWeight('blink', 'normal', 1.0), 1.0)
    assert.equal(resolveMorphTargetWeight('happy', 'happy', 0), 1.0)
    assert.ok(resolveMorphTargetWeight('mouth_o', 'surprised', 0) > 0.5)
    assert.equal(resolveMorphTargetWeight('blink', 'sleepy', 0), 1.0)
    assert.equal(resolveMorphTargetWeight('happy', 'normal', 0), 0)
  })
})

describe('PetModelDriverRegistry (Factory / Strategy Registry)', () => {
  it('dispatches model descriptors to registered strategy loaders and rejects unknown kinds', async () => {
    const registry = new PetModelDriverRegistry<string, { id: string }>()
    registry.register('builtin-manbo', async (_desc, ctx) => `manbo:${ctx.id}`)
    registry.register('custom-glb', async (desc, ctx) => {
      assert.equal(desc.kind, 'custom-glb')
      return `glb:${desc.id}:${ctx.id}`
    })

    assert.equal(registry.has('builtin-manbo'), true)
    assert.equal(registry.has('custom-glb'), true)

    const builtIn = await registry.create({ kind: 'builtin-manbo' }, { id: 'ctx1' })
    assert.equal(builtIn, 'manbo:ctx1')

    const custom = await registry.create(
      { kind: 'custom-glb', id: 'glb_abc', url: 'toolbox-media://local?path=/tmp/a.glb' },
      { id: 'ctx2' }
    )
    assert.equal(custom, 'glb:glb_abc:ctx2')

    const emptyRegistry = new PetModelDriverRegistry<string, { id: string }>()
    await assert.rejects(
      () => emptyRegistry.create({ kind: 'custom-glb', id: 'x', url: 'u' }, { id: 'c' }),
      /未注册模型驱动策略/
    )
  })
})
