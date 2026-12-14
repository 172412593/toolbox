import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  PetAnimState,
  PetConfig,
  PetDroppedFileInfo,
  PetExpressionId,
  PetSnapshot
} from '@shared/types'
import { BUILTIN_PET_NAME, resolveActivePetIdentity } from '@shared/pet-meta'
import { PET_DANCE_META } from './animations/manboDanceLoader'
import { ManboEngine } from './manboEngine'
import type { PetModelDescriptor } from './models'

function resolveModelDescriptor(snap: PetSnapshot): PetModelDescriptor {
  const activeId = snap.config.activeModelId
  if (activeId) {
    const entry = (snap.customModels || []).find((m) => m.id === activeId)
    if (entry?.filePath) {
      return {
        kind: 'custom-glb',
        id: entry.id,
        url: `toolbox-media://local?path=${encodeURIComponent(entry.filePath)}`,
        name: entry.name
      }
    }
  }
  return { kind: 'builtin-manbo' }
}

function buildPatQuotes(petName: string): string[] {
  const name = petName.trim() || BUILTIN_PET_NAME
  return [
    `${name}~ 主人找我有什么事呀？`,
    '嘿嘿，别戳啦，会痒的呢 ✨',
    '今天也要元气满满地写代码哦！',
    '双击我可以聊天，右键可以看我跳舞~',
    '累了的话记得伸个懒腰喝口水呀 💧',
    `${name}随时待命！需要我帮你想点子吗？`
  ]
}

export function PetApp() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const engineRef = useRef<ManboEngine | null>(null)

  const [config, setConfig] = useState<PetConfig | null>(null)
  const configRef = useRef<PetConfig | null>(null)
  configRef.current = config

  const [petName, setPetName] = useState<string>(BUILTIN_PET_NAME)
  const petNameRef = useRef<string>(BUILTIN_PET_NAME)
  petNameRef.current = petName

  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [hoverOnPet, setHoverOnPet] = useState(false)

  // Dragged & held files state (Manbo cradles dropped files with both hands!)
  const heldFilesRef = useRef<PetDroppedFileInfo[]>([])
  const [dragOverFile, setDragOverFile] = useState(false)
  const dragDepthRef = useRef(0)

  // Pointer & drag tracking refs
  const isDraggingRef = useRef(false)
  const pointerDownRef = useRef(false)
  const pointerStartRef = useRef({ x: 0, y: 0, time: 0 })
  const lastDragScreenRef = useRef({ x: Number.NaN, y: Number.NaN })
  const movedDuringPressRef = useRef(false)
  const clickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastIgnoreRef = useRef<boolean>(true)
  const lastHitCheckMsRef = useRef<number>(0)
  const lastHeartbeatMsRef = useRef<number>(0)

  const setIgnoreMouse = useCallback((ignore: boolean, force = false) => {
    if (!force && lastIgnoreRef.current === ignore) return
    lastIgnoreRef.current = ignore
    window.toolbox.pet.setIgnoreMouseEvents(ignore)
  }, [])

  const applySnapshotToEngine = useCallback((snap: PetSnapshot) => {
    const engine = engineRef.current
    if (!engine) return
    const cfg = snap.config
    engine.setScale(cfg.scale)
    engine.setShaderMode(cfg.shaderMode)
    engine.setHeadFollowsCursor(cfg.headFollowsCursor)
    engine.setCustomModelYawDeg(cfg.customModelYawDeg ?? 0)
    void engine.loadDance(cfg.defaultDance)
    void engine.switchModel(resolveModelDescriptor(snap))
  }, [])

  const handleDroppedFilePaths = useCallback(
    async (filePaths: string[]) => {
      const cleaned = filePaths.map((p) => String(p || '').trim()).filter(Boolean)
      if (cleaned.length === 0) return

      try {
        const infos = await window.toolbox.pet.inspectDroppedFiles(cleaned)
        if (!infos || infos.length === 0) {
          window.toolbox.pet.showBubble('唔…没有识别到有效的本地文件呢~', 3600)
          if (heldFilesRef.current.length === 0 && engineRef.current?.getAnimation() === 'hold_file') {
            engineRef.current.setAnimation('idle', { loop: true })
          }
          return
        }

        heldFilesRef.current = infos
        engineRef.current?.setHeldFiles(infos)
        engineRef.current?.setAnimation('hold_file', { loop: true })
        engineRef.current?.setExpression('starry', 10)
        window.toolbox.pet.setHeldFiles(infos, { openChat: true, announce: true })
      } catch (err) {
        window.toolbox.pet.showBubble(
          `接收文件失败：${err instanceof Error ? err.message : String(err)}`,
          4200
        )
      }
    },
    []
  )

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
      onModelFallback: (reason) => {
        if (!alive) return
        window.toolbox.pet.showBubble(reason, 5200)
      },
      onAnimStateChange: (st) => {
        if (!alive) return
        window.toolbox.pet.syncRuntimeState({ animState: st })
      },
      onExpressionChange: (expr) => {
        if (!alive) return
        window.toolbox.pet.syncRuntimeState({ activeExpr: expr })
      }
    })
    engineRef.current = engine

    void (async () => {
      try {
        const snap = await window.toolbox.pet.getSnapshot()
        if (!alive) return
        setConfig(snap.config)
        setPetName(resolveActivePetIdentity(snap.config, snap.customModels).displayName)
        await engine.init({
          scale: snap.config.scale,
          shaderMode: snap.config.shaderMode,
          defaultDance: snap.config.defaultDance,
          headFollowsCursor: snap.config.headFollowsCursor,
          customModelYawDeg: snap.config.customModelYawDeg ?? 0,
          model: resolveModelDescriptor(snap)
        })
      } catch (err) {
        if (!alive) return
        setLoading(false)
        setLoadError(err instanceof Error ? err.message : String(err))
      }
    })()

    const onResize = () => engine.resize()
    window.addEventListener('resize', onResize)

    const offState = window.toolbox.pet.onStateChange((snap: PetSnapshot) => {
      setConfig(snap.config)
      setPetName(resolveActivePetIdentity(snap.config, snap.customModels).displayName)
      applySnapshotToEngine(snap)
    })

    const offHeld = window.toolbox.pet.onHeldFilesChange((ev) => {
      const files = ev.files || []
      heldFilesRef.current = files
      engine.setHeldFiles(files)
      if (files.length === 0 && engine.getAnimation() === 'hold_file') {
        engine.setAnimation('idle', { loop: true })
        engine.setExpression('smile', 2.4)
      } else if (files.length > 0 && engine.getAnimation() !== 'hold_file') {
        engine.setAnimation('hold_file', { loop: true })
      }
    })

    const offCursor = window.toolbox.pet.onCursor((c) => {
      if (!c.inside && !isDraggingRef.current) {
        lastIgnoreRef.current = true
      }
      engine.updateCursor(c.relX, c.relY, c.winW, c.winH)
    })

    const offCmd = window.toolbox.pet.onCommand((cmd) => {
      if (cmd.type === 'set-anim' && cmd.anim) {
        const opts =
          cmd.loop !== undefined || cmd.duration !== undefined
            ? { loop: cmd.loop, duration: cmd.duration }
            : undefined
        engine.setAnimation(cmd.anim, opts)
      } else if (cmd.type === 'set-dance' && cmd.dance) {
        void engine.loadDance(cmd.dance).then(() => {
          engine.setAnimation('dance', { loop: true })
          if (!cmd.silent) {
            window.toolbox.pet.showBubble(
              `切换舞蹈：${PET_DANCE_META[cmd.dance!]?.label || cmd.dance} 💃`,
              3500
            )
          }
        })
      } else if (cmd.type === 'set-expression') {
        if (cmd.expression) {
          const durationSec = cmd.durationMs ? cmd.durationMs / 1000 : 12
          engine.setExpression(cmd.expression, durationSec)
        } else {
          engine.setExpression(null)
        }
      } else if (cmd.type === 'trigger-reminder') {
        engine.setAnimation('wave', { loop: false, duration: 2.8 })
      } else if (cmd.type === 'drop-files' && cmd.filePaths && cmd.filePaths.length > 0) {
        void handleDroppedFilePaths(cmd.filePaths)
      }
    })

    return () => {
      alive = false
      window.removeEventListener('resize', onResize)
      offState()
      offHeld()
      offCursor()
      offCmd()
      if (clickTimerRef.current) clearTimeout(clickTimerRef.current)
      engine.dispose()
      engineRef.current = null
    }
  }, [applySnapshotToEngine, handleDroppedFilePaths])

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
        // Guard against missed mouseup outside the transparent window
        if ((e.buttons & 1) === 0) {
          pointerDownRef.current = false
          if (isDraggingRef.current) {
            isDraggingRef.current = false
            lastDragScreenRef.current = { x: Number.NaN, y: Number.NaN }
            window.toolbox.pet.endDrag()
          }
          return
        }
        const dx = e.clientX - pointerStartRef.current.x
        const dy = e.clientY - pointerStartRef.current.y
        if (!isDraggingRef.current && Math.hypot(dx, dy) > 5) {
          movedDuringPressRef.current = true
          if (!configRef.current?.lockedPosition) {
            isDraggingRef.current = true
            lastDragScreenRef.current = { x: e.screenX, y: e.screenY }
            window.toolbox.pet.startDrag()
          }
          return
        }
        if (isDraggingRef.current) {
          // Ignore Windows synthetic mousemove events fired when the window moves under a stationary cursor
          if (
            e.screenX === lastDragScreenRef.current.x &&
            e.screenY === lastDragScreenRef.current.y
          ) {
            return
          }
          lastDragScreenRef.current = { x: e.screenX, y: e.screenY }
          window.toolbox.pet.moveDrag()
        }
        return
      }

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
        lastDragScreenRef.current = { x: Number.NaN, y: Number.NaN }
        window.toolbox.pet.endDrag()
        return
      }

      // Left-click tap on Manbo (debounced against double-click)
      if (e.button === 0 && !movedDuringPressRef.current) {
        if (clickTimerRef.current) {
          clearTimeout(clickTimerRef.current)
          clickTimerRef.current = null
          // Double-click -> toggle independent AI chat window (pet NEVER moves!)
          window.toolbox.pet.toggleChat()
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
            window.toolbox.pet.setChatOpen(true, { focus: true })
          } else if (cur === 'sleep') {
            engine.setAnimation('wave', { loop: false, duration: 2.2 })
            window.toolbox.pet.showBubble('唔…醒来啦！主人找我有事吗？', 4200)
          } else if (cur !== 'dance' && cur !== 'thinking' && cur !== 'talking') {
            const reactions: PetAnimState[] = ['wave', 'victory', 'jump']
            const picked = reactions[Math.floor(Math.random() * reactions.length)]
            engine.setAnimation(picked, { loop: false, duration: 2.2 })
            const quotes = buildPatQuotes(petNameRef.current)
            const quote = quotes[Math.floor(Math.random() * quotes.length)]
            window.toolbox.pet.showBubble(quote, 4500)
          } else {
            const quotes = buildPatQuotes(petNameRef.current)
            const quote = quotes[Math.floor(Math.random() * quotes.length)]
            window.toolbox.pet.showBubble(quote, 4000)
          }
        }, 230)
      }
    }

    const onBlur = () => {
      if (isDraggingRef.current) {
        isDraggingRef.current = false
        pointerDownRef.current = false
        lastDragScreenRef.current = { x: Number.NaN, y: Number.NaN }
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
    }

    const onWindowDragOver = (e: DragEvent) => {
      e.preventDefault()
    }
    const onWindowDrop = (e: DragEvent) => {
      e.preventDefault()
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
    window.addEventListener('dragover', onWindowDragOver)
    window.addEventListener('drop', onWindowDrop)
    document.addEventListener('mouseleave', onMouseLeave)
    return () => {
      window.removeEventListener('mousemove', onMouseMove, true)
      window.removeEventListener('mouseup', onMouseUp, true)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('dragover', onWindowDragOver)
      window.removeEventListener('drop', onWindowDrop)
      document.removeEventListener('mouseleave', onMouseLeave)
    }
  }, [setIgnoreMouse])

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const hitPixel = engineRef.current?.hitTestCanvasPixel(e.clientX, e.clientY) ?? false
    if (!hitPixel) {
      window.toolbox.pet.closeContextMenu()
      return
    }
    if (e.button === 0) {
      window.toolbox.pet.closeContextMenu()
      pointerDownRef.current = true
      movedDuringPressRef.current = false
      pointerStartRef.current = { x: e.clientX, y: e.clientY, time: Date.now() }
    }
  }

  const handleCanvasContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault()
    const hitPixel = engineRef.current?.hitTestCanvasPixel(e.clientX, e.clientY) ?? false
    if (!hitPixel) {
      window.toolbox.pet.closeContextMenu()
      return
    }
    window.toolbox.pet.openContextMenu(e.screenX, e.screenY)
  }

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

  return (
    <div
      className="pet-stage"
      onDragEnter={handleStageDragEnter}
      onDragOver={handleStageDragOver}
      onDragLeave={handleStageDragLeave}
      onDrop={handleStageDrop}
    >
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

      {dragOverFile && (
        <div className="pet-drop-overlay">
          <div className="pet-drop-pill">🙌 松开鼠标，{petName}接着！</div>
        </div>
      )}

      {loading && (
        <div className="pet-loading-pill" data-pet-interactive="true">
          {petName}加载中...
        </div>
      )}

      {loadError && (
        <div className="pet-loading-pill" data-pet-interactive="true" style={{ color: '#fca5a5' }}>
          模型加载失败: {loadError}
        </div>
      )}
    </div>
  )
}
