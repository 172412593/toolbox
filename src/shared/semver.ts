/**
 * Semver comparison supporting optional leading `v`, arbitrary numeric segments,
 * build metadata (`+...` ignored), and prerelease precedence (`1.0.0-beta.1 < 1.0.0`).
 */
export function compareSemver(a: string, b: string): number {
  const parse = (raw: string): { core: number[]; pre: string[] } => {
    const clean = String(raw || '0.0.0')
      .trim()
      .replace(/^v/i, '')
      .split('+')[0]
    const dashIdx = clean.indexOf('-')
    const corePart = dashIdx === -1 ? clean : clean.slice(0, dashIdx)
    const prePart = dashIdx === -1 ? '' : clean.slice(dashIdx + 1)
    const core = corePart.split('.').map((n) => Number.parseInt(n, 10) || 0)
    const pre = prePart ? prePart.split('.').filter(Boolean) : []
    return { core, pre }
  }

  const pa = parse(a)
  const pb = parse(b)
  const coreLen = Math.max(pa.core.length, pb.core.length, 3)
  for (let i = 0; i < coreLen; i++) {
    const diff = (pa.core[i] ?? 0) - (pb.core[i] ?? 0)
    if (diff !== 0) return diff
  }

  if (pa.pre.length === 0 && pb.pre.length === 0) return 0
  if (pa.pre.length === 0) return 1
  if (pb.pre.length === 0) return -1

  const preLen = Math.max(pa.pre.length, pb.pre.length)
  for (let i = 0; i < preLen; i++) {
    const ia = pa.pre[i]
    const ib = pb.pre[i]
    if (ia === undefined) return -1
    if (ib === undefined) return 1
    if (ia === ib) continue
    const na = /^\d+$/.test(ia)
    const nb = /^\d+$/.test(ib)
    if (na && nb) {
      return Number.parseInt(ia, 10) - Number.parseInt(ib, 10)
    }
    if (na !== nb) return na ? -1 : 1
    return ia < ib ? -1 : 1
  }
  return 0
}
