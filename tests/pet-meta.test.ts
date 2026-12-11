import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  BUILTIN_PET_MODEL_KEY,
  BUILTIN_PET_NAME,
  buildDefaultPetSystemPrompt,
  buildPetWelcomeMessage,
  DEFAULT_MANBO_SYSTEM_PROMPT,
  normalizePetPersonasMap,
  PET_SHADER_OPTIONS,
  resolveActivePetIdentity,
  VALID_PET_SHADERS
} from '../src/shared/pet-meta.ts'
import type { PetCustomModelEntry } from '../src/shared/types.ts'

const SAMPLE_MODELS: PetCustomModelEntry[] = [
  {
    id: 'model-dafeiyu',
    name: '大肥鱼',
    fileName: 'dafeiyu-whale-maid.glb',
    filePath: '/tmp/dafeiyu.glb',
    sizeBytes: 1024,
    sha256: 'abc',
    addedAt: '2026-12-11T00:00:00Z'
  },
  {
    id: 'model-fox',
    name: '小狐狸',
    fileName: 'fox.glb',
    filePath: '/tmp/fox.glb',
    sizeBytes: 2048,
    sha256: 'def',
    addedAt: '2026-12-11T00:00:00Z'
  }
]

describe('pet-meta shader presets & active persona auto-follow', () => {
  it('exposes 6 unique curated shader modes with valid swatches', () => {
    assert.equal(PET_SHADER_OPTIONS.length, 6)
    assert.equal(VALID_PET_SHADERS.size, 6)
    for (const opt of PET_SHADER_OPTIONS) {
      assert.ok(opt.label.length > 0)
      assert.ok(opt.shortLabel.length > 0)
      assert.equal(opt.swatch.length, 2)
    }
    assert.equal(VALID_PET_SHADERS.has('toon'), true)
    assert.equal(VALID_PET_SHADERS.has('anime-soft'), true)
    assert.equal(VALID_PET_SHADERS.has('sunset-glow'), true)
    assert.equal(VALID_PET_SHADERS.has('porcelain'), true)
    assert.equal(VALID_PET_SHADERS.has('cyber-holo'), true)
    assert.equal(VALID_PET_SHADERS.has('standard'), true)
  })

  it('defaults to Manbo for built-in pet and auto-follows custom pet name on switch', () => {
    const builtin = resolveActivePetIdentity(
      { activeModelId: null, aiSystemPrompt: DEFAULT_MANBO_SYSTEM_PROMPT, petPersonas: {} },
      SAMPLE_MODELS
    )
    assert.equal(builtin.modelKey, BUILTIN_PET_MODEL_KEY)
    assert.equal(builtin.displayName, BUILTIN_PET_NAME)
    assert.equal(builtin.systemPrompt, DEFAULT_MANBO_SYSTEM_PROMPT)
    assert.equal(builtin.isCustomName, false)
    assert.equal(builtin.isCustomPrompt, false)

    const dafeiyu = resolveActivePetIdentity(
      {
        activeModelId: 'model-dafeiyu',
        aiSystemPrompt: DEFAULT_MANBO_SYSTEM_PROMPT,
        petPersonas: {}
      },
      SAMPLE_MODELS
    )
    assert.equal(dafeiyu.modelKey, 'model-dafeiyu')
    assert.equal(dafeiyu.modelName, '大肥鱼')
    assert.equal(dafeiyu.displayName, '大肥鱼')
    assert.ok(dafeiyu.systemPrompt.includes('你是大肥鱼'))
    assert.ok(!dafeiyu.systemPrompt.includes('曼波'))
    assert.ok(buildPetWelcomeMessage(dafeiyu.displayName).includes('我是大肥鱼'))
  })

  it('keeps per-pet custom name and custom prompt isolated across model switches', () => {
    const personas = normalizePetPersonasMap({
      [BUILTIN_PET_MODEL_KEY]: {
        customSystemPrompt: '你是元气赛马娘曼波，每次回复结尾加「哒哟」。'
      },
      'model-dafeiyu': {
        customName: '鲸鱼女仆'
      }
    })

    const builtin = resolveActivePetIdentity(
      { activeModelId: null, aiSystemPrompt: '', petPersonas: personas },
      SAMPLE_MODELS
    )
    assert.equal(builtin.displayName, '曼波')
    assert.equal(builtin.isCustomPrompt, true)
    assert.ok(builtin.systemPrompt.includes('哒哟'))

    const dafeiyu = resolveActivePetIdentity(
      { activeModelId: 'model-dafeiyu', aiSystemPrompt: '', petPersonas: personas },
      SAMPLE_MODELS
    )
    assert.equal(dafeiyu.modelName, '大肥鱼')
    assert.equal(dafeiyu.displayName, '鲸鱼女仆')
    assert.equal(dafeiyu.isCustomName, true)
    assert.equal(dafeiyu.isCustomPrompt, false)
    assert.equal(dafeiyu.systemPrompt, buildDefaultPetSystemPrompt('鲸鱼女仆', false))

    const fox = resolveActivePetIdentity(
      { activeModelId: 'model-fox', aiSystemPrompt: '', petPersonas: personas },
      SAMPLE_MODELS
    )
    assert.equal(fox.displayName, '小狐狸')
    assert.ok(fox.systemPrompt.includes('你是小狐狸'))
    assert.equal(fox.isCustomName, false)
    assert.equal(fox.isCustomPrompt, false)
  })
})
