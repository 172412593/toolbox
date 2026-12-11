import * as THREE from 'three'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import type {
  PetAnimState,
  PetDanceId,
  PetDroppedFileInfo,
  PetExpressionId,
  PetShaderMode
} from '@shared/types'
import { ManboAnimator } from './animations/manboAnimator'
import { loadManboDance } from './animations/manboDanceLoader'
import {
  createGenshinToonMaterial,
  createStandardPetMaterial,
  isFaceMaterialName,
  shouldSkipOutlineForMaterial
} from './shaders/genshinToon'

interface ManagedMesh {
  mesh: THREE.SkinnedMesh
  origMat: THREE.Material | THREE.Material[] | null
  diffuseMap: THREE.Texture | null
  toonMat: THREE.ShaderMaterial
  stdMat: THREE.MeshStandardMaterial
  outlineMesh: THREE.SkinnedMesh | null
}

export interface ManboEngineCallbacks {
  onLoaded?: () => void
  onError?: (err: string) => void
  onAnimStateChange?: (state: PetAnimState) => void
  onExpressionChange?: (expr: PetExpressionId) => void
}

export class ManboEngine {
  private canvas: HTMLCanvasElement
  private renderer: THREE.WebGLRenderer
  private scene: THREE.Scene
  private camera: THREE.PerspectiveCamera
  private animator = new ManboAnimator()
  private callbacks: ManboEngineCallbacks

  private modelRoot = new THREE.Group()
  private fbxGroup: THREE.Group | null = null
  private managedMeshes: ManagedMesh[] = []
  private headBone: THREE.Bone | null = null
  private wristLBone: THREE.Bone | null = null
  private wristRBone: THREE.Bone | null = null

  // 3D held file prop floated right between Manbo's cupped hands
  private heldFileGroup = new THREE.Group()
  private heldFileCardMesh: THREE.Mesh | null = null
  private heldFileCardTex: THREE.CanvasTexture | null = null
  private heldFileGlowMesh: THREE.Mesh | null = null
  private heldFileTargetVisible = false
  private heldFileScale = 0
  private heldFilePhase = 0
  private wristLPos = new THREE.Vector3()
  private wristRPos = new THREE.Vector3()

  private shaderMode: PetShaderMode = 'toon'
  private userScale = 1.0
  private headFollowsCursor = true
  private activeDanceId: PetDanceId = 'shakeit'

  private rafId: number | null = null
  private lastTimeMs = 0
  private disposed = false
  private loaded = false
  private lastReportedState: PetAnimState = 'idle'
  private lastReportedExpr: PetExpressionId = 'normal'

  // Subtle Y rotation (can gently tilt toward cursor or face forward)
  private baseYaw = 0
  private currentYaw = 0
  private targetYaw = 0

  // Reusable 3x3 pixel hit-test buffer (36 bytes, zero GC)
  private hitPixelBuf = new Uint8Array(3 * 3 * 4)
  private headProjVec = new THREE.Vector3()

  constructor(canvas: HTMLCanvasElement, callbacks: ManboEngineCallbacks = {}) {
    this.canvas = canvas
    this.callbacks = callbacks

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance'
    })
    this.renderer.setClearColor(0x000000, 0)
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.renderer.outputColorSpace = THREE.SRGBColorSpace

    this.scene = new THREE.Scene()

    // Balanced lighting for Standard PBR mode
    const hemiLight = new THREE.HemisphereLight(0xfff9f0, 0x8ea2c8, 1.55)
    hemiLight.position.set(0, 4, 0)
    this.scene.add(hemiLight)

    const keyLight = new THREE.DirectionalLight(0xfff6ea, 1.45)
    keyLight.position.set(2.2, 4.0, 2.8)
    this.scene.add(keyLight)

    const rimLight = new THREE.DirectionalLight(0xaac4ff, 0.7)
    rimLight.position.set(-2.5, 2.2, -2.0)
    this.scene.add(rimLight)

    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100)
    this.camera.position.set(0, 0.03, 1.71)
    this.camera.lookAt(0, 0, 0)

    this.scene.add(this.modelRoot)
    this.initHeldFileProp()
    this.resize()
  }

  private updateCameraFraming(w: number, h: number): void {
    // Keep pixels-per-world-unit identical to the legacy 500px / z=3.1 frustum (~221.6 px/unit)
    // regardless of how tightly the pet window hugs Manbo at any userScale (0.6..1.6).
    const cameraZ = Math.max(0.75, (h / 500) * 3.1)
    this.camera.aspect = w / h
    this.camera.position.set(0, 0.03 * this.userScale, cameraZ)
    this.camera.lookAt(0, 0, 0)
    this.camera.updateProjectionMatrix()
  }

  private initHeldFileProp(): void {
    this.heldFileGroup.visible = false
    this.heldFileGroup.renderOrder = 8

    // Soft warm amber aura halo behind the cradled file
    const glowCanvas = document.createElement('canvas')
    glowCanvas.width = 128
    glowCanvas.height = 128
    const gctx = glowCanvas.getContext('2d')
    if (gctx) {
      const grad = gctx.createRadialGradient(64, 64, 8, 64, 64, 62)
      grad.addColorStop(0, 'rgba(251, 191, 36, 0.55)')
      grad.addColorStop(0.55, 'rgba(251, 191, 36, 0.18)')
      grad.addColorStop(1, 'rgba(251, 191, 36, 0)')
      gctx.fillStyle = grad
      gctx.fillRect(0, 0, 128, 128)
    }
    const glowTex = new THREE.CanvasTexture(glowCanvas)
    glowTex.colorSpace = THREE.SRGBColorSpace
    const glowMat = new THREE.MeshBasicMaterial({
      map: glowTex,
      transparent: true,
      depthWrite: false
    })
    const glowMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.24), glowMat)
    glowMesh.position.z = -0.016
    this.heldFileGlowMesh = glowMesh
    this.heldFileGroup.add(glowMesh)

    // 3D rounded-look file card sized proportionally to Manbo's chibi hands
    const sideMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b })
    const faceMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true })
    const cardGeom = new THREE.BoxGeometry(0.12, 0.138, 0.014)
    const cardMesh = new THREE.Mesh(cardGeom, [sideMat, sideMat, sideMat, sideMat, faceMat, faceMat])
    this.heldFileCardMesh = cardMesh
    this.heldFileGroup.add(cardMesh)

    this.scene.add(this.heldFileGroup)
  }

  private buildHeldFileTexture(files: PetDroppedFileInfo[]): THREE.CanvasTexture {
    const canvas = document.createElement('canvas')
    canvas.width = 256
    canvas.height = 296
    const ctx = canvas.getContext('2d')!

    const primary = files[0]
    const extraCount = Math.max(0, files.length - 1)
    const ext = primary?.isDirectory
      ? 'DIR'
      : (primary?.ext || '').replace(/^\./, '').toUpperCase().slice(0, 5) || 'FILE'

    // Color-code header badge by file category
    let accent = '#f59e0b'
    let accentDark = '#b45309'
    if (primary?.isDirectory) {
      accent = '#f59e0b'
      accentDark = '#b45309'
    } else if (/^(PNG|JPG|JPEG|WEBP|GIF|BMP|SVG|ICO)$/i.test(ext)) {
      accent = '#10b981'
      accentDark = '#047857'
    } else if (/^(PDF|DOC|DOCX|PPT|XLS|XLSX)$/i.test(ext)) {
      accent = '#f43f5e'
      accentDark = '#be123c'
    } else if (/^(MP3|WAV|FLAC|OGG|M4A|MP4|MOV|MKV|WEBM)$/i.test(ext)) {
      accent = '#8b5cf6'
      accentDark = '#6d28d9'
    } else if (/^(JS|TS|TSX|PY|JSON|MD|TXT|YAML|YML|HTML|CSS|LOG|SQL|CSV)$/i.test(ext)) {
      accent = '#0ea5e9'
      accentDark = '#0369a1'
    }

    // Crisp rounded paper card with folded top-right dog-ear
    ctx.clearRect(0, 0, 256, 296)
    const pad = 10
    const fold = 44
    ctx.fillStyle = '#fffdf8'
    ctx.strokeStyle = '#331510'
    ctx.lineWidth = 7
    ctx.beginPath()
    ctx.moveTo(pad + 18, pad)
    ctx.lineTo(256 - pad - fold, pad)
    ctx.lineTo(256 - pad, pad + fold)
    ctx.lineTo(256 - pad, 296 - pad - 18)
    ctx.quadraticCurveTo(256 - pad, 296 - pad, 256 - pad - 18, 296 - pad)
    ctx.lineTo(pad + 18, 296 - pad)
    ctx.quadraticCurveTo(pad, 296 - pad, pad, 296 - pad - 18)
    ctx.lineTo(pad, pad + 18)
    ctx.quadraticCurveTo(pad, pad, pad + 18, pad)
    ctx.closePath()
    ctx.fill()
    ctx.stroke()

    // Dog-ear flap
    ctx.fillStyle = '#fde68a'
    ctx.beginPath()
    ctx.moveTo(256 - pad - fold, pad)
    ctx.lineTo(256 - pad - fold, pad + fold)
    ctx.lineTo(256 - pad, pad + fold)
    ctx.closePath()
    ctx.fill()
    ctx.stroke()

    // Decorative document lines
    ctx.fillStyle = '#e4e4e7'
    ctx.beginPath()
    ctx.roundRect(34, 48, 120, 12, 6)
    ctx.roundRect(34, 72, 160, 10, 5)
    ctx.roundRect(34, 212, 186, 10, 5)
    ctx.roundRect(34, 232, 130, 10, 5)
    ctx.fill()

    // Colored file-type ribbon badge
    const grad = ctx.createLinearGradient(28, 106, 228, 178)
    grad.addColorStop(0, accent)
    grad.addColorStop(1, accentDark)
    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.roundRect(26, 106, 204, 76, 18)
    ctx.fill()

    ctx.fillStyle = '#ffffff'
    ctx.font = '900 40px "Segoe UI", "Microsoft YaHei", sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(ext, 128, 146)

    // Short filename caption at bottom
    const rawName = primary?.name || 'File'
    const shortName = rawName.length > 13 ? `${rawName.slice(0, 11)}…` : rawName
    ctx.fillStyle = '#27272a'
    ctx.font = 'bold 20px "Microsoft YaHei", sans-serif'
    ctx.fillText(shortName, 128, 264)

    // Multi-file count pill badge in top-left if >1 file
    if (extraCount > 0) {
      ctx.fillStyle = '#ef4444'
      ctx.beginPath()
      ctx.roundRect(18, 18, 66, 36, 18)
      ctx.fill()
      ctx.fillStyle = '#ffffff'
      ctx.font = 'bold 22px sans-serif'
      ctx.fillText(`+${extraCount}`, 51, 37)
    }

    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.needsUpdate = true
    return tex
  }

  public setHeldFiles(files: PetDroppedFileInfo[]): void {
    if (!files || files.length === 0) {
      this.heldFileTargetVisible = false
      return
    }
    this.heldFileTargetVisible = true
    const nextTex = this.buildHeldFileTexture(files)
    if (this.heldFileCardTex) {
      this.heldFileCardTex.dispose()
    }
    this.heldFileCardTex = nextTex
    if (this.heldFileCardMesh) {
      const mats = this.heldFileCardMesh.material as THREE.MeshBasicMaterial[]
      if (mats[4]) {
        mats[4].map = nextTex
        mats[4].needsUpdate = true
      }
      if (mats[5]) {
        mats[5].map = nextTex
        mats[5].needsUpdate = true
      }
    }
  }

  public async init(initial?: {
    scale?: number
    shaderMode?: PetShaderMode
    defaultDance?: PetDanceId
    headFollowsCursor?: boolean
  }): Promise<void> {
    if (initial?.scale !== undefined) this.userScale = initial.scale
    if (initial?.shaderMode) this.shaderMode = initial.shaderMode
    if (initial?.defaultDance) this.activeDanceId = initial.defaultDance
    if (initial?.headFollowsCursor !== undefined) {
      this.headFollowsCursor = initial.headFollowsCursor
    }

    try {
      const loader = new FBXLoader()
      const fbx = await loader.loadAsync('./pet/model2.fbx')
      if (this.disposed) return

      this.setupModel(fbx)
      this.loaded = true

      // Preload default dance asynchronously without delaying first frame
      void this.loadDance(this.activeDanceId)

      this.startLoop()
      this.callbacks.onLoaded?.()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.callbacks.onError?.(msg)
    }
  }

  private setupModel(fbx: THREE.Group): void {
    this.fbxGroup = fbx
    fbx.updateMatrixWorld(true)

    const box = new THREE.Box3().setFromObject(fbx)
    const center = new THREE.Vector3()
    box.getCenter(center)

    // Center FBX at local origin and apply exact 0.01 normalization (matches manbo-pet)
    fbx.position.set(-center.x, -center.y, -center.z)
    this.modelRoot.add(fbx)
    this.applyScale()

    // Upgrade materials to Genshin Toon + optional Outline mesh sharing exact skeleton
    const skinnedMeshes: THREE.SkinnedMesh[] = []
    fbx.traverse((obj) => {
      if ((obj as THREE.SkinnedMesh).isSkinnedMesh) {
        skinnedMeshes.push(obj as THREE.SkinnedMesh)
      }
      if ((obj as THREE.Bone).isBone && obj.parent?.name !== obj.name) {
        if (obj.name === 'Head' && !this.headBone) this.headBone = obj as THREE.Bone
        else if (obj.name === 'Wrist_L' && !this.wristLBone) this.wristLBone = obj as THREE.Bone
        else if (obj.name === 'Wrist_R' && !this.wristRBone) this.wristRBone = obj as THREE.Bone
      }
    })

    for (const mesh of skinnedMeshes) {
      mesh.frustumCulled = false
      const origMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material
      const diffuseMap =
        origMat && 'map' in origMat && origMat.map ? (origMat.map as THREE.Texture) : null
      const matName = origMat?.name || mesh.name

      const isFace = isFaceMaterialName(matName) || isFaceMaterialName(mesh.name)
      const isFacialOverlay =
        shouldSkipOutlineForMaterial(matName) || shouldSkipOutlineForMaterial(mesh.name)
      const toonMat = createGenshinToonMaterial(diffuseMap, {
        isOutline: false,
        isFace,
        isFacialOverlay
      })
      toonMat.name = matName
      const stdMat = createStandardPetMaterial(diffuseMap, { isFacialOverlay })
      stdMat.name = matName
      mesh.userData.materialName = matName
      mesh.userData.toonMat = toonMat
      mesh.userData.stdMat = stdMat

      mesh.material = this.shaderMode === 'toon' ? toonMat : stdMat
      if (isFacialOverlay) {
        mesh.renderOrder = 2
      }

      let outlineMesh: THREE.SkinnedMesh | null = null
      if (!isFacialOverlay && mesh.parent && mesh.skeleton) {
        const outlineMat = createGenshinToonMaterial(diffuseMap, {
          isOutline: true,
          outlineWidth: 0.0038 * this.userScale
        })
        outlineMesh = new THREE.SkinnedMesh(mesh.geometry, outlineMat)
        outlineMesh.name = `${mesh.name}_outline`
        outlineMesh.frustumCulled = false
        outlineMesh.position.copy(mesh.position)
        outlineMesh.quaternion.copy(mesh.quaternion)
        outlineMesh.scale.copy(mesh.scale)
        outlineMesh.bind(mesh.skeleton, mesh.bindMatrix)
        outlineMesh.renderOrder = -1
        outlineMesh.visible = this.shaderMode === 'toon'
        mesh.parent.add(outlineMesh)
      }

      this.managedMeshes.push({
        mesh,
        origMat: mesh.material === origMat ? null : origMat,
        diffuseMap,
        toonMat,
        stdMat,
        outlineMesh
      })
    }

    this.animator.bindModel(fbx)
    this.animator.setState('idle', { loop: true })
  }

  private applyScale(): void {
    const s = 0.0074 * this.userScale
    this.modelRoot.scale.set(s, s, s)
    for (const item of this.managedMeshes) {
      if (item.outlineMesh) {
        const mat = item.outlineMesh.material as THREE.ShaderMaterial
        if (mat.uniforms?.uOutlineWidth) {
          mat.uniforms.uOutlineWidth.value = 0.0038 * this.userScale
        }
      }
    }
  }

  public setScale(scale: number): void {
    this.userScale = Math.max(0.6, Math.min(1.6, scale))
    this.applyScale()
    this.resize()
  }

  public setShaderMode(mode: PetShaderMode): void {
    if (this.shaderMode === mode) return
    this.shaderMode = mode
    for (const item of this.managedMeshes) {
      item.mesh.material = mode === 'toon' ? item.toonMat : item.stdMat
      if (item.outlineMesh) {
        item.outlineMesh.visible = mode === 'toon'
      }
    }
  }

  public setHeadFollowsCursor(enabled: boolean): void {
    this.headFollowsCursor = enabled
    if (!enabled) {
      this.animator.clearHeadLookTarget()
      this.targetYaw = this.baseYaw
    }
  }

  public updateCursor(relX: number, relY: number, winW: number, winH: number): void {
    if (!this.headFollowsCursor) return
    const headX = winW * 0.5
    const headY = winH * 0.52
    const dx = relX - headX
    const dy = relY - headY

    let yaw = Math.atan2(dx, 360)
    let pitch = Math.atan2(dy, 440)
    if (Math.abs(dx) < 12) yaw = 0
    if (Math.abs(dy) < 12) pitch = 0

    this.animator.setHeadLookTarget(yaw, pitch)
    // Gentle body turn cue toward cursor
    this.targetYaw = this.baseYaw + Math.max(-0.22, Math.min(0.22, yaw * 0.35))
  }

  public setAnimation(state: PetAnimState, options?: { loop?: boolean; duration?: number }): void {
    this.animator.setState(state, options)
    this.lastReportedState = state
    this.callbacks.onAnimStateChange?.(state)
  }

  public getAnimation(): PetAnimState {
    return this.animator.currentState
  }

  public setExpression(expr: PetExpressionId | null, durationSec = 9.0): void {
    this.animator.setExpression(expr, durationSec)
    const effective = this.animator.getExpression()
    this.lastReportedExpr = effective
    this.callbacks.onExpressionChange?.(effective)
  }

  public getExpression(): PetExpressionId {
    return this.animator.getExpression()
  }

  public async loadDance(danceId: PetDanceId): Promise<void> {
    this.activeDanceId = danceId
    try {
      const parsed = await loadManboDance(danceId)
      if (!this.disposed && this.activeDanceId === danceId) {
        this.animator.setExternalDance(parsed)
      }
    } catch {
      if (!this.disposed && this.activeDanceId === danceId) {
        this.animator.setExternalDance(null)
      }
    }
  }

  public forceBlink(): void {
    this.animator.forceBlink()
  }

  public resize(): void {
    const w = Math.max(1, this.canvas.clientWidth || window.innerWidth)
    const h = Math.max(1, this.canvas.clientHeight || window.innerHeight)
    this.updateCameraFraming(w, h)
    this.renderer.setSize(w, h, false)
  }

  /**
   * Pixel-accurate WebGL alpha hit-test: returns true ONLY when the cursor rests
   * directly over opaque rendered pixels of the 3D pet (3x3 pixel neighborhood).
   */
  public hitTestCanvasPixel(clientX: number, clientY: number): boolean {
    if (!this.loaded || this.disposed) return false
    const rect = this.canvas.getBoundingClientRect()
    if (
      clientX < rect.left ||
      clientX > rect.right ||
      clientY < rect.top ||
      clientY > rect.bottom
    ) {
      return false
    }

    const gl = this.renderer.getContext()
    const bufW = gl.drawingBufferWidth
    const bufH = gl.drawingBufferHeight
    if (bufW <= 0 || bufH <= 0) return false

    const scaleX = bufW / Math.max(1, rect.width)
    const scaleY = bufH / Math.max(1, rect.height)
    const cx = Math.floor((clientX - rect.left) * scaleX)
    const cy = Math.floor((rect.bottom - clientY) * scaleY)

    const rx = Math.max(0, Math.min(bufW - 3, cx - 1))
    const ry = Math.max(0, Math.min(bufH - 3, cy - 1))

    try {
      gl.readPixels(rx, ry, 3, 3, gl.RGBA, gl.UNSIGNED_BYTE, this.hitPixelBuf)
      for (let i = 3; i < this.hitPixelBuf.length; i += 4) {
        if (this.hitPixelBuf[i] > 16) {
          return true
        }
      }
    } catch {
      return false
    }
    return false
  }

  /** Projected screen-space anchor cleanly above Manbo's horse ears & hat for speech bubbles */
  public getHeadScreenAnchor(): { x: number; y: number } {
    const w = this.canvas.clientWidth || 440
    const h = this.canvas.clientHeight || 500
    if (!this.headBone) {
      return { x: w * 0.5, y: Math.max(96, h * 0.28) }
    }
    this.headBone.getWorldPosition(this.headProjVec)
    this.headProjVec.y += 0.48 * this.userScale
    this.headProjVec.project(this.camera)
    return {
      x: Math.max(138, Math.min(w - 138, (this.headProjVec.x * 0.5 + 0.5) * w)),
      y: Math.max(92, Math.min(h * 0.56, (-this.headProjVec.y * 0.5 + 0.5) * h))
    }
  }

  private startLoop(): void {
    this.lastTimeMs = performance.now()
    const tick = (nowMs: number) => {
      if (this.disposed) return
      this.rafId = requestAnimationFrame(tick)

      const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastTimeMs) / 1000))
      this.lastTimeMs = nowMs

      this.animator.update(dt, this.headFollowsCursor)

      if (this.animator.currentState !== this.lastReportedState) {
        this.lastReportedState = this.animator.currentState
        this.callbacks.onAnimStateChange?.(this.lastReportedState)
      }
      const curExpr = this.animator.getExpression()
      if (curExpr !== this.lastReportedExpr) {
        this.lastReportedExpr = curExpr
        this.callbacks.onExpressionChange?.(curExpr)
      }

      // Smoothly update body yaw & vertical offset
      const yawLerp = 1 - Math.exp(-dt * 6)
      this.currentYaw += (this.targetYaw - this.currentYaw) * yawLerp
      this.modelRoot.rotation.y = this.currentYaw

      const yOff = this.animator.getWholeBodyYOffset()
      this.modelRoot.position.y = -0.10 * this.userScale + yOff * 0.74 * this.userScale

      // Update 3D cradled file prop smoothly floating between Manbo's cupped hands
      this.updateHeldFileProp(dt)

      this.renderer.render(this.scene, this.camera)
    }
    this.rafId = requestAnimationFrame(tick)
  }

  private updateHeldFileProp(dt: number): void {
    const goal = this.heldFileTargetVisible ? 1 : 0
    const speed = this.heldFileTargetVisible ? 11 : 14
    this.heldFileScale += (goal - this.heldFileScale) * (1 - Math.exp(-dt * speed))
    if (this.heldFileScale < 0.015 && !this.heldFileTargetVisible) {
      this.heldFileGroup.visible = false
      return
    }
    this.heldFileGroup.visible = true
    this.heldFilePhase += dt

    this.modelRoot.updateMatrixWorld(true)
    if (this.wristLBone && this.wristRBone) {
      this.wristLBone.getWorldPosition(this.wristLPos)
      this.wristRBone.getWorldPosition(this.wristRPos)
      this.heldFileGroup.position
        .copy(this.wristLPos)
        .add(this.wristRPos)
        .multiplyScalar(0.5)
      // Center right between her cupped hands at waist/chest level so her face stays 100% visible
      this.heldFileGroup.position.y += 0.006 * this.userScale + Math.sin(this.heldFilePhase * 3.0) * 0.008
      this.heldFileGroup.position.z += 0.068 * this.userScale
    } else {
      this.heldFileGroup.position.set(0, -0.35, 0.25)
    }

    const s = this.heldFileScale * this.userScale
    this.heldFileGroup.scale.set(s, s, s)
    this.heldFileGroup.rotation.set(
      -0.12,
      this.currentYaw * 0.7 + Math.sin(this.heldFilePhase * 1.9) * 0.12,
      Math.sin(this.heldFilePhase * 1.5) * 0.055
    )
    if (this.heldFileGlowMesh) {
      const pulse = 0.94 + Math.sin(this.heldFilePhase * 3.8) * 0.08
      this.heldFileGlowMesh.scale.set(pulse, pulse, 1)
    }
  }

  public dispose(): void {
    this.disposed = true
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    if (this.heldFileCardTex) {
      this.heldFileCardTex.dispose()
      this.heldFileCardTex = null
    }
    if (this.heldFileCardMesh) {
      this.heldFileCardMesh.geometry.dispose()
      const mats = this.heldFileCardMesh.material as THREE.Material[]
      for (const m of mats) m.dispose()
    }
    if (this.heldFileGlowMesh) {
      this.heldFileGlowMesh.geometry.dispose()
      ;(this.heldFileGlowMesh.material as THREE.MeshBasicMaterial).map?.dispose()
      ;(this.heldFileGlowMesh.material as THREE.Material).dispose()
    }
    this.animator.dispose()
    const disposedTextures = new Set<THREE.Texture>()
    const disposedMaterials = new Set<THREE.Material>()
    const disposedGeometries = new Set<THREE.BufferGeometry>()
    for (const item of this.managedMeshes) {
      if (item.diffuseMap && !disposedTextures.has(item.diffuseMap)) {
        disposedTextures.add(item.diffuseMap)
        item.diffuseMap.dispose()
      }
      if (item.origMat) {
        const origList = Array.isArray(item.origMat) ? item.origMat : [item.origMat]
        for (const m of origList) {
          if (m && !disposedMaterials.has(m)) {
            disposedMaterials.add(m)
            m.dispose()
          }
        }
      }
      item.toonMat.dispose()
      item.stdMat.dispose()
      if (item.outlineMesh) {
        ;(item.outlineMesh.material as THREE.Material).dispose()
      }
      if (!disposedGeometries.has(item.mesh.geometry)) {
        disposedGeometries.add(item.mesh.geometry)
        item.mesh.geometry.dispose()
      }
    }
    this.managedMeshes = []
    this.fbxGroup = null
    this.headBone = null
    this.wristLBone = null
    this.wristRBone = null
    this.renderer.dispose()
  }
}
