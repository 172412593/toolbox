import * as THREE from 'three'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import type { PetAnimState, PetDanceId, PetExpressionId, PetShaderMode } from '@shared/types'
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
    this.camera.position.set(0, 0.08, 3.1)
    this.camera.lookAt(0, -0.1, 0)

    this.scene.add(this.modelRoot)
    this.resize()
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
      if ((obj as THREE.Bone).isBone && obj.name === 'Head' && obj.parent?.name !== 'Head' && !this.headBone) {
        this.headBone = obj as THREE.Bone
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

      this.managedMeshes.push({ mesh, toonMat, stdMat, outlineMesh })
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
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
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
      this.modelRoot.position.y = -0.48 + yOff * 0.74 * this.userScale

      this.renderer.render(this.scene, this.camera)
    }
    this.rafId = requestAnimationFrame(tick)
  }

  public dispose(): void {
    this.disposed = true
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    for (const item of this.managedMeshes) {
      item.toonMat.dispose()
      item.stdMat.dispose()
      if (item.outlineMesh) {
        ;(item.outlineMesh.material as THREE.Material).dispose()
      }
      item.mesh.geometry.dispose()
    }
    this.managedMeshes = []
    this.renderer.dispose()
  }
}
