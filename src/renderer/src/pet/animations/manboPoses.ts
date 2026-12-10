import type { PetAnimState } from '@shared/types'

/**
 * Intuitive character-world Euler delta in DEGREES for a bone:
 *  - p (pitch, +X): + leans/nods forward; for downward legs, - swings leg forward, + bends knee back
 *  - y (yaw,   +Y): + turns left (viewer's right); for Arm_L, - swings forward; for Arm_R, + swings forward
 *  - r (roll,  +Z): + tilts body right (viewer's left); for Arm_L, - lowers arm down, + raises up;
 *                   for Arm_R, + lowers arm down, - raises up
 */
export interface WorldPoseDeg {
  p: number
  y: number
  r: number
}

export type PoseTargets = Record<string, WorldPoseDeg>

export type IdleRoutineId =
  | 'breathe'
  | 'look_around'
  | 'stretch'
  | 'sway_hum'
  | 'ear_groom'
  | 'tiptoe_bounce'

export interface IdleRoutineMeta {
  id: IdleRoutineId
  label: string
  minDuration: number
  maxDuration: number
  weight: number
}

export const IDLE_ROUTINES: IdleRoutineMeta[] = [
  { id: 'breathe', label: '温柔呼吸', minDuration: 6.5, maxDuration: 10.5, weight: 3.0 },
  { id: 'sway_hum', label: '轻快哼歌', minDuration: 7.0, maxDuration: 11.0, weight: 2.0 },
  { id: 'look_around', label: '好奇张望', minDuration: 5.5, maxDuration: 7.5, weight: 1.8 },
  { id: 'ear_groom', label: '歪头抖耳', minDuration: 4.8, maxDuration: 6.5, weight: 1.6 },
  { id: 'stretch', label: '惬意伸懒腰', minDuration: 4.5, maxDuration: 5.4, weight: 1.2 },
  { id: 'tiptoe_bounce', label: '元气轻垫脚', minDuration: 4.2, maxDuration: 5.8, weight: 1.3 }
]

export interface PoseMoodOutput {
  wholeBodyY: number
  skirtFlare: number
  sitSkirtLift: number
  earPerk: number
  earExcitement: number
  /** 0..1 natural finger curl intensity */
  fingerCurlL: number
  fingerCurlR: number
}

const DEFAULT_MOOD: PoseMoodOutput = {
  wholeBodyY: 0,
  skirtFlare: 0,
  sitSkirtLift: 0,
  earPerk: 0.15,
  earExcitement: 0,
  fingerCurlL: 0.35,
  fingerCurlR: 0.35
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v))
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

function bell(x: number, start: number, peakStart: number, peakEnd: number, end: number): number {
  return smoothstep(start, peakStart, x) * (1 - smoothstep(peakEnd, end, x))
}

function setB(out: PoseTargets, bone: string, p: number, y: number, r: number): void {
  out[bone] = { p, y, r }
}

/**
 * Helper to pose left/right arms cleanly in symmetrical human terms:
 *  - lowerDeg: how far down from horizontal T-pose (0 = T-pose, 56 = relaxed A-pose, -45 = raised up!)
 *  - forwardDeg: how far forward toward +Z (+ = forward in front of body, - = behind)
 *  - twistDeg: axial rotation along arm (+ = palm turns more forward/up)
 *  - elbowBendDeg: anatomical forward/upward elbow bend (>= 0)
 *  - elbowLiftDeg: extra vertical lift at elbow (+ = raises hand higher)
 *  - wristFlexDeg: soft dainty wrist droop/lift
 */
function setArm(
  out: PoseTargets,
  side: 'L' | 'R',
  lowerDeg: number,
  forwardDeg: number,
  twistDeg: number,
  elbowBendDeg: number,
  elbowLiftDeg = 0,
  wristFlexDeg = 0,
  shoulderLiftDeg = 0
): void {
  const s = side === 'L' ? 1 : -1
  // Shoulder gentle elevation/depression
  setB(out, `Shoulder_${side}`, 0, -s * forwardDeg * 0.14, s * shoulderLiftDeg)
  // Arm_L points +X: roll - lowers down, yaw - swings forward (+Z), pitch twists along arm
  setB(out, `Arm_${side}`, twistDeg, -s * forwardDeg, -s * lowerDeg)
  // Elbow_L bends anatomically forward with yaw -, lifts with roll +
  setB(out, `Elbow_${side}`, 0, -s * elbowBendDeg, s * elbowLiftDeg)
  // Dainty wrist follow-through
  setB(out, `Wrist_${side}`, 0, -s * (wristFlexDeg * 0.4), s * wristFlexDeg)
}

/**
 * Helper to pose left/right legs cleanly:
 *  - swingFwdDeg: + lifts thigh forward (+Z), - swings backward (-Z)
 *  - spreadDeg: + opens leg outward slightly
 *  - turnOutDeg: + turns toe gracefully outward
 *  - kneeBendDeg: >= 0 bends knee anatomically backward
 *  - anklePointDeg: + points toe downward gracefully, - flexes ankle up
 */
function setLeg(
  out: PoseTargets,
  side: 'L' | 'R',
  swingFwdDeg: number,
  spreadDeg: number,
  turnOutDeg: number,
  kneeBendDeg: number,
  anklePointDeg = 0
): void {
  const s = side === 'L' ? 1 : -1
  // Downward Thigh (-Y): pitch < 0 swings forward (+Z), roll > 0 opens L outward (+X)
  setB(out, `Thigh_${side}`, -swingFwdDeg, s * turnOutDeg, s * spreadDeg)
  // Knee bends backward with pitch > 0
  setB(out, `Knee_${side}`, Math.max(0, kneeBendDeg), 0, 0)
  // Ankle points toe down with pitch > 0
  setB(out, `Ankle_${side}`, anklePointDeg, 0, 0)
}

/**
 * Apply natural finger curl to Thumb, Index, Ring on both hands.
 */
export function applyFingerCurls(out: PoseTargets, curlL: number, curlR: number): void {
  const applyHand = (side: 'L' | 'R', curl: number) => {
    const s = side === 'L' ? 1 : -1
    const c = clamp01(curl)
    // Fingers extend outward along +-X in T-pose, curl inward toward palm (+Z / -Y)
    setB(out, `Index_01_${side}`, 0, -s * c * 28, -s * c * 18)
    setB(out, `Index_03_${side}`, 0, -s * c * 32, -s * c * 15)
    setB(out, `Ring_01_${side}`, 0, -s * c * 34, -s * c * 22)
    setB(out, `Ring_03_${side}`, 0, -s * c * 36, -s * c * 18)
    setB(out, `Thumb_01_${side}`, c * 14, -s * c * 16, 0)
  }
  applyHand('L', curlL)
  applyHand('R', curlR)
}

/**
 * Base graceful relaxed standing pose shared by all idle routines so switching between
 * idle variations feels effortlessly organic and harmonious.
 */
function buildIdleBase(t: number, out: PoseTargets): PoseMoodOutput {
  const breath = Math.sin(t * 1.9)
  const slowSway = Math.sin(t * 0.85)
  const counterSway = Math.sin(t * 0.85 - 0.55)

  // Subtle weight shift & graceful contrapposto
  setB(out, 'Hip', 0.8 + breath * 0.6, slowSway * 2.5, slowSway * 1.8)
  setB(out, 'Waist', -breath * 1.1, counterSway * 2.0, -slowSway * 1.4)
  setB(out, 'Chest', -breath * 1.8, -slowSway * 1.8, -counterSway * 1.2)
  setB(out, 'Neck', breath * 0.8, 0, slowSway * 1.2)
  setB(out, 'Head', 1.5 + breath * 1.4, slowSway * 3.0, counterSway * 2.6)

  // Soft relaxed A-pose arms with gentle elbow curve and dainty wrists
  setArm(out, 'L', 53 + breath * 2.4, 8 + slowSway * 2.5, 4, 15 + breath * 2.0, 2, -6 + breath * 2, breath * 1.2)
  setArm(out, 'R', 53 + breath * 2.4, 8 - slowSway * 2.5, -4, 15 + breath * 2.0, 2, -6 + breath * 2, breath * 1.2)

  // Grounded graceful stance (tiny turnout & soft knees)
  setLeg(out, 'L', 1.5, 2.5, 5, 3.5 + Math.max(0, -breath) * 1.5, -2)
  setLeg(out, 'R', -1.0, 2.5, 5, 3.5 + Math.max(0, breath) * 1.5, -2)

  return {
    ...DEFAULT_MOOD,
    wholeBodyY: breath * 0.008,
    earPerk: 0.15 + breath * 0.06,
    fingerCurlL: 0.38,
    fingerCurlR: 0.38
  }
}

export function buildIdleRoutinePose(
  routine: IdleRoutineId,
  t: number,
  duration: number,
  out: PoseTargets
): PoseMoodOutput {
  const mood = buildIdleBase(t, out)
  const u = clamp01(t / Math.max(0.5, duration))

  if (routine === 'breathe') {
    return mood
  }

  if (routine === 'look_around') {
    // Graceful curiosity: look left, pause, glance right, return smoothly
    const lookL = bell(u, 0.06, 0.22, 0.38, 0.52)
    const lookR = bell(u, 0.48, 0.64, 0.80, 0.95)
    const dir = lookL - lookR // +1 left, -1 right
    const env = Math.max(lookL, lookR)

    setB(out, 'Hip', 1, dir * 4.5, -dir * 2.2)
    setB(out, 'Waist', -1, dir * 5.5, -dir * 2.5)
    setB(out, 'Chest', -1.5, dir * 7.5, -dir * 2.0)
    setB(out, 'Neck', 0, dir * 7.0, dir * 3.0)
    setB(out, 'Head', -2.0 * env + Math.sin(t * 2.4) * 1.5, dir * 18.0, dir * 7.5)

    // Arms shift gently with curiosity (one lightly lifted near waist)
    setArm(out, 'L', 50 - lookL * 8, 12 + lookL * 10, 6, 18 + lookL * 14, 4, -8, 2)
    setArm(out, 'R', 50 - lookR * 8, 12 + lookR * 10, -6, 18 + lookR * 14, 4, -8, 2)

    mood.earPerk = 0.42 * env + 0.15
    mood.wholeBodyY = env * 0.01
    return mood
  }

  if (routine === 'stretch') {
    // Adorable cozy stretch: raise arms up gracefully, arch chest slightly, then exhale & relax
    const lift = bell(u, 0.08, 0.34, 0.66, 0.92)
    const peakShimmer = bell(u, 0.30, 0.45, 0.60, 0.72) * Math.sin(t * 9.0)

    setB(out, 'Hip', -2.5 * lift, 0, Math.sin(t * 1.6) * 2.0 * lift)
    setB(out, 'Waist', -6.5 * lift, 0, Math.sin(t * 1.6) * 3.0 * lift)
    setB(out, 'Chest', -9.0 * lift, 0, -Math.sin(t * 1.6) * 2.0 * lift)
    setB(out, 'Neck', -5.0 * lift, 0, 0)
    setB(out, 'Head', -10.5 * lift, Math.sin(t * 1.4) * 5.0 * lift, 5.0 * lift)

    // Arms sweep smoothly from relaxed A-pose (53 deg down) out-and-up to a visible V-stretch
    // clearing outside Manbo's giant chibi curls!
    const armLower = 53 - 66 * lift
    setArm(
      out,
      'L',
      armLower,
      14 + 22 * lift,
      18 * lift,
      14 + 12 * lift + peakShimmer * 4,
      16 * lift,
      14 * lift,
      8 * lift
    )
    setArm(
      out,
      'R',
      armLower,
      14 + 22 * lift,
      -18 * lift,
      14 + 12 * lift - peakShimmer * 4,
      16 * lift,
      14 * lift,
      8 * lift
    )

    // Slight proud tiptoe during peak stretch
    setLeg(out, 'L', 2 * lift, 3, 6, 2, 10 * lift)
    setLeg(out, 'R', 2 * lift, 3, 6, 2, 10 * lift)

    mood.wholeBodyY = lift * 0.036
    mood.skirtFlare = lift * 0.28
    mood.earPerk = 0.55 * lift
    mood.fingerCurlL = 0.38 * (1 - lift * 0.8)
    mood.fingerCurlR = 0.38 * (1 - lift * 0.8)
    return mood
  }

  if (routine === 'sway_hum') {
    // Musical gentle humming sway (figure-8 groove, super cute and rhythmic)
    const env = bell(u, 0.05, 0.16, 0.84, 0.96)
    const beat = t * 2.9
    const sway = Math.sin(beat) * env
    const bounce = Math.abs(Math.cos(beat)) * env
    const lagSway = Math.sin(beat - 0.5) * env

    setB(out, 'Hip', 2.0 * bounce, sway * 7.5, sway * 5.5)
    setB(out, 'Waist', -2.0 * bounce, lagSway * 5.5, -sway * 4.0)
    setB(out, 'Chest', -1.5 * bounce, -sway * 5.0, -lagSway * 3.5)
    setB(out, 'Neck', bounce * 2.0, sway * 3.5, lagSway * 4.0)
    setB(out, 'Head', 3.0 * bounce, sway * 7.0, lagSway * 8.5)

    // Graceful alternating hand sway
    setArm(
      out,
      'L',
      50 - Math.max(0, sway) * 18,
      12 + sway * 14,
      8 * env,
      20 + Math.max(0, sway) * 20,
      8 * env,
      -10 + sway * 12,
      3 * bounce
    )
    setArm(
      out,
      'R',
      50 - Math.max(0, -sway) * 18,
      12 - sway * 14,
      -8 * env,
      20 + Math.max(0, -sway) * 20,
      8 * env,
      -10 - sway * 12,
      3 * bounce
    )

    // Subtle alternating knee dip on beat
    setLeg(out, 'L', Math.max(0, sway) * 6, 3.5, 6, 4 + Math.max(0, sway) * 11, -3)
    setLeg(out, 'R', Math.max(0, -sway) * 6, 3.5, 6, 4 + Math.max(0, -sway) * 11, -3)

    mood.wholeBodyY = bounce * 0.024
    mood.skirtFlare = 0.25 * env + bounce * 0.2
    mood.earPerk = 0.35 * env
    mood.earExcitement = 0.25 * env
    mood.fingerCurlL = 0.28
    mood.fingerCurlR = 0.28
    return mood
  }

  if (routine === 'ear_groom') {
    // Charming head tilt + dainty cheek-pose hand + playful ear wiggle
    const env = bell(u, 0.08, 0.24, 0.76, 0.94)
    const flutter = Math.sin(t * 7.5) * env

    setB(out, 'Hip', 1.2, -3.5 * env, 2.5 * env)
    setB(out, 'Waist', -1.0, -3.0 * env, -3.5 * env)
    setB(out, 'Chest', -1.5, -2.5 * env, -2.5 * env)
    setB(out, 'Neck', 2.0 * env, -4.0 * env, 4.0 * env)
    setB(out, 'Head', 4.0 * env, -7.0 * env, 13.5 * env + flutter * 1.5)

    // Right hand lifts gracefully near chin/cheek; left hand rests daintily near skirt
    setArm(out, 'R', 53 - 42 * env, 10 + 30 * env, -18 * env, 16 + 56 * env, 18 * env, 12 * env, 5 * env)
    setArm(out, 'L', 52 - 5 * env, 12 + 4 * env, 6 * env, 22 + 8 * env, 4 * env, -12 * env, 1)

    setLeg(out, 'L', 3 * env, 3, 7, 6 * env, -2)
    setLeg(out, 'R', -2 * env, 3, 6, 3, -2)

    mood.wholeBodyY = env * 0.008
    mood.earPerk = 0.45 * env
    mood.earExcitement = 0.65 * env
    mood.fingerCurlR = 0.22
    mood.fingerCurlL = 0.42
    return mood
  }

  // 'tiptoe_bounce': lively little double-hop curiosity bounce
  const env = bell(u, 0.06, 0.16, 0.84, 0.95)
  const hopPhase = Math.max(0, Math.sin(t * 4.4))
  const hop = hopPhase * hopPhase * env

  setB(out, 'Hip', 3.5 * (1 - hop) * env - 2 * hop, Math.sin(t * 2.2) * 4 * env, Math.sin(t * 2.2) * 3 * env)
  setB(out, 'Waist', -2.5 * hop, Math.sin(t * 2.2) * 3 * env, -Math.sin(t * 2.2) * 2.5 * env)
  setB(out, 'Chest', -3.0 * hop, 0, 0)
  setB(out, 'Head', 4.5 * env - 5.5 * hop, Math.sin(t * 2.2) * 6 * env, Math.sin(t * 2.2) * 5 * env)

  // Arms balance outward gently as she bounces on tiptoes
  setArm(out, 'L', 50 - 20 * hop, 10 + 6 * hop, 8, 16 + 10 * (1 - hop), 8 * hop, -10 + 14 * hop, 4 * hop)
  setArm(out, 'R', 50 - 20 * hop, 10 + 6 * hop, -8, 16 + 10 * (1 - hop), 8 * hop, -10 + 14 * hop, 4 * hop)

  const squat = (1 - hop) * env
  setLeg(out, 'L', 4 * squat, 3.5, 6, 12 * squat, 14 * hop - 4 * squat)
  setLeg(out, 'R', 4 * squat, 3.5, 6, 12 * squat, 14 * hop - 4 * squat)

  mood.wholeBodyY = hop * 0.045 - squat * 0.012
  mood.skirtFlare = hop * 0.42
  mood.earPerk = 0.35 * env + hop * 0.25
  mood.earExcitement = 0.3 * env
  mood.fingerCurlL = 0.25
  mood.fingerCurlR = 0.25
  return mood
}

/**
 * Graceful, anatomically accurate procedural choreography for all 11 non-idle states,
 * including a brand-new 16-beat Uma Musume Idol Dance (`dance` builtin).
 */
export function buildActionPose(
  state: Exclude<PetAnimState, 'idle'>,
  t: number,
  out: PoseTargets
): PoseMoodOutput {
  switch (state) {
    case 'walk':
      return buildLocomotionPose(t, false, out)
    case 'run':
      return buildLocomotionPose(t, true, out)
    case 'jump':
      return buildJumpPose(t, out)
    case 'wave':
      return buildWavePose(t, out)
    case 'sit':
      return buildSitPose(t, out)
    case 'dance':
      return buildIdolDancePose(t, out)
    case 'victory':
      return buildVictoryPose(t, out)
    case 'hurt':
      return buildHurtPose(t, out)
    case 'sleep':
      return buildSleepPose(t, out)
    case 'thinking':
      return buildThinkingPose(t, out)
    case 'talking':
      return buildTalkingPose(t, out)
    case 'hold_file':
      return buildHoldFilePose(t, out)
  }
}

function buildLocomotionPose(t: number, isRunning: boolean, out: PoseTargets): PoseMoodOutput {
  const freq = isRunning ? 8.2 : 5.0
  const phase = t * freq
  const s = Math.sin(phase)
  const c = Math.cos(phase)
  const bounce = Math.abs(Math.sin(phase))

  const stride = isRunning ? 34 : 20
  const armSwing = isRunning ? 38 : 22
  const lean = isRunning ? 12 : 4.5

  // Counter-rotating pelvis & chest for authentic graceful stride
  setB(out, 'Hip', lean * 0.4, -s * (isRunning ? 10 : 6), s * (isRunning ? 4.5 : 3.0))
  setB(out, 'Waist', lean * 0.35, s * (isRunning ? 8 : 5), -s * 2.5)
  setB(out, 'Chest', lean * 0.35, s * (isRunning ? 10 : 6), -s * 2.5)
  setB(out, 'Neck', -lean * 0.35, -s * 4, 0)
  setB(out, 'Head', -lean * 0.45 + bounce * 2.5, -s * 5, s * 2.8)

  // Arms swing opposite to legs with bent energetic elbows
  const baseLower = isRunning ? 46 : 52
  const baseElbow = isRunning ? 52 : 22
  setArm(
    out,
    'L',
    baseLower - Math.max(0, -s) * (isRunning ? 12 : 5),
    10 - s * armSwing,
    6,
    baseElbow + Math.max(0, -s) * 20,
    isRunning ? 10 : 4,
    -6,
    2
  )
  setArm(
    out,
    'R',
    baseLower - Math.max(0, s) * (isRunning ? 12 : 5),
    10 + s * armSwing,
    -6,
    baseElbow + Math.max(0, s) * 20,
    isRunning ? 10 : 4,
    -6,
    2
  )

  // Natural leg lift: knee bends most during swing phase (when c > 0 / < 0)
  const kneeL = Math.max(4, (isRunning ? 52 : 26) * Math.max(0, c) + Math.max(0, s) * 14)
  const kneeR = Math.max(4, (isRunning ? 52 : 26) * Math.max(0, -c) + Math.max(0, -s) * 14)
  setLeg(out, 'L', s * stride, 2.5, 4, kneeL, -s * 12)
  setLeg(out, 'R', -s * stride, 2.5, 4, kneeR, s * 12)

  return {
    ...DEFAULT_MOOD,
    wholeBodyY: bounce * (isRunning ? 0.055 : 0.026) - (isRunning ? 0.015 : 0.005),
    skirtFlare: isRunning ? 0.45 + bounce * 0.25 : 0.18 + bounce * 0.12,
    earPerk: isRunning ? 0.45 : 0.22,
    earExcitement: isRunning ? 0.3 : 0.08,
    fingerCurlL: isRunning ? 0.72 : 0.35,
    fingerCurlR: isRunning ? 0.72 : 0.35
  }
}

function buildJumpPose(t: number, out: PoseTargets): PoseMoodOutput {
  // Smooth 2.0s cycle: 0..0.28 anticipation crouch, 0.28..1.22 airborne grace, 1.22..1.65 landing absorb, 1.65..2.0 recover
  const cycle = t % 2.0
  let wholeY = 0
  let squat = 0
  let air = 0

  if (cycle < 0.30) {
    squat = smoothstep(0, 0.28, cycle)
    wholeY = -0.045 * squat
  } else if (cycle < 1.24) {
    const p = (cycle - 0.30) / 0.94
    air = Math.sin(p * Math.PI)
    wholeY = air * 0.21 - (1 - air) * 0.02
  } else if (cycle < 1.62) {
    const p = (cycle - 1.24) / 0.38
    squat = Math.sin(p * Math.PI) * 0.85
    wholeY = -0.04 * squat
  } else {
    squat = 0
    air = 0
    wholeY = 0
  }

  setB(out, 'Hip', 10 * squat - 5 * air, 0, Math.sin(cycle * 3.1) * 3 * air)
  setB(out, 'Waist', 8 * squat - 6 * air, 0, 0)
  setB(out, 'Chest', 6 * squat - 8 * air, 0, 0)
  setB(out, 'Head', -6 * squat - 8 * air, 0, 5 * air)

  // Arms dip back on crouch, sweep gracefully overhead in mid-air
  const armLower = 52 + 12 * squat - 84 * air
  const armFwd = 8 - 18 * squat + 20 * air
  setArm(out, 'L', armLower, armFwd, 12 * air, 24 * squat + 18 * air, 14 * air, 12 * air, 10 * air)
  setArm(out, 'R', armLower, armFwd, -12 * air, 24 * squat + 18 * air, 14 * air, 12 * air, 10 * air)

  // Cute tucked anime mid-air knee bend (one slightly higher than the other!)
  setLeg(out, 'L', 18 * squat + 16 * air, 3 + 4 * air, 6, 38 * squat + 46 * air, 22 * air - 12 * squat)
  setLeg(out, 'R', 18 * squat + 8 * air, 3 + 4 * air, 6, 38 * squat + 30 * air, 22 * air - 12 * squat)

  return {
    ...DEFAULT_MOOD,
    wholeBodyY: wholeY,
    skirtFlare: air * 0.72 + squat * 0.18,
    earPerk: 0.65 * air - 0.15 * squat,
    earExcitement: air * 0.5,
    fingerCurlL: 0.2,
    fingerCurlR: 0.2
  }
}

function buildWavePose(t: number, out: PoseTargets): PoseMoodOutput {
  const ramp = smoothstep(0, 0.32, t)
  const wave = Math.sin(t * 7.5)
  const lagWave = Math.sin(t * 7.5 - 0.65)
  const sway = Math.sin(t * 2.5)

  // Friendly lean + playful head tilt
  setB(out, 'Hip', 1.2, -5 * ramp, 3.5 * ramp + sway * 1.5)
  setB(out, 'Waist', -1.5, -4 * ramp, -4.5 * ramp)
  setB(out, 'Chest', -2.5, -5 * ramp, -4.0 * ramp + wave * 2.0 * ramp)
  setB(out, 'Neck', 0, 3 * ramp, 3 * ramp)
  setB(out, 'Head', -2.5 + Math.sin(t * 3.6) * 2.2, 6 * ramp, 10.5 * ramp + wave * 2.5 * ramp)

  // Right arm raises WIDE-OUTWARD & FORWARD so hand/sleeve wave 100% clearly outside her side curls!
  setArm(
    out,
    'R',
    53 - 62 * ramp - wave * 12 * ramp,
    10 + 28 * ramp,
    -24 * ramp,
    14 + 16 * ramp + lagWave * 10 * ramp,
    24 * ramp + lagWave * 12 * ramp,
    lagWave * 22 * ramp,
    8 * ramp
  )

  // Left arm opens slightly outward & rests daintily beside skirt
  setArm(out, 'L', 46 - 4 * ramp, 14 + 6 * ramp, 8, 22 * ramp + 12, 6, -12, 2)

  setLeg(out, 'L', 4 * ramp, 3.5, 7, 6, -2)
  setLeg(out, 'R', -2 * ramp, 3.5, 6, 3, -2)

  return {
    ...DEFAULT_MOOD,
    wholeBodyY: Math.sin(t * 3.6) * 0.014 * ramp,
    skirtFlare: 0.20 * ramp,
    earPerk: 0.62 * ramp,
    earExcitement: 0.65 * ramp,
    fingerCurlL: 0.40,
    fingerCurlR: 0.04
  }
}

function buildSitPose(t: number, out: PoseTargets): PoseMoodOutput {
  const breath = Math.sin(t * 1.8)
  const swingL = Math.sin(t * 2.6)
  const swingR = Math.sin(t * 2.6 + Math.PI)
  const sway = Math.sin(t * 1.25)

  setB(out, 'Hip', -6, sway * 3.5, sway * 2.5)
  setB(out, 'Waist', 3 - breath * 1.0, sway * 2.5, -sway * 2.0)
  setB(out, 'Chest', 2 - breath * 1.5, -sway * 2.0, -sway * 1.5)
  setB(out, 'Head', 1 + breath * 1.5, sway * 6.0, 5.5 + sway * 4.0)

  // Hands gently propped outward beside her hips/thighs for a readable cozy sitting silhouette
  setArm(out, 'L', 44 + breath * 1.5, 16, 8, 18 + breath * 2, 4, -18, 2)
  setArm(out, 'R', 44 + breath * 1.5, 16, -8, 18 + breath * 2, 4, -18, 2)

  // Girly seated legs opened slightly outward so her kicking boots read clearly below the skirt!
  setLeg(out, 'L', 78, 16, 12, 54 + swingL * 18, 20 + swingL * 10)
  setLeg(out, 'R', 78, 16, 12, 54 + swingR * 18, 20 + swingR * 10)

  return {
    ...DEFAULT_MOOD,
    wholeBodyY: -0.065 + breath * 0.005,
    skirtFlare: 0.22,
    sitSkirtLift: 1.0,
    earPerk: 0.12,
    earExcitement: 0.05,
    fingerCurlL: 0.28,
    fingerCurlR: 0.28
  }
}

/**
 * Brand-new 16-beat Uma Musume Idol Dance (`builtin`), crafted directly in Manbo's
 * anatomical world coordinates so every single pose flatters her chibi proportions!
 * 4 seamless 4-beat phrases (at 124 BPM -> ~7.74s loop):
 *   Phrase 0 (beats 0..4):  Step-touch hip groove + alternating cute pop-waves
 *   Phrase 1 (beats 4..8):  Double-cheer bunny-hop & synchronized diagonal idol poses
 *   Phrase 2 (beats 8..12): Graceful 360° idol pirouette with flaring skirt & trailing ribbons
 *   Phrase 3 (beats 12..16): Rhythmic heart/cheek sway + sparkling finale cheer!
 */
function buildIdolDancePose(t: number, out: PoseTargets): PoseMoodOutput {
  const bpm = 124
  const beat = (t * bpm) / 60
  const loopBeat = beat % 16
  const beatRad = beat * Math.PI // 1 full half-cycle per beat
  const halfBeat = Math.sin(beatRad)
  const pulse = Math.abs(Math.sin(beatRad)) // bounces every beat!
  const sway = Math.sin(beatRad * 0.5) // alternates left/right every 2 beats
  const lagSway = Math.sin(beatRad * 0.5 - 0.55)

  // Smooth phase blending weights across the 4 phrases (no abrupt jumps!)
  const wGroove = bell(loopBeat, 0, 0.5, 3.5, 4.3) + (loopBeat > 15.4 ? smoothstep(15.4, 16, loopBeat) : 0)
  const wCheer = bell(loopBeat, 3.6, 4.3, 7.5, 8.3)
  const wSpin = bell(loopBeat, 7.7, 8.4, 11.4, 12.2)
  const wFinale = bell(loopBeat, 11.6, 12.3, 15.2, 16.0)

  // Spin yaw progresses smoothly 0 -> 360 deg during beats 8..12
  const spinT = smoothstep(8.0, 11.8, loopBeat)
  const spinYaw = spinT * 360 * (wSpin > 0.01 ? 1 : 0)

  // Accumulate graceful blended angles
  const hipYaw = sway * 14 * wGroove + sway * 10 * wCheer + spinYaw + sway * 12 * wFinale
  const hipRoll = sway * 8 * (wGroove + wFinale) + halfBeat * 6 * wCheer
  const waistTwist = -sway * 8 * wGroove + sway * 7 * wCheer - sway * 6 * wFinale
  const chestPitch = -4 * pulse - 7 * wCheer * pulse - 5 * wSpin

  setB(out, 'Hip', 3 * (1 - pulse), hipYaw, hipRoll)
  setB(out, 'Waist', -2 * pulse, waistTwist, -hipRoll * 0.65)
  setB(out, 'Chest', chestPitch, -waistTwist * 0.7, -lagSway * 5 * (wGroove + wFinale))
  setB(out, 'Neck', 2 * pulse, lagSway * 5 * (wGroove + wFinale), lagSway * 5)
  setB(
    out,
    'Head',
    4 * (1 - pulse) - 5 * wCheer * pulse,
    lagSway * 10 * (wGroove + wFinale) - 8 * wSpin,
    lagSway * 11 * (wGroove + wFinale) + halfBeat * 8 * wCheer
  )

  // Phrase-specific arm choreography — angled wide-outward & forward so hands & sleeves
  // silhouette clearly outside Manbo's voluminous side curls!
  // Phrase 0 (Groove): alternating cute idol pop (one arm high-diagonal out, one playful at waist)
  const gArmL = 38 - Math.max(0, sway) * 48
  const gArmR = 38 - Math.max(0, -sway) * 48
  const gElbL = 16 + Math.max(0, -sway) * 24 + Math.max(0, sway) * 14
  const gElbR = 16 + Math.max(0, sway) * 24 + Math.max(0, -sway) * 14

  // Phrase 1 (Cheer): twin wide-diagonal idol cheer pumping to the beat
  const cArmL = -6 - pulse * 14 + halfBeat * 14
  const cArmR = -6 - pulse * 14 - halfBeat * 14
  const cElbL = 14 + (1 - pulse) * 18
  const cElbR = 14 + (1 - pulse) * 18

  // Phrase 2 (Pirouette): graceful ballet-idol arms spread wide-outward
  const sArmL = 14 - Math.sin(spinT * Math.PI) * 20
  const sArmR = 14 - Math.sin(spinT * Math.PI) * 20
  const sElbL = 22
  const sElbR = 22

  // Phrase 3 (Finale): playful dual-wave & sparkling cheer finish
  const finPose = smoothstep(13.8, 14.6, loopBeat) * (1 - smoothstep(15.4, 16.0, loopBeat))
  const fArmL = 16 - pulse * 22 - finPose * 22
  const fArmR = 16 - pulse * 22 + finPose * 26
  const fElbL = 18 + pulse * 14
  const fElbR = 18 + finPose * 32

  const normW = Math.max(0.001, wGroove + wCheer + wSpin + wFinale)
  const armLowerL = (gArmL * wGroove + cArmL * wCheer + sArmL * wSpin + fArmL * wFinale) / normW
  const armLowerR = (gArmR * wGroove + cArmR * wCheer + sArmR * wSpin + fArmR * wFinale) / normW
  const elbowL = (gElbL * wGroove + cElbL * wCheer + sElbL * wSpin + fElbL * wFinale) / normW
  const elbowR = (gElbR * wGroove + cElbR * wCheer + sElbR * wSpin + fElbR * wFinale) / normW

  setArm(
    out,
    'L',
    armLowerL,
    28 + pulse * 10,
    14 * (wCheer + wSpin),
    elbowL,
    18 + pulse * 10,
    lagSway * 18,
    5 * pulse
  )
  setArm(
    out,
    'R',
    armLowerR,
    28 + pulse * 10,
    -14 * (wCheer + wSpin),
    elbowR,
    18 + pulse * 10,
    -lagSway * 18,
    5 * pulse
  )

  // Rhythmic idol footwork (step-touch, cute knee pops, poised spin)
  const stepL = Math.max(0, sway) * 22 * (wGroove + wFinale) + Math.max(0, halfBeat) * 20 * wCheer
  const stepR = Math.max(0, -sway) * 22 * (wGroove + wFinale) + Math.max(0, -halfBeat) * 20 * wCheer
  setLeg(out, 'L', stepL, 4 + pulse * 3, 8, 10 + stepL * 1.4 + (1 - pulse) * 10, 10 * pulse)
  setLeg(out, 'R', stepR, 4 + pulse * 3, 8, 10 + stepR * 1.4 + (1 - pulse) * 10, 10 * pulse)

  return {
    ...DEFAULT_MOOD,
    wholeBodyY: pulse * (0.048 + 0.025 * wCheer) - 0.01,
    skirtFlare: 0.35 + pulse * 0.28 + wSpin * 0.55,
    sitSkirtLift: 0,
    earPerk: 0.52 + pulse * 0.18,
    earExcitement: 0.72,
    fingerCurlL: 0.15,
    fingerCurlR: 0.15
  }
}

function buildVictoryPose(t: number, out: PoseTargets): PoseMoodOutput {
  const ramp = smoothstep(0, 0.25, t)
  const hop = Math.abs(Math.sin(t * 5.2)) * ramp
  const wiggle = Math.sin(t * 5.2) * ramp

  setB(out, 'Hip', -2 * hop, wiggle * 6, wiggle * 4.5)
  setB(out, 'Waist', -4 * ramp, -wiggle * 4, -wiggle * 3)
  setB(out, 'Chest', -5 * ramp, 0, -wiggle * 3)
  setB(out, 'Head', -5 * ramp - 3 * hop, wiggle * 7, 8 * ramp + wiggle * 4)

  // Joyful wide-outward diagonal V-arms raised cleanly OUTSIDE her side curls!
  setArm(out, 'L', 53 - 62 * ramp - hop * 8, 10 + 26 * ramp, 18 * ramp, 12 + 8 * hop, 20 * ramp, 16 * wiggle, 8 * ramp)
  setArm(out, 'R', 53 - 62 * ramp - hop * 8, 10 + 26 * ramp, -18 * ramp, 12 + 8 * hop, 20 * ramp, -16 * wiggle, 8 * ramp)

  setLeg(out, 'L', 14 * hop, 6, 8, 24 * hop + 4, 16 * hop)
  setLeg(out, 'R', 8 * hop, 6, 8, 14 * hop + 4, 16 * hop)

  return {
    ...DEFAULT_MOOD,
    wholeBodyY: hop * 0.075,
    skirtFlare: 0.38 + hop * 0.45,
    earPerk: 0.80 * ramp,
    earExcitement: 0.95 * ramp,
    fingerCurlL: 0.08,
    fingerCurlR: 0.08
  }
}

function buildHurtPose(t: number, out: PoseTargets): PoseMoodOutput {
  // Quick cute startled flinch -> gentle recovery
  const flinch = Math.exp(-t * 2.8) * Math.sin(Math.min(1, t * 5.5) * Math.PI * 0.5)
  const shake = Math.sin(t * 24) * flinch

  setB(out, 'Hip', -8 * flinch, shake * 4, shake * 3)
  setB(out, 'Waist', 10 * flinch, 0, shake * 2)
  setB(out, 'Chest', 12 * flinch, 0, 0)
  setB(out, 'Head', -10 * flinch, shake * 7, -10 * flinch)

  // Defensive cute arms tucked up near shoulders
  setArm(out, 'L', 52 - 36 * flinch, 10 + 36 * flinch, 10, 18 + 60 * flinch, 14 * flinch, 14 * flinch, 12 * flinch)
  setArm(out, 'R', 52 - 36 * flinch, 10 + 36 * flinch, -10, 18 + 60 * flinch, 14 * flinch, 14 * flinch, 12 * flinch)

  setLeg(out, 'L', 10 * flinch, 4, 4, 18 * flinch, -6 * flinch)
  setLeg(out, 'R', 10 * flinch, 4, 4, 18 * flinch, -6 * flinch)

  return {
    ...DEFAULT_MOOD,
    wholeBodyY: -0.028 * flinch,
    skirtFlare: 0.35 * flinch,
    earPerk: -0.85 * flinch, // Ears pin back cutely!
    earExcitement: 0,
    fingerCurlL: 0.75 * flinch + 0.25,
    fingerCurlR: 0.75 * flinch + 0.25
  }
}

function buildSleepPose(t: number, out: PoseTargets): PoseMoodOutput {
  const breath = Math.sin(t * 1.15)
  // Gentle cute sleepy head bob (keep total pitch modest so her peaceful sleeping face stays visible!)
  const nodWave = Math.pow(Math.max(0, Math.sin(t * 0.55)), 4)

  setB(out, 'Hip', 1, 0, Math.sin(t * 0.6) * 2.5)
  setB(out, 'Waist', 2 + breath * 1.0, 0, 3.0)
  setB(out, 'Chest', 3 + breath * 1.6, 0, 2.5)
  setB(out, 'Neck', 2 + nodWave * 2.5, 0, 4.0)
  setB(out, 'Head', 7 + breath * 2.0 + nodWave * 5.0, -5, 17 + Math.sin(t * 0.6) * 2.5)

  // Cozy droopy relaxed arms slightly forward
  setArm(out, 'L', 58 + breath * 1.5, 18, 4, 28, 0, -14, -4)
  setArm(out, 'R', 58 + breath * 1.5, 18, -4, 28, 0, -14, -4)

  setLeg(out, 'L', 3, 2.5, 3, 10, -4)
  setLeg(out, 'R', 3, 2.5, 3, 10, -4)

  return {
    ...DEFAULT_MOOD,
    wholeBodyY: -0.02 + breath * 0.008,
    skirtFlare: 0,
    earPerk: -0.95, // Clearly visible sleepy droopy horse ears!
    earExcitement: 0,
    fingerCurlL: 0.55,
    fingerCurlR: 0.55
  }
}

function buildThinkingPose(t: number, out: PoseTargets): PoseMoodOutput {
  const sway = Math.sin(t * 1.5)
  const tap = Math.sin(t * 3.8)

  setB(out, 'Hip', 1, -4 + sway * 2, 2.5)
  setB(out, 'Waist', -1, -3, -3.5)
  setB(out, 'Chest', -1.5, -3, -3)
  setB(out, 'Neck', 1, -3, 4)
  setB(out, 'Head', 4 + Math.sin(t * 1.2) * 2, -6 + sway * 5, 11.5 + sway * 2)

  // Right hand lifted near chin in classic cute thinking pose
  setArm(out, 'R', 14, 40, -18, 72 + tap * 3, 20, 14 + tap * 4, 5)
  // Left hand folded gracefully across lower waist
  setArm(out, 'L', 46, 20, 10, 42, 6, -8, 1)

  setLeg(out, 'L', 3, 3, 7, 5, -2)
  setLeg(out, 'R', -2, 3, 5, 3, -2)

  return {
    ...DEFAULT_MOOD,
    wholeBodyY: Math.sin(t * 1.5) * 0.006,
    earPerk: 0.25,
    earExcitement: 0.1,
    fingerCurlL: 0.45,
    fingerCurlR: 0.22
  }
}

function buildTalkingPose(t: number, out: PoseTargets): PoseMoodOutput {
  const g1 = Math.sin(t * 4.4)
  const g2 = Math.sin(t * 2.8 + 1.1)
  const nod = Math.sin(t * 5.4)

  setB(out, 'Hip', 1.5, g2 * 5.0, g2 * 2.5)
  setB(out, 'Waist', -1.5, g2 * 4.0, -g2 * 2.0)
  setB(out, 'Chest', -2.0 + Math.abs(g1) * 2.0, -g2 * 3.5, -g2 * 2.0)
  setB(out, 'Head', 1.5 + nod * 4.2, g2 * 8.0, g2 * 5.5)

  // Expressive natural alternating hand gestures
  setArm(
    out,
    'L',
    44 - Math.max(0, g1) * 24,
    18 + Math.max(0, g1) * 18,
    10,
    30 + Math.max(0, g1) * 26,
    10 * Math.max(0, g1),
    g1 * 12,
    3
  )
  setArm(
    out,
    'R',
    44 - Math.max(0, -g1) * 24,
    18 + Math.max(0, -g1) * 18,
    -10,
    30 + Math.max(0, -g1) * 26,
    10 * Math.max(0, -g1),
    -g1 * 12,
    3
  )

  setLeg(out, 'L', 2, 3, 6, 4 + Math.max(0, g2) * 4, -2)
  setLeg(out, 'R', -1, 3, 6, 4 + Math.max(0, -g2) * 4, -2)

  return {
    ...DEFAULT_MOOD,
    wholeBodyY: Math.abs(g1) * 0.015,
    skirtFlare: 0.12 + Math.abs(g1) * 0.1,
    earPerk: 0.42,
    earExcitement: 0.35,
    fingerCurlL: 0.18,
    fingerCurlR: 0.18
  }
}

/**
 * Adorable two-handed cradling pose: Manbo lifts both forearms forward with palms cupped
 * upward right in front of her chest to hold the dropped file and eagerly ask what to do!
 */
function buildHoldFilePose(t: number, out: PoseTargets): PoseMoodOutput {
  const breath = Math.sin(t * 2.4)
  const sway = Math.sin(t * 1.45)

  setB(out, 'Hip', 1.5, sway * 2.6, sway * 1.8)
  setB(out, 'Waist', -1.8 - breath * 0.9, -sway * 1.8, -sway * 1.2)
  setB(out, 'Chest', -2.5 - breath * 1.2, -sway * 1.8, -sway * 1.0)
  setB(out, 'Neck', -1.0, sway * 1.8, 1.5)
  setB(out, 'Head', -2.5 + breath * 1.4, sway * 4.0, 5.5 + sway * 2.5)

  // Both arms sweep forward at chest/waist height so her cupped hands visibly cradle the 3D file
  // without blocking her face or starry eyes!
  const liftWave = breath * 2.2
  setArm(out, 'L', 56 - liftWave, 42, 22, 28 + breath * 2, 2, 18, 5)
  setArm(out, 'R', 56 - liftWave, 42, -22, 28 + breath * 2, 2, 18, 5)

  // Stable proud little stance
  setLeg(out, 'L', 2, 3.5, 6, 4 + Math.max(0, -breath) * 2, -2)
  setLeg(out, 'R', -1, 3.5, 6, 4 + Math.max(0, breath) * 2, -2)

  return {
    ...DEFAULT_MOOD,
    wholeBodyY: breath * 0.01 + 0.006,
    skirtFlare: 0.16,
    sitSkirtLift: 0,
    earPerk: 0.58 + breath * 0.1,
    earExcitement: 0.28,
    fingerCurlL: 0.14,
    fingerCurlR: 0.14
  }
}
