import type * as THREE from 'three'
import type {
  PetAnimState,
  PetDanceId,
  PetExpressionId,
  PetShaderMode
} from '../../../../shared/types'

export type BuiltinManboDescriptor = {
  kind: 'builtin-manbo'
}

export type CustomGlbDescriptor = {
  kind: 'custom-glb'
  id: string
  url: string
  name?: string
}

export type PetModelDescriptor = BuiltinManboDescriptor | CustomGlbDescriptor

export type PetModelKind = PetModelDescriptor['kind']

export interface PetDriverInitOptions {
  scale: number
  shaderMode: PetShaderMode
  defaultDance: PetDanceId
  customModelYawDeg: number
}

export interface PetDriverUpdateContext {
  dt: number
  headFollowsCursor: boolean
}

export interface PetDriverFrameOutput {
  animState: PetAnimState
  expression: PetExpressionId
  wholeBodyYOffset: number
}

/**
 * Strategy interface implemented by every desktop pet 3D model backend
 * (e.g. built-in Manbo FBX driver, custom user GLB driver, future VRM driver).
 */
export interface PetModelDriver {
  readonly kind: PetModelKind
  readonly modelKey: string
  readonly root: THREE.Group

  update(ctx: PetDriverUpdateContext): PetDriverFrameOutput
  setScale(userScale: number): void
  setShaderMode(mode: PetShaderMode): void
  setBaseYawDeg(deg: number): void
  setAnimation(state: PetAnimState, options?: { loop?: boolean; duration?: number }): void
  getAnimation(): PetAnimState
  setExpression(expr: PetExpressionId | null, durationSec?: number): void
  getExpression(): PetExpressionId
  setHeadLookTarget(yaw: number, pitch: number): void
  clearHeadLookTarget(): void
  loadDance(danceId: PetDanceId): Promise<void>
  forceBlink(): void

  /** Returns head world position if available, or null to fall back to default anchor */
  getHeadWorldPosition(out: THREE.Vector3): boolean
  /** Returns left & right wrist/hand world positions for cradling held files */
  getHandWorldPositions(leftOut: THREE.Vector3, rightOut: THREE.Vector3): boolean

  dispose(): void
}
