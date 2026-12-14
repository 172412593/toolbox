import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PET_SHADER_OPTIONS, resolveActivePetIdentity } from '@shared/pet-meta'
import type {
  PetAnimState,
  PetDanceId,
  PetExpressionId,
  PetSnapshot,
  PetUiState
} from '@shared/types'
import { PET_EXPRESSIONS } from './animations/faceController'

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

export function PetMenuWindow() {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const lastSentSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 })
  const [snapshot, setSnapshot] = useState<PetSnapshot | null>(null)
  const config = snapshot?.config ?? null
  const identity = resolveActivePetIdentity(snapshot?.config, snapshot?.customModels)
  const [uiState, setUiState] = useState<PetUiState>({
    chatOpen: false,
    menuOpen: false,
    animState: 'idle',
    activeExpr: 'normal',
    heldFiles: []
  })

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const [snap, ui] = await Promise.all([
          window.toolbox.pet.getSnapshot(),
          window.toolbox.pet.getUiState()
        ])
        if (!alive) return
        setSnapshot(snap)
        setUiState(ui)
      } catch {
        // Ignore initial load error
      }
    })()

    const offState = window.toolbox.pet.onStateChange((snap: PetSnapshot) => {
      setSnapshot(snap)
    })
    const offUi = window.toolbox.pet.onUiStateChange((ui: PetUiState) => {
      setUiState(ui)
    })
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        window.toolbox.pet.closeContextMenu()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      alive = false
      offState()
      offUi()
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  // Size the independent menu window to fit every single menu item cleanly with drop-shadow padding
  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) return
    const syncSize = () => {
      const w = Math.ceil(el.offsetWidth) + 16
      const h = Math.ceil(Math.max(el.scrollHeight, el.offsetHeight)) + 16
      if (w >= 200 && h >= 180) {
        if (lastSentSizeRef.current.w === w && lastSentSizeRef.current.h === h) return
        lastSentSizeRef.current = { w, h }
        window.toolbox.pet.resizeMenuWindow(w, h)
      }
    }
    syncSize()
    const ro = new ResizeObserver(syncSize)
    ro.observe(el)
    return () => ro.disconnect()
  }, [uiState.chatOpen, config])

  const closeMenu = () => window.toolbox.pet.closeContextMenu()

  return (
    <div className="pet-menu-window-shell" onContextMenu={(e) => e.preventDefault()}>
      <div ref={menuRef} className="pet-menu pet-menu-standalone">
        <button
          type="button"
          className="pet-menu-item"
          onClick={() => {
            closeMenu()
            window.toolbox.pet.toggleChat()
          }}
        >
          <span>💬 {uiState.chatOpen ? '收起聊天窗口' : `和${identity.displayName}聊天`}</span>
          <span style={{ fontSize: 10, color: '#71717a' }}>双击</span>
        </button>

        <div className="pet-menu-sep" />
        <div className="pet-menu-section">切换动作</div>
        <div className="pet-menu-pills">
          {ANIM_BUTTONS.map((a) => (
            <button
              key={a.id}
              type="button"
              className={`pet-mini-pill ${uiState.animState === a.id ? 'active' : ''}`}
              onClick={() => {
                void window.toolbox.pet.sendCommand({ type: 'set-anim', anim: a.id })
                closeMenu()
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
                void window.toolbox.pet.sendCommand({ type: 'set-dance', dance: d.id })
                closeMenu()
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
                className={`pet-mini-pill ${uiState.activeExpr === eid ? 'active' : ''}`}
                title={em.label}
                onClick={() => {
                  void window.toolbox.pet.sendCommand({
                    type: 'set-expression',
                    expression: eid,
                    durationMs: 12000
                  })
                  closeMenu()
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
              void window.toolbox.pet.sendCommand({ type: 'set-expression', expression: null })
              closeMenu()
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
            closeMenu()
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
            closeMenu()
          }}
        >
          <span>📌 锁定宠物位置</span>
          <span>{config?.lockedPosition ? '✓' : ''}</span>
        </button>

        <div className="pet-menu-section">切换着色风格</div>
        <div className="pet-menu-pills">
          {PET_SHADER_OPTIONS.map((sh) => (
            <button
              key={sh.id}
              type="button"
              className={`pet-mini-pill ${config?.shaderMode === sh.id ? 'active' : ''}`}
              title={`${sh.label}：${sh.description}`}
              onClick={() => {
                void window.toolbox.pet.updateConfig({ shaderMode: sh.id })
                closeMenu()
              }}
            >
              <span
                style={{
                  display: 'inline-block',
                  width: 7,
                  height: 7,
                  borderRadius: '999px',
                  marginRight: 4,
                  verticalAlign: 'middle',
                  background: `linear-gradient(135deg, ${sh.swatch[0]}, ${sh.swatch[1]})`
                }}
              />
              {sh.shortLabel}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="pet-menu-item"
          onClick={() => {
            void window.toolbox.pet.sendCommand({ type: 'trigger-reminder' })
            closeMenu()
          }}
        >
          <span>⏰ 测试休息提醒</span>
        </button>

        <div className="pet-menu-sep" />

        <button
          type="button"
          className="pet-menu-item"
          onClick={() => {
            closeMenu()
            void window.toolbox.pet.openMainSettings('pet')
          }}
        >
          <span>⚙️ 桌宠与 AI 设置</span>
        </button>

        <button
          type="button"
          className="pet-menu-item danger"
          onClick={() => {
            closeMenu()
            void window.toolbox.pet.updateConfig({ enabled: false })
          }}
        >
          <span>🙈 隐藏桌面宠物</span>
        </button>
      </div>
    </div>
  )
}
