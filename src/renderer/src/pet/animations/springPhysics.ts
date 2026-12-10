import * as THREE from 'three'
import { type BoneRigInfo, worldDeltaToParentSpace } from './rigHelper'

interface SecondaryBoneEntry {
  rig: BoneRigInfo
  /** Chain depth (0 = root segment, 1..3 = trailing segments with phase lag & wider sway) */
  depth: number
  /** Category determines stiffness, damping, and response cues */
  kind: 'hair' | 'ribbon' | 'skirt' | 'cloth'
  /** Normalized radial direction in XZ plane for radial skirt/cloth flare */
  radialX: number
  radialZ: number
  /** Slight per-strand phase offset so locks don't move as one solid block */
  phaseOffset: number
}

interface SpringAxis {
  value: number
  velocity: number
}

function stepSpring(
  axis: SpringAxis,
  target: number,
  stiffness: number,
  damping: number,
  dt: number
): number {
  const force = (target - axis.value) * stiffness - axis.velocity * damping
  axis.velocity += force * dt
  axis.value += axis.velocity * dt
  return axis.value
}

export interface SecondaryPhysicsContext {
  dt: number
  time: number
  headYawVel: number
  headPitchVel: number
  headRoll: number
  bodyYawVel: number
  bodyYVel: number
  /** 0..1 extra radial skirt flare (twirling, jumping, dancing) */
  skirtFlare: number
  /** 0..1 front skirt lift when sitting so thighs never clip skirt */
  sitSkirtLift: number
  /** Ear mood: >0 perked & alert, <0 droopy & sleepy/shy */
  earPerk: number
  /** Extra ear excitement flutter (victory, wave, dance) */
  earExcitement: number
}

const WORLD_X = new THREE.Vector3(1, 0, 0)
const WORLD_Z = new THREE.Vector3(0, 0, 1)
const _axis = new THREE.Vector3()
const _qWorld = new THREE.Quaternion()
const _qTmp = new THREE.Quaternion()
const _qParent = new THREE.Quaternion()
const _wp = new THREE.Vector3()

/**
 * Lightweight, zero-GC damped spring physics & expressive ear controller for Manbo's
 * secondary Uma Musume bones: horse ears, side/back hair curls, long red head ribbons,
 * chest ribbon, sleeves, mantle, and 9 skirt pleats.
 */
export class ManboSecondaryPhysics {
  private entries: SecondaryBoneEntry[] = []
  private earL1: BoneRigInfo | null = null
  private earL2: BoneRigInfo | null = null
  private earR1: BoneRigInfo | null = null
  private earR2: BoneRigInfo | null = null

  // Shared 2nd-order springs (fast & ultra-stable)
  private hairSwayX: SpringAxis = { value: 0, velocity: 0 }
  private hairSwayZ: SpringAxis = { value: 0, velocity: 0 }
  private hairBounce: SpringAxis = { value: 0, velocity: 0 }

  private ribbonSwayX: SpringAxis = { value: 0, velocity: 0 }
  private ribbonSwayZ: SpringAxis = { value: 0, velocity: 0 }

  private skirtSwayX: SpringAxis = { value: 0, velocity: 0 }
  private skirtSwayZ: SpringAxis = { value: 0, velocity: 0 }
  private skirtFlareSpring: SpringAxis = { value: 0, velocity: 0 }
  private sitLiftSpring: SpringAxis = { value: 0, velocity: 0 }

  private earPerkSpring: SpringAxis = { value: 0, velocity: 0 }
  private earBounceSpring: SpringAxis = { value: 0, velocity: 0 }

  // Independent cute random horse-ear twitch scheduler
  private twitchTimer = 1.8
  private twitchSide: 'L' | 'R' | 'both' = 'L'
  private twitchProgress = 1.0
  private twitchDuration = 0.28

  public bind(rigMap: Map<string, BoneRigInfo>): void {
    this.entries = []
    this.earL1 = rigMap.get('Ear_01_L') ?? null
    this.earL2 = rigMap.get('Ear_02_L') ?? null
    this.earR1 = rigMap.get('Ear_01_R') ?? null
    this.earR2 = rigMap.get('Ear_02_R') ?? null

    let idx = 0
    for (const [name, rig] of rigMap.entries()) {
      if (name.endsWith('_end') || name.includes('Handle')) continue

      let kind: SecondaryBoneEntry['kind'] | null = null
      if (name.startsWith('Sp_He_Hair')) kind = 'hair'
      else if (name.startsWith('Sp_He_Ribbon') || name.startsWith('Sp_Ch_Ribbon')) kind = 'ribbon'
      else if (name.startsWith('Sp_Hi_MSkirt')) kind = 'skirt'
      else if (name.startsWith('Sp_Ch_Mantle') || name.startsWith('Sp_Ao_Sleeve')) kind = 'cloth'

      if (!kind) continue

      const depthMatch = name.match(/_(\d{2})$/)
      const depth = depthMatch ? Number.parseInt(depthMatch[1], 10) : 0

      rig.bone.getWorldPosition(_wp)
      const radLen = Math.hypot(_wp.x, _wp.z)
      const radialX = radLen > 0.001 ? _wp.x / radLen : 0
      const radialZ = radLen > 0.001 ? _wp.z / radLen : 1

      this.entries.push({
        rig,
        depth,
        kind,
        radialX,
        radialZ,
        phaseOffset: (idx++ * 0.73) % (Math.PI * 2)
      })
    }
  }

  public triggerEarTwitch(side: 'L' | 'R' | 'both' = 'both'): void {
    this.twitchSide = side
    this.twitchProgress = 0
    this.twitchDuration = side === 'both' ? 0.32 : 0.24
    this.twitchTimer = 2.8 + Math.random() * 4.5
  }

  public update(ctx: SecondaryPhysicsContext): void {
    const dt = Math.min(0.04, Math.max(0.001, ctx.dt))
    const DEG = Math.PI / 180

    // 1. Step shared inertia springs driven by head/body motion
    const clamp = (v: number, lim: number) => Math.max(-lim, Math.min(lim, v))

    const targetHairX = clamp(
      -ctx.headYawVel * 0.14 - ctx.bodyYawVel * 0.12 - ctx.headRoll * 0.32,
      20 * DEG
    )
    const targetHairZ = clamp(
      -ctx.headPitchVel * 0.12 - ctx.bodyYVel * 0.45,
      16 * DEG
    )
    const hX = stepSpring(this.hairSwayX, targetHairX, 72, 9.5, dt)
    const hZ = stepSpring(this.hairSwayZ, targetHairZ, 72, 9.5, dt)
    const hBounce = stepSpring(this.hairBounce, clamp(-ctx.bodyYVel * 0.7, 14 * DEG), 95, 11, dt)

    // Ribbons are lighter & trail further behind motion
    const rX = stepSpring(this.ribbonSwayX, clamp(targetHairX * 1.45, 28 * DEG), 42, 6.2, dt)
    const rZ = stepSpring(this.ribbonSwayZ, clamp(targetHairZ * 1.35, 22 * DEG), 42, 6.2, dt)

    // Skirt reacts to body twist, bounce, and sitting posture
    const sX = stepSpring(this.skirtSwayX, clamp(-ctx.bodyYawVel * 0.16, 18 * DEG), 58, 8.2, dt)
    const sZ = stepSpring(this.skirtSwayZ, clamp(-ctx.bodyYVel * 0.55, 14 * DEG), 65, 8.5, dt)
    const sFlare = stepSpring(this.skirtFlareSpring, ctx.skirtFlare, 65, 9.5, dt)
    const sSit = stepSpring(this.sitLiftSpring, ctx.sitSkirtLift, 55, 10.0, dt)

    // Horse ear springs + cute periodic independent twitch
    this.twitchTimer -= dt
    if (this.twitchTimer <= 0 && this.twitchProgress >= 1.0) {
      const r = Math.random()
      this.twitchSide = r < 0.42 ? 'L' : r < 0.84 ? 'R' : 'both'
      this.twitchProgress = 0
      this.twitchDuration = 0.24 + Math.random() * 0.12
      this.twitchTimer = 3.2 + Math.random() * 5.2
    }
    let twitchWave = 0
    if (this.twitchProgress < 1.0) {
      this.twitchProgress = Math.min(1.0, this.twitchProgress + dt / this.twitchDuration)
      // Double-flick curve (snappy flick down & spring back)
      twitchWave = Math.sin(this.twitchProgress * Math.PI) * Math.sin(this.twitchProgress * Math.PI * 2)
    }

    const earPerkVal = stepSpring(this.earPerkSpring, ctx.earPerk, 48, 8.5, dt)
    const earBounceVal = stepSpring(
      this.earBounceSpring,
      clamp(-ctx.bodyYVel * 0.55 - ctx.headPitchVel * 0.08, 12 * DEG),
      85,
      9.2,
      dt
    )

    // 2. Drive horse ears (Ear_01_L/R + Ear_02_L/R)
    const idleEarBreath = Math.sin(ctx.time * 1.8) * 1.8 * DEG
    const exciteFlutter = ctx.earExcitement * Math.sin(ctx.time * 11.0) * 6.5 * DEG

    const lTwitch = this.twitchSide === 'L' || this.twitchSide === 'both' ? twitchWave * 16 * DEG : 0
    const rTwitch = this.twitchSide === 'R' || this.twitchSide === 'both' ? twitchWave * 16 * DEG : 0

    // Positive roll lifts Left ear inward/up (+X -> +Y), negative roll droops Left ear outward/down.
    // Right ear is mirrored: negative roll lifts Right ear inward/up, positive roll droops it.
    if (this.earL1) {
      const droopRoll = (-earPerkVal * 26 * DEG) + idleEarBreath + earBounceVal * 0.55 + lTwitch + exciteFlutter
      const pitch = -earPerkVal * 9 * DEG - Math.abs(lTwitch) * 0.35
      this.applyWorldRotationToBone(this.earL1, pitch, 0, -droopRoll)
    }
    if (this.earL2) {
      const tipBend = (-earPerkVal * 14 * DEG) + earBounceVal * 0.75 + lTwitch * 0.7
      this.applyWorldRotationToBone(this.earL2, tipBend * 0.4, 0, -tipBend)
    }
    if (this.earR1) {
      const droopRoll = (-earPerkVal * 26 * DEG) - idleEarBreath + earBounceVal * 0.55 + rTwitch - exciteFlutter
      const pitch = -earPerkVal * 9 * DEG - Math.abs(rTwitch) * 0.35
      this.applyWorldRotationToBone(this.earR1, pitch, 0, droopRoll)
    }
    if (this.earR2) {
      const tipBend = (-earPerkVal * 14 * DEG) + earBounceVal * 0.75 + rTwitch * 0.7
      this.applyWorldRotationToBone(this.earR2, tipBend * 0.4, 0, tipBend)
    }

    // 3. Drive hair, ribbons, skirt pleats & cloth chains
    const breeze = Math.sin(ctx.time * 1.45) * 2.2 * DEG
    for (const e of this.entries) {
      const depthScale = 0.55 + Math.min(e.depth, 3) * 0.28
      const wave = Math.sin(ctx.time * 2.1 - e.depth * 0.75 + e.phaseOffset)

      let pitch = 0
      let roll = 0

      if (e.kind === 'hair') {
        roll = (hX + breeze * 0.7 + wave * 1.6 * DEG) * depthScale
        pitch = (hZ + wave * 1.1 * DEG) * depthScale
        // Slight outward lift on bounce
        const flare = Math.max(0, hBounce) * 0.55 * depthScale
        this.applySecondaryWithFlare(e, pitch, roll, flare)
      } else if (e.kind === 'ribbon') {
        roll = (rX + breeze * 1.5 + wave * 4.2 * DEG) * depthScale
        pitch = (rZ + Math.cos(ctx.time * 1.8 - e.depth * 0.8 + e.phaseOffset) * 2.6 * DEG) * depthScale
        const flare = Math.max(0, hBounce) * 0.7 * depthScale
        this.applySecondaryWithFlare(e, pitch, roll, flare)
      } else if (e.kind === 'skirt') {
        roll = (sX + wave * 1.0 * DEG) * depthScale
        pitch = (sZ * 0.6) * depthScale
        // Radial flare from jumping/twirling/dancing + extra front lift when sitting
        let flare = (sFlare * 16 * DEG + Math.max(0, sZ) * 0.6) * (e.depth === 0 ? 1.0 : 0.45)
        if (sSit > 0.01 && e.radialZ > 0.15) {
          // Lift front skirt pleats smoothly outward so raised sitting thighs stay cleanly underneath
          flare += sSit * e.radialZ * (e.depth === 0 ? 34 * DEG : 12 * DEG)
        }
        this.applySecondaryWithFlare(e, pitch, roll, flare)
      } else {
        // Sleeves & back mantle
        roll = (sX * 0.7 + wave * 1.4 * DEG) * depthScale
        pitch = (sZ * 0.5 + wave * 1.0 * DEG) * depthScale
        const flare = sFlare * 8 * DEG * depthScale
        this.applySecondaryWithFlare(e, pitch, roll, flare)
      }
    }
  }

  private applyWorldRotationToBone(
    rig: BoneRigInfo,
    pitchRad: number,
    yawRad: number,
    rollRad: number
  ): void {
    _qWorld.identity()
    if (yawRad !== 0) {
      _axis.set(0, 1, 0)
      _qTmp.setFromAxisAngle(_axis, yawRad)
      _qWorld.multiply(_qTmp)
    }
    if (pitchRad !== 0) {
      _qTmp.setFromAxisAngle(WORLD_X, pitchRad)
      _qWorld.multiply(_qTmp)
    }
    if (rollRad !== 0) {
      _qTmp.setFromAxisAngle(WORLD_Z, rollRad)
      _qWorld.multiply(_qTmp)
    }
    worldDeltaToParentSpace(rig, _qWorld, _qParent)
    rig.bone.position.copy(rig.bindPos)
    rig.bone.quaternion.copy(_qParent).multiply(rig.bindQuat).normalize()
    rig.bone.scale.copy(rig.bindScale)
  }

  private applySecondaryWithFlare(
    entry: SecondaryBoneEntry,
    pitchRad: number,
    rollRad: number,
    flareRad: number
  ): void {
    _qWorld.identity()
    if (Math.abs(flareRad) > 0.0005) {
      // Outward radial flare axis for downward-hanging (-Y) bone at (radialX, radialZ) is (-radialZ, 0, radialX)
      _axis.set(-entry.radialZ, 0, entry.radialX)
      if (_axis.lengthSq() > 0.0001) {
        _axis.normalize()
        _qTmp.setFromAxisAngle(_axis, flareRad)
        _qWorld.multiply(_qTmp)
      }
    }
    if (Math.abs(pitchRad) > 0.0005) {
      _qTmp.setFromAxisAngle(WORLD_X, pitchRad)
      _qWorld.multiply(_qTmp)
    }
    if (Math.abs(rollRad) > 0.0005) {
      _qTmp.setFromAxisAngle(WORLD_Z, rollRad)
      _qWorld.multiply(_qTmp)
    }
    worldDeltaToParentSpace(entry.rig, _qWorld, _qParent)
    entry.rig.bone.position.copy(entry.rig.bindPos)
    entry.rig.bone.quaternion.copy(_qParent).multiply(entry.rig.bindQuat).normalize()
    entry.rig.bone.scale.copy(entry.rig.bindScale)
  }
}
