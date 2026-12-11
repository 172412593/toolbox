import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  BUILTIN_PET_NAME,
  buildPetWelcomeMessage,
  resolveActivePetIdentity
} from '@shared/pet-meta'
import type {
  AiProfilePublic,
  AiToolCall,
  AiToolDefinition,
  McpExposedToolInfo,
  PetAnimState,
  PetChatHistoryItem,
  PetConfig,
  PetCustomModelEntry,
  PetDanceId,
  PetDroppedFileInfo,
  PetExpressionId,
  PetSnapshot
} from '@shared/types'
import {
  runManboAgentHarness,
  sanitizeAgentReply,
  type AgentStepRecord,
  type DeliveredArtifact,
  type PendingToolConfirmation
} from './agentHarness'
import { AgentTraceCard, ArtifactStrip, RichAgentText } from './AgentMessageView'
import { PET_EXPRESSIONS, PET_EXPRESSION_LIST } from './animations/faceController'
import { PET_DANCE_META } from './animations/manboDanceLoader'

interface InlineConfirmCard {
  id: string
  title: string
  message: string
  detail: string
  confirmLabel: string
  cancelLabel: string
  decision: 'pending' | 'approved' | 'rejected'
}

interface ChatItem {
  id: string
  role: 'user' | 'assistant' | 'error'
  content: string
  reactionBadge?: string
  attachedLabel?: string
  steps?: AgentStepRecord[]
  artifacts?: DeliveredArtifact[]
  totalDurationMs?: number
  memorySummary?: string
  confirmCard?: InlineConfirmCard
}

const VALID_EXPRS = new Set<string>(Object.keys(PET_EXPRESSIONS))
const VALID_ANIMS = new Set<string>([
  'idle',
  'walk',
  'run',
  'jump',
  'wave',
  'sit',
  'dance',
  'victory',
  'hurt',
  'sleep',
  'thinking',
  'talking',
  'hold_file'
])
const VALID_DANCES = new Set<string>(['procedural', 'shakeit', 'mmd1', 'robot', 'walk'])

const ANIM_LABELS: Record<PetAnimState, string> = {
  idle: '待机',
  walk: '散步',
  run: '小跑',
  jump: '跳跃',
  wave: '挥手',
  sit: '坐下',
  dance: '跳舞',
  victory: '欢呼',
  hurt: '惊吓',
  sleep: '睡觉',
  thinking: '思考',
  talking: '说话',
  hold_file: '捧文件'
}

function buildPetReactionTool(petName: string): AiToolDefinition {
  const cleanName = petName.trim() || BUILTIN_PET_NAME
  return {
    name: 'perform_pet_reaction',
    description: `切换桌面宠物「${cleanName}」的 3D 面部表情、肢体动作或舞蹈，让回复充满生动的情绪与肢体表演。每次回复可根据语境自然调用一次。`,
    parameters: {
      type: 'object',
      properties: {
        expression: {
          type: 'string',
          enum: PET_EXPRESSION_LIST.map((e) => e.id),
          description:
            '面部表情：normal(元气自然)、smile(温柔微笑)、happy(开心眯眼笑^^)、starry(金色星星眼)、shy(害羞紧闭笑><)、surprised(惊讶白圆眼OO)、sleepy(困倦闭眼)、thinking(专注思考)、smug(得意调皮)、sad(委屈难过)、cry(泪汪汪TT)、dizzy(蚊香晕眼@@)、deadpan(无语盯--)'
        },
        animation: {
          type: 'string',
          enum: ['idle', 'wave', 'jump', 'sit', 'dance', 'victory', 'sleep', 'thinking', 'talking', 'hurt'],
          description: '可选：要配合表演的肢体动作（不指定时说话会自动播放 talking 口型动作）'
        },
        dance: {
          type: 'string',
          enum: ['procedural', 'shakeit', 'mmd1', 'robot', 'walk'],
          description: '仅当 animation=dance 时可选指定舞曲（procedural 为 Q 版专编活力偶像舞）'
        },
        durationSeconds: {
          type: 'number',
          description: '表情保持秒数，默认 9 秒（范围 4~20）'
        },
        reply: {
          type: 'string',
          description: '可选：如需单轮同时给出回复台词，可填入简短可爱的回复文本'
        }
      },
      required: ['expression']
    }
  }
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.tiff', '.avif'])
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.flac', '.ogg', '.aac'])
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi'])

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function buildHeldFileGreeting(files: PetDroppedFileInfo[]): string {
  if (files.length === 1) {
    const f = files[0]
    const meta = f.isDirectory ? '文件夹' : formatBytes(f.sizeBytes)
    return `呀！我双手稳稳接住啦~ 📄「${f.name}」（${meta}），主人需要我怎么处理这个文件呀？✨`
  }
  const first = files[0]
  return `呀！我双手接住 ${files.length} 份文件啦~ 📄「${first.name}」等 ${files.length} 项，主人想怎么处理它们呀？✨`
}

function buildHeldFileQuickChips(
  files: PetDroppedFileInfo[],
  mcpTools: McpExposedToolInfo[],
  mcpEnabled: boolean
): string[] {
  if (files.length === 0) return []
  const primary = files[0]
  const ext = primary.ext.toLowerCase()
  const activeTools = mcpEnabled ? mcpTools : []
  const hasTool = (re: RegExp) =>
    activeTools.some(
      (t) => re.test(t.pluginId) || re.test(t.exposedName) || re.test(t.pluginName) || re.test(t.title)
    )

  const chips: string[] = []
  if (!primary.isDirectory && IMAGE_EXTS.has(ext)) {
    if (hasTool(/ocr|文字识别/i)) chips.push('识别文字')
    if (hasTool(/rembg|抠图/i)) chips.push('智能抠图')
    if (hasTool(/oss|对象存储/i)) chips.push('上传 OSS')
    if (hasTool(/transfer|中转/i)) chips.push('存入中转站')
    if (chips.length === 0) chips.push('分析这张图片')
  } else if (!primary.isDirectory && ext === '.pdf') {
    if (hasTool(/ocr|pdf/i)) chips.push('提取文字')
    if (hasTool(/transfer|中转/i)) chips.push('存入中转站')
    if (hasTool(/oss|对象存储/i)) chips.push('上传 OSS')
  } else if (!primary.isDirectory && primary.previewText) {
    chips.push('总结文件内容')
    chips.push('检查问题')
    if (hasTool(/vault|密码|配置/i) && /\.(env|json|yaml|yml|ini|toml)$/i.test(ext)) {
      chips.push('存入密码箱')
    }
    if (hasTool(/todo|待办/i)) chips.push('创建待办')
    if (hasTool(/transfer|中转/i)) chips.push('存入中转站')
  } else if (!primary.isDirectory && (AUDIO_EXTS.has(ext) || VIDEO_EXTS.has(ext))) {
    if (hasTool(/transfer|中转/i)) chips.push('存入中转站')
    if (hasTool(/oss|对象存储/i)) chips.push('上传 OSS')
    chips.push('如何处理音视频')
  } else {
    if (hasTool(/transfer|中转/i)) chips.push('存入中转站')
    if (hasTool(/oss|对象存储/i)) chips.push('上传 OSS')
    if (hasTool(/todo|待办/i)) chips.push('创建待办')
    chips.push('如何处理它')
  }

  if (chips.length < 3 && hasTool(/todo|待办/i) && !chips.includes('创建待办')) {
    chips.push('创建待办')
  }
  return Array.from(new Set(chips)).slice(0, 4)
}

function detectCommandAnimFromText(text: string): PetAnimState | null {
  const s = text.trim()
  if (/跳舞|跳个舞|跳支舞|来段舞|dance/i.test(s)) return 'dance'
  if (/坐下|歇会|sit/i.test(s)) return 'sit'
  if (/睡觉|晚安|睡一会|sleep/i.test(s)) return 'sleep'
  if (/挥手|打招呼|你好|hello|hi|wave/i.test(s)) return 'wave'
  if (/跳一下|蹦一下|jump/i.test(s)) return 'jump'
  if (/耶|胜利|太棒|victory|加油|打打气/i.test(s)) return 'victory'
  if (/站起来|别跳了|停下|待机|idle/i.test(s)) return 'idle'
  return null
}

function inferExpressionFromText(text: string): PetExpressionId | null {
  const s = text.trim()
  if (/星星|好厉害|哇塞|崇拜|太强|牛|炫酷|✨|🤩/i.test(s)) return 'starry'
  if (/害羞|不好意思|嘿嘿|脸红|讨厌|><|😆/i.test(s)) return 'shy'
  if (/惊讶|震惊|天哪|竟然|居然|啥|什么|😮|😱/i.test(s)) return 'surprised'
  if (/呜呜|哭|难过|委屈|对不起|抱歉|T_T|TT|😭/i.test(s)) return 'cry'
  if (/难受|失落|伤心|辛苦|累|叹气|🥺/i.test(s)) return 'sad'
  if (/晕|头大|bug|烧脑|混乱|绕晕|😵/i.test(s)) return 'dizzy'
  if (/无语|冷笑话|冷场|\.\.\.|……|😑/i.test(s)) return 'deadpan'
  if (/得意|哼哼|小意思|包在我身上|😏/i.test(s)) return 'smug'
  if (/困|睡觉|晚安|打盹|zzz|😴/i.test(s)) return 'sleepy'
  if (/开心|哈哈|太棒|加油|耶|你好|打招呼|😄|😊/i.test(s)) return 'happy'
  return null
}

export function PetChatWindow() {
  const chatScrollRef = useRef<HTMLDivElement | null>(null)
  const chatInputRef = useRef<HTMLInputElement | null>(null)

  const [config, setConfig] = useState<PetConfig | null>(null)
  const [customModels, setCustomModels] = useState<PetCustomModelEntry[]>([])
  const configRef = useRef<PetConfig | null>(null)
  configRef.current = config

  const petIdentity = useMemo(
    () => resolveActivePetIdentity(config, customModels),
    [config, customModels]
  )
  const petName = petIdentity.displayName
  const petNameRef = useRef(petName)
  petNameRef.current = petName

  const [chatOpen, setChatOpen] = useState(false)
  const chatOpenRef = useRef(false)
  chatOpenRef.current = chatOpen

  const [chatAutoHide, setChatAutoHide] = useState<boolean>(() => {
    try {
      return localStorage.getItem('toolbox.pet.chatAutoHide') === '1'
    } catch {
      return false
    }
  })
  const [chatExpanded, setChatExpanded] = useState<boolean>(() => {
    try {
      return localStorage.getItem('toolbox.pet.chatExpanded') === '1'
    } catch {
      return false
    }
  })
  const chatAutoHideRef = useRef(chatAutoHide)
  chatAutoHideRef.current = chatAutoHide
  const chatLeaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const chatFocusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const talkingReturnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const streamingAnimStartedRef = useRef(false)

  const [chatInput, setChatInput] = useState('')
  const [chatSending, setChatSending] = useState(false)
  const [pendingAutoPrompt, setPendingAutoPrompt] = useState<string | null>(null)
  const [streamingText, setStreamingText] = useState('')
  const abortControllerRef = useRef<AbortController | null>(null)
  const pendingConfirmsRef = useRef<Map<string, (approved: boolean) => void>>(new Map())
  const historyHydratedRef = useRef(false)
  const saveHistoryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [messages, setMessages] = useState<ChatItem[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content: buildPetWelcomeMessage(BUILTIN_PET_NAME)
    }
  ])

  // Keep the untouched initial welcome greeting synchronized with the active pet's name
  useEffect(() => {
    setMessages((prev) => {
      if (prev.length === 1 && prev[0].id === 'welcome') {
        const nextGreeting = buildPetWelcomeMessage(petName)
        if (prev[0].content !== nextGreeting) {
          return [{ ...prev[0], content: nextGreeting }]
        }
      }
      return prev
    })
  }, [petName])
  const [aiProfiles, setAiProfiles] = useState<AiProfilePublic[]>([])
  const [globalDefaultAiId, setGlobalDefaultAiId] = useState<string | null>(null)
  const [mcpTools, setMcpTools] = useState<McpExposedToolInfo[]>([])
  const [activeToolStatus, setActiveToolStatus] = useState<string | null>(null)
  const [liveSteps, setLiveSteps] = useState<AgentStepRecord[]>([])
  const [heldFiles, setHeldFiles] = useState<PetDroppedFileInfo[]>([])
  const heldFilesRef = useRef<PetDroppedFileInfo[]>([])
  heldFilesRef.current = heldFiles

  const refreshAiProfiles = useCallback(async () => {
    try {
      const snap = await window.toolbox.ai.listPublicProfiles()
      setAiProfiles(snap.profiles || [])
      setGlobalDefaultAiId(snap.defaultProfileId ?? null)
    } catch {
      // Ignore offline errors
    }
  }, [])

  const refreshMcpTools = useCallback(async (): Promise<McpExposedToolInfo[]> => {
    try {
      const list = await window.toolbox.pet.listMcpTools()
      setMcpTools(list || [])
      return list || []
    } catch {
      return []
    }
  }, [])

  const cancelChatAutoHide = useCallback(() => {
    if (chatLeaveTimerRef.current) {
      clearTimeout(chatLeaveTimerRef.current)
      chatLeaveTimerRef.current = null
    }
  }, [])

  const scheduleChatAutoHide = useCallback(() => {
    cancelChatAutoHide()
    if (!chatAutoHideRef.current || !chatOpenRef.current) return
    chatLeaveTimerRef.current = setTimeout(() => {
      chatLeaveTimerRef.current = null
      if (chatAutoHideRef.current && chatOpenRef.current) {
        window.toolbox.pet.setChatOpen(false)
      }
    }, 380)
  }, [cancelChatAutoHide])

  const toggleChatAutoHide = useCallback(() => {
    setChatAutoHide((prev) => {
      const next = !prev
      try {
        localStorage.setItem('toolbox.pet.chatAutoHide', next ? '1' : '0')
      } catch {
        // Ignore storage errors
      }
      if (!next) cancelChatAutoHide()
      return next
    })
  }, [cancelChatAutoHide])

  const toggleChatExpanded = useCallback(() => {
    setChatExpanded((prev) => {
      const next = !prev
      try {
        localStorage.setItem('toolbox.pet.chatExpanded', next ? '1' : '0')
      } catch {
        // Ignore storage errors
      }
      return next
    })
  }, [])

  // Keep independent chat window sized cleanly to compact / held-files / expanded mode
  useEffect(() => {
    const width = chatExpanded ? 440 : 424
    const height = chatExpanded ? 412 : heldFiles.length > 0 ? 290 : 268
    window.toolbox.pet.resizeChatWindow(width, height)
  }, [chatExpanded, heldFiles.length])

  const resolveConfirmCard = useCallback((confirmId: string, approved: boolean) => {
    const resolver = pendingConfirmsRef.current.get(confirmId)
    if (resolver) {
      pendingConfirmsRef.current.delete(confirmId)
      resolver(approved)
    }
    setMessages((prev) =>
      prev.map((m) =>
        m.confirmCard && m.confirmCard.id === confirmId
          ? {
              ...m,
              confirmCard: {
                ...m.confirmCard,
                decision: approved ? 'approved' : 'rejected'
              }
            }
          : m
      )
    )
  }, [])

  const requestInlineConfirmation = useCallback(
    (req: PendingToolConfirmation): Promise<boolean> => {
      cancelChatAutoHide()
      window.toolbox.pet.setChatOpen(true, { focus: true })
      void window.toolbox.pet.sendCommand({
        type: 'set-expression',
        expression: 'starry',
        durationMs: 30000
      })
      return new Promise<boolean>((resolve) => {
        pendingConfirmsRef.current.set(req.id, resolve)
        setMessages((prev) => [
          ...prev,
          {
            id: `cfm_msg_${req.id}`,
            role: 'assistant',
            content: '',
            confirmCard: {
              id: req.id,
              title: req.summary.title,
              message: req.summary.message,
              detail: req.summary.detail,
              confirmLabel: req.summary.confirmLabel,
              cancelLabel: req.summary.cancelLabel,
              decision: 'pending'
            }
          }
        ])
      })
    },
    [cancelChatAutoHide]
  )

  const abortCurrentRun = useCallback(() => {
    for (const [id, resolver] of Array.from(pendingConfirmsRef.current.entries())) {
      pendingConfirmsRef.current.delete(id)
      resolver(false)
    }
    setMessages((prev) =>
      prev.map((m) =>
        m.confirmCard && m.confirmCard.decision === 'pending'
          ? { ...m, confirmCard: { ...m.confirmCard, decision: 'rejected' } }
          : m
      )
    )
    abortControllerRef.current?.abort()
  }, [])

  const releaseHeldFiles = useCallback(() => {
    window.toolbox.pet.setHeldFiles([])
  }, [])

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const [snap, ui] = await Promise.all([
          window.toolbox.pet.getSnapshot(),
          window.toolbox.pet.getUiState()
        ])
        if (!alive) return
        setConfig(snap.config)
        setCustomModels(snap.customModels || [])
        setChatOpen(ui.chatOpen)
        setHeldFiles(ui.heldFiles || [])
      } catch {
        // Ignore initial load error
      }
    })()

    void refreshAiProfiles()
    void refreshMcpTools()

    const offState = window.toolbox.pet.onStateChange((snap: PetSnapshot) => {
      setConfig(snap.config)
      setCustomModels(snap.customModels || [])
    })
    const offUi = window.toolbox.pet.onUiStateChange((ui) => {
      setChatOpen(ui.chatOpen)
      setHeldFiles(ui.heldFiles || [])
    })
    const offHeld = window.toolbox.pet.onHeldFilesChange((ev) => {
      setHeldFiles(ev.files || [])
      if (ev.announce && ev.files && ev.files.length > 0) {
        cancelChatAutoHide()
        setMessages((prev) => [
          ...prev,
          {
            id: `drop_${Date.now()}`,
            role: 'assistant',
            reactionBadge: `🙌 双手接住 ${ev.files.length} 份文件`,
            content: buildHeldFileGreeting(ev.files)
          }
        ])
        void refreshMcpTools()
      }
    })
    const offAi = window.toolbox.ai.onConfigChange(() => {
      void refreshAiProfiles()
    })
    const offPrompt = window.toolbox.pet.onPrompt((ev) => {
      if (!ev?.text) return
      cancelChatAutoHide()
      if (ev.autoSend) {
        setPendingAutoPrompt(ev.text)
      } else {
        setChatInput(ev.text)
        setTimeout(() => chatInputRef.current?.focus(), 60)
      }
    })
    const offMcp = window.toolbox.mcp?.onStatus
      ? window.toolbox.mcp.onStatus(() => {
          void refreshMcpTools()
        })
      : () => {}

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        window.toolbox.pet.setChatOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)

    return () => {
      alive = false
      abortCurrentRun()
      offState()
      offUi()
      offHeld()
      offAi()
      offPrompt()
      offMcp()
      window.removeEventListener('keydown', onKeyDown)
      cancelChatAutoHide()
      if (chatFocusTimerRef.current) clearTimeout(chatFocusTimerRef.current)
      if (talkingReturnTimerRef.current) clearTimeout(talkingReturnTimerRef.current)
      if (saveHistoryTimerRef.current) clearTimeout(saveHistoryTimerRef.current)
    }
  }, [abortCurrentRun, cancelChatAutoHide, refreshAiProfiles, refreshMcpTools])

  // Load persisted chat history on mount
  useEffect(() => {
    let active = true
    void window.toolbox.pet
      .loadChatHistory()
      .then((saved) => {
        if (!active) return
        if (Array.isArray(saved) && saved.length > 0) {
          const restored: ChatItem[] = saved.map((item) => ({
            id: item.id,
            role: item.role,
            content: item.role === 'assistant' ? sanitizeAgentReply(item.content) : item.content,
            reactionBadge: item.reactionBadge,
            attachedLabel: item.attachedLabel,
            memorySummary: item.memorySummary,
            totalDurationMs: item.totalDurationMs,
            artifacts: item.artifacts?.map((a) => ({
              kind: a.kind,
              value: a.value,
              label: a.label,
              mediaKind: a.mediaKind === 'file' ? 'doc' : a.mediaKind
            })),
            steps: item.steps?.map((s) => ({
              ...s,
              argsSummary: s.argsSummary ?? ''
            }))
          }))
          setMessages(restored)
        }
      })
      .catch(() => {
        // Ignore history load error
      })
      .finally(() => {
        if (active) historyHydratedRef.current = true
      })
    return () => {
      active = false
    }
  }, [])

  // Debounced chat history persistence when idle
  useEffect(() => {
    if (!historyHydratedRef.current || chatSending) return
    if (saveHistoryTimerRef.current) clearTimeout(saveHistoryTimerRef.current)
    saveHistoryTimerRef.current = setTimeout(() => {
      saveHistoryTimerRef.current = null
      const persistable: PetChatHistoryItem[] = messages
        .filter(
          (m) =>
            (m.role === 'user' || m.role === 'assistant') &&
            m.id !== 'welcome' &&
            m.id !== 'reset' &&
            !m.confirmCard &&
            (m.content.trim().length > 0 || (m.steps && m.steps.length > 0))
        )
        .map((m) => ({
          id: m.id,
          role: m.role as 'user' | 'assistant',
          content: m.content,
          reactionBadge: m.reactionBadge,
          attachedLabel: m.attachedLabel,
          memorySummary: m.memorySummary,
          totalDurationMs: m.totalDurationMs,
          artifacts: m.artifacts?.map((a) => ({
            kind: a.kind,
            value: a.value,
            label: a.label,
            mediaKind: a.mediaKind
          })),
          steps: m.steps?.map((s) => ({
            id: s.id,
            stepIndex: s.stepIndex,
            kind: s.kind,
            toolName: s.toolName,
            label: s.label,
            status: s.status,
            argsSummary: s.argsSummary,
            resultSummary: s.resultSummary,
            durationMs: s.durationMs
          }))
        }))
      if (persistable.length > 0) {
        void window.toolbox.pet.saveChatHistory(persistable)
      }
    }, 450)
    return () => {
      if (saveHistoryTimerRef.current) {
        clearTimeout(saveHistoryTimerRef.current)
        saveHistoryTimerRef.current = null
      }
    }
  }, [messages, chatSending])

  // Focus input & scroll to bottom when opened
  useEffect(() => {
    if (chatOpen) {
      if (chatFocusTimerRef.current) clearTimeout(chatFocusTimerRef.current)
      chatFocusTimerRef.current = setTimeout(() => {
        chatFocusTimerRef.current = null
        chatInputRef.current?.focus()
        if (chatScrollRef.current) {
          chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight
        }
      }, 40)
    } else {
      cancelChatAutoHide()
    }
  }, [chatOpen, cancelChatAutoHide])

  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight
    }
  }, [messages, chatSending, activeToolStatus, liveSteps, streamingText])

  // Auto-dispatch prompts forwarded from Send To / Command Palette / Selection Hook / toolbox://ask
  useEffect(() => {
    if (!pendingAutoPrompt || chatSending) return
    const nextPrompt = pendingAutoPrompt
    setPendingAutoPrompt(null)
    void sendAiMessage(nextPrompt)
  }, [pendingAutoPrompt, chatSending])

  const activeProfileId = config?.aiProfileId || globalDefaultAiId || null
  const activeProfile =
    aiProfiles.find((p) => p.id === activeProfileId) ?? aiProfiles[0] ?? null
  const mcpEnabled = config?.mcpEnabled !== false
  const heldQuickChips = useMemo(
    () => buildHeldFileQuickChips(heldFiles, mcpTools, mcpEnabled),
    [heldFiles, mcpTools, mcpEnabled]
  )

  const applyToolCallsToPet = async (
    calls: AiToolCall[]
  ): Promise<{ badge?: string; appliedAnim: boolean; inlineReply?: string }> => {
    let badgeParts: string[] = []
    let appliedAnim = false
    let inlineReply: string | undefined

    for (const tc of calls) {
      if (tc.name !== 'perform_pet_reaction') continue
      const args = tc.arguments || {}
      const rawExpr = typeof args.expression === 'string' ? args.expression.trim().toLowerCase() : ''
      const rawAnim = typeof args.animation === 'string' ? args.animation.trim().toLowerCase() : ''
      const rawDance = typeof args.dance === 'string' ? args.dance.trim().toLowerCase() : ''
      const rawDur =
        typeof args.durationSeconds === 'number' && Number.isFinite(args.durationSeconds)
          ? Math.max(4, Math.min(20, args.durationSeconds))
          : 9.5
      if (typeof args.reply === 'string' && args.reply.trim()) {
        inlineReply = args.reply.trim()
      }

      if (rawExpr && VALID_EXPRS.has(rawExpr)) {
        const exprId = rawExpr as PetExpressionId
        void window.toolbox.pet.sendCommand({
          type: 'set-expression',
          expression: exprId,
          durationMs: Math.round(rawDur * 1000)
        })
        const meta = PET_EXPRESSIONS[exprId]
        badgeParts.push(`${meta.emoji} ${meta.label}`)
      }

      if (rawDance && VALID_DANCES.has(rawDance)) {
        const danceId = rawDance as PetDanceId
        void window.toolbox.pet.sendCommand({ type: 'set-dance', dance: danceId, silent: true })
        appliedAnim = true
        badgeParts.push(`💃 ${PET_DANCE_META[danceId]?.label || danceId}`)
      } else if (rawAnim && VALID_ANIMS.has(rawAnim)) {
        const animId = rawAnim as PetAnimState
        const loop = animId === 'dance' || animId === 'sit' || animId === 'sleep' || animId === 'idle'
        void window.toolbox.pet.sendCommand({ type: 'set-anim', anim: animId, loop })
        appliedAnim = true
        badgeParts.push(`🎭 ${ANIM_LABELS[animId]}`)
      }
    }

    badgeParts = Array.from(new Set(badgeParts))
    return {
      badge: badgeParts.length > 0 ? badgeParts.join(' · ') : undefined,
      appliedAnim,
      inlineReply
    }
  }

  const sendAiMessage = async (textOverride?: string) => {
    const raw = (textOverride ?? chatInput).trim()
    if (!raw || chatSending) return

    const currentHeld = heldFilesRef.current
    const attachedLabel =
      currentHeld.length === 1
        ? `📎 ${currentHeld[0].name}`
        : currentHeld.length > 1
          ? `📎 ${currentHeld[0].name} 等 ${currentHeld.length} 项`
          : undefined

    const userMsg: ChatItem = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: raw,
      attachedLabel
    }
    setMessages((prev) => [...prev, userMsg])
    if (!textOverride) setChatInput('')

    const hintedAnim = detectCommandAnimFromText(raw)

    if (!activeProfile) {
      setMessages((prev) => [
        ...prev,
        {
          id: `e_${Date.now()}`,
          role: 'error',
          content: `尚未配置全局 AI 接口，请点击右上角「配置 AI」添加模型后即可和${petNameRef.current}对话~`
        }
      ])
      if (hintedAnim && currentHeld.length === 0) {
        void window.toolbox.pet.sendCommand({ type: 'set-anim', anim: hintedAnim })
      }
      return
    }

    setChatSending(true)
    setStreamingText('')
    setActiveToolStatus('正在规划执行方案...')
    setLiveSteps([])
    streamingAnimStartedRef.current = false
    const controller = new AbortController()
    abortControllerRef.current = controller
    if (talkingReturnTimerRef.current) clearTimeout(talkingReturnTimerRef.current)
    void window.toolbox.pet.sendCommand({
      type: 'set-expression',
      expression: 'thinking',
      durationMs: 60000
    })
    void window.toolbox.pet.sendCommand({
      type: 'set-anim',
      anim: currentHeld.length === 0 ? 'thinking' : 'hold_file',
      loop: true
    })

    try {
      const allowMcp = configRef.current?.mcpEnabled !== false
      const maxHist = config?.aiMaxHistory ?? 12
      const historyForHarness = messages
        .filter((m) => (m.role === 'user' || m.role === 'assistant') && !m.confirmCard && m.content.trim())
        .slice(-maxHist)
        .map((m) => ({
          role: m.role as 'user' | 'assistant',
          content: m.content,
          memorySummary: m.memorySummary
        }))

      const baseSystemPrompt = petIdentity.systemPrompt

      const testOverrides = (
        window as unknown as { __MANBO_HARNESS_OPTS__?: { waitTickMs?: number; maxSteps?: number } }
      ).__MANBO_HARNESS_OPTS__

      const runRes = await runManboAgentHarness(
        {
          userInput: raw,
          heldFiles: currentHeld,
          history: historyForHarness,
          baseSystemPrompt,
          petName: petIdentity.displayName,
          profileId: config?.aiProfileId || undefined,
          temperature: config?.aiTemperature ?? 0.75,
          maxHistory: maxHist,
          mcpEnabled: allowMcp,
          petReactionTool: buildPetReactionTool(petIdentity.displayName),
          signal: controller.signal,
          waitTickMs: testOverrides?.waitTickMs,
          maxSteps: testOverrides?.maxSteps
        },
        {
          onStepsChange: (nextSteps) => setLiveSteps(nextSteps),
          onStatusChange: (st) => setActiveToolStatus(st),
          onStreamText: (text) => {
            setStreamingText(text)
            if (text && heldFilesRef.current.length === 0 && !streamingAnimStartedRef.current) {
              streamingAnimStartedRef.current = true
              void window.toolbox.pet.sendCommand({ type: 'set-anim', anim: 'talking', loop: true })
            }
          },
          onPetReaction: applyToolCallsToPet,
          onRefreshMcpTools: refreshMcpTools,
          onRequestConfirmation: requestInlineConfirmation
        }
      )

      const reactionBadge =
        runRes.badges.length > 0 ? runRes.badges.join(' · ') : undefined

      if (runRes.ok && (runRes.reply || reactionBadge || runRes.steps.length > 0)) {
        const finalText = runRes.reply || `（${petNameRef.current}已经帮你处理好啦 ✨）`
        setMessages((prev) => [
          ...prev,
          {
            id: `a_${Date.now()}`,
            role: 'assistant',
            content: finalText,
            reactionBadge,
            steps: runRes.steps,
            artifacts: runRes.artifacts,
            totalDurationMs: runRes.totalDurationMs,
            memorySummary: runRes.memorySummary
          }
        ])

        if (!chatOpenRef.current) {
          window.toolbox.pet.showBubble(
            finalText,
            Math.min(9000, Math.max(4500, finalText.length * 140))
          )
        }

        if (!runRes.appliedPetExpr) {
          const inferred = inferExpressionFromText(`${raw} ${finalText}`)
          void window.toolbox.pet.sendCommand({
            type: 'set-expression',
            expression: runRes.aborted ? 'normal' : inferred ?? (reactionBadge ? 'happy' : 'normal'),
            durationMs: 8500
          })
        }

        const stillHolding = heldFilesRef.current.length > 0
        if (!runRes.appliedAnim) {
          if (stillHolding) {
            void window.toolbox.pet.sendCommand({ type: 'set-anim', anim: 'hold_file', loop: true })
          } else if (hintedAnim) {
            void window.toolbox.pet.sendCommand({ type: 'set-anim', anim: hintedAnim })
          } else if (runRes.aborted) {
            void window.toolbox.pet.sendCommand({ type: 'set-anim', anim: 'idle', loop: true })
          } else {
            void window.toolbox.pet.sendCommand({ type: 'set-anim', anim: 'talking', loop: true })
            const talkMs = Math.min(5500, Math.max(2200, finalText.length * 55))
            talkingReturnTimerRef.current = setTimeout(() => {
              talkingReturnTimerRef.current = null
              void window.toolbox.pet.sendCommand({
                type: 'set-anim',
                anim: heldFilesRef.current.length > 0 ? 'hold_file' : 'idle',
                loop: true
              })
            }, talkMs)
          }
        }
      } else {
        setMessages((prev) => [
          ...prev,
          {
            id: `e_${Date.now()}`,
            role: 'error',
            content: runRes.error || '请求失败，请检查全局 AI 配置',
            steps: runRes.steps.length > 0 ? runRes.steps : undefined,
            totalDurationMs: runRes.totalDurationMs
          }
        ])
        void window.toolbox.pet.sendCommand({
          type: 'set-expression',
          expression: 'dizzy',
          durationMs: 5500
        })
        void window.toolbox.pet.sendCommand({
          type: 'set-anim',
          anim: heldFilesRef.current.length > 0 ? 'hold_file' : 'idle',
          loop: true
        })
      }
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `e_${Date.now()}`,
          role: 'error',
          content: err instanceof Error ? err.message : String(err)
        }
      ])
      void window.toolbox.pet.sendCommand({
        type: 'set-expression',
        expression: 'dizzy',
        durationMs: 5500
      })
      void window.toolbox.pet.sendCommand({
        type: 'set-anim',
        anim: heldFilesRef.current.length > 0 ? 'hold_file' : 'idle',
        loop: true
      })
    } finally {
      abortControllerRef.current = null
      setStreamingText('')
      setLiveSteps([])
      setActiveToolStatus(null)
      setChatSending(false)
    }
  }

  return (
    <div className="pet-chat-window-shell">
      <section
        className={`pet-chat-panel pet-chat-panel-standalone ${heldFiles.length > 0 ? 'has-held-files' : ''} ${chatExpanded ? 'is-expanded' : ''}`}
        onMouseEnter={() => cancelChatAutoHide()}
        onMouseLeave={() => {
          if (chatAutoHideRef.current && !chatSending) {
            scheduleChatAutoHide()
          }
        }}
      >
        <header className="pet-chat-head">
          <div className="pet-chat-title">
            <span>✨ {petName}</span>
            <span
              className="pet-chat-badge"
              title={activeProfile ? `${activeProfile.name} (${activeProfile.model})` : '未配置全局 AI'}
            >
              {activeProfile ? activeProfile.name : '未配置 AI'}
            </span>
            {mcpEnabled && (
              <button
                type="button"
                className={`pet-mcp-pill ${mcpTools.length === 0 ? 'empty' : ''}`}
                title={
                  mcpTools.length > 0
                    ? `Agent 模式已挂载 ${mcpTools.length} 个 ToolBox MCP 工具 + 6 个内置自主工具（点击管理权限）`
                    : '当前尚未放行任何 MCP 工具（点击前往设置 → MCP 服务开启）'
                }
                onClick={() => void window.toolbox.pet.openMainSettings('mcp')}
              >
                ⚡ MCP {mcpTools.length}
              </button>
            )}
          </div>
          <div className="pet-chat-head-ops">
            {!activeProfile && (
              <button
                type="button"
                className="pet-icon-btn"
                style={{ color: '#fbbf24' }}
                onClick={() => void window.toolbox.pet.openMainSettings('ai')}
              >
                配置 AI
              </button>
            )}
            <button
              type="button"
              className={`pet-icon-btn ${chatExpanded ? 'active' : ''}`}
              title={chatExpanded ? '收起为紧凑对话条' : '展开为 Agent 工作台视图'}
              onClick={toggleChatExpanded}
            >
              {chatExpanded ? '⤡' : '⤢'}
            </button>
            <button
              type="button"
              className={`pet-icon-btn ${chatAutoHide ? 'active' : ''}`}
              title={
                chatAutoHide
                  ? '移出自动隐藏：已开启（点击关闭）'
                  : '移出自动隐藏：已关闭（开启后鼠标离开对话窗口将自动收起）'
              }
              onClick={toggleChatAutoHide}
            >
              移出隐藏
            </button>
            <button
              type="button"
              className="pet-icon-btn"
              title="清空对话"
                onClick={() => {
                  abortCurrentRun()
                  setStreamingText('')
                  void window.toolbox.pet.clearChatHistory()
                  setMessages([
                    {
                      id: 'welcome',
                      role: 'assistant',
                      content: buildPetWelcomeMessage(petNameRef.current)
                    }
                  ])
                }}
            >
              清空
            </button>
            <button
              type="button"
              className="pet-icon-btn"
              title="桌宠与 AI 设置"
              onClick={() => void window.toolbox.pet.openMainSettings('pet')}
            >
              ⚙
            </button>
            <button
              type="button"
              className="pet-icon-btn"
              title="关闭聊天 (Esc)"
              onClick={() => window.toolbox.pet.setChatOpen(false)}
            >
              ✕
            </button>
          </div>
        </header>

        <div ref={chatScrollRef} className="pet-chat-messages">
          {messages.map((m) => (
            <div
              key={m.id}
              className={`pet-msg ${m.role} ${m.confirmCard ? 'has-confirm-card' : ''}`}
            >
              {m.attachedLabel && <div className="pet-msg-attached">{m.attachedLabel}</div>}
              {m.reactionBadge && <div className="pet-msg-reaction">{m.reactionBadge}</div>}
              {m.steps && m.steps.length > 0 && (
                <AgentTraceCard steps={m.steps} totalDurationMs={m.totalDurationMs} />
              )}
              {m.confirmCard ? (
                <div className={`pet-confirm-card state-${m.confirmCard.decision}`}>
                  <div className="pet-confirm-head">
                    <span>🛡️ {m.confirmCard.title}</span>
                    {m.confirmCard.decision === 'approved' && (
                      <span className="pet-confirm-badge ok">✓ 已确认</span>
                    )}
                    {m.confirmCard.decision === 'rejected' && (
                      <span className="pet-confirm-badge rejected">✕ 已取消</span>
                    )}
                  </div>
                  <div className="pet-confirm-msg">{m.confirmCard.message}</div>
                  <pre className="pet-confirm-detail">{m.confirmCard.detail}</pre>
                  {m.confirmCard.decision === 'pending' && (
                    <div className="pet-confirm-actions">
                      <button
                        type="button"
                        className="pet-confirm-btn cancel"
                        onClick={() => resolveConfirmCard(m.confirmCard!.id, false)}
                      >
                        ✕ {m.confirmCard.cancelLabel}
                      </button>
                      <button
                        type="button"
                        className="pet-confirm-btn ok"
                        onClick={() => resolveConfirmCard(m.confirmCard!.id, true)}
                      >
                        ✓ {m.confirmCard.confirmLabel}
                      </button>
                    </div>
                  )}
                </div>
              ) : m.role === 'assistant' ? (
                <RichAgentText text={m.content} />
              ) : (
                <div>{m.content}</div>
              )}
              {m.artifacts && m.artifacts.length > 0 && <ArtifactStrip artifacts={m.artifacts} />}
            </div>
          ))}
          {chatSending && (
            <>
              <AgentTraceCard
                live
                steps={liveSteps}
                statusText={activeToolStatus}
                onAbort={abortCurrentRun}
              />
              {streamingText && (
                <div className="pet-msg assistant streaming">
                  <RichAgentText text={streamingText} />
                  <span className="pet-stream-cursor" aria-hidden="true" />
                </div>
              )}
            </>
          )}
          {messages.length <= 1 && !chatSending && heldFiles.length === 0 && (
            <div className="pet-quick-chips">
              {['打个招呼', '跳支舞吧', '整理今天的工作周报', '给我打打气'].map((q) => (
                <button
                  key={q}
                  type="button"
                  className="pet-chip"
                  onClick={() => void sendAiMessage(q)}
                >
                  {q}
                </button>
              ))}
            </div>
          )}
        </div>

        {heldFiles.length > 0 && (
          <div className="pet-held-bar">
            <div className="pet-held-top">
              <div className="pet-held-info" title={heldFiles.map((f) => f.path).join('\n')}>
                <span>🙌</span>
                <span className="pet-held-name">{heldFiles[0].name}</span>
                <span className="pet-held-meta">
                  {heldFiles.length > 1
                    ? `等 ${heldFiles.length} 项`
                    : heldFiles[0].isDirectory
                      ? '文件夹'
                      : formatBytes(heldFiles[0].sizeBytes)}
                </span>
              </div>
              <button
                type="button"
                className="pet-held-release"
                title={`让${petName}放下手中的文件`}
                onClick={releaseHeldFiles}
              >
                放下
              </button>
            </div>
            {heldQuickChips.length > 0 && (
              <div className="pet-held-chips">
                {heldQuickChips.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    className="pet-held-chip"
                    disabled={chatSending}
                    onClick={() => void sendAiMessage(chip)}
                  >
                    {chip}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <form
          className="pet-chat-input-bar"
          onSubmit={(e) => {
            e.preventDefault()
            void sendAiMessage()
          }}
        >
          <input
            ref={chatInputRef}
            className="pet-chat-input"
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            placeholder={
              heldFiles.length > 0
                ? `告诉${petName}怎么处理手中的文件… (Enter 发送)`
                : activeProfile
                  ? `和${petName}说点什么… (Enter 发送)`
                  : '请先点击上方配置全局 AI 模型'
            }
            disabled={chatSending}
          />
          {chatSending ? (
            <button
              type="button"
              className="pet-chat-stop"
              onClick={abortCurrentRun}
              title="立即中止当前 Agent 执行"
            >
              停止
            </button>
          ) : (
            <button
              type="submit"
              className="pet-chat-send"
              disabled={!chatInput.trim()}
            >
              发送
            </button>
          )}
        </form>
      </section>
    </div>
  )
}
