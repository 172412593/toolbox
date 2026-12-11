import type { PetAnimState, PetExpressionId } from '../../../../shared/types'

export interface Vec3Like {
  x: number
  y: number
  z: number
}

export interface NormalizedModelTransform {
  scale: number
  localOffset: Vec3Like
}

export interface ProceduralMotionFrame {
  yOffset: number
  scaleY: number
  scaleXZ: number
  rotX: number
  rotY: number
  rotZ: number
}

export type HumanoidBoneRole = 'head' | 'neck' | 'wristL' | 'wristR'

export type GlbIdleRoutineId =
  | 'breathe'
  | 'sway_hum'
  | 'look_around'
  | 'stretch'
  | 'playful_tilt'
  | 'happy_bounce'

export interface GlbIdleRoutineSpec {
  id: GlbIdleRoutineId
  minDuration: number
  maxDuration: number
  weight: number
}

export const GLB_IDLE_ROUTINES: readonly GlbIdleRoutineSpec[] = [
  { id: 'breathe', minDuration: 5.5, maxDuration: 8.5, weight: 3.2 },
  { id: 'sway_hum', minDuration: 4.8, maxDuration: 7.4, weight: 1.9 },
  { id: 'look_around', minDuration: 4.6, maxDuration: 6.8, weight: 1.8 },
  { id: 'stretch', minDuration: 4.0, maxDuration: 5.4, weight: 1.4 },
  { id: 'playful_tilt', minDuration: 4.2, maxDuration: 6.0, weight: 1.4 },
  { id: 'happy_bounce', minDuration: 3.6, maxDuration: 5.2, weight: 1.3 }
]

/**
 * Standard world-space height & width cap so imported GLB models match built-in Manbo
 * framing inside the tight 240x276 pet viewport without clipping feet, hair, or dancing arms.
 */
export const PET_TARGET_WORLD_HEIGHT = 0.84
export const PET_TARGET_MAX_WIDTH = 0.74

/**
 * Computes uniform scale and centering offset for any bounding box regardless of
 * authoring unit (meters / centimeters / millimeters), clamping extra-wide models so
 * they stay comfortably inside the tight desktop pet viewport.
 */
export function computeNormalizedModelTransform(
  boundsSize: Vec3Like,
  boundsCenter: Vec3Like,
  targetHeight: number = PET_TARGET_WORLD_HEIGHT,
  maxWidth: number = PET_TARGET_MAX_WIDTH
): NormalizedModelTransform {
  const sx = Number.isFinite(boundsSize.x) ? Math.max(0, boundsSize.x) : 0
  const sy = Number.isFinite(boundsSize.y) ? Math.max(0, boundsSize.y) : 0
  const sz = Number.isFinite(boundsSize.z) ? Math.max(0, boundsSize.z) : 0

  const cx = Number.isFinite(boundsCenter.x) ? boundsCenter.x : 0
  const cy = Number.isFinite(boundsCenter.y) ? boundsCenter.y : 0
  const cz = Number.isFinite(boundsCenter.z) ? boundsCenter.z : 0

  const neg = (v: number): number => (v === 0 ? 0 : -v)

  const maxDim = Math.max(sx, sy, sz)
  if (maxDim < 1e-5) {
    return {
      scale: 1,
      localOffset: { x: neg(cx), y: neg(cy), z: neg(cz) }
    }
  }

  let scale = sy > 1e-5 ? targetHeight / sy : targetHeight / maxDim
  const horiz = Math.max(sx, sz)
  if (horiz > 1e-5 && horiz * scale > maxWidth) {
    scale = maxWidth / horiz
  }

  if (!Number.isFinite(scale) || scale <= 0) {
    scale = 1
  }

  return {
    scale,
    localOffset: { x: neg(cx), y: neg(cy), z: neg(cz) }
  }
}

const STATE_CLIP_KEYWORDS: Record<PetAnimState, readonly RegExp[]> = {
  idle: [/^idle$/i, /(?:^|[|/:._-])idle$/i, /idle/i, /stand/i, /breath/i, /wait/i, /rest/i, /default/i],
  walk: [/walk/i, /stroll/i, /step/i],
  run: [/run/i, /sprint/i, /jog/i, /dash/i],
  jump: [/jump/i, /hop/i, /leap/i, /bounce/i],
  wave: [/wave/i, /hello/i, /greet/i, /\bhi\b/i, /cheer/i],
  sit: [/sit/i, /crouch/i, /kneel/i],
  dance: [/dance/i, /groove/i, /samba/i, /hiphop/i, /mmd/i, /party/i, /twist/i],
  victory: [/victory/i, /win/i, /celebrat/i, /cheer/i, /happy/i, /yes/i],
  hurt: [/hurt/i, /hit/i, /damage/i, /shock/i, /flinch/i, /stun/i],
  sleep: [/sleep/i, /nap/i, /doze/i, /lie/i, /tired/i],
  thinking: [/think/i, /ponder/i, /look/i, /curious/i],
  talking: [/talk/i, /speak/i, /chat/i, /explain/i],
  hold_file: [/hold/i, /carry/i, /present/i, /offer/i]
}

const IDLE_ROUTINE_CLIP_KEYWORDS: Record<GlbIdleRoutineId, readonly RegExp[]> = {
  breathe: [/^idle$/i, /(?:^|[|/:._-])idle$/i, /idle.*breath/i],
  sway_hum: [/idle[_-]?sway/i, /idle[_-]?hum/i, /sway/i],
  look_around: [/idle[_-]?look/i, /look[_-]?around/i],
  stretch: [/idle[_-]?stretch/i, /stretch/i],
  playful_tilt: [/idle[_-]?tilt/i, /idle[_-]?groom/i],
  happy_bounce: [/idle[_-]?happy/i, /idle[_-]?bounce/i, /tiptoe/i]
}

function findMatchingIndex(clipNames: readonly string[], patterns: readonly RegExp[]): number {
  for (const re of patterns) {
    const idx = clipNames.findIndex((name) => re.test(name))
    if (idx !== -1) return idx
  }
  return -1
}

/**
 * Selects the best embedded animation clip index for a semantic PetAnimState.
 * Falls back to an idle-matching clip, then clip 0, or -1 if no animations exist.
 */
export function matchAnimationClipForState(
  clipNames: readonly string[],
  state: PetAnimState
): number {
  if (!clipNames || clipNames.length === 0) return -1

  const direct = findMatchingIndex(clipNames, STATE_CLIP_KEYWORDS[state] ?? [])
  if (direct !== -1) return direct

  if (state !== 'idle') {
    const idleFallback = findMatchingIndex(clipNames, STATE_CLIP_KEYWORDS.idle)
    if (idleFallback !== -1) return idleFallback
  }

  return 0
}

/**
 * Finds an embedded idle-variation animation clip (e.g. `idle_sway`, `idle_look`,
 * `idle_stretch`, `idle_happy`) if present, otherwise returns -1 so the caller can
 * keep the base `idle` clip with gentle procedural accents.
 */
export function matchIdleRoutineClip(
  clipNames: readonly string[],
  routine: GlbIdleRoutineId
): number {
  if (!clipNames || clipNames.length === 0) return -1
  return findMatchingIndex(clipNames, IDLE_ROUTINE_CLIP_KEYWORDS[routine] ?? [])
}

/**
 * Resolves automatic semantic facial expressions matching built-in Manbo's expressiveness
 * across multi-routine idle variations, dances, and one-shot actions.
 */
export function resolveGlbAutoExpression(
  state: PetAnimState,
  idleRoutine: GlbIdleRoutineId,
  idleRoutineTime: number,
  idleRoutineDuration: number,
  stateTime: number
): PetExpressionId {
  switch (state) {
    case 'idle': {
      switch (idleRoutine) {
        case 'breathe':
          return 'normal'
        case 'sway_hum':
          return 'smile'
        case 'look_around':
          return 'thinking'
        case 'stretch': {
          const u = idleRoutineTime / Math.max(0.5, idleRoutineDuration)
          return u > 0.24 && u < 0.72 ? 'shy' : 'smile'
        }
        case 'playful_tilt':
          return 'smug'
        case 'happy_bounce':
          return 'starry'
      }
      return 'normal'
    }
    case 'wave':
      return 'happy'
    case 'victory':
      return Math.floor(stateTime * 1.1) % 2 === 0 ? 'starry' : 'happy'
    case 'jump':
      return 'happy'
    case 'sit':
      return 'smile'
    case 'sleep':
      return 'sleepy'
    case 'thinking':
      return 'thinking'
    case 'talking':
      return 'normal'
    case 'hold_file':
      return stateTime < 2.2 ? 'starry' : 'smile'
    case 'hurt':
      return stateTime < 0.45 ? 'surprised' : 'cry'
    case 'run':
      return 'happy'
    case 'walk':
      return 'normal'
    case 'dance': {
      const phase = Math.floor(stateTime / 2.2) % 3
      if (phase === 0) return 'happy'
      if (phase === 1) return 'starry'
      return 'smile'
    }
  }
}

const EXCLUDED_BONE_RE =
  /(?:_end$|\bend$|headband|headphone|forehead|handle|thumb|index|middle|ring|pinky|finger|tip|nub|ik|target|pole)/i

/**
 * Recognizes standard humanoid Head and Left/Right Hand (Wrist) bones across
 * Manbo, Mixamo, VRM, Unity Humanoid, Blender, and Biped naming conventions.
 */
export function classifyHumanoidBoneRole(boneName: string): HumanoidBoneRole | null {
  const raw = String(boneName || '').trim()
  if (!raw || EXCLUDED_BONE_RE.test(raw)) return null

  const normalized = raw
    .replace(/^mixamorig[:_]?/i, '')
    .replace(/^j_bip_[clr]_/i, '')
    .replace(/^bip0*\d+\s*/i, '')
    .trim()

  const lower = normalized.toLowerCase()

  if (
    lower === 'head' ||
    lower === 'headx' ||
    /(?:^|[\s_.:-])headx?(?:$|[\s_.:-])/.test(lower)
  ) {
    return 'head'
  }

  if (
    lower === 'neck' ||
    lower === 'neckx' ||
    /(?:^|[\s_.:-])neckx?(?:$|[\s_.:-])/.test(lower)
  ) {
    return 'neck'
  }

  const isWristOrHand =
    lower === 'wrist_l' ||
    lower === 'wrist_r' ||
    /(?:wrist|hand)/.test(lower)

  if (!isWristOrHand) return null

  const isLeft =
    /(?:^|[\s_.:-])(?:l|left)(?:$|[\s_.:-])/.test(lower) ||
    /^left(?:hand|wrist)/.test(lower) ||
    /(?:hand|wrist)[._-]?l$/.test(lower) ||
    /^l[\s_.:-]+(?:hand|wrist)/.test(lower) ||
    /j_bip_l_/i.test(raw)

  const isRight =
    /(?:^|[\s_.:-])(?:r|right)(?:$|[\s_.:-])/.test(lower) ||
    /^right(?:hand|wrist)/.test(lower) ||
    /(?:hand|wrist)[._-]?r$/.test(lower) ||
    /^r[\s_.:-]+(?:hand|wrist)/.test(lower) ||
    /j_bip_r_/i.test(raw)

  if (isLeft && !isRight) return 'wristL'
  if (isRight && !isLeft) return 'wristR'
  return null
}

/**
 * Procedural whole-body motion curves used for unrigged/static GLB models (or states
 * without dedicated embedded clips) so every uploaded character feels responsive and alive.
 */
export function computeProceduralFallbackMotion(
  state: PetAnimState,
  timeSec: number
): ProceduralMotionFrame {
  const t = Number.isFinite(timeSec) ? Math.max(0, timeSec) : 0

  switch (state) {
    case 'jump': {
      const phase = Math.min(1, t / 0.75)
      const arc = Math.sin(phase * Math.PI)
      const squash = phase < 0.15 ? -0.07 : phase > 0.85 ? -0.05 : 0.05 * arc
      return {
        yOffset: arc * 0.22,
        scaleY: 1 + squash,
        scaleXZ: 1 - squash * 0.6,
        rotX: -0.06 * arc,
        rotY: 0,
        rotZ: Math.sin(phase * Math.PI * 2) * 0.04
      }
    }
    case 'dance': {
      const beat = t * 5.2
      const bounce = Math.abs(Math.sin(beat))
      return {
        yOffset: bounce * 0.09,
        scaleY: 1 + (bounce - 0.5) * 0.07,
        scaleXZ: 1 - (bounce - 0.5) * 0.045,
        rotX: Math.sin(beat * 0.5) * 0.06,
        rotY: Math.sin(beat * 0.5) * 0.26,
        rotZ: Math.sin(beat) * 0.12
      }
    }
    case 'wave': {
      const w = t * 7.0
      return {
        yOffset: Math.abs(Math.sin(w * 0.5)) * 0.04,
        scaleY: 1 + Math.sin(w * 0.5) * 0.025,
        scaleXZ: 1 - Math.sin(w * 0.5) * 0.015,
        rotX: -0.04,
        rotY: Math.sin(w * 0.5) * 0.12,
        rotZ: Math.sin(w) * 0.09
      }
    }
    case 'victory': {
      const v = t * 6.0
      const hop = Math.abs(Math.sin(v))
      return {
        yOffset: hop * 0.13,
        scaleY: 1 + hop * 0.05,
        scaleXZ: 1 - hop * 0.03,
        rotX: -0.05 * hop,
        rotY: Math.sin(v * 0.5) * 0.22,
        rotZ: Math.sin(v) * 0.07
      }
    }
    case 'hurt': {
      const decay = Math.exp(-t * 3.5)
      return {
        yOffset: -0.03 * decay,
        scaleY: 1 - 0.08 * decay,
        scaleXZ: 1 + 0.07 * decay,
        rotX: -0.14 * decay,
        rotY: Math.sin(t * 28) * 0.16 * decay,
        rotZ: Math.sin(t * 24) * 0.14 * decay
      }
    }
    case 'sleep': {
      const breath = Math.sin(t * 1.4)
      return {
        yOffset: -0.04 + breath * 0.008,
        scaleY: 0.96 + breath * 0.022,
        scaleXZ: 1.03 - breath * 0.014,
        rotX: 0.1,
        rotY: 0,
        rotZ: 0.08 + breath * 0.015
      }
    }
    case 'sit': {
      const breath = Math.sin(t * 2.0)
      return {
        yOffset: -0.08 + breath * 0.008,
        scaleY: 0.94 + breath * 0.015,
        scaleXZ: 1.03 - breath * 0.01,
        rotX: 0.04,
        rotY: Math.sin(t * 0.8) * 0.04,
        rotZ: 0
      }
    }
    case 'thinking': {
      return {
        yOffset: Math.sin(t * 2.1) * 0.015,
        scaleY: 1 + Math.sin(t * 2.1) * 0.012,
        scaleXZ: 1 - Math.sin(t * 2.1) * 0.008,
        rotX: 0.04 + Math.sin(t * 1.3) * 0.02,
        rotY: Math.sin(t * 0.9) * 0.1,
        rotZ: 0.09 + Math.sin(t * 1.4) * 0.025
      }
    }
    case 'talking': {
      const pulse = Math.abs(Math.sin(t * 6.5))
      return {
        yOffset: pulse * 0.028,
        scaleY: 1 + (pulse - 0.3) * 0.032,
        scaleXZ: 1 - (pulse - 0.3) * 0.02,
        rotX: -0.03 + Math.sin(t * 6.5) * 0.04,
        rotY: Math.sin(t * 2.3) * 0.07,
        rotZ: Math.sin(t * 3.1) * 0.035
      }
    }
    case 'walk':
    case 'run': {
      const freq = state === 'run' ? 9.5 : 5.8
      const stride = Math.sin(t * freq)
      return {
        yOffset: Math.abs(stride) * (state === 'run' ? 0.07 : 0.04),
        scaleY: 1 + Math.abs(stride) * 0.025,
        scaleXZ: 1 - Math.abs(stride) * 0.015,
        rotX: state === 'run' ? 0.1 : 0.05,
        rotY: stride * 0.08,
        rotZ: stride * 0.06
      }
    }
    case 'hold_file': {
      const breath = Math.sin(t * 2.4)
      return {
        yOffset: 0.01 + breath * 0.012,
        scaleY: 1 + breath * 0.015,
        scaleXZ: 1 - breath * 0.01,
        rotX: 0.04,
        rotY: Math.sin(t * 1.2) * 0.04,
        rotZ: 0
      }
    }
    case 'idle':
    default: {
      const breath = Math.sin(t * 2.2)
      return {
        yOffset: breath * 0.018,
        scaleY: 1 + breath * 0.018,
        scaleXZ: 1 - breath * 0.012,
        rotX: Math.sin(t * 1.1) * 0.018,
        rotY: Math.sin(t * 0.75) * 0.055,
        rotZ: Math.sin(t * 1.05) * 0.022
      }
    }
  }
}

const VALID_PET_EXPRESSIONS = new Set<PetExpressionId>([
  'normal',
  'smile',
  'happy',
  'starry',
  'shy',
  'surprised',
  'sleepy',
  'thinking',
  'smug',
  'sad',
  'cry',
  'dizzy',
  'deadpan'
])

/**
 * Recognizes embedded ToolBox expression carrier materials (`PetExpr_<id>` or `expr_<id>`)
 * attached to an invisible `__PetExpressions__` helper mesh inside a `.glb`.
 */
export function parsePetExpressionMaterialName(materialName: string): PetExpressionId | null {
  const m = String(materialName || '')
    .trim()
    .match(/^(?:petexpr|pet_expr|expr)[_-]([a-z]+)/i)
  if (!m) return null
  const id = m[1].toLowerCase() as PetExpressionId
  return VALID_PET_EXPRESSIONS.has(id) ? id : null
}

/**
 * Recognizes a dedicated neutral closed-eye blink carrier material (`PetExpr_blink` / `expr_blink`)
 * so natural blinking closes only the eyes without flashing a smiling or sleepy mouth.
 */
export function parsePetBlinkMaterialName(materialName: string): boolean {
  return /^(?:petexpr|pet_expr|expr)[_-]blink$/i.test(String(materialName || '').trim())
}

/**
 * Maps a ToolBox semantic expression (or active blink) onto standard VRM / ARKit / Blender
 * glTF morph target names so arbitrary blendshape-rigged `.glb` models animate expressions too.
 */
export function resolveMorphTargetWeight(
  targetName: string,
  expr: PetExpressionId,
  blinkAmount: number
): number {
  const n = String(targetName || '').trim().toLowerCase()
  if (!n) return 0

  if (blinkAmount > 0.01 && (n === 'blink' || /^eye_?blink|^blink[_-]?[lr]?$/.test(n))) {
    return Math.min(1, blinkAmount)
  }

  switch (expr) {
    case 'happy':
      if (/^(happy|joy|fun|eye_?smile|smile_?eye)/.test(n)) return 1
      if (/^(aa|mouth_?a|mouth_?smile)/.test(n)) return 0.65
      return 0
    case 'smile':
      if (/^(smile|happy|joy|mouth_?smile)/.test(n)) return 0.7
      return 0
    case 'shy':
      if (/^(shy|blush|happy|joy|eye_?smile)/.test(n)) return 0.85
      return 0
    case 'starry':
      if (/^(star|sparkle|happy|joy|aa|mouth_?a)/.test(n)) return 0.75
      return 0
    case 'surprised':
      if (/^(surprised|surprise|shock|oh|oo|mouth_?o)/.test(n)) return 0.9
      return 0
    case 'sleepy':
      if (/^(blink|sleep|closed|eye_?close)/.test(n)) return 1
      return 0
    case 'smug':
      if (/^(wink|blink_?r|wink_?r|smug|smirk)/.test(n)) return 0.9
      if (/^(mouth_?smile|smile)/.test(n)) return 0.6
      return 0
    case 'sad':
      if (/^(sad|sorrow|trouble|down)/.test(n)) return 0.75
      return 0
    case 'cry':
      if (/^(cry|tear|sad|sorrow|oh|mouth_?o)/.test(n)) return 0.9
      return 0
    case 'thinking':
      if (/^(think|hmm|puzzled|uu|mouth_?u)/.test(n)) return 0.65
      return 0
    case 'dizzy':
      if (/^(dizzy|oh|mouth_?o)/.test(n)) return 0.8
      return 0
    case 'deadpan':
      if (/^(deadpan|flat|neutral|half_?blink)/.test(n)) return 0.55
      return 0
    case 'normal':
    default:
      return 0
  }
}
