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
    mouth: [0, 4],
    brow: [0, 0],
    allowBlink: true
  },
  smile: {
    id: 'smile',
    label: '温柔微笑',
    emoji: '☺️',
    eye: [1, 0],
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
    mouth: [0, 2],
    brow: [3, 0],
    allowBlink: true
  },
  smug: {
    id: 'smug',
    label: '得意调皮',
    emoji: '😏',
    eye: [3, 0],
    mouth: [2, 1],
    brow: [3, 1],
    allowBlink: true
  },
  sad: {
    id: 'sad',
    label: '委屈含泪',
    emoji: '🥺',
    eye: [3, 3],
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
  private pendingEyeMeshes: THREE.SkinnedMesh[] = []
  private enhancedApplied = false
  private enhancedEyeTexture: THREE.CanvasTexture | null = null

  public bindModel(root: THREE.Object3D): void {
    this.eyeTargets = []
    this.mouthTargets = []
    this.browTargets = []
    this.pendingEyeMeshes = []
    this.enhancedApplied = false
    this.appliedEyeKey = ''
    this.appliedMouthKey = ''
    this.appliedBrowKey = ''
    if (this.enhancedEyeTexture) {
      this.enhancedEyeTexture.dispose()
      this.enhancedEyeTexture = null
    }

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
        this.pendingEyeMeshes.push(mesh)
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

    this.tryApplyEnhancedEyeAtlas()

    // Immediately upgrade FBX default half-droopy eye + stuck-open mouth to bright 'normal' smile!
    this.applyCells(PET_EXPRESSIONS.normal.eye, PET_EXPRESSIONS.normal.mouth, PET_EXPRESSIONS.normal.brow)
  }

  /**
   * Wait until FBXLoader's embedded eye PNG finishes async decoding, then clone it onto a
   * 1024x1024 canvas to paint crisp anime tears onto `cry` (3,2) & `sad` (3,3) and blush onto `shy` (3,1).
   */
  private tryApplyEnhancedEyeAtlas(): void {
    if (this.enhancedApplied || this.pendingEyeMeshes.length === 0) return
    if (typeof document === 'undefined') return

    const eyeMeshes = this.pendingEyeMeshes
    const first = eyeMeshes[0]
    const toonMat = first.userData?.toonMat as THREE.ShaderMaterial | undefined
    const stdMat = first.userData?.stdMat as THREE.MeshStandardMaterial | undefined
    const activeMat = Array.isArray(first.material) ? first.material[0] : first.material
    const srcTex: THREE.Texture | null =
      (toonMat?.uniforms?.uMap?.value as THREE.Texture | null) ??
      stdMat?.map ??
      (activeMat && 'map' in activeMat ? (activeMat.map as THREE.Texture | null) : null)

    if (!srcTex) return
    const img = srcTex.image as HTMLImageElement | HTMLCanvasElement | ImageBitmap | undefined
    if (!img) return

    const w =
      'naturalWidth' in img && img.naturalWidth
        ? img.naturalWidth
        : 'width' in img && img.width
          ? img.width
          : 0
    const h =
      'naturalHeight' in img && img.naturalHeight
        ? img.naturalHeight
        : 'height' in img && img.height
          ? img.height
          : 0
    if (w < 64 || h < 64) return
    if (img instanceof HTMLImageElement && !img.complete) return

    this.enhancedApplied = true
    const buildEnhanced = () => {

      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) return

      // Draw untouched official atlas first
      ctx.drawImage(img as CanvasImageSource, 0, 0, w, h)

      const cw = w / 4 // 256
      const ch = h / 8 // 128

      // --- 1. CRY cell (col=3, row=2): repaint cleanly at natural eye height (y=0.50) with anime waterfall tears ---
      const cryX = 3 * cw
      const cryY = 2 * ch
      // Sample exact skin tone from top-left corner of cell (3,2) so we can cleanly replace the high-mounted T T
      const skinSample = ctx.getImageData(Math.round(cryX + 4), Math.round(cryY + 4), 1, 1).data
      ctx.fillStyle = `rgb(${skinSample[0]}, ${skinSample[1]}, ${skinSample[2]})`
      ctx.fillRect(cryX, cryY, cw, ch)

      const drawWaterfallEye = (cx: number, side: -1 | 1) => {
        ctx.save()
        // Soft tear-flushed pink tint under natural eye level
        const blushGrad = ctx.createRadialGradient(cx, cryY + ch * 0.66, 2, cx, cryY + ch * 0.66, cw * 0.19)
        blushGrad.addColorStop(0, 'rgba(255, 132, 152, 0.36)')
        blushGrad.addColorStop(1, 'rgba(255, 132, 152, 0)')
        ctx.fillStyle = blushGrad
        ctx.fillRect(cx - cw * 0.2, cryY + ch * 0.48, cw * 0.4, ch * 0.44)

        // Bright translucent cyan-blue waterfall tear stream pouring down from natural lower lid (y=0.53 -> 0.96)
        const tearGrad = ctx.createLinearGradient(cx, cryY + ch * 0.52, cx, cryY + ch * 0.97)
        tearGrad.addColorStop(0, 'rgba(92, 208, 255, 0.96)')
        tearGrad.addColorStop(0.55, 'rgba(130, 224, 255, 0.90)')
        tearGrad.addColorStop(1, 'rgba(175, 238, 255, 0.64)')
        ctx.fillStyle = tearGrad
        ctx.beginPath()
        ctx.moveTo(cx - cw * 0.125, cryY + ch * 0.53)
        ctx.lineTo(cx + cw * 0.125, cryY + ch * 0.53)
        ctx.bezierCurveTo(
          cx + cw * 0.145,
          cryY + ch * 0.72,
          cx + cw * 0.135,
          cryY + ch * 0.89,
          cx + cw * 0.105,
          cryY + ch * 0.955
        )
        ctx.quadraticCurveTo(cx, cryY + ch * 0.99, cx - cw * 0.105, cryY + ch * 0.955)
        ctx.bezierCurveTo(
          cx - cw * 0.135,
          cryY + ch * 0.89,
          cx - cw * 0.145,
          cryY + ch * 0.72,
          cx - cw * 0.125,
          cryY + ch * 0.53
        )
        ctx.closePath()
        ctx.fill()

        ctx.strokeStyle = 'rgba(56, 152, 232, 0.85)'
        ctx.lineWidth = Math.max(1.5, w * 0.0022)
        ctx.stroke()

        // Glossy white anime highlight streaks inside tear waterfall
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.90)'
        ctx.lineCap = 'round'
        ctx.lineWidth = Math.max(2, w * 0.003)
        ctx.beginPath()
        ctx.moveTo(cx - cw * 0.055, cryY + ch * 0.60)
        ctx.lineTo(cx - cw * 0.055, cryY + ch * 0.84)
        ctx.moveTo(cx + cw * 0.05, cryY + ch * 0.64)
        ctx.lineTo(cx + cw * 0.05, cryY + ch * 0.90)
        ctx.stroke()

        // Cute flying teardrop beads beside cheeks
        const drawDrop = (dx: number, dy: number, r: number) => {
          ctx.fillStyle = 'rgba(116, 218, 255, 0.95)'
          ctx.strokeStyle = 'rgba(56, 152, 232, 0.85)'
          ctx.lineWidth = 1.4
          ctx.beginPath()
          ctx.arc(dx, dy, r, 0, Math.PI * 2)
          ctx.fill()
          ctx.stroke()
          ctx.fillStyle = '#ffffff'
          ctx.beginPath()
          ctx.arc(dx - r * 0.28, dy - r * 0.28, r * 0.34, 0, Math.PI * 2)
          ctx.fill()
        }
        drawDrop(cx - cw * 0.165, cryY + ch * 0.68, cw * 0.025)
        drawDrop(cx + cw * 0.165, cryY + ch * 0.72, cw * 0.022)

        // Sad squeezed-shut anime crying eyelid curve right at natural eye height (y=0.50..0.56)
        // Tilted gently upward toward inner nose bridge (classic adorable anime crying expression!)
        ctx.strokeStyle = '#331510'
        ctx.lineWidth = Math.max(5, ch * 0.082)
        ctx.lineCap = 'round'
        ctx.beginPath()
        const outerX = cx + side * cw * 0.155
        const innerX = cx - side * cw * 0.145
        ctx.moveTo(outerX, cryY + ch * 0.56)
        ctx.quadraticCurveTo(cx, cryY + ch * 0.49, innerX, cryY + ch * 0.48)
        ctx.stroke()

        // Delicate upper eyelid crease matching Uma Musume style right above
        ctx.strokeStyle = 'rgba(165, 95, 82, 0.7)'
        ctx.lineWidth = Math.max(1.5, ch * 0.022)
        ctx.beginPath()
        ctx.moveTo(outerX - side * cw * 0.02, cryY + ch * 0.41)
        ctx.quadraticCurveTo(cx, cryY + ch * 0.36, innerX + side * cw * 0.02, cryY + ch * 0.35)
        ctx.stroke()

        ctx.restore()
      }
      drawWaterfallEye(cryX + cw * 0.265, -1)
      drawWaterfallEye(cryX + cw * 0.735, 1)

      // --- 2. SAD cell (empty slot col=3, row=3): big pleading eyes (1,1) + glossy anime tear pools ---
      const sadX = 3 * cw
      const sadY = 3 * ch
      // Copy official pleading eyes from (col=1, row=1) into empty slot (3,3)
      ctx.drawImage(img as CanvasImageSource, 1 * cw, 1 * ch, cw, ch, sadX, sadY, cw, ch)
      const drawTearPool = (cx: number, sign: number) => {
        ctx.save()
        // Glistening aqua-blue tear crescent pooling at bottom rim of each eye
        const poolGrad = ctx.createLinearGradient(cx, sadY + ch * 0.62, cx, sadY + ch * 0.86)
        poolGrad.addColorStop(0, 'rgba(135, 226, 255, 0.88)')
        poolGrad.addColorStop(1, 'rgba(84, 192, 255, 0.94)')
        ctx.fillStyle = poolGrad
        ctx.beginPath()
        ctx.ellipse(cx, sadY + ch * 0.75, cw * 0.145, ch * 0.105, 0, 0, Math.PI * 2)
        ctx.fill()

        ctx.strokeStyle = 'rgba(56, 152, 232, 0.75)'
        ctx.lineWidth = 1.4
        ctx.stroke()

        // Sparkling anime tear highlight + small droplet at outer corner
        ctx.fillStyle = 'rgba(255, 255, 255, 0.95)'
        ctx.beginPath()
        ctx.ellipse(cx - sign * cw * 0.04, sadY + ch * 0.72, cw * 0.045, ch * 0.032, 0, 0, Math.PI * 2)
        ctx.fill()

        ctx.fillStyle = 'rgba(116, 218, 255, 0.95)'
        ctx.beginPath()
        ctx.arc(cx + sign * cw * 0.135, sadY + ch * 0.84, cw * 0.028, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = '#ffffff'
        ctx.beginPath()
        ctx.arc(cx + sign * cw * 0.128, sadY + ch * 0.825, cw * 0.011, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }
      drawTearPool(sadX + cw * 0.255, -1)
      drawTearPool(sadX + cw * 0.745, 1)

      // --- 3. SHY cell (col=3, row=1): add cute rosy anime blush glow & /// lines under > < ---
      const shyX = 3 * cw
      const shyY = 1 * ch
      const drawShyBlush = (cx: number) => {
        ctx.save()
        const g = ctx.createRadialGradient(cx, shyY + ch * 0.78, 2, cx, shyY + ch * 0.78, cw * 0.16)
        g.addColorStop(0, 'rgba(255, 122, 148, 0.55)')
        g.addColorStop(1, 'rgba(255, 122, 148, 0)')
        ctx.fillStyle = g
        ctx.fillRect(cx - cw * 0.18, shyY + ch * 0.60, cw * 0.36, ch * 0.36)

        ctx.strokeStyle = 'rgba(244, 102, 134, 0.72)'
        ctx.lineWidth = Math.max(1.8, w * 0.0024)
        ctx.lineCap = 'round'
        for (let k = -1; k <= 1; k++) {
          const bx = cx + k * cw * 0.045
          ctx.beginPath()
          ctx.moveTo(bx + cw * 0.015, shyY + ch * 0.72)
          ctx.lineTo(bx - cw * 0.015, shyY + ch * 0.86)
          ctx.stroke()
        }
        ctx.restore()
      }
      drawShyBlush(shyX + cw * 0.24)
      drawShyBlush(shyX + cw * 0.76)

      const tex = new THREE.CanvasTexture(canvas)
      tex.colorSpace = THREE.SRGBColorSpace
      tex.flipY = srcTex.flipY
      tex.wrapS = srcTex.wrapS
      tex.wrapT = srcTex.wrapT
      tex.needsUpdate = true
      this.enhancedEyeTexture = tex

      for (const m of eyeMeshes) {
        const tm = m.userData?.toonMat as THREE.ShaderMaterial | undefined
        const sm = m.userData?.stdMat as THREE.MeshStandardMaterial | undefined
        if (tm?.uniforms?.uMap) {
          tm.uniforms.uMap.value = tex
          tm.uniforms.uLinearMap.value = true
          tm.needsUpdate = true
        }
        if (sm) {
          sm.map = tex
          sm.needsUpdate = true
        }
      }
    }

    buildEnhanced()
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
    if (!this.enhancedApplied) {
      this.tryApplyEnhancedEyeAtlas()
    }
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

  public dispose(): void {
    if (this.enhancedEyeTexture) {
      this.enhancedEyeTexture.dispose()
      this.enhancedEyeTexture = null
    }
    this.eyeTargets = []
    this.mouthTargets = []
    this.browTargets = []
    this.pendingEyeMeshes = []
    this.enhancedApplied = false
    this.appliedEyeKey = ''
    this.appliedMouthKey = ''
    this.appliedBrowKey = ''
  }
}
