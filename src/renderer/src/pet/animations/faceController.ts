import * as THREE from 'three'
import type { PetExpressionId } from '@shared/types'

export interface ExpressionMeta {
  id: PetExpressionId
  label: string
  emoji: string
  /** Eye cell in tex_6 (4 cols x 8 rows, origin top-left) */
  eye: [number, number]
  /** Mouth cell in tex_1 (4 cols x 8 rows, origin top-left) */
  mouth: [number, number]
  /** Eyebrow cell in tex_3 (4 cols x 4 rows, origin top-left; row 3 = hidden) */
  brow: [number, number]
  /** Whether automatic blinking should run on this expression */
  allowBlink: boolean
}

export const PET_EXPRESSIONS: Record<PetExpressionId, ExpressionMeta> = {
  normal: {
    id: 'normal',
    label: '元气自然',
    emoji: '😊',
    eye: [0, 0],
    mouth: [1, 0],
    brow: [0, 0],
    allowBlink: true
  },
  smile: {
    id: 'smile',
    label: '温柔微笑',
    emoji: '☺️',
    eye: [3, 0],
    mouth: [3, 3],
    brow: [1, 0],
    allowBlink: true
  },
  happy: {
    id: 'happy',
    label: '开心大笑',
    emoji: '😄',
    eye: [1, 2],
    mouth: [2, 0],
    brow: [1, 1],
    allowBlink: false
  },
  starry: {
    id: 'starry',
    label: '星星眼',
    emoji: '🤩',
    eye: [1, 3],
    mouth: [1, 2],
    brow: [1, 1],
    allowBlink: false
  },
  shy: {
    id: 'shy',
    label: '害羞紧闭',
    emoji: '😆',
    eye: [3, 1],
    mouth: [3, 3],
    brow: [2, 0],
    allowBlink: false
  },
  surprised: {
    id: 'surprised',
    label: '惊讶呆住',
    emoji: '😮',
    eye: [0, 3],
    mouth: [1, 1],
    brow: [2, 1],
    allowBlink: false
  },
  sleepy: {
    id: 'sleepy',
    label: '困倦安睡',
    emoji: '😴',
    eye: [0, 2],
    mouth: [1, 3],
    brow: [0, 2],
    allowBlink: false
  },
  thinking: {
    id: 'thinking',
    label: '思考好奇',
    emoji: '🤔',
    eye: [2, 0],
    mouth: [2, 2],
    brow: [3, 0],
    allowBlink: true
  },
  smug: {
    id: 'smug',
    label: '得意调皮',
    emoji: '😏',
    eye: [2, 1],
    mouth: [0, 1],
    brow: [3, 1],
    allowBlink: true
  },
  sad: {
    id: 'sad',
    label: '委屈难过',
    emoji: '🥺',
    eye: [1, 1],
    mouth: [3, 0],
    brow: [2, 0],
    allowBlink: true
  },
  cry: {
    id: 'cry',
    label: '委屈哭哭',
    emoji: '😭',
    eye: [3, 2],
    mouth: [3, 2],
    brow: [2, 0],
    allowBlink: false
  },
  dizzy: {
    id: 'dizzy',
    label: '晕乎乎',
    emoji: '😵',
    eye: [2, 3],
    mouth: [3, 2],
    brow: [2, 1],
    allowBlink: false
  },
  deadpan: {
    id: 'deadpan',
    label: '无语盯',
    emoji: '😑',
    eye: [2, 2],
    mouth: [0, 0],
    brow: [0, 1],
    allowBlink: false
  }
}

export const PET_EXPRESSION_LIST: ExpressionMeta[] = Object.values(PET_EXPRESSIONS)

/** Official closed-eye and half-lid frames inside tex_6 (4x8) for authentic anime blinking */
const BLINK_HALF_EYE: [number, number] = [3, 0]
const BLINK_CLOSED_EYE: [number, number] = [0, 2]

/** Expressive lip-sync mouth frames inside tex_1 (4x8) cycled while talking */
const TALK_MOUTH_FRAMES: [number, number][] = [
  [1, 0], // closed gentle smile
  [0, 4], // half-open sweet
  [2, 0], // open happy D
  [1, 3], // soft oval 'o'
  [1, 2], // open rounded
  [0, 4]  // half-open sweet
]

interface UvPatchTarget {
  uvAttr: THREE.BufferAttribute
  baseUv: Float32Array
  /** Specific vertex indices to shift (e.g. only the 216 front mouth verts, preserving 516 skin-border verts!) */
  indices: Uint32Array
  baseCol: number
  baseRow: number
  cellW: number
  cellH: number
  curCol: number
  curRow: number
}

/**
 * Drives Manbo's 100% official Uma Musume embedded expression atlases (eyes, mouth, eyebrows)
 * via zero-allocation UV patching, plus authentic frame-based blinking and talking lip-sync.
 */
export class ManboFaceController {
  private eyeTargets: UvPatchTarget[] = []
  private mouthTargets: UvPatchTarget[] = []
  private browTargets: UvPatchTarget[] = []

  private autoExpression: PetExpressionId = 'normal'
  private overrideExpression: PetExpressionId | null = null
  private overrideRemainingSec = 0

  private talkPhase = 0
  private appliedEyeKey = ''
  private appliedMouthKey = ''
  private appliedBrowKey = ''

  public bindModel(root: THREE.Object3D): void {
    this.eyeTargets = []
    this.mouthTargets = []
    this.browTargets = []
    this.appliedEyeKey = ''
    this.appliedMouthKey = ''
    this.appliedBrowKey = ''

    root.traverse((obj) => {
      if (!(obj as THREE.SkinnedMesh).isSkinnedMesh) return
      const mesh = obj as THREE.SkinnedMesh
      // Skip generated outline meshes
      if (mesh.name.endsWith('_outline')) return

      const origMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material
      const taggedName = typeof mesh.userData?.materialName === 'string' ? mesh.userData.materialName : ''
      const key = `${taggedName} ${origMat?.name || ''} ${mesh.name}`.toLowerCase()
      const uvAttr = mesh.geometry.getAttribute('uv') as THREE.BufferAttribute | undefined
      if (!uvAttr) return

      const count = uvAttr.count
      const baseUv = new Float32Array(count * 2)
      for (let i = 0; i < count; i++) {
        baseUv[i * 2] = uvAttr.getX(i)
        baseUv[i * 2 + 1] = uvAttr.getY(i)
      }

      if (key.includes('eye')) {
        const indices = new Uint32Array(count)
        for (let i = 0; i < count; i++) indices[i] = i
        this.eyeTargets.push({
          uvAttr,
          baseUv,
          indices,
          baseCol: 3,
          baseRow: 0,
          cellW: 0.25,
          cellH: 0.125,
          curCol: 3,
          curRow: 0
        })
      } else if (key.includes('mouth')) {
        // Only shift the 216 foreground mouth vertices originally in cell (col=1, row=4),
        // keeping the 516 surrounding skin-border vertices anchored in blank skin cell (0,7)!
        const active: number[] = []
        for (let i = 0; i < count; i++) {
          const u = baseUv[i * 2]
          const v = baseUv[i * 2 + 1]
          if (u >= 0.24 && v >= 0.34) {
            active.push(i)
          }
        }
        this.mouthTargets.push({
          uvAttr,
          baseUv,
          indices: Uint32Array.from(active),
          baseCol: 1,
          baseRow: 4,
          cellW: 0.25,
          cellH: 0.125,
          curCol: 1,
          curRow: 4
        })
      } else if (key.includes('mayu')) {
        const indices = new Uint32Array(count)
        for (let i = 0; i < count; i++) indices[i] = i
        this.browTargets.push({
          uvAttr,
          baseUv,
          indices,
          baseCol: 0,
          baseRow: 3,
          cellW: 0.25,
          cellH: 0.25,
          curCol: 0,
          curRow: 3
        })
      }
    })

    // Immediately upgrade FBX default half-droopy eye + stuck-open mouth to bright 'normal' smile!
    this.applyCells(PET_EXPRESSIONS.normal.eye, PET_EXPRESSIONS.normal.mouth, PET_EXPRESSIONS.normal.brow)
  }

  public setAutoExpression(expr: PetExpressionId): void {
    this.autoExpression = expr
  }

  /**
   * Override expression (e.g. from AI tool_call or manual menu pick).
   * Pass durationSec = 0 to hold until cleared or overridden again.
   */
  public setOverrideExpression(expr: PetExpressionId | null, durationSec = 8.0): void {
    this.overrideExpression = expr
    this.overrideRemainingSec = expr ? durationSec : 0
  }

  public getEffectiveExpression(): PetExpressionId {
    return this.overrideExpression ?? this.autoExpression
  }

  public update(dt: number, eyeOpenness: number, isTalking: boolean): void {
    if (this.overrideExpression && this.overrideRemainingSec > 0) {
      this.overrideRemainingSec -= dt
      if (this.overrideRemainingSec <= 0) {
        this.overrideExpression = null
        this.overrideRemainingSec = 0
      }
    }

    const exprId = this.getEffectiveExpression()
    const meta = PET_EXPRESSIONS[exprId] ?? PET_EXPRESSIONS.normal

    // Authentic frame-based anime blink on open-eyed expressions!
    let eyeCell = meta.eye
    if (meta.allowBlink && eyeOpenness < 0.85) {
      eyeCell = eyeOpenness < 0.42 ? BLINK_CLOSED_EYE : BLINK_HALF_EYE
    }

    // Live rhythmic lip-sync when talking (unless expression has iconic comic mouth like dizzy/cry/deadpan)
    let mouthCell = meta.mouth
    if (isTalking && exprId !== 'sleepy' && exprId !== 'dizzy' && exprId !== 'deadpan') {
      this.talkPhase += dt * 7.8
      const idx = Math.floor(this.talkPhase) % TALK_MOUTH_FRAMES.length
      mouthCell = TALK_MOUTH_FRAMES[idx]
    } else {
      this.talkPhase = 0
    }

    this.applyCells(eyeCell, mouthCell, meta.brow)
  }

  private applyCells(
    eye: [number, number],
    mouth: [number, number],
    brow: [number, number]
  ): void {
    const eyeKey = `${eye[0]},${eye[1]}`
    if (eyeKey !== this.appliedEyeKey) {
      this.appliedEyeKey = eyeKey
      for (const t of this.eyeTargets) this.patchTarget(t, eye[0], eye[1])
    }

    const mouthKey = `${mouth[0]},${mouth[1]}`
    if (mouthKey !== this.appliedMouthKey) {
      this.appliedMouthKey = mouthKey
      for (const t of this.mouthTargets) this.patchTarget(t, mouth[0], mouth[1])
    }

    const browKey = `${brow[0]},${brow[1]}`
    if (browKey !== this.appliedBrowKey) {
      this.appliedBrowKey = browKey
      for (const t of this.browTargets) this.patchTarget(t, brow[0], brow[1])
    }
  }

  private patchTarget(t: UvPatchTarget, col: number, rowFromTop: number): void {
    if (t.curCol === col && t.curRow === rowFromTop) return
    t.curCol = col
    t.curRow = rowFromTop

    // V=1 is top of PNG (flipY=true), so moving DOWN in rowFromTop decreases V
    const du = (col - t.baseCol) * t.cellW
    const dv = (t.baseRow - rowFromTop) * t.cellH

    const { uvAttr, baseUv, indices } = t
    for (let i = 0; i < indices.length; i++) {
      const vIdx = indices[i]
      uvAttr.setXY(vIdx, baseUv[vIdx * 2] + du, baseUv[vIdx * 2 + 1] + dv)
    }
    uvAttr.needsUpdate = true
  }
}
