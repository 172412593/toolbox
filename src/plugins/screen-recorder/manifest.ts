import type { PluginManifest } from '@shared/types'

const manifest: PluginManifest = {
  id: 'screen-recorder',
  name: '屏幕录制',
  description: '可视化选择屏幕或窗口、支持系统声音内录与麦克风实时混音，录完一键导出 MP4 / WebM / GIF',
  version: '1.0.0',
  category: 'media',
  runtime: 'node',
  icon: 'Monitor',
  keywords: ['screen', 'record', 'capture', 'mp4', 'webm', 'gif', '录屏', '屏幕录制', '内录']
}

export default manifest
