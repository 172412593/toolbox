import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, FolderOpen, RefreshCw, Sparkles } from 'lucide-react'
import type { FilePickOptions, PluginManifest } from '@shared/types'
import type { PluginActionTrigger } from '../lib/plugin-registry'
import { Button } from './ui'

interface CustomUiPluginHostProps {
  manifest: PluginManifest
  actionTrigger?: PluginActionTrigger | null
}

interface BridgeRequestMessage {
  __tb: true
  type: 'ready' | 'request'
  reqId?: string
  method?: string
  args?: Record<string, unknown>
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

function stripDataUrlPrefix(raw: string): string {
  const idx = raw.indexOf(';base64,')
  return idx !== -1 ? raw.slice(idx + ';base64,'.length) : raw
}

function getCurrentHostTheme(): 'dark' | 'light' {
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light'
}

export function CustomUiPluginHost({ manifest, actionTrigger }: CustomUiPluginHostProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const activeRunIdsRef = useRef<Set<string>>(new Set())
  const iframeReadyRef = useRef(false)
  const pendingActionRef = useRef<string | null>(null)
  const lastActionSeqRef = useRef(0)
  const [reloadKey, setReloadKey] = useState(0)
  const [exportTip, setExportTip] = useState<string | null>(null)

  useEffect(() => {
    iframeReadyRef.current = false
  }, [manifest.id, reloadKey])

  useEffect(() => {
    if (!actionTrigger || actionTrigger.seq === lastActionSeqRef.current) return
    lastActionSeqRef.current = actionTrigger.seq
    if (iframeReadyRef.current && iframeRef.current?.contentWindow) {
      iframeRef.current.contentWindow.postMessage(
        { __tb: true, type: 'action', actionId: actionTrigger.actionId, payload: {} },
        '*'
      )
    } else {
      pendingActionRef.current = actionTrigger.actionId
    }
  }, [actionTrigger])

  const entryUrl = useMemo(() => {
    const cleanEntry = (manifest.entry || 'index.html')
      .replace(/\\/g, '/')
      .replace(/^\.\//, '')
      .replace(/^\/+/, '')
    const isHostnameSafe = /^[a-z0-9-]+$/i.test(manifest.id)
    if (isHostnameSafe) {
      return `toolbox-plugin://${manifest.id.toLowerCase()}/${cleanEntry}?v=${reloadKey}`
    }
    return `toolbox-plugin://local/${encodeURIComponent(manifest.id)}/${cleanEntry}?v=${reloadKey}`
  }, [manifest.id, manifest.entry, reloadKey])

  // Forward streaming script logs back into the custom UI iframe
  useEffect(() => {
    const off = window.toolbox.python.onStream((event) => {
      if (!activeRunIdsRef.current.has(event.runId)) return
      iframeRef.current?.contentWindow?.postMessage(
        { __tb: true, type: 'stream', event },
        '*'
      )
    })
    return off
  }, [])

  // Cancel any in-flight backend script when plugin unmounts or switches
  useEffect(() => {
    const activeSet = activeRunIdsRef.current
    return () => {
      for (const runId of activeSet) {
        void window.toolbox.python.cancel(runId)
      }
      activeSet.clear()
    }
  }, [manifest.id])

  // Keep iframe theme synchronized with host dark/light class
  useEffect(() => {
    const pushTheme = () => {
      iframeRef.current?.contentWindow?.postMessage(
        { __tb: true, type: 'theme', theme: getCurrentHostTheme() },
        '*'
      )
    }

    const observer = new MutationObserver(pushTheme)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class']
    })

    return () => observer.disconnect()
  }, [])

  // Handle window.toolboxPlugin RPC calls from iframe
  useEffect(() => {
    const postToIframe = (payload: Record<string, unknown>) => {
      iframeRef.current?.contentWindow?.postMessage({ __tb: true, ...payload }, '*')
    }

    const handleMethod = async (
      method: string,
      args: Record<string, unknown> = {}
    ): Promise<unknown> => {
      switch (method) {
        case 'runScript': {
          const runId = `cui_${manifest.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
          const options = (args.options ?? {}) as { engine?: 'auto' | 'uv' | 'python' }
          const input = (args.input ?? {}) as Record<string, unknown>
          activeRunIdsRef.current.add(runId)
          try {
            return await window.toolbox.plugins.runExternal({
              pluginId: manifest.id,
              runId,
              input,
              engine: options.engine ?? 'auto'
            })
          } finally {
            activeRunIdsRef.current.delete(runId)
          }
        }
        case 'cancelRun': {
          const ids = Array.from(activeRunIdsRef.current)
          await Promise.all(ids.map((id) => window.toolbox.python.cancel(id)))
          return ids.length > 0
        }
        case 'pickPath': {
          return await window.toolbox.app.pickPath(args as FilePickOptions)
        }
        case 'readTextFile': {
          return await window.toolbox.app.readTextFile(String(args.filePath ?? ''))
        }
        case 'saveFile': {
          let dataBase64 = ''
          if (typeof args.dataBase64 === 'string') {
            dataBase64 = stripDataUrlPrefix(args.dataBase64)
          } else if (typeof args.dataUrl === 'string') {
            dataBase64 = stripDataUrlPrefix(args.dataUrl)
          } else if (args.text !== undefined) {
            dataBase64 = utf8ToBase64(String(args.text))
          } else {
            throw new Error('saveFile 需要提供 dataBase64、dataUrl 或 text 参数')
          }

          return await window.toolbox.app.saveBinaryFile({
            dataBase64,
            defaultName: String(args.defaultName ?? 'output.txt'),
            defaultDir: typeof args.defaultDir === 'string' ? args.defaultDir : undefined,
            silent: Boolean(args.silent),
            filters: Array.isArray(args.filters)
              ? (args.filters as { name: string; extensions: string[] }[])
              : undefined
          })
        }
        case 'copyText': {
          await window.toolbox.app.copyText(String(args.text ?? ''))
          return true
        }
        case 'copyImage': {
          return await window.toolbox.app.copyImageDataUrl(String(args.dataUrl ?? ''))
        }
        case 'readClipboardImage': {
          return await window.toolbox.app.readClipboardImage()
        }
        case 'openPath': {
          return await window.toolbox.app.openPath(String(args.targetPath ?? ''))
        }
        case 'showInFolder': {
          await window.toolbox.app.showInFolder(String(args.targetPath ?? ''))
          return true
        }
        default:
          throw new Error(`未知的 toolboxPlugin 方法: ${method}`)
      }
    }

    const onMessage = (ev: MessageEvent) => {
      if (!iframeRef.current || ev.source !== iframeRef.current.contentWindow) return
      const data = ev.data as BridgeRequestMessage | null
      if (!data || typeof data !== 'object' || data.__tb !== true) return

      if (data.type === 'ready') {
        iframeReadyRef.current = true
        postToIframe({ type: 'theme', theme: getCurrentHostTheme() })
        if (pendingActionRef.current) {
          const queuedActionId = pendingActionRef.current
          pendingActionRef.current = null
          postToIframe({ type: 'action', actionId: queuedActionId, payload: {} })
        }
        return
      }

      if (data.type === 'request' && data.reqId && data.method) {
        const reqId = data.reqId
        void handleMethod(data.method, data.args)
          .then((result) => {
            postToIframe({ type: 'response', reqId, ok: true, result })
          })
          .catch((err) => {
            postToIframe({
              type: 'response',
              reqId,
              ok: false,
              error: err instanceof Error ? err.message : String(err)
            })
          })
      }
    }

    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [manifest.id])

  const handleExport = async () => {
    const res = await window.toolbox.plugins.exportPackage(manifest.id)
    if (res.ok && res.filePath) {
      setExportTip('已导出 .tbplugin')
      setTimeout(() => setExportTip(null), 2400)
    }
  }

  return (
    <div className="surface-panel flex h-full min-h-0 flex-col overflow-hidden rounded-xl">
      {/* Compact Custom UI Utility Strip */}
      <div className="flex h-8.5 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--code-bg)] px-3">
        <div className="flex min-w-0 items-center gap-2 font-mono text-[11px] text-[var(--text-3)]">
          <Sparkles className="h-3 w-3 shrink-0 text-[var(--text-2)]" />
          <span className="truncate text-[var(--text-2)]">自定义 UI</span>
          <span>·</span>
          <span className="truncate">{manifest.entry}</span>
          {(manifest.pythonScript || manifest.nodeScript) && (
            <>
              <span>+</span>
              <span className="truncate">{manifest.pythonScript || manifest.nodeScript}</span>
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {exportTip && (
            <span className="mr-1 font-mono text-[10.5px] text-emerald-500">{exportTip}</span>
          )}
          <Button
            size="xs"
            variant="ghost"
            onClick={() => setReloadKey((k) => k + 1)}
            title="热重载插件界面"
          >
            <RefreshCw className="h-3 w-3" />
            刷新
          </Button>
          {manifest.dirPath && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => window.toolbox.app.openPath(manifest.dirPath!)}
              title="打开插件源码文件夹"
            >
              <FolderOpen className="h-3 w-3" />
              源码
            </Button>
          )}
          <Button
            size="xs"
            variant="ghost"
            onClick={handleExport}
            title="导出为 .tbplugin 分享给同事"
          >
            <Download className="h-3 w-3" />
            导出
          </Button>
        </div>
      </div>

      {/* Sandboxed Full Custom HTML/JS Canvas */}
      <iframe
        key={`${manifest.id}_${reloadKey}`}
        ref={iframeRef}
        src={entryUrl}
        title={manifest.name}
        sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-downloads"
        onLoad={() => {
          iframeRef.current?.contentWindow?.postMessage(
            { __tb: true, type: 'theme', theme: getCurrentHostTheme() },
            '*'
          )
        }}
        className="min-h-0 w-full flex-1 border-0 bg-[var(--canvas-bg)]"
      />
    </div>
  )
}
