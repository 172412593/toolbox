import { useCallback, useEffect, useState } from 'react'
import {
  CheckCircle2,
  Clock,
  Clipboard,
  FolderSearch,
  Play,
  Plus,
  Trash2,
  Workflow,
  XCircle
} from 'lucide-react'
import type {
  AutomationRule,
  AutomationSnapshot,
  AutomationStep,
  AutomationStepKind,
  AutomationTriggerKind
} from '@shared/types'
import { cn } from '../lib/cn'
import { Button, Card, Input, SegmentedControl, ToggleSwitch } from './ui'

const STEP_KIND_LABELS: Record<AutomationStepKind, string> = {
  ai_prompt: 'AI 处理',
  mcp_tool: '调用 MCP 工具',
  condition: '条件判断',
  send_to: 'Send To 流转',
  clipboard_write: '写入剪贴板',
  notify: '系统通知',
  pet_say: '曼波气泡播报',
  pet_ask: '交给曼波 Agent'
}

export function AutomationPanel() {
  const [snap, setSnap] = useState<AutomationSnapshot>({ rules: [], recentLogs: [] })
  const [runningId, setRunningId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  // Quick Rule Builder state
  const [name, setName] = useState('')
  const [triggerKind, setTriggerKind] = useState<AutomationTriggerKind>('cron')
  const [cronExpr, setCronExpr] = useState('0 18 * * 1-5')
  const [watchDir, setWatchDir] = useState('')
  const [watchExts, setWatchExts] = useState('.png,.jpg,.webp')
  const [clipRegex, setClipRegex] = useState('')
  const [steps, setSteps] = useState<AutomationStep[]>([
    {
      id: 's1',
      kind: 'pet_say',
      label: '曼波播报',
      textTemplate: '自动化已触发：{{trigger.text}}'
    }
  ])

  const load = useCallback(async () => {
    const s = await window.toolbox.automation.getSnapshot()
    setSnap(s)
  }, [])

  useEffect(() => {
    void load()
    const off = window.toolbox.automation.onChange((next) => setSnap(next))
    return () => off()
  }, [load])

  const handleToggleRule = async (rule: AutomationRule, enabled: boolean) => {
    const res = await window.toolbox.automation.upsertRule({ ...rule, enabled })
    if (!res.ok) setNotice({ kind: 'err', text: res.error || '更新失败' })
  }

  const handleRunNow = async (ruleId: string) => {
    setRunningId(ruleId)
    setNotice(null)
    try {
      const log = await window.toolbox.automation.runRule(ruleId)
      if (log) {
        setNotice({
          kind: log.ok ? 'ok' : 'err',
          text: log.ok
            ? `「${log.ruleName}」试跑成功（${log.steps.length} 步，${log.durationMs}ms）`
            : `「${log.ruleName}」执行失败，请查看下方日志`
        })
      }
    } finally {
      setRunningId(null)
    }
  }

  const handleSaveNewRule = async () => {
    if (!name.trim()) {
      setNotice({ kind: 'err', text: '请填写规则名称' })
      return
    }
    const trigger: AutomationRule['trigger'] =
      triggerKind === 'cron'
        ? { kind: 'cron', cron: cronExpr.trim() }
        : triggerKind === 'folder_watch'
          ? {
              kind: 'folder_watch',
              watchDir: watchDir.trim(),
              extensions: watchExts
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            }
          : triggerKind === 'clipboard'
            ? { kind: 'clipboard', clipboardRegex: clipRegex.trim(), cooldownSeconds: 10 }
            : { kind: 'manual' }

    const res = await window.toolbox.automation.upsertRule({
      id: '',
      name: name.trim(),
      enabled: true,
      trigger,
      steps,
      createdAt: Date.now(),
      updatedAt: Date.now()
    })
    if (!res.ok) {
      setNotice({ kind: 'err', text: res.error || '创建失败' })
      return
    }
    setCreating(false)
    setName('')
    setNotice({ kind: 'ok', text: '已创建并启用自动化工作流' })
  }

  const addStep = (kind: AutomationStepKind) => {
    const id = `s_${Date.now()}_${steps.length}`
    setSteps((prev) => [
      ...prev,
      {
        id,
        kind,
        label: STEP_KIND_LABELS[kind],
        textTemplate: kind === 'notify' || kind === 'pet_say' || kind === 'pet_ask' || kind === 'clipboard_write' ? '{{last.output}}' : undefined,
        aiPrompt: kind === 'ai_prompt' ? '请处理以下内容：\n{{trigger.text}}' : undefined,
        mcpToolName: kind === 'mcp_tool' ? '' : undefined,
        mcpArgsJson: kind === 'mcp_tool' ? '{}' : undefined,
        targetId: kind === 'send_to' ? 'pet:manbo' : undefined,
        conditionInput: kind === 'condition' ? '{{trigger.text}}' : undefined,
        conditionRegex: kind === 'condition' ? '.+' : undefined
      }
    ])
  }

  return (
    <div className="space-y-4">
      {notice && (
        <div
          className={cn(
            'flex items-center justify-between gap-2 rounded-lg border px-3.5 py-2 text-xs',
            notice.kind === 'ok'
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-400'
              : 'border-rose-500/35 bg-rose-500/10 text-rose-400'
          )}
        >
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="opacity-70 hover:opacity-100">
            ✕
          </button>
        </div>
      )}

      {/* Header & Rules */}
      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-amber-500/35 bg-amber-500/12 text-amber-500">
              <Workflow className="h-4.5 w-4.5" />
            </div>
            <div>
              <h3 className="text-[13px] font-semibold text-[var(--text-1)]">
                本地事件总线与自动化编排（Trigger → Pipe → Action）
              </h3>
              <p className="mt-0.5 text-xs text-[var(--text-3)]">
                串联 Cron 定时、文件夹监听、剪贴板规则与全局 AI / MCP 工具 / 曼波播报，支持 `&#123;&#123;trigger.text&#125;&#125;` / `&#123;&#123;last.output&#125;&#125;` 插值
              </p>
            </div>
          </div>
          <Button size="sm" variant="primary" onClick={() => setCreating((v) => !v)}>
            <Plus className="h-3.5 w-3.5" />
            {creating ? '收起编辑器' : '新建自动化'}
          </Button>
        </div>

        {/* Create New Rule Builder */}
        {creating && (
          <div className="space-y-3 rounded-xl border border-amber-500/30 bg-[var(--code-bg)] p-3.5">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
              <div className="sm:col-span-5">
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-2)]">规则名称</label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：截图自动上传 OSS"
                  className="text-xs"
                />
              </div>
              <div className="sm:col-span-7">
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-2)]">触发方式</label>
                <SegmentedControl<AutomationTriggerKind>
                  value={triggerKind}
                  onChange={setTriggerKind}
                  options={[
                    { value: 'cron', label: 'Cron 定时' },
                    { value: 'folder_watch', label: '目录监听' },
                    { value: 'clipboard', label: '剪贴板规则' },
                    { value: 'manual', label: '仅手动' }
                  ]}
                />
              </div>
            </div>

            {triggerKind === 'cron' && (
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-2)]">
                  5 段 Cron 表达式（分 时 日 月 周）
                </label>
                <Input
                  value={cronExpr}
                  onChange={(e) => setCronExpr(e.target.value)}
                  placeholder="0 18 * * 1-5"
                  className="font-mono text-xs"
                />
              </div>
            )}

            {triggerKind === 'folder_watch' && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                <div className="flex gap-1.5 sm:col-span-8">
                  <Input
                    value={watchDir}
                    onChange={(e) => setWatchDir(e.target.value)}
                    placeholder="要监听的本地文件夹绝对路径..."
                    className="font-mono text-xs"
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={async () => {
                      const p = await window.toolbox.app.pickPath({ title: '选择监听目录', mode: 'directory' })
                      if (p) setWatchDir(p)
                    }}
                  >
                    选择
                  </Button>
                </div>
                <Input
                  value={watchExts}
                  onChange={(e) => setWatchExts(e.target.value)}
                  placeholder=".png,.jpg,.pdf"
                  className="font-mono text-xs sm:col-span-4"
                />
              </div>
            )}

            {triggerKind === 'clipboard' && (
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-2)]">
                  剪贴板正则匹配规则（留空匹配所有新文本）
                </label>
                <Input
                  value={clipRegex}
                  onChange={(e) => setClipRegex(e.target.value)}
                  placeholder="例如：^https?:// 或 Error|Exception"
                  className="font-mono text-xs"
                />
              </div>
            )}

            {/* Pipeline Steps */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-[var(--text-2)]">
                  执行流水线步骤 ({steps.length})
                </span>
                <div className="flex flex-wrap gap-1">
                  {(['ai_prompt', 'mcp_tool', 'send_to', 'clipboard_write', 'pet_say', 'notify'] as AutomationStepKind[]).map(
                    (k) => (
                      <Button key={k} size="xs" variant="ghost" onClick={() => addStep(k)}>
                        + {STEP_KIND_LABELS[k]}
                      </Button>
                    )
                  )}
                </div>
              </div>

              {steps.map((st, idx) => (
                <div
                  key={st.id}
                  className="space-y-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-1)] p-2.5 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[var(--text-1)]">
                      #{idx + 1} · {STEP_KIND_LABELS[st.kind]}
                    </span>
                    <button
                      type="button"
                      className="text-[var(--text-3)] hover:text-rose-400"
                      onClick={() => setSteps((prev) => prev.filter((x) => x.id !== st.id))}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {st.kind === 'ai_prompt' && (
                    <Input
                      value={st.aiPrompt || ''}
                      onChange={(e) =>
                        setSteps((prev) =>
                          prev.map((x) => (x.id === st.id ? { ...x, aiPrompt: e.target.value } : x))
                        )
                      }
                      placeholder="AI 提示词（可用 {{trigger.text}} / {{last.output}}）"
                      className="text-xs"
                    />
                  )}

                  {st.kind === 'mcp_tool' && (
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      <Input
                        value={st.mcpToolName || ''}
                        onChange={(e) =>
                          setSteps((prev) =>
                            prev.map((x) => (x.id === st.id ? { ...x, mcpToolName: e.target.value } : x))
                          )
                        }
                        placeholder="MCP 工具暴露名"
                        className="font-mono text-xs"
                      />
                      <Input
                        value={st.mcpArgsJson || '{}'}
                        onChange={(e) =>
                          setSteps((prev) =>
                            prev.map((x) => (x.id === st.id ? { ...x, mcpArgsJson: e.target.value } : x))
                          )
                        }
                        placeholder='参数 JSON，如 {"filePath":"{{trigger.filePath}}"}'
                        className="font-mono text-xs"
                      />
                    </div>
                  )}

                  {st.kind === 'send_to' && (
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      <Input
                        value={st.targetId || 'pet:manbo'}
                        onChange={(e) =>
                          setSteps((prev) =>
                            prev.map((x) => (x.id === st.id ? { ...x, targetId: e.target.value } : x))
                          )
                        }
                        placeholder="目标 ID（如 pet:manbo / builtin:json-studio）"
                        className="font-mono text-xs"
                      />
                      <Input
                        value={st.filePathTemplate || ''}
                        onChange={(e) =>
                          setSteps((prev) =>
                            prev.map((x) =>
                              x.id === st.id ? { ...x, filePathTemplate: e.target.value } : x
                            )
                          )
                        }
                        placeholder="文件路径模板（如 {{trigger.filePath}}）"
                        className="font-mono text-xs"
                      />
                    </div>
                  )}

                  {(st.kind === 'notify' ||
                    st.kind === 'pet_say' ||
                    st.kind === 'pet_ask' ||
                    st.kind === 'clipboard_write') && (
                    <Input
                      value={st.textTemplate || ''}
                      onChange={(e) =>
                        setSteps((prev) =>
                          prev.map((x) => (x.id === st.id ? { ...x, textTemplate: e.target.value } : x))
                        )
                      }
                      placeholder="文本模板（支持 {{trigger.text}} / {{last.output}} / {{now.date}}）"
                      className="text-xs"
                    />
                  )}
                </div>
              ))}
            </div>

            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setCreating(false)}>
                取消
              </Button>
              <Button size="sm" variant="primary" onClick={() => void handleSaveNewRule()}>
                保存并启用
              </Button>
            </div>
          </div>
        )}

        {/* Existing Rules List */}
        <div className="space-y-2">
          {snap.rules.map((rule) => (
            <div
              key={rule.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--code-bg)] px-3.5 py-2.5"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-[var(--text-1)]">{rule.name}</span>
                  <span className="inline-flex items-center gap-1 rounded bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-2)]">
                    {rule.trigger.kind === 'cron' && (
                      <>
                        <Clock className="h-2.5 w-2.5 text-amber-400" />
                        {rule.trigger.cron}
                      </>
                    )}
                    {rule.trigger.kind === 'folder_watch' && (
                      <>
                        <FolderSearch className="h-2.5 w-2.5 text-sky-400" />
                        {rule.trigger.watchDir || '未设目录'}
                      </>
                    )}
                    {rule.trigger.kind === 'clipboard' && (
                      <>
                        <Clipboard className="h-2.5 w-2.5 text-emerald-400" />
                        剪贴板规则
                      </>
                    )}
                    {rule.trigger.kind === 'manual' && '手动触发'}
                  </span>
                  <span className="font-mono text-[10px] text-[var(--text-3)]">
                    {rule.steps.length} 个步骤
                  </span>
                </div>
                {rule.description && (
                  <p className="mt-0.5 truncate text-[11px] text-[var(--text-3)]">
                    {rule.description}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <Button
                  size="xs"
                  variant="secondary"
                  disabled={runningId === rule.id}
                  onClick={() => void handleRunNow(rule.id)}
                >
                  <Play className="h-3 w-3" />
                  {runningId === rule.id ? '执行中...' : '试跑'}
                </Button>
                <ToggleSwitch
                  checked={rule.enabled}
                  onChange={(checked) => void handleToggleRule(rule, checked)}
                />
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => void window.toolbox.automation.deleteRule(rule.id)}
                >
                  <Trash2 className="h-3 w-3 text-rose-400" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      </Card>

      {/* Recent Run Logs */}
      <Card className="space-y-2.5 p-4">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold text-[var(--text-1)]">
            最近自动化执行日志 ({snap.recentLogs.length})
          </h4>
          {snap.recentLogs.length > 0 && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void window.toolbox.automation.clearLogs()}
            >
              清空日志
            </Button>
          )}
        </div>
        {snap.recentLogs.length === 0 ? (
          <p className="py-3 text-center text-xs text-[var(--text-3)]">
            暂无运行记录，可点击上方任意规则的「试跑」立即验证效果
          </p>
        ) : (
          <div className="max-h-56 space-y-1.5 overflow-y-auto">
            {snap.recentLogs.map((log) => (
              <div
                key={log.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] px-3 py-1.5 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2">
                  {log.ok ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
                  )}
                  <span className="truncate font-medium text-[var(--text-1)]">{log.ruleName}</span>
                  <span className="truncate text-[11px] text-[var(--text-3)]">
                    {log.steps.map((s) => `${s.label}(${s.status})`).join(' → ')}
                  </span>
                </div>
                <span className="shrink-0 font-mono text-[10px] text-[var(--text-3)]">
                  {log.durationMs}ms
                </span>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  )
}
