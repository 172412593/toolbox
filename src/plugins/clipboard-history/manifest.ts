import type { PluginManifest } from '@shared/types'

const manifest: PluginManifest = {
  id: 'clipboard-history',
  name: '剪贴板历史',
  description:
    '200MB 内存热队列剪贴板历史：自动记录文本/代码/链接/截图与多文件引用（支持小文件内存快照恢复），内置流式 AI 快捷加工与曼波 MCP 联动',
  version: '1.0.0',
  category: 'utility',
  runtime: 'node',
  icon: 'ClipboardList',
  keywords: [
    'clipboard',
    'history',
    'paste',
    'copy',
    'image',
    'file',
    'ai',
    '剪贴板',
    '复制',
    '粘贴',
    '历史'
  ],
  actions: [
    {
      id: 'open-and-search',
      name: '快速搜索剪贴板历史',
      description: '打开剪贴板历史并立即聚焦搜索框，支持方向键与回车快速回填',
      mode: 'ui',
      focusWindow: true
    },
    {
      id: 'toggle-pause',
      name: '暂停 / 恢复剪贴板监听',
      description: '临时暂停或恢复后台剪贴板历史记录（不切窗口焦点）',
      mode: 'ui',
      focusWindow: false
    }
  ]
}

export default manifest
