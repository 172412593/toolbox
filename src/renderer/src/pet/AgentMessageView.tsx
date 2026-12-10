import { useState, type ReactNode } from 'react'
import type { AgentStepRecord, DeliveredArtifact } from './agentHarness'

function formatDuration(ms?: number): string {
  if (!ms || ms < 0) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function stepIcon(step: AgentStepRecord): string {
  if (step.status === 'running') return step.kind === 'wait' ? '⏳' : '◌'
  if (step.status === 'error') return '✕'
  if (step.status === 'aborted') return '⏹'
  if (step.kind === 'reaction') return '🎭'
  if (step.kind === 'nudge') return '↻'
  if (step.kind === 'wait') return '⏱'
  return '✓'
}

export function AgentTraceCard({
  steps,
  live = false,
  statusText,
  totalDurationMs,
  onAbort
}: {
  steps: AgentStepRecord[]
  live?: boolean
  statusText?: string | null
  totalDurationMs?: number
  onAbort?: () => void
}) {
  const [open, setOpen] = useState(live)
  const [expandedStepId, setExpandedStepId] = useState<string | null>(null)

  const actionableSteps = steps.filter((s) => s.kind !== 'reaction')
  if (!live && actionableSteps.length === 0 && steps.length === 0) return null

  const isExpanded = live || open
  const okCount = actionableSteps.filter((s) => s.status === 'ok').length
  const errCount = actionableSteps.filter((s) => s.status === 'error').length

  return (
    <div className={`pet-trace ${live ? 'is-live' : ''}`}>
      <div
        className="pet-trace-head"
        onClick={() => {
          if (!live) setOpen((v) => !v)
        }}
        role={live ? undefined : 'button'}
      >
        <div className="pet-trace-head-left">
          <span className={`pet-trace-dot ${live ? 'pulse' : errCount > 0 ? 'warn' : 'ok'}`} />
          <span className="pet-trace-summary">
            {live
              ? statusText || `Agent 执行中（第 ${steps.length + 1} 步）...`
              : `已自主执行 ${actionableSteps.length || steps.length} 步${
                  errCount > 0 ? `（${okCount} 成功 / ${errCount} 失败）` : ''
                }${totalDurationMs ? ` · ${formatDuration(totalDurationMs)}` : ''}`}
          </span>
        </div>
        {live && onAbort ? (
          <button
            type="button"
            className="pet-trace-stop"
            onClick={(e) => {
              e.stopPropagation()
              onAbort()
            }}
          >
            ⏹ 停止
          </button>
        ) : (
          <span className="pet-trace-chevron">{isExpanded ? '▾' : '▸'}</span>
        )}
      </div>

      {isExpanded && steps.length > 0 && (
        <div className="pet-trace-list">
          {steps.map((s) => {
            const detailOpen = expandedStepId === s.id
            const canInspect = Boolean(s.resultRaw || (s.argsRaw && Object.keys(s.argsRaw).length > 0))
            return (
              <div key={s.id} className={`pet-trace-row status-${s.status}`}>
                <button
                  type="button"
                  className="pet-trace-row-btn"
                  onClick={() => {
                    if (canInspect) setExpandedStepId(detailOpen ? null : s.id)
                  }}
                  title={canInspect ? '点击展开参数与返回结果' : undefined}
                >
                  <span className={`pet-trace-icon status-${s.status}`}>{stepIcon(s)}</span>
                  <span className="pet-trace-label">{s.label}</span>
                  {s.kind === 'wait' && s.status === 'running' && s.waitRemainingSec !== undefined ? (
                    <span className="pet-trace-meta">{s.waitRemainingSec}s</span>
                  ) : s.durationMs !== undefined && s.durationMs > 0 ? (
                    <span className="pet-trace-meta">{formatDuration(s.durationMs)}</span>
                  ) : null}
                </button>
                {s.argsSummary && !detailOpen && (
                  <div className="pet-trace-sub">{s.argsSummary}</div>
                )}
                {detailOpen && (
                  <div className="pet-trace-detail">
                    {s.argsRaw && Object.keys(s.argsRaw).length > 0 && (
                      <pre className="pet-trace-pre">
                        参数: {JSON.stringify(s.argsRaw, null, 2).slice(0, 600)}
                      </pre>
                    )}
                    {s.resultRaw && (
                      <pre className="pet-trace-pre">
                        返回: {s.resultRaw.slice(0, 1000)}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function renderInlineMarkdown(text: string): ReactNode[] {
  const nodes: ReactNode[] = []
  const re = /(\*\*[^*]+\*\*|`[^`\n]+`|https?:\/\/[^\s"'<>`)\]]+)/g
  let lastIdx = 0
  let keyIdx = 0
  for (const m of text.matchAll(re)) {
    const idx = m.index ?? 0
    if (idx > lastIdx) {
      nodes.push(text.slice(lastIdx, idx))
    }
    const token = m[0]
    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={`b_${keyIdx++}`}>{token.slice(2, -2)}</strong>)
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code key={`c_${keyIdx++}`} className="pet-inline-code">
          {token.slice(1, -1)}
        </code>
      )
    } else if (/^https?:\/\//i.test(token)) {
      const cleanUrl = token.replace(/[.,;!?，。；！？]+$/, '')
      const tail = token.slice(cleanUrl.length)
      nodes.push(
        <a
          key={`u_${keyIdx++}`}
          href={cleanUrl}
          className="pet-link"
          onClick={(e) => {
            e.preventDefault()
            void window.toolbox.app.openExternal(cleanUrl)
          }}
        >
          {cleanUrl}
        </a>
      )
      if (tail) nodes.push(tail)
    }
    lastIdx = idx + token.length
  }
  if (lastIdx < text.length) {
    nodes.push(text.slice(lastIdx))
  }
  return nodes
}

export function RichAgentText({ text }: { text: string }) {
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null)
  const parts = text.split(/(```[\s\S]*?```)/g)

  return (
    <div className="pet-rich-text">
      {parts.map((part, idx) => {
        if (part.startsWith('```') && part.endsWith('```')) {
          const inner = part.slice(3, -3)
          const firstNl = inner.indexOf('\n')
          const lang = firstNl !== -1 ? inner.slice(0, firstNl).trim() : ''
          const code = firstNl !== -1 ? inner.slice(firstNl + 1).replace(/\n$/, '') : inner.trim()
          return (
            <div key={`cb_${idx}`} className="pet-code-block">
              <div className="pet-code-head">
                <span>{lang || 'code'}</span>
                <button
                  type="button"
                  className="pet-code-copy"
                  onClick={() => {
                    void window.toolbox.app.copyText(code)
                    setCopiedIdx(idx)
                    setTimeout(() => setCopiedIdx((cur) => (cur === idx ? null : cur)), 1400)
                  }}
                >
                  {copiedIdx === idx ? '已复制 ✓' : '复制'}
                </button>
              </div>
              <pre className="pet-code-pre">{code}</pre>
            </div>
          )
        }
        if (!part) return null
        return (
          <div key={`tx_${idx}`} className="pet-text-seg">
            {renderInlineMarkdown(part)}
          </div>
        )
      })}
    </div>
  )
}

export function ArtifactStrip({ artifacts }: { artifacts: DeliveredArtifact[] }) {
  if (!artifacts || artifacts.length === 0) return null
  const iconFor = (a: DeliveredArtifact) => {
    if (a.mediaKind === 'video') return '🎬'
    if (a.mediaKind === 'image') return '🖼️'
    if (a.mediaKind === 'audio') return '🎵'
    if (a.kind === 'url') return '🔗'
    return '📄'
  }
  return (
    <div className="pet-artifacts">
      {artifacts.map((a) => (
        <div key={`${a.kind}:${a.value}`} className="pet-artifact-pill" title={a.value}>
          <span className="pet-artifact-name">
            {iconFor(a)} {a.label}
          </span>
          <div className="pet-artifact-ops">
            <button
              type="button"
              className="pet-artifact-btn"
              onClick={() => {
                if (a.kind === 'url') void window.toolbox.app.openExternal(a.value)
                else void window.toolbox.app.openPath(a.value)
              }}
            >
              打开
            </button>
            {a.kind === 'file' && (
              <button
                type="button"
                className="pet-artifact-btn"
                onClick={() => void window.toolbox.app.showInFolder(a.value)}
              >
                位置
              </button>
            )}
            <button
              type="button"
              className="pet-artifact-btn"
              onClick={() => void window.toolbox.app.copyText(a.value)}
            >
              复制
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}
