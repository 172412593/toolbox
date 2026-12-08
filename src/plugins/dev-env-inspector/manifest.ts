import type { PluginManifest } from '@shared/types'

const manifest: PluginManifest = {
  id: 'dev-env-inspector',
  name: '本机端口与环境检查',
  description: '通过 Electron Node 主进程实时查看系统硬件、IPv4 网卡及本机监听端口占用情况',
  version: '1.0.0',
  category: 'system',
  runtime: 'node',
  icon: 'Network',
  keywords: ['port', 'netstat', 'pid', 'ip', 'system', 'env', 'node', '端口']
}

export default manifest
