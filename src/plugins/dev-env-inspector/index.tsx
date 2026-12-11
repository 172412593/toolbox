import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Check, Copy, RefreshCw, Search } from 'lucide-react'
import type { PortEntry, SystemInfo } from '@shared/types'
import {
  Button,
  Card,
  CopyButton,
  Input,
  SegmentedControl
} from '@renderer/components/ui'
import { cn } from '@renderer/lib/cn'

type PortScope = 'all' | 'dev' | 'web'
type SortField = 'port' | 'pid' | 'processName'

const COMMON_WEB_PORTS = new Set([80, 443, 3000, 3001, 4173, 5000, 5173, 5174, 8000, 8080, 8081, 8888, 9000])
const DEV_PROC_RE = /(node|python|uv|deno|bun|vite|electron|java|go|ruby|php|nginx|postgres|redis|mysql|mongo|docker|code)/i

export default function DevEnvInspectorPlugin() {
  const [sysInfo, setSysInfo] = useState<SystemInfo | null>(null)
  const [ports, setPorts] = useState<PortEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [filter, setFilter] = useState('')
  const [scope, setScope] = useState<PortScope>('all')
  const [sortField, setSortField] = useState<SortField>('port')
  const [sortAsc, setSortAsc] = useState(true)
  const [copiedRow, setCopiedRow] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const [info, portList] = await Promise.all([
        window.toolbox.app.getSystemInfo(),
        window.toolbox.system.listPorts()
      ])
      setSysInfo(info)
      setPorts(portList)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  const toggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortAsc((a) => !a)
    } else {
      setSortField(field)
      setSortAsc(true)
    }
  }

  const copyQuick = async (text: string, marker: string) => {
    try {
      await window.toolbox.app.copyText(text)
    } catch {
      await navigator.clipboard.writeText(text)
    }
    setCopiedRow(marker)
    setTimeout(() => {
      setCopiedRow((prev) => (prev === marker ? null : prev))
    }, 1400)
  }

  const filteredPorts = useMemo(() => {
    const q = filter.trim().toLowerCase()
    const list = ports.filter((p) => {
      if (scope === 'dev' && !DEV_PROC_RE.test(p.processName)) return false
      if (scope === 'web' && !COMMON_WEB_PORTS.has(p.port)) return false
      if (!q) return true
      return (
        String(p.port).includes(q) ||
        String(p.pid).includes(q) ||
        p.processName.toLowerCase().includes(q) ||
        p.localAddress.toLowerCase().includes(q)
      )
    })

    return [...list].sort((a, b) => {
      const dir = sortAsc ? 1 : -1
      if (sortField === 'processName') {
        return a.processName.localeCompare(b.processName) * dir
      }
      return (a[sortField] - b[sortField]) * dir
    })
  }, [ports, filter, scope, sortField, sortAsc])

  const lanInterface = sysInfo?.networkInterfaces.find((n) => !n.internal)
  const usedMemMB = sysInfo ? sysInfo.totalMemMB - sysInfo.freeMemMB : 0
  const memPct = sysInfo && sysInfo.totalMemMB > 0
    ? Math.round((usedMemMB / sysInfo.totalMemMB) * 100)
    : 0
  const usedMemGB = sysInfo ? (usedMemMB / 1024).toFixed(1) : '—'
  const totalMemGB = sysInfo ? (sysInfo.totalMemMB / 1024).toFixed(0) : '—'

  return (
    <div className="mx-auto flex h-full max-w-6xl min-h-0 flex-col gap-4">
      {/* Unified Architectural Telemetry Strip */}
      <Card className="grid shrink-0 grid-cols-1 divide-y divide-[var(--border-hairline)] overflow-hidden sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
        <div className="p-4">
          <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--text-3)]">
            Host
          </div>
          <div className="mt-1.5 truncate text-[13.5px] font-semibold text-[var(--text-1)]">
            {sysInfo ? sysInfo.hostname : '—'}
          </div>
          <div className="mt-1 truncate font-mono text-[11px] text-[var(--text-3)]">
            {sysInfo ? `${sysInfo.platform}/${sysInfo.arch} · ${sysInfo.cpus} cores` : ''}
          </div>
        </div>

        <div className="border-t border-[var(--border-hairline)] p-4 sm:border-t-0 sm:border-l lg:border-l-0">
          <div className="flex items-center justify-between">
            <span className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--text-3)]">
              Memory
            </span>
            <span className="font-mono text-[10.5px] tabular-nums text-[var(--text-2)]">
              {memPct}%
            </span>
          </div>
          <div className="mt-1.5 font-mono text-[13.5px] font-semibold tabular-nums text-[var(--text-1)]">
            {sysInfo ? `${usedMemGB} / ${totalMemGB} GB` : '—'}
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-3)]">
            <div
              className={cn(
                'h-full rounded-full transition-all duration-300',
                memPct > 85 ? 'bg-red-500/80' : memPct > 70 ? 'bg-amber-500/80' : 'bg-[var(--text-1)]/75'
              )}
              style={{ width: `${memPct}%` }}
            />
          </div>
        </div>

        <div className="border-t border-[var(--border-hairline)] p-4 lg:border-t-0">
          <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--text-3)]">
            Runtime
          </div>
          <div className="mt-1.5 font-mono text-[13.5px] font-semibold tabular-nums text-[var(--text-1)]">
            {sysInfo ? `Node ${sysInfo.nodeVersion}` : '—'}
          </div>
          <div className="mt-1 font-mono text-[11px] tabular-nums text-[var(--text-3)]">
            {sysInfo ? `Electron ${sysInfo.electronVersion}` : ''}
          </div>
        </div>

        <div className="border-t border-[var(--border-hairline)] p-4 sm:border-l lg:border-t-0 lg:border-l-0">
          <div className="flex items-center justify-between">
            <span className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--text-3)]">
              LAN IPv4
            </span>
            <CopyButton text={lanInterface?.address || '127.0.0.1'} />
          </div>
          <div className="mt-1 truncate font-mono text-[13.5px] font-semibold tabular-nums text-[var(--text-1)]">
            {lanInterface?.address || '127.0.0.1'}
          </div>
          <div className="mt-1 truncate text-[11px] text-[var(--text-3)]">
            {lanInterface?.name || 'Loopback'}
          </div>
        </div>
      </Card>

      {/* Listening Ports Table */}
      <Card className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-[var(--border-hairline)] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-baseline gap-2">
              <h3 className="text-[13.5px] font-semibold">监听端口</h3>
              <span className="font-mono text-[11px] tabular-nums text-[var(--text-3)]">
                {filteredPorts.length} / {ports.length}
              </span>
            </div>

            <SegmentedControl<PortScope>
              value={scope}
              onChange={setScope}
              options={[
                { value: 'all', label: '全部' },
                { value: 'dev', label: '开发进程' },
                { value: 'web', label: '常用 Web' }
              ]}
            />
          </div>

          <div className="flex items-center gap-2">
            <div className="relative w-56">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-3)]" />
              <Input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="筛选端口 / 进程 / PID..."
                className="h-8 pl-8 text-xs"
              />
            </div>
            <Button size="sm" variant="primary" onClick={refresh} disabled={loading}>
              <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
              刷新
            </Button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-[var(--border-hairline)] bg-[var(--code-bg)] font-mono text-[10.5px] uppercase tracking-wider text-[var(--text-3)]">
              <tr>
                <SortableTh
                  label="Port"
                  active={sortField === 'port'}
                  asc={sortAsc}
                  onClick={() => toggleSort('port')}
                />
                <th className="px-4 py-2.5 font-medium">Proto</th>
                <th className="px-4 py-2.5 font-medium">Bind Address</th>
                <SortableTh
                  label="PID"
                  active={sortField === 'pid'}
                  asc={sortAsc}
                  onClick={() => toggleSort('pid')}
                />
                <SortableTh
                  label="Process"
                  active={sortField === 'processName'}
                  asc={sortAsc}
                  onClick={() => toggleSort('processName')}
                />
                <th className="px-4 py-2.5 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)] font-mono">
              {filteredPorts.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-12 text-center font-sans text-xs text-[var(--text-3)]"
                  >
                    {loading ? '正在扫描本机监听端口...' : '没有匹配的监听端口'}
                  </td>
                </tr>
              ) : (
                filteredPorts.map((entry, idx) => {
                  const urlKey = `url-${entry.port}-${entry.pid}`
                  const killKey = `kill-${entry.port}-${entry.pid}`
                  return (
                    <tr
                      key={`${entry.port}-${entry.pid}-${idx}`}
                      className="group transition-colors hover:bg-[var(--surface-2)]/60"
                    >
                      <td className="px-4 py-2 font-semibold tabular-nums text-[var(--text-1)]">
                        :{entry.port}
                      </td>
                      <td className="px-4 py-2 text-[var(--text-3)]">{entry.protocol}</td>
                      <td className="px-4 py-2 tabular-nums text-[var(--text-2)]">
                        {entry.localAddress}
                      </td>
                      <td className="px-4 py-2 tabular-nums text-[var(--text-3)]">{entry.pid}</td>
                      <td className="px-4 py-2 font-sans font-medium text-[var(--text-1)]">
                        {entry.processName}
                      </td>
                      <td className="px-4 py-2 text-right">
                        <div className="inline-flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                          <button
                            type="button"
                            onClick={() => copyQuick(`http://localhost:${entry.port}`, urlKey)}
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-[var(--text-2)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)] cursor-pointer"
                          >
                            {copiedRow === urlKey ? (
                              <Check className="h-3 w-3 text-emerald-500" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                            URL
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              copyQuick(
                                sysInfo?.platform === 'win32'
                                  ? `taskkill /PID ${entry.pid} /F`
                                  : `kill -9 ${entry.pid}`,
                                killKey
                              )
                            }
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-[var(--text-2)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)] cursor-pointer"
                          >
                            {copiedRow === killKey ? (
                              <Check className="h-3 w-3 text-emerald-500" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                            Kill 命令
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  )
}

function SortableTh({
  label,
  active,
  asc,
  onClick
}: {
  label: string
  active: boolean
  asc: boolean
  onClick: () => void
}) {
  return (
    <th className="px-4 py-2.5 font-medium">
      <button
        type="button"
        onClick={onClick}
        className="inline-flex items-center gap-1 transition-colors hover:text-[var(--text-1)] cursor-pointer"
      >
        <span>{label}</span>
        {active && (asc ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
      </button>
    </th>
  )
}
