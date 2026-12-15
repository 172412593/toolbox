import { useEffect, useMemo, useState } from 'react'
import {
  Bell,
  BellOff,
  Bot,
  Cpu,
  EyeOff,
  LocateFixed,
  MessageCircle,
  Music,
  Palette,
  Play,
  PlugZap,
  RefreshCw,
  RotateCcw,
  Sliders,
  Sparkles,
  Square,
  Store
} from 'lucide-react'
import type {
  AiConfigSnapshot,
  McpServerSnapshot,
  PetAnimState,
  PetConfig,
  PetCustomModelEntry,
  PetDanceId,
  PetExpressionId,
  PetPersonaOverride,
  PetSnapshot,
  PluginBackgroundSnapshot,
  PluginManifest
} from '@shared/types'
import {
  buildDefaultPetSystemPrompt,
  normalizePetPersonasMap,
  PET_SHADER_OPTIONS,
  resolveActivePetIdentity
} from '@shared/pet-meta'
import { cn } from '../lib/cn'
import { PetMarketModal } from './PetMarketModal'
import { PetModelLibraryCard } from './PetModelLibraryCard'
import { Button, Card, DropdownSelect, Input, ToggleSwitch } from './ui'

interface PetSettingsPanelProps {
  snapshot: PetSnapshot | null
  aiConfig: AiConfigSnapshot | null
  mcpSnapshot: McpServerSnapshot | null
  onOpenAiSettings: () => void
  onOpenMcpSettings: () => void
}

const ANIM_ACTIONS: { id: PetAnimState; label: string }[] = [
  { id: 'idle', label: '待机呼吸' },
  { id: 'dance', label: '跳舞' },
  { id: 'wave', label: '挥手' },
  { id: 'jump', label: '跳跃' },
  { id: 'sit', label: '坐下' },
  { id: 'victory', label: '胜利' },
  { id: 'thinking', label: '思考' },
  { id: 'sleep', label: '睡觉' }
]

const EXPRESSION_PREVIEW: { id: PetExpressionId; emoji: string; label: string }[] = [
  { id: 'normal', emoji: '😊', label: '元气自然' },
  { id: 'smile', emoji: '☺️', label: '温柔微笑' },
  { id: 'happy', emoji: '😄', label: '开心大笑' },
  { id: 'starry', emoji: '🤩', label: '星星眼' },
  { id: 'shy', emoji: '😆', label: '害羞紧闭' },
  { id: 'surprised', emoji: '😮', label: '惊讶' },
  { id: 'thinking', emoji: '🤔', label: '思考' },
  { id: 'smug', emoji: '😏', label: '得意' },
  { id: 'sleepy', emoji: '😴', label: '安睡' },
  { id: 'sad', emoji: '🥺', label: '委屈' },
  { id: 'cry', emoji: '😭', label: '哭哭' },
  { id: 'dizzy', emoji: '😵', label: '晕乎乎' },
  { id: 'deadpan', emoji: '😑', label: '无语' }
]

const DANCE_CHOICES: { value: PetDanceId; label: string; description: string }[] = [
  { value: 'procedural', label: '曼波偶像舞 (推荐)', description: '16 拍 Q 版专编活力偶像舞，含转圈与飘逸动态' },
  { value: 'shakeit', label: 'Shake It (MMD)', description: 'Q 版骨骼适配版动感招牌舞蹈' },
  { value: 'mmd1', label: '元气宅舞 (MMD)', description: 'Q 版骨骼适配版轻快偶像舞步' },
  { value: 'robot', label: '机械舞 (Robot)', description: 'Q 版骨骼适配版节拍机械舞' },
  { value: 'walk', label: '轻快漫步 (MMD)', description: '补全步态腿部的节拍走步' }
]

export function PetSettingsPanel({
  snapshot,
  aiConfig,
  mcpSnapshot,
  onOpenAiSettings,
  onOpenMcpSettings
}: PetSettingsPanelProps) {
  const cfg = snapshot?.config ?? null
  const customModels = snapshot?.customModels ?? []
  const petIdentity = useMemo(
    () => resolveActivePetIdentity(cfg, customModels),
    [cfg, customModels]
  )
  const activePersonaOverride = cfg?.petPersonas?.[petIdentity.modelKey]

  const [customNameDraft, setCustomNameDraft] = useState(activePersonaOverride?.customName ?? '')
  const [promptDraft, setPromptDraft] = useState(petIdentity.systemPrompt)
  const [reminderMsgDraft, setReminderMsgDraft] = useState(
    cfg?.reminderMessage ?? '休息一下、喝口水啦~'
  )
  const [reminderMinDraft, setReminderMinDraft] = useState(
    String(cfg?.reminderIntervalMinutes ?? 45)
  )
  const [savingPrompt, setSavingPrompt] = useState(false)
  const [tip, setTip] = useState<string | null>(null)
  const [marketOpen, setMarketOpen] = useState(false)
  const [marketInitialTab, setMarketInitialTab] = useState<'browse' | 'publish'>('browse')
  const [marketPublishTarget, setMarketPublishTarget] = useState<PetCustomModelEntry | null>(null)
  const [externalPlugins, setExternalPlugins] = useState<PluginManifest[]>([])
  const [bgSnapshot, setBgSnapshot] = useState<PluginBackgroundSnapshot>({ services: [] })
  const [bgBusyId, setBgBusyId] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void window.toolbox.plugins
      .listExternal()
      .then((snap) => {
        if (alive) setExternalPlugins(snap.plugins)
      })
      .catch(() => undefined)
    void window.toolbox.plugins
      .getBackgroundSnapshot()
      .then((snap) => {
        if (alive) setBgSnapshot(snap)
      })
      .catch(() => undefined)
    const offBg = window.toolbox.plugins.onBackgroundStatus((snap) => {
      setBgSnapshot(snap)
    })
    return () => {
      alive = false
      offBg()
    }
  }, [])

  const openPetMarket = (mode: 'browse' | 'publish' = 'browse', target?: PetCustomModelEntry) => {
    setMarketInitialTab(mode)
    setMarketPublishTarget(target ?? null)
    setMarketOpen(true)
  }

  useEffect(() => {
    if (!cfg) return
    setCustomNameDraft(cfg.petPersonas?.[petIdentity.modelKey]?.customName ?? '')
    setPromptDraft(petIdentity.systemPrompt)
    setReminderMsgDraft(cfg.reminderMessage)
    setReminderMinDraft(String(cfg.reminderIntervalMinutes))
  }, [
    cfg?.reminderMessage,
    cfg?.reminderIntervalMinutes,
    petIdentity.modelKey,
    petIdentity.systemPrompt,
    activePersonaOverride?.customName
  ])

  const flashTip = (msg: string) => {
    setTip(msg)
    setTimeout(() => {
      setTip((prev) => (prev === msg ? null : prev))
    }, 2200)
  }

  const enabledProfiles = useMemo(
    () => (aiConfig?.profiles ?? []).filter((p) => p.enabled),
    [aiConfig]
  )

  const defaultProfile = useMemo(
    () =>
      enabledProfiles.find((p) => p.id === aiConfig?.defaultProfileId) ??
      enabledProfiles[0] ??
      null,
    [enabledProfiles, aiConfig?.defaultProfileId]
  )

  const patchConfig = async (patch: Partial<PetConfig>, toastMsg?: string) => {
    await window.toolbox.pet.updateConfig(patch)
    if (toastMsg) flashTip(toastMsg)
  }

  const handleCustomNameChange = (nextRaw: string) => {
    const prevEffectiveName = customNameDraft.trim() || petIdentity.modelName
    const prevAutoPrompt = buildDefaultPetSystemPrompt(
      prevEffectiveName,
      petIdentity.isBuiltin && !customNameDraft.trim()
    )
    setCustomNameDraft(nextRaw)
    // If prompt is still matching the auto-generated template, keep it synchronized live!
    if (promptDraft.trim() === prevAutoPrompt.trim() || !promptDraft.trim()) {
      const nextEffectiveName = nextRaw.trim() || petIdentity.modelName
      setPromptDraft(
        buildDefaultPetSystemPrompt(nextEffectiveName, petIdentity.isBuiltin && !nextRaw.trim())
      )
    }
  }

  const handleSaveAiSettings = async () => {
    if (!cfg) return
    setSavingPrompt(true)
    try {
      const cleanName = customNameDraft.trim().slice(0, 40)
      const effectiveName = cleanName || petIdentity.modelName
      const autoPromptForName = buildDefaultPetSystemPrompt(
        effectiveName,
        petIdentity.isBuiltin && !cleanName
      )
      const cleanPrompt = promptDraft.trim().slice(0, 2000)

      const nextPersonas: Record<string, PetPersonaOverride> = normalizePetPersonasMap(
        cfg.petPersonas
      )
      const entry: PetPersonaOverride = {}
      if (cleanName && cleanName !== petIdentity.modelName) {
        entry.customName = cleanName
      }
      if (cleanPrompt && cleanPrompt !== autoPromptForName) {
        entry.customSystemPrompt = cleanPrompt
      }

      if (entry.customName || entry.customSystemPrompt) {
        nextPersonas[petIdentity.modelKey] = entry
      } else {
        delete nextPersonas[petIdentity.modelKey]
      }

      await window.toolbox.pet.updateConfig({ petPersonas: nextPersonas })
      flashTip(`已保存「${effectiveName}」AI 人设配置`)
    } finally {
      setSavingPrompt(false)
    }
  }

  const handleResetPersonaToDefault = async () => {
    if (!cfg) return
    setSavingPrompt(true)
    try {
      const nextPersonas = normalizePetPersonasMap(cfg.petPersonas)
      delete nextPersonas[petIdentity.modelKey]
      await window.toolbox.pet.updateConfig({ petPersonas: nextPersonas })
      setCustomNameDraft('')
      setPromptDraft(buildDefaultPetSystemPrompt(petIdentity.modelName, petIdentity.isBuiltin))
      flashTip(`已恢复跟随宠物「${petIdentity.modelName}」默认人设`)
    } finally {
      setSavingPrompt(false)
    }
  }

  const handleSaveReminder = async () => {
    const mins = Math.max(1, Math.min(480, Number.parseInt(reminderMinDraft, 10) || 45))
    setReminderMinDraft(String(mins))
    await patchConfig(
      {
        reminderIntervalMinutes: mins,
        reminderMessage: reminderMsgDraft.trim() || '休息一下、喝口水啦~'
      },
      '已更新休息提醒配置'
    )
  }

  const toggleMutedPlugin = async (pluginId: string) => {
    if (!cfg) return
    const current = cfg.mutedNotificationPlugins ?? []
    const isMuted = current.includes(pluginId)
    const next = isMuted ? current.filter((id) => id !== pluginId) : [...current, pluginId]
    await patchConfig(
      { mutedNotificationPlugins: next },
      isMuted ? '已恢复该插件的宠物播报' : '已静音该插件的宠物播报'
    )
  }

  const handleTestPluginBubble = async () => {
    const res = await window.toolbox.pet.notifyFromPlugin({
      pluginId: '__pet_settings_test__',
      pluginName: '互动播报预览',
      title: '测试消息 · 团队协作',
      text: '同事小王给你发了一条消息：下午 3 点需求评审别忘啦~',
      tone: 'message',
      priority: 'high',
      durationMs: 9000,
      actions: [
        { id: 'ack', label: '收到啦', kind: 'dismiss', primary: true },
        { id: 'later', label: '稍后再看', kind: 'dismiss' }
      ]
    })
    if (res.delivery === 'pet-bubble' || res.delivery === 'queued' || res.delivery === 'merged') {
      flashTip(`已通过${petIdentity.displayName}弹出测试互动气泡`)
    } else if (res.delivery === 'fallback-notification') {
      flashTip('桌宠未开启或聊天窗打开，已降级为系统通知发送')
    } else {
      flashTip(`未送达（原因：${res.reason || '已关闭或静音'}）`)
    }
  }

  const handleBgAction = async (pluginId: string, op: 'start' | 'stop' | 'restart') => {
    setBgBusyId(pluginId)
    try {
      const next =
        op === 'start'
          ? await window.toolbox.plugins.startBackground(pluginId)
          : op === 'stop'
            ? await window.toolbox.plugins.stopBackground(pluginId)
            : await window.toolbox.plugins.restartBackground(pluginId)
      setBgSnapshot(next)
      flashTip(
        op === 'start'
          ? '已启动插件后台服务'
          : op === 'stop'
            ? '已停止插件后台服务'
            : '已重启插件后台服务'
      )
    } finally {
      setBgBusyId(null)
    }
  }

  if (!cfg) {
    return (
      <Card className="p-6 text-center text-xs text-[var(--text-3)]">
        正在读取桌面宠物配置...
      </Card>
    )
  }

  const aiDropdownOptions = [
    {
      value: '__global_default__',
      label: defaultProfile
        ? `跟随全局默认（${defaultProfile.name} · ${defaultProfile.model}）`
        : '跟随全局默认 AI（尚未配置）',
      description: '自动同步「设置 → AI 配置」里的默认模型'
    },
    ...enabledProfiles.map((p) => ({
      value: p.id,
      label: `${p.name} · ${p.model}`,
      description: `${p.provider} · ${p.baseUrl}`
    }))
  ]

  return (
    <div className="space-y-5">
      {/* Prominent Master Switch Hero Card */}
      <Card className="relative overflow-hidden border-[var(--border-strong)] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div
              className={cn(
                'flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border transition-colors',
                cfg.enabled
                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-400'
                  : 'border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-3)]'
              )}
            >
              <Sparkles className="h-5 w-5" strokeWidth={1.75} />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[15px] font-semibold text-[var(--text-1)]">
                  3D 桌面宠物 · {petIdentity.displayName} (Three.js)
                </h2>
                <span
                  className={cn(
                    'rounded-full px-2 py-0.5 font-mono text-[10px] font-medium',
                    cfg.enabled
                      ? 'bg-emerald-500/15 text-emerald-500'
                      : 'bg-[var(--surface-2)] text-[var(--text-3)]'
                  )}
                >
                  {cfg.enabled ? '已开启 · 像素级穿透' : '已关闭'}
                </span>
                {tip && (
                  <span className="font-mono text-[11px] text-amber-500">{tip}</span>
                )}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-2)]">
                WebGL / Three.js 3D 桌宠：支持 6 种可选着色风格、自定义 GLB 模型与宠物市场、双击 AI
                对话、调用系统内部 MCP 工具，并支持直接拖拽本地文件给「{petIdentity.displayName}」双手捧住处理。
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <Button size="xs" variant="secondary" onClick={() => openPetMarket('browse')}>
              <Store className="h-3.5 w-3.5 text-amber-400" />
              宠物市场
            </Button>
            <span className="text-xs font-medium text-[var(--text-2)]">
              {cfg.enabled ? '启用中' : '开启桌宠'}
            </span>
            <ToggleSwitch
              checked={cfg.enabled}
              onChange={(checked) =>
                void patchConfig(
                  { enabled: checked },
                  checked ? `${petIdentity.displayName}已出现在桌面右下角` : '已隐藏桌面宠物'
                )
              }
            />
          </div>
        </div>

        {/* Live Quick Actions */}
        {cfg.enabled && (
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[var(--border-hairline)] pt-3.5">
            <Button
              size="xs"
              variant="primary"
              onClick={() => void window.toolbox.pet.sendCommand({ type: 'toggle-chat' })}
            >
              <MessageCircle className="h-3 w-3" />
              打开{petIdentity.displayName}聊天
            </Button>
            <Button
              size="xs"
              variant="secondary"
              onClick={() =>
                void window.toolbox.pet.sendCommand({
                  type: 'set-dance',
                  dance: cfg.defaultDance
                })
              }
            >
              <Music className="h-3 w-3" />
              跳一支舞
            </Button>
            <Button
              size="xs"
              variant="secondary"
              onClick={() => {
                void window.toolbox.pet.sendCommand({ type: 'set-anim', anim: 'wave' })
                void window.toolbox.pet.sendCommand({
                  type: 'say',
                  text: '主人呼叫我啦！随时为您服务 ✨',
                  durationMs: 4200
                })
              }}
            >
              挥手打招呼
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                void window.toolbox.pet
                  .resetPosition()
                  .then(() => flashTip(`已将${petIdentity.displayName}召回屏幕右下角`))
              }
            >
              <LocateFixed className="h-3 w-3" />
              召回右下角
            </Button>
            <span className="ml-auto hidden font-mono text-[10.5px] text-[var(--text-3)] md:inline">
              单击互动 · 拖动移动 · 双击聊天 · 拖入文件捧住 · 右键菜单
            </span>
          </div>
        )}
      </Card>

      {/* Custom GLB Model Upload & Cached Library */}
      <PetModelLibraryCard
        config={cfg}
        customModels={snapshot?.customModels ?? []}
        onPatchConfig={patchConfig}
        onNotify={flashTip}
        onOpenMarket={() => openPetMarket('browse')}
        onPublishModel={(entry) => openPetMarket('publish', entry)}
      />

      {/* AI Binding Card (reuses ToolBox Global AI API Config) */}
      <Card className="p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-sky-500" />
            <div>
              <h3 className="text-[13px] font-semibold text-[var(--text-1)]">
                AI 对话引擎（复用 ToolBox 全局 AI 配置）
              </h3>
              <p className="text-[11px] text-[var(--text-3)]">
                直接选用「设置 → AI 配置」里的任意模型 API，聊天支持大模型通过 tool_call 自动切换{petIdentity.displayName}的表情与动作
              </p>
            </div>
          </div>
          <Button size="xs" variant="secondary" onClick={onOpenAiSettings}>
            前往管理全局 AI 配置
          </Button>
        </div>

        {enabledProfiles.length === 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-500">
            <span>当前尚未配置全局 AI 接口，配置完成后双击{petIdentity.displayName}即可直接聊天对话。</span>
            <Button size="xs" variant="primary" onClick={onOpenAiSettings}>
              立即添加 AI 配置
            </Button>
          </div>
        )}

        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
          <div className="md:col-span-2">
            <label className="mb-1.5 block text-[11px] font-medium text-[var(--text-2)]">
              对话使用的 AI 模型配置
            </label>
            <DropdownSelect
              value={cfg.aiProfileId || '__global_default__'}
              onChange={(val) =>
                void patchConfig(
                  { aiProfileId: val === '__global_default__' ? null : val },
                  `已切换${petIdentity.displayName}使用的 AI 模型`
                )
              }
              options={aiDropdownOptions}
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1.5 block text-[11px] font-medium text-[var(--text-2)]">
                温度 ({cfg.aiTemperature.toFixed(2)})
              </label>
              <input
                type="range"
                min={0}
                max={1.5}
                step={0.05}
                value={cfg.aiTemperature}
                onChange={(e) =>
                  void patchConfig({ aiTemperature: Number.parseFloat(e.target.value) })
                }
                className="mt-2 w-full accent-amber-500 cursor-pointer"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-[11px] font-medium text-[var(--text-2)]">
                记忆轮数 ({cfg.aiMaxHistory})
              </label>
              <input
                type="range"
                min={2}
                max={30}
                step={2}
                value={cfg.aiMaxHistory}
                onChange={(e) =>
                  void patchConfig({ aiMaxHistory: Number.parseInt(e.target.value, 10) })
                }
                className="mt-2 w-full accent-amber-500 cursor-pointer"
              />
            </div>
          </div>
        </div>

        <div className="space-y-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-2)]/35 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-[var(--text-1)]">
                当前宠物 AI 人设（{petIdentity.displayName}）
              </span>
              <span
                className={cn(
                  'rounded-full px-2 py-0.5 font-mono text-[10px]',
                  petIdentity.isCustomName || petIdentity.isCustomPrompt
                    ? 'bg-amber-500/15 text-amber-500'
                    : 'bg-emerald-500/15 text-emerald-500'
                )}
              >
                {petIdentity.isCustomName || petIdentity.isCustomPrompt
                  ? '已为当前宠物自定义'
                  : `自动跟随宠物名称：${petIdentity.modelName}`}
              </span>
            </div>
            <button
              type="button"
              disabled={savingPrompt || (!petIdentity.isCustomName && !petIdentity.isCustomPrompt && !customNameDraft.trim() && promptDraft.trim() === petIdentity.defaultSystemPrompt.trim())}
              onClick={() => void handleResetPersonaToDefault()}
              className="flex items-center gap-1 text-[11px] text-[var(--text-3)] hover:text-[var(--text-1)] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
            >
              <RotateCcw className="h-3 w-3" />
              恢复跟随当前宠物默认
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-2)]">
                AI 称呼 / 昵称（可自定义）
              </label>
              <Input
                value={customNameDraft}
                onChange={(e) => handleCustomNameChange(e.target.value)}
                placeholder={`默认跟随：${petIdentity.modelName}`}
              />
            </div>
            <div className="md:col-span-2 flex items-end">
              <p className="text-[11px] leading-relaxed text-[var(--text-3)]">
                切换桌宠模型后，对话标题、气泡称呼与默认 AI 设定会自动跟随新宠物名称；你也可以为每只宠物分别自定义专属称呼与人设，互不覆盖。
              </p>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-[var(--text-2)]">
              人设提示词（System Prompt）
            </label>
            <textarea
              rows={3}
              value={promptDraft}
              onChange={(e) => setPromptDraft(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] px-3 py-2 text-xs leading-relaxed text-[var(--text-1)] outline-none focus:border-[var(--border-strong)]"
              placeholder={`自定义「${petIdentity.displayName}」的语气、称呼与回复风格...`}
            />
            <div className="mt-2 flex justify-end">
              <Button
                size="xs"
                variant="primary"
                disabled={
                  savingPrompt ||
                  (customNameDraft.trim() === (activePersonaOverride?.customName ?? '') &&
                    promptDraft.trim() === petIdentity.systemPrompt.trim())
                }
                onClick={() => void handleSaveAiSettings()}
              >
                保存当前宠物人设
              </Button>
            </div>
          </div>
        </div>

        {/* Internal MCP Integration & File Drop */}
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--code-bg)] p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <div
                className={cn(
                  'mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border',
                  cfg.mcpEnabled
                    ? 'border-sky-500/40 bg-sky-500/15 text-sky-400'
                    : 'border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-3)]'
                )}
              >
                <PlugZap className="h-3.5 w-3.5" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-[var(--text-1)]">
                    允许{petIdentity.displayName}调用 ToolBox 内部 MCP 工具
                  </span>
                  <span
                    className={cn(
                      'rounded-full px-2 py-0.5 font-mono text-[10px]',
                      cfg.mcpEnabled && (mcpSnapshot?.enabledToolsCount ?? 0) > 0
                        ? 'bg-emerald-500/15 text-emerald-500'
                        : 'bg-[var(--surface-2)] text-[var(--text-3)]'
                    )}
                  >
                    已放行 {mcpSnapshot?.enabledToolsCount ?? 0} / {mcpSnapshot?.totalToolsCount ?? 0} 项工具
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-3)]">
                  开启后{petIdentity.displayName}聊天可直接调用「设置 → MCP 服务」中已勾选放行的插件工具（内部直连，无需开启外部 HTTP 监听）。把本地文件直接拖给{petIdentity.displayName}，她会双手捧住文件并主动询问如何处理。
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <Button size="xs" variant="secondary" onClick={onOpenMcpSettings}>
                管理 MCP 权限
              </Button>
              <ToggleSwitch
                checked={cfg.mcpEnabled}
                onChange={(checked) =>
                  void patchConfig(
                    { mcpEnabled: checked },
                    checked
                      ? `已允许${petIdentity.displayName}调用内部 MCP 工具`
                      : `已关闭${petIdentity.displayName}内部 MCP 调用`
                  )
                }
              />
            </div>
          </div>
        </div>
      </Card>

      {/* 3D Appearance, Shader & Animations */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="p-4 space-y-4">
          <div className="flex items-center gap-2">
            <Palette className="h-4 w-4 text-amber-500" />
            <h3 className="text-[13px] font-semibold text-[var(--text-1)]">3D 渲染与舞蹈动作</h3>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-medium text-[var(--text-1)]">着色器渲染风格</div>
                <div className="text-[11px] text-[var(--text-3)]">
                  实时切换 6 套风格，手绘无光照 `.glb` 自动保留纯净平涂，避免头发塑料反光
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {PET_SHADER_OPTIONS.map((opt) => {
                const active = cfg.shaderMode === opt.id
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      void patchConfig({ shaderMode: opt.id }, `已切换着色器：${opt.label}`)
                    }
                    className={cn(
                      'group flex flex-col items-start gap-1 rounded-xl border p-2.5 text-left transition-all cursor-pointer',
                      active
                        ? 'border-amber-500/70 bg-amber-500/12 shadow-xs'
                        : 'border-[var(--border-hairline)] bg-[var(--code-bg)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-2)]/70'
                    )}
                  >
                    <div className="flex w-full items-center gap-1.5">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-white/25"
                        style={{
                          background: `linear-gradient(135deg, ${opt.swatch[0]}, ${opt.swatch[1]})`
                        }}
                      />
                      <span className="truncate text-[11.5px] font-semibold text-[var(--text-1)]">
                        {opt.label}
                      </span>
                      {active && (
                        <span className="ml-auto rounded-full bg-amber-500/20 px-1.5 py-0.2 font-mono text-[9.5px] text-amber-500">
                          当前
                        </span>
                      )}
                    </div>
                    <p className="line-clamp-2 text-[10px] leading-snug text-[var(--text-3)]">
                      {opt.description}
                    </p>
                  </button>
                )
              })}
            </div>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between text-xs">
              <span className="font-medium text-[var(--text-1)]">宠物显示比例</span>
              <span className="font-mono text-[11px] text-[var(--text-2)]">
                {Math.round(cfg.scale * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0.6}
              max={1.6}
              step={0.05}
              value={cfg.scale}
              onChange={(e) => void patchConfig({ scale: Number.parseFloat(e.target.value) })}
              className="w-full accent-amber-500 cursor-pointer"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-xs font-medium text-[var(--text-1)]">默认舞蹈</span>
              {cfg.enabled && (
                <button
                  type="button"
                  onClick={() =>
                    void window.toolbox.pet.sendCommand({
                      type: 'set-dance',
                      dance: cfg.defaultDance
                    })
                  }
                  className="text-[11px] text-amber-500 hover:underline cursor-pointer"
                >
                  立即试跳 ▶
                </button>
              )}
            </div>
            <DropdownSelect
              value={cfg.defaultDance}
              onChange={(val) => {
                const dance = val as PetDanceId
                void patchConfig({ defaultDance: dance })
                if (cfg.enabled) {
                  void window.toolbox.pet.sendCommand({ type: 'set-dance', dance })
                }
              }}
              options={DANCE_CHOICES}
            />
          </div>

          <div>
            <div className="mb-1.5 text-xs font-medium text-[var(--text-1)]">
              快捷动作预览（开启桌宠后实时播放）
            </div>
            <div className="flex flex-wrap gap-1.5">
              {ANIM_ACTIONS.map((a) => (
                <Button
                  key={a.id}
                  size="xs"
                  variant="secondary"
                  disabled={!cfg.enabled}
                  onClick={() =>
                    void window.toolbox.pet.sendCommand({ type: 'set-anim', anim: a.id })
                  }
                >
                  {a.label}
                </Button>
              ))}
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-xs font-medium text-[var(--text-1)]">
                面部表情预览（13 套原画表情，支持待机联动与 AI tool_call 控制）
              </span>
              {cfg.enabled && (
                <button
                  type="button"
                  onClick={() => void window.toolbox.pet.sendCommand({ type: 'set-expression' })}
                  className="text-[11px] text-amber-500 hover:underline cursor-pointer"
                >
                  恢复自动表情
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {EXPRESSION_PREVIEW.map((ex) => (
                <Button
                  key={ex.id}
                  size="xs"
                  variant="secondary"
                  disabled={!cfg.enabled}
                  onClick={() =>
                    void window.toolbox.pet.sendCommand({
                      type: 'set-expression',
                      expression: ex.id,
                      durationMs: 12000
                    })
                  }
                >
                  {ex.emoji} {ex.label}
                </Button>
              ))}
            </div>
          </div>
        </Card>

        {/* Interaction & Break Reminder */}
        <Card className="p-4 space-y-4">
          <div className="flex items-center gap-2">
            <Sliders className="h-4 w-4 text-emerald-500" />
            <h3 className="text-[13px] font-semibold text-[var(--text-1)]">交互行为与休息提醒</h3>
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-[var(--text-1)]">头部跟随鼠标</div>
                <div className="text-[11px] text-[var(--text-3)]">
                  {petIdentity.displayName}视线会自然平滑地追踪屏幕光标移动
                </div>
              </div>
              <ToggleSwitch
                checked={cfg.headFollowsCursor}
                onChange={(v) => void patchConfig({ headFollowsCursor: v })}
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-[var(--text-1)]">锁定桌面位置</div>
                <div className="text-[11px] text-[var(--text-3)]">
                  开启后防止误拖移位，仍支持点击与聊天
                </div>
              </div>
              <ToggleSwitch
                checked={cfg.lockedPosition}
                onChange={(v) => void patchConfig({ lockedPosition: v })}
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-[var(--text-1)]">窗口始终置顶</div>
                <div className="text-[11px] text-[var(--text-3)]">
                  悬浮在普通窗口之上（透明处自动穿透）
                </div>
              </div>
              <ToggleSwitch
                checked={cfg.alwaysOnTop}
                onChange={(v) => void patchConfig({ alwaysOnTop: v })}
              />
            </div>
          </div>

          <div className="space-y-3 border-t border-[var(--border-hairline)] pt-3.5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Bell className="h-3.5 w-3.5 text-amber-500" />
                <div>
                  <div className="text-xs font-medium text-[var(--text-1)]">定时休息 / 喝水提醒</div>
                  <div className="text-[11px] text-[var(--text-3)]">
                    到点{petIdentity.displayName}会自动挥手并弹出可爱气泡提醒
                  </div>
                </div>
              </div>
              <ToggleSwitch
                checked={cfg.reminderEnabled}
                onChange={(v) => void patchConfig({ reminderEnabled: v })}
              />
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-3)]">间隔（分钟）</label>
                <Input
                  type="number"
                  min={1}
                  max={480}
                  value={reminderMinDraft}
                  onChange={(e) => setReminderMinDraft(e.target.value)}
                />
              </div>
              <div className="col-span-2">
                <label className="mb-1 block text-[11px] text-[var(--text-3)]">
                  提醒内容（「主人，该___」）
                </label>
                <Input
                  value={reminderMsgDraft}
                  onChange={(e) => setReminderMsgDraft(e.target.value)}
                  placeholder="休息一下、喝口水啦~"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <Button
                size="xs"
                variant="ghost"
                disabled={!cfg.enabled}
                onClick={() =>
                  void window.toolbox.pet.sendCommand({ type: 'trigger-reminder' })
                }
              >
                立即测试提醒
              </Button>
              <Button size="xs" variant="secondary" onClick={() => void handleSaveReminder()}>
                保存提醒设置
              </Button>
            </div>
          </div>
        </Card>
      </div>

      {/* Plugin Pet Notifications & Persistent Background Services */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-sky-500" />
              <div>
                <h3 className="text-[13px] font-semibold text-[var(--text-1)]">
                  插件宠物播报与隐私控制
                </h3>
                <p className="text-[11px] text-[var(--text-3)]">
                  插件与后台任务可调用{petIdentity.displayName}说出提醒、触发表情并附带快捷操作按钮
                </p>
              </div>
            </div>
            <Button size="xs" variant="secondary" onClick={() => void handleTestPluginBubble()}>
              试发互动气泡
            </Button>
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-[var(--text-1)]">允许插件通过宠物播报</div>
                <div className="text-[11px] text-[var(--text-3)]">
                  内置消息队列、同会话折叠（×N）与防刷屏限流，关闭桌宠时自动降级系统通知
                </div>
              </div>
              <ToggleSwitch
                checked={cfg.pluginNotificationsEnabled !== false}
                onChange={(v) =>
                  void patchConfig(
                    { pluginNotificationsEnabled: v },
                    v ? '已开启插件宠物播报' : '已关闭所有插件宠物播报'
                  )
                }
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-[var(--text-1)]">后台任务完成自动播报</div>
                <div className="text-[11px] text-[var(--text-3)]">
                  长耗时任务在后台完成或失败时，由{petIdentity.displayName}播报并提供一键打开产物按钮
                </div>
              </div>
              <ToggleSwitch
                checked={cfg.notifyBackgroundJobs !== false}
                onChange={(v) =>
                  void patchConfig(
                    { notifyBackgroundJobs: v },
                    v ? '已开启后台任务宠物播报' : '已关闭后台任务宠物播报'
                  )
                }
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div className="flex items-start gap-2">
                <EyeOff className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
                <div>
                  <div className="text-xs font-medium text-[var(--text-1)]">隐私脱敏模式（投屏防泄密）</div>
                  <div className="text-[11px] text-[var(--text-3)]">
                    屏幕共享时隐藏聊天内容与消息正文，气泡仅提示「收到来自 XX 插件的新提醒」
                  </div>
                </div>
              </div>
              <ToggleSwitch
                checked={cfg.pluginNotificationPrivacyMode === true}
                onChange={(v) =>
                  void patchConfig(
                    { pluginNotificationPrivacyMode: v },
                    v ? '已开启宠物播报隐私脱敏模式' : '已关闭隐私脱敏模式'
                  )
                }
              />
            </div>
          </div>

          {externalPlugins.length > 0 && (
            <div className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--text-2)]">
                  按插件单独静音（点击切换）
                </span>
                {(cfg.mutedNotificationPlugins?.length ?? 0) > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      void patchConfig({ mutedNotificationPlugins: [] }, '已解除全部插件静音')
                    }
                    className="text-[11px] text-amber-500 hover:underline cursor-pointer"
                  >
                    全部恢复 ({cfg.mutedNotificationPlugins?.length})
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {externalPlugins.map((p) => {
                  const muted = (cfg.mutedNotificationPlugins ?? []).includes(p.id)
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => void toggleMutedPlugin(p.id)}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] transition-colors cursor-pointer',
                        muted
                          ? 'border-red-500/35 bg-red-500/10 text-red-400 line-through'
                          : 'border-[var(--border-hairline)] bg-[var(--code-bg)] text-[var(--text-2)] hover:border-[var(--border-strong)] hover:text-[var(--text-1)]'
                      )}
                      title={muted ? '点击取消静音' : '点击静音该插件的宠物播报'}
                    >
                      {muted && <BellOff className="h-3 w-3" />}
                      <span>{p.name}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        </Card>

        <Card className="p-4 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-emerald-500" />
              <div>
                <h3 className="text-[13px] font-semibold text-[var(--text-1)]">
                  后台常驻插件服务
                </h3>
                <p className="text-[11px] text-[var(--text-3)]">
                  声明了 <code className="font-mono text-[10.5px]">backgroundScript</code> 的插件可在后台持续监听消息并主动调用宠物提醒
                </p>
              </div>
            </div>
            <span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-2)]">
              {bgSnapshot.services.filter((s) => s.running).length} / {bgSnapshot.services.length} 运行中
            </span>
          </div>

          {bgSnapshot.services.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border-hairline)] bg-[var(--code-bg)]/60 p-4 text-xs leading-relaxed text-[var(--text-3)]">
              当前暂无已安装的后台常驻插件。开发者只需在插件{' '}
              <code className="font-mono text-[11px] text-[var(--text-2)]">manifest.json</code>{' '}
              中声明{' '}
              <code className="font-mono text-[11px] text-[var(--text-2)]">
                "backgroundScript": "background.mjs"
              </code>
              ，即可让聊天/监控/轮询类插件在主窗口隐藏到托盘时依旧运行，并通过{petIdentity.displayName}实时播报新消息。
            </div>
          ) : (
            <div className="space-y-2">
              {bgSnapshot.services.map((svc) => {
                const busy = bgBusyId === svc.pluginId
                return (
                  <div
                    key={svc.pluginId}
                    className="rounded-xl border border-[var(--border-hairline)] bg-[var(--code-bg)] p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0 flex items-center gap-2">
                        <span
                          className={cn(
                            'h-2 w-2 shrink-0 rounded-full',
                            svc.running
                              ? 'bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.7)]'
                              : svc.lastError
                                ? 'bg-red-500'
                                : 'bg-zinc-500'
                          )}
                        />
                        <span className="truncate text-xs font-semibold text-[var(--text-1)]">
                          {svc.pluginName}
                        </span>
                        <span className="truncate font-mono text-[10px] text-[var(--text-3)]">
                          {svc.script}
                        </span>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        {svc.running ? (
                          <>
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => void handleBgAction(svc.pluginId, 'restart')}
                              title="重启后台服务"
                            >
                              <RefreshCw className={cn('h-3 w-3', busy && 'animate-spin')} />
                            </Button>
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => void handleBgAction(svc.pluginId, 'stop')}
                              title="停止后台服务"
                            >
                              <Square className="h-3 w-3" />
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="xs"
                            variant="secondary"
                            disabled={busy}
                            onClick={() => void handleBgAction(svc.pluginId, 'start')}
                          >
                            <Play className="h-3 w-3" />
                            启动
                          </Button>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 font-mono text-[10px] text-[var(--text-3)]">
                      <span>{svc.running ? `运行中 · PID ${svc.pid ?? '-'}` : '已停止'}</span>
                      {svc.restartCount > 0 && <span>重启 {svc.restartCount} 次</span>}
                      <span>{svc.autoStart ? '随应用自启' : '手动启动'}</span>
                    </div>

                    {svc.lastError && (
                      <div className="rounded-md bg-red-500/10 px-2 py-1 font-mono text-[10.5px] text-red-400 break-all">
                        {svc.lastError}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </Card>
      </div>

      <PetMarketModal
        open={marketOpen}
        initialTab={marketInitialTab}
        initialPublishModel={marketPublishTarget}
        config={cfg}
        customModels={snapshot?.customModels ?? []}
        onClose={() => setMarketOpen(false)}
        onNotify={flashTip}
      />
    </div>
  )
}
