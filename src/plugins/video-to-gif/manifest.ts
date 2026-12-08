import type { PluginManifest } from '@shared/types'

const manifest: PluginManifest = {
  id: 'video-to-gif',
  name: '视频转 GIF',
  description: '拖拽视频裁剪区间、采用双通道自适应调色板生成高清低体积 GIF，支持倍速与正倒放循环',
  version: '1.0.0',
  category: 'media',
  runtime: 'node',
  icon: 'Film',
  keywords: ['gif', 'video', 'convert', 'ffmpeg', 'boomerang', '视频转gif', '动图']
}

export default manifest
