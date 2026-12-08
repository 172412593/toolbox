import type { PluginManifest } from '@shared/types'

const manifest: PluginManifest = {
  id: 'codec-kit',
  name: '编解码与 JWT 工具箱',
  description: 'UTF-8 Base64、URL 编解码、JWT 载荷解析、时间戳互转与批量 UUID 生成',
  version: '1.0.0',
  category: 'text',
  runtime: 'web',
  icon: 'KeyRound',
  keywords: ['base64', 'url', 'jwt', 'timestamp', 'uuid', 'decode', 'encode']
}

export default manifest
