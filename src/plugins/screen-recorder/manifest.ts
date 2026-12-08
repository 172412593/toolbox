import type { PluginManifest } from '@shared/types'

const manifest: PluginManifest = {
  id: 'screen-recorder',
  name: '屏幕录制',
  description: '可视化选择屏幕或窗口、支持系统声音内录与麦克风实时混音，录完一键导出 MP4 / WebM / GIF',
  version: '1.0.0',
  category: 'media',
  runtime: 'node',
  icon: 'Monitor',
  keywords: ['screen', 'record', 'capture', 'mp4', 'webm', 'gif', '录屏', '屏幕录制', '内录'],
  actions: [
    {
      id: 'toggle-recording',
      name: '开始 / 停止录屏',
      description: '空闲时自动选择主屏幕开始录屏，录制中则立即停止并保存片段',
      mode: 'ui',
      focusWindow: true
    },
    {
      id: 'toggle-pause',
      name: '暂停 / 继续录屏',
      description: '在录屏过程中无感暂停或恢复录制（不打断当前窗口）',
      mode: 'ui',
      focusWindow: false
    }
  ]
}

export default manifest
