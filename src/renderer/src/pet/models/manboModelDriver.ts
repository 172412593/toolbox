import * as THREE from 'three'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import type {
  PetAnimState,
  PetDanceId,
  PetExpressionId,
  PetShaderMode
} from '../../../../shared/types'
import { ManboAnimator } from '../animations/manboAnimator'
import { loadManboDance } from '../animations/manboDanceLoader'
import {
  applyShaderStyleToMaterial,
  applyShaderStyleToOutline,
  createGenshinToonMaterial,
  createStandardPetMaterial,
  isFaceMaterialName,
  isStylizedShaderMode,
  shouldSkipOutlineForMaterial
} from '../shaders/genshinToon'
import type {
  BuiltinManboDescriptor,
  PetDriverFrameOutput,
  PetDriverInitOptions,
  PetDriverUpdateContext,
  PetModelDriver
} from './types'

interface ManagedManboMesh {
  mesh: THREE.SkinnedMesh
  origMat: THREE.Material | THREE.Material[] | null
  diffuseMap: THREE.Texture | null
  toonMat: THREE.ShaderMaterial
  stdMat: THREE.MeshStandardMaterial
  outlineMesh: THREE.SkinnedMesh | null
}

/**
 * Concrete Strategy for the built-in Manbo (model2.fbx) Uma Musume 3D pet.
 * Encapsulates FBX loading, Genshin Toon + outline shaders, UV expression atlases,
 * secondary spring physics, and MMD dance playback.
 */
export class ManboModelDriver implements PetModelDriver {
  public readonly kind = 'builtin-manbo' as const
  public readonly modelKey = 'builtin-manbo'
  public readonly root = new THREE.Group()

  private readonly animator = new ManboAnimator()
  private managedMeshes: ManagedManboMesh[] = []
  private headBone: THREE.Bone | null = null
  private wristLBone: THREE.Bone | null = null
  private wristRBone: THREE.Bone | null = null
  private shaderMode: PetShaderMode
  private userScale: number
  private activeDanceId: PetDanceId
  private shaderTime = 0
  private disposed = false

  private constructor(fbx: THREE.Group, options: PetDriverInitOptions) {
    this.shaderMode = options.shaderMode
    this.userScale = options.scale
    this.activeDanceId = options.defaultDance
    this.setupModel(fbx)
    void this.loadDance(this.activeDanceId)
  }

  public static async load(
    _descriptor: BuiltinManboDescriptor,
    options: PetDriverInitOptions
  ): Promise<ManboModelDriver> {
    const loader = new FBXLoader()
    const fbx = await loader.loadAsync('./pet/model2.fbx')
    return new ManboModelDriver(fbx, options)
  }

  private setupModel(fbx: THREE.Group): void {
    fbx.updateMatrixWorld(true)
    const box = new THREE.Box3().setFromObject(fbx)
    const center = new THREE.Vector3()
    box.getCenter(center)

    fbx.position.set(-center.x, -center.y, -center.z)
    this.root.add(fbx)
    this.applyScale()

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
        isFacialOverlay,
        shaderMode: this.shaderMode
      })
      toonMat.name = matName
      const stdMat = createStandardPetMaterial(diffuseMap, { isFacialOverlay })
      stdMat.name = matName
      mesh.userData.materialName = matName
      mesh.userData.toonMat = toonMat
      mesh.userData.stdMat = stdMat

      mesh.material = isStylizedShaderMode(this.shaderMode) ? toonMat : stdMat
      if (isFacialOverlay) {
        mesh.renderOrder = 2
      }

      let outlineMesh: THREE.SkinnedMesh | null = null
      if (!isFacialOverlay && mesh.parent && mesh.skeleton) {
        const outlineMat = createGenshinToonMaterial(diffuseMap, {
          isOutline: true,
          outlineWidth: 0.0038 * this.userScale,
          shaderMode: this.shaderMode
        })
        const outlineVisible = applyShaderStyleToOutline(outlineMat, this.shaderMode, {
          userScale: this.userScale,
          baseWidth: 0.0038,
          isUnlitSource: false
        })
        outlineMesh = new THREE.SkinnedMesh(mesh.geometry, outlineMat)
        outlineMesh.name = `${mesh.name}_outline`
        outlineMesh.frustumCulled = false
        outlineMesh.position.copy(mesh.position)
        outlineMesh.quaternion.copy(mesh.quaternion)
        outlineMesh.scale.copy(mesh.scale)
        outlineMesh.bind(mesh.skeleton, mesh.bindMatrix)
        outlineMesh.renderOrder = -1
        outlineMesh.visible = outlineVisible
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
    this.root.scale.set(s, s, s)
    for (const item of this.managedMeshes) {
      if (item.outlineMesh) {
        const mat = item.outlineMesh.material as THREE.ShaderMaterial
        item.outlineMesh.visible = applyShaderStyleToOutline(mat, this.shaderMode, {
          userScale: this.userScale,
          baseWidth: 0.0038,
          isUnlitSource: false
        })
      }
    }
  }

  public update(ctx: PetDriverUpdateContext): PetDriverFrameOutput {
    this.animator.update(ctx.dt, ctx.headFollowsCursor)
    if (this.shaderMode === 'cyber-holo') {
      this.shaderTime += ctx.dt
      for (const item of this.managedMeshes) {
        if (item.toonMat.uniforms?.uTime) {
          item.toonMat.uniforms.uTime.value = this.shaderTime
        }
        if (item.outlineMesh) {
          const om = item.outlineMesh.material as THREE.ShaderMaterial
          if (om.uniforms?.uTime) om.uniforms.uTime.value = this.shaderTime
        }
      }
    }
    return {
      animState: this.animator.currentState,
      expression: this.animator.getExpression(),
      wholeBodyYOffset: this.animator.getWholeBodyYOffset() * 0.74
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
      applyShaderStyleToMaterial(item.toonMat, mode)
      item.mesh.material = stylized ? item.toonMat : item.stdMat
      if (item.outlineMesh) {
        const om = item.outlineMesh.material as THREE.ShaderMaterial
        item.outlineMesh.visible = applyShaderStyleToOutline(om, mode, {
          userScale: this.userScale,
          baseWidth: 0.0038,
          isUnlitSource: false
        })
      }
    }
  }

  public setBaseYawDeg(_deg: number): void {
    // Built-in Manbo is authored facing +Z directly
  }

  public setAnimation(state: PetAnimState, options?: { loop?: boolean; duration?: number }): void {
    this.animator.setState(state, options)
  }

  public getAnimation(): PetAnimState {
    return this.animator.currentState
  }

  public setExpression(expr: PetExpressionId | null, durationSec = 9.0): void {
    this.animator.setExpression(expr, durationSec)
  }

  public getExpression(): PetExpressionId {
    return this.animator.getExpression()
  }

  public setHeadLookTarget(yaw: number, pitch: number): void {
    this.animator.setHeadLookTarget(yaw, pitch)
  }

  public clearHeadLookTarget(): void {
    this.animator.clearHeadLookTarget()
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

  public getHeadWorldPosition(out: THREE.Vector3): boolean {
    if (!this.headBone) return false
    this.headBone.getWorldPosition(out)
    out.y += 0.48 * this.userScale
    return true
  }

  public getHandWorldPositions(leftOut: THREE.Vector3, rightOut: THREE.Vector3): boolean {
    if (!this.wristLBone || !this.wristRBone) return false
    this.wristLBone.getWorldPosition(leftOut)
    this.wristRBone.getWorldPosition(rightOut)
    return true
  }

  public dispose(): void {
    this.disposed = true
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
    this.headBone = null
    this.wristLBone = null
    this.wristRBone = null
    this.root.clear()
  }
}
