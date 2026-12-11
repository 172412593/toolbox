import type { SystemHotkeyActionId } from '@shared/types'

const CODE_TO_ACCEL_KEY: Record<string, string> = {
  Space: 'Space',
  Enter: 'Return',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`'
}

const MODIFIER_CODES = new Set([
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'ShiftLeft',
  'ShiftRight',
  'MetaLeft',
  'MetaRight'
])

export function codeToAcceleratorKey(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3)
  if (/^Digit[0-9]$/.test(code)) return code.slice(5)
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code
  if (/^Numpad[0-9]$/.test(code)) return `num${code.slice(6)}`
  return CODE_TO_ACCEL_KEY[code] ?? null
}

/**
 * Converts a browser KeyboardEvent into an Electron Accelerator string.
 * Returns null if only modifiers are pressed or if a non-function key lacks modifiers.
 */
export function keyboardEventToAccelerator(e: KeyboardEvent): string | null {
  if (MODIFIER_CODES.has(e.code) || e.code === 'Escape') {
    return null
  }

  const key = codeToAcceleratorKey(e.code)
  if (!key) return null

  const isFunctionKey = /^F([1-9]|1[0-9]|2[0-4])$/.test(key)
  const mods: string[] = []
  if (e.ctrlKey) mods.push('CommandOrControl')
  if (e.altKey) mods.push('Alt')
  if (e.shiftKey) mods.push('Shift')
  if (e.metaKey) mods.push('Super')

  // Require at least one modifier for non-function keys so normal typing is never broken
  if (mods.length === 0 && !isFunctionKey) {
    return null
  }

  return [...mods, key].join('+')
}

export function normalizeAccelerator(accel: string): string {
  return accel
    .trim()
    .split('+')
    .map((part) => {
      const low = part.trim().toLowerCase()
      if (low === 'ctrl' || low === 'control' || low === 'cmdorctrl' || low === 'commandorcontrol') {
        return 'CommandOrControl'
      }
      if (low === 'alt' || low === 'option') return 'Alt'
      if (low === 'shift') return 'Shift'
      if (low === 'meta' || low === 'super' || low === 'win' || low === 'cmd' || low === 'command') {
        return 'Super'
      }
      return part.trim()
    })
    .filter(Boolean)
    .join('+')
}

export function formatAcceleratorParts(accel: string): string[] {
  if (!accel.trim()) return []
  return accel
    .trim()
    .split('+')
    .map((part) => {
      const p = part.trim()
      const low = p.toLowerCase()
      if (low === 'commandorcontrol' || low === 'cmdorctrl' || low === 'control') return 'Ctrl'
      if (low === 'super' || low === 'meta') return 'Win'
      if (low === 'return') return 'Enter'
      if (low === 'up') return '↑'
      if (low === 'down') return '↓'
      if (low === 'left') return '←'
      if (low === 'right') return '→'
      return p
    })
    .filter(Boolean)
}

export function matchesAcceleratorEvent(e: KeyboardEvent, accelerator: string): boolean {
  const pressed = keyboardEventToAccelerator(e)
  if (!pressed) return false
  return normalizeAccelerator(pressed).toLowerCase() === normalizeAccelerator(accelerator).toLowerCase()
}

export const SYSTEM_ACTION_META: Record<
  SystemHotkeyActionId,
  { name: string; description: string }
> = {
  'toggle-window': {
    name: '唤起 / 最小化 ToolBox 窗口',
    description: '在任意软件中一键弹出 ToolBox 主界面，已在前台时自动最小化'
  },
  'command-palette': {
    name: '唤起应用内命令面板',
    description: '置顶 ToolBox 并立即打开应用内命令面板 (Ctrl+K)'
  },
  'open-settings': {
    name: '打开应用设置与热键页',
    description: '置顶 ToolBox 并直接跳转到设置页面'
  },
  'global-launcher': {
    name: '全局快捷启动器 (Spotlight / Raycast)',
    description: '在任意软件上方弹出独立搜索浮窗：搜插件、剪贴板、统一数据、计算器与 @曼波'
  },
  'region-screenshot': {
    name: '跨多屏框选截屏与桌面贴图',
    description: '冻结各显示器高分画面框选截屏，支持复制、桌面置顶贴图、OCR 与交给曼波'
  },
  'selection-ask': {
    name: '划词快捷呼出 / 问曼波',
    description: '自动抓取当前任意应用内选中的文本并弹出快捷动作条或直达曼波'
  }
}
