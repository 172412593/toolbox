import * as THREE from 'three'

export interface BoneRigInfo {
  bone: THREE.Bone
  bindPos: THREE.Vector3
  bindQuat: THREE.Quaternion
  bindScale: THREE.Vector3
  /** Parent bone's bind-pose world quaternion (used to apply exact world-space rotations) */
  parentBindWorldQ: THREE.Quaternion
  parentBindWorldQInv: THREE.Quaternion
  /** Bone's own bind-pose world quaternion */
  bindWorldQ: THREE.Quaternion
  bindWorldQInv: THREE.Quaternion
}

const WORLD_X = new THREE.Vector3(1, 0, 0)
const WORLD_Y = new THREE.Vector3(0, 1, 0)
const WORLD_Z = new THREE.Vector3(0, 0, 1)

const _qX = new THREE.Quaternion()
const _qY = new THREE.Quaternion()
const _qZ = new THREE.Quaternion()
const _qWorld = new THREE.Quaternion()
const _qTmp = new THREE.Quaternion()

/**
 * Create a world-space rotation quaternion using intuitive character axes:
 *  - pitchX (+ = lean/nod forward or swing limb forward; - = lean back)
 *  - yawY   (+ = turn character's left / counter-clockwise from top; - = turn right)
 *  - rollZ  (+ = tilt head right / raise left arm up; - = tilt left / lower left arm)
 * Order: Y (yaw) -> X (pitch) -> Z (roll) in character world frame.
 */
export function makeWorldQuat(pitchRad: number, yawRad: number, rollRad: number): THREE.Quaternion {
  const out = new THREE.Quaternion()
  if (yawRad !== 0) {
    _qY.setFromAxisAngle(WORLD_Y, yawRad)
    out.multiply(_qY)
  }
  if (pitchRad !== 0) {
    _qX.setFromAxisAngle(WORLD_X, pitchRad)
    out.multiply(_qX)
  }
  if (rollRad !== 0) {
    _qZ.setFromAxisAngle(WORLD_Z, rollRad)
    out.multiply(_qZ)
  }
  return out
}

/**
 * Convert a desired character-world-space rotation `worldDeltaQ` into the exact
 * parent-space pre-multiply quaternion (`localQ = result * bindQuat`) for a bone,
 * compensating for arbitrary oblique bind-pose orientations on Shoulder/Arm/Hip/Head.
 */
export function worldDeltaToParentSpace(
  rig: BoneRigInfo,
  worldDeltaQ: THREE.Quaternion,
  out = new THREE.Quaternion()
): THREE.Quaternion {
  // q_local = (q_parentWorld^-1 * worldDeltaQ * q_parentWorld) * bindQuat
  return out
    .copy(rig.parentBindWorldQInv)
    .multiply(worldDeltaQ)
    .multiply(rig.parentBindWorldQ)
    .normalize()
}

/**
 * Convenience: compute parent-space delta quaternion for intuitive (pitch, yaw, roll) in degrees.
 */
export function worldDegToParentSpace(
  rig: BoneRigInfo,
  pitchDeg: number,
  yawDeg: number,
  rollDeg: number,
  out = new THREE.Quaternion()
): THREE.Quaternion {
  const DEG = Math.PI / 180
  _qWorld.identity()
  if (yawDeg !== 0) {
    _qY.setFromAxisAngle(WORLD_Y, yawDeg * DEG)
    _qWorld.multiply(_qY)
  }
  if (pitchDeg !== 0) {
    _qX.setFromAxisAngle(WORLD_X, pitchDeg * DEG)
    _qWorld.multiply(_qX)
  }
  if (rollDeg !== 0) {
    _qZ.setFromAxisAngle(WORLD_Z, rollDeg * DEG)
    _qWorld.multiply(_qZ)
  }
  return worldDeltaToParentSpace(rig, _qWorld, out)
}

/**
 * Apply a world-space delta quaternion around the bone's own bind-pose world frame
 * (returns a local-space post-multiply quaternion: `localQ = bindQuat * result`).
 */
export function worldDeltaToLocalSpace(
  rig: BoneRigInfo,
  worldDeltaQ: THREE.Quaternion,
  out = new THREE.Quaternion()
): THREE.Quaternion {
  return out
    .copy(rig.bindWorldQInv)
    .multiply(worldDeltaQ)
    .multiply(rig.bindWorldQ)
    .normalize()
}

/**
 * Softly limit a quaternion's rotation angle using smooth hyperbolic compression (tanh),
 * preserving rotation axis while preventing extreme adult-rig rotations from clipping chibi anatomy.
 */
export function softClampQuatAngle(
  q: THREE.Quaternion,
  maxAngleRad: number,
  gain = 1.0,
  out = new THREE.Quaternion()
): THREE.Quaternion {
  out.copy(q).normalize()
  // Ensure shortest-arc hemisphere (w >= 0)
  if (out.w < 0) {
    out.x = -out.x
    out.y = -out.y
    out.z = -out.z
    out.w = -out.w
  }
  const sinHalf = Math.hypot(out.x, out.y, out.z)
  if (sinHalf < 1e-5) {
    return out.identity()
  }
  const angle = 2 * Math.atan2(sinHalf, out.w)
  const scaled = angle * gain
  const clampedAngle =
    maxAngleRad > 0.001 ? maxAngleRad * Math.tanh(scaled / maxAngleRad) : 0
  const half = clampedAngle * 0.5
  const s = Math.sin(half) / sinHalf
  out.x *= s
  out.y *= s
  out.z *= s
  out.w = Math.cos(half)
  return out.normalize()
}

/**
 * Smoothly blend a bone's local transform from bind pose toward a desired world-space
 * Euler delta (in degrees) on top of whatever pose is already set on `bone`.
 */
export function addWorldDegOverlay(
  rig: BoneRigInfo,
  pitchDeg: number,
  yawDeg: number,
  rollDeg: number
): void {
  if (Math.abs(pitchDeg) < 0.01 && Math.abs(yawDeg) < 0.01 && Math.abs(rollDeg) < 0.01) return
  worldDegToParentSpace(rig, pitchDeg, yawDeg, rollDeg, _qTmp)
  rig.bone.quaternion.premultiply(_qTmp).normalize()
}
