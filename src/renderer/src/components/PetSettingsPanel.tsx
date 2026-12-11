import { useEffect, useMemo, useState } from 'react'
import {
  Bell,
  Bot,
  ExternalLink,
  LocateFixed,
  MessageCircle,
  MessageSquareHeart,
  Music,
  Palette,
  PlugZap,
  RefreshCw,
  RotateCcw,
  Sliders,
  Sparkles,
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
  PetShaderMode,
  PetSnapshot,
  WechatNotifyConfig,
  WechatNotifyPrivacyMode,
  WechatNotifySnapshot
} from '@shared/types'
import { cn } from '../lib/cn'
import { PetMarketModal } from './PetMarketModal'
import { PetModelLibraryCard } from './PetModelLibraryCard'
import { Button, Card, DropdownSelect, Input, SegmentedControl, ToggleSwitch } from './ui'

interface PetSettingsPanelProps {
  snapshot: PetSnapshot | null
  aiConfig: AiConfigSnapshot | null
  mcpSnapshot: McpServerSnapshot | null
  onOpenAiSettings: () => void
  onOpenMcpSettings: () => void
}

const DEFAULT_PROMPT =
  '你是曼波（Manbo），一只住在用户电脑桌面上的元气可爱 3D 赛马娘桌宠小助手。性格活泼温暖、略带小俏皮，回答简洁有趣（尽量控制在 2~4 句话以内），偶尔带一点可爱的语气词，帮主人解闷、解答问题或提醒休息。'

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

  const [promptDraft, setPromptDraft] = useState(cfg?.aiSystemPrompt ?? DEFAULT_PROMPT)
  const [reminderMsgDraft, setReminderMsgDraft] = useState(
    cfg?.reminderMessage ?? '休息一下、喝口水啦~'
  )
  const [reminderMinDraft, setReminderMinDraft] = useState(
    String(cfg?.reminderIntervalMinutes ?? 45)
  )
  const [savingPrompt, setSavingPrompt] = useState(false)
  const [tip, setTip] = useState<string | null>(null)
  const [wechatSnap, setWechatSnap] = useState<WechatNotifySnapshot | null>(null)
  const [showWechatDiag, setShowWechatDiag] = useState(false)
  const [marketOpen, setMarketOpen] = useState(false)
  const [marketInitialTab, setMarketInitialTab] = useState<'browse' | 'publish'>('browse')
  const [marketPublishTarget, setMarketPublishTarget] = useState<PetCustomModelEntry | null>(null)

  const openPetMarket = (mode: 'browse' | 'publish' = 'browse', target?: PetCustomModelEntry) => {
    setMarketInitialTab(mode)
    setMarketPublishTarget(target ?? null)
    setMarketOpen(true)
  }

  useEffect(() => {
    let alive = true
    void window.toolbox.pet
      .getWechatNotifySnapshot()
      .then((snap) => {
        if (alive) setWechatSnap(snap)
      })
      .catch(() => {
        // ignore
      })
    const off = window.toolbox.pet.onWechatNotifyChange((snap) => {
      if (alive) setWechatSnap(snap)
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  const patchWechatConfig = async (patch: Partial<WechatNotifyConfig>, toastMsg?: string) => {
    const next = await window.toolbox.pet.updateWechatNotifyConfig(patch)
    setWechatSnap(next)
    if (toastMsg) flashTip(toastMsg)
  }

  const toggleExtraWechatAppId = async (appId: string) => {
    if (!wechatSnap) return
    const cur = wechatSnap.config.extraAppIds
    const exists = cur.some((x) => x.toLowerCase() === appId.toLowerCase())
    const nextList = exists
      ? cur.filter((x) => x.toLowerCase() !== appId.toLowerCase())
      : [...cur, appId]
    await patchWechatConfig(
      { extraAppIds: nextList },
      exists ? `已取消绑定通知源 ${appId}` : `已将 ${appId} 绑定为微信通知源`
    )
  }

  useEffect(() => {
    if (!cfg) return
    setPromptDraft(cfg.aiSystemPrompt)
    setReminderMsgDraft(cfg.reminderMessage)
    setReminderMinDraft(String(cfg.reminderIntervalMinutes))
  }, [cfg?.aiSystemPrompt, cfg?.reminderMessage, cfg?.reminderIntervalMinutes])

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

  const handleSaveAiSettings = async () => {
    setSavingPrompt(true)
    try {
      await window.toolbox.pet.updateConfig({
        aiSystemPrompt: promptDraft.trim() || DEFAULT_PROMPT
      })
      flashTip('已保存曼波 AI 人设配置')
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
                  3D 桌面宠物 · 曼波 (Three.js)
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
                移植自 manbo-pet 的 WebGL / Three.js 3D 桌宠：支持原神卡通描边、13 套原画表情、多种舞蹈、双击 AI
                对话、调用系统内部 MCP 工具，并支持直接拖拽本地文件给曼波双手捧住处理。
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
                void patchConfig({ enabled: checked }, checked ? '曼波已出现在桌面右下角' : '已隐藏桌面宠物')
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
              打开曼波聊天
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
                void window.toolbox.pet.resetPosition().then(() => flashTip('已将曼波召回屏幕右下角'))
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
                直接选用「设置 → AI 配置」里的任意模型 API，聊天支持大模型通过 tool_call 自动切换曼波的表情与动作
              </p>
            </div>
          </div>
          <Button size="xs" variant="secondary" onClick={onOpenAiSettings}>
            前往管理全局 AI 配置
          </Button>
        </div>

        {enabledProfiles.length === 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-500">
            <span>当前尚未配置全局 AI 接口，配置完成后双击曼波即可直接聊天对话。</span>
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
                  '已切换曼波使用的 AI 模型'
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

        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <label className="text-[11px] font-medium text-[var(--text-2)]">
              曼波人设提示词（System Prompt）
            </label>
            <button
              type="button"
              onClick={() => setPromptDraft(DEFAULT_PROMPT)}
              className="flex items-center gap-1 text-[11px] text-[var(--text-3)] hover:text-[var(--text-1)] cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              恢复默认人设
            </button>
          </div>
          <textarea
            rows={3}
            value={promptDraft}
            onChange={(e) => setPromptDraft(e.target.value)}
            className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] px-3 py-2 text-xs leading-relaxed text-[var(--text-1)] outline-none focus:border-[var(--border-strong)]"
            placeholder="自定义曼波的语气、称呼与回复风格..."
          />
          <div className="mt-2 flex justify-end">
            <Button
              size="xs"
              variant="primary"
              disabled={savingPrompt || promptDraft.trim() === cfg.aiSystemPrompt.trim()}
              onClick={() => void handleSaveAiSettings()}
            >
              保存人设提示词
            </Button>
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
                    允许曼波调用 ToolBox 内部 MCP 工具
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
                  开启后曼波聊天可直接调用「设置 → MCP 服务」中已勾选放行的插件工具（内部直连，无需开启外部 HTTP 监听）。把本地文件直接拖给曼波，她会双手捧住文件并主动询问如何处理。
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
                    checked ? '已允许曼波调用内部 MCP 工具' : '已关闭曼波内部 MCP 调用'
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

          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-[var(--text-1)]">着色器渲染风格</div>
              <div className="text-[11px] text-[var(--text-3)]">
                原神风三段卡通着色含描边与边缘光，或切换标准柔光
              </div>
            </div>
            <SegmentedControl<PetShaderMode>
              value={cfg.shaderMode}
              onChange={(val) => void patchConfig({ shaderMode: val })}
              options={[
                { value: 'toon', label: '原神卡通' },
                { value: 'standard', label: '标准柔光' }
              ]}
            />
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
                  曼波视线会自然平滑地追踪屏幕光标移动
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
                    到点曼波会自动挥手并弹出可爱气泡提醒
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

      {/* WeChat System Notification Reminder Card */}
      {wechatSnap && (
        <Card className="border-emerald-500/20 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div
                className={cn(
                  'flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border',
                  wechatSnap.running
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400'
                    : 'border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-3)]'
                )}
              >
                <MessageSquareHeart className="h-4.5 w-4.5" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-xs font-semibold text-[var(--text-1)]">
                    微信新消息 · 曼波气泡提醒（Windows 窗口 + 托盘悬浮窗监听）
                  </h3>
                  <span
                    className={cn(
                      'rounded-full px-2 py-0.5 font-mono text-[10px]',
                      wechatSnap.running
                        ? 'bg-emerald-500/15 text-emerald-500'
                        : 'bg-[var(--surface-2)] text-[var(--text-3)]'
                    )}
                  >
                    {wechatSnap.running
                      ? `监听中 · 已识别 ${wechatSnap.detectedWechatAumids.length + wechatSnap.config.extraAppIds.length} 个通道`
                      : wechatSnap.supported
                        ? '未开启'
                        : wechatSnap.platform === 'darwin'
                          ? 'macOS 接口已预留（待适配）'
                          : '当前平台暂不支持'}
                  </span>
                  {wechatSnap.totalTriggeredCount > 0 && (
                    <span className="font-mono text-[10px] text-[var(--text-3)]">
                      本次已提醒 {wechatSnap.totalTriggeredCount} 次
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-3)]">
                  通过 Windows 原生只读 UI Automation 监听微信 4.x/3.x 托盘消息悬浮窗（含「暂不处理」卡片）与主窗口未读列表（零注入、不封号），同时兼容系统通知，收到新消息后曼波挥手弹气泡，点击气泡直接唤起微信窗口。
                </p>
              </div>
            </div>

            <ToggleSwitch
              checked={wechatSnap.config.enabled}
              onChange={(checked) => {
                if (!wechatSnap.supported) {
                  flashTip(
                    wechatSnap.platform === 'darwin'
                      ? 'macOS 微信通知监听接口已预留（wechat-notify-darwin.ts），待 mac 端补充实现'
                      : '当前平台不支持微信通知监听'
                  )
                  return
                }
                void patchWechatConfig(
                  { enabled: checked },
                  checked ? '已开启微信消息宠物提醒' : '已关闭微信消息宠物提醒'
                )
              }}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 border-t border-[var(--border-hairline)] pt-3.5 md:grid-cols-2">
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-[var(--text-2)]">气泡展示隐私模式</div>
              <SegmentedControl<WechatNotifyPrivacyMode>
                value={wechatSnap.config.privacyMode}
                onChange={(mode) =>
                  void patchWechatConfig({ privacyMode: mode }, '已切换微信提醒隐私模式')
                }
                options={[
                  { value: 'full', label: '联系人 + 摘要' },
                  { value: 'sender-only', label: '仅发送人' },
                  { value: 'minimal', label: '仅提示新消息' }
                ]}
              />
            </div>

            <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)]/40 px-3 py-2">
              <div>
                <div className="text-xs font-medium text-[var(--text-1)]">曼波挥手 + 星星眼动作</div>
                <div className="text-[10.5px] text-[var(--text-3)]">
                  收到微信通知时配合 3D 表情动作吸引注意
                </div>
              </div>
              <ToggleSwitch
                checked={wechatSnap.config.triggerAnim}
                onChange={(v) => void patchWechatConfig({ triggerAnim: v })}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] px-3 py-2 text-[11px] text-[var(--text-2)]">
            <span>
              {wechatSnap.platform === 'darwin' && !wechatSnap.supported ? (
                <>
                  macOS 端已预留完整接口（<code>wechat-notify-darwin.ts</code>）与曼波提醒链路，待接入 macOS 微信监听实现；点击右侧按钮仍可预览气泡效果。
                </>
              ) : (
                <>
                  无需开启系统通知即可支持新版微信 4.x（<code>Weixin.exe</code>）：当托盘悬浮窗弹出或微信主窗口处于后台时自动读取新未读联系人与摘要。
                </>
              )}
            </span>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <Button
                size="xs"
                variant="primary"
                disabled={!cfg.enabled}
                onClick={async () => {
                  const res = await window.toolbox.pet.testWechatNotify()
                  flashTip(res.ok ? '已发送模拟微信提醒，点击曼波气泡可唤起微信' : res.error || '测试失败')
                }}
              >
                <Bell className="h-3 w-3" />
                测试微信提醒
              </Button>
              {wechatSnap.supported && (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={async () => {
                    const res = await window.toolbox.pet.activateWechat()
                    if (!res.ok) flashTip(res.error || '未找到微信窗口')
                  }}
                >
                  <ExternalLink className="h-3 w-3" />
                  唤起微信
                </Button>
              )}
              {wechatSnap.platform === 'win32' && (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => void window.toolbox.app.openExternal('ms-settings:notifications')}
                >
                  系统通知设置
                </Button>
              )}
              {wechatSnap.supported && (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => setShowWechatDiag((v) => !v)}
                >
                  {showWechatDiag ? '收起诊断' : '通道诊断'}
                </Button>
              )}
            </div>
          </div>

          {showWechatDiag && (
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)]/50 p-3 space-y-2.5 text-[11px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-[var(--text-1)]">
                  自动探测结果（已安装微信：{wechatSnap.detectedWechatExe || '未找到'}）
                </span>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={async () => {
                    const next = await window.toolbox.pet.refreshWechatNotifySources()
                    setWechatSnap(next)
                    flashTip('已重新扫描本机微信通知通道')
                  }}
                >
                  <RefreshCw className="h-3 w-3" />
                  重新扫描
                </Button>
              </div>
              {wechatSnap.lastError && (
                <div className="text-red-400">最近异常：{wechatSnap.lastError}</div>
              )}
              <div className="text-[var(--text-3)]">
                自动识别的微信 AUMID：
                {wechatSnap.detectedWechatAumids.length > 0
                  ? wechatSnap.detectedWechatAumids.join(' , ')
                  : '（暂未匹配到托盘映射，收到微信通知后可在下方一键绑定）'}
              </div>
              {wechatSnap.recentObservedApps.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[var(--text-2)]">
                    最近捕获到的系统通知应用（如微信未自动命中，可点击手动绑定）：
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {wechatSnap.recentObservedApps.map((app) => {
                      const isExtra = wechatSnap.config.extraAppIds.some(
                        (x) => x.toLowerCase() === app.appId.toLowerCase()
                      )
                      return (
                        <button
                          key={app.appId}
                          type="button"
                          onClick={() => void toggleExtraWechatAppId(app.appId)}
                          className={cn(
                            'rounded-md border px-2 py-0.5 font-mono text-[10px] transition-colors cursor-pointer',
                            app.matchedWechat || isExtra
                              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400'
                              : 'border-[var(--border-hairline)] bg-[var(--surface-1)] text-[var(--text-2)] hover:border-[var(--border-strong)]'
                          )}
                          title="点击绑定或解绑为微信通知源"
                        >
                          {app.matchedWechat || isExtra ? '✓ ' : '+ '}
                          {app.appId}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </Card>
      )}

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
