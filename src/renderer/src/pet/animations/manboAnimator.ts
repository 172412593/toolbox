import * as THREE from 'three'
import type { PetAnimState } from '@shared/types'
import { type ParsedManboDance, sampleDanceChannel } from './manboDanceLoader'

const BONES = {
  armL: 'Arm_L',
  armR: 'Arm_R',
  foreArmL: 'Elbow_L',
  foreArmR: 'Elbow_R',
  wristL: 'Wrist_L',
  wristR: 'Wrist_R',
  thighL: 'Thigh_L',
  thighR: 'Thigh_R',
  calfL: 'Knee_L',
  calfR: 'Knee_R',
  head: 'Head',
  spine: 'Chest',
  root: 'Hip',
  eye: 'M_Eye',
  mayuL: 'M_Mayu_L',
  mayuR: 'M_Mayu_R'
} as const

interface AnimProps {
  defaultSpeed: number
  transitionDuration: number
  defaultLoop: boolean
  oneShotDuration: number
}

const ANIM_PROPS: Record<PetAnimState, AnimProps> = {
  idle: { defaultSpeed: 1.0, transitionDuration: 0.45, defaultLoop: true, oneShotDuration: 0 },
  walk: { defaultSpeed: 1.0, transitionDuration: 0.25, defaultLoop: true, oneShotDuration: 0 },
  run: { defaultSpeed: 1.2, transitionDuration: 0.2, defaultLoop: true, oneShotDuration: 0 },
  jump: { defaultSpeed: 1.0, transitionDuration: 0.15, defaultLoop: false, oneShotDuration: 2.0 },
  wave: { defaultSpeed: 1.0, transitionDuration: 0.2, defaultLoop: false, oneShotDuration: 2.6 },
  sit: { defaultSpeed: 0.8, transitionDuration: 0.4, defaultLoop: true, oneShotDuration: 0 },
  dance: { defaultSpeed: 1.0, transitionDuration: 0.3, defaultLoop: true, oneShotDuration: 0 },
  victory: { defaultSpeed: 1.0, transitionDuration: 0.2, defaultLoop: false, oneShotDuration: 2.5 },
  hurt: { defaultSpeed: 1.0, transitionDuration: 0.1, defaultLoop: false, oneShotDuration: 1.1 },
  sleep: { defaultSpeed: 0.5, transitionDuration: 0.75, defaultLoop: true, oneShotDuration: 0 },
  thinking: { defaultSpeed: 0.85, transitionDuration: 0.3, defaultLoop: true, oneShotDuration: 0 },
  talking: { defaultSpeed: 1.15, transitionDuration: 0.2, defaultLoop: true, oneShotDuration: 0 }
}

interface BindTransform {
  position: THREE.Vector3
  quaternion: THREE.Quaternion
  scale: THREE.Vector3
}

interface PoseOverride {
  mode: 'pivot' | 'direct'
  position: THREE.Vector3
  quaternion: THREE.Quaternion
  scale: THREE.Vector3
}

interface EyeVertexEntry {
  mesh: THREE.SkinnedMesh
  index: number
  baseY: number
  baseZ: number
  influence: number
}

const DEG = Math.PI / 180
const AXIS_X = new THREE.Vector3(1, 0, 0)
const AXIS_Y = new THREE.Vector3(0, 1, 0)
const AXIS_Z = new THREE.Vector3(0, 0, 1)

function smoothstep01(v: number): number {
  const c = Math.max(0, Math.min(1, v))
  return c * c * (3 - 2 * c)
}

function qRx(rad: number): THREE.Quaternion {
  return new THREE.Quaternion().setFromAxisAngle(AXIS_X, rad)
}
function qRy(rad: number): THREE.Quaternion {
  return new THREE.Quaternion().setFromAxisAngle(AXIS_Y, rad)
}
function qRz(rad: number): THREE.Quaternion {
  return new THREE.Quaternion().setFromAxisAngle(AXIS_Z, rad)
}
function mulQ(...qs: THREE.Quaternion[]): THREE.Quaternion {
  const out = new THREE.Quaternion()
  for (const q of qs) out.multiply(q)
  return out
}

function makePivotPose(quat: THREE.Quaternion, pos?: THREE.Vector3): PoseOverride {
  return {
    mode: 'pivot',
    position: pos ? pos.clone() : new THREE.Vector3(),
    quaternion: quat,
    scale: new THREE.Vector3(1, 1, 1)
  }
}

export class ManboAnimator {
  private bonesByName = new Map<string, THREE.Bone[]>()
  private bindPose = new Map<THREE.Bone, BindTransform>()
  private eyeVertices: EyeVertexEntry[] = []
  private eyeMeshes = new Set<THREE.SkinnedMesh>()
  private lastEyeOpenness = 1.0

  // Animation state machine
  public currentState: PetAnimState = 'idle'
  private prevState: PetAnimState = 'idle'
  private localTime = 0
  private prevLocalTime = 0
  private transitionTime = 0
  private transitionDuration = 0.35
  private inTransition = false
  private isLooping = true
  private oneShotDuration = 0
  private speedMultiplier = 1.0

  // External baked dance
  private externalDance: ParsedManboDance | null = null

  // Blink system
  private blinkTimer = 0
  private nextBlinkTime = 2.6
  private isBlinking = false
  private blinkProgress = 0
  private readonly blinkDuration = 0.15
  public eyeOpenness = 1.0

  // Smooth cursor head tracking
  private targetHeadYaw = 0
  private targetHeadPitch = 0
  private currentHeadYaw = 0
  private currentHeadPitch = 0

  // Reusable scratch objects (avoid per-frame GC churn)
  private scratchPos = new THREE.Vector3()
  private scratchQuat = new THREE.Quaternion()
  private scratchScale = new THREE.Vector3(1, 1, 1)
  private scratchTmpVec = new THREE.Vector3()
  private scratchFinalQuat = new THREE.Quaternion()
  private scratchPrevPose = new Map<string, PoseOverride>()
  private scratchCurPose = new Map<string, PoseOverride>()

  public bindModel(root: THREE.Object3D): void {
    this.bonesByName.clear()
    this.bindPose.clear()
    this.eyeVertices = []
    this.eyeMeshes.clear()

    const skinnedMeshes: THREE.SkinnedMesh[] = []

    root.traverse((obj) => {
      if ((obj as THREE.Bone).isBone) {
        const bone = obj as THREE.Bone
        // FBXLoader attaches zero-offset clone child bones with the SAME name under each real
        // armature bone when multiple SkinnedMeshes share one FBX armature. Driving only the
        // canonical parent bone ensures every mesh moves 1x in exact lockstep without 2x doubling.
        if (bone.parent && bone.parent.name === bone.name) {
          return
        }
        const list = this.bonesByName.get(bone.name)
        if (list) list.push(bone)
        else this.bonesByName.set(bone.name, [bone])

        this.bindPose.set(bone, {
          position: bone.position.clone(),
          quaternion: bone.quaternion.clone(),
          scale: bone.scale.clone()
        })
      }
      if ((obj as THREE.SkinnedMesh).isSkinnedMesh) {
        skinnedMeshes.push(obj as THREE.SkinnedMesh)
      }
    })

    // Collect vertices influenced by M_Eye bone for authentic eyelid blink displacement
    for (const mesh of skinnedMeshes) {
      const skeleton = mesh.skeleton
      if (!skeleton) continue
      const eyeBoneIdx = skeleton.bones.findIndex((b) => b.name === BONES.eye)
      if (eyeBoneIdx < 0) continue

      const posAttr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined
      const idxAttr = mesh.geometry.getAttribute('skinIndex') as THREE.BufferAttribute | undefined
      const wAttr = mesh.geometry.getAttribute('skinWeight') as THREE.BufferAttribute | undefined
      if (!posAttr || !idxAttr || !wAttr) continue

      for (let i = 0; i < posAttr.count; i++) {
        let eyeW = 0
        for (let k = 0; k < 4; k++) {
          const bIdx = Math.round(idxAttr.getComponent(i, k))
          if (bIdx === eyeBoneIdx) {
            eyeW = wAttr.getComponent(i, k)
            break
          }
        }
        if (eyeW > 0.05) {
          this.eyeVertices.push({
            mesh,
            index: i,
            baseY: posAttr.getY(i),
            baseZ: posAttr.getZ(i),
            influence: eyeW
          })
          this.eyeMeshes.add(mesh)
        }
      }
    }
  }

  public setExternalDance(dance: ParsedManboDance | null): void {
    this.externalDance = dance
  }

  public setHeadLookTarget(yawRad: number, pitchRad: number): void {
    this.targetHeadYaw = Math.max(-34 * DEG, Math.min(34 * DEG, yawRad))
    this.targetHeadPitch = Math.max(-18 * DEG, Math.min(22 * DEG, pitchRad))
  }

  public clearHeadLookTarget(): void {
    this.targetHeadYaw = 0
    this.targetHeadPitch = 0
  }

  public forceBlink(): void {
    if (!this.isBlinking) {
      this.isBlinking = true
      this.blinkProgress = 0
      this.blinkTimer = 0
    }
  }

  public setState(nextState: PetAnimState, options?: { loop?: boolean; duration?: number }): void {
    if (this.currentState === nextState && this.isLooping) return
    const props = ANIM_PROPS[nextState] ?? ANIM_PROPS.idle

    this.prevState = this.currentState
    this.prevLocalTime = this.localTime
    this.currentState = nextState
    this.transitionDuration = props.transitionDuration
    this.speedMultiplier = props.defaultSpeed
    this.isLooping = options?.loop !== undefined ? options.loop : props.defaultLoop
    this.oneShotDuration =
      options?.duration !== undefined ? options.duration : props.oneShotDuration
    this.localTime = 0
    this.inTransition = true
    this.transitionTime = 0
  }

  public getWholeBodyYOffset(): number {
    const cur = this.computeWholeBodyYOffset(this.currentState, this.localTime)
    if (!this.inTransition) return cur
    const blend = smoothstep01(this.transitionTime / Math.max(0.001, this.transitionDuration))
    const prev = this.computeWholeBodyYOffset(this.prevState, this.prevLocalTime)
    return prev * (1 - blend) + cur * blend
  }

  private computeWholeBodyYOffset(state: PetAnimState, t: number): number {
    switch (state) {
      case 'sit':
        return -0.2
      case 'sleep':
        return -0.18
      case 'jump': {
        const cycle = ((t % 2.0) + 2.0) % 2.0
        if (cycle < 0.3) return -0.1 * smoothstep01(cycle / 0.3)
        if (cycle < 0.6) return -0.1 + 0.28 * smoothstep01((cycle - 0.3) / 0.3)
        if (cycle < 1.5) return 0.18 + 0.14 * Math.sin(((cycle - 0.6) / 0.9) * Math.PI)
        return 0.18 * (1 - smoothstep01((cycle - 1.5) / 0.5))
      }
      case 'victory':
        return 0.07 * Math.abs(Math.sin(t * 4.0))
      case 'hurt':
        return -0.07
      case 'dance':
        if (this.externalDance?.hasRootMotion) return 0
        return 0.04 * Math.abs(Math.sin(t * 4.0))
      default:
        return 0
    }
  }

  public update(dtRaw: number, headFollowsCursor: boolean): void {
    const dt = Math.min(Math.max(dtRaw, 0), 0.05)

    // 1. Update blink cycle
    this.updateBlink(dt)

    // 2. Update transition & animation timer
    if (this.inTransition) {
      this.transitionTime += dt
      this.prevLocalTime += dt * (ANIM_PROPS[this.prevState]?.defaultSpeed ?? 1)
      if (this.transitionTime >= this.transitionDuration) {
        this.inTransition = false
        this.transitionTime = this.transitionDuration
      }
    }

    this.localTime += dt * this.speedMultiplier
    if (!this.isLooping && this.oneShotDuration > 0 && this.localTime >= this.oneShotDuration) {
      this.setState('idle', { loop: true })
    }

    // 3. Build current pose overrides
    this.scratchCurPose.clear()
    this.buildPoseForState(this.currentState, this.localTime, this.scratchCurPose)

    // 4. Blend with previous pose during transition
    if (this.inTransition) {
      this.scratchPrevPose.clear()
      this.buildPoseForState(this.prevState, this.prevLocalTime, this.scratchPrevPose)
      const alpha = smoothstep01(this.transitionTime / Math.max(0.001, this.transitionDuration))
      this.applyBlendedPoses(this.scratchPrevPose, this.scratchCurPose, alpha, headFollowsCursor, dt)
    } else {
      this.applySinglePose(this.scratchCurPose, headFollowsCursor, dt)
    }

    // 5. Apply eyelid vertex blink
    this.applyEyeVertexBlink()
  }

  private updateBlink(dt: number): void {
    if (this.currentState === 'sleep') {
      this.eyeOpenness = 0.05
      return
    }
    this.blinkTimer += dt
    if (this.isBlinking) {
      this.blinkProgress += dt / this.blinkDuration
      if (this.blinkProgress >= 1.0) {
        this.isBlinking = false
        this.blinkProgress = 0
        this.eyeOpenness = 1.0
        this.blinkTimer = 0
        this.nextBlinkTime = 2.0 + Math.random() * 4.0
      } else {
        this.eyeOpenness = (Math.cos(this.blinkProgress * Math.PI * 2) + 1.0) * 0.5
      }
    } else {
      if (this.blinkTimer >= this.nextBlinkTime) {
        this.isBlinking = true
        this.blinkProgress = 0
      }
      this.eyeOpenness = 1.0
    }
  }

  private applyEyeVertexBlink(): void {
    if (this.eyeVertices.length === 0) return
    if (Math.abs(this.eyeOpenness - this.lastEyeOpenness) < 0.002) return
    this.lastEyeOpenness = this.eyeOpenness

    const closeAmount = 1.0 - this.eyeOpenness
    // Model coordinates are ~100x normalized units (BBox height ~118), so 0.04 in normalized units = ~4.0 in local units
    // Checking manbo-pet: maxZOffset = 0.04 in raw FBX units (with flipZDirection = true -> -0.04)
    const zMove = -0.04 * closeAmount

    for (const ev of this.eyeVertices) {
      const posAttr = ev.mesh.geometry.getAttribute('position') as THREE.BufferAttribute
      posAttr.setZ(ev.index, closeAmount <= 0.001 ? ev.baseZ : ev.baseZ + zMove * ev.influence)
    }
    for (const mesh of this.eyeMeshes) {
      const posAttr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute
      posAttr.needsUpdate = true
    }
  }

  private applySinglePose(
    poseMap: Map<string, PoseOverride>,
    headFollowsCursor: boolean,
    dt: number
  ): void {
    const headFollowQ = this.computeHeadFollowQuat(headFollowsCursor, dt)
    const browDrop = (1.0 - this.eyeOpenness) * 0.15

    for (const [name, bones] of this.bonesByName.entries()) {
      const ov = poseMap.get(name)
      const isHead = name === BONES.head && headFollowQ !== null
      const isBrow = (name === BONES.mayuL || name === BONES.mayuR) && browDrop > 0.001

      for (const bone of bones) {
        const bind = this.bindPose.get(bone)
        if (!bind) continue

        if (!ov && !isHead && !isBrow) {
          bone.position.copy(bind.position)
          bone.quaternion.copy(bind.quaternion)
          bone.scale.copy(bind.scale)
          continue
        }

        if (ov && ov.mode === 'direct') {
          // Baked .manbodance channel: local = bindLocal * directLocal
          this.scratchTmpVec.copy(ov.position).applyQuaternion(bind.quaternion)
          bone.position.copy(bind.position).add(this.scratchTmpVec)
          bone.quaternion.copy(bind.quaternion).multiply(ov.quaternion)
          bone.scale.copy(bind.scale).multiply(ov.scale)
        } else {
          // Procedural pivot override: local = T(bindPos) * over * R_bind * S_bind
          bone.position.copy(bind.position)
          if (ov) bone.position.add(ov.position)
          this.scratchFinalQuat.copy(ov ? ov.quaternion : this.scratchQuat.identity())
          if (isBrow) {
            this.scratchFinalQuat.premultiply(qRx(browDrop))
          }
          bone.quaternion.copy(this.scratchFinalQuat).multiply(bind.quaternion)
          bone.scale.copy(bind.scale)
          if (ov) bone.scale.multiply(ov.scale)
        }

        if (isHead && headFollowQ) {
          bone.quaternion.premultiply(headFollowQ)
        }
      }
    }
  }

  private applyBlendedPoses(
    prevMap: Map<string, PoseOverride>,
    curMap: Map<string, PoseOverride>,
    alpha: number,
    headFollowsCursor: boolean,
    dt: number
  ): void {
    const headFollowQ = this.computeHeadFollowQuat(headFollowsCursor, dt)
    const browDrop = (1.0 - this.eyeOpenness) * 0.15
    const qPrev = new THREE.Quaternion()
    const qCur = new THREE.Quaternion()
    const pPrev = new THREE.Vector3()
    const pCur = new THREE.Vector3()
    const sPrev = new THREE.Vector3()
    const sCur = new THREE.Vector3()

    for (const [name, bones] of this.bonesByName.entries()) {
      const ovPrev = prevMap.get(name)
      const ovCur = curMap.get(name)
      const isHead = name === BONES.head && headFollowQ !== null
      const isBrow = (name === BONES.mayuL || name === BONES.mayuR) && browDrop > 0.001

      for (const bone of bones) {
        const bind = this.bindPose.get(bone)
        if (!bind) continue

        if (!ovPrev && !ovCur && !isHead && !isBrow) {
          bone.position.copy(bind.position)
          bone.quaternion.copy(bind.quaternion)
          bone.scale.copy(bind.scale)
          continue
        }

        // Resolve prev bone-local transform
        if (ovPrev?.mode === 'direct') {
          this.scratchTmpVec.copy(ovPrev.position).applyQuaternion(bind.quaternion)
          pPrev.copy(bind.position).add(this.scratchTmpVec)
          qPrev.copy(bind.quaternion).multiply(ovPrev.quaternion)
          sPrev.copy(bind.scale).multiply(ovPrev.scale)
        } else if (ovPrev) {
          pPrev.copy(bind.position).add(ovPrev.position)
          qPrev.copy(ovPrev.quaternion).multiply(bind.quaternion)
          sPrev.copy(bind.scale).multiply(ovPrev.scale)
        } else {
          pPrev.copy(bind.position)
          qPrev.copy(bind.quaternion)
          sPrev.copy(bind.scale)
        }

        // Resolve current bone-local transform
        if (ovCur?.mode === 'direct') {
          this.scratchTmpVec.copy(ovCur.position).applyQuaternion(bind.quaternion)
          pCur.copy(bind.position).add(this.scratchTmpVec)
          qCur.copy(bind.quaternion).multiply(ovCur.quaternion)
          sCur.copy(bind.scale).multiply(ovCur.scale)
        } else if (ovCur) {
          pCur.copy(bind.position).add(ovCur.position)
          qCur.copy(ovCur.quaternion).multiply(bind.quaternion)
          sCur.copy(bind.scale).multiply(ovCur.scale)
        } else {
          pCur.copy(bind.position)
          qCur.copy(bind.quaternion)
          sCur.copy(bind.scale)
        }

        bone.position.lerpVectors(pPrev, pCur, alpha)
        bone.quaternion.slerpQuaternions(qPrev, qCur, alpha)
        bone.scale.lerpVectors(sPrev, sCur, alpha)

        if (isBrow) {
          bone.quaternion.premultiply(qRx(browDrop))
        }
        if (isHead && headFollowQ) {
          bone.quaternion.premultiply(headFollowQ)
        }
      }
    }
  }

  private computeHeadFollowQuat(enabled: boolean, dt: number): THREE.Quaternion | null {
    const active = enabled && this.currentState !== 'sleep' && this.currentState !== 'dance'
    const goalYaw = active ? this.targetHeadYaw : 0
    const goalPitch = active ? this.targetHeadPitch : 0
    const factor = 1 - Math.exp(-dt * 10.0)
    this.currentHeadYaw += (goalYaw - this.currentHeadYaw) * factor
    this.currentHeadPitch += (goalPitch - this.currentHeadPitch) * factor

    if (Math.abs(this.currentHeadYaw) < 0.001 && Math.abs(this.currentHeadPitch) < 0.001) {
      return null
    }
    return mulQ(qRy(this.currentHeadYaw), qRx(this.currentHeadPitch))
  }

  // ==========================================================================
  // 12 Procedural States + Baked .manbodance Sampler (Ported from manbo-pet)
  // ==========================================================================

  private buildPoseForState(state: PetAnimState, t: number, out: Map<string, PoseOverride>): void {
    switch (state) {
      case 'idle':
        this.buildIdle(t, out)
        break
      case 'walk':
        this.buildWalkRun(t, false, out)
        break
      case 'run':
        this.buildWalkRun(t, true, out)
        break
      case 'jump':
        this.buildJump(t, out)
        break
      case 'wave':
        this.buildWave(t, out)
        break
      case 'sit':
        this.buildSit(out)
        break
      case 'dance':
        if (!this.buildExternalDance(t, out)) {
          this.buildProceduralDance(t, out)
        }
        break
      case 'victory':
        this.buildVictory(t, out)
        break
      case 'hurt':
        this.buildHurt(t, out)
        break
      case 'sleep':
        this.buildSleep(t, out)
        break
      case 'thinking':
        this.buildThinking(t, out)
        break
      case 'talking':
        this.buildTalking(t, out)
        break
      default:
        this.buildIdle(t, out)
    }
  }

  private buildIdle(t: number, out: Map<string, PoseOverride>): void {
    const breathMain = Math.sin(t * 1.9) * 0.035
    const breathSub = Math.sin(t * 2.7 + 0.8) * 0.015
    const deepPhase = (t * 0.12) % 1.0
    const deepBreath = deepPhase > 0.75 ? Math.sin((deepPhase - 0.75) * 4 * Math.PI) * 0.025 : 0
    const breathe = breathMain + breathSub + deepBreath

    const bodySway = Math.sin(t * 0.45) * 0.03 + Math.sin(t * 0.28 + 1.2) * 0.015

    out.set(BONES.spine, makePivotPose(mulQ(qRy(bodySway * 0.8), qRx(breathe * 1.2))))

    // Relaxed idol standing arms beside body (not T-pose)
    const baseArm = -52 * DEG
    const armL = baseArm + Math.sin(t * 1.9 + 0.3) * 0.04 + Math.sin(t * 0.4 + 0.8) * 0.03
    const armR = baseArm + Math.sin(t * 1.9 + 0.5) * 0.04 + Math.sin(t * 0.35 + 2.1) * 0.03
    out.set(BONES.armL, makePivotPose(mulQ(qRx(armL), qRz(8 * DEG))))
    out.set(BONES.armR, makePivotPose(mulQ(qRx(armR), qRz(-8 * DEG))))

    const foreBend = 12 * DEG
    out.set(BONES.foreArmL, makePivotPose(qRx(foreBend + Math.sin(t * 0.5 + 0.2) * 0.06)))
    out.set(BONES.foreArmR, makePivotPose(qRx(foreBend + Math.sin(t * 0.55 + 0.7) * 0.06)))

    out.set(BONES.root, makePivotPose(qRy(Math.sin(t * 0.6) * 0.02)))

    const kneeBend = 6 * DEG
    const legSway = Math.sin(t * 0.5 + 0.5) * 0.04
    out.set(BONES.thighL, makePivotPose(qRx(-kneeBend + legSway)))
    out.set(BONES.thighR, makePivotPose(qRx(-kneeBend * 0.8 - legSway * 0.7)))

    const lookAround = Math.sin(t * 0.18) * 0.15
    const headBob = Math.sin(t * 1.9) * 0.04
    const headTilt = Math.sin(t * 0.25 + 0.9) * 0.08
    out.set(BONES.head, makePivotPose(mulQ(qRy(lookAround), qRx(headBob), qRz(headTilt))))

    out.set(BONES.wristL, makePivotPose(qRz(Math.sin(t * 0.7 + 0.3) * 0.1)))
    out.set(BONES.wristR, makePivotPose(qRz(-Math.sin(t * 0.75 + 0.8) * 0.1)))
  }

  private buildWalkRun(t: number, isRunning: boolean, out: Map<string, PoseOverride>): void {
    const freq = isRunning ? 2.2 : 1.0
    const phase = t * freq * Math.PI * 2
    const armAmp = (isRunning ? 55 : 30) * DEG
    const legAmp = (isRunning ? 65 : 35) * DEG

    const armPhaseL = phase - 0.15
    const armPhaseR = phase + 0.15
    out.set(BONES.armL, makePivotPose(qRz(Math.sin(armPhaseL) * armAmp)))
    out.set(BONES.armR, makePivotPose(qRz(-Math.sin(armPhaseR) * armAmp)))
    out.set(BONES.foreArmL, makePivotPose(qRx(Math.sin(armPhaseL - 0.3) * armAmp * 0.4 + 10 * DEG)))
    out.set(BONES.foreArmR, makePivotPose(qRx(-Math.sin(armPhaseR - 0.3) * armAmp * 0.4 + 10 * DEG)))

    out.set(BONES.thighL, makePivotPose(qRx(-Math.sin(phase) * legAmp)))
    out.set(BONES.thighR, makePivotPose(qRx(Math.sin(phase) * legAmp)))

    const kneeL = Math.max(0, Math.sin(phase + Math.PI))
    const kneeR = Math.max(0, Math.sin(phase))
    out.set(BONES.calfL, makePivotPose(qRx(kneeL * legAmp * 0.9)))
    out.set(BONES.calfR, makePivotPose(qRx(kneeR * legAmp * 0.9)))

    if (isRunning) {
      const twist = Math.sin(phase) * 5 * DEG
      const bob = Math.sin(phase * 2) * 3 * DEG
      out.set(BONES.spine, makePivotPose(mulQ(qRx(18 * DEG + bob), qRy(twist))))
      out.set(BONES.head, makePivotPose(mulQ(qRy(-twist * 0.7), qRx(-5 * DEG))))
    } else {
      const twist = Math.sin(phase) * 3 * DEG
      const bob = Math.sin(phase * 2) * 1.5 * DEG
      out.set(BONES.spine, makePivotPose(mulQ(qRx(bob), qRy(twist))))
      out.set(BONES.head, makePivotPose(qRy(-twist * 0.5)))
    }
  }

  private buildJump(t: number, out: Map<string, PoseOverride>): void {
    const cycle = ((t % 2.0) + 2.0) % 2.0
    const maxArm = 55 * DEG
    if (cycle < 0.3) {
      const c = cycle / 0.3
      out.set(BONES.thighL, makePivotPose(qRx(45 * DEG * c)))
      out.set(BONES.thighR, makePivotPose(qRx(45 * DEG * c)))
      out.set(BONES.calfL, makePivotPose(qRx(60 * DEG * c)))
      out.set(BONES.calfR, makePivotPose(qRx(60 * DEG * c)))
      out.set(BONES.armL, makePivotPose(qRz(-30 * DEG * c)))
      out.set(BONES.armR, makePivotPose(qRz(30 * DEG * c)))
    } else if (cycle < 0.6) {
      const j = (cycle - 0.3) / 0.3
      out.set(BONES.thighL, makePivotPose(qRx(-30 * DEG * j)))
      out.set(BONES.thighR, makePivotPose(qRx(-30 * DEG * j)))
      out.set(BONES.calfL, makePivotPose(qRx(10 * DEG)))
      out.set(BONES.calfR, makePivotPose(qRx(10 * DEG)))
      out.set(BONES.armL, makePivotPose(qRz(-maxArm * j)))
      out.set(BONES.armR, makePivotPose(qRz(maxArm * j)))
    } else if (cycle < 1.5) {
      out.set(BONES.thighL, makePivotPose(qRx(-30 * DEG)))
      out.set(BONES.thighR, makePivotPose(qRx(-30 * DEG)))
      out.set(BONES.armL, makePivotPose(qRz(-maxArm)))
      out.set(BONES.armR, makePivotPose(qRz(maxArm)))
    } else {
      const land = (cycle - 1.5) / 0.5
      out.set(BONES.thighL, makePivotPose(qRx(30 * DEG * (1 - land))))
      out.set(BONES.thighR, makePivotPose(qRx(30 * DEG * (1 - land))))
      out.set(BONES.calfL, makePivotPose(qRx(40 * DEG * (1 - land))))
      out.set(BONES.calfR, makePivotPose(qRx(40 * DEG * (1 - land))))
    }
  }

  private buildWave(t: number, out: Map<string, PoseOverride>): void {
    const wave = Math.sin(t * 8.0) * 15 * DEG
    out.set(BONES.armR, makePivotPose(qRz(-55 * DEG)))
    out.set(BONES.foreArmR, makePivotPose(qRz(-20 * DEG + wave)))
    out.set(BONES.armL, makePivotPose(mulQ(qRx(-45 * DEG), qRz(10 * DEG))))
    out.set(BONES.spine, makePivotPose(qRy(Math.sin(t * 2.0) * 0.1)))
    out.set(BONES.head, makePivotPose(qRz(Math.sin(t * 4.0) * 4 * DEG)))
  }

  private buildSit(out: Map<string, PoseOverride>): void {
    out.set(BONES.thighL, makePivotPose(qRx(-90 * DEG)))
    out.set(BONES.thighR, makePivotPose(qRx(-90 * DEG)))
    out.set(BONES.calfL, makePivotPose(qRx(90 * DEG)))
    out.set(BONES.calfR, makePivotPose(qRx(90 * DEG)))
    out.set(BONES.armL, makePivotPose(mulQ(qRx(-35 * DEG), qRz(18 * DEG))))
    out.set(BONES.armR, makePivotPose(mulQ(qRx(-35 * DEG), qRz(-18 * DEG))))
    out.set(BONES.foreArmL, makePivotPose(qRx(-45 * DEG)))
    out.set(BONES.foreArmR, makePivotPose(qRx(-45 * DEG)))
    out.set(BONES.spine, makePivotPose(qRx(5 * DEG)))
    out.set(BONES.head, makePivotPose(qRx(10 * DEG)))
  }

  private buildProceduralDance(t: number, out: Map<string, PoseOverride>): void {
    const beat = t * 4.0
    const maxArm = 55 * DEG
    out.set(BONES.armL, makePivotPose(qRz(-maxArm + Math.sin(beat) * 15 * DEG)))
    out.set(BONES.armR, makePivotPose(qRz(maxArm - Math.sin(beat) * 15 * DEG)))
    out.set(BONES.foreArmL, makePivotPose(qRz(Math.sin(beat * 2) * 25 * DEG)))
    out.set(BONES.foreArmR, makePivotPose(qRz(-Math.sin(beat * 2) * 25 * DEG)))
    out.set(BONES.thighL, makePivotPose(qRx((-10 + Math.sin(beat) * 18) * DEG)))
    out.set(BONES.thighR, makePivotPose(qRx((-10 - Math.sin(beat) * 18) * DEG)))
    out.set(BONES.root, makePivotPose(qRy(Math.sin(t * 2.0) * 25 * DEG)))
    out.set(BONES.head, makePivotPose(qRx(Math.sin(beat * 2) * 10 * DEG)))
  }

  private buildExternalDance(t: number, out: Map<string, PoseOverride>): boolean {
    const dance = this.externalDance
    if (!dance || dance.channels.length === 0 || dance.duration <= 0) return false

    let ticks = (t * dance.ticksPerSecond) % dance.duration
    if (ticks < 0) ticks += dance.duration

    for (const ch of dance.channels) {
      if (!this.bonesByName.has(ch.boneName)) continue
      sampleDanceChannel(ch, ticks, this.scratchPos, this.scratchQuat, this.scratchScale)
      out.set(ch.boneName, {
        mode: 'direct',
        position: this.scratchPos.clone(),
        quaternion: this.scratchQuat.clone(),
        scale: this.scratchScale.clone()
      })
    }
    return out.size > 0
  }

  private buildVictory(t: number, out: Map<string, PoseOverride>): void {
    const bounce = Math.abs(Math.sin(t * 4.0)) * 0.1
    const maxArm = 55 * DEG
    out.set(BONES.armL, makePivotPose(qRz(-maxArm)))
    out.set(BONES.armR, makePivotPose(qRz(maxArm)))
    out.set(BONES.foreArmL, makePivotPose(qRz(-15 * DEG)))
    out.set(BONES.foreArmR, makePivotPose(qRz(15 * DEG)))
    out.set(BONES.thighL, makePivotPose(qRx((-20 + bounce * 100) * DEG)))
    out.set(BONES.thighR, makePivotPose(qRx((-20 + bounce * 100) * DEG)))
    out.set(BONES.calfL, makePivotPose(qRx(40 * DEG)))
    out.set(BONES.calfR, makePivotPose(qRx(40 * DEG)))
    out.set(BONES.head, makePivotPose(qRx(-10 * DEG)))
    out.set(BONES.spine, makePivotPose(qRy(Math.sin(t * 3.0) * 0.1)))
  }

  private buildHurt(t: number, out: Map<string, PoseOverride>): void {
    const shake = Math.sin(t * 30.0) * 0.15
    out.set(BONES.spine, makePivotPose(mulQ(qRx(20 * DEG), qRy(shake))))
    out.set(BONES.armL, makePivotPose(qRz(-45 * DEG + shake * 60 * DEG)))
    out.set(BONES.armR, makePivotPose(qRz(45 * DEG - shake * 60 * DEG)))
    out.set(BONES.head, makePivotPose(qRx(25 * DEG + shake * 30 * DEG)))
    out.set(BONES.thighL, makePivotPose(qRx(10 * DEG)))
    out.set(BONES.thighR, makePivotPose(qRx(10 * DEG)))
  }

  private buildSleep(t: number, out: Map<string, PoseOverride>): void {
    const breathe = Math.sin(t * 0.8) * 0.05
    const snore = Math.sin(t * 3.0) * 0.02 * (Math.sin(t * 0.5) > 0.8 ? 1 : 0)
    out.set(BONES.thighL, makePivotPose(qRx(-80 * DEG)))
    out.set(BONES.thighR, makePivotPose(qRx(-80 * DEG)))
    out.set(BONES.calfL, makePivotPose(qRx(85 * DEG)))
    out.set(BONES.calfR, makePivotPose(qRx(85 * DEG)))
    out.set(BONES.armL, makePivotPose(mulQ(qRx(-35 * DEG), qRz(26 * DEG + breathe * 10 * DEG))))
    out.set(BONES.armR, makePivotPose(mulQ(qRx(-35 * DEG), qRz(-26 * DEG - breathe * 10 * DEG))))
    out.set(BONES.head, makePivotPose(qRx(28 * DEG + snore * 5 * DEG)))
    out.set(BONES.spine, makePivotPose(qRx(10 * DEG + breathe * 5 * DEG)))
  }

  private buildThinking(t: number, out: Map<string, PoseOverride>): void {
    const ponder = Math.sin(t * 1.5)
    const scratch = Math.sin(t * 3.0)
    out.set(BONES.head, makePivotPose(mulQ(qRy(15 * DEG + ponder * 3 * DEG), qRx(5 * DEG))))
    out.set(BONES.armR, makePivotPose(qRz(-45 * DEG + scratch * 2 * DEG)))
    out.set(BONES.foreArmR, makePivotPose(mulQ(qRx(-90 * DEG), qRz(30 * DEG))))
    out.set(BONES.wristR, makePivotPose(qRy(20 * DEG)))
    out.set(BONES.armL, makePivotPose(mulQ(qRx(-45 * DEG), qRz(22 * DEG + ponder * 5 * DEG))))
    out.set(BONES.foreArmL, makePivotPose(qRx(-20 * DEG)))
    out.set(BONES.spine, makePivotPose(mulQ(qRy(ponder * 3 * DEG), qRx(2 * DEG))))
    out.set(BONES.thighL, makePivotPose(qRx((-5 + ponder * 2) * DEG)))
    out.set(BONES.thighR, makePivotPose(qRx((-8 - ponder * 2) * DEG)))
  }

  private buildTalking(t: number, out: Map<string, PoseOverride>): void {
    const speech = Math.sin(t * 8.0)
    const emphasis = Math.sin(t * 3.0)
    const nod = Math.sin(t * 6.0)
    out.set(BONES.armR, makePivotPose(mulQ(qRx(-30 * DEG), qRz(-32 * DEG + speech * 14 * DEG))))
    out.set(BONES.armL, makePivotPose(mulQ(qRx(-30 * DEG), qRz(24 * DEG - speech * 10 * DEG))))
    out.set(BONES.foreArmR, makePivotPose(qRx(-30 * DEG + speech * 18 * DEG)))
    out.set(BONES.foreArmL, makePivotPose(qRx(-20 * DEG - speech * 14 * DEG)))
    out.set(BONES.wristR, makePivotPose(qRy(speech * 22 * DEG)))
    out.set(BONES.wristL, makePivotPose(qRy(-speech * 18 * DEG)))
    out.set(BONES.head, makePivotPose(mulQ(qRx(3 * DEG + nod * 5 * DEG), qRy(emphasis * 5 * DEG))))
    out.set(BONES.spine, makePivotPose(qRx(-5 * DEG + emphasis * 3 * DEG)))
    out.set(
      BONES.root,
      makePivotPose(new THREE.Quaternion(), new THREE.Vector3(0, Math.abs(speech) * 0.008, 0))
    )
  }
}
