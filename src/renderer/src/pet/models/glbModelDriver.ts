import * as THREE from 'three'
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type {
  PetAnimState,
  PetDanceId,
  PetExpressionId,
  PetShaderMode
} from '../../../../shared/types'
import { createGenshinToonMaterial } from '../shaders/genshinToon'
import {
  classifyHumanoidBoneRole,
  computeNormalizedModelTransform,
  computeProceduralFallbackMotion,
  matchAnimationClipForState
} from './glbModelAdapter'
import type {
  CustomGlbDescriptor,
  PetDriverFrameOutput,
  PetDriverInitOptions,
  PetDriverUpdateContext,
  PetModelDriver
} from './types'

interface ManagedGlbMesh {
  mesh: THREE.Mesh
  originalMaterial: THREE.Material | THREE.Material[]
  toonMaterial: THREE.Material | THREE.Material[]
  outlineMesh: THREE.Mesh | null
}

const ONE_SHOT_DURATIONS: Partial<Record<PetAnimState, number>> = {
  jump: 1.5,
  wave: 2.4,
  victory: 2.4,
  hurt: 1.1
}

const TEXTURE_KEYS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'emissiveMap',
  'aoMap',
  'alphaMap',
  'bumpMap',
  'lightMap'
] as const

function buildToonVariantForMaterial(orig: THREE.Material): THREE.Material {
  const rec = orig as THREE.MeshStandardMaterial
  const hasMap = Boolean(rec.map)
  const isTransparent = Boolean(rec.transparent) && (rec.opacity ?? 1) < 0.98

  if (hasMap && !isTransparent) {
    const mat = createGenshinToonMaterial(rec.map, {
      isOutline: false,
      isFace: false,
      isFacialOverlay: false
    })
    mat.name = orig.name
    return mat
  }

  const toon = new THREE.MeshToonMaterial({
    color: rec.color ? rec.color.clone() : new THREE.Color(0xffffff),
    map: rec.map ?? null,
    emissive: rec.emissive ? rec.emissive.clone() : new THREE.Color(0x000000),
    emissiveIntensity: rec.emissiveIntensity ?? 1,
    transparent: Boolean(rec.transparent),
    opacity: rec.opacity ?? 1,
    alphaTest: rec.alphaTest ?? 0,
    side: rec.side ?? THREE.FrontSide,
    vertexColors: Boolean(rec.vertexColors)
  })
  toon.name = orig.name
  return toon
}

function disposeMaterialAndTextures(
  mat: THREE.Material,
  disposedMaterials: Set<THREE.Material>,
  disposedTextures: Set<THREE.Texture>
): void {
  if (disposedMaterials.has(mat)) return
  disposedMaterials.add(mat)

  const rec = mat as unknown as Record<string, unknown>
  for (const key of TEXTURE_KEYS) {
    const tex = rec[key]
    if (tex && (tex as THREE.Texture).isTexture && !disposedTextures.has(tex as THREE.Texture)) {
      disposedTextures.add(tex as THREE.Texture)
      ;(tex as THREE.Texture).dispose()
    }
  }
  mat.dispose()
}

/**
 * Concrete Strategy for arbitrary user-uploaded `.glb` (glTF 2.0) 3D models.
 * Supports:
 * - Automatic bounding-box normalization & centering
 * - Static Mesh, SkinnedMesh, and multi-material meshes (PBR + optional Toon shading)
 * - Embedded glTF animation clips via AnimationMixer with semantic PetAnimState mapping
 * - Generic humanoid Head & Hand/Wrist bone detection for cursor look-at & held files
 * - Procedural breathing / bounce / talking fallback for unrigged or static GLBs
 */
export class GlbModelDriver implements PetModelDriver {
  public readonly kind = 'custom-glb' as const
  public readonly modelKey: string
  public readonly root = new THREE.Group()

  private readonly motionGroup = new THREE.Group()
  private readonly yawGroup = new THREE.Group()
  private readonly sceneRoot: THREE.Group

  private managedMeshes: ManagedGlbMesh[] = []
  private mixer: THREE.AnimationMixer | null = null
  private clips: THREE.AnimationClip[] = []
  private clipNames: string[] = []
  private activeAction: THREE.AnimationAction | null = null
  private activeClipIndex = -1
  private hasDedicatedClipForState = false

  private headBone: THREE.Bone | null = null
  private wristLBone: THREE.Bone | null = null
  private wristRBone: THREE.Bone | null = null
  private headBindQuat = new THREE.Quaternion()
  private headLookQuat = new THREE.Quaternion()
  private headLookEuler = new THREE.Euler(0, 0, 0, 'YXZ')

  private baseNormalizedScale = 1
  private userScale: number
  private shaderMode: PetShaderMode
  private baseYawRad = 0

  private currentState: PetAnimState = 'idle'
  private currentExpression: PetExpressionId = 'normal'
  private expressionRemainingSec = 0
  private stateTime = 0
  private globalTime = 0
  private isLooping = true
  private oneShotDuration = 0

  private targetHeadYaw = 0
  private targetHeadPitch = 0
  private smoothHeadYaw = 0
  private smoothHeadPitch = 0

  private constructor(
    descriptor: CustomGlbDescriptor,
    gltf: GLTF,
    options: PetDriverInitOptions
  ) {
    this.modelKey = `custom-glb:${descriptor.id}`
    this.userScale = options.scale
    this.shaderMode = options.shaderMode
    this.baseYawRad = (options.customModelYawDeg * Math.PI) / 180
    this.sceneRoot = gltf.scene

    this.root.add(this.motionGroup)
    this.motionGroup.add(this.yawGroup)
    this.yawGroup.rotation.y = this.baseYawRad

    this.setupScene(gltf)
  }

  public static async load(
    descriptor: CustomGlbDescriptor,
    options: PetDriverInitOptions
  ): Promise<GlbModelDriver> {
    const loader = new GLTFLoader()
    const gltf = await loader.loadAsync(descriptor.url)
    return new GlbModelDriver(descriptor, gltf, options)
  }

  private setupScene(gltf: GLTF): void {
    const model = gltf.scene
    model.updateMatrixWorld(true)

    const box = new THREE.Box3().setFromObject(model)
    const size = new THREE.Vector3()
    const center = new THREE.Vector3()
    box.getSize(size)
    box.getCenter(center)

    const fit = computeNormalizedModelTransform(size, center)
    this.baseNormalizedScale = fit.scale
    model.position.set(fit.localOffset.x, fit.localOffset.y, fit.localOffset.z)
    this.yawGroup.add(model)
    this.applyScale()

    const meshes: THREE.Mesh[] = []
    model.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        meshes.push(obj as THREE.Mesh)
      }
      if ((obj as THREE.Bone).isBone) {
        const role = classifyHumanoidBoneRole(obj.name)
        if (role === 'head' && !this.headBone) {
          this.headBone = obj as THREE.Bone
          this.headBindQuat.copy(obj.quaternion)
        } else if (role === 'wristL' && !this.wristLBone) {
          this.wristLBone = obj as THREE.Bone
        } else if (role === 'wristR' && !this.wristRBone) {
          this.wristRBone = obj as THREE.Bone
        }
      }
    })

    for (const mesh of meshes) {
      mesh.frustumCulled = false
      const originalMaterial = mesh.material
      const toonMaterial = Array.isArray(originalMaterial)
        ? originalMaterial.map((m) => buildToonVariantForMaterial(m))
        : buildToonVariantForMaterial(originalMaterial)

      const firstMat = Array.isArray(originalMaterial) ? originalMaterial[0] : originalMaterial
      const isTransparent = Boolean(
        firstMat && 'transparent' in firstMat && (firstMat as THREE.MeshStandardMaterial).transparent
      )

      let outlineMesh: THREE.Mesh | null = null
      if (!isTransparent && mesh.parent) {
        const outlineMat = createGenshinToonMaterial(null, {
          isOutline: true,
          outlineWidth: 0.0032 * this.userScale
        })
        if ((mesh as THREE.SkinnedMesh).isSkinnedMesh && (mesh as THREE.SkinnedMesh).skeleton) {
          const sm = mesh as THREE.SkinnedMesh
          const skOutline = new THREE.SkinnedMesh(sm.geometry, outlineMat)
          skOutline.bind(sm.skeleton, sm.bindMatrix)
          outlineMesh = skOutline
        } else {
          outlineMesh = new THREE.Mesh(mesh.geometry, outlineMat)
        }
        outlineMesh.name = `${mesh.name}_outline`
        outlineMesh.frustumCulled = false
        outlineMesh.position.copy(mesh.position)
        outlineMesh.quaternion.copy(mesh.quaternion)
        outlineMesh.scale.copy(mesh.scale)
        outlineMesh.renderOrder = -1
        outlineMesh.visible = this.shaderMode === 'toon'
        mesh.parent.add(outlineMesh)
      }

      mesh.material = this.shaderMode === 'toon' ? toonMaterial : originalMaterial

      this.managedMeshes.push({
        mesh,
        originalMaterial,
        toonMaterial,
        outlineMesh
      })
    }

    if (gltf.animations && gltf.animations.length > 0) {
      this.clips = gltf.animations
      this.clipNames = gltf.animations.map((c, i) => c.name || `clip_${i}`)
      this.mixer = new THREE.AnimationMixer(model)
      this.playMatchingClip('idle', true)
    }
  }

  private playMatchingClip(state: PetAnimState, loop: boolean): void {
    if (!this.mixer || this.clips.length === 0) {
      this.hasDedicatedClipForState = false
      return
    }

    const idx = matchAnimationClipForState(this.clipNames, state)
    if (idx < 0 || idx >= this.clips.length) {
      this.hasDedicatedClipForState = false
      return
    }

    const idleIdx = matchAnimationClipForState(this.clipNames, 'idle')
    this.hasDedicatedClipForState = state === 'idle' || idx !== idleIdx

    if (idx === this.activeClipIndex && this.activeAction) {
      this.activeAction.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1)
      this.activeAction.clampWhenFinished = !loop
      if (!loop) {
        this.activeAction.reset().play()
      }
      return
    }

    const nextAction = this.mixer.clipAction(this.clips[idx])
    nextAction.reset()
    nextAction.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1)
    nextAction.clampWhenFinished = !loop
    nextAction.play()

    if (this.activeAction && this.activeAction !== nextAction) {
      this.activeAction.crossFadeTo(nextAction, 0.28, false)
    }
    this.activeAction = nextAction
    this.activeClipIndex = idx
  }

  private applyScale(): void {
    const s = this.baseNormalizedScale * this.userScale
    this.root.scale.set(s, s, s)
    for (const item of this.managedMeshes) {
      if (item.outlineMesh) {
        const mat = item.outlineMesh.material as THREE.ShaderMaterial
        if (mat.uniforms?.uOutlineWidth) {
          mat.uniforms.uOutlineWidth.value = 0.0032 * this.userScale
        }
      }
    }
  }

  public update(ctx: PetDriverUpdateContext): PetDriverFrameOutput {
    const { dt, headFollowsCursor } = ctx
    this.globalTime += dt
    this.stateTime += dt

    if (!this.isLooping && this.oneShotDuration > 0 && this.stateTime >= this.oneShotDuration) {
      this.setAnimation('idle', { loop: true })
    }

    if (this.expressionRemainingSec > 0) {
      this.expressionRemainingSec = Math.max(0, this.expressionRemainingSec - dt)
      if (this.expressionRemainingSec === 0) {
        this.currentExpression = 'normal'
      }
    }

    if (this.mixer) {
      this.mixer.update(dt)
    }

    // Smooth cursor head tracking
    const goalYaw = headFollowsCursor ? Math.max(-0.45, Math.min(0.45, this.targetHeadYaw)) : 0
    const goalPitch = headFollowsCursor
      ? Math.max(-0.28, Math.min(0.28, this.targetHeadPitch))
      : 0
    const lookLerp = 1 - Math.exp(-dt * 7.5)
    this.smoothHeadYaw += (goalYaw - this.smoothHeadYaw) * lookLerp
    this.smoothHeadPitch += (goalPitch - this.smoothHeadPitch) * lookLerp

    if (this.headBone) {
      if (!this.mixer) {
        this.headBone.quaternion.copy(this.headBindQuat)
      }
      this.headLookEuler.set(this.smoothHeadPitch * 0.7, this.smoothHeadYaw * 0.8, 0, 'YXZ')
      this.headLookQuat.setFromEuler(this.headLookEuler)
      this.headBone.quaternion.multiply(this.headLookQuat).normalize()
    }

    // Procedural whole-body motion for unrigged/static GLBs or states without dedicated clips
    const useFullProcedural = !this.mixer || !this.hasDedicatedClipForState
    const proc = computeProceduralFallbackMotion(this.currentState, this.stateTime)
    const blend = useFullProcedural ? 1.0 : 0.18

    const breathScaleY = 1 + (proc.scaleY - 1) * blend
    const breathScaleXZ = 1 + (proc.scaleXZ - 1) * blend
    this.motionGroup.scale.set(breathScaleXZ, breathScaleY, breathScaleXZ)

    const fallbackHeadTiltX = !this.headBone ? this.smoothHeadPitch * 0.22 : 0
    const fallbackHeadTiltY = !this.headBone ? this.smoothHeadYaw * 0.28 : 0
    this.motionGroup.rotation.set(
      proc.rotX * blend + fallbackHeadTiltX,
      proc.rotY * blend + fallbackHeadTiltY,
      proc.rotZ * blend
    )

    return {
      animState: this.currentState,
      expression: this.currentExpression,
      wholeBodyYOffset: proc.yOffset * blend
    }
  }

  public setScale(userScale: number): void {
    this.userScale = userScale
    this.applyScale()
  }

  public setShaderMode(mode: PetShaderMode): void {
    if (this.shaderMode === mode) return
    this.shaderMode = mode
    for (const item of this.managedMeshes) {
      item.mesh.material = mode === 'toon' ? item.toonMaterial : item.originalMaterial
      if (item.outlineMesh) {
        item.outlineMesh.visible = mode === 'toon'
      }
    }
  }

  public setBaseYawDeg(deg: number): void {
    const clamped = Number.isFinite(deg) ? Math.max(-180, Math.min(180, deg)) : 0
    this.baseYawRad = (clamped * Math.PI) / 180
    this.yawGroup.rotation.y = this.baseYawRad
  }

  public setAnimation(state: PetAnimState, options?: { loop?: boolean; duration?: number }): void {
    this.currentState = state
    this.stateTime = 0
    const defaultOneShot = ONE_SHOT_DURATIONS[state]
    this.isLooping = options?.loop ?? defaultOneShot === undefined
    this.oneShotDuration = options?.duration ?? defaultOneShot ?? 0
    this.playMatchingClip(state, this.isLooping)
  }

  public getAnimation(): PetAnimState {
    return this.currentState
  }

  public setExpression(expr: PetExpressionId | null, durationSec = 9.0): void {
    if (!expr) {
      this.currentExpression = 'normal'
      this.expressionRemainingSec = 0
      return
    }
    this.currentExpression = expr
    this.expressionRemainingSec = Math.max(0.5, durationSec)
  }

  public getExpression(): PetExpressionId {
    return this.currentExpression
  }

  public setHeadLookTarget(yaw: number, pitch: number): void {
    this.targetHeadYaw = yaw
    this.targetHeadPitch = pitch
  }

  public clearHeadLookTarget(): void {
    this.targetHeadYaw = 0
    this.targetHeadPitch = 0
  }

  public async loadDance(_danceId: PetDanceId): Promise<void> {
    // Custom GLB models use embedded dance clips or procedural groove
  }

  public forceBlink(): void {
    // No Manbo UV atlas blinking on arbitrary GLB models
  }

  public getHeadWorldPosition(out: THREE.Vector3): boolean {
    if (this.headBone) {
      this.headBone.getWorldPosition(out)
      out.y += 0.34 * this.userScale
      return true
    }
    this.root.getWorldPosition(out)
    out.y += 0.56 * this.userScale
    return true
  }

  public getHandWorldPositions(leftOut: THREE.Vector3, rightOut: THREE.Vector3): boolean {
    if (!this.wristLBone || !this.wristRBone) return false
    this.wristLBone.getWorldPosition(leftOut)
    this.wristRBone.getWorldPosition(rightOut)
    return true
  }

  public dispose(): void {
    if (this.mixer) {
      this.mixer.stopAllAction()
      this.mixer.uncacheRoot(this.sceneRoot)
      this.mixer = null
    }
    this.activeAction = null
    this.clips = []
    this.clipNames = []

    const disposedTextures = new Set<THREE.Texture>()
    const disposedMaterials = new Set<THREE.Material>()
    const disposedGeometries = new Set<THREE.BufferGeometry>()

    for (const item of this.managedMeshes) {
      const origList = Array.isArray(item.originalMaterial)
        ? item.originalMaterial
        : [item.originalMaterial]
      for (const m of origList) {
        if (m) disposeMaterialAndTextures(m, disposedMaterials, disposedTextures)
      }
      const toonList = Array.isArray(item.toonMaterial) ? item.toonMaterial : [item.toonMaterial]
      for (const m of toonList) {
        if (m) disposeMaterialAndTextures(m, disposedMaterials, disposedTextures)
      }
      if (item.outlineMesh) {
        const om = item.outlineMesh.material
        if (Array.isArray(om)) {
          for (const m of om) disposeMaterialAndTextures(m, disposedMaterials, disposedTextures)
        } else if (om) {
          disposeMaterialAndTextures(om, disposedMaterials, disposedTextures)
        }
      }
      if (!disposedGeometries.has(item.mesh.geometry)) {
        disposedGeometries.add(item.mesh.geometry)
        item.mesh.geometry.dispose()
      }
    }

    this.managedMeshes = []
    this.headBone = null
    this.wristLBone = null
    this.wristRBone = null
    this.root.clear()
  }
}
