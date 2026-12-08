import type { PluginManifest } from '@shared/types'

const manifest: PluginManifest = {
  id: 'audio-recorder',
  name: '声音录制工作室',
  description: '支持麦克风、Windows 系统声音内录及双轨混音，带 60fps 实时频谱波形、响度标准化与多格式导出',
  version: '1.0.0',
  category: 'media',
  runtime: 'node',
  icon: 'Mic',
  keywords: ['audio', 'voice', 'mic', 'record', 'wav', 'mp3', 'flac', '录音', '声音录制', '内录'],
  actions: [
    {
      id: 'toggle-recording',
      name: '开始 / 停止录音',
      description: '空闲时立即开始录音，录音中则停止并保存片段',
      mode: 'ui',
      focusWindow: true
    },
    {
      id: 'toggle-pause',
      name: '暂停 / 继续录音',
      description: '在录音过程中无感暂停或恢复（不切窗口焦点）',
      mode: 'ui',
      focusWindow: false
    }
  ]
}

export default manifest
