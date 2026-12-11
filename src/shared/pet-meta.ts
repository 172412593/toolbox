import type {
  PetConfig,
  PetCustomModelEntry,
  PetPersonaOverride,
  PetShaderMode
} from './types'

export const BUILTIN_PET_MODEL_KEY = '__builtin__'
export const BUILTIN_PET_NAME = '曼波'
export const BUILTIN_PET_SUBTITLE = 'Manbo'

export const DEFAULT_MANBO_SYSTEM_PROMPT =
  '你是曼波（Manbo），一只住在用户电脑桌面上的元气可爱 3D 赛马娘桌宠小助手。性格活泼温暖、略带小俏皮，回答简洁有趣（尽量控制在 2~4 句话以内），偶尔带一点可爱的语气词，帮主人解闷、解答问题或提醒休息。'

export interface PetShaderOption {
  id: PetShaderMode
  label: string
  shortLabel: string
  description: string
  /** Visual accent stops for UI swatch pills */
  swatch: [string, string]
}

export const PET_SHADER_OPTIONS: PetShaderOption[] = [
  {
    id: 'toon',
    label: '原神卡通',
    shortLabel: '卡通',
    description: '三段赛璐璐卡通描边；手绘无光照模型自动保留纯净平涂与细腻描边',
    swatch: ['#60a5fa', '#a78bfa']
  },
  {
    id: 'anime-soft',
    label: '柔彩插画',
    shortLabel: '插画',
    description: '日系暖润粉彩平涂，零塑料反光，配细柔深靛蓝勾边',
    swatch: ['#f9a8d4', '#93c5fd']
  },
  {
    id: 'sunset-glow',
    label: '暖阳暮光',
    shortLabel: '暮光',
    description: '落日暖金主光与橘粉逆光轮廓光，营造手办级电影氛围',
    swatch: ['#fb923c', '#f472b6']
  },
  {
    id: 'porcelain',
    label: '陶瓷手办',
    shortLabel: '手办',
    description: '光滑 PVC 粘土人漆面光泽与棚拍柔光，无描边实体质感',
    swatch: ['#e2e8f0', '#94a3b8']
  },
  {
    id: 'cyber-holo',
    label: '霓虹全息',
    shortLabel: '全息',
    description: '动态青紫菲涅尔流光边缘与细微扫描线，深色桌面超吸睛',
    swatch: ['#22d3ee', '#c084fc']
  },
  {
    id: 'standard',
    label: '原版柔光',
    shortLabel: '原版',
    description: '还原模型原始材质与光照，无额外描边（手绘模型 1:1 还原）',
    swatch: ['#fbbf24', '#34d399']
  }
]

export const VALID_PET_SHADERS = new Set<PetShaderMode>(PET_SHADER_OPTIONS.map((item) => item.id))

export function getPetShaderOption(mode: PetShaderMode | undefined): PetShaderOption {
  return PET_SHADER_OPTIONS.find((item) => item.id === mode) ?? PET_SHADER_OPTIONS[0]
}

export function resolvePetModelKey(activeModelId: string | null | undefined): string {
  const trimmed = typeof activeModelId === 'string' ? activeModelId.trim() : ''
  return trimmed || BUILTIN_PET_MODEL_KEY
}

export function buildDefaultPetSystemPrompt(petName: string, isBuiltin = false): string {
  const cleanName = petName.trim() || BUILTIN_PET_NAME
  if (isBuiltin && cleanName === BUILTIN_PET_NAME) {
    return DEFAULT_MANBO_SYSTEM_PROMPT
  }
  return `你是${cleanName}，一只住在用户电脑桌面上的元气可爱 3D 桌宠小助手。性格活泼温暖、略带小俏皮，回答简洁有趣（尽量控制在 2~4 句话以内），偶尔带一点可爱的语气词，帮主人解闷、解答问题或提醒休息。`
}

export function buildPetWelcomeMessage(displayName: string): string {
  const name = displayName.trim() || BUILTIN_PET_NAME
  return `主人好呀！我是${name}~ 可以聊天、跳支舞，也可以直接把任务或文件交给我自动调工具完成哦 ✨`
}

export interface ActivePetIdentity {
  modelKey: string
  /** Underlying model name (e.g. '曼波' or custom GLB entry.name) */
  modelName: string
  /** Effective AI & UI display name (customName if set, else modelName) */
  displayName: string
  /** Default auto-generated prompt for displayName */
  defaultSystemPrompt: string
  /** Effective prompt sent to LLM (customSystemPrompt if set, else defaultSystemPrompt) */
  systemPrompt: string
  isCustomName: boolean
  isCustomPrompt: boolean
  isBuiltin: boolean
}

export function resolveActivePetIdentity(
  config: Pick<PetConfig, 'activeModelId' | 'aiSystemPrompt' | 'petPersonas'> | null | undefined,
  customModels: readonly PetCustomModelEntry[] = []
): ActivePetIdentity {
  const activeId = config?.activeModelId?.trim() || null
  const activeModel = activeId ? customModels.find((m) => m.id === activeId) ?? null : null
  const isBuiltin = !activeModel
  const modelKey = activeModel ? activeModel.id : BUILTIN_PET_MODEL_KEY
  const modelName = activeModel?.name?.trim() || BUILTIN_PET_NAME

  const persona: PetPersonaOverride | undefined = config?.petPersonas?.[modelKey]
  const rawCustomName = typeof persona?.customName === 'string' ? persona.customName.trim() : ''
  const rawCustomPrompt =
    typeof persona?.customSystemPrompt === 'string' ? persona.customSystemPrompt.trim() : ''

  const displayName = rawCustomName || modelName
  const defaultSystemPrompt = buildDefaultPetSystemPrompt(displayName, isBuiltin && !rawCustomName)
  const systemPrompt = rawCustomPrompt || defaultSystemPrompt

  return {
    modelKey,
    modelName,
    displayName,
    defaultSystemPrompt,
    systemPrompt,
    isCustomName: Boolean(rawCustomName && rawCustomName !== modelName),
    isCustomPrompt: Boolean(rawCustomPrompt && rawCustomPrompt !== defaultSystemPrompt),
    isBuiltin
  }
}

export function normalizePetPersonasMap(
  raw: Record<string, PetPersonaOverride> | undefined | null
): Record<string, PetPersonaOverride> {
  const out: Record<string, PetPersonaOverride> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [key, val] of Object.entries(raw)) {
    const cleanKey = String(key || '').trim()
    if (!cleanKey || !val || typeof val !== 'object') continue
    const customName =
      typeof val.customName === 'string' && val.customName.trim()
        ? val.customName.trim().slice(0, 40)
        : undefined
    const customSystemPrompt =
      typeof val.customSystemPrompt === 'string' && val.customSystemPrompt.trim()
        ? val.customSystemPrompt.trim().slice(0, 2000)
        : undefined
    if (customName || customSystemPrompt) {
      out[cleanKey] = {
        ...(customName ? { customName } : {}),
        ...(customSystemPrompt ? { customSystemPrompt } : {})
      }
    }
  }
  return out
}
