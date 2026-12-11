import { app, BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  PluginManifest,
  TransferDispatchResult,
  TransferPayload,
  TransferReceivedEvent,
  TransferTargetDescriptor
} from '@shared/types'
import { copyPlainTextAndRecord } from './clipboard-service'
import { scanExternalPlugins } from './external-plugins'
import { inspectDroppedFiles, setPetChatOpen, setPetHeldFiles } from './pet-service'
import { matchTransferTargets, parseToolboxUri, type ParsedToolboxUri } from './transfer-core'

export { matchTransferTargets, parseToolboxUri, type ParsedToolboxUri } from './transfer-core'

const BUILTIN_TARGETS: TransferTargetDescriptor[] = [
  {
    id: 'pet:manbo',
    label: '交给曼波（AI 分析 / 自主工具）',
    description: '打开曼波独立对话窗，直接分析文本或捧住文件自动调用工具',
    kind: 'pet',
    kinds: ['text', 'json', 'url', 'image', 'audio', 'video', 'file', 'files'],
    priority: 100
  },
  {
    id: 'builtin:json-studio',
    pluginId: 'json-studio',
    label: 'JSON 工作台',
    description: '格式化、校验、对比或转为 TypeScript 类型',
    kind: 'builtin-plugin',
    kinds: ['text', 'json'],
    priority: 72
  },
  {
    id: 'builtin:codec-kit',
    pluginId: 'codec-kit',
    label: '编解码工具箱',
    description: 'Base64 / URL / JWT / 时间戳 / 哈希编解码',
    kind: 'builtin-plugin',
    kinds: ['text', 'url'],
    priority: 68
  },
  {
    id: 'builtin:video-to-gif',
    pluginId: 'video-to-gif',
    label: '视频转 GIF',
    description: '将录屏或视频转为高质量动图',
    kind: 'builtin-plugin',
    kinds: ['video', 'file'],
    extensions: ['.mp4', '.mov', '.mkv', '.webm', '.avi', '.flv'],
    priority: 76
  },
  {
    id: 'builtin:audio-extractor',
    pluginId: 'audio-extractor',
    label: '音频提取',
    description: '从视频中无损或转码提取音轨',
    kind: 'builtin-plugin',
    kinds: ['video', 'audio', 'file'],
    extensions: ['.mp4', '.mov', '.mkv', '.webm', '.avi', '.mp3', '.wav', '.m4a', '.flac'],
    priority: 74
  },
  {
    id: 'builtin:video-cover',
    pluginId: 'video-cover',
    label: '视频封面截取',
    description: '逐帧抽取高清视频封面',
    kind: 'builtin-plugin',
    kinds: ['video', 'file'],
    extensions: ['.mp4', '.mov', '.mkv', '.webm', '.avi'],
    priority: 70
  },
  {
    id: 'builtin:clipboard',
    pluginId: 'clipboard-history',
    label: '复制到剪贴板',
    description: '写入系统剪贴板并记入剪贴板历史',
    kind: 'system',
    kinds: ['text', 'json', 'url'],
    priority: 40
  }
]

// Sensible default Send-To capabilities inferred for known marketplace plugins that predate `accepts`
const KNOWN_EXTERNAL_DEFAULTS: Record<
  string,
  Pick<TransferTargetDescriptor, 'kinds' | 'extensions' | 'priority'>
> = {
  'ext-image-ocr': {
    kinds: ['image', 'file'],
    extensions: ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.pdf'],
    priority: 92
  },
  'ext-rembg-matting': {
    kinds: ['image', 'file'],
    extensions: ['.png', '.jpg', '.jpeg', '.webp', '.bmp'],
    priority: 90
  },
  'ext-oss-zip-uploader': {
    kinds: ['image', 'audio', 'video', 'file', 'files'],
    priority: 86
  },
  'ext-file-transfer-hub': {
    kinds: ['image', 'audio', 'video', 'file', 'files'],
    priority: 82
  },
  'ext-virtual-mic': {
    kinds: ['audio', 'file'],
    extensions: ['.mp3', '.wav', '.m4a', '.flac', '.ogg', '.aac'],
    priority: 84
  },
  'ext-quick-vault': {
    kinds: ['text', 'json', 'url'],
    priority: 64
  },
  'ext-smart-todo': {
    kinds: ['text', 'url'],
    priority: 62
  }
}

interface TransferServiceHooks {
  getMainWindow: () => BrowserWindow | null
  onReceived: (event: TransferReceivedEvent) => void
  onOpenPlugin: (pluginId: string) => void
  onOpenSettings: (tab?: string) => void
  onOpenLauncher?: (query?: string) => void
  onStartScreenshot?: () => void
  onAskManboText?: (text: string) => void
}

let hooks: TransferServiceHooks | null = null

export function initTransferService(nextHooks: TransferServiceHooks): void {
  hooks = nextHooks
}

function buildExternalTargets(plugins: PluginManifest[]): TransferTargetDescriptor[] {
  const out: TransferTargetDescriptor[] = []
  for (const p of plugins) {
    if (Array.isArray(p.accepts) && p.accepts.length > 0) {
      for (const spec of p.accepts) {
        out.push({
          id: `ext:${p.id}:${spec.id}`,
          pluginId: p.id,
          actionId: spec.actionId,
          label: spec.label || p.name,
          description: spec.description || p.description,
          kind: 'external-plugin',
          kinds: spec.kinds,
          extensions: spec.extensions,
          priority: 80
        })
      }
      continue
    }
    const inferred = KNOWN_EXTERNAL_DEFAULTS[p.id]
    if (inferred) {
      out.push({
        id: `ext:${p.id}:default`,
        pluginId: p.id,
        label: p.name,
        description: p.description,
        kind: 'external-plugin',
        kinds: inferred.kinds,
        extensions: inferred.extensions,
        priority: inferred.priority
      })
    }
  }
  return out
}

export async function listTransferTargets(
  payload?: TransferPayload
): Promise<TransferTargetDescriptor[]> {
  const extSnap = await scanExternalPlugins()
  const all = [...BUILTIN_TARGETS, ...buildExternalTargets(extSnap.plugins || [])]
  if (!payload) return all
  return matchTransferTargets(payload, all)
}

function materializeImageDataUrlIfNeeded(payload: TransferPayload): TransferPayload {
  if (payload.filePaths && payload.filePaths.length > 0) return payload
  if (payload.imageDataUrl && payload.imageDataUrl.startsWith('data:image/')) {
    const match = payload.imageDataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/)
    if (match) {
      const ext = match[1] === 'jpeg' ? 'jpg' : match[1]
      const dir = path.join(os.tmpdir(), 'toolbox-transfer')
      mkdirSync(dir, { recursive: true })
      const filePath = path.join(dir, `transfer_${Date.now()}.${ext}`)
      writeFileSync(filePath, Buffer.from(match[2], 'base64'))
      return {
        ...payload,
        filePaths: [filePath]
      }
    }
  }
  return payload
}

function bringMainToFront(): void {
  const win = hooks?.getMainWindow()
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) win.show()
  win.focus()
}

export async function dispatchTransfer(
  targetId: string,
  rawPayload: TransferPayload
): Promise<TransferDispatchResult> {
  const targets = await listTransferTargets()
  const target = targets.find((t) => t.id === targetId || t.pluginId === targetId)
  if (!target) {
    return { ok: false, error: `找不到数据流转目标: ${targetId}` }
  }

  const payload = materializeImageDataUrlIfNeeded(rawPayload)

  if (target.id === 'pet:manbo') {
    if (payload.filePaths && payload.filePaths.length > 0) {
      const infos = inspectDroppedFiles(payload.filePaths)
      if (infos.length > 0) {
        setPetHeldFiles(infos, { openChat: true, announce: true })
        return { ok: true, targetId: target.id, label: target.label }
      }
    }
    setPetChatOpen(true, { focus: true })
    if (payload.text) {
      hooks?.onAskManboText?.(payload.text)
    }
    return { ok: true, targetId: target.id, label: target.label }
  }

  if (target.id === 'builtin:clipboard') {
    if (payload.text) {
      await copyPlainTextAndRecord(payload.text)
      return { ok: true, targetId: target.id, label: target.label }
    }
    return { ok: false, error: '没有可写入剪贴板的文本内容' }
  }

  if (target.pluginId) {
    bringMainToFront()
    hooks?.onReceived({
      targetId: target.id,
      pluginId: target.pluginId,
      actionId: target.actionId,
      payload,
      receivedAt: Date.now()
    })
    return { ok: true, targetId: target.id, label: target.label }
  }

  return { ok: false, error: '不支持的目标类型' }
}

export async function handleToolboxDeepLink(rawUrl: string): Promise<boolean> {
  const parsed = parseToolboxUri(rawUrl)
  if (parsed.kind === 'unknown') return false

  if (parsed.kind === 'open') {
    bringMainToFront()
    hooks?.onOpenPlugin(parsed.pluginId)
    return true
  }
  if (parsed.kind === 'settings') {
    bringMainToFront()
    hooks?.onOpenSettings(parsed.tab)
    return true
  }
  if (parsed.kind === 'ask') {
    setPetChatOpen(true, { focus: true })
    hooks?.onAskManboText?.(parsed.prompt)
    return true
  }
  if (parsed.kind === 'send') {
    const res = await dispatchTransfer(parsed.targetId, parsed.payload)
    return res.ok
  }
  if (parsed.kind === 'launcher') {
    hooks?.onOpenLauncher?.(parsed.query)
    return true
  }
  if (parsed.kind === 'screenshot') {
    hooks?.onStartScreenshot?.()
    return true
  }
  return false
}

export function registerToolboxUriProtocol(): void {
  try {
    if (process.defaultApp && process.argv.length >= 2) {
      app.setAsDefaultProtocolClient('toolbox', process.execPath, [path.resolve(process.argv[1])])
    } else {
      app.setAsDefaultProtocolClient('toolbox')
    }
  } catch {
    // Ignore on restricted environments
  }
}
