import { useEffect, useMemo, useState } from 'react'
import { Copy, Eye, Sparkles, X } from 'lucide-react'
import type { PinWindowData } from '@shared/types'

export function PinImageWindow() {
  const [pin, setPin] = useState<PinWindowData | null>(null)
  const [scale, setScale] = useState(1)
  const [opacity, setOpacity] = useState(1)
  const [copied, setCopied] = useState(false)

  const pinId = useMemo(() => {
    const rawHash = window.location.hash
    const qIdx = rawHash.indexOf('?')
    const params = new URLSearchParams(qIdx >= 0 ? rawHash.slice(qIdx + 1) : '')
    return params.get('id') || ''
  }, [])

  useEffect(() => {
    document.documentElement.classList.add('dark', 'tb-transparent-window')
    void window.toolbox.screenshot.getPinData(pinId).then((data) => {
      if (data) setPin(data)
    })
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        window.toolbox.screenshot.closePin(pinId)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.documentElement.classList.remove('tb-transparent-window')
    }
  }, [pinId])

  const handleWheel = (e: React.WheelEvent) => {
    if (!pin) return
    e.preventDefault()
    const nextScale = Math.max(0.35, Math.min(3.0, Math.round((scale + (e.deltaY < 0 ? 0.1 : -0.1)) * 100) / 100))
    setScale(nextScale)
    const pad = 12
    window.toolbox.screenshot.resizePin(
      pinId,
      Math.round(pin.naturalWidth * nextScale) + pad * 2,
      Math.round(pin.naturalHeight * nextScale) + pad * 2
    )
  }

  if (!pin) return null

  return (
    <div
      className="group relative flex h-screen w-screen items-center justify-center p-3 select-none"
      style={{ opacity }}
      onWheel={handleWheel}
      onDoubleClick={() => window.toolbox.screenshot.closePin(pinId)}
    >
      <div
        className="relative h-full w-full overflow-hidden rounded-lg border border-amber-400/50 bg-black/20 shadow-[0_10px_28px_rgba(0,0,0,0.55)]"
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      >
        <img src={pin.dataUrl} alt="Pinned" className="h-full w-full object-contain block" draggable={false} />

        {/* Hover Mini Controls */}
        <div
          className="absolute right-1.5 top-1.5 flex items-center gap-1 rounded-lg border border-white/15 bg-black/80 px-1.5 py-1 opacity-0 transition-opacity group-hover:opacity-100"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          <span className="px-1 font-mono text-[10px] text-zinc-300">{Math.round(scale * 100)}%</span>
          <button
            type="button"
            onClick={() => setOpacity((o) => (o > 0.7 ? 0.55 : 1))}
            className="rounded p-1 text-zinc-200 hover:bg-white/15 cursor-pointer"
            title="切换半透明对比模式"
          >
            <Eye className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={async () => {
              await window.toolbox.app.copyImageDataUrl(pin.dataUrl)
              setCopied(true)
              setTimeout(() => setCopied(false), 1200)
            }}
            className="rounded p-1 text-zinc-200 hover:bg-white/15 cursor-pointer"
            title={copied ? '已复制！' : '复制图片'}
          >
            <Copy className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() =>
              void window.toolbox.transfer.dispatch('pet:manbo', {
                kind: 'image',
                imageDataUrl: pin.dataUrl
              })
            }
            className="rounded p-1 text-amber-400 hover:bg-white/15 cursor-pointer"
            title="发给曼波分析"
          >
            <Sparkles className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => window.toolbox.screenshot.closePin(pinId)}
            className="rounded p-1 text-rose-400 hover:bg-white/15 cursor-pointer"
            title="关闭贴图 (Esc / 双击)"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      </div>
    </div>
  )
}
