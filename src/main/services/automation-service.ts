import { app, Notification } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import path from 'node:path'
import type {
  AutomationRule,
  AutomationRunLog,
  AutomationSnapshot,
  TransferDataKind
} from '@shared/types'
import { chatWithGlobalAi } from './ai-service'
import {
  matchesCronExpression,
  runAutomationPipeline,
  validateCronExpression,
  type AutomationStepExecutors
} from './automation-core'
import { copyPlainTextAndRecord } from './clipboard-service'
import { platformEventBus } from './event-bus'
import {
  completeBackgroundJob,
  createBackgroundJob,
  failBackgroundJob,
  updateBackgroundJob
} from './job-service'
import { callInternalMcpTool } from './mcp-server'
import { sendPetChatPrompt, showPetBubbleWindow } from './pet-service'
import { dispatchTransfer } from './transfer-service'

const MAX_RUN_LOGS = 60

const STARTER_RULES: AutomationRule[] = [
  {
    id: 'tpl_daily_report_reminder',
    name: '工作日 18:00 自动整理日报提醒',
    description: '周一至周五 18:00 自动唤醒曼波播报提醒，并发送系统通知',
    enabled: false,
    trigger: {
      kind: 'cron',
      cron: '0 18 * * 1-5'
    },
    steps: [
      {
        id: 'st_1',
        kind: 'pet_say',
        label: '曼波气泡提醒',
        textTemplate: '⏰ 18:00 啦主人！要不要我帮你整理今天（{{now.date}}）的日报并填入周报文档？'
      },
      {
        id: 'st_2',
        kind: 'notify',
        label: '发送系统通知',
        notifyTitle: 'ToolBox 日报提醒',
        textTemplate: '今天（{{now.date}}）辛苦啦，双击曼波即可一键汇总今日日报。'
      }
    ],
    createdAt: 1733800000000,
    updatedAt: 1733800000000
  },
  {
    id: 'tpl_clip_error_helper',
    name: '剪贴板复制报错堆栈 → AI 一句话定位原因',
    description: '当剪贴板中出现 Error / Exception / Traceback 时，自动用全局 AI 给出简短排查建议并由曼波播报',
    enabled: false,
    trigger: {
      kind: 'clipboard',
      clipboardRegex: '(TypeError|ReferenceError|SyntaxError|Traceback|Exception|ERR_)',
      cooldownSeconds: 15
    },
    steps: [
      {
        id: 'st_ai',
        kind: 'ai_prompt',
        label: 'AI 速诊报错',
        aiSystemPrompt: '你是资深研发助手，请用不超过 2 句话指出报错核心原因和最快排查方向。',
        aiPrompt: '请简短分析以下报错：\n{{trigger.text}}'
      },
      {
        id: 'st_say',
        kind: 'pet_say',
        label: '曼波播报诊断',
        textTemplate: '🩺 {{last.output}}'
      }
    ],
    createdAt: 1733800000000,
    updatedAt: 1733800000000
  },
  {
    id: 'tpl_folder_new_image',
    name: '目录新增图片自动提醒（可改接 OSS / OCR）',
    description: '监听指定目录新落地的 PNG/JPG/WEBP 图片，自动弹出通知（可在步骤中改为一键上传 OSS 或 OCR）',
    enabled: false,
    trigger: {
      kind: 'folder_watch',
      watchDir: '',
      extensions: ['.png', '.jpg', '.jpeg', '.webp']
    },
    steps: [
      {
        id: 'st_notify',
        kind: 'notify',
        label: '新图落地通知',
        notifyTitle: '检测到新图片',
        textTemplate: '{{trigger.fileName}} 已保存到 {{trigger.dirPath}}'
      }
    ],
    createdAt: 1733800000000,
    updatedAt: 1733800000000
  }
]

let rules: AutomationRule[] = []
let runLogs: AutomationRunLog[] = []
let loaded = false
let cronTimer: NodeJS.Timeout | null = null
let lastCronMinuteKey = ''
let offClipboardBus: (() => void) | null = null
const activeWatchers = new Map<string, FSWatcher>()
const cooldownTimestamps = new Map<string, number>()
let onChangeListener: ((snapshot: AutomationSnapshot) => void) | null = null

function getRulesPath(): string {
  return path.join(app.getPath('userData'), 'automations.json')
}

function getLogsPath(): string {
  return path.join(app.getPath('userData'), 'automation-logs.json')
}

function saveJsonAtomic(filePath: string, data: unknown): void {
  try {
    mkdirSync(path.dirname(filePath), { recursive: true })
    const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8')
    renameSync(tmp, filePath)
  } catch {
    // Ignore write failure
  }
}

function ensureLoaded(): void {
  if (loaded) return
  loaded = true
  const rp = getRulesPath()
  if (existsSync(rp)) {
    try {
      const parsed = JSON.parse(readFileSync(rp, 'utf-8')) as unknown
      if (Array.isArray(parsed)) {
        rules = parsed as AutomationRule[]
      }
    } catch {
      rules = []
    }
  } else {
    rules = STARTER_RULES.map((r) => ({ ...r }))
    saveJsonAtomic(rp, rules)
  }

  const lp = getLogsPath()
  if (existsSync(lp)) {
    try {
      const parsed = JSON.parse(readFileSync(lp, 'utf-8')) as unknown
      if (Array.isArray(parsed)) {
        runLogs = (parsed as AutomationRunLog[]).slice(0, MAX_RUN_LOGS)
      }
    } catch {
      runLogs = []
    }
  }
}

function emitSnapshot(): void {
  onChangeListener?.(getAutomationSnapshot())
}

function buildExecutors(): AutomationStepExecutors {
  return {
    callMcpTool: async (exposedName, args) => {
      const res = await callInternalMcpTool(exposedName, args, '自动化工作流')
      return { ok: res.ok, output: res.text || '', error: res.error }
    },
    callAiPrompt: async ({ profileId, systemPrompt, prompt }) => {
      const msgs: { role: 'system' | 'user'; content: string }[] = []
      if (systemPrompt) msgs.push({ role: 'system', content: systemPrompt })
      msgs.push({ role: 'user', content: prompt })
      const res = await chatWithGlobalAi({
        profileId: profileId || undefined,
        messages: msgs,
        temperature: 0.4
      })
      return { ok: res.ok, output: res.content || '', error: res.error }
    },
    sendToTarget: async ({ targetId, kind, text, filePaths }) => {
      const res = await dispatchTransfer(targetId, {
        kind: (kind as TransferDataKind) || 'text',
        text,
        filePaths,
        sourcePluginId: 'system-automation'
      })
      return { ok: res.ok, output: res.label || targetId, error: res.error }
    },
    writeClipboard: async (text) => {
      await copyPlainTextAndRecord(text)
    },
    notify: async (title, body) => {
      if (Notification.isSupported()) {
        new Notification({ title, body }).show()
      }
    },
    petSay: async (text) => {
      showPetBubbleWindow(text, 7000)
    },
    petAsk: async (prompt) => {
      sendPetChatPrompt(prompt, { autoSend: true })
    }
  }
}

export async function executeAutomationRule(
  rule: AutomationRule,
  triggerData: Record<string, unknown> = {}
): Promise<AutomationRunLog> {
  const job = createBackgroundJob({
    title: `自动化 · ${rule.name}`,
    kind: 'automation',
    stage: '准备执行步骤...'
  })

  const log = await runAutomationPipeline(
    rule,
    triggerData,
    buildExecutors(),
    (idx, total, step) => {
      const pct = Math.round(((idx + 0.5) / Math.max(1, total)) * 100)
      updateBackgroundJob(job.id, {
        progress: pct,
        stage: `步骤 ${idx + 1}/${total}: ${step.label || step.kind}`
      })
    }
  )

  if (log.ok) {
    completeBackgroundJob(job.id, {
      summary: log.stoppedEarly
        ? '条件未满足，已提前结束'
        : `共完成 ${log.steps.length} 个步骤（${log.durationMs}ms）`
    })
  } else {
    const errStep = log.steps.find((s) => s.status === 'error')
    failBackgroundJob(job.id, errStep?.error || '自动化执行失败')
  }

  runLogs.unshift(log)
  if (runLogs.length > MAX_RUN_LOGS) runLogs = runLogs.slice(0, MAX_RUN_LOGS)
  saveJsonAtomic(getLogsPath(), runLogs)
  emitSnapshot()
  return log
}

function rebuildWatchers(): void {
  for (const [, w] of activeWatchers) {
    try {
      w.close()
    } catch {
      // Ignore
    }
  }
  activeWatchers.clear()

  for (const rule of rules) {
    if (!rule.enabled || rule.trigger.kind !== 'folder_watch') continue
    const dir = String(rule.trigger.watchDir || '').trim()
    if (!dir || !existsSync(dir)) continue

    const allowedExts = new Set(
      (rule.trigger.extensions || []).map((e) => (e.startsWith('.') ? e.toLowerCase() : `.${e.toLowerCase()}`))
    )
    const debounceMap = new Map<string, NodeJS.Timeout>()

    try {
      const watcher = watch(dir, { persistent: false }, (_eventType, rawName) => {
        if (!rawName) return
        const fileName = String(rawName)
        const fullPath = path.join(dir, fileName)
        const ext = path.extname(fileName).toLowerCase()
        if (allowedExts.size > 0 && !allowedExts.has(ext)) return

        const existingTimer = debounceMap.get(fullPath)
        if (existingTimer) clearTimeout(existingTimer)
        debounceMap.set(
          fullPath,
          setTimeout(() => {
            debounceMap.delete(fullPath)
            if (!existsSync(fullPath)) return
            try {
              if (!statSync(fullPath).isFile()) return
            } catch {
              return
            }
            const evData = { ruleId: rule.id, dirPath: dir, filePath: fullPath, fileName, ext }
            platformEventBus.emit('fs:file-added', evData)
            void executeAutomationRule(rule, evData)
          }, 450)
        )
      })
      activeWatchers.set(rule.id, watcher)
    } catch {
      // Ignore invalid watch directory errors
    }
  }
}

function startCronTicker(): void {
  if (cronTimer) clearInterval(cronTimer)
  cronTimer = setInterval(() => {
    const now = new Date()
    const key = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${now.getHours()}-${now.getMinutes()}`
    if (key === lastCronMinuteKey) return
    lastCronMinuteKey = key
    platformEventBus.emit('cron:tick', { timestamp: now.getTime() })

    for (const rule of rules) {
      if (!rule.enabled || rule.trigger.kind !== 'cron' || !rule.trigger.cron) continue
      if (matchesCronExpression(rule.trigger.cron, now)) {
        void executeAutomationRule(rule, { cron: rule.trigger.cron, timestamp: now.getTime() })
      }
    }
  }, 15_000)
}

export function initAutomationService(onChange: (snapshot: AutomationSnapshot) => void): void {
  onChangeListener = onChange
  ensureLoaded()
  rebuildWatchers()
  startCronTicker()

  if (offClipboardBus) offClipboardBus()
  offClipboardBus = platformEventBus.on('clipboard:captured', (ev) => {
    const text = ev.text || ''
    if (!text) return
    const now = Date.now()
    for (const rule of rules) {
      if (!rule.enabled || rule.trigger.kind !== 'clipboard') continue
      const cooldownMs = Math.max(2, Number(rule.trigger.cooldownSeconds ?? 8)) * 1000
      const last = cooldownTimestamps.get(rule.id) || 0
      if (now - last < cooldownMs) continue
      const pattern = (rule.trigger.clipboardRegex || '').trim()
      if (pattern) {
        try {
          if (!new RegExp(pattern, 'i').test(text)) continue
        } catch {
          continue
        }
      }
      cooldownTimestamps.set(rule.id, now)
      void executeAutomationRule(rule, {
        text,
        kind: ev.kind,
        preview: ev.preview
      })
    }
  })

  platformEventBus.emit('app:startup', { timestamp: Date.now() })
}

export function getAutomationSnapshot(): AutomationSnapshot {
  ensureLoaded()
  return {
    rules: rules.map((r) => ({ ...r })),
    recentLogs: runLogs.slice(0, 30)
  }
}

export function upsertAutomationRule(rule: AutomationRule): {
  ok: boolean
  snapshot?: AutomationSnapshot
  error?: string
} {
  ensureLoaded()
  if (!rule.name || !rule.name.trim()) {
    return { ok: false, error: '请填写规则名称' }
  }
  if (rule.trigger.kind === 'cron') {
    const check = validateCronExpression(rule.trigger.cron || '')
    if (!check.ok) return { ok: false, error: check.error }
  }
  const now = Date.now()
  const clean: AutomationRule = {
    ...rule,
    id: rule.id?.trim() || `auto_${now}_${Math.random().toString(36).slice(2, 6)}`,
    name: rule.name.trim().slice(0, 80),
    createdAt: rule.createdAt || now,
    updatedAt: now
  }
  const idx = rules.findIndex((r) => r.id === clean.id)
  if (idx >= 0) rules[idx] = clean
  else rules.unshift(clean)

  saveJsonAtomic(getRulesPath(), rules)
  rebuildWatchers()
  emitSnapshot()
  return { ok: true, snapshot: getAutomationSnapshot() }
}

export function deleteAutomationRule(ruleId: string): AutomationSnapshot {
  ensureLoaded()
  rules = rules.filter((r) => r.id !== ruleId)
  saveJsonAtomic(getRulesPath(), rules)
  rebuildWatchers()
  emitSnapshot()
  return getAutomationSnapshot()
}

export async function runAutomationRuleById(
  ruleId: string,
  sampleInput?: string
): Promise<AutomationRunLog | null> {
  ensureLoaded()
  const rule = rules.find((r) => r.id === ruleId)
  if (!rule) return null
  return await executeAutomationRule(rule, {
    manual: true,
    text: sampleInput || '手动触发测试内容',
    fileName: 'sample.png',
    dirPath: rule.trigger.watchDir || ''
  })
}

export function clearAutomationLogs(): AutomationSnapshot {
  ensureLoaded()
  runLogs = []
  saveJsonAtomic(getLogsPath(), runLogs)
  emitSnapshot()
  return getAutomationSnapshot()
}

export function disposeAutomationService(): void {
  if (cronTimer) {
    clearInterval(cronTimer)
    cronTimer = null
  }
  if (offClipboardBus) {
    offClipboardBus()
    offClipboardBus = null
  }
  for (const [, w] of activeWatchers) {
    try {
      w.close()
    } catch {
      // Ignore
    }
  }
  activeWatchers.clear()
}
