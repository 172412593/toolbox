import * as THREE from 'three'
import type {
  PetAnimState,
  PetDanceId,
  PetDroppedFileInfo,
  PetExpressionId,
  PetShaderMode
} from '@shared/types'
import {
  createPetModelDriverRegistry,
  type PetDriverInitOptions,
  type PetModelDescriptor,
  type PetModelDriver,
  type PetModelDriverRegistry
} from './models'

export interface ManboEngineCallbacks {
  onLoaded?: () => void
  onError?: (err: string) => void
  onModelFallback?: (reason: string) => void
  onAnimStateChange?: (state: PetAnimState) => void
  onExpressionChange?: (expr: PetExpressionId) => void
}

function getDescriptorKey(desc: PetModelDescriptor): string {
  return desc.kind === 'builtin-manbo' ? 'builtin-manbo' : `custom-glb:${desc.id}`
}

/**
 * Facade & WebGL Scene Host for the 3D Desktop Pet.
 * Delegates all character-specific loading, shading, rigging, and animation to a
 * pluggable `PetModelDriver` Strategy created via `PetModelDriverRegistry`, while
 * managing the shared renderer, camera, lighting, held-file 3D prop, hit-testing,
 * and race-safe atomic model hot-swapping.
 */
export class ManboEngine {
  private canvas: HTMLCanvasElement
  private renderer: THREE.WebGLRenderer
  private scene: THREE.Scene
  private camera: THREE.PerspectiveCamera
  private callbacks: ManboEngineCallbacks
  private readonly driverRegistry: PetModelDriverRegistry<PetModelDriver, PetDriverInitOptions>

  private readonly modelAnchor = new THREE.Group()
  private activeDriver: PetModelDriver | null = null
  private activeModelKey = ''
  private loadEpoch = 0

  // 3D held file prop floated right between the pet's hands (or in front of chest)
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
  private customModelYawDeg = 0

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

  constructor(
    canvas: HTMLCanvasElement,
    callbacks: ManboEngineCallbacks = {},
    driverRegistry: PetModelDriverRegistry<
      PetModelDriver,
      PetDriverInitOptions
    > = createPetModelDriverRegistry()
  ) {
    this.canvas = canvas
    this.callbacks = callbacks
    this.driverRegistry = driverRegistry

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

    // Balanced lighting for Standard PBR & custom GLB models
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

    this.scene.add(this.modelAnchor)
    this.initHeldFileProp()
    this.resize()
  }

  private updateCameraFraming(w: number, h: number): void {
    // Keep pixels-per-world-unit identical to the legacy 500px / z=3.1 frustum (~221.6 px/unit)
    // regardless of how tightly the pet window hugs the character at any userScale (0.6..1.6).
    const cameraZ = Math.max(0.75, (h / 500) * 3.1)
    this.camera.aspect = w / h
    this.camera.position.set(0, 0.03 * this.userScale, cameraZ)
    this.camera.lookAt(0, 0, 0)
    this.camera.updateProjectionMatrix()
  }

  private initHeldFileProp(): void {
    this.heldFileGroup.visible = false
    this.heldFileGroup.renderOrder = 8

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

    const sideMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b })
    const faceMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true })
    const cardGeom = new THREE.BoxGeometry(0.12, 0.138, 0.014)
    const cardMesh = new THREE.Mesh(cardGeom, [
      sideMat,
      sideMat,
      sideMat,
      sideMat,
      faceMat,
      faceMat
    ])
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

    ctx.fillStyle = '#fde68a'
    ctx.beginPath()
    ctx.moveTo(256 - pad - fold, pad)
    ctx.lineTo(256 - pad - fold, pad + fold)
    ctx.lineTo(256 - pad, pad + fold)
    ctx.closePath()
    ctx.fill()
    ctx.stroke()

    ctx.fillStyle = '#e4e4e7'
    ctx.beginPath()
    ctx.roundRect(34, 48, 120, 12, 6)
    ctx.roundRect(34, 72, 160, 10, 5)
    ctx.roundRect(34, 212, 186, 10, 5)
    ctx.roundRect(34, 232, 130, 10, 5)
    ctx.fill()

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

    const rawName = primary?.name || 'File'
    const shortName = rawName.length > 13 ? `${rawName.slice(0, 11)}…` : rawName
    ctx.fillStyle = '#27272a'
    ctx.font = 'bold 20px "Microsoft YaHei", sans-serif'
    ctx.fillText(shortName, 128, 264)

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
    customModelYawDeg?: number
    model?: PetModelDescriptor
  }): Promise<void> {
    if (initial?.scale !== undefined) this.userScale = initial.scale
    if (initial?.shaderMode) this.shaderMode = initial.shaderMode
    if (initial?.defaultDance) this.activeDanceId = initial.defaultDance
    if (initial?.headFollowsCursor !== undefined) {
      this.headFollowsCursor = initial.headFollowsCursor
    }
    if (initial?.customModelYawDeg !== undefined) {
      this.customModelYawDeg = initial.customModelYawDeg
    }

    const descriptor: PetModelDescriptor = initial?.model ?? { kind: 'builtin-manbo' }
    await this.switchModel(descriptor, true)
  }

  /**
   * Race-safe atomic model hot-swap: loads the incoming driver completely before
   * swapping the scene and disposing the outgoing driver. Falls back to built-in
   * Manbo if a custom GLB fails to parse.
   */
  public async switchModel(
    descriptor: PetModelDescriptor,
    isInitialLoad = false
  ): Promise<void> {
    if (this.disposed) return
    const nextKey = getDescriptorKey(descriptor)
    if (!isInitialLoad && this.activeDriver && nextKey === this.activeModelKey) {
      return
    }

    const myEpoch = ++this.loadEpoch
    const initOpts: PetDriverInitOptions = {
      scale: this.userScale,
      shaderMode: this.shaderMode,
      defaultDance: this.activeDanceId,
      customModelYawDeg: this.customModelYawDeg
    }

    try {
      const driver = await this.driverRegistry.create(descriptor, initOpts)
      if (this.disposed || myEpoch !== this.loadEpoch) {
        driver.dispose()
        return
      }

      this.mountDriver(driver, nextKey)
      if (!this.loaded) {
        this.loaded = true
        this.startLoop()
        this.callbacks.onLoaded?.()
      }
    } catch (err) {
      if (this.disposed || myEpoch !== this.loadEpoch) return
      const msg = err instanceof Error ? err.message : String(err)

      if (descriptor.kind !== 'builtin-manbo') {
        this.callbacks.onModelFallback?.(`自定义 GLB 模型加载失败，已自动切回默认曼波：${msg}`)
        if (!this.activeDriver || this.activeModelKey !== 'builtin-manbo') {
          await this.switchModel({ kind: 'builtin-manbo' }, isInitialLoad)
        }
        return
      }

      this.callbacks.onError?.(msg)
    }
  }

  private mountDriver(nextDriver: PetModelDriver, nextKey: string): void {
    const prevDriver = this.activeDriver
    const prevAnim = prevDriver?.getAnimation()

    if (prevDriver) {
      this.modelAnchor.remove(prevDriver.root)
    }

    this.activeDriver = nextDriver
    this.activeModelKey = nextKey
    this.modelAnchor.add(nextDriver.root)

    if (prevAnim && prevAnim !== 'idle') {
      nextDriver.setAnimation(prevAnim, { loop: prevAnim === 'hold_file' || prevAnim === 'dance' })
    }

    if (prevDriver) {
      prevDriver.dispose()
    }
  }

  public setScale(scale: number): void {
    this.userScale = Math.max(0.6, Math.min(1.6, scale))
    this.activeDriver?.setScale(this.userScale)
    this.resize()
  }

  public setShaderMode(mode: PetShaderMode): void {
    if (this.shaderMode === mode) return
    this.shaderMode = mode
    this.activeDriver?.setShaderMode(mode)
  }

  public setCustomModelYawDeg(deg: number): void {
    const clamped = Number.isFinite(deg) ? Math.max(-180, Math.min(180, deg)) : 0
    this.customModelYawDeg = clamped
    this.activeDriver?.setBaseYawDeg(clamped)
  }

  public setHeadFollowsCursor(enabled: boolean): void {
    this.headFollowsCursor = enabled
    if (!enabled) {
      this.activeDriver?.clearHeadLookTarget()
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

    this.activeDriver?.setHeadLookTarget(yaw, pitch)
    // Keep torso/feet planted — only the head & neck track the mouse cursor
    this.targetYaw = this.baseYaw
  }

  public setAnimation(state: PetAnimState, options?: { loop?: boolean; duration?: number }): void {
    this.activeDriver?.setAnimation(state, options)
    this.lastReportedState = state
    this.callbacks.onAnimStateChange?.(state)
  }

  public getAnimation(): PetAnimState {
    return this.activeDriver?.getAnimation() ?? 'idle'
  }

  public setExpression(expr: PetExpressionId | null, durationSec = 9.0): void {
    this.activeDriver?.setExpression(expr, durationSec)
    const effective = this.activeDriver?.getExpression() ?? 'normal'
    this.lastReportedExpr = effective
    this.callbacks.onExpressionChange?.(effective)
  }

  public getExpression(): PetExpressionId {
    return this.activeDriver?.getExpression() ?? 'normal'
  }

  public async loadDance(danceId: PetDanceId): Promise<void> {
    this.activeDanceId = danceId
    await this.activeDriver?.loadDance(danceId)
  }

  public forceBlink(): void {
    this.activeDriver?.forceBlink()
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

  /** Projected screen-space anchor cleanly above the pet's head for speech bubbles */
  public getHeadScreenAnchor(): { x: number; y: number } {
    const w = this.canvas.clientWidth || 440
    const h = this.canvas.clientHeight || 500
    if (!this.activeDriver || !this.activeDriver.getHeadWorldPosition(this.headProjVec)) {
      return { x: w * 0.5, y: Math.max(96, h * 0.28) }
    }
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

      let yOff = 0
      if (this.activeDriver) {
        const frame = this.activeDriver.update({
          dt,
          headFollowsCursor: this.headFollowsCursor
        })
        yOff = frame.wholeBodyYOffset
        if (frame.animState !== this.lastReportedState) {
          this.lastReportedState = frame.animState
          this.callbacks.onAnimStateChange?.(this.lastReportedState)
        }
        if (frame.expression !== this.lastReportedExpr) {
          this.lastReportedExpr = frame.expression
          this.callbacks.onExpressionChange?.(this.lastReportedExpr)
        }
      }

      const yawLerp = 1 - Math.exp(-dt * 6)
      this.currentYaw += (this.targetYaw - this.currentYaw) * yawLerp
      this.modelAnchor.rotation.y = this.currentYaw
      this.modelAnchor.position.y = -0.1 * this.userScale + yOff * this.userScale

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

    this.modelAnchor.updateMatrixWorld(true)
    if (this.activeDriver?.getHandWorldPositions(this.wristLPos, this.wristRPos)) {
      this.heldFileGroup.position
        .copy(this.wristLPos)
        .add(this.wristRPos)
        .multiplyScalar(0.5)
      this.heldFileGroup.position.y +=
        0.006 * this.userScale + Math.sin(this.heldFilePhase * 3.0) * 0.008
      this.heldFileGroup.position.z += 0.068 * this.userScale
    } else {
      this.heldFileGroup.position.set(
        0,
        -0.14 * this.userScale + Math.sin(this.heldFilePhase * 3.0) * 0.01,
        0.28 * this.userScale
      )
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
    this.loadEpoch += 1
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
    if (this.activeDriver) {
      this.modelAnchor.remove(this.activeDriver.root)
      this.activeDriver.dispose()
      this.activeDriver = null
    }
    this.renderer.dispose()
  }
}
