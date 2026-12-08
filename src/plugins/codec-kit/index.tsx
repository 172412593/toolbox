import { useEffect, useMemo, useState } from 'react'
import { ArrowLeftRight, Pause, Play, RefreshCw } from 'lucide-react'
import { CodeEditor } from '@renderer/components/CodeEditor'
import { SplitPane } from '@renderer/components/SplitPane'
import {
  Button,
  Card,
  CopyButton,
  Input,
  SegmentedControl
} from '@renderer/components/ui'

type TabKey = 'base64' | 'url' | 'jwt' | 'time' | 'uuid'

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  bytes.forEach((b) => {
    binary += String.fromCharCode(b)
  })
  return btoa(binary)
}

function base64ToUtf8(b64: string): string {
  const normalized = b64.replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))
  return new TextDecoder().decode(bytes)
}

function formatRelativeDuration(diffSeconds: number): string {
  const abs = Math.abs(Math.round(diffSeconds))
  const days = Math.floor(abs / 86400)
  const hours = Math.floor((abs % 86400) / 3600)
  const mins = Math.floor((abs % 3600) / 60)
  if (days > 0) return `${days} 天 ${hours} 小时`
  if (hours > 0) return `${hours} 小时 ${mins} 分钟`
  return `${mins} 分钟`
}

export default function CodecKitPlugin() {
  const [tab, setTab] = useState<TabKey>('base64')
  const [source, setSource] = useState('Hello ToolBox · 开发者工具箱')
  const [encoded, setEncoded] = useState(() => utf8ToBase64('Hello ToolBox · 开发者工具箱'))
  const [error, setError] = useState<string | null>(null)

  const [jwtInput, setJwtInput] = useState(
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ0b29sYm94LWRldiIsIm5hbWUiOiJEZXZlbG9wZXIiLCJyb2xlIjoiYWRtaW4iLCJpYXQiOjE3MzAwMDAwMDAsImV4cCI6MTg5MzQ1NjAwMH0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'
  )

  const [nowMs, setNowMs] = useState(() => Date.now())
  const [clockRunning, setClockRunning] = useState(true)
  const [timestampInput, setTimestampInput] = useState(() =>
    String(Math.floor(Date.now() / 1000))
  )

  const [uuidCount, setUuidCount] = useState<'5' | '10' | '20'>('10')
  const [uuidUpper, setUuidUpper] = useState<'lower' | 'upper'>('lower')
  const [uuidHyphen, setUuidHyphen] = useState<'hyphen' | 'compact'>('hyphen')
  const [uuids, setUuids] = useState<string[]>(() =>
    Array.from({ length: 10 }, () => crypto.randomUUID())
  )

  useEffect(() => {
    if (!clockRunning) return
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [clockRunning])

  const regenerateUuids = (
    count = Number(uuidCount),
    upper = uuidUpper,
    hyphen = uuidHyphen
  ) => {
    const next = Array.from({ length: count }, () => {
      let id: string = crypto.randomUUID()
      if (hyphen === 'compact') id = id.replace(/-/g, '')
      if (upper === 'upper') id = id.toUpperCase()
      return id
    })
    setUuids(next)
  }

  const jwtParts = useMemo(() => jwtInput.trim().split('.'), [jwtInput])

  const jwtParsed = useMemo(() => {
    if (jwtParts.length < 2) {
      return { ok: false as const, error: 'JWT 格式应为 header.payload.signature' }
    }
    try {
      const header = JSON.parse(base64ToUtf8(jwtParts[0])) as Record<string, unknown>
      const payload = JSON.parse(base64ToUtf8(jwtParts[1])) as Record<string, unknown>
      const nowSec = Math.floor(Date.now() / 1000)
      const exp = typeof payload.exp === 'number' ? payload.exp : null
      const iat = typeof payload.iat === 'number' ? payload.iat : null
      return {
        ok: true as const,
        header,
        payload,
        exp,
        iat,
        expired: exp !== null ? exp < nowSec : null,
        expDiff: exp !== null ? exp - nowSec : null
      }
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : 'JWT 解码失败'
      }
    }
  }, [jwtParts])

  const parsedTime = useMemo(() => {
    const raw = timestampInput.trim()
    if (!raw) return null
    const num = Number(raw)
    const date = Number.isFinite(num)
      ? new Date(Math.abs(num) < 1e12 ? num * 1000 : num)
      : new Date(raw)
    if (Number.isNaN(date.getTime())) return null
    const ms = date.getTime()
    return {
      iso: date.toISOString(),
      local: date.toLocaleString('zh-CN', { hour12: false }),
      utc: date.toUTCString(),
      seconds: Math.floor(ms / 1000),
      millis: Math.floor(ms)
    }
  }, [timestampInput])

  const runEncode = (val = source, currentTab = tab) => {
    setError(null)
    try {
      setEncoded(currentTab === 'base64' ? utf8ToBase64(val) : encodeURIComponent(val))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const runDecode = (val = encoded, currentTab = tab) => {
    setError(null)
    try {
      setSource(currentTab === 'base64' ? base64ToUtf8(val) : decodeURIComponent(val))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl<TabKey>
          value={tab}
          onChange={(next) => {
            setTab(next)
            setError(null)
            if (next === 'base64' || next === 'url') {
              runEncode(source, next)
            }
          }}
          options={[
            { value: 'base64', label: 'Base64' },
            { value: 'url', label: 'URL 编解码' },
            { value: 'jwt', label: 'JWT 解析' },
            { value: 'time', label: '时间戳' },
            { value: 'uuid', label: 'UUID 批量' }
          ]}
        />

        {(tab === 'base64' || tab === 'url') && (
          <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums text-[var(--text-3)]">
            <span>原文 {new Blob([source]).size} B</span>
            <span>→</span>
            <span>编码 {new Blob([encoded]).size} B</span>
          </div>
        )}
      </div>

      {error && (
        <div className="shrink-0 rounded-lg border border-red-500/25 bg-red-500/[0.06] px-3.5 py-2 font-mono text-xs text-red-500 dark:text-red-400">
          {error}
        </div>
      )}

      {(tab === 'base64' || tab === 'url') && (
        <div className="min-h-0 flex-1">
          <SplitPane
            direction="horizontal"
            initialRatio={0.5}
            minFirstPx={220}
            minSecondPx={220}
            first={
              <Card className="flex h-full min-h-0 flex-col overflow-hidden">
                <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-3.5">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-3)]">
                    Plaintext (UTF-8)
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button size="xs" variant="primary" onClick={() => runEncode()}>
                      编码 →
                    </Button>
                    <CopyButton text={source} />
                  </div>
                </div>
                <div className="min-h-0 flex-1">
                  <CodeEditor
                    value={source}
                    onChange={(val) => {
                      setSource(val)
                      runEncode(val, tab)
                    }}
                    language="plain"
                    lineWrapping
                  />
                </div>
              </Card>
            }
            second={
              <Card className="flex h-full min-h-0 flex-col overflow-hidden">
                <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-3.5">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-3)]">
                    {tab === 'base64' ? 'Base64' : 'URL Encoded'}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        const tmp = source
                        setSource(encoded)
                        setEncoded(tmp)
                      }}
                      title="交换左右内容"
                    >
                      <ArrowLeftRight className="h-3 w-3" />
                    </Button>
                    <Button size="xs" variant="secondary" onClick={() => runDecode()}>
                      ← 解码
                    </Button>
                    <CopyButton text={encoded} />
                  </div>
                </div>
                <div className="min-h-0 flex-1">
                  <CodeEditor
                    value={encoded}
                    onChange={(val) => {
                      setEncoded(val)
                      runDecode(val, tab)
                    }}
                    language="plain"
                    lineWrapping
                  />
                </div>
              </Card>
            }
          />
        </div>
      )}

      {tab === 'jwt' && (
        <div className="flex min-h-0 flex-1 flex-col gap-3.5">
          <Card className="shrink-0 overflow-hidden">
            <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-3.5 py-2">
              <div className="flex items-center gap-3">
                <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-3)]">
                  Encoded JWT
                </span>
                <div className="hidden items-center gap-2.5 font-mono text-[10.5px] sm:flex">
                  <span className="text-[var(--syn-property)]">● Header</span>
                  <span className="text-[var(--syn-string)]">● Payload</span>
                  <span className="text-[var(--syn-number)]">● Signature</span>
                </div>
              </div>
              <CopyButton text={jwtInput} />
            </div>

            <div className="space-y-2 p-3">
              {/* Color-segmented live preview */}
              <div className="break-all rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] px-3 py-2 font-mono text-[11.5px] leading-relaxed">
                <span className="text-[var(--syn-property)]">{jwtParts[0] || ''}</span>
                {jwtParts.length > 1 && <span className="text-[var(--text-3)]">.</span>}
                <span className="text-[var(--syn-string)]">{jwtParts[1] || ''}</span>
                {jwtParts.length > 2 && <span className="text-[var(--text-3)]">.</span>}
                <span className="text-[var(--syn-number)]">{jwtParts.slice(2).join('.')}</span>
              </div>
              <Input
                value={jwtInput}
                onChange={(e) => setJwtInput(e.target.value)}
                placeholder="在此粘贴任意 JWT Token..."
                className="font-mono text-xs"
              />
            </div>

            {jwtParsed.ok && (
              <div className="flex flex-wrap items-center gap-4 border-t border-[var(--border-hairline)] bg-[var(--code-bg)] px-3.5 py-2 font-mono text-[11px] text-[var(--text-2)]">
                <span>ALG: {String(jwtParsed.header.alg ?? '—')}</span>
                {jwtParsed.iat && (
                  <span>
                    IAT: {new Date(jwtParsed.iat * 1000).toLocaleString('zh-CN', { hour12: false })}
                  </span>
                )}
                {jwtParsed.exp !== null && jwtParsed.expDiff !== null && (
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${jwtParsed.expired ? 'bg-red-500' : 'bg-emerald-500'}`}
                    />
                    {jwtParsed.expired
                      ? `已过期 (${formatRelativeDuration(jwtParsed.expDiff)}前)`
                      : `有效 · 剩余 ${formatRelativeDuration(jwtParsed.expDiff)}`}
                  </span>
                )}
              </div>
            )}
          </Card>

          {!jwtParsed.ok ? (
            <div className="rounded-lg border border-red-500/25 bg-red-500/[0.06] p-3 font-mono text-xs text-red-400">
              {jwtParsed.error}
            </div>
          ) : (
            <div className="min-h-0 flex-1">
              <SplitPane
                direction="horizontal"
                initialRatio={0.42}
                minFirstPx={200}
                minSecondPx={240}
                first={
                  <Card className="flex h-full min-h-0 flex-col overflow-hidden">
                    <div className="flex h-8.5 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-3.5">
                      <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-3)]">
                        Header · JSON
                      </span>
                      <CopyButton text={JSON.stringify(jwtParsed.header, null, 2)} />
                    </div>
                    <div className="min-h-0 flex-1">
                      <CodeEditor
                        value={JSON.stringify(jwtParsed.header, null, 2)}
                        language="json"
                        readOnly
                      />
                    </div>
                  </Card>
                }
                second={
                  <Card className="flex h-full min-h-0 flex-col overflow-hidden">
                    <div className="flex h-8.5 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-3.5">
                      <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-3)]">
                        Payload · JSON
                      </span>
                      <CopyButton text={JSON.stringify(jwtParsed.payload, null, 2)} />
                    </div>
                    <div className="min-h-0 flex-1">
                      <CodeEditor
                        value={JSON.stringify(jwtParsed.payload, null, 2)}
                        language="json"
                        readOnly
                      />
                    </div>
                  </Card>
                }
              />
            </div>
          )}
        </div>
      )}

      {tab === 'time' && (
        <div className="mx-auto w-full max-w-4xl space-y-4">
          {/* Live Clock Strip */}
          <Card className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="flex items-center gap-3">
              <span
                className={`h-2 w-2 rounded-full ${clockRunning ? 'bg-emerald-500 animate-pulse' : 'bg-[var(--text-3)]'}`}
              />
              <div>
                <div className="text-[11px] text-[var(--text-3)]">当前实时时钟</div>
                <div className="font-mono text-sm font-semibold tabular-nums text-[var(--text-1)]">
                  {Math.floor(nowMs / 1000)}s ·{' '}
                  {new Date(nowMs).toLocaleString('zh-CN', { hour12: false })}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <Button
                size="xs"
                variant="secondary"
                onClick={() => setClockRunning((r) => !r)}
              >
                {clockRunning ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                {clockRunning ? '暂停' : '继续'}
              </Button>
              <CopyButton text={String(Math.floor(nowMs / 1000))} label="复制秒" />
              <CopyButton text={String(nowMs)} label="复制毫秒" />
            </div>
          </Card>

          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-hairline)] p-4">
              <Input
                className="max-w-sm font-mono tabular-nums"
                value={timestampInput}
                onChange={(e) => setTimestampInput(e.target.value)}
                placeholder="输入 Unix 时间戳 (s/ms) 或 ISO 日期字符串..."
              />
              <Button
                size="sm"
                variant="primary"
                onClick={() => setTimestampInput(String(Math.floor(Date.now() / 1000)))}
              >
                填入当前秒
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setTimestampInput(new Date().toISOString())}
              >
                填入 ISO
              </Button>
            </div>

            {parsedTime ? (
              <div className="grid grid-cols-1 divide-y divide-[var(--border-hairline)] sm:grid-cols-2">
                {[
                  { label: '本地时间 (Local)', value: parsedTime.local },
                  { label: 'ISO 8601 (UTC)', value: parsedTime.iso },
                  { label: 'RFC 2822 (UTC)', value: parsedTime.utc },
                  { label: 'Unix 秒 (s)', value: String(parsedTime.seconds) },
                  { label: 'Unix 毫秒 (ms)', value: String(parsedTime.millis) }
                ].map((row, idx) => (
                  <div
                    key={row.label}
                    className={`flex items-center justify-between p-4 ${idx % 2 === 1 ? 'sm:border-l sm:border-[var(--border-hairline)]' : ''}`}
                  >
                    <div className="min-w-0 pr-2">
                      <div className="text-[11px] text-[var(--text-3)]">{row.label}</div>
                      <div className="mt-1 truncate font-mono text-xs font-medium tabular-nums text-[var(--text-1)]">
                        {row.value}
                      </div>
                    </div>
                    <CopyButton text={row.value} />
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-8 text-center text-xs text-[var(--text-3)]">
                请输入有效的秒级/毫秒级时间戳或标准日期字符串（如 2026-12-07T12:00:00Z）
              </div>
            )}
          </Card>
        </div>
      )}

      {tab === 'uuid' && (
        <Card className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <SegmentedControl<'5' | '10' | '20'>
                value={uuidCount}
                onChange={(val) => {
                  setUuidCount(val)
                  regenerateUuids(Number(val), uuidUpper, uuidHyphen)
                }}
                options={[
                  { value: '5', label: '5 个' },
                  { value: '10', label: '10 个' },
                  { value: '20', label: '20 个' }
                ]}
              />
              <SegmentedControl<'lower' | 'upper'>
                value={uuidUpper}
                onChange={(val) => {
                  setUuidUpper(val)
                  regenerateUuids(Number(uuidCount), val, uuidHyphen)
                }}
                options={[
                  { value: 'lower', label: '小写' },
                  { value: 'upper', label: '大写' }
                ]}
              />
              <SegmentedControl<'hyphen' | 'compact'>
                value={uuidHyphen}
                onChange={(val) => {
                  setUuidHyphen(val)
                  regenerateUuids(Number(uuidCount), uuidUpper, val)
                }}
                options={[
                  { value: 'hyphen', label: '带连字符' },
                  { value: 'compact', label: '32位紧凑' }
                ]}
              />
            </div>

            <div className="flex items-center gap-2">
              <Button size="xs" variant="primary" onClick={() => regenerateUuids()}>
                <RefreshCw className="h-3 w-3" />
                重新生成
              </Button>
              <CopyButton text={uuids.join('\n')} label="复制全部" />
            </div>
          </div>

          <div className="flex-1 divide-y divide-[var(--border-hairline)] overflow-y-auto bg-[var(--code-bg)]">
            {uuids.map((id, idx) => (
              <div
                key={`${id}-${idx}`}
                className="flex items-center justify-between px-4 py-2 font-mono text-xs text-[var(--text-1)] hover:bg-[var(--surface-2)]/40"
              >
                <div className="flex items-center gap-3">
                  <span className="w-5 text-right text-[10.5px] tabular-nums text-[var(--text-3)]">
                    {idx + 1}
                  </span>
                  <span>{id}</span>
                </div>
                <CopyButton text={id} />
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  )
}
