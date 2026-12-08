import type { PluginManifest } from '@shared/types'

const manifest: PluginManifest = {
  id: 'video-cover',
  name: '视频封面提取',
  description: '拖拽视频即可逐帧预览、生成时间轴缩略图、按比例裁剪并导出无损封面或复制图片',
  version: '1.0.0',
  category: 'media',
  runtime: 'node',
  icon: 'Clapperboard',
  keywords: ['video', 'cover', 'thumbnail', 'frame', 'ffmpeg', 'mp4', 'mkv', '视频', '封面', '截帧']
}

export default manifest
