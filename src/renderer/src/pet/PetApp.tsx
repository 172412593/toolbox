import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  AiProfilePublic,
  AiToolCall,
  AiToolDefinition,
  McpExposedToolInfo,
  PetAnimState,
  PetChatHistoryItem,
  PetConfig,
  PetDanceId,
  PetDroppedFileInfo,
  PetExpressionId,
  PetSnapshot
} from '@shared/types'
import {
  runManboAgentHarness,
  type AgentStepRecord,
  type DeliveredArtifact,
  type PendingToolConfirmation
} from './agentHarness'
import { AgentTraceCard, ArtifactStrip, RichAgentText } from './AgentMessageView'
import { PET_EXPRESSIONS, PET_EXPRESSION_LIST } from './animations/faceController'
import { PET_DANCE_META } from './animations/manboDanceLoader'
import { ManboEngine } from './manboEngine'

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

const PAT_QUOTES = [
  '曼波~ 主人找我有什么事呀？',
  '嘿嘿，别戳啦，会痒的呢 ✨',
  '今天也要元气满满地写代码哦！',
  '双击我可以聊天，右键可以看我跳舞~',
  '累了的话记得伸个懒腰喝口水呀 💧',
  '曼波随时待命！需要我帮你想点子吗？'
]

const ANIM_BUTTONS: { id: PetAnimState; label: string }[] = [
  { id: 'idle', label: '待机' },
  { id: 'dance', label: '跳舞' },
  { id: 'wave', label: '挥手' },
  { id: 'jump', label: '跳跃' },
  { id: 'sit', label: '坐下' },
  { id: 'victory', label: '胜利' },
  { id: 'sleep', label: '睡觉' }
]

const DANCE_OPTIONS: { id: PetDanceId; label: string }[] = [
  { id: 'procedural', label: '偶像舞' },
  { id: 'shakeit', label: 'ShakeIt' },
  { id: 'mmd1', label: '元气宅舞' },
  { id: 'robot', label: '机械舞' },
  { id: 'walk', label: '轻快漫步' }
]

const QUICK_EXPR_OPTIONS: PetExpressionId[] = [
  'normal',
  'happy',
  'starry',
  'shy',
  'surprised',
  'smug',
  'cry',
  'dizzy',
  'deadpan'
]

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

const PET_REACTION_TOOL: AiToolDefinition = {
  name: 'perform_pet_reaction',
  description:
    '切换桌面宠物曼波（Manbo）的 3D 面部表情、肢体动作或舞蹈，让回复充满生动的情绪与肢体表演。每次回复可根据语境自然调用一次。',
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
        description: '仅当 animation=dance 时可选指定舞曲（procedural 为 Q 版专编曼波偶像舞）'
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

export function PetApp() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const engineRef = useRef<ManboEngine | null>(null)
  const chatScrollRef = useRef<HTMLDivElement | null>(null)
  const chatInputRef = useRef<HTMLInputElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const chatOpenedAtRef = useRef<number>(0)

  const [config, setConfig] = useState<PetConfig | null>(null)
  const configRef = useRef<PetConfig | null>(null)
  configRef.current = config

  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [animState, setAnimState] = useState<PetAnimState>('idle')
  const [activeExpr, setActiveExpr] = useState<PetExpressionId>('normal')
  const [hoverOnPet, setHoverOnPet] = useState(false)

  // Speech bubble state
  const [bubbleText, setBubbleText] = useState<string | null>(null)
  const [bubblePos, setBubblePos] = useState({ x: 220, y: 150 })
  const bubbleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // AI Chat drawer state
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
  const [chatInput, setChatInput] = useState('')
  const [chatSending, setChatSending] = useState(false)
  const [streamingText, setStreamingText] = useState('')
  const abortControllerRef = useRef<AbortController | null>(null)
  const pendingConfirmsRef = useRef<Map<string, (approved: boolean) => void>>(new Map())
  const historyHydratedRef = useRef(false)
  const saveHistoryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const chatFocusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [messages, setMessages] = useState<ChatItem[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content: '主人好呀！我是曼波~ 可以聊天、跳支舞，也可以直接把任务或文件交给我自动调工具完成哦 ✨'
    }
  ])
  const [aiProfiles, setAiProfiles] = useState<AiProfilePublic[]>([])
  const [globalDefaultAiId, setGlobalDefaultAiId] = useState<string | null>(null)
  const [mcpTools, setMcpTools] = useState<McpExposedToolInfo[]>([])
  const [activeToolStatus, setActiveToolStatus] = useState<string | null>(null)
  const [liveSteps, setLiveSteps] = useState<AgentStepRecord[]>([])

  // Dragged & held files state (Manbo holds them with both hands!)
  const [heldFiles, setHeldFiles] = useState<PetDroppedFileInfo[]>([])
  const heldFilesRef = useRef<PetDroppedFileInfo[]>([])
  heldFilesRef.current = heldFiles
  const [dragOverFile, setDragOverFile] = useState(false)
  const dragDepthRef = useRef(0)

  // Context menu state
  const [menuPos, setMenuPos] = useState<{ x: number; y: number; maxHeight?: number } | null>(null)

  // Pointer & drag tracking refs
  const isDraggingRef = useRef(false)
  const pointerDownRef = useRef(false)
  const pointerStartRef = useRef({ x: 0, y: 0, time: 0 })
  const movedDuringPressRef = useRef(false)
  const clickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastIgnoreRef = useRef<boolean>(true)
  const lastHitCheckMsRef = useRef<number>(0)
  const lastHeartbeatMsRef = useRef<number>(0)
  const talkingReturnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const sayBubble = useCallback((text: string, durationMs = 5200) => {
    if (bubbleTimerRef.current) clearTimeout(bubbleTimerRef.current)
    const anchor = engineRef.current?.getHeadScreenAnchor() ?? { x: 220, y: 150 }
    setBubblePos({
      x: Math.max(138, Math.min(window.innerWidth - 138, anchor.x)),
      y: Math.max(88, Math.min(window.innerHeight - 160, anchor.y))
    })
    setBubbleText(text)
    bubbleTimerRef.current = setTimeout(() => {
      setBubbleText(null)
    }, durationMs)
  }, [])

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
        setChatOpen(false)
      }
    }, 380)
  }, [cancelChatAutoHide])

  const toggleChatAutoHide = useCallback(() => {
    setChatAutoHide((prev) => {
      const next = !prev
      try {
        localStorage.setItem('toolbox.pet.chatAutoHide', next ? '1' : '0')
      } catch {
        // Ignore storage quota errors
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

  const setIgnoreMouse = useCallback((ignore: boolean, force = false) => {
    if (!force && lastIgnoreRef.current === ignore) return
    lastIgnoreRef.current = ignore
    window.toolbox.pet.setIgnoreMouseEvents(ignore)
  }, [])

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
      setChatOpen(true)
      setIgnoreMouse(false, true)
      engineRef.current?.setExpression('starry', 30)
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
    [cancelChatAutoHide, setIgnoreMouse]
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
    setHeldFiles([])
    engineRef.current?.setHeldFiles([])
    if (engineRef.current?.getAnimation() === 'hold_file') {
      engineRef.current.setAnimation('idle', { loop: true })
      engineRef.current.setExpression('smile', 2.4)
    }
  }, [])

  const handleDroppedFilePaths = useCallback(
    async (filePaths: string[]) => {
      const cleaned = filePaths.map((p) => String(p || '').trim()).filter(Boolean)
      if (cleaned.length === 0) return

      try {
        const infos = await window.toolbox.pet.inspectDroppedFiles(cleaned)
        if (!infos || infos.length === 0) {
          sayBubble('唔…没有识别到有效的本地文件呢~', 3600)
          if (heldFilesRef.current.length === 0 && engineRef.current?.getAnimation() === 'hold_file') {
            engineRef.current.setAnimation('idle', { loop: true })
          }
          return
        }

        if (talkingReturnTimerRef.current) clearTimeout(talkingReturnTimerRef.current)
        cancelChatAutoHide()
        setMenuPos(null)
        setBubbleText(null)

        setHeldFiles(infos)
        engineRef.current?.setHeldFiles(infos)
        engineRef.current?.setAnimation('hold_file', { loop: true })
        engineRef.current?.setExpression('starry', 10)
        setChatOpen(true)
        setIgnoreMouse(false, true)

        setMessages((prev) => [
          ...prev,
          {
            id: `drop_${Date.now()}`,
            role: 'assistant',
            reactionBadge: `🙌 双手接住 ${infos.length} 份文件`,
            content: buildHeldFileGreeting(infos)
          }
        ])
        void refreshMcpTools()
      } catch (err) {
        sayBubble(`接收文件失败：${err instanceof Error ? err.message : String(err)}`, 4200)
      }
    },
    [cancelChatAutoHide, refreshMcpTools, sayBubble, setIgnoreMouse]
  )

  const applyConfigToEngine = useCallback((cfg: PetConfig) => {
    const engine = engineRef.current
    if (!engine) return
    engine.setScale(cfg.scale)
    engine.setShaderMode(cfg.shaderMode)
    engine.setHeadFollowsCursor(cfg.headFollowsCursor)
    void engine.loadDance(cfg.defaultDance)
  }, [])

  // Mount Three.js engine & load initial snapshot
  useEffect(() => {
    let alive = true
    const canvas = canvasRef.current
    if (!canvas) return

    const engine = new ManboEngine(canvas, {
      onLoaded: () => {
        if (!alive) return
        setLoading(false)
      },
      onError: (msg) => {
        if (!alive) return
        setLoading(false)
        setLoadError(msg)
      },
      onAnimStateChange: (st) => {
        if (!alive) return
        setAnimState(st)
      },
      onExpressionChange: (expr) => {
        if (!alive) return
        setActiveExpr(expr)
      }
    })
    engineRef.current = engine

    void (async () => {
      try {
        const snap = await window.toolbox.pet.getSnapshot()
        if (!alive) return
        setConfig(snap.config)
        await engine.init({
          scale: snap.config.scale,
          shaderMode: snap.config.shaderMode,
          defaultDance: snap.config.defaultDance,
          headFollowsCursor: snap.config.headFollowsCursor
        })
      } catch (err) {
        if (!alive) return
        setLoading(false)
        setLoadError(err instanceof Error ? err.message : String(err))
      }
    })()

    void refreshAiProfiles()
    void refreshMcpTools()

    const onResize = () => engine.resize()
    window.addEventListener('resize', onResize)

    const offState = window.toolbox.pet.onStateChange((snap: PetSnapshot) => {
      setConfig(snap.config)
      applyConfigToEngine(snap.config)
    })

    const offAi = window.toolbox.ai.onConfigChange(() => {
      void refreshAiProfiles()
    })

    const offMcp = window.toolbox.mcp?.onStatus
      ? window.toolbox.mcp.onStatus(() => {
          void refreshMcpTools()
        })
      : () => {}

    const offCursor = window.toolbox.pet.onCursor((c) => {
      if (!c.inside && !isDraggingRef.current) {
        lastIgnoreRef.current = true
      }
      engine.updateCursor(c.relX, c.relY, c.winW, c.winH)
    })

    const offCmd = window.toolbox.pet.onCommand((cmd) => {
      if (cmd.type === 'set-anim' && cmd.anim) {
        engine.setAnimation(cmd.anim)
      } else if (cmd.type === 'set-dance' && cmd.dance) {
        void engine.loadDance(cmd.dance).then(() => {
          engine.setAnimation('dance', { loop: true })
          sayBubble(`切换舞蹈：${PET_DANCE_META[cmd.dance!]?.label || cmd.dance} 💃`, 3500)
        })
      } else if (cmd.type === 'set-expression') {
        if (cmd.expression) {
          const durationSec = cmd.durationMs ? cmd.durationMs / 1000 : 12
          engine.setExpression(cmd.expression, durationSec)
        } else {
          engine.setExpression(null)
        }
      } else if (cmd.type === 'toggle-chat') {
        setMenuPos(null)
        setChatOpen((prev) => !prev)
      } else if (cmd.type === 'say' && cmd.text) {
        sayBubble(cmd.text, cmd.durationMs ?? 5500)
      } else if (cmd.type === 'trigger-reminder') {
        const msg = configRef.current?.reminderMessage || '休息一下、喝口水啦~'
        engine.setAnimation('wave', { loop: false, duration: 2.8 })
        sayBubble(`⏰ 主人，该${msg}`, 8000)
      } else if (cmd.type === 'drop-files' && cmd.filePaths && cmd.filePaths.length > 0) {
        void handleDroppedFilePaths(cmd.filePaths)
      }
    })

    return () => {
      alive = false
      abortCurrentRun()
      window.removeEventListener('resize', onResize)
      offState()
      offAi()
      offMcp()
      offCursor()
      offCmd()
      if (bubbleTimerRef.current) clearTimeout(bubbleTimerRef.current)
      if (clickTimerRef.current) clearTimeout(clickTimerRef.current)
      if (talkingReturnTimerRef.current) clearTimeout(talkingReturnTimerRef.current)
      if (chatLeaveTimerRef.current) clearTimeout(chatLeaveTimerRef.current)
      if (chatFocusTimerRef.current) clearTimeout(chatFocusTimerRef.current)
      if (saveHistoryTimerRef.current) clearTimeout(saveHistoryTimerRef.current)
      engine.dispose()
      engineRef.current = null
    }
  }, [abortCurrentRun, applyConfigToEngine, handleDroppedFilePaths, refreshAiProfiles, refreshMcpTools, sayBubble])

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
            content: item.content,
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

  // Auto-scroll chat log & focus input when opened
  useEffect(() => {
    if (chatOpen) {
      chatOpenedAtRef.current = Date.now()
      setBubbleText(null)
      if (chatFocusTimerRef.current) clearTimeout(chatFocusTimerRef.current)
      chatFocusTimerRef.current = setTimeout(() => {
        chatFocusTimerRef.current = null
        chatInputRef.current?.focus()
      }, 40)
    } else {
      cancelChatAutoHide()
    }
  }, [chatOpen, cancelChatAutoHide])

  // Keep popups 100% inside a single monitor and above the OS taskbar
  const popupMode: 'none' | 'bubble' | 'chat' | 'full' =
    menuPos || dragOverFile
      ? 'full'
      : chatOpen
        ? 'chat'
        : bubbleText
          ? 'bubble'
          : 'none'

  useEffect(() => {
    if (popupMode === 'none') {
      window.toolbox.pet.setPopupOpen?.(false)
    } else {
      window.toolbox.pet.setPopupOpen?.(true, popupMode)
    }
  }, [popupMode])

  useEffect(() => {
    return () => {
      window.toolbox.pet.setPopupOpen?.(false)
    }
  }, [])

  // Measure rendered context menu height before paint so bottom items are never clipped
  useLayoutEffect(() => {
    if (!menuPos) return
    const el = menuRef.current
    if (!el) return
    const margin = 8
    const vw = window.innerWidth
    const vh = window.innerHeight
    // Use offsetWidth/scrollHeight instead of getBoundingClientRect so entrance scale() animation doesn't skew bounds
    const menuW = Math.ceil(el.offsetWidth || 248)
    const naturalH = Math.ceil(Math.max(el.scrollHeight, el.offsetHeight || 0))
    const cappedH = Math.min(naturalH, Math.max(160, vh - margin * 2))
    const nextX = Math.max(margin, Math.min(vw - menuW - margin, menuPos.x))
    const nextY = Math.max(margin, Math.min(vh - cappedH - margin, menuPos.y))
    const nextMaxH = Math.max(160, vh - nextY - margin)
    if (nextX !== menuPos.x || nextY !== menuPos.y || nextMaxH !== menuPos.maxHeight) {
      setMenuPos({ x: nextX, y: nextY, maxHeight: nextMaxH })
    }
  }, [menuPos])

  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight
    }
  }, [messages, chatSending, activeToolStatus, liveSteps, streamingText])

  // Pixel-accurate mouse hit-testing & drag pipeline
  useEffect(() => {
    const isOverInteractiveDom = (x: number, y: number): boolean => {
      const els = document.elementsFromPoint(x, y)
      for (const el of els) {
        if ((el as HTMLElement).closest?.('[data-pet-interactive="true"]')) {
          return true
        }
      }
      return false
    }

    const onMouseMove = (e: MouseEvent) => {
      const nowMs = performance.now()
      if (nowMs - lastHeartbeatMsRef.current >= 45) {
        lastHeartbeatMsRef.current = nowMs
        window.toolbox.pet.notifyPointerHeartbeat()
      }

      if (pointerDownRef.current) {
        const dx = e.clientX - pointerStartRef.current.x
        const dy = e.clientY - pointerStartRef.current.y
        if (!isDraggingRef.current && Math.hypot(dx, dy) > 5) {
          movedDuringPressRef.current = true
          if (!configRef.current?.lockedPosition) {
            isDraggingRef.current = true
            setMenuPos(null)
            window.toolbox.pet.startDrag()
          }
        }
        if (isDraggingRef.current) {
          window.toolbox.pet.moveDrag()
        }
        return
      }

      // Interactive UI panels (chat, bubble, context menu) must capture clicks immediately
      // without waiting for the WebGL pixel-sampling throttle.
      if (isOverInteractiveDom(e.clientX, e.clientY)) {
        setHoverOnPet(false)
        setIgnoreMouse(false)
        return
      }

      const now = performance.now()
      if (now - lastHitCheckMsRef.current < 24) return
      lastHitCheckMsRef.current = now

      const hitPixel = engineRef.current?.hitTestCanvasPixel(e.clientX, e.clientY) ?? false
      setHoverOnPet(hitPixel)
      setIgnoreMouse(!hitPixel)
    }

    const onMouseUp = (e: MouseEvent) => {
      if (!pointerDownRef.current) return
      pointerDownRef.current = false

      if (isDraggingRef.current) {
        isDraggingRef.current = false
        window.toolbox.pet.endDrag()
        return
      }

      // Left-click tap on Manbo (debounced against double-click)
      if (e.button === 0 && !movedDuringPressRef.current) {
        if (clickTimerRef.current) {
          clearTimeout(clickTimerRef.current)
          clickTimerRef.current = null
          // Double-click -> toggle AI chat drawer!
          setMenuPos(null)
          setChatOpen((prev) => !prev)
          return
        }
        clickTimerRef.current = setTimeout(() => {
          clickTimerRef.current = null
          const engine = engineRef.current
          if (!engine) return
          engine.forceBlink()
          const patExprs: PetExpressionId[] = ['happy', 'shy', 'starry', 'smile']
          engine.setExpression(patExprs[Math.floor(Math.random() * patExprs.length)], 3.4)
          const cur = engine.getAnimation()
          if (cur === 'hold_file' || heldFilesRef.current.length > 0) {
            setChatOpen(true)
            sayBubble('我正双手捧着你的文件呢~ 在上方对话框告诉我怎么处理吧 ✨', 4200)
          } else if (cur === 'sleep') {
            engine.setAnimation('wave', { loop: false, duration: 2.2 })
            sayBubble('唔…醒来啦！主人找我有事吗？', 4200)
          } else if (cur !== 'dance' && cur !== 'thinking' && cur !== 'talking') {
            const reactions: PetAnimState[] = ['wave', 'victory', 'jump']
            const picked = reactions[Math.floor(Math.random() * reactions.length)]
            engine.setAnimation(picked, { loop: false, duration: 2.2 })
            const quote = PAT_QUOTES[Math.floor(Math.random() * PAT_QUOTES.length)]
            sayBubble(quote, 4500)
          } else {
            const quote = PAT_QUOTES[Math.floor(Math.random() * PAT_QUOTES.length)]
            sayBubble(quote, 4000)
          }
        }, 230)
      }
    }

    const onBlur = () => {
      if (isDraggingRef.current) {
        isDraggingRef.current = false
        pointerDownRef.current = false
        window.toolbox.pet.endDrag()
      }
      if (dragDepthRef.current > 0) {
        dragDepthRef.current = 0
        setDragOverFile(false)
        window.toolbox.pet.setOverlayActive(false)
        if (heldFilesRef.current.length === 0 && engineRef.current?.getAnimation() === 'hold_file') {
          engineRef.current.setAnimation('idle', { loop: true })
        }
      }
      setMenuPos(null)
    }

    const onWindowDragOver = (e: DragEvent) => {
      e.preventDefault()
    }
    const onWindowDrop = (e: DragEvent) => {
      e.preventDefault()
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuPos(null)
        setChatOpen(false)
      }
    }

    const onMouseLeave = () => {
      if (!isDraggingRef.current) {
        setHoverOnPet(false)
        setIgnoreMouse(true, true)
        if (
          chatAutoHideRef.current &&
          chatOpenRef.current &&
          Date.now() - chatOpenedAtRef.current > 900
        ) {
          scheduleChatAutoHide()
        }
      }
    }

    window.addEventListener('mousemove', onMouseMove, true)
    window.addEventListener('mouseup', onMouseUp, true)
    window.addEventListener('blur', onBlur)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('dragover', onWindowDragOver)
    window.addEventListener('drop', onWindowDrop)
    document.addEventListener('mouseleave', onMouseLeave)
    return () => {
      window.removeEventListener('mousemove', onMouseMove, true)
      window.removeEventListener('mouseup', onMouseUp, true)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('dragover', onWindowDragOver)
      window.removeEventListener('drop', onWindowDrop)
      document.removeEventListener('mouseleave', onMouseLeave)
      cancelChatAutoHide()
    }
  }, [sayBubble, setIgnoreMouse, scheduleChatAutoHide, cancelChatAutoHide])

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const hitPixel = engineRef.current?.hitTestCanvasPixel(e.clientX, e.clientY) ?? false
    if (!hitPixel) {
      setMenuPos(null)
      return
    }
    if (e.button === 0) {
      setMenuPos(null)
      pointerDownRef.current = true
      movedDuringPressRef.current = false
      pointerStartRef.current = { x: e.clientX, y: e.clientY, time: Date.now() }
    }
  }

  const handleCanvasContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault()
    const hitPixel = engineRef.current?.hitTestCanvasPixel(e.clientX, e.clientY) ?? false
    if (!hitPixel) {
      setMenuPos(null)
      return
    }
    const menuW = 248
    const menuH = 440
    const x = Math.max(8, Math.min(window.innerWidth - menuW - 8, e.clientX))
    const y = Math.max(8, Math.min(window.innerHeight - menuH - 8, e.clientY - 24))
    setMenuPos({ x, y })
  }

  // Resolve active AI profile label & MCP state
  const activeProfileId = config?.aiProfileId || globalDefaultAiId || null
  const activeProfile =
    aiProfiles.find((p) => p.id === activeProfileId) ?? aiProfiles[0] ?? null
  const mcpEnabled = config?.mcpEnabled !== false
  const heldQuickChips = useMemo(
    () => buildHeldFileQuickChips(heldFiles, mcpTools, mcpEnabled),
    [heldFiles, mcpTools, mcpEnabled]
  )

  const hasDraggedFiles = (e: React.DragEvent): boolean => {
    const types = e.dataTransfer?.types
    if (!types) return false
    return Array.from(types).includes('Files')
  }

  const handleStageDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e)) return
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current += 1
    setDragOverFile(true)
    window.toolbox.pet.setOverlayActive(true)
    setIgnoreMouse(false, true)
    if (engineRef.current && engineRef.current.getAnimation() !== 'hold_file') {
      engineRef.current.setAnimation('hold_file', { loop: true })
      engineRef.current.setExpression('starry', 5)
    }
  }

  const handleStageDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e)) return
    e.preventDefault()
    e.stopPropagation()
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy'
    }
    if (!dragOverFile) {
      setDragOverFile(true)
      window.toolbox.pet.setOverlayActive(true)
      setIgnoreMouse(false, true)
    }
  }

  const handleStageDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (dragDepthRef.current <= 0) return
    e.preventDefault()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) {
      setDragOverFile(false)
      window.toolbox.pet.setOverlayActive(false)
      if (heldFilesRef.current.length === 0 && engineRef.current?.getAnimation() === 'hold_file') {
        engineRef.current.setAnimation('idle', { loop: true })
      }
    }
  }

  const handleStageDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current = 0
    setDragOverFile(false)
    window.toolbox.pet.setOverlayActive(false)

    const droppedFiles = Array.from(e.dataTransfer?.files || [])
    const paths = droppedFiles
      .map((f) => {
        try {
          const p = window.toolbox.app.getFilePath(f)
          if (p) return p
        } catch {
          // fallback below
        }
        return (f as File & { path?: string }).path || ''
      })
      .filter(Boolean)

    if (paths.length === 0) {
      if (heldFilesRef.current.length === 0 && engineRef.current?.getAnimation() === 'hold_file') {
        engineRef.current.setAnimation('idle', { loop: true })
      }
      return
    }
    void handleDroppedFilePaths(paths)
  }

  const applyToolCallsToPet = async (
    calls: AiToolCall[]
  ): Promise<{ badge?: string; appliedAnim: boolean; inlineReply?: string }> => {
    const engine = engineRef.current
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
        engine?.setExpression(exprId, rawDur)
        const meta = PET_EXPRESSIONS[exprId]
        badgeParts.push(`${meta.emoji} ${meta.label}`)
      }

      if (rawDance && VALID_DANCES.has(rawDance)) {
        const danceId = rawDance as PetDanceId
        await engine?.loadDance(danceId)
        engine?.setAnimation('dance', { loop: true })
        appliedAnim = true
        badgeParts.push(`💃 ${PET_DANCE_META[danceId]?.label || danceId}`)
      } else if (rawAnim && VALID_ANIMS.has(rawAnim)) {
        const animId = rawAnim as PetAnimState
        if (animId === 'dance' || animId === 'sit' || animId === 'sleep' || animId === 'idle') {
          engine?.setAnimation(animId, { loop: true })
        } else {
          engine?.setAnimation(animId)
        }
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
          content: '尚未配置全局 AI 接口，请点击右上角「配置 AI」添加模型后即可和曼波对话~'
        }
      ])
      if (hintedAnim && currentHeld.length === 0) engineRef.current?.setAnimation(hintedAnim)
      return
    }

    setChatSending(true)
    setStreamingText('')
    setActiveToolStatus('正在规划执行方案...')
    setLiveSteps([])
    const controller = new AbortController()
    abortControllerRef.current = controller
    if (talkingReturnTimerRef.current) clearTimeout(talkingReturnTimerRef.current)
    engineRef.current?.setExpression('thinking', 60)
    if (currentHeld.length === 0) {
      engineRef.current?.setAnimation('thinking', { loop: true })
    } else {
      engineRef.current?.setAnimation('hold_file', { loop: true })
    }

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

      const baseSystemPrompt =
        config?.aiSystemPrompt || '你是曼波（Manbo），一只可爱的 3D 桌面宠物小助手，回答简短活泼。'

      const testOverrides = (
        window as unknown as { __MANBO_HARNESS_OPTS__?: { waitTickMs?: number; maxSteps?: number } }
      ).__MANBO_HARNESS_OPTS__

      const runRes = await runManboAgentHarness(
        {
          userInput: raw,
          heldFiles: currentHeld,
          history: historyForHarness,
          baseSystemPrompt,
          profileId: config?.aiProfileId || undefined,
          temperature: config?.aiTemperature ?? 0.75,
          maxHistory: maxHist,
          mcpEnabled: allowMcp,
          petReactionTool: PET_REACTION_TOOL,
          signal: controller.signal,
          waitTickMs: testOverrides?.waitTickMs,
          maxSteps: testOverrides?.maxSteps
        },
        {
          onStepsChange: (nextSteps) => setLiveSteps(nextSteps),
          onStatusChange: (st) => setActiveToolStatus(st),
          onStreamText: (text) => {
            setStreamingText(text)
            if (text && heldFilesRef.current.length === 0) {
              const cur = engineRef.current?.getAnimation()
              if (cur === 'thinking' || cur === 'idle') {
                engineRef.current?.setAnimation('talking', { loop: true })
              }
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
        const finalText = runRes.reply || '（曼波已经帮你处理好啦 ✨）'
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

        // If chat drawer auto-hid while waiting for AI, surface the reply in Manbo's floating bubble!
        if (!chatOpenRef.current) {
          sayBubble(finalText, Math.min(9000, Math.max(4500, finalText.length * 140)))
        }

        // Fallback expression inference when model didn't explicitly set a 3D expression
        if (!runRes.appliedPetExpr) {
          const inferred = inferExpressionFromText(`${raw} ${finalText}`)
          engineRef.current?.setExpression(
            runRes.aborted ? 'normal' : inferred ?? (reactionBadge ? 'happy' : 'normal'),
            8.5
          )
        }

        const stillHolding = heldFilesRef.current.length > 0
        if (!runRes.appliedAnim) {
          if (stillHolding) {
            engineRef.current?.setAnimation('hold_file', { loop: true })
          } else if (hintedAnim) {
            engineRef.current?.setAnimation(hintedAnim)
          } else if (runRes.aborted) {
            engineRef.current?.setAnimation('idle', { loop: true })
          } else {
            engineRef.current?.setAnimation('talking', { loop: true })
            const talkMs = Math.min(7200, Math.max(2400, finalText.length * 85))
            talkingReturnTimerRef.current = setTimeout(() => {
              if (engineRef.current?.getAnimation() === 'talking') {
                engineRef.current.setAnimation('idle', { loop: true })
              }
            }, talkMs)
          }
        }
      } else {
        setMessages((prev) => [
          ...prev,
          {
            id: `e_${Date.now()}`,
            role: 'error',
            content: `AI 回复失败：${runRes.error || '未知错误'}`,
            steps: runRes.steps
          }
        ])
        engineRef.current?.setExpression('sad', 4.5)
        engineRef.current?.setAnimation(heldFilesRef.current.length > 0 ? 'hold_file' : 'idle', {
          loop: true
        })
      }
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `e_${Date.now()}`,
          role: 'error',
          content: `请求出错：${err instanceof Error ? err.message : String(err)}`
        }
      ])
      engineRef.current?.setExpression('dizzy', 4.5)
      engineRef.current?.setAnimation(heldFilesRef.current.length > 0 ? 'hold_file' : 'idle', {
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
    <div
      className="pet-stage"
      onDragEnter={handleStageDragEnter}
      onDragOver={handleStageDragOver}
      onDragLeave={handleStageDragLeave}
      onDrop={handleStageDrop}
    >
      {/* Three.js Transparent 3D Pet Canvas */}
      <canvas
        ref={canvasRef}
        className="pet-canvas"
        style={{
          cursor: hoverOnPet
            ? config?.lockedPosition
              ? 'pointer'
              : 'grab'
            : 'default'
        }}
        onMouseDown={handleCanvasMouseDown}
        onContextMenu={handleCanvasContextMenu}
      />

      {/* File Drag-Over Catch Highlight */}
      {dragOverFile && (
        <div className="pet-drop-overlay">
          <div className="pet-drop-pill">🙌 松开鼠标，曼波双手接着！</div>
        </div>
      )}

      {loading && (
        <div className="pet-loading-pill" data-pet-interactive="true">
          曼波加载中...
        </div>
      )}

      {loadError && (
        <div className="pet-loading-pill" data-pet-interactive="true" style={{ color: '#fca5a5' }}>
          模型加载失败: {loadError}
        </div>
      )}

      {/* Floating Speech Bubble */}
      {bubbleText && !chatOpen && (
        <div
          className="pet-bubble"
          data-pet-interactive="true"
          style={{ left: `${bubblePos.x}px`, top: `${bubblePos.y}px` }}
          onMouseEnter={() => setIgnoreMouse(false, true)}
          onClick={() => setBubbleText(null)}
          title="点击关闭气泡"
        >
          <div className="pet-bubble-name">
            <span>✨ 曼波 Manbo</span>
            <button
              type="button"
              className="pet-bubble-close"
              onClick={(e) => {
                e.stopPropagation()
                setBubbleText(null)
              }}
            >
              ✕
            </button>
          </div>
          <div className="pet-bubble-text">{bubbleText}</div>
        </div>
      )}

      {/* Floating AI Chat Drawer */}
      {chatOpen && (
        <section
          className={`pet-chat-panel ${heldFiles.length > 0 ? 'has-held-files' : ''} ${chatExpanded ? 'is-expanded' : ''}`}
          data-pet-interactive="true"
          onMouseEnter={() => {
            cancelChatAutoHide()
            setIgnoreMouse(false, true)
          }}
          onMouseLeave={() => {
            if (chatAutoHideRef.current && !chatSending) {
              scheduleChatAutoHide()
            }
          }}
        >
          <header className="pet-chat-head">
            <div className="pet-chat-title">
              <span>✨ 曼波</span>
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
                    { id: 'reset', role: 'assistant', content: '好呀，我们重新开始聊吧~' }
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
                onClick={() => setChatOpen(false)}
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

          {/* Held Files Bar (while Manbo is cradling dropped files with both hands) */}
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
                  title="让曼波放下手中的文件"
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
                  ? '告诉曼波怎么处理手中的文件… (Enter 发送)'
                  : activeProfile
                    ? '和曼波说点什么… (Enter 发送)'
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
      )}

      {/* Right-Click Context Menu */}
      {menuPos && (
        <div
          ref={menuRef}
          className="pet-menu"
          data-pet-interactive="true"
          style={{
            left: `${menuPos.x}px`,
            top: `${menuPos.y}px`,
            ...(menuPos.maxHeight ? { maxHeight: `${menuPos.maxHeight}px` } : {})
          }}
          onMouseEnter={() => setIgnoreMouse(false, true)}
          onContextMenu={(e) => e.preventDefault()}
        >
          <button
            type="button"
            className="pet-menu-item"
            onClick={() => {
              setMenuPos(null)
              setChatOpen((v) => !v)
            }}
          >
            <span>💬 {chatOpen ? '收起聊天窗口' : '和曼波聊天'}</span>
            <span style={{ fontSize: 10, color: '#71717a' }}>双击</span>
          </button>

          <div className="pet-menu-sep" />
          <div className="pet-menu-section">切换动作</div>
          <div className="pet-menu-pills">
            {ANIM_BUTTONS.map((a) => (
              <button
                key={a.id}
                type="button"
                className={`pet-mini-pill ${animState === a.id ? 'active' : ''}`}
                onClick={() => {
                  engineRef.current?.setAnimation(a.id)
                  setMenuPos(null)
                }}
              >
                {a.label}
              </button>
            ))}
          </div>

          <div className="pet-menu-section">切换舞蹈</div>
          <div className="pet-menu-pills">
            {DANCE_OPTIONS.map((d) => (
              <button
                key={d.id}
                type="button"
                className={`pet-mini-pill ${config?.defaultDance === d.id ? 'active' : ''}`}
                onClick={() => {
                  void window.toolbox.pet.updateConfig({ defaultDance: d.id })
                  void engineRef.current?.loadDance(d.id).then(() => {
                    engineRef.current?.setAnimation('dance', { loop: true })
                  })
                  setMenuPos(null)
                }}
              >
                {d.label}
              </button>
            ))}
          </div>

          <div className="pet-menu-section">切换表情</div>
          <div className="pet-menu-pills">
            {QUICK_EXPR_OPTIONS.map((eid) => {
              const em = PET_EXPRESSIONS[eid]
              return (
                <button
                  key={eid}
                  type="button"
                  className={`pet-mini-pill ${activeExpr === eid ? 'active' : ''}`}
                  title={em.label}
                  onClick={() => {
                    engineRef.current?.setExpression(eid, 12)
                    setMenuPos(null)
                  }}
                >
                  {em.emoji} {em.label.slice(0, 2)}
                </button>
              )
            })}
            <button
              type="button"
              className="pet-mini-pill"
              title="恢复自动随动作切换表情"
              onClick={() => {
                engineRef.current?.setExpression(null)
                setMenuPos(null)
              }}
            >
              自动
            </button>
          </div>

          <div className="pet-menu-sep" />

          <button
            type="button"
            className="pet-menu-item"
            onClick={() => {
              void window.toolbox.pet.updateConfig({
                headFollowsCursor: !config?.headFollowsCursor
              })
              setMenuPos(null)
            }}
          >
            <span>👀 头部跟随鼠标</span>
            <span>{config?.headFollowsCursor ? '✓' : ''}</span>
          </button>

          <button
            type="button"
            className="pet-menu-item"
            onClick={() => {
              void window.toolbox.pet.updateConfig({
                lockedPosition: !config?.lockedPosition
              })
              setMenuPos(null)
            }}
          >
            <span>📌 锁定宠物位置</span>
            <span>{config?.lockedPosition ? '✓' : ''}</span>
          </button>

          <button
            type="button"
            className="pet-menu-item"
            onClick={() => {
              const nextMode = config?.shaderMode === 'toon' ? 'standard' : 'toon'
              void window.toolbox.pet.updateConfig({ shaderMode: nextMode })
              setMenuPos(null)
            }}
          >
            <span>🎨 原神卡通着色</span>
            <span>{config?.shaderMode === 'toon' ? '✓' : ''}</span>
          </button>

          <button
            type="button"
            className="pet-menu-item"
            onClick={() => {
              const msg = config?.reminderMessage || '休息一下、喝口水啦~'
              engineRef.current?.setAnimation('wave', { loop: false, duration: 2.5 })
              sayBubble(`⏰ 主人，该${msg}`, 6000)
              setMenuPos(null)
            }}
          >
            <span>⏰ 测试休息提醒</span>
          </button>

          <div className="pet-menu-sep" />

          <button
            type="button"
            className="pet-menu-item"
            onClick={() => {
              setMenuPos(null)
              void window.toolbox.pet.openMainSettings('pet')
            }}
          >
            <span>⚙️ 桌宠与 AI 设置</span>
          </button>

          <button
            type="button"
            className="pet-menu-item danger"
            onClick={() => {
              setMenuPos(null)
              void window.toolbox.pet.updateConfig({ enabled: false })
            }}
          >
            <span>🙈 隐藏桌面宠物</span>
          </button>
        </div>
      )}
    </div>
  )
}
