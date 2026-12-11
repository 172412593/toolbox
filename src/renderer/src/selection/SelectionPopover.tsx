import { useEffect, useState } from 'react'
import { Braces, CheckSquare, Code2, FileText, Languages, Sparkles, Terminal, X } from 'lucide-react'
import type { SelectionContextState } from '@shared/types'

export function SelectionPopover() {
  const [state, setState] = useState<SelectionContextState | null>(null)

  useEffect(() => {
    document.documentElement.classList.add('dark', 'tb-transparent-window')
    void window.toolbox.selection.getState().then((s) => {
      if (s) setState(s)
    })
    const off = window.toolbox.selection.onStateChange((next) => setState(next))
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        window.toolbox.selection.hide()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      off()
      window.removeEventListener('keydown', onKeyDown)
      document.documentElement.classList.remove('tb-transparent-window')
    }
  }, [])

  const actions: {
    id: 'ask' | 'explain' | 'translate' | 'summarize' | 'json' | 'codec' | 'todo'
    label: string
    icon: React.ReactNode
  }[] = [
    { id: 'ask', label: '带入曼波对话', icon: <Sparkles className="h-3.5 w-3.5 text-amber-400" /> },
    { id: 'explain', label: '解释代码 / 排错', icon: <Terminal className="h-3.5 w-3.5 text-sky-400" /> },
    { id: 'translate', label: '中英自然互译', icon: <Languages className="h-3.5 w-3.5 text-emerald-400" /> },
    { id: 'summarize', label: '要点提炼总结', icon: <FileText className="h-3.5 w-3.5 text-violet-400" /> },
    { id: 'json', label: 'JSON 工作台', icon: <Braces className="h-3.5 w-3.5 text-amber-300" /> },
    { id: 'codec', label: '编解码工具箱', icon: <Code2 className="h-3.5 w-3.5 text-zinc-300" /> },
    { id: 'todo', label: '让曼波建待办', icon: <CheckSquare className="h-3.5 w-3.5 text-emerald-300" /> }
  ]

  return (
    <div className="flex h-screen w-screen p-2 select-none">
      <div className="flex w-full flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#121218]/96 text-zinc-100 shadow-2xl backdrop-blur-xl">
        <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-400">
            <Sparkles className="h-3.5 w-3.5" />
            <span>{state?.fromSelection ? '划词快捷动作' : '剪贴板快捷动作'}</span>
          </div>
          <button
            type="button"
            onClick={() => window.toolbox.selection.hide()}
            className="rounded p-0.5 text-zinc-400 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="border-b border-white/8 bg-black/25 px-3 py-1.5 font-mono text-[11px] text-zinc-300 line-clamp-2">
          {state?.text || '未检测到选中文本'}
        </div>

        <div className="grid grid-cols-2 gap-1.5 p-2">
          {actions.map((act) => (
            <button
              key={act.id}
              type="button"
              onClick={() => void window.toolbox.selection.runPreset(act.id)}
              className="flex items-center gap-2 rounded-lg border border-white/8 bg-white/5 px-2.5 py-1.5 text-left text-xs text-zinc-100 transition-colors hover:border-amber-400/45 hover:bg-amber-500/15 cursor-pointer"
            >
              {act.icon}
              <span className="truncate">{act.label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
