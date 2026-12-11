import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, CloudUpload, Copy, Download, Pin, ScanText, Scissors, Sparkles, X } from 'lucide-react'
import type { ScreenshotDisplayCapture, TransferTargetDescriptor } from '@shared/types'

interface SelectionBox {
  x: number
  y: number
  w: number
  h: number
}

function rgbToHex(r: number, g: number, b: number): string {
  const hex = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0')
  return `#${hex(r)}${hex(g)}${hex(b)}`.toUpperCase()
}

export function ScreenshotOverlay() {
  const bgCanvasRef = useRef<HTMLCanvasElement>(null)
  const magCanvasRef = useRef<HTMLCanvasElement>(null)
  const sourceImgRef = useRef<HTMLImageElement | null>(null)

  const [capture, setCapture] = useState<ScreenshotDisplayCapture | null>(null)
  const [cursor, setCursor] = useState({ x: 0, y: 0, visible: false })
  const [colorHex, setColorHex] = useState('#000000')
  const [box, setBox] = useState<SelectionBox | null>(null)
  const [dragging, setDragging] = useState(false)
  const dragStartRef = useRef({ x: 0, y: 0 })
  const [imageTargets, setImageTargets] = useState<TransferTargetDescriptor[]>([])

  const displayId = useMemo(() => {
    const rawHash = window.location.hash
    const qIdx = rawHash.indexOf('?')
    const params = new URLSearchParams(qIdx >= 0 ? rawHash.slice(qIdx + 1) : '')
    return params.get('displayId') || ''
  }, [])

  useEffect(() => {
    let alive = true
    void window.toolbox.screenshot.getCapture(displayId).then((cap) => {
      if (!alive || !cap) return
      setCapture(cap)
      const img = new Image()
      img.onload = () => {
        if (!alive) return
        sourceImgRef.current = img
        const canvas = bgCanvasRef.current
        if (canvas) {
          canvas.width = img.naturalWidth
          canvas.height = img.naturalHeight
          const ctx = canvas.getContext('2d')
          ctx?.drawImage(img, 0, 0)
        }
      }
      img.src = cap.dataUrl
    })

    void window.toolbox.transfer
      .listTargets({ kind: 'image', filePaths: ['shot.png'] })
      .then((list) => {
        if (alive) setImageTargets(list || [])
      })

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        window.toolbox.screenshot.cancel()
      } else if ((e.key === 'c' || e.key === 'C') && !box) {
        e.preventDefault()
        void window.toolbox.screenshot.complete({ action: 'copy-color', colorHex })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      alive = false
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [displayId, box, colorHex])

  // Update crosshair pixel magnifier
  useEffect(() => {
    if (!cursor.visible || !bgCanvasRef.current || !magCanvasRef.current || !capture) return
    const srcCanvas = bgCanvasRef.current
    const mag = magCanvasRef.current
    const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true })
    const magCtx = mag.getContext('2d')
    if (!srcCtx || !magCtx) return

    const scaleX = srcCanvas.width / Math.max(1, window.innerWidth)
    const scaleY = srcCanvas.height / Math.max(1, window.innerHeight)
    const px = Math.floor(cursor.x * scaleX)
    const py = Math.floor(cursor.y * scaleY)

    const sampleR = 7
    const sampleSize = sampleR * 2 + 1
    magCtx.imageSmoothingEnabled = false
    magCtx.clearRect(0, 0, mag.width, mag.height)
    magCtx.drawImage(
      srcCanvas,
      Math.max(0, px - sampleR),
      Math.max(0, py - sampleR),
      sampleSize,
      sampleSize,
      0,
      0,
      mag.width,
      mag.height
    )
    try {
      const pixel = srcCtx.getImageData(
        Math.max(0, Math.min(srcCanvas.width - 1, px)),
        Math.max(0, Math.min(srcCanvas.height - 1, py)),
        1,
        1
      ).data
      setColorHex(rgbToHex(pixel[0], pixel[1], pixel[2]))
    } catch {
      // Ignore out-of-bounds read
    }
  }, [cursor, capture])

  const cropSelectionDataUrl = (): string | null => {
    if (!box || box.w < 4 || box.h < 4 || !bgCanvasRef.current) return null
    const src = bgCanvasRef.current
    const scaleX = src.width / Math.max(1, window.innerWidth)
    const scaleY = src.height / Math.max(1, window.innerHeight)
    const sx = Math.max(0, Math.round(box.x * scaleX))
    const sy = Math.max(0, Math.round(box.y * scaleY))
    const sw = Math.max(1, Math.min(src.width - sx, Math.round(box.w * scaleX)))
    const sh = Math.max(1, Math.min(src.height - sy, Math.round(box.h * scaleY)))

    const out = document.createElement('canvas')
    out.width = sw
    out.height = sh
    const ctx = out.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(src, sx, sy, sw, sh, 0, 0, sw, sh)
    return out.toDataURL('image/png')
  }

  const runAction = async (
    action: 'copy' | 'save' | 'pin' | 'send-to',
    targetId?: string
  ) => {
    const dataUrl = cropSelectionDataUrl()
    if (!dataUrl || !box || !capture) return
    await window.toolbox.screenshot.complete({
      action,
      targetId,
      dataUrl,
      regionScreenBounds: {
        x: Math.round(capture.bounds.x + box.x),
        y: Math.round(capture.bounds.y + box.y),
        width: Math.round(box.w),
        height: Math.round(box.h)
      }
    })
  }

  const hasTarget = (id: string) => imageTargets.some((t) => t.id === id)

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button === 2) {
      e.preventDefault()
      if (box) setBox(null)
      else window.toolbox.screenshot.cancel()
      return
    }
    if (e.button !== 0) return
    if ((e.target as HTMLElement).closest('[data-shot-toolbar="true"]')) return
    dragStartRef.current = { x: e.clientX, y: e.clientY }
    setDragging(true)
    setBox({ x: e.clientX, y: e.clientY, w: 0, h: 0 })
  }

  const handleMouseMove = (e: React.MouseEvent) => {
    setCursor({ x: e.clientX, y: e.clientY, visible: true })
    if (!dragging) return
    const x1 = dragStartRef.current.x
    const y1 = dragStartRef.current.y
    const x = Math.min(x1, e.clientX)
    const y = Math.min(y1, e.clientY)
    const w = Math.abs(e.clientX - x1)
    const h = Math.abs(e.clientY - y1)
    setBox({ x, y, w, h })
  }

  const handleMouseUp = () => {
    if (!dragging) return
    setDragging(false)
    if (box && (box.w < 6 || box.h < 6)) {
      setBox(null)
    }
  }

  const toolbarTop = box
    ? box.y + box.h + 48 <= window.innerHeight
      ? box.y + box.h + 8
      : Math.max(8, box.y - 44)
    : 8
  const toolbarLeft = box
    ? Math.max(8, Math.min(window.innerWidth - 460, box.x + box.w - 440))
    : 8

  return (
    <div
      className="fixed inset-0 overflow-hidden select-none"
      style={{ cursor: 'crosshair' }}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onContextMenu={(e) => e.preventDefault()}
      onDoubleClick={() => {
        if (box && box.w >= 6 && box.h >= 6) void runAction('copy')
      }}
    >
      {/* Frozen Full-DPI Background Frame */}
      <canvas ref={bgCanvasRef} className="h-full w-full block" />

      {/* Dimmed Mask with Crisp Cutout */}
      {!box || box.w < 2 || box.h < 2 ? (
        <div className="pointer-events-none fixed inset-0 bg-black/42" />
      ) : (
        <>
          <div
            className="pointer-events-none fixed bg-black/48"
            style={{ left: 0, top: 0, right: 0, height: box.y }}
          />
          <div
            className="pointer-events-none fixed bg-black/48"
            style={{ left: 0, top: box.y + box.h, right: 0, bottom: 0 }}
          />
          <div
            className="pointer-events-none fixed bg-black/48"
            style={{ left: 0, top: box.y, width: box.x, height: box.h }}
          />
          <div
            className="pointer-events-none fixed bg-black/48"
            style={{ left: box.x + box.w, top: box.y, right: 0, height: box.h }}
          />

          {/* Selection Border + Size Badge */}
          <div
            className="pointer-events-none fixed border-2 border-amber-400 shadow-[0_0_0_1px_rgba(0,0,0,0.6)]"
            style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
          >
            <div className="absolute -top-6 left-0 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[11px] text-amber-300 whitespace-nowrap">
              {Math.round(box.w)} × {Math.round(box.h)}
            </div>
          </div>
        </>
      )}

      {/* Crosshair Magnifier & Color Picker (shown before or while dragging) */}
      {cursor.visible && (!box || dragging) && (
        <div
          className="pointer-events-none fixed z-30 overflow-hidden rounded-xl border border-white/25 bg-[#121218]/92 shadow-2xl"
          style={{
            left: cursor.x + 18 + 132 > window.innerWidth ? cursor.x - 148 : cursor.x + 18,
            top: cursor.y + 18 + 148 > window.innerHeight ? cursor.y - 160 : cursor.y + 18,
            width: 132
          }}
        >
          <div className="relative h-[96px] w-[132px] bg-black">
            <canvas ref={magCanvasRef} width={132} height={96} className="block h-full w-full" />
            <div className="absolute inset-x-0 top-1/2 h-[1px] bg-amber-400/70" />
            <div className="absolute inset-y-0 left-1/2 w-[1px] bg-amber-400/70" />
          </div>
          <div className="flex items-center justify-between px-2 py-1 font-mono text-[10px] text-zinc-200">
            <span className="flex items-center gap-1">
              <span
                className="inline-block h-2.5 w-2.5 rounded-sm border border-white/30"
                style={{ backgroundColor: colorHex }}
              />
              {colorHex}
            </span>
            <span className="text-zinc-400">按 C 取色</span>
          </div>
        </div>
      )}

      {/* Floating Action Toolbar */}
      {box && !dragging && box.w >= 6 && box.h >= 6 && (
        <div
          data-shot-toolbar="true"
          className="fixed z-40 flex items-center gap-1 rounded-xl border border-white/15 bg-[#121218]/95 px-2 py-1.5 text-xs text-zinc-100 shadow-2xl backdrop-blur-xl"
          style={{ left: toolbarLeft, top: toolbarTop }}
        >
          <button
            type="button"
            onClick={() => void runAction('pin')}
            className="flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-white/10 cursor-pointer"
            title="钉在桌面最前（类似 Snipaste 贴图）"
          >
            <Pin className="h-3.5 w-3.5 text-amber-400" />
            <span>贴图</span>
          </button>
          <button
            type="button"
            onClick={() => void runAction('send-to', 'pet:manbo')}
            className="flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-white/10 cursor-pointer"
            title="发送给曼波多模态识别或调工具处理"
          >
            <Sparkles className="h-3.5 w-3.5 text-amber-400" />
            <span>问曼波</span>
          </button>
          {hasTarget('ext:ext-image-ocr:default') && (
            <button
              type="button"
              onClick={() => void runAction('send-to', 'ext:ext-image-ocr:default')}
              className="flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-white/10 cursor-pointer"
              title="发送到图片 OCR 识别文字"
            >
              <ScanText className="h-3.5 w-3.5 text-sky-400" />
              <span>OCR</span>
            </button>
          )}
          {hasTarget('ext:ext-rembg-matting:default') && (
            <button
              type="button"
              onClick={() => void runAction('send-to', 'ext:ext-rembg-matting:default')}
              className="flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-white/10 cursor-pointer"
              title="发送到智能抠图"
            >
              <Scissors className="h-3.5 w-3.5 text-emerald-400" />
              <span>抠图</span>
            </button>
          )}
          {hasTarget('ext:ext-oss-zip-uploader:default') && (
            <button
              type="button"
              onClick={() => void runAction('send-to', 'ext:ext-oss-zip-uploader:default')}
              className="flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-white/10 cursor-pointer"
              title="发送到阿里云 OSS 上传"
            >
              <CloudUpload className="h-3.5 w-3.5 text-violet-400" />
              <span>OSS</span>
            </button>
          )}
          <div className="mx-0.5 h-4 w-[1px] bg-white/15" />
          <button
            type="button"
            onClick={() => void runAction('save')}
            className="rounded-lg p-1.5 hover:bg-white/10 cursor-pointer"
            title="保存 PNG 文件"
          >
            <Download className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void runAction('copy')}
            className="flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1 font-medium text-zinc-950 hover:bg-amber-400 cursor-pointer"
            title="复制到剪贴板（也可双击选区）"
          >
            <Check className="h-3.5 w-3.5" />
            <span>复制</span>
          </button>
          <button
            type="button"
            onClick={() => window.toolbox.screenshot.cancel()}
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white cursor-pointer"
            title="取消 (Esc)"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Subtle top hint pill */}
      {!box && (
        <div className="pointer-events-none fixed left-1/2 top-4 -translate-x-1/2 rounded-full border border-white/15 bg-black/75 px-4 py-1 text-xs text-zinc-200 backdrop-blur">
          拖拽框选截图 · <Copy className="mx-0.5 inline h-3 w-3" /> 按 C 复制色值 · Esc 退出
        </div>
      )}
    </div>
  )
}
