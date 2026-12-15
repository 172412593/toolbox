import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { FolderOpen, Play, Square, Terminal } from 'lucide-react'
import type {
  ExternalPluginRunResult,
  PluginFormField,
  PluginManifest,
  PythonStreamEvent
} from '@shared/types'
import { cn } from '../lib/cn'
import type { PluginActionTrigger, PluginTransferTrigger } from '../lib/plugin-registry'
import { CustomUiPluginHost } from './CustomUiPluginHost'
import { SplitPane } from './SplitPane'
import { TerminalConsole } from './TerminalConsole'

const CodeEditor = lazy(() => import('./CodeEditor').then((m) => ({ default: m.CodeEditor })))
const MAX_STREAM_EVENTS = 1500
import {
  BrandLogoLoader,
  Button,
  Card,
  CopyButton,
  DropdownSelect,
  Input,
  Textarea,
  ToggleSwitch
} from './ui'

interface ExternalPluginHostProps {
  manifest: PluginManifest
  actionTrigger?: PluginActionTrigger | null
  incomingTransfer?: PluginTransferTrigger | null
  onFocusSelf?: () => void
  onOpenAiSettings?: () => void
}

function buildInitialValues(fields: PluginFormField[]): Record<string, unknown> {
  const initial: Record<string, unknown> = {}
  for (const field of fields) {
    if (field.defaultValue !== undefined) {
      initial[field.key] = field.defaultValue
    } else if (field.type === 'boolean') {
      initial[field.key] = false
    } else if (field.type === 'number') {
      initial[field.key] = 0
    } else if (field.type === 'select') {
      initial[field.key] = field.options?.[0]?.value ?? ''
    } else {
      initial[field.key] = ''
    }
  }
  return initial
}

export const ExternalPluginHost = memo(function ExternalPluginHost({
  manifest,
  actionTrigger,
  incomingTransfer,
  onFocusSelf,
  onOpenAiSettings
}: ExternalPluginHostProps) {
  if (manifest.entry) {
    return (
      <CustomUiPluginHost
        manifest={manifest}
        actionTrigger={actionTrigger}
        incomingTransfer={incomingTransfer}
        onFocusSelf={onFocusSelf}
        onOpenAiSettings={onOpenAiSettings}
      />
    )
  }

  return <SchemaExternalPluginHost manifest={manifest} actionTrigger={actionTrigger} />
})

function SchemaExternalPluginHost({ manifest, actionTrigger }: ExternalPluginHostProps) {
  const fields = useMemo(() => manifest.uiSchema?.fields ?? [], [manifest])
  const [values, setValues] = useState<Record<string, unknown>>(() =>
    buildInitialValues(fields)
  )
  const [engine, setEngine] = useState<'auto' | 'uv' | 'python'>('auto')
  const [running, setRunning] = useState(false)
  const [logs, setLogs] = useState<PythonStreamEvent[]>([])
  const [runResult, setRunResult] = useState<ExternalPluginRunResult | null>(null)
  const activeRunIdRef = useRef<string | null>(null)
  const lastActionSeqRef = useRef(0)

  useEffect(() => {
    setValues(buildInitialValues(fields))
    setLogs([])
    setRunResult(null)
  }, [manifest.id, fields])

  const handleRunWithInput = async (overrideInput?: Record<string, unknown>) => {
    const runId = `ext_${manifest.id}_${Date.now()}`
    activeRunIdRef.current = runId
    setRunning(true)
    setLogs([])
    setRunResult(null)

    try {
      const res = await window.toolbox.plugins.runExternal({
        pluginId: manifest.id,
        runId,
        input: overrideInput ? { ...values, ...overrideInput } : values,
        engine
      })
      setRunResult(res)
    } finally {
      setRunning(false)
    }
  }

  useEffect(() => {
    if (!actionTrigger || actionTrigger.seq === lastActionSeqRef.current) return
    lastActionSeqRef.current = actionTrigger.seq
    const matched = manifest.actions?.find((a) => a.id === actionTrigger.actionId)
    const mergedInput =
      matched?.defaultInput || actionTrigger.payload
        ? { ...(matched?.defaultInput ?? {}), ...(actionTrigger.payload ?? {}) }
        : undefined
    void handleRunWithInput(mergedInput)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actionTrigger])

  useEffect(() => {
    const queue: PythonStreamEvent[] = []
    let rafId: number | null = null

    const flush = () => {
      rafId = null
      if (queue.length === 0) return
      const batch = queue.splice(0, queue.length)
      setLogs((prev) => {
        const merged = prev.concat(batch)
        return merged.length > MAX_STREAM_EVENTS ? merged.slice(-MAX_STREAM_EVENTS) : merged
      })
    }

    const off = window.toolbox.python.onStream((event) => {
      if (event.runId !== activeRunIdRef.current) return
      queue.push(event)
      if (rafId === null) {
        rafId = requestAnimationFrame(flush)
      }
    })
    return () => {
      off()
      if (rafId !== null) cancelAnimationFrame(rafId)
      if (activeRunIdRef.current) {
        void window.toolbox.python.cancel(activeRunIdRef.current)
        activeRunIdRef.current = null
      }
    }
  }, [])

  const setFieldValue = (key: string, val: unknown) => {
    setValues((prev) => ({ ...prev, [key]: val }))
  }

  const handlePickPath = async (field: PluginFormField) => {
    const picked = await window.toolbox.app.pickPath({
      title: field.label,
      mode: field.type === 'directory' ? 'directory' : 'file',
      filters:
        field.accept && field.accept.length > 0
          ? [{ name: field.label, extensions: field.accept }]
          : undefined
    })
    if (picked) {
      setFieldValue(field.key, picked)
    }
  }

  const handleRun = async () => {
    await handleRunWithInput()
  }

  const handleCancel = async () => {
    if (activeRunIdRef.current) {
      await window.toolbox.python.cancel(activeRunIdRef.current)
    }
  }

  const structuredEntries = useMemo(() => {
    if (
      !runResult?.result ||
      typeof runResult.result !== 'object' ||
      Array.isArray(runResult.result)
    ) {
      return null
    }
    return Object.entries(runResult.result as Record<string, unknown>)
  }, [runResult])

  const nestedJson = useMemo(() => {
    if (!structuredEntries) return ''
    const complex = structuredEntries.filter(([, v]) => typeof v === 'object' && v !== null)
    if (complex.length === 0) return ''
    return JSON.stringify(Object.fromEntries(complex), null, 2)
  }, [structuredEntries])

  const formattedResultText = useMemo(() => {
    if (!runResult) return ''
    if (runResult.result !== undefined) {
      return typeof runResult.result === 'string'
        ? runResult.result
        : JSON.stringify(runResult.result, null, 2)
    }
    return runResult.stdout
  }, [runResult])

  return (
    <div className="h-full min-h-0">
      <SplitPane
        direction="horizontal"
        initialRatio={0.42}
        minFirstPx={280}
        minSecondPx={320}
        first={
          <Card className="flex h-full min-h-0 flex-col overflow-hidden">
            <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-4 py-3">
              <div>
                <h3 className="text-[13px] font-semibold">输入参数</h3>
                <p className="mt-0.5 font-mono text-[11px] text-[var(--text-3)]">
                  {manifest.pythonScript || manifest.nodeScript}
                </p>
              </div>
              {manifest.dirPath && (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => window.toolbox.app.openPath(manifest.dirPath!)}
                  title="打开插件源码目录"
                >
                  <FolderOpen className="h-3 w-3" />
                  源码
                </Button>
              )}
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-4">
              {fields.length === 0 ? (
                <p className="text-xs text-[var(--text-3)]">
                  此插件无需额外输入参数，直接点击下方按钮运行。
                </p>
              ) : (
                fields.map((field) => {
                  const value = values[field.key]
                  return (
                    <div key={field.key} className="space-y-1.5">
                      <label className="block text-xs font-medium text-[var(--text-2)]">
                        {field.label}
                        {field.required && <span className="ml-1 text-red-400">*</span>}
                      </label>

                      {field.type === 'text' && (
                        <Input
                          value={String(value ?? '')}
                          placeholder={field.placeholder}
                          onChange={(e) => setFieldValue(field.key, e.target.value)}
                        />
                      )}

                      {field.type === 'number' && (
                        <Input
                          type="number"
                          className="font-mono tabular-nums"
                          value={String(value ?? '')}
                          placeholder={field.placeholder}
                          onChange={(e) =>
                            setFieldValue(
                              field.key,
                              e.target.value === '' ? '' : Number(e.target.value)
                            )
                          }
                        />
                      )}

                      {field.type === 'textarea' && (
                        <Textarea
                          rows={field.rows ?? 5}
                          value={String(value ?? '')}
                          placeholder={field.placeholder}
                          onChange={(e) => setFieldValue(field.key, e.target.value)}
                        />
                      )}

                      {field.type === 'select' && (
                        <DropdownSelect
                          className="w-full"
                          value={String(value ?? '')}
                          onChange={(next) => setFieldValue(field.key, next)}
                          options={(field.options ?? []).map((opt) => ({
                            value: opt.value,
                            label: opt.label
                          }))}
                        />
                      )}

                      {field.type === 'boolean' && (
                        <ToggleSwitch
                          checked={Boolean(value)}
                          onChange={(next) => setFieldValue(field.key, next)}
                          label={field.description || '启用该选项'}
                        />
                      )}

                      {(field.type === 'file' || field.type === 'directory') && (
                        <div className="flex gap-2">
                          <Input
                            className="font-mono text-xs"
                            value={String(value ?? '')}
                            placeholder={
                              field.placeholder ||
                              (field.type === 'directory' ? '选择目录路径...' : '选择文件路径...')
                            }
                            onChange={(e) => setFieldValue(field.key, e.target.value)}
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={() => handlePickPath(field)}
                          >
                            <FolderOpen className="h-3.5 w-3.5" />
                            浏览
                          </Button>
                        </div>
                      )}

                      {field.description && field.type !== 'boolean' && (
                        <p className="text-[11px] text-[var(--text-3)]">{field.description}</p>
                      )}
                    </div>
                  )
                })
              )}
            </div>

            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-hairline)] bg-[var(--code-bg)] px-4 py-3">
              {manifest.runtime === 'python' ? (
                <DropdownSelect<'auto' | 'uv' | 'python'>
                  value={engine}
                  onChange={setEngine}
                  placement="top"
                  options={[
                    { value: 'auto', label: '引擎: 自动', hint: '优先 uv' },
                    { value: 'uv', label: '引擎: uv run', hint: 'PEP 723' },
                    { value: 'python', label: '引擎: Python' }
                  ]}
                />
              ) : (
                <span className="font-mono text-[11px] text-[var(--text-3)]">
                  Node 隔离进程
                </span>
              )}

              {running ? (
                <Button size="sm" variant="danger" onClick={handleCancel}>
                  <Square className="h-3 w-3 fill-current" />
                  停止运行
                </Button>
              ) : (
                <Button size="sm" variant="primary" onClick={handleRun}>
                  <Play className="h-3 w-3 fill-current" />
                  {manifest.uiSchema?.submitLabel || '运行工具'}
                </Button>
              )}
            </div>
          </Card>
        }
        second={
          <SplitPane
            direction="vertical"
            initialRatio={0.6}
            minFirstPx={160}
            minSecondPx={140}
            first={
              <Card className="flex h-full min-h-0 flex-col overflow-hidden">
                <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-4">
                  <div className="flex items-center gap-2.5">
                    <span className="text-[13px] font-semibold">执行结果</span>
                    {runResult && (
                      <span className="inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-[var(--text-2)]">
                        <span
                          className={cn(
                            'h-1.5 w-1.5 rounded-full',
                            runResult.ok ? 'bg-emerald-500' : 'bg-red-500'
                          )}
                        />
                        {runResult.ok ? 'OK' : runResult.cancelled ? 'CANCELLED' : 'ERROR'} ·{' '}
                        {runResult.durationMs}ms
                      </span>
                    )}
                  </div>
                  <CopyButton text={formattedResultText} />
                </div>

                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  {!runResult ? (
                    <div className="flex h-full flex-col items-center justify-center bg-[var(--code-bg)] text-center text-[var(--text-3)]">
                      <Terminal className="mb-2 h-6 w-6 opacity-35" strokeWidth={1.5} />
                      <p className="text-xs">配置左侧参数后点击运行，结果将高亮呈现</p>
                    </div>
                  ) : !runResult.ok ? (
                    <div className="m-4 rounded-lg border border-red-500/25 bg-red-500/[0.06] p-3.5 font-mono text-xs whitespace-pre-wrap text-red-500 dark:text-red-400">
                      {runResult.error || '执行失败'}
                    </div>
                  ) : manifest.uiSchema?.outputMode === 'cards' && structuredEntries ? (
                    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-3.5 gap-3">
                      <div className="grid shrink-0 grid-cols-2 gap-px overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--border-hairline)] sm:grid-cols-3">
                        {structuredEntries
                          .filter(([, v]) => typeof v !== 'object' || v === null)
                          .map(([k, v]) => (
                            <div key={k} className="bg-[var(--code-bg)] p-3">
                              <div className="text-[11px] text-[var(--text-3)]">{k}</div>
                              <div className="mt-1 truncate font-mono text-sm font-semibold tabular-nums text-[var(--text-1)]">
                                {String(v)}
                              </div>
                            </div>
                          ))}
                      </div>
                      {nestedJson && (
                        <div className="min-h-[160px] flex-1 overflow-hidden rounded-lg border border-[var(--border-hairline)]">
                          <Suspense
                            fallback={<BrandLogoLoader size={24} className="bg-[var(--code-bg)]" />}
                          >
                            <CodeEditor value={nestedJson} language="json" readOnly />
                          </Suspense>
                        </div>
                      )}
                    </div>
                  ) : (
                    <Suspense
                      fallback={<BrandLogoLoader size={24} className="bg-[var(--code-bg)]" />}
                    >
                      <CodeEditor
                        value={formattedResultText || ''}
                        language={runResult.result !== undefined ? 'json' : 'plain'}
                        readOnly
                      />
                    </Suspense>
                  )}
                </div>
              </Card>
            }
            second={
              <TerminalConsole
                logs={logs}
                running={running}
                status={
                  runResult
                    ? {
                        ok: runResult.ok,
                        label: runResult.ok
                          ? (runResult.engineUsed || manifest.runtime).toUpperCase()
                          : runResult.cancelled
                            ? 'CANCELLED'
                            : 'ERROR',
                        durationMs: runResult.durationMs
                      }
                    : null
                }
                onClear={() => setLogs([])}
              />
            }
          />
        }
      />
    </div>
  )
}
