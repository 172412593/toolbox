import * as THREE from 'three'
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type {
  PetAnimState,
  PetDanceId,
  PetExpressionId,
  PetShaderMode
} from '../../../../shared/types'
import {
  applyShaderStyleToMaterial,
  applyShaderStyleToOutline,
  createGenshinToonMaterial,
  isFaceMaterialName,
  isStylizedShaderMode
} from '../shaders/genshinToon'
import {
  classifyHumanoidBoneRole,
  computeNormalizedModelTransform,
  computeProceduralFallbackMotion,
  GLB_IDLE_ROUTINES,
  matchAnimationClipForState,
  matchIdleRoutineClip,
  parsePetBlinkMaterialName,
  parsePetExpressionMaterialName,
  resolveGlbAutoExpression,
  resolveMorphTargetWeight,
  type GlbIdleRoutineId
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
  isUnlitSource: boolean
}

interface FaceMaterialTarget {
  originalMat: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial
  toonMat: THREE.Material
  baseMap: THREE.Texture | null
}

const BLINKABLE_EXPRESSIONS = new Set<PetExpressionId>([
  'normal',
  'thinking',
  'sad',
  'surprised',
  'starry',
  'deadpan'
])

function isExpressionCarrierMesh(mesh: THREE.Mesh): boolean {
  if (/^__petexpressions__/i.test(mesh.name || '')) return true
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
  return (
    mats.length > 0 &&
    mats.every(
      (m) => Boolean(m && (parsePetExpressionMaterialName(m.name) || parsePetBlinkMaterialName(m.name)))
    )
  )
}

function isPrimaryFaceMaterial(matName: string, meshName: string): boolean {
  const mn = String(matName || '').toLowerCase()
  if (mn.includes('hand') || mn.includes('interior')) return false
  return isFaceMaterialName(matName) || (isFaceMaterialName(meshName) && !mn.includes('body_hands'))
}

function applyCharacterSpaceLookDelta(
  bone: THREE.Bone,
  yawGroup: THREE.Object3D,
  pitchRad: number,
  yawRad: number,
  rollRad: number,
  scratch: {
    yawWorldQ: THREE.Quaternion
    yawWorldInvQ: THREE.Quaternion
    boneWorldQ: THREE.Quaternion
    parentWorldQ: THREE.Quaternion
    boneInCharQ: THREE.Quaternion
    parentInCharInvQ: THREE.Quaternion
    lookQ: THREE.Quaternion
    euler: THREE.Euler
  }
): void {
  yawGroup.updateMatrixWorld(true)
  yawGroup.getWorldQuaternion(scratch.yawWorldQ)
  scratch.yawWorldInvQ.copy(scratch.yawWorldQ).invert()
  bone.getWorldQuaternion(scratch.boneWorldQ)
  if (bone.parent) {
    bone.parent.getWorldQuaternion(scratch.parentWorldQ)
  } else {
    scratch.parentWorldQ.identity()
  }

  scratch.boneInCharQ.copy(scratch.yawWorldInvQ).multiply(scratch.boneWorldQ)
  scratch.parentInCharInvQ.copy(scratch.yawWorldInvQ).multiply(scratch.parentWorldQ).invert()
  scratch.euler.set(pitchRad, yawRad, rollRad, 'YXZ')
  scratch.lookQ.setFromEuler(scratch.euler)

  bone.quaternion
    .copy(scratch.parentInCharInvQ)
    .multiply(scratch.lookQ)
    .multiply(scratch.boneInCharQ)
    .normalize()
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

function isUnlitGlbMaterial(mat: THREE.Material | undefined | null): boolean {
  return Boolean(mat && (mat as THREE.MeshBasicMaterial).isMeshBasicMaterial)
}

function buildToonVariantForMaterial(
  orig: THREE.Material,
  meshName: string,
  shaderMode: PetShaderMode
): THREE.Material {
  const rec = orig as THREE.MeshStandardMaterial
  const hasMap = Boolean(rec.map)
  const isTransparent = Boolean(rec.transparent) && (rec.opacity ?? 1) < 0.98
  const isUnlitSource = isUnlitGlbMaterial(orig)
  const isFace = isFaceMaterialName(orig.name) || isFaceMaterialName(meshName)

  if (hasMap && !isTransparent) {
    const mat = createGenshinToonMaterial(rec.map, {
      isOutline: false,
      isFace,
      isFacialOverlay: false,
      isUnlitSource,
      shaderMode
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

function syncToonMaterialUniforms(
  mat: THREE.Material | THREE.Material[],
  mode: PetShaderMode
): void {
  const list = Array.isArray(mat) ? mat : [mat]
  for (const m of list) {
    if ((m as THREE.ShaderMaterial).isShaderMaterial) {
      applyShaderStyleToMaterial(m as THREE.ShaderMaterial, mode)
    }
  }
}

function syncToonMaterialTime(mat: THREE.Material | THREE.Material[], time: number): void {
  const list = Array.isArray(mat) ? mat : [mat]
  for (const m of list) {
    const sm = m as THREE.ShaderMaterial
    if (sm.isShaderMaterial && sm.uniforms?.uTime) {
      sm.uniforms.uTime.value = time
    }
  }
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
  private neckBone: THREE.Bone | null = null
  private wristLBone: THREE.Bone | null = null
  private wristRBone: THREE.Bone | null = null
  private headBindQuat = new THREE.Quaternion()
  private neckBindQuat = new THREE.Quaternion()
  private headPreLookQuat = new THREE.Quaternion()
  private neckPreLookQuat = new THREE.Quaternion()
  private appliedHeadLook = false
  private appliedNeckLook = false
  private lookScratch = {
    yawWorldQ: new THREE.Quaternion(),
    yawWorldInvQ: new THREE.Quaternion(),
    boneWorldQ: new THREE.Quaternion(),
    parentWorldQ: new THREE.Quaternion(),
    boneInCharQ: new THREE.Quaternion(),
    parentInCharInvQ: new THREE.Quaternion(),
    lookQ: new THREE.Quaternion(),
    euler: new THREE.Euler(0, 0, 0, 'YXZ')
  }

  // Facial expressions (embedded PetExpr_* textures + dedicated neutral blink + morph targets)
  private expressionTextures = new Map<PetExpressionId, THREE.Texture>()
  private blinkTexture: THREE.Texture | null = null
  private faceTargets: FaceMaterialTarget[] = []
  private morphMeshes: THREE.Mesh[] = []
  private carrierMeshes: THREE.Mesh[] = []
  private appliedVisualKey: string | null = null
  private blinkTimer = 0
  private nextBlinkSec = 3.2
  private blinkRemainingSec = 0
  private doubleBlinkPending = false

  // Multi-routine idle scheduler (mirrors built-in Manbo's organic idle variety & mood shifts!)
  private idleRoutine: GlbIdleRoutineId = 'breathe'
  private idleRoutineTime = 0
  private idleRoutineDuration = 6.2
  private idleRoutineHasDedicatedClip = false

  private baseNormalizedScale = 1
  private userScale: number
  private shaderMode: PetShaderMode
  private baseYawRad = 0

  private currentState: PetAnimState = 'idle'
  private currentExpression: PetExpressionId = 'normal'
  private explicitExpression: PetExpressionId | null = null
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

    const meshes: THREE.Mesh[] = []
    model.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh
        if (isExpressionCarrierMesh(m)) {
          m.visible = false
          m.frustumCulled = false
          this.carrierMeshes.push(m)
          const mats = Array.isArray(m.material) ? m.material : [m.material]
          for (const mat of mats) {
            if (!mat) continue
            const map = (mat as THREE.MeshStandardMaterial).map
            if (parsePetBlinkMaterialName(mat.name)) {
              if (map && !this.blinkTexture) {
                map.anisotropy = Math.max(map.anisotropy || 1, 8)
                this.blinkTexture = map
              }
              continue
            }
            const exprId = parsePetExpressionMaterialName(mat.name)
            if (exprId && map && !this.expressionTextures.has(exprId)) {
              map.anisotropy = Math.max(map.anisotropy || 1, 8)
              this.expressionTextures.set(exprId, map)
            }
          }
        } else {
          meshes.push(m)
          if (m.morphTargetDictionary && m.morphTargetInfluences) {
            this.morphMeshes.push(m)
          }
        }
      }
      if ((obj as THREE.Bone).isBone) {
        const role = classifyHumanoidBoneRole(obj.name)
        if (role === 'head' && !this.headBone) {
          this.headBone = obj as THREE.Bone
          this.headBindQuat.copy(obj.quaternion)
          this.headPreLookQuat.copy(obj.quaternion)
        } else if (role === 'neck' && !this.neckBone) {
          this.neckBone = obj as THREE.Bone
          this.neckBindQuat.copy(obj.quaternion)
          this.neckPreLookQuat.copy(obj.quaternion)
        } else if (role === 'wristL' && !this.wristLBone) {
          this.wristLBone = obj as THREE.Bone
        } else if (role === 'wristR' && !this.wristRBone) {
          this.wristRBone = obj as THREE.Bone
        }
      }
    })

    // Compute normalized bounding box strictly from visible character meshes (ignoring __PetExpressions__)
    const box = new THREE.Box3()
    for (const m of meshes) {
      box.expandByObject(m)
    }
    if (box.isEmpty()) {
      box.setFromObject(model)
    }
    const size = new THREE.Vector3()
    const center = new THREE.Vector3()
    box.getSize(size)
    box.getCenter(center)

    const fit = computeNormalizedModelTransform(size, center)
    this.baseNormalizedScale = fit.scale
    model.position.set(fit.localOffset.x, fit.localOffset.y, fit.localOffset.z)
    this.yawGroup.add(model)
    this.applyScale()

    for (const mesh of meshes) {
      mesh.frustumCulled = false
      const originalMaterial = mesh.material
      const origList = Array.isArray(originalMaterial) ? originalMaterial : [originalMaterial]
      for (const om of origList) {
        const rec = om as THREE.MeshStandardMaterial
        if (rec?.map) {
          rec.map.anisotropy = Math.max(rec.map.anisotropy || 1, 8)
        }
      }
      const isUnlitSource = origList.length > 0 && origList.every((m) => isUnlitGlbMaterial(m))
      const toonMaterial = Array.isArray(originalMaterial)
        ? originalMaterial.map((m) => buildToonVariantForMaterial(m, mesh.name, this.shaderMode))
        : buildToonVariantForMaterial(originalMaterial, mesh.name, this.shaderMode)
      const toonList = Array.isArray(toonMaterial) ? toonMaterial : [toonMaterial]

      // Register face material slots for live texture-swap expressions
      for (let i = 0; i < origList.length; i++) {
        const om = origList[i] as THREE.MeshStandardMaterial | THREE.MeshBasicMaterial
        const tm = toonList[i]
        if (om && tm && isPrimaryFaceMaterial(om.name, mesh.name) && om.map) {
          this.faceTargets.push({ originalMat: om, toonMat: tm, baseMap: om.map })
          if (!this.expressionTextures.has('normal')) {
            this.expressionTextures.set('normal', om.map)
          }
        }
      }

      const firstMat = origList[0]
      const isTransparent = Boolean(
        firstMat && 'transparent' in firstMat && (firstMat as THREE.MeshStandardMaterial).transparent
      )

      let outlineMesh: THREE.Mesh | null = null
      if (!isTransparent && mesh.parent) {
        const outlineMat = createGenshinToonMaterial(null, {
          isOutline: true,
          outlineWidth: 0.0032 * this.userScale,
          isUnlitSource,
          shaderMode: this.shaderMode
        })
        const outlineVisible = applyShaderStyleToOutline(outlineMat, this.shaderMode, {
          userScale: this.userScale,
          baseWidth: 0.0032,
          isUnlitSource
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
        outlineMesh.visible = outlineVisible
        mesh.parent.add(outlineMesh)
      }

      mesh.material = isStylizedShaderMode(this.shaderMode) ? toonMaterial : originalMaterial

      this.managedMeshes.push({
        mesh,
        originalMaterial,
        toonMaterial,
        outlineMesh,
        isUnlitSource
      })
    }

    if (gltf.animations && gltf.animations.length > 0) {
      this.clips = gltf.animations
      this.clipNames = gltf.animations.map((c, i) => c.name || `clip_${i}`)
      this.mixer = new THREE.AnimationMixer(model)
      this.playMatchingClip('idle', true)
    }
  }

  private playClipByIndex(idx: number, loop: boolean, fadeSec = 0.28): void {
    if (!this.mixer || idx < 0 || idx >= this.clips.length) return

    if (idx === this.activeClipIndex && this.activeAction) {
      this.activeAction.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1)
      this.activeAction.clampWhenFinished = !loop
      if (!loop) {
        this.activeAction.reset()
        this.activeAction.enabled = true
        this.activeAction.setEffectiveTimeScale(1)
        this.activeAction.setEffectiveWeight(1)
        this.activeAction.play()
      }
      return
    }

    const nextAction = this.mixer.clipAction(this.clips[idx])
    nextAction.reset()
    nextAction.enabled = true
    nextAction.setEffectiveTimeScale(1)
    nextAction.setEffectiveWeight(1)
    nextAction.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1)
    nextAction.clampWhenFinished = !loop
    nextAction.play()

    if (this.activeAction && this.activeAction !== nextAction) {
      this.activeAction.crossFadeTo(nextAction, fadeSec, false)
    }
    this.activeAction = nextAction
    this.activeClipIndex = idx
  }

  private playMatchingClip(state: PetAnimState, loop: boolean, fadeSec = 0.28): void {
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
    this.playClipByIndex(idx, loop, fadeSec)
  }

  private stepIdleScheduler(dt: number): void {
    this.idleRoutineTime += dt
    if (this.idleRoutineTime >= this.idleRoutineDuration) {
      this.pickNextIdleRoutine()
    }
  }

  private pickNextIdleRoutine(): void {
    const candidates = GLB_IDLE_ROUTINES.filter((r) => r.id !== this.idleRoutine)
    let totalW = 0
    for (const c of candidates) {
      totalW += this.idleRoutine !== 'breathe' && c.id === 'breathe' ? c.weight * 1.45 : c.weight
    }
    let roll = Math.random() * totalW
    let chosen = candidates[0] ?? GLB_IDLE_ROUTINES[0]
    for (const c of candidates) {
      const w = this.idleRoutine !== 'breathe' && c.id === 'breathe' ? c.weight * 1.45 : c.weight
      roll -= w
      if (roll <= 0) {
        chosen = c
        break
      }
    }

    this.idleRoutine = chosen.id
    this.idleRoutineTime = 0
    this.idleRoutineDuration =
      chosen.minDuration + Math.random() * (chosen.maxDuration - chosen.minDuration)

    if (this.mixer && this.clips.length > 0) {
      const routineIdx = matchIdleRoutineClip(this.clipNames, chosen.id)
      const baseIdleIdx = matchAnimationClipForState(this.clipNames, 'idle')
      if (routineIdx >= 0 && routineIdx !== baseIdleIdx) {
        this.idleRoutineHasDedicatedClip = true
        this.playClipByIndex(routineIdx, true, 0.55)
      } else {
        this.idleRoutineHasDedicatedClip = chosen.id === 'breathe'
        if (baseIdleIdx >= 0) {
          this.playClipByIndex(baseIdleIdx, true, 0.55)
        }
      }
    } else {
      this.idleRoutineHasDedicatedClip = false
    }
  }

  private applyScale(): void {
    const s = this.baseNormalizedScale * this.userScale
    this.root.scale.set(s, s, s)
    for (const item of this.managedMeshes) {
      if (item.outlineMesh) {
        const mat = item.outlineMesh.material as THREE.ShaderMaterial
        item.outlineMesh.visible = applyShaderStyleToOutline(mat, this.shaderMode, {
          userScale: this.userScale,
          baseWidth: 0.0032,
          isUnlitSource: item.isUnlitSource
        })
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

    if (this.currentState === 'idle') {
      this.stepIdleScheduler(dt)
    }

    if (this.expressionRemainingSec > 0) {
      this.expressionRemainingSec = Math.max(0, this.expressionRemainingSec - dt)
      if (this.expressionRemainingSec === 0) {
        this.explicitExpression = null
      }
    }

    // Resolve semantic active expression (explicit override > Manbo-parity auto expression)
    const autoExpr = resolveGlbAutoExpression(
      this.currentState,
      this.idleRoutine,
      this.idleRoutineTime,
      this.idleRoutineDuration,
      this.stateTime
    )
    const activeExpr: PetExpressionId = this.explicitExpression ?? autoExpr
    this.currentExpression = activeExpr

    // Natural auto-blinking (with occasional cute double-blink) when eyes are open
    if (this.blinkRemainingSec > 0) {
      this.blinkRemainingSec = Math.max(0, this.blinkRemainingSec - dt)
      if (this.blinkRemainingSec === 0 && this.doubleBlinkPending) {
        this.doubleBlinkPending = false
        this.blinkTimer = 0
        this.nextBlinkSec = 0.16
      }
    } else if (BLINKABLE_EXPRESSIONS.has(activeExpr)) {
      this.blinkTimer += dt
      if (this.blinkTimer >= this.nextBlinkSec) {
        this.blinkTimer = 0
        this.blinkRemainingSec = 0.125
        if (Math.random() < 0.18 && this.nextBlinkSec > 0.5) {
          this.doubleBlinkPending = true
        } else {
          this.nextBlinkSec = 2.6 + Math.random() * 2.8
        }
      }
    } else {
      this.blinkTimer = 0
      this.doubleBlinkPending = false
    }

    const isBlinkingNow = this.blinkRemainingSec > 0 && BLINKABLE_EXPRESSIONS.has(activeExpr)
    this.applyFaceExpressionVisual(activeExpr, dt, isBlinkingNow)

    // Restore ONLY bones we offset on the previous frame back to their exact post-mixer pose
    // BEFORE mixer.update(dt): this preserves Three.js PropertyMixer dirty-check optimization
    // (ZERO loop-wrap head snaps!) while guaranteeing unkeyframed bones never accumulate deltas!
    if (this.appliedNeckLook && this.neckBone) {
      this.neckBone.quaternion.copy(this.neckPreLookQuat)
      this.appliedNeckLook = false
    }
    if (this.appliedHeadLook && this.headBone) {
      this.headBone.quaternion.copy(this.headPreLookQuat)
      this.appliedHeadLook = false
    }

    if (this.mixer) {
      this.mixer.update(dt)
    }

    if (this.neckBone) this.neckPreLookQuat.copy(this.neckBone.quaternion)
    if (this.headBone) this.headPreLookQuat.copy(this.headBone.quaternion)

    if (this.shaderMode === 'cyber-holo') {
      for (const item of this.managedMeshes) {
        syncToonMaterialTime(item.toonMaterial, this.globalTime)
        if (item.outlineMesh) {
          syncToonMaterialTime(item.outlineMesh.material, this.globalTime)
        }
      }
    }

    // Smooth character-space head & neck cursor tracking + organic idle routine head accents
    const allowHeadFollow =
      headFollowsCursor &&
      this.currentState !== 'sleep' &&
      this.currentState !== 'hurt' &&
      this.currentState !== 'dance'
    const followWeight =
      !allowHeadFollow
        ? 0
        : this.currentState === 'idle' && this.idleRoutine === 'look_around'
          ? 0.45
          : 1.0
    const goalYaw = allowHeadFollow
      ? Math.max(-0.48, Math.min(0.48, this.targetHeadYaw)) * followWeight
      : 0
    const goalPitch = allowHeadFollow
      ? Math.max(-0.28, Math.min(0.32, this.targetHeadPitch)) * followWeight
      : 0
    const lookLerp = 1 - Math.exp(-dt * 8.0)
    this.smoothHeadYaw += (goalYaw - this.smoothHeadYaw) * lookLerp
    this.smoothHeadPitch += (goalPitch - this.smoothHeadPitch) * lookLerp

    // Gentle bell-curved procedural head accent for idle routines without a dedicated clip
    // (sin^2 envelope ensures 0 value AND 0 slope at boundaries -> zero abrupt head snaps!)
    let accentYaw = 0
    let accentPitch = 0
    let accentRoll = 0
    if (
      this.currentState === 'idle' &&
      !this.idleRoutineHasDedicatedClip &&
      this.idleRoutine !== 'breathe'
    ) {
      const u = Math.min(1, Math.max(0, this.idleRoutineTime / Math.max(0.5, this.idleRoutineDuration)))
      const env = Math.sin(u * Math.PI)
      const smoothEnv = env * env
      const ph = u * Math.PI * 2
      if (this.idleRoutine === 'playful_tilt') {
        accentYaw = Math.sin(ph) * 0.1 * smoothEnv
        accentPitch = -0.05 * smoothEnv
        accentRoll = 0.16 * smoothEnv
      } else if (this.idleRoutine === 'look_around') {
        accentYaw = Math.sin(ph) * 0.26 * smoothEnv
        accentRoll = Math.sin(ph) * 0.08 * smoothEnv
      } else if (this.idleRoutine === 'sway_hum') {
        accentYaw = Math.sin(ph) * 0.08 * smoothEnv
        accentRoll = Math.sin(ph) * 0.11 * smoothEnv
      } else if (this.idleRoutine === 'stretch') {
        accentPitch = -0.12 * smoothEnv
      } else if (this.idleRoutine === 'happy_bounce') {
        accentPitch = -0.05 * Math.abs(Math.sin(ph * 2)) * smoothEnv
        accentRoll = Math.sin(ph) * 0.12 * smoothEnv
      }
    }

    const totalYaw = this.smoothHeadYaw + accentYaw
    const totalPitch = this.smoothHeadPitch + accentPitch
    const totalRoll = -this.smoothHeadYaw * 0.1 + accentRoll

    if (this.headBone) {
      if (
        Math.abs(totalYaw) > 0.0006 ||
        Math.abs(totalPitch) > 0.0006 ||
        Math.abs(totalRoll) > 0.0006
      ) {
        if (this.neckBone) {
          applyCharacterSpaceLookDelta(
            this.neckBone,
            this.yawGroup,
            totalPitch * 0.25,
            totalYaw * 0.25,
            accentRoll * 0.25,
            this.lookScratch
          )
          this.appliedNeckLook = true
        }
        applyCharacterSpaceLookDelta(
          this.headBone,
          this.yawGroup,
          totalPitch * 0.72,
          totalYaw * 0.75,
          totalRoll * 0.75,
          this.lookScratch
        )
        this.appliedHeadLook = true
      }
    }

    // Procedural whole-body motion ONLY for unrigged/static GLBs or states without dedicated clips
    const useFullProcedural = !this.mixer || !this.hasDedicatedClipForState
    const proc = computeProceduralFallbackMotion(this.currentState, this.stateTime)
    const blend = useFullProcedural ? 1.0 : 0.0

    const breathScaleY = 1 + (proc.scaleY - 1) * blend
    const breathScaleXZ = 1 + (proc.scaleXZ - 1) * blend
    this.motionGroup.scale.set(breathScaleXZ, breathScaleY, breathScaleXZ)

    const fallbackHeadTiltX = !this.headBone && allowHeadFollow ? this.smoothHeadPitch * 0.22 : 0
    const fallbackHeadTiltY = !this.headBone && allowHeadFollow ? this.smoothHeadYaw * 0.28 : 0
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

  private applyFaceExpressionVisual(
    activeExpr: PetExpressionId,
    dt: number,
    isBlinkingNow: boolean
  ): void {
    // 1. Texture-swap expressions (instantaneous across all 6 shaders)
    // Dedicated PetExpr_blink closes ONLY the eyes with neutral mouth (ZERO accidental smile!)
    const useDedicatedBlink = isBlinkingNow && Boolean(this.blinkTexture)
    const fallbackBlinkExpr: PetExpressionId =
      isBlinkingNow && !useDedicatedBlink && this.expressionTextures.has('sleepy')
        ? 'sleepy'
        : activeExpr
    const visualKey = useDedicatedBlink ? '__blink__' : fallbackBlinkExpr

    if (
      this.faceTargets.length > 0 &&
      (this.expressionTextures.size > 0 || this.blinkTexture) &&
      this.appliedVisualKey !== visualKey
    ) {
      this.appliedVisualKey = visualKey
      const targetTex = useDedicatedBlink
        ? this.blinkTexture
        : (this.expressionTextures.get(fallbackBlinkExpr) ??
          (fallbackBlinkExpr === 'smile' ? this.expressionTextures.get('happy') : undefined) ??
          this.expressionTextures.get('normal') ??
          null)
      for (const ft of this.faceTargets) {
        const nextMap = targetTex ?? ft.baseMap
        if (ft.originalMat.map !== nextMap) {
          ft.originalMat.map = nextMap
          ft.originalMat.needsUpdate = true
        }
        const sm = ft.toonMat as THREE.ShaderMaterial
        if (sm.isShaderMaterial && sm.uniforms?.uMap) {
          sm.uniforms.uMap.value = nextMap
          if (sm.uniforms.uHasMap) sm.uniforms.uHasMap.value = Boolean(nextMap)
          if (sm.uniforms.uLinearMap) {
            sm.uniforms.uLinearMap.value = Boolean(
              nextMap && nextMap.colorSpace === THREE.SRGBColorSpace
            )
          }
        }
      }
    }

    // 2. Standard glTF morph target expressions & blinking
    const blinkAmount = isBlinkingNow ? 1 : 0
    if (this.morphMeshes.length > 0) {
      const morphLerp = 1 - Math.exp(-dt * 16)
      for (const mesh of this.morphMeshes) {
        const dict = mesh.morphTargetDictionary
        const infl = mesh.morphTargetInfluences
        if (!dict || !infl) continue
        for (const [name, idx] of Object.entries(dict)) {
          const target = resolveMorphTargetWeight(name, activeExpr, blinkAmount)
          infl[idx] = infl[idx] + (target - infl[idx]) * morphLerp
        }
      }
    }
  }

  public setScale(userScale: number): void {
    this.userScale = userScale
    this.applyScale()
  }

  public setShaderMode(mode: PetShaderMode): void {
    if (this.shaderMode === mode) return
    this.shaderMode = mode
    const stylized = isStylizedShaderMode(mode)
    for (const item of this.managedMeshes) {
      syncToonMaterialUniforms(item.toonMaterial, mode)
      item.mesh.material = stylized ? item.toonMaterial : item.originalMaterial
      if (item.outlineMesh) {
        const om = item.outlineMesh.material as THREE.ShaderMaterial
        item.outlineMesh.visible = applyShaderStyleToOutline(om, mode, {
          userScale: this.userScale,
          baseWidth: 0.0032,
          isUnlitSource: item.isUnlitSource
        })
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
    if (state === 'idle') {
      this.idleRoutine = 'breathe'
      this.idleRoutineTime = 0
      this.idleRoutineDuration = 5.5 + Math.random() * 3.0
      this.idleRoutineHasDedicatedClip = true
    }
    this.playMatchingClip(state, this.isLooping, state === 'idle' ? 0.42 : 0.28)
  }

  public getAnimation(): PetAnimState {
    return this.currentState
  }

  public setExpression(expr: PetExpressionId | null, durationSec = 9.0): void {
    if (!expr) {
      this.explicitExpression = null
      this.currentExpression = resolveGlbAutoExpression(
        this.currentState,
        this.idleRoutine,
        this.idleRoutineTime,
        this.idleRoutineDuration,
        this.stateTime
      )
      this.expressionRemainingSec = 0
      this.appliedVisualKey = null
      return
    }
    this.explicitExpression = expr
    this.currentExpression = expr
    this.expressionRemainingSec = Math.max(0.5, durationSec)
    this.appliedVisualKey = null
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
    if (this.blinkTexture || this.expressionTextures.has('sleepy') || this.morphMeshes.length > 0) {
      this.blinkRemainingSec = 0.125
      this.blinkTimer = 0
    }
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

    for (const cm of this.carrierMeshes) {
      const mats = Array.isArray(cm.material) ? cm.material : [cm.material]
      for (const m of mats) {
        if (m) disposeMaterialAndTextures(m, disposedMaterials, disposedTextures)
      }
      if (!disposedGeometries.has(cm.geometry)) {
        disposedGeometries.add(cm.geometry)
        cm.geometry.dispose()
      }
    }
    for (const tex of this.expressionTextures.values()) {
      if (!disposedTextures.has(tex)) {
        disposedTextures.add(tex)
        tex.dispose()
      }
    }
    if (this.blinkTexture && !disposedTextures.has(this.blinkTexture)) {
      disposedTextures.add(this.blinkTexture)
      this.blinkTexture.dispose()
    }

    this.managedMeshes = []
    this.carrierMeshes = []
    this.faceTargets = []
    this.morphMeshes = []
    this.expressionTextures.clear()
    this.blinkTexture = null
    this.headBone = null
    this.neckBone = null
    this.wristLBone = null
    this.wristRBone = null
    this.root.clear()
  }
}
