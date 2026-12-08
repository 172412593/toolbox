import type { PluginManifest } from '@shared/types'

const manifest: PluginManifest = {
  id: 'json-studio',
  name: 'JSON 工坊',
  description: '格式化、压缩、按键排序、实时校验，并支持一键生成 TypeScript 类型定义',
  version: '1.0.0',
  category: 'developer',
  runtime: 'web',
  icon: 'Braces',
  keywords: ['json', 'format', 'minify', 'typescript', 'type', 'formatter']
}

export default manifest
