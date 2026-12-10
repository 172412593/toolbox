import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AiProfilePublic,
  PetAnimState,
  PetConfig,
  PetDanceId,
  PetSnapshot
} from '@shared/types'
import { PET_DANCE_META } from './animations/manboDanceLoader'
import { ManboEngine } from './manboEngine'

interface ChatItem {
  id: string
  role: 'user' | 'assistant' | 'error'
  content: string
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
  { id: 'shakeit', label: 'ShakeIt' },
  { id: 'mmd1', label: '元气宅舞' },
  { id: 'robot', label: '机械舞' },
  { id: 'walk', label: '轻快漫步' },
  { id: 'procedural', label: '节拍舞' }
]

function detectCommandAnimFromText(text: string): PetAnimState | null {
  const s = text.trim()
  if (/跳舞|跳个舞|跳支舞|来段舞|dance/i.test(s)) return 'dance'
  if (/坐下|歇会|sit/i.test(s)) return 'sit'
  if (/睡觉|晚安|睡一会|sleep/i.test(s)) return 'sleep'
  if (/挥手|打招呼|你好|hello|hi|wave/i.test(s)) return 'wave'
  if (/跳一下|蹦一下|jump/i.test(s)) return 'jump'
  if (/耶|胜利|太棒|victory|加油/i.test(s)) return 'victory'
  if (/站起来|别跳了|停下|待机|idle/i.test(s)) return 'idle'
  return null
}

export function PetApp() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const engineRef = useRef<ManboEngine | null>(null)
  const chatScrollRef = useRef<HTMLDivElement | null>(null)
  const chatInputRef = useRef<HTMLInputElement | null>(null)

  const [config, setConfig] = useState<PetConfig | null>(null)
  const configRef = useRef<PetConfig | null>(null)
  configRef.current = config

  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [animState, setAnimState] = useState<PetAnimState>('idle')
  const [hoverOnPet, setHoverOnPet] = useState(false)

  // Speech bubble state
  const [bubbleText, setBubbleText] = useState<string | null>(null)
  const [bubblePos, setBubblePos] = useState({ x: 220, y: 150 })
  const bubbleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // AI Chat drawer state
  const [chatOpen, setChatOpen] = useState(false)
  const [chatInput, setChatInput] = useState('')
  const [chatSending, setChatSending] = useState(false)
  const [messages, setMessages] = useState<ChatItem[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content: '主人好呀！我是曼波~ 有什么想聊的，或者让我跳支舞给你看吗？'
    }
  ])
  const [aiProfiles, setAiProfiles] = useState<AiProfilePublic[]>([])
  const [globalDefaultAiId, setGlobalDefaultAiId] = useState<string | null>(null)

  // Context menu state
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null)

  // Pointer & drag tracking refs
  const isDraggingRef = useRef(false)
  const pointerDownRef = useRef(false)
  const pointerStartRef = useRef({ x: 0, y: 0, time: 0 })
  const movedDuringPressRef = useRef(false)
  const clickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastIgnoreRef = useRef<boolean>(true)
  const lastHitCheckMsRef = useRef<number>(0)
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

  const setIgnoreMouse = useCallback((ignore: boolean, force = false) => {
    if (!force && lastIgnoreRef.current === ignore) return
    lastIgnoreRef.current = ignore
    window.toolbox.pet.setIgnoreMouseEvents(ignore)
  }, [])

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

    const onResize = () => engine.resize()
    window.addEventListener('resize', onResize)

    const offState = window.toolbox.pet.onStateChange((snap: PetSnapshot) => {
      setConfig(snap.config)
      applyConfigToEngine(snap.config)
    })

    const offAi = window.toolbox.ai.onConfigChange(() => {
      void refreshAiProfiles()
    })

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
      } else if (cmd.type === 'toggle-chat') {
        setMenuPos(null)
        setChatOpen((prev) => !prev)
      } else if (cmd.type === 'say' && cmd.text) {
        sayBubble(cmd.text, cmd.durationMs ?? 5500)
      } else if (cmd.type === 'trigger-reminder') {
        const msg = configRef.current?.reminderMessage || '休息一下、喝口水啦~'
        engine.setAnimation('wave', { loop: false, duration: 2.8 })
        sayBubble(`⏰ 主人，该${msg}`, 8000)
      }
    })

    return () => {
      alive = false
      window.removeEventListener('resize', onResize)
      offState()
      offAi()
      offCursor()
      offCmd()
      if (bubbleTimerRef.current) clearTimeout(bubbleTimerRef.current)
      if (clickTimerRef.current) clearTimeout(clickTimerRef.current)
      if (talkingReturnTimerRef.current) clearTimeout(talkingReturnTimerRef.current)
      engine.dispose()
      engineRef.current = null
    }
  }, [applyConfigToEngine, refreshAiProfiles, sayBubble])

  // Auto-scroll chat log & focus input when opened
  useEffect(() => {
    if (chatOpen) {
      setBubbleText(null)
      setTimeout(() => chatInputRef.current?.focus(), 40)
    }
  }, [chatOpen])

  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight
    }
  }, [messages, chatSending])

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
          const cur = engine.getAnimation()
          if (cur === 'sleep') {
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
      setMenuPos(null)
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
      }
    }

    window.addEventListener('mousemove', onMouseMove, true)
    window.addEventListener('mouseup', onMouseUp, true)
    window.addEventListener('blur', onBlur)
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('mouseleave', onMouseLeave)
    return () => {
      window.removeEventListener('mousemove', onMouseMove, true)
      window.removeEventListener('mouseup', onMouseUp, true)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mouseleave', onMouseLeave)
    }
  }, [sayBubble, setIgnoreMouse])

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
    const menuW = 198
    const menuH = 330
    const x = Math.max(8, Math.min(window.innerWidth - menuW - 8, e.clientX))
    const y = Math.max(8, Math.min(window.innerHeight - menuH - 8, e.clientY - 24))
    setMenuPos({ x, y })
  }

  // Resolve active AI profile label
  const activeProfileId = config?.aiProfileId || globalDefaultAiId || null
  const activeProfile =
    aiProfiles.find((p) => p.id === activeProfileId) ?? aiProfiles[0] ?? null

  const sendAiMessage = async (textOverride?: string) => {
    const raw = (textOverride ?? chatInput).trim()
    if (!raw || chatSending) return

    const userMsg: ChatItem = { id: `u_${Date.now()}`, role: 'user', content: raw }
    setMessages((prev) => [...prev, userMsg])
    if (!textOverride) setChatInput('')

    // Trigger natural animation cue if user asked Manbo to perform an action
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
      if (hintedAnim) engineRef.current?.setAnimation(hintedAnim)
      return
    }

    setChatSending(true)
    if (talkingReturnTimerRef.current) clearTimeout(talkingReturnTimerRef.current)
    engineRef.current?.setAnimation('thinking', { loop: true })

    try {
      const maxHist = config?.aiMaxHistory ?? 12
      const historyForApi = messages
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .slice(-maxHist)
        .map((m) => ({
          role: m.role as 'user' | 'assistant',
          content: m.content
        }))

      const res = await window.toolbox.ai.chat({
        profileId: config?.aiProfileId || undefined,
        temperature: config?.aiTemperature ?? 0.75,
        messages: [
          {
            role: 'system',
            content:
              config?.aiSystemPrompt ||
              '你是曼波（Manbo），一只可爱的 3D 桌面宠物小助手，回答简短活泼。'
          },
          ...historyForApi,
          { role: 'user', content: raw }
        ]
      })

      if (res.ok && res.content) {
        const reply = res.content.trim()
        setMessages((prev) => [
          ...prev,
          { id: `a_${Date.now()}`, role: 'assistant', content: reply }
        ])

        if (hintedAnim) {
          engineRef.current?.setAnimation(hintedAnim)
        } else {
          engineRef.current?.setAnimation('talking', { loop: true })
          const talkMs = Math.min(7000, Math.max(2400, reply.length * 85))
          talkingReturnTimerRef.current = setTimeout(() => {
            if (engineRef.current?.getAnimation() === 'talking') {
              engineRef.current.setAnimation('idle', { loop: true })
            }
          }, talkMs)
        }
      } else {
        setMessages((prev) => [
          ...prev,
          {
            id: `e_${Date.now()}`,
            role: 'error',
            content: `AI 回复失败：${res.error || '未知错误'}`
          }
        ])
        engineRef.current?.setAnimation('idle', { loop: true })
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
      engineRef.current?.setAnimation('idle', { loop: true })
    } finally {
      setChatSending(false)
    }
  }

  return (
    <div className="pet-stage">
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
          className="pet-chat-panel"
          data-pet-interactive="true"
          onMouseEnter={() => setIgnoreMouse(false, true)}
        >
          <header className="pet-chat-head">
            <div className="pet-chat-title">
              <span>✨ 曼波</span>
              <span className="pet-chat-badge" title={activeProfile ? `${activeProfile.name} (${activeProfile.model})` : '未配置全局 AI'}>
                {activeProfile ? activeProfile.name : '未配置 AI'}
              </span>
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
                className="pet-icon-btn"
                title="清空对话"
                onClick={() =>
                  setMessages([
                    { id: 'reset', role: 'assistant', content: '好呀，我们重新开始聊吧~' }
                  ])
                }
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
              <div key={m.id} className={`pet-msg ${m.role}`}>
                {m.content}
              </div>
            ))}
            {chatSending && <div className="pet-msg assistant">曼波正在思考中...</div>}
            {messages.length <= 1 && !chatSending && (
              <div className="pet-quick-chips">
                {['打个招呼', '跳支舞吧', '讲个冷笑话', '给我打打气'].map((q) => (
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
                activeProfile ? '和曼波说点什么… (Enter 发送)' : '请先点击上方配置全局 AI 模型'
              }
              disabled={chatSending}
            />
            <button
              type="submit"
              className="pet-chat-send"
              disabled={chatSending || !chatInput.trim()}
            >
              发送
            </button>
          </form>
        </section>
      )}

      {/* Right-Click Context Menu */}
      {menuPos && (
        <div
          className="pet-menu"
          data-pet-interactive="true"
          style={{ left: `${menuPos.x}px`, top: `${menuPos.y}px` }}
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
