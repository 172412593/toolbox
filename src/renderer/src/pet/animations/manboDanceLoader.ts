import * as THREE from 'three'
import type { PetDanceId } from '@shared/types'

export interface DanceChannelData {
  boneName: string
  count: number
  times: Float32Array
  /** Packed quaternions [x, y, z, w] per keyframe (Three.js order) */
  quats: Float32Array
  /** Packed translations [x, y, z] per keyframe */
  positions: Float32Array
  /** Packed scales [x, y, z] per keyframe */
  scales: Float32Array
  hasTranslation: boolean
}

export interface ParsedManboDance {
  id: PetDanceId
  version: number
  duration: number
  ticksPerSecond: number
  channels: DanceChannelData[]
  hasRootMotion: boolean
}

const danceCache = new Map<PetDanceId, ParsedManboDance>()

export const PET_DANCE_META: Record<
  PetDanceId,
  { label: string; file?: string; description: string }
> = {
  shakeit: {
    label: 'Shake It (MMD)',
    file: './pet/shakeit.manbodance.gz',
    description: '活力动感 MMD 招牌舞蹈'
  },
  mmd1: {
    label: '元气宅舞 (MMD)',
    file: './pet/mmd1.manbodance.gz',
    description: '轻快可爱偶像舞步'
  },
  robot: {
    label: '机械舞 (Robot)',
    file: './pet/robot.manbodance.gz',
    description: '节拍感十足的机械舞'
  },
  walk: {
    label: '轻快漫步 (MMD)',
    file: './pet/walk.manbodance.gz',
    description: '优雅节拍走步动作'
  },
  procedural: {
    label: '曼波偶像舞 (Q版专编)',
    description: '16 拍专为 Q 版骨骼编排的活力偶像舞（含转圈、裙摆与丝带跟随）'
  }
}

async function fetchTextMaybeGzip(url: string): Promise<string> {
  const res = await fetch(url)
  if (!res.ok) {
    throw new Error(`加载舞蹈资源失败 (${res.status}): ${url}`)
  }
  const buf = await res.arrayBuffer()
  const bytes = new Uint8Array(buf)
  const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b

  if (isGzip && typeof DecompressionStream !== 'undefined') {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
    return await new Response(stream).text()
  }
  return new TextDecoder('utf-8').decode(bytes)
}

export function parseManboDanceText(id: PetDanceId, rawText: string): ParsedManboDance {
  const tokens = rawText.trim().split(/\s+/)
  let idx = 0
  const next = () => tokens[idx++] ?? ''
  const nextNum = () => Number.parseFloat(next()) || 0

  const magic = next()
  const version = Number.parseInt(next(), 10) || 0
  if (magic !== 'MANBODANCE' || version < 1 || version > 3) {
    throw new Error(`无效的 manbodance 文件头: ${magic} v${version}`)
  }

  const duration = Math.max(0.001, nextNum())
  const ticksPerSecond = Math.max(1, nextNum())
  const channelCount = Number.parseInt(next(), 10) || 0

  const channels: DanceChannelData[] = []
  let hasRootMotion = false
  const tmpQuat = new THREE.Quaternion()

  for (let c = 0; c < channelCount && idx < tokens.length; c++) {
    const boneName = next()
    const keyCount = Number.parseInt(next(), 10) || 0
    if (!boneName || keyCount <= 0) continue

    const times = new Float32Array(keyCount)
    const quats = new Float32Array(keyCount * 4)
    const positions = new Float32Array(keyCount * 3)
    const scales = new Float32Array(keyCount * 3)
    let hasTranslation = false

    for (let k = 0; k < keyCount; k++) {
      const t = nextNum()
      const w = nextNum()
      const x = nextNum()
      const y = nextNum()
      const z = nextNum()

      let tx = 0
      let ty = 0
      let tz = 0
      if (version >= 2) {
        tx = nextNum()
        ty = nextNum()
        tz = nextNum()
      }

      let sx = 1
      let sy = 1
      let sz = 1
      if (version >= 3) {
        sx = nextNum()
        sy = nextNum()
        sz = nextNum()
      }

      tmpQuat.set(x, y, z, w).normalize()
      times[k] = t
      quats[k * 4 + 0] = tmpQuat.x
      quats[k * 4 + 1] = tmpQuat.y
      quats[k * 4 + 2] = tmpQuat.z
      quats[k * 4 + 3] = tmpQuat.w

      positions[k * 3 + 0] = tx
      positions[k * 3 + 1] = ty
      positions[k * 3 + 2] = tz
      if (Math.abs(tx) + Math.abs(ty) + Math.abs(tz) > 0.00005) {
        hasTranslation = true
      }

      scales[k * 3 + 0] = sx
      scales[k * 3 + 1] = sy
      scales[k * 3 + 2] = sz
    }

    if (boneName === 'Hip' && hasTranslation) {
      hasRootMotion = true
    }

    channels.push({
      boneName,
      count: keyCount,
      times,
      quats,
      positions,
      scales,
      hasTranslation
    })
  }

  return {
    id,
    version,
    duration,
    ticksPerSecond,
    channels,
    hasRootMotion
  }
}

export async function loadManboDance(id: PetDanceId): Promise<ParsedManboDance | null> {
  if (id === 'procedural') return null
  const cached = danceCache.get(id)
  if (cached) return cached

  const meta = PET_DANCE_META[id]
  if (!meta?.file) return null

  const text = await fetchTextMaybeGzip(meta.file)
  const parsed = parseManboDanceText(id, text)
  danceCache.set(id, parsed)
  return parsed
}

const _qa = new THREE.Quaternion()
const _qb = new THREE.Quaternion()

export function sampleDanceChannel(
  ch: DanceChannelData,
  ticks: number,
  outPos: THREE.Vector3,
  outQuat: THREE.Quaternion,
  outScale: THREE.Vector3
): void {
  const n = ch.count
  if (n === 0) {
    outPos.set(0, 0, 0)
    outQuat.identity()
    outScale.set(1, 1, 1)
    return
  }

  if (n === 1 || ticks <= ch.times[0]) {
    outPos.set(ch.positions[0], ch.positions[1], ch.positions[2])
    outQuat.set(ch.quats[0], ch.quats[1], ch.quats[2], ch.quats[3])
    outScale.set(ch.scales[0], ch.scales[1], ch.scales[2])
    return
  }

  const last = n - 1
  if (ticks >= ch.times[last]) {
    outPos.set(ch.positions[last * 3], ch.positions[last * 3 + 1], ch.positions[last * 3 + 2])
    outQuat.set(ch.quats[last * 4], ch.quats[last * 4 + 1], ch.quats[last * 4 + 2], ch.quats[last * 4 + 3])
    outScale.set(ch.scales[last * 3], ch.scales[last * 3 + 1], ch.scales[last * 3 + 2])
    return
  }

  // Binary search for segment [lo, lo + 1]
  let lo = 0
  let hi = last
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1
    if (ch.times[mid] <= ticks) lo = mid
    else hi = mid
  }

  const t0 = ch.times[lo]
  const t1 = ch.times[lo + 1]
  const alpha = Math.max(0, Math.min(1, (ticks - t0) / Math.max(0.0001, t1 - t0)))

  const p0 = lo * 3
  const p1 = (lo + 1) * 3
  outPos.set(
    ch.positions[p0] + (ch.positions[p1] - ch.positions[p0]) * alpha,
    ch.positions[p0 + 1] + (ch.positions[p1 + 1] - ch.positions[p0 + 1]) * alpha,
    ch.positions[p0 + 2] + (ch.positions[p1 + 2] - ch.positions[p0 + 2]) * alpha
  )

  const q0 = lo * 4
  const q1 = (lo + 1) * 4
  _qa.set(ch.quats[q0], ch.quats[q0 + 1], ch.quats[q0 + 2], ch.quats[q0 + 3])
  _qb.set(ch.quats[q1], ch.quats[q1 + 1], ch.quats[q1 + 2], ch.quats[q1 + 3])
  outQuat.slerpQuaternions(_qa, _qb, alpha)

  outScale.set(
    ch.scales[p0] + (ch.scales[p1] - ch.scales[p0]) * alpha,
    ch.scales[p0 + 1] + (ch.scales[p1 + 1] - ch.scales[p0 + 1]) * alpha,
    ch.scales[p0 + 2] + (ch.scales[p1 + 2] - ch.scales[p0 + 2]) * alpha
  )
}
