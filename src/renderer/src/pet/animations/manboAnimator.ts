import * as THREE from 'three'
import type { PetAnimState, PetExpressionId } from '@shared/types'
import { ManboFaceController } from './faceController'
import { type ParsedManboDance, sampleDanceChannel } from './manboDanceLoader'
import {
  IDLE_ROUTINES,
  type IdleRoutineId,
  type PoseMoodOutput,
  type PoseTargets,
  applyFingerCurls,
  buildActionPose,
  buildIdleRoutinePose
} from './manboPoses'
import {
  type BoneRigInfo,
  softClampQuatAngle,
  worldDegToParentSpace
} from './rigHelper'
import { ManboSecondaryPhysics } from './springPhysics'

const DEG = Math.PI / 180

interface AnimProps {
  defaultSpeed: number
  transitionDuration: number
  defaultLoop: boolean
  oneShotDuration: number
}

const ANIM_PROPS: Record<PetAnimState, AnimProps> = {
  idle: { defaultSpeed: 1.0, transitionDuration: 0.55, defaultLoop: true, oneShotDuration: 0 },
  walk: { defaultSpeed: 1.0, transitionDuration: 0.30, defaultLoop: true, oneShotDuration: 0 },
  run: { defaultSpeed: 1.15, transitionDuration: 0.25, defaultLoop: true, oneShotDuration: 0 },
  jump: { defaultSpeed: 1.0, transitionDuration: 0.18, defaultLoop: false, oneShotDuration: 2.0 },
  wave: { defaultSpeed: 1.0, transitionDuration: 0.28, defaultLoop: false, oneShotDuration: 2.8 },
  sit: { defaultSpeed: 0.9, transitionDuration: 0.45, defaultLoop: true, oneShotDuration: 0 },
  dance: { defaultSpeed: 1.0, transitionDuration: 0.38, defaultLoop: true, oneShotDuration: 0 },
  victory: { defaultSpeed: 1.0, transitionDuration: 0.24, defaultLoop: false, oneShotDuration: 2.6 },
  hurt: { defaultSpeed: 1.0, transitionDuration: 0.12, defaultLoop: false, oneShotDuration: 1.15 },
  sleep: { defaultSpeed: 0.7, transitionDuration: 0.80, defaultLoop: true, oneShotDuration: 0 },
  thinking: { defaultSpeed: 0.95, transitionDuration: 0.35, defaultLoop: true, oneShotDuration: 0 },
  talking: { defaultSpeed: 1.05, transitionDuration: 0.26, defaultLoop: true, oneShotDuration: 0 },
  hold_file: { defaultSpeed: 1.0, transitionDuration: 0.26, defaultLoop: true, oneShotDuration: 0 }
}

/**
 * Chibi-safe joint conditioning limits for baked adult-rig `.manbodance` tracks.
 * Soft hyperbolic clamping preserves rhythm and direction while preventing arms/torso/legs
 * from twisting backward or clipping through Manbo's large chibi head and hair.
 */
const CHIBI_DANCE_LIMITS: Record<string, { maxDeg: number; gain: number }> = {
  Hip: { maxDeg: 32, gain: 0.65 },
  Waist: { maxDeg: 28, gain: 0.52 },
  Chest: { maxDeg: 30, gain: 0.56 },
  Neck: { maxDeg: 20, gain: 0.55 },
  Head: { maxDeg: 28, gain: 0.68 },
  Shoulder_L: { maxDeg: 28, gain: 0.45 },
  Shoulder_R: { maxDeg: 28, gain: 0.45 },
  Arm_L: { maxDeg: 82, gain: 0.76 },
  Arm_R: { maxDeg: 82, gain: 0.76 },
  Elbow_L: { maxDeg: 92, gain: 0.72 },
  Elbow_R: { maxDeg: 92, gain: 0.72 },
  Wrist_L: { maxDeg: 38, gain: 0.62 },
  Wrist_R: { maxDeg: 38, gain: 0.62 },
  Thigh_L: { maxDeg: 40, gain: 0.56 },
  Thigh_R: { maxDeg: 40, gain: 0.56 },
  Knee_L: { maxDeg: 58, gain: 0.74 },
  Knee_R: { maxDeg: 58, gain: 0.74 },
  Ankle_L: { maxDeg: 28, gain: 0.58 },
  Ankle_R: { maxDeg: 28, gain: 0.58 }
}

interface SolvedPose {
  /** Final local quaternion per bone name (already combined with bind pose) */
  quats: Map<string, THREE.Quaternion>
  /** Optional local position override per bone name (already combined with bind pos) */
  positions: Map<string, THREE.Vector3>
  mood: PoseMoodOutput
}

function easeInOutCubic(v: number): number {
  const t = Math.max(0, Math.min(1, v))
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
}

export class ManboAnimator {
  private rigByName = new Map<string, BoneRigInfo>()
  private secondaryPhysics = new ManboSecondaryPhysics()
  private faceController = new ManboFaceController()

  // Main animation state machine
  public currentState: PetAnimState = 'idle'
  private prevState: PetAnimState = 'idle'
  private localTime = 0
  private prevLocalTime = 0
  private globalTime = 0
  private transitionTime = 0
  private transitionDuration = 0.45
  private inTransition = false
  private isLooping = true
  private oneShotDuration = 0
  private speedMultiplier = 1.0

  // Multi-routine automatic idle switcher
  private idleRoutine: IdleRoutineId = 'breathe'
  private prevIdleRoutine: IdleRoutineId = 'breathe'
  private idleRoutineTime = 0
  private prevIdleRoutineTime = 0
  private idleRoutineDuration = 7.5
  private prevIdleRoutineDuration = 7.5
  private idleBlendTime = 1.0
  private readonly idleBlendDuration = 0.75

  // External baked dance + channel health flags
  private externalDance: ParsedManboDance | null = null
  private danceStaticKnees = false
  private danceStaticThighs = false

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

  // Velocity tracking for natural secondary physics follow-through
  private currentWholeBodyY = 0
  private prevWholeBodyY = 0
  private prevHeadYawEff = 0
  private prevHeadPitchEff = 0
  private prevBodyYawEff = 0

  // Reusable scratch objects (zero per-frame allocations in hot loops)
  private scratchPos = new THREE.Vector3()
  private scratchQuat = new THREE.Quaternion()
  private scratchScale = new THREE.Vector3(1, 1, 1)
  private scratchTmpVec = new THREE.Vector3()
  private scratchEuler = new THREE.Euler(0, 0, 0, 'YXZ')
  private scratchParentDelta = new THREE.Quaternion()

  public bindModel(root: THREE.Object3D): void {
    this.rigByName.clear()
    root.updateMatrixWorld(true)

    root.traverse((obj) => {
      if ((obj as THREE.Bone).isBone) {
        const bone = obj as THREE.Bone
        // FBXLoader attaches zero-offset clone child bones with the SAME name under each real
        // armature bone when multiple SkinnedMeshes share one FBX armature. Driving only the
        // canonical parent bone keeps every mesh 1x in exact lockstep.
        if (bone.parent && bone.parent.name === bone.name) {
          return
        }
        if (this.rigByName.has(bone.name)) {
          return
        }

        const bindWorldQ = new THREE.Quaternion()
        bone.getWorldQuaternion(bindWorldQ)
        const parentBindWorldQ = new THREE.Quaternion()
        if (bone.parent) {
          bone.parent.getWorldQuaternion(parentBindWorldQ)
        }

        this.rigByName.set(bone.name, {
          bone,
          bindPos: bone.position.clone(),
          bindQuat: bone.quaternion.clone(),
          bindScale: bone.scale.clone(),
          parentBindWorldQ,
          parentBindWorldQInv: parentBindWorldQ.clone().invert(),
          bindWorldQ,
          bindWorldQInv: bindWorldQ.clone().invert()
        })
      }
    })

    this.secondaryPhysics.bind(this.rigByName)
    this.faceController.bindModel(root)
  }

  public setExpression(expr: PetExpressionId | null, durationSec = 9.0): void {
    this.faceController.setOverrideExpression(expr, durationSec)
    if (expr === 'surprised' || expr === 'happy' || expr === 'starry') {
      this.secondaryPhysics.triggerEarTwitch('both')
    }
  }

  public getExpression(): PetExpressionId {
    return this.faceController.getEffectiveExpression()
  }

  public setExternalDance(dance: ParsedManboDance | null): void {
    this.externalDance = dance
    this.danceStaticKnees = false
    this.danceStaticThighs = false
    if (dance) {
      const chMap = new Map(dance.channels.map((c) => [c.boneName, c]))
      const kl = chMap.get('Knee_L')
      const kr = chMap.get('Knee_R')
      const tl = chMap.get('Thigh_L')
      const tr = chMap.get('Thigh_R')
      this.danceStaticKnees = (!kl || kl.count <= 2) && (!kr || kr.count <= 2)
      this.danceStaticThighs = (!tl || tl.count <= 2) && (!tr || tr.count <= 2)
    }
  }

  public setHeadLookTarget(yawRad: number, pitchRad: number): void {
    this.targetHeadYaw = Math.max(-30 * DEG, Math.min(30 * DEG, yawRad))
    this.targetHeadPitch = Math.max(-16 * DEG, Math.min(20 * DEG, pitchRad))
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
    this.secondaryPhysics.triggerEarTwitch('both')
  }

  public triggerEarTwitch(side: 'L' | 'R' | 'both' = 'both'): void {
    this.secondaryPhysics.triggerEarTwitch(side)
  }

  public getActiveIdleRoutine(): IdleRoutineId {
    return this.idleRoutine
  }

  public setState(nextState: PetAnimState, options?: { loop?: boolean; duration?: number }): void {
    if (this.currentState === nextState && this.isLooping && nextState !== 'idle') return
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

    if (nextState === 'idle') {
      // Return smoothly to calm breathing before cycling into playful idle variations
      this.prevIdleRoutine = this.idleRoutine
      this.prevIdleRoutineTime = this.idleRoutineTime
      this.prevIdleRoutineDuration = this.idleRoutineDuration
      this.idleRoutine = 'breathe'
      this.idleRoutineTime = 0
      this.idleRoutineDuration = 5.5 + Math.random() * 3.5
      this.idleBlendTime = this.idleBlendDuration
    }
  }

  public getWholeBodyYOffset(): number {
    return this.currentWholeBodyY
  }

  public update(dt: number, headFollowsCursor: boolean): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt))
    this.globalTime += safeDt
    this.localTime += safeDt * this.speedMultiplier
    this.prevLocalTime += safeDt

    // 1. Auto-return to idle after one-shot animations finish
    if (!this.isLooping && this.oneShotDuration > 0 && this.localTime >= this.oneShotDuration) {
      this.setState('idle', { loop: true })
    }

    // 2. Step state-transition crossfade
    let stateBlend = 1.0
    if (this.inTransition) {
      this.transitionTime += safeDt
      if (this.transitionTime >= this.transitionDuration) {
        this.inTransition = false
        stateBlend = 1.0
      } else {
        stateBlend = easeInOutCubic(this.transitionTime / this.transitionDuration)
      }
    }

    // 3. Step multi-routine idle scheduler when idling
    if (this.currentState === 'idle') {
      this.stepIdleScheduler(safeDt)
    }

    // 4. Blink state machine
    this.updateBlink(safeDt)

    // 5. Solve current (and previous if transitioning) full-body bone poses
    const curSolved = this.solveStatePose(this.currentState, this.localTime)
    let finalMood = curSolved.mood

    if (this.inTransition && stateBlend < 0.999) {
      const prevSolved = this.solveStatePose(this.prevState, this.prevLocalTime)
      this.applyBlendedSolvedPoses(prevSolved, curSolved, stateBlend)
      finalMood = this.lerpMood(prevSolved.mood, curSolved.mood, stateBlend)
    } else {
      this.applySingleSolvedPose(curSolved)
    }

    // 6. Apply smooth cursor head-follow & blink brow drop on top of solved Head/Brows
    this.applyHeadFollowAndBrows(headFollowsCursor, safeDt)

    // 7. Compute body/head motion cues & drive real-time secondary physics (ears, hair, ribbons, skirt)
    this.prevWholeBodyY = this.currentWholeBodyY
    this.currentWholeBodyY = finalMood.wholeBodyY

    const bodyYVel = (this.currentWholeBodyY - this.prevWholeBodyY) / safeDt

    let headYawEff = 0
    let headPitchEff = 0
    let headRollEff = 0
    const headRig = this.rigByName.get('Head')
    if (headRig) {
      // Measure head delta relative to bind pose in world space
      this.scratchQuat.copy(headRig.bone.quaternion).multiply(
        this.scratchParentDelta.copy(headRig.bindQuat).invert()
      )
      // Transform parent-space delta into world space
      this.scratchQuat
        .premultiply(headRig.parentBindWorldQ)
        .multiply(headRig.parentBindWorldQInv)
      this.scratchEuler.setFromQuaternion(this.scratchQuat, 'YXZ')
      headYawEff = this.scratchEuler.y
      headPitchEff = this.scratchEuler.x
      headRollEff = this.scratchEuler.z
    }

    let bodyYawEff = 0
    const hipRig = this.rigByName.get('Hip')
    if (hipRig) {
      this.scratchQuat.copy(hipRig.bone.quaternion).multiply(
        this.scratchParentDelta.copy(hipRig.bindQuat).invert()
      )
      this.scratchQuat
        .premultiply(hipRig.parentBindWorldQ)
        .multiply(hipRig.parentBindWorldQInv)
      this.scratchEuler.setFromQuaternion(this.scratchQuat, 'YXZ')
      bodyYawEff = this.scratchEuler.y
    }

    // Wrap angle differences cleanly across +-PI (important during 360° pirouettes!)
    const wrapDiff = (a: number, b: number) => {
      let d = a - b
      while (d > Math.PI) d -= Math.PI * 2
      while (d < -Math.PI) d += Math.PI * 2
      return d
    }

    const headYawVel = wrapDiff(headYawEff, this.prevHeadYawEff) / safeDt
    const headPitchVel = wrapDiff(headPitchEff, this.prevHeadPitchEff) / safeDt
    const bodyYawVel = wrapDiff(bodyYawEff, this.prevBodyYawEff) / safeDt

    this.prevHeadYawEff = headYawEff
    this.prevHeadPitchEff = headPitchEff
    this.prevBodyYawEff = bodyYawEff

    this.secondaryPhysics.update({
      dt: safeDt,
      time: this.globalTime,
      headYawVel,
      headPitchVel,
      headRoll: headRollEff,
      bodyYawVel,
      bodyYVel,
      skirtFlare: finalMood.skirtFlare,
      sitSkirtLift: finalMood.sitSkirtLift,
      earPerk: finalMood.earPerk,
      earExcitement: finalMood.earExcitement
    })

    // 8. Sync official UV-atlas facial expressions, authentic anime blinking & talking lip-sync
    this.faceController.setAutoExpression(this.resolveAutoExpression())
    this.faceController.update(safeDt, this.eyeOpenness, this.currentState === 'talking')
  }

  private resolveAutoExpression(): PetExpressionId {
    switch (this.currentState) {
      case 'idle': {
        switch (this.idleRoutine) {
          case 'breathe':
            return 'normal'
          case 'sway_hum':
            return 'smile'
          case 'look_around':
            return 'thinking'
          case 'stretch': {
            const u = this.idleRoutineTime / Math.max(0.5, this.idleRoutineDuration)
            return u > 0.25 && u < 0.72 ? 'shy' : 'smile'
          }
          case 'ear_groom':
            return 'smug'
          case 'tiptoe_bounce':
            return 'starry'
        }
        return 'normal'
      }
      case 'wave':
        return 'happy'
      case 'victory':
        return Math.floor(this.localTime * 1.1) % 2 === 0 ? 'starry' : 'happy'
      case 'jump':
        return 'happy'
      case 'sit':
        return 'smile'
      case 'sleep':
        return 'sleepy'
      case 'thinking':
        return 'thinking'
      case 'talking':
        return 'normal'
      case 'hold_file':
        return this.localTime < 2.2 ? 'starry' : 'smile'
      case 'hurt':
        return this.localTime < 0.45 ? 'surprised' : 'cry'
      case 'run':
        return 'happy'
      case 'walk':
        return 'normal'
      case 'dance': {
        const phase = Math.floor(this.localTime / 2.2) % 3
        if (phase === 0) return 'happy'
        if (phase === 1) return 'starry'
        return 'smile'
      }
    }
  }

  private stepIdleScheduler(dt: number): void {
    this.idleRoutineTime += dt
    this.prevIdleRoutineTime += dt
    if (this.idleBlendTime < this.idleBlendDuration) {
      this.idleBlendTime = Math.min(this.idleBlendDuration, this.idleBlendTime + dt)
    }

    if (this.idleRoutineTime >= this.idleRoutineDuration) {
      this.pickNextIdleRoutine()
    }
  }

  private pickNextIdleRoutine(): void {
    // Alternate nicely between calm breathing and expressive little idle behaviors
    const candidates = IDLE_ROUTINES.filter((r) => {
      if (r.id === this.idleRoutine) return false
      // After an expressive routine, gently favor returning to calm breathe ~50% of the time
      return true
    })

    let totalW = 0
    for (const c of candidates) {
      totalW += this.idleRoutine !== 'breathe' && c.id === 'breathe' ? c.weight * 1.45 : c.weight
    }

    let roll = Math.random() * totalW
    let chosen = candidates[0] ?? IDLE_ROUTINES[0]
    for (const c of candidates) {
      const w = this.idleRoutine !== 'breathe' && c.id === 'breathe' ? c.weight * 1.45 : c.weight
      roll -= w
      if (roll <= 0) {
        chosen = c
        break
      }
    }

    this.prevIdleRoutine = this.idleRoutine
    this.prevIdleRoutineTime = this.idleRoutineTime
    this.prevIdleRoutineDuration = this.idleRoutineDuration

    this.idleRoutine = chosen.id
    this.idleRoutineTime = 0
    this.idleRoutineDuration =
      chosen.minDuration + Math.random() * (chosen.maxDuration - chosen.minDuration)
    this.idleBlendTime = 0

    if (chosen.id === 'ear_groom' || chosen.id === 'look_around') {
      this.secondaryPhysics.triggerEarTwitch(Math.random() < 0.5 ? 'L' : 'R')
    }
  }

  private solveStatePose(state: PetAnimState, t: number): SolvedPose {
    if (state === 'idle') {
      const curTargets: PoseTargets = {}
      const curMood = buildIdleRoutinePose(
        this.idleRoutine,
        this.idleRoutineTime,
        this.idleRoutineDuration,
        curTargets
      )
      applyFingerCurls(curTargets, curMood.fingerCurlL, curMood.fingerCurlR)
      const curSolved = this.targetsToSolvedPose(curTargets, curMood)

      if (this.idleBlendTime < this.idleBlendDuration) {
        const alpha = easeInOutCubic(this.idleBlendTime / this.idleBlendDuration)
        const prevTargets: PoseTargets = {}
        const prevMood = buildIdleRoutinePose(
          this.prevIdleRoutine,
          this.prevIdleRoutineTime,
          this.prevIdleRoutineDuration,
          prevTargets
        )
        applyFingerCurls(prevTargets, prevMood.fingerCurlL, prevMood.fingerCurlR)
        const prevSolved = this.targetsToSolvedPose(prevTargets, prevMood)
        return this.blendTwoSolvedPoses(prevSolved, curSolved, alpha)
      }
      return curSolved
    }

    if (state === 'dance' && this.externalDance && this.externalDance.channels.length > 0) {
      return this.solveBakedDancePose(t, this.externalDance)
    }

    const targets: PoseTargets = {}
    const mood = buildActionPose(state, t, targets)
    applyFingerCurls(targets, mood.fingerCurlL, mood.fingerCurlR)
    return this.targetsToSolvedPose(targets, mood)
  }

  private targetsToSolvedPose(targets: PoseTargets, mood: PoseMoodOutput): SolvedPose {
    const quats = new Map<string, THREE.Quaternion>()
    const positions = new Map<string, THREE.Vector3>()

    for (const [name, deg] of Object.entries(targets)) {
      const rig = this.rigByName.get(name)
      if (!rig) continue
      const parentDelta = worldDegToParentSpace(rig, deg.p, deg.y, deg.r)
      const localQ = parentDelta.multiply(rig.bindQuat).normalize()
      quats.set(name, localQ)
    }

    return { quats, positions, mood }
  }

  /**
   * Solve external baked `.manbodance` with chibi-aware joint conditioning,
   * automatic static-leg synthesis (for `mmd1` / `walk`), soft fingers, and dynamic secondary mood.
   */
  private solveBakedDancePose(t: number, dance: ParsedManboDance): SolvedPose {
    const quats = new Map<string, THREE.Quaternion>()
    const positions = new Map<string, THREE.Vector3>()

    const ticks = ((t * dance.ticksPerSecond) % dance.duration + dance.duration) % dance.duration
    let hipBounceY = 0

    for (const ch of dance.channels) {
      const rig = this.rigByName.get(ch.boneName)
      if (!rig) continue
      if (this.danceStaticKnees && (ch.boneName === 'Knee_L' || ch.boneName === 'Knee_R')) {
        continue
      }
      if (this.danceStaticThighs && (ch.boneName === 'Thigh_L' || ch.boneName === 'Thigh_R')) {
        continue
      }

      sampleDanceChannel(ch, ticks, this.scratchPos, this.scratchQuat, this.scratchScale)

      // Condition baked joint rotation for chibi proportions (prevents giant-head/arm clipping
      // and extreme 170° backward torso twists while keeping full rhythmic character!)
      const limit = CHIBI_DANCE_LIMITS[ch.boneName]
      const conditioned = limit
        ? softClampQuatAngle(this.scratchQuat, limit.maxDeg * DEG, limit.gain, new THREE.Quaternion())
        : this.scratchQuat.clone()

      const localQ = rig.bindQuat.clone().multiply(conditioned).normalize()
      quats.set(ch.boneName, localQ)

      if (ch.hasTranslation) {
        // Keep vertical groove bounce lively while gently centering horizontal drift
        const tx = ch.boneName === 'Hip' ? this.scratchPos.x * 0.32 : this.scratchPos.x * 0.6
        const ty = ch.boneName === 'Hip' ? this.scratchPos.y * 0.85 : this.scratchPos.y * 0.6
        const tz = ch.boneName === 'Hip' ? this.scratchPos.z * 0.32 : this.scratchPos.z * 0.6
        this.scratchTmpVec.set(tx, ty, tz).applyQuaternion(rig.bindQuat)
        positions.set(ch.boneName, rig.bindPos.clone().add(this.scratchTmpVec))
        if (ch.boneName === 'Hip') {
          hipBounceY = Math.max(-0.04, Math.min(0.06, this.scratchTmpVec.y * 0.5))
        }
      }
    }

    // Synthesize natural rhythmic leg motion if the baked track had frozen MMD IK knees/thighs
    const synthTargets: PoseTargets = {}
    if (this.danceStaticThighs) {
      // e.g. `walk` baked file had static thighs & knees -> supply clean walking legs
      const phase = t * 5.2
      const s = Math.sin(phase)
      const c = Math.cos(phase)
      synthTargets.Thigh_L = { p: -s * 20, y: 4, r: 2.5 }
      synthTargets.Thigh_R = { p: s * 20, y: -4, r: -2.5 }
      synthTargets.Knee_L = { p: Math.max(4, 26 * Math.max(0, c) + Math.max(0, s) * 12), y: 0, r: 0 }
      synthTargets.Knee_R = { p: Math.max(4, 26 * Math.max(0, -c) + Math.max(0, -s) * 12), y: 0, r: 0 }
    } else if (this.danceStaticKnees) {
      // e.g. `mmd1` had static knees -> add musical knee flex synced to beat
      const bounce = Math.abs(Math.sin(t * 4.2))
      synthTargets.Knee_L = { p: 6 + bounce * 18, y: 0, r: 0 }
      synthTargets.Knee_R = { p: 6 + (1 - bounce) * 18, y: 0, r: 0 }
    }

    // Always add soft cute finger curl during baked dances so palms aren't stiff flat paddles
    applyFingerCurls(synthTargets, 0.24, 0.24)

    for (const [name, deg] of Object.entries(synthTargets)) {
      const rig = this.rigByName.get(name)
      if (!rig) continue
      const parentDelta = worldDegToParentSpace(rig, deg.p, deg.y, deg.r)
      quats.set(name, parentDelta.multiply(rig.bindQuat).normalize())
    }

    const groovePulse = Math.abs(Math.sin(t * 4.1))
    const mood: PoseMoodOutput = {
      wholeBodyY: dance.hasRootMotion ? hipBounceY * 0.35 : groovePulse * 0.025,
      skirtFlare: 0.32 + groovePulse * 0.25,
      sitSkirtLift: 0,
      earPerk: 0.45 + groovePulse * 0.15,
      earExcitement: 0.65,
      fingerCurlL: 0.24,
      fingerCurlR: 0.24
    }

    return { quats, positions, mood }
  }

  private blendTwoSolvedPoses(a: SolvedPose, b: SolvedPose, alpha: number): SolvedPose {
    const quats = new Map<string, THREE.Quaternion>()
    const positions = new Map<string, THREE.Vector3>()

    const allQuatKeys = new Set<string>([...a.quats.keys(), ...b.quats.keys()])
    for (const name of allQuatKeys) {
      const rig = this.rigByName.get(name)
      if (!rig) continue
      const qa = a.quats.get(name) ?? rig.bindQuat
      const qb = b.quats.get(name) ?? rig.bindQuat
      quats.set(name, qa.clone().slerp(qb, alpha).normalize())
    }

    const allPosKeys = new Set<string>([...a.positions.keys(), ...b.positions.keys()])
    for (const name of allPosKeys) {
      const rig = this.rigByName.get(name)
      if (!rig) continue
      const pa = a.positions.get(name) ?? rig.bindPos
      const pb = b.positions.get(name) ?? rig.bindPos
      positions.set(name, pa.clone().lerp(pb, alpha))
    }

    return { quats, positions, mood: this.lerpMood(a.mood, b.mood, alpha) }
  }

  private lerpMood(a: PoseMoodOutput, b: PoseMoodOutput, t: number): PoseMoodOutput {
    const lerp = (x: number, y: number) => x + (y - x) * t
    return {
      wholeBodyY: lerp(a.wholeBodyY, b.wholeBodyY),
      skirtFlare: lerp(a.skirtFlare, b.skirtFlare),
      sitSkirtLift: lerp(a.sitSkirtLift, b.sitSkirtLift),
      earPerk: lerp(a.earPerk, b.earPerk),
      earExcitement: lerp(a.earExcitement, b.earExcitement),
      fingerCurlL: lerp(a.fingerCurlL, b.fingerCurlL),
      fingerCurlR: lerp(a.fingerCurlR, b.fingerCurlR)
    }
  }

  private applySingleSolvedPose(solved: SolvedPose): void {
    for (const [name, rig] of this.rigByName.entries()) {
      const q = solved.quats.get(name)
      const p = solved.positions.get(name)
      rig.bone.position.copy(p ?? rig.bindPos)
      rig.bone.quaternion.copy(q ?? rig.bindQuat)
      rig.bone.scale.copy(rig.bindScale)
    }
  }

  private applyBlendedSolvedPoses(a: SolvedPose, b: SolvedPose, alpha: number): void {
    for (const [name, rig] of this.rigByName.entries()) {
      const qa = a.quats.get(name) ?? rig.bindQuat
      const qb = b.quats.get(name) ?? rig.bindQuat
      rig.bone.quaternion.copy(qa).slerp(qb, alpha).normalize()

      const pa = a.positions.get(name) ?? rig.bindPos
      const pb = b.positions.get(name) ?? rig.bindPos
      rig.bone.position.copy(pa).lerp(pb, alpha)
      rig.bone.scale.copy(rig.bindScale)
    }
  }

  private applyHeadFollowAndBrows(headFollowsCursor: boolean, dt: number): void {
    const allowFollow =
      headFollowsCursor &&
      this.currentState !== 'sleep' &&
      this.currentState !== 'hurt' &&
      this.currentState !== 'dance'

    const followWeight =
      !allowFollow
        ? 0
        : this.currentState === 'idle' && this.idleRoutine === 'look_around'
          ? 0.45
          : 1.0

    const goalYaw = this.targetHeadYaw * followWeight
    const goalPitch = this.targetHeadPitch * followWeight
    const smooth = 1 - Math.exp(-dt * 8.5)
    this.currentHeadYaw += (goalYaw - this.currentHeadYaw) * smooth
    this.currentHeadPitch += (goalPitch - this.currentHeadPitch) * smooth

    if (Math.abs(this.currentHeadYaw) > 0.001 || Math.abs(this.currentHeadPitch) > 0.001) {
      // Distribute cursor gaze organically across Neck (30%) and Head (70%)!
      const neckRig = this.rigByName.get('Neck')
      if (neckRig) {
        worldDegToParentSpace(
          neckRig,
          (this.currentHeadPitch / DEG) * 0.3,
          (this.currentHeadYaw / DEG) * 0.3,
          0,
          this.scratchParentDelta
        )
        neckRig.bone.quaternion.premultiply(this.scratchParentDelta).normalize()
      }
      const headRig = this.rigByName.get('Head')
      if (headRig) {
        worldDegToParentSpace(
          headRig,
          (this.currentHeadPitch / DEG) * 0.7,
          (this.currentHeadYaw / DEG) * 0.7,
          -(this.currentHeadYaw / DEG) * 0.12, // Tiny charming head tilt when looking aside!
          this.scratchParentDelta
        )
        headRig.bone.quaternion.premultiply(this.scratchParentDelta).normalize()
      }
    }

    // Subtle expressive brow drop on blink / sleep
    const browDropDeg = (1.0 - this.eyeOpenness) * 5.0
    if (browDropDeg > 0.05) {
      for (const bName of ['M_Mayu_L', 'M_Mayu_R']) {
        const rig = this.rigByName.get(bName)
        if (!rig) continue
        worldDegToParentSpace(rig, browDropDeg, 0, 0, this.scratchParentDelta)
        rig.bone.quaternion.premultiply(this.scratchParentDelta).normalize()
      }
    }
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
        this.nextBlinkTime = 2.4 + Math.random() * 4.0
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

  public dispose(): void {
    this.faceController.dispose()
    this.rigByName.clear()
    this.externalDance = null
  }
}
