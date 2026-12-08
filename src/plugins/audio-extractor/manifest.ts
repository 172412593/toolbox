import type { PluginManifest } from '@shared/types'

const manifest: PluginManifest = {
  id: 'audio-extractor',
  name: '音频提取与转换',
  description: '支持批量拖拽视频或音频文件、极速无损直出、多音轨选择、Whisper 16kHz 预设与响度标准化',
  version: '1.0.0',
  category: 'media',
  runtime: 'node',
  icon: 'AudioLines',
  keywords: ['audio', 'extract', 'mp3', 'wav', 'flac', 'm4a', 'whisper', '音频提取', '分离音轨']
}

export default manifest
