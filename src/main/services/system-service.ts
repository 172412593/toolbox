import { app } from 'electron'
import { execFile } from 'node:child_process'
import os from 'node:os'
import { promisify } from 'node:util'
import type { PortEntry, SystemInfo } from '@shared/types'
import { getExternalPluginsDir } from './external-plugins'

const execFileAsync = promisify(execFile)

export function getSystemInfo(): SystemInfo {
  const cpus = os.cpus()
  const rawIfaces = os.networkInterfaces()
  const networkInterfaces: SystemInfo['networkInterfaces'] = []

  for (const [name, addrs] of Object.entries(rawIfaces)) {
    if (!addrs) continue
    for (const addr of addrs) {
      if (addr.family === 'IPv4') {
        networkInterfaces.push({
          name,
          address: addr.address,
          family: addr.family,
          internal: addr.internal
        })
      }
    }
  }

  return {
    platform: process.platform,
    release: os.release(),
    arch: process.arch,
    hostname: os.hostname(),
    cpus: cpus.length,
    cpuModel: cpus[0]?.model || 'Unknown',
    totalMemMB: Math.round(os.totalmem() / 1024 / 1024),
    freeMemMB: Math.round(os.freemem() / 1024 / 1024),
    uptimeSeconds: Math.round(os.uptime()),
    nodeVersion: process.versions.node,
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    appVersion: app.getVersion(),
    pluginsDir: getExternalPluginsDir(),
    networkInterfaces
  }
}

async function getWindowsProcessMap(): Promise<Map<number, string>> {
  const map = new Map<number, string>()
  try {
    const { stdout } = await execFileAsync('tasklist', ['/FO', 'CSV', '/NH'], {
      timeout: 8000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024
    })
    for (const line of stdout.split(/\r?\n/)) {
      const match = line.match(/^"([^"]+)","(\d+)"/)
      if (match) {
        map.set(Number(match[2]), match[1])
      }
    }
  } catch {
    // Ignore process name resolution failures
  }
  return map
}

export async function listListeningPorts(): Promise<PortEntry[]> {
  if (process.platform === 'win32') {
    const [{ stdout }, procMap] = await Promise.all([
      execFileAsync('netstat', ['-ano'], {
        timeout: 8000,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024
      }),
      getWindowsProcessMap()
    ])

    const seen = new Set<string>()
    const entries: PortEntry[] = []

    for (const rawLine of stdout.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line.startsWith('TCP') && !line.startsWith('UDP')) continue
      const parts = line.split(/\s+/)
      const protocol = parts[0]

      if (protocol === 'TCP' && parts.length >= 5) {
        const state = parts[3]
        if (state !== 'LISTENING') continue
        const local = parts[1]
        const pid = Number(parts[4])
        const lastColon = local.lastIndexOf(':')
        if (lastColon === -1) continue
        const localAddress = local.slice(0, lastColon)
        const port = Number(local.slice(lastColon + 1))
        if (!Number.isFinite(port)) continue

        const key = `${protocol}:${localAddress}:${port}:${pid}`
        if (seen.has(key)) continue
        seen.add(key)

        entries.push({
          protocol,
          localAddress,
          port,
          state,
          pid,
          processName: procMap.get(pid) || 'Unknown'
        })
      }
    }

    return entries.sort((a, b) => a.port - b.port)
  }

  try {
    const { stdout } = await execFileAsync('lsof', ['-iTCP', '-sTCP:LISTEN', '-P', '-n'], {
      timeout: 8000
    })
    const entries: PortEntry[] = []
    const lines = stdout.split(/\r?\n/).slice(1)
    for (const line of lines) {
      const parts = line.trim().split(/\s+/)
      if (parts.length < 9) continue
      const processName = parts[0]
      const pid = Number(parts[1])
      const addrPart = parts[8]
      const lastColon = addrPart.lastIndexOf(':')
      if (lastColon === -1) continue
      const port = Number(addrPart.slice(lastColon + 1))
      if (!Number.isFinite(port)) continue
      entries.push({
        protocol: 'TCP',
        localAddress: addrPart.slice(0, lastColon),
        port,
        state: 'LISTENING',
        pid,
        processName
      })
    }
    return entries.sort((a, b) => a.port - b.port)
  } catch {
    return []
  }
}
