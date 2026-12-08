import type { PluginManifest } from '@shared/types'

const manifest: PluginManifest = {
  id: 'python-lab',
  name: 'Python 实验室 (uv)',
  description: '直接编辑并运行 Python 脚本，支持 uv 单文件内联依赖 (PEP 723)、JSON 传参与实时流式日志',
  version: '1.0.0',
  category: 'python',
  runtime: 'python',
  icon: 'Terminal',
  keywords: ['python', 'uv', 'script', 'runner', 'pep723', 'playground']
}

export default manifest
