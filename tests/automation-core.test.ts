import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { AutomationRule } from '../src/shared/types.ts'
import {
  interpolateTemplate,
  matchesCronExpression,
  runAutomationPipeline,
  validateCronExpression
} from '../src/main/services/automation-core.ts'

describe('Phase 5 event bus & automation core', () => {
  it('validates and matches 5-field Cron expressions accurately', () => {
    assert.equal(validateCronExpression('0 18 * * 1-5').ok, true)
    assert.equal(validateCronExpression('*/15 9-17 * * 0,6').ok, true)
    assert.equal(validateCronExpression('0 12 * * 7').ok, true) // 7 == Sunday
    assert.equal(validateCronExpression('bad cron').ok, false)
    assert.equal(validateCronExpression('65 18 * * *').ok, false)

    // 2026-12-11 is Friday (day 5)
    const fri18 = new Date(2026, 11, 11, 18, 0, 0)
    assert.equal(matchesCronExpression('0 18 * * 1-5', fri18), true)
    assert.equal(matchesCronExpression('30 18 * * 1-5', fri18), false)

    // 2026-12-13 is Sunday (day 0)
    const sun12 = new Date(2026, 11, 13, 12, 30, 0)
    assert.equal(matchesCronExpression('*/15 12 * * 7', sun12), true)
    assert.equal(matchesCronExpression('*/15 12 * * 1-5', sun12), false)
  })

  it('interpolates nested trigger and prior step templates cleanly', () => {
    const out = interpolateTemplate('文件 {{trigger.fileName}} -> {{steps.0.output}} ({{now.date}})', {
      trigger: { fileName: 'shot.png' },
      steps: [{ output: 'https://oss.example.com/shot.png' }],
      now: { date: '2026-12-11' }
    })
    assert.equal(out, '文件 shot.png -> https://oss.example.com/shot.png (2026-12-11)')
  })

  it('executes multi-step pipelines with condition branching and MCP -> AI -> Notify chaining', async () => {
    const notifications: string[] = []
    const mcpCalls: { name: string; args: Record<string, unknown> }[] = []

    const rule: AutomationRule = {
      id: 'r1',
      name: '测试链路',
      enabled: true,
      trigger: { kind: 'manual' },
      steps: [
        { id: 'c1', kind: 'condition', conditionInput: '{{trigger.text}}', conditionRegex: 'Error' },
        {
          id: 'm1',
          kind: 'mcp_tool',
          mcpToolName: 'ext_demo_parse',
          mcpArgsJson: '{"raw": "{{trigger.text}}"}'
        },
        { id: 'a1', kind: 'ai_prompt', aiPrompt: '总结: {{last.output}}' },
        { id: 'n1', kind: 'notify', notifyTitle: '完成', textTemplate: '{{last.output}}' }
      ],
      createdAt: 1,
      updatedAt: 1
    }

    const executors = {
      callMcpTool: async (name: string, args: Record<string, unknown>) => {
        mcpCalls.push({ name, args })
        return { ok: true, output: `parsed:${String(args.raw)}` }
      },
      callAiPrompt: async ({ prompt }: { prompt: string }) => ({
        ok: true,
        output: `AI[${prompt}]`
      }),
      sendToTarget: async () => ({ ok: true, output: 'sent' }),
      writeClipboard: async () => {},
      notify: async (title: string, body: string) => {
        notifications.push(`${title}:${body}`)
      },
      petSay: async () => {},
      petAsk: async () => {}
    }

    const logOk = await runAutomationPipeline(rule, { text: 'TypeError boom' }, executors)
    assert.equal(logOk.ok, true)
    assert.equal(logOk.steps.length, 4)
    assert.equal(mcpCalls[0].name, 'ext_demo_parse')
    assert.equal(notifications[0], '完成:AI[总结: parsed:TypeError boom]')

    // Condition fails -> stops early cleanly
    const logStopped = await runAutomationPipeline(rule, { text: 'all good' }, executors)
    assert.equal(logStopped.ok, true)
    assert.equal(logStopped.stoppedEarly, true)
    assert.equal(logStopped.steps.length, 1)
  })
})
