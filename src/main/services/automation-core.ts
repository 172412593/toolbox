import type {
  AutomationRule,
  AutomationRunLog,
  AutomationStep,
  AutomationStepLog
} from '@shared/types'

function parseCronField(field: string, min: number, max: number, normalizeDow = false): Set<number> | null {
  const out = new Set<number>()
  const parts = field.split(',').map((p) => p.trim()).filter(Boolean)
  if (parts.length === 0) return null

  const addVal = (v: number): boolean => {
    const norm = normalizeDow && v === 7 ? 0 : v
    if (!Number.isInteger(norm) || norm < min || norm > max) return false
    out.add(norm)
    return true
  }

  for (const part of parts) {
    const [rangePart, stepPart] = part.split('/')
    const step = stepPart !== undefined ? Number(stepPart) : 1
    if (!Number.isInteger(step) || step <= 0) return null

    if (rangePart === '*') {
      for (let v = min; v <= max; v += step) addVal(v)
      continue
    }

    if (rangePart.includes('-')) {
      const [sRaw, eRaw] = rangePart.split('-')
      const start = Number(sRaw)
      const end = Number(eRaw)
      if (!Number.isInteger(start) || !Number.isInteger(end) || start > end) return null
      for (let v = start; v <= end; v += step) {
        if (!addVal(v)) return null
      }
      continue
    }

    const single = Number(rangePart)
    if (!Number.isInteger(single)) return null
    if (stepPart !== undefined) {
      for (let v = single; v <= max; v += step) {
        if (!addVal(v)) return null
      }
    } else if (!addVal(single)) {
      return null
    }
  }

  return out.size > 0 ? out : null
}

export function validateCronExpression(expr: string): { ok: boolean; error?: string } {
  const parts = String(expr || '').trim().split(/\s+/).filter(Boolean)
  if (parts.length !== 5) {
    return { ok: false, error: 'Cron 表达式必须包含 5 段（分 时 日 月 周），例如 "0 18 * * 1-5"' }
  }
  const mins = parseCronField(parts[0], 0, 59)
  const hours = parseCronField(parts[1], 0, 23)
  const doms = parseCronField(parts[2], 1, 31)
  const mons = parseCronField(parts[3], 1, 12)
  const dows = parseCronField(parts[4], 0, 6, true)
  if (!mins) return { ok: false, error: '分钟字段（0-59）语法无效' }
  if (!hours) return { ok: false, error: '小时字段（0-23）语法无效' }
  if (!doms) return { ok: false, error: '日期字段（1-31）语法无效' }
  if (!mons) return { ok: false, error: '月份字段（1-12）语法无效' }
  if (!dows) return { ok: false, error: '星期字段（0-7）语法无效' }
  return { ok: true }
}

export function matchesCronExpression(expr: string, date: Date): boolean {
  const parts = String(expr || '').trim().split(/\s+/).filter(Boolean)
  if (parts.length !== 5) return false
  const mins = parseCronField(parts[0], 0, 59)
  const hours = parseCronField(parts[1], 0, 23)
  const doms = parseCronField(parts[2], 1, 31)
  const mons = parseCronField(parts[3], 1, 12)
  const dows = parseCronField(parts[4], 0, 6, true)
  if (!mins || !hours || !doms || !mons || !dows) return false

  return (
    mins.has(date.getMinutes()) &&
    hours.has(date.getHours()) &&
    doms.has(date.getDate()) &&
    mons.has(date.getMonth() + 1) &&
    dows.has(date.getDay())
  )
}

function getPathValue(root: Record<string, unknown>, dotPath: string): unknown {
  let cur: unknown = root
  for (const seg of dotPath.split('.')) {
    if (cur === null || cur === undefined) return undefined
    if (Array.isArray(cur)) {
      const idx = Number(seg)
      cur = Number.isInteger(idx) ? cur[idx] : undefined
    } else if (typeof cur === 'object' && seg in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[seg]
    } else {
      return undefined
    }
  }
  return cur
}

export function interpolateTemplate(template: string, context: Record<string, unknown>): string {
  return String(template ?? '').replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, pathExpr) => {
    const val = getPathValue(context, String(pathExpr))
    if (val === undefined || val === null) return ''
    return typeof val === 'string' ? val : JSON.stringify(val)
  })
}

export function interpolateDeep(input: unknown, context: Record<string, unknown>): unknown {
  if (typeof input === 'string') return interpolateTemplate(input, context)
  if (Array.isArray(input)) return input.map((item) => interpolateDeep(item, context))
  if (input && typeof input === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      out[k] = interpolateDeep(v, context)
    }
    return out
  }
  return input
}

export interface AutomationStepExecutors {
  callMcpTool: (
    exposedName: string,
    args: Record<string, unknown>
  ) => Promise<{ ok: boolean; output: string; error?: string }>
  callAiPrompt: (params: {
    profileId?: string
    systemPrompt?: string
    prompt: string
  }) => Promise<{ ok: boolean; output: string; error?: string }>
  sendToTarget: (params: {
    targetId: string
    kind: string
    text?: string
    filePaths?: string[]
  }) => Promise<{ ok: boolean; output: string; error?: string }>
  writeClipboard: (text: string) => Promise<void>
  notify: (title: string, body: string) => Promise<void>
  petSay: (text: string) => Promise<void>
  petAsk: (prompt: string) => Promise<void>
}

export async function runAutomationPipeline(
  rule: AutomationRule,
  triggerData: Record<string, unknown>,
  executors: AutomationStepExecutors,
  onStepProgress?: (stepIdx: number, total: number, step: AutomationStep) => void
): Promise<AutomationRunLog> {
  const startedAt = Date.now()
  const now = new Date(startedAt)
  const pad = (n: number) => String(n).padStart(2, '0')
  const stepLogs: AutomationStepLog[] = []
  const stepOutputs: { output: string }[] = []

  const buildCtx = (): Record<string, unknown> => ({
    trigger: triggerData,
    steps: stepOutputs,
    last: stepOutputs[stepOutputs.length - 1] ?? { output: '' },
    now: {
      date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
      time: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
      iso: now.toISOString()
    }
  })

  let overallOk = true
  let stoppedEarly = false

  for (let i = 0; i < rule.steps.length; i++) {
    const step = rule.steps[i]
    onStepProgress?.(i, rule.steps.length, step)
    const stepStart = Date.now()
    const ctx = buildCtx()

    try {
      if (step.kind === 'condition') {
        const subject = interpolateTemplate(step.conditionInput || '{{last.output}}', ctx)
        const pattern = step.conditionRegex || ''
        let passed = subject.trim().length > 0
        if (pattern) {
          passed = new RegExp(pattern, 'i').test(subject)
        }
        const out = passed ? '条件满足，继续执行' : '条件未满足，已提前终止'
        stepOutputs.push({ output: subject })
        stepLogs.push({
          stepId: step.id,
          kind: step.kind,
          label: step.label || '条件检查',
          status: passed ? 'ok' : 'skipped',
          output: out,
          durationMs: Date.now() - stepStart
        })
        if (!passed) {
          stoppedEarly = true
          break
        }
        continue
      }

      if (step.kind === 'mcp_tool') {
        let rawArgs: Record<string, unknown> = {}
        if (step.mcpArgsJson && step.mcpArgsJson.trim()) {
          const parsed = JSON.parse(interpolateTemplate(step.mcpArgsJson, ctx))
          if (parsed && typeof parsed === 'object') rawArgs = parsed as Record<string, unknown>
        }
        const res = await executors.callMcpTool(step.mcpToolName || '', rawArgs)
        stepOutputs.push({ output: res.output || '' })
        stepLogs.push({
          stepId: step.id,
          kind: step.kind,
          label: step.label || `MCP: ${step.mcpToolName}`,
          status: res.ok ? 'ok' : 'error',
          output: (res.output || '').slice(0, 400),
          error: res.error,
          durationMs: Date.now() - stepStart
        })
        if (!res.ok) {
          overallOk = false
          break
        }
        continue
      }

      if (step.kind === 'ai_prompt') {
        const prompt = interpolateTemplate(step.aiPrompt || '', ctx)
        const systemPrompt = step.aiSystemPrompt
          ? interpolateTemplate(step.aiSystemPrompt, ctx)
          : undefined
        const res = await executors.callAiPrompt({
          profileId: step.aiProfileId,
          systemPrompt,
          prompt
        })
        stepOutputs.push({ output: res.output || '' })
        stepLogs.push({
          stepId: step.id,
          kind: step.kind,
          label: step.label || 'AI 处理',
          status: res.ok ? 'ok' : 'error',
          output: (res.output || '').slice(0, 400),
          error: res.error,
          durationMs: Date.now() - stepStart
        })
        if (!res.ok) {
          overallOk = false
          break
        }
        continue
      }

      if (step.kind === 'send_to') {
        const text = step.textTemplate ? interpolateTemplate(step.textTemplate, ctx) : undefined
        const fp = step.filePathTemplate ? interpolateTemplate(step.filePathTemplate, ctx).trim() : ''
        const res = await executors.sendToTarget({
          targetId: step.targetId || 'pet:manbo',
          kind: fp ? 'file' : 'text',
          text,
          filePaths: fp ? [fp] : undefined
        })
        stepOutputs.push({ output: res.output || '' })
        stepLogs.push({
          stepId: step.id,
          kind: step.kind,
          label: step.label || `发送到 ${step.targetId}`,
          status: res.ok ? 'ok' : 'error',
          output: res.output,
          error: res.error,
          durationMs: Date.now() - stepStart
        })
        if (!res.ok) {
          overallOk = false
          break
        }
        continue
      }

      if (step.kind === 'clipboard_write') {
        const text = interpolateTemplate(step.textTemplate || '{{last.output}}', ctx)
        await executors.writeClipboard(text)
        stepOutputs.push({ output: text })
        stepLogs.push({
          stepId: step.id,
          kind: step.kind,
          label: step.label || '写入剪贴板',
          status: 'ok',
          output: text.slice(0, 200),
          durationMs: Date.now() - stepStart
        })
        continue
      }

      if (step.kind === 'notify') {
        const title = interpolateTemplate(step.notifyTitle || rule.name, ctx)
        const body = interpolateTemplate(step.textTemplate || '{{last.output}}', ctx)
        await executors.notify(title, body)
        stepOutputs.push({ output: body })
        stepLogs.push({
          stepId: step.id,
          kind: step.kind,
          label: step.label || '系统通知',
          status: 'ok',
          output: `${title}: ${body}`.slice(0, 200),
          durationMs: Date.now() - stepStart
        })
        continue
      }

      if (step.kind === 'pet_say') {
        const text = interpolateTemplate(step.textTemplate || '{{last.output}}', ctx)
        await executors.petSay(text)
        stepOutputs.push({ output: text })
        stepLogs.push({
          stepId: step.id,
          kind: step.kind,
          label: step.label || '曼波气泡播报',
          status: 'ok',
          output: text.slice(0, 200),
          durationMs: Date.now() - stepStart
        })
        continue
      }

      if (step.kind === 'pet_ask') {
        const prompt = interpolateTemplate(step.textTemplate || '{{last.output}}', ctx)
        await executors.petAsk(prompt)
        stepOutputs.push({ output: prompt })
        stepLogs.push({
          stepId: step.id,
          kind: step.kind,
          label: step.label || '交给曼波 Agent 执行',
          status: 'ok',
          output: prompt.slice(0, 200),
          durationMs: Date.now() - stepStart
        })
        continue
      }
    } catch (err) {
      overallOk = false
      stepOutputs.push({ output: '' })
      stepLogs.push({
        stepId: step.id,
        kind: step.kind,
        label: step.label || step.kind,
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - stepStart
      })
      break
    }
  }

  return {
    id: `arun_${startedAt}_${Math.random().toString(36).slice(2, 6)}`,
    ruleId: rule.id,
    ruleName: rule.name,
    triggerKind: rule.trigger.kind,
    ok: overallOk,
    stoppedEarly,
    startedAt,
    durationMs: Date.now() - startedAt,
    steps: stepLogs
  }
}
