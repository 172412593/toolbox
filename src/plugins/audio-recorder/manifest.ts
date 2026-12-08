import type { PluginManifest } from '@shared/types'

const manifest: PluginManifest = {
  id: 'audio-recorder',
  name: '声音录制工作室',
  description: '支持麦克风、Windows 系统声音内录及双轨混音，带 60fps 实时频谱波形、响度标准化与多格式导出',
  version: '1.0.0',
  category: 'media',
  runtime: 'node',
  icon: 'Mic',
  keywords: ['audio', 'voice', 'mic', 'record', 'wav', 'mp3', 'flac', '录音', '声音录制', '内录']
}

export default manifest
