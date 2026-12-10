import { useState } from 'react'
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  Star,
  Trash2,
  Wifi,
  X
} from 'lucide-react'
import type {
  AiConfigSnapshot,
  AiProfile,
  AiProfileUpsertInput,
  AiProviderKind,
  AiReasoningEffort
} from '@shared/types'
import { cn } from '../lib/cn'
import { Button, Card, DropdownSelect, Input, ToggleSwitch } from './ui'

interface AiSettingsPanelProps {
  snapshot: AiConfigSnapshot | null
  onOpenStudio: () => void
}

interface ProviderPreset {
  key: string
  label: string
  name: string
  provider: AiProviderKind
  baseUrl: string
  model: string
  models: string[]
  tags: string[]
}

const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    key: 'deepseek',
    label: 'DeepSeek',
    name: 'DeepSeek',
    provider: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    tags: ['fast', 'coding']
  },
  {
    key: 'openai',
    label: 'OpenAI',
    name: 'OpenAI',
    provider: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4o', 'o3-mini'],
    tags: ['vision', 'fast']
  },
  {
    key: 'qwen',
    label: '通义千问',
    name: '通义千问 (DashScope)',
    provider: 'openai-compatible',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    models: ['qwen-plus', 'qwen-max', 'qwen-turbo', 'qwen-vl-max'],
    tags: ['fast', 'vision']
  },
  {
    key: 'siliconflow',
    label: '硅基流动',
    name: '硅基流动 (SiliconFlow)',
    provider: 'openai-compatible',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'deepseek-ai/DeepSeek-V3',
    models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-72B-Instruct'],
    tags: ['fast']
  },
  {
    key: 'zhipu',
    label: '智谱 GLM',
    name: '智谱 GLM',
    provider: 'openai-compatible',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
    models: ['glm-4-flash', 'glm-4-plus'],
    tags: ['fast']
  },
  {
    key: 'anthropic',
    label: 'Claude',
    name: 'Anthropic Claude',
    provider: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-20250514',
    models: ['claude-sonnet-4-20250514', 'claude-3-5-haiku-latest'],
    tags: ['coding', 'vision']
  },
  {
    key: 'gemini',
    label: 'Gemini',
    name: 'Google Gemini',
    provider: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: 'gemini-2.5-flash',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    tags: ['vision', 'fast']
  },
  {
    key: 'ollama',
    label: '本地 Ollama',
    name: '本地 Ollama',
    provider: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
    models: ['qwen2.5:7b'],
    tags: ['local']
  },
  {
    key: 'custom',
    label: '自定义 OpenAI 兼容',
    name: '',
    provider: 'openai-compatible',
    baseUrl: '',
    model: '',
    models: [],
    tags: []
  }
]

const CAPABILITY_TAGS = [
  { id: 'fast', label: '快速轻量' },
  { id: 'vision', label: '视觉多模态' },
  { id: 'reasoning', label: '深度推理' },
  { id: 'coding', label: '代码专精' },
  { id: 'local', label: '本地离线' }
]

const PROVIDER_LABELS: Record<AiProviderKind, string> = {
  'openai-compatible': 'OpenAI 兼容',
  anthropic: 'Anthropic',
  gemini: 'Gemini'
}

const REASONING_EFFORT_OPTIONS: { value: string; label: string; description: string }[] = [
  { value: '', label: '默认（不传参数）', description: '不附加思考参数，兼容所有普通非推理模型' },
  { value: 'none', label: '关闭思考 (none)', description: '显式关闭深度思考，追求最低延迟' },
  { value: 'minimal', label: '极低 (minimal)', description: '最轻量级推理（适合简单判断）' },
  { value: 'low', label: '低 (low)', description: '快速轻量推理' },
  { value: 'medium', label: '中 (medium)', description: '速度与推理深度均衡' },
  { value: 'high', label: '高 (high)', description: '深度复杂推理与代码/分析任务' },
  { value: 'xhigh', label: '极高 (xhigh)', description: '最高思考强度 / 最大推理预算' }
]

const REASONING_LABELS: Record<AiReasoningEffort, string> = {
  none: '关闭',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高'
}

interface DraftFormState {
  id?: string
  name: string
  provider: AiProviderKind
  baseUrl: string
  apiKey: string
  model: string
  modelsText: string
  temperatureText: string
  maxTokensText: string
  reasoningEffort: AiReasoningEffort | ''
  tags: string[]
  enabled: boolean
  setAsDefault: boolean
}

function maskKeyDisplay(key: string): string {
  const t = key.trim()
  if (!t) return '未填写（本地免密）'
  if (t.length <= 8) return '••••••'
  return `${t.slice(0, 4)}••••••${t.slice(-4)}`
}

export function AiSettingsPanel({ snapshot, onOpenStudio }: AiSettingsPanelProps) {
  const [draft, setDraft] = useState<DraftFormState | null>(null)
  const [showKey, setShowKey] = useState(false)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [fetchingModels, setFetchingModels] = useState(false)
  const [fetchedModels, setFetchedModels] = useState<string[]>([])
  const [fetchModelsError, setFetchModelsError] = useState<string | null>(null)
  const [testingId, setTestingId] = useState<string | null>(null)
  const [testResultById, setTestResultById] = useState<
    Record<string, { ok: boolean; durationMs: number; message: string }>
  >({})

  const profiles = snapshot?.profiles ?? []
  const defaultProfileId = snapshot?.defaultProfileId ?? null

  const openFromPreset = (preset: ProviderPreset) => {
    setFormError(null)
    setFetchedModels([])
    setFetchModelsError(null)
    setShowKey(false)
    setDraft({
      name: preset.name,
      provider: preset.provider,
      baseUrl: preset.baseUrl,
      apiKey: '',
      model: preset.model,
      modelsText: preset.models.join(', '),
      temperatureText: '',
      maxTokensText: '',
      reasoningEffort: '',
      tags: [...preset.tags],
      enabled: true,
      setAsDefault: profiles.length === 0
    })
  }

  const openEditProfile = (p: AiProfile) => {
    setFormError(null)
    setFetchedModels([])
    setFetchModelsError(null)
    setShowKey(false)
    setDraft({
      id: p.id,
      name: p.name,
      provider: p.provider,
      baseUrl: p.baseUrl,
      apiKey: p.apiKey,
      model: p.model,
      modelsText: (p.models ?? []).join(', '),
      temperatureText: p.temperature !== undefined ? String(p.temperature) : '',
      maxTokensText: p.maxTokens !== undefined ? String(p.maxTokens) : '',
      reasoningEffort: p.reasoningEffort ?? '',
      tags: [...(p.tags ?? [])],
      enabled: p.enabled,
      setAsDefault: p.id === defaultProfileId
    })
  }

  const draftToInput = (d: DraftFormState): AiProfileUpsertInput => {
    const models = d.modelsText
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
    const parsedTemp = d.temperatureText.trim() !== '' ? Number(d.temperatureText) : undefined
    const parsedMax = d.maxTokensText.trim() !== '' ? Number(d.maxTokensText) : undefined
    return {
      id: d.id,
      name: d.name.trim(),
      provider: d.provider,
      baseUrl: d.baseUrl.trim(),
      apiKey: d.apiKey.trim(),
      model: d.model.trim(),
      models,
      temperature: parsedTemp !== undefined && Number.isFinite(parsedTemp) ? parsedTemp : undefined,
      maxTokens: parsedMax !== undefined && Number.isFinite(parsedMax) ? parsedMax : undefined,
      reasoningEffort: d.reasoningEffort || undefined,
      tags: d.tags,
      enabled: d.enabled,
      setAsDefault: d.setAsDefault
    }
  }

  const handleSaveDraft = async () => {
    if (!draft) return
    setFormError(null)
    const input = draftToInput(draft)
    if (!input.name) return setFormError('请填写配置名称')
    if (!input.baseUrl) return setFormError('请填写 API Base URL')
    if (!input.model) return setFormError('请填写默认模型名称')

    setSaving(true)
    try {
      await window.toolbox.ai.saveProfile(input)
      setDraft(null)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const handleFetchModels = async () => {
    if (!draft) return
    setFetchModelsError(null)
    setFetchingModels(true)
    try {
      const res = await window.toolbox.ai.fetchModels(draftToInput(draft))
      if (res.ok && res.models.length > 0) {
        setFetchedModels(res.models)
      } else {
        setFetchModelsError(res.error || '未能获取到可用模型列表')
      }
    } finally {
      setFetchingModels(false)
    }
  }

  const handleTestTarget = async (key: string, target: string | AiProfileUpsertInput) => {
    setTestingId(key)
    try {
      const res = await window.toolbox.ai.testProfile(target)
      setTestResultById((prev) => ({
        ...prev,
        [key]: {
          ok: res.ok,
          durationMs: res.durationMs,
          message: res.ok
            ? `连通成功 · 模型 ${res.model} 回复「${(res.content || 'OK').trim().slice(0, 32)}」`
            : res.error || '连接测试失败'
        }
      }))
    } finally {
      setTestingId(null)
    }
  }

  const handleToggleEnabled = async (p: AiProfile, enabled: boolean) => {
    await window.toolbox.ai.saveProfile({
      id: p.id,
      name: p.name,
      provider: p.provider,
      baseUrl: p.baseUrl,
      apiKey: p.apiKey,
      model: p.model,
      models: p.models,
      temperature: p.temperature,
      maxTokens: p.maxTokens,
      reasoningEffort: p.reasoningEffort,
      headers: p.headers,
      tags: p.tags,
      enabled
    })
  }

  return (
    <div className="space-y-5">
      {/* Quick Add Preset Bar */}
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-[var(--text-1)]" />
            <span className="text-[13px] font-semibold text-[var(--text-1)]">
              快速添加全局 AI API 配置
            </span>
          </div>
          <span className="font-mono text-[10.5px] text-[var(--text-3)]">
            密钥通过本机系统加密存储 · 所有 AI 插件可共享选用
          </span>
        </div>

        <div className="flex flex-wrap gap-2">
          {PROVIDER_PRESETS.map((preset) => (
            <button
              key={preset.key}
              type="button"
              onClick={() => openFromPreset(preset)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-2)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-2)] hover:text-[var(--text-1)] cursor-pointer"
            >
              <Plus className="h-3 w-3 opacity-70" />
              {preset.label}
            </button>
          ))}
        </div>
      </Card>

      {/* Create / Edit Profile Form */}
      {draft && (
        <Card className="border-[var(--border-strong)] p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-3">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-amber-500" />
              <h3 className="text-[13.5px] font-semibold text-[var(--text-1)]">
                {draft.id ? '编辑 AI 配置' : '新增全局 AI 配置'}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setDraft(null)}
              className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-3)] hover:bg-[var(--surface-2)] hover:text-[var(--text-1)] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-12">
            <div className="md:col-span-5">
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-2)]">
                配置名称 <span className="text-red-400">*</span>
              </label>
              <Input
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="例如：公司 DeepSeek-V3 / 视觉模型 GPT-4o"
              />
            </div>

            <div className="md:col-span-3">
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-2)]">
                接口协议类型
              </label>
              <DropdownSelect<AiProviderKind>
                className="w-full"
                value={draft.provider}
                onChange={(provider) => setDraft({ ...draft, provider })}
                options={[
                  { value: 'openai-compatible', label: 'OpenAI 兼容（通用）' },
                  { value: 'anthropic', label: 'Anthropic Messages' },
                  { value: 'gemini', label: 'Google Gemini' }
                ]}
              />
            </div>

            <div className="md:col-span-4">
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-2)]">
                默认模型 ID <span className="text-red-400">*</span>
              </label>
              <div className="flex gap-1.5">
                <Input
                  value={draft.model}
                  onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                  placeholder="如 deepseek-chat / gpt-4o-mini"
                  className="font-mono text-xs"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  className="shrink-0"
                  disabled={fetchingModels || !draft.baseUrl.trim()}
                  onClick={() => void handleFetchModels()}
                  title="从当前 API 地址自动拉取可用模型列表"
                >
                  <RefreshCw className={cn('h-3 w-3', fetchingModels && 'animate-spin')} />
                  拉取
                </Button>
              </div>
            </div>

            <div className="md:col-span-6">
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-2)]">
                API Base URL <span className="text-red-400">*</span>
              </label>
              <Input
                value={draft.baseUrl}
                onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
                placeholder="https://api.deepseek.com/v1"
                className="font-mono text-xs"
              />
            </div>

            <div className="md:col-span-6">
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-2)]">
                API Key（本地 Ollama 等免密服务可留空）
              </label>
              <div className="relative">
                <Input
                  type={showKey ? 'text' : 'password'}
                  value={draft.apiKey}
                  onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                  placeholder="sk-..."
                  className="pr-9 font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-3)] hover:text-[var(--text-1)] cursor-pointer"
                >
                  {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>

            {/* Fetched Remote Models Picker */}
            {fetchModelsError && (
              <div className="md:col-span-12 rounded-lg border border-amber-500/25 bg-amber-500/[0.06] px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
                {fetchModelsError}
              </div>
            )}
            {fetchedModels.length > 0 && (
              <div className="md:col-span-12 space-y-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] p-3">
                <div className="flex items-center justify-between text-[11px] text-[var(--text-2)]">
                  <span>拉取到 {fetchedModels.length} 个模型（点击设为默认模型）</span>
                  <button
                    type="button"
                    onClick={() => setFetchedModels([])}
                    className="text-[var(--text-3)] hover:text-[var(--text-1)] cursor-pointer"
                  >
                    收起
                  </button>
                </div>
                <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto pt-1">
                  {fetchedModels.slice(0, 60).map((m) => {
                    const active = draft.model === m
                    return (
                      <button
                        key={m}
                        type="button"
                        onClick={() => {
                          const existing = draft.modelsText
                            .split(/[,，\n]/)
                            .map((s) => s.trim())
                            .filter(Boolean)
                          if (!existing.includes(m)) existing.unshift(m)
                          setDraft({ ...draft, model: m, modelsText: existing.join(', ') })
                        }}
                        className={cn(
                          'rounded-md border px-2 py-0.5 font-mono text-[10.5px] transition-colors cursor-pointer',
                          active
                            ? 'border-[var(--border-focus)] bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]'
                            : 'border-[var(--border-hairline)] bg-[var(--surface-1)] text-[var(--text-2)] hover:text-[var(--text-1)]'
                        )}
                      >
                        {m}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            <div className="md:col-span-5">
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-2)]">
                常用备选模型列表（逗号分隔，供插件下拉快速切换）
              </label>
              <Input
                value={draft.modelsText}
                onChange={(e) => setDraft({ ...draft, modelsText: e.target.value })}
                placeholder="deepseek-chat, deepseek-reasoner"
                className="font-mono text-xs"
              />
            </div>

            <div className="md:col-span-3">
              <label
                className="mb-1 block text-[11px] font-medium text-[var(--text-2)]"
                title="OpenAI 兼容传 reasoning_effort；Anthropic 映射为 thinking.budget_tokens；Gemini 映射为 thinkingConfig"
              >
                思考强度（可选）
              </label>
              <DropdownSelect
                value={draft.reasoningEffort}
                onChange={(v) =>
                  setDraft({ ...draft, reasoningEffort: (v as AiReasoningEffort | '') || '' })
                }
                options={REASONING_EFFORT_OPTIONS}
              />
            </div>

            <div className="md:col-span-2">
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-2)]">
                默认温度（可选）
              </label>
              <Input
                value={draft.temperatureText}
                onChange={(e) => setDraft({ ...draft, temperatureText: e.target.value })}
                placeholder="如 0.3"
                className="font-mono text-xs tabular-nums"
              />
            </div>

            <div className="md:col-span-2">
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-2)]">
                Max Tokens
              </label>
              <Input
                value={draft.maxTokensText}
                onChange={(e) => setDraft({ ...draft, maxTokensText: e.target.value })}
                placeholder="如 4096"
                className="font-mono text-xs tabular-nums"
              />
            </div>

            <div className="md:col-span-12 flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-[11px] text-[var(--text-3)]">能力标签：</span>
                {CAPABILITY_TAGS.map((tag) => {
                  const active = draft.tags.includes(tag.id)
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          tags: active
                            ? draft.tags.filter((t) => t !== tag.id)
                            : [...draft.tags, tag.id]
                        })
                      }
                      className={cn(
                        'rounded-md border px-2 py-0.5 text-[11px] transition-colors cursor-pointer',
                        active
                          ? 'border-[var(--border-focus)] bg-[var(--surface-2)] font-medium text-[var(--text-1)]'
                          : 'border-[var(--border-hairline)] text-[var(--text-3)] hover:text-[var(--text-2)]'
                      )}
                    >
                      {tag.label}
                    </button>
                  )
                })}
              </div>

              <ToggleSwitch
                checked={draft.setAsDefault}
                onChange={(setAsDefault) => setDraft({ ...draft, setAsDefault })}
                label="设为全局默认 AI"
              />
            </div>
          </div>

          {testResultById['__draft__'] && (
            <div
              className={cn(
                'flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs',
                testResultById['__draft__'].ok
                  ? 'border-emerald-500/25 bg-emerald-500/[0.06] text-emerald-600 dark:text-emerald-400'
                  : 'border-red-500/25 bg-red-500/[0.06] text-red-500 dark:text-red-400'
              )}
            >
              <span className="flex items-center gap-1.5">
                {testResultById['__draft__'].ok ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                )}
                {testResultById['__draft__'].message}
              </span>
              <span className="font-mono text-[10.5px] tabular-nums">
                {testResultById['__draft__'].durationMs}ms
              </span>
            </div>
          )}

          {formError && (
            <div className="rounded-lg border border-red-500/25 bg-red-500/[0.06] px-3 py-2 text-xs text-red-500 dark:text-red-400">
              {formError}
            </div>
          )}

          <div className="flex items-center justify-between border-t border-[var(--border-hairline)] pt-3">
            <Button
              size="sm"
              variant="secondary"
              disabled={testingId === '__draft__' || !draft.baseUrl.trim() || !draft.model.trim()}
              onClick={() => void handleTestTarget('__draft__', draftToInput(draft))}
            >
              <Wifi className="h-3.5 w-3.5" />
              {testingId === '__draft__' ? '测试连通中...' : '测试连通性'}
            </Button>

            <div className="flex items-center gap-2">
              <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
                取消
              </Button>
              <Button size="sm" variant="primary" disabled={saving} onClick={() => void handleSaveDraft()}>
                {saving ? '保存中...' : draft.id ? '保存修改' : '保存配置'}
              </Button>
            </div>
          </div>
        </Card>
      )}

      {/* Saved Profiles List */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--text-2)]" />
            <h3 className="text-[13.5px] font-semibold text-[var(--text-1)]">
              已保存的全局 AI 配置（{profiles.length}）
            </h3>
          </div>
          <Button size="xs" variant="secondary" onClick={onOpenStudio}>
            <Sparkles className="h-3 w-3" />
            用 AI 制作调用全局 AI 的插件
          </Button>
        </div>

        {profiles.length === 0 ? (
          <Card className="p-8 text-center space-y-2">
            <p className="text-xs font-medium text-[var(--text-2)]">
              尚未添加任何全局 AI 配置
            </p>
            <p className="text-[11.5px] text-[var(--text-3)]">
              点击上方厂商预设（如 DeepSeek、OpenAI、通义千问、Claude、Gemini、Ollama）即可一键添加；配置后所有支持全局 AI 的插件均可直接使用，无需反复填 Key。
            </p>
          </Card>
        ) : (
          <div className="space-y-2.5">
            {profiles.map((profile) => {
              const isDefault = profile.id === defaultProfileId
              const testRes = testResultById[profile.id]

              return (
                <Card
                  key={profile.id}
                  className={cn(
                    'p-4 space-y-2.5',
                    isDefault && 'border-amber-500/35 dark:border-amber-400/30',
                    !profile.enabled && 'opacity-65'
                  )}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[13.5px] font-semibold text-[var(--text-1)]">
                          {profile.name}
                        </span>
                        {isDefault && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/12 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-600 dark:text-amber-300">
                            <Star className="h-2.5 w-2.5 fill-current" />
                            全局默认
                          </span>
                        )}
                        <span className="rounded border border-[var(--border-hairline)] bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-2)]">
                          {PROVIDER_LABELS[profile.provider]}
                        </span>
                        {profile.reasoningEffort && (
                          <span
                            className="rounded border border-violet-500/30 bg-violet-500/10 px-1.5 py-0.5 font-mono text-[10px] text-violet-600 dark:text-violet-300"
                            title={`思考强度: ${profile.reasoningEffort}`}
                          >
                            思考: {REASONING_LABELS[profile.reasoningEffort]} ({profile.reasoningEffort})
                          </span>
                        )}
                        {(profile.tags ?? []).map((t) => (
                          <span
                            key={t}
                            className="rounded border border-[var(--border-hairline)] bg-[var(--code-bg)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-3)]"
                          >
                            {t}
                          </span>
                        ))}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-[var(--text-3)]">
                        <span className="text-[var(--text-2)]">模型: {profile.model}</span>
                        <span className="truncate">{profile.baseUrl}</span>
                        <span>Key: {maskKeyDisplay(profile.apiKey)}</span>
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      {!isDefault && profile.enabled && (
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => void window.toolbox.ai.setDefaultProfile(profile.id)}
                        >
                          <Star className="h-3 w-3" />
                          设为默认
                        </Button>
                      )}
                      <Button
                        size="xs"
                        variant="secondary"
                        disabled={testingId === profile.id}
                        onClick={() => void handleTestTarget(profile.id, profile.id)}
                      >
                        <Wifi className="h-3 w-3" />
                        {testingId === profile.id ? '测试中...' : '测试'}
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => openEditProfile(profile)}
                        title="编辑配置"
                      >
                        <Pencil className="h-3 w-3" />
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => void window.toolbox.ai.deleteProfile(profile.id)}
                        title="删除配置"
                        className="hover:text-red-500"
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                      <ToggleSwitch
                        checked={profile.enabled}
                        onChange={(checked) => void handleToggleEnabled(profile, checked)}
                      />
                    </div>
                  </div>

                  {testRes && (
                    <div
                      className={cn(
                        'flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-[11.5px]',
                        testRes.ok
                          ? 'border-emerald-500/25 bg-emerald-500/[0.05] text-emerald-600 dark:text-emerald-400'
                          : 'border-red-500/25 bg-red-500/[0.05] text-red-500 dark:text-red-400'
                      )}
                    >
                      <span className="flex items-center gap-1.5 truncate">
                        {testRes.ok ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <span className="truncate">{testRes.message}</span>
                      </span>
                      <span className="shrink-0 font-mono text-[10.5px] tabular-nums">
                        {testRes.durationMs}ms
                      </span>
                    </div>
                  )}
                </Card>
              )
            })}
          </div>
        )}
      </div>

      {/* Plugin Integration Convention Reference */}
      <Card className="p-4 space-y-2">
        <h3 className="text-xs font-semibold text-[var(--text-1)]">插件接入全局 AI 约定（开发者参考）</h3>
        <div className="space-y-1.5 text-[11.5px] leading-relaxed text-[var(--text-3)]">
          <p>
            1. <strong className="text-[var(--text-2)]">前端托管调用（推荐，密钥不出主进程）</strong>：插件直接调用{' '}
            <code className="font-mono text-[var(--text-2)]">window.toolboxPlugin.ai.listProfiles()</code> 与{' '}
            <code className="font-mono text-[var(--text-2)]">window.toolboxPlugin.ai.chat(&#123; profileId?, model?, messages &#125;)</code>，自动适配 OpenAI 兼容 / Anthropic / Gemini 协议。
          </p>
          <p>
            2. <strong className="text-[var(--text-2)]">Python / Node 后端脚本读取环境变量</strong>：在{' '}
            <code className="font-mono text-[var(--text-2)]">manifest.json</code> 显式声明{' '}
            <code className="font-mono text-[var(--text-2)]">"usesAi": true</code>，宿主会在运行后端脚本时自动注入{' '}
            <code className="font-mono text-[var(--text-2)]">TOOLBOX_AI_BASE_URL</code>、
            <code className="font-mono text-[var(--text-2)]">TOOLBOX_AI_API_KEY</code>、
            <code className="font-mono text-[var(--text-2)]">TOOLBOX_AI_MODEL</code>、
            <code className="font-mono text-[var(--text-2)]">TOOLBOX_AI_PROVIDER</code>（并支持通过{' '}
            <code className="font-mono text-[var(--text-2)]">aiProfileId</code> 指定选用哪套配置）。
          </p>
        </div>
      </Card>
    </div>
  )
}
