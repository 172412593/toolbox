import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { Download, FolderOpen, RefreshCw, Sparkles } from 'lucide-react'
import type {
  AiChatRequest,
  BackgroundJobArtifact,
  BackgroundJobCreateInput,
  BackgroundJobUpdatePatch,
  FilePickOptions,
  PetNotifyRequest,
  PetReactRequest,
  PluginManifest,
  TransferPayload
} from '@shared/types'
import type { PluginActionTrigger, PluginTransferTrigger } from '../lib/plugin-registry'
import { Button } from './ui'

interface CustomUiPluginHostProps {
  manifest: PluginManifest
  actionTrigger?: PluginActionTrigger | null
  incomingTransfer?: PluginTransferTrigger | null
  onFocusSelf?: () => void
  onOpenAiSettings?: () => void
}

interface BridgeRequestMessage {
  __tb: true
  type: 'ready' | 'request' | 'startDrag' | 'enableNativeFileDrop' | 'nativeFileDragEnter'
  reqId?: string
  method?: string
  args?: Record<string, unknown>
  paths?: string[]
  enabled?: boolean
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

export const CustomUiPluginHost = memo(function CustomUiPluginHost({
  manifest,
  actionTrigger,
  incomingTransfer,
  onFocusSelf,
  onOpenAiSettings
}: CustomUiPluginHostProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const activeRunIdsRef = useRef<Set<string>>(new Set())
  const iframeReadyRef = useRef(false)
  const pendingActionRef = useRef<{
    actionId: string
    payload?: Record<string, unknown>
  } | null>(null)
  const lastActionSeqRef = useRef(0)
  const pendingTransferRef = useRef<TransferPayload | null>(null)
  const lastTransferSeqRef = useRef(0)
  const suppressDragUntilRef = useRef(0)
  const onFocusSelfRef = useRef(onFocusSelf)
  onFocusSelfRef.current = onFocusSelf
  const onOpenAiSettingsRef = useRef(onOpenAiSettings)
  onOpenAiSettingsRef.current = onOpenAiSettings
  const [reloadKey, setReloadKey] = useState(0)
  const [exportTip, setExportTip] = useState<string | null>(null)
  const exportTipTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [nativeFileDropEnabled, setNativeFileDropEnabled] = useState(false)
  const [nativeFileDragActive, setNativeFileDragActive] = useState(false)

  useEffect(() => {
    iframeReadyRef.current = false
    setNativeFileDropEnabled(false)
    setNativeFileDragActive(false)
  }, [manifest.id, reloadKey])

  // Activate drop catcher if OS file drag enters parent window while this plugin is visible
  useEffect(() => {
    if (!nativeFileDropEnabled) return
    const onWinDragEnter = (e: DragEvent) => {
      if (Date.now() < suppressDragUntilRef.current) return
      if (!containerRef.current || containerRef.current.offsetParent === null) return
      if (e.dataTransfer?.types?.includes('Files')) {
        setNativeFileDragActive(true)
      }
    }
    const onWinDragEndOrDrop = () => {
      setNativeFileDragActive(false)
    }
    window.addEventListener('dragenter', onWinDragEnter)
    window.addEventListener('dragend', onWinDragEndOrDrop)
    window.addEventListener('drop', onWinDragEndOrDrop)
    window.addEventListener('blur', onWinDragEndOrDrop)
    return () => {
      window.removeEventListener('dragenter', onWinDragEnter)
      window.removeEventListener('dragend', onWinDragEndOrDrop)
      window.removeEventListener('drop', onWinDragEndOrDrop)
      window.removeEventListener('blur', onWinDragEndOrDrop)
    }
  }, [nativeFileDropEnabled])

  useEffect(() => {
    if (!actionTrigger || actionTrigger.seq === lastActionSeqRef.current) return
    lastActionSeqRef.current = actionTrigger.seq
    if (iframeReadyRef.current && iframeRef.current?.contentWindow) {
      iframeRef.current.contentWindow.postMessage(
        {
          __tb: true,
          type: 'action',
          actionId: actionTrigger.actionId,
          payload: actionTrigger.payload ?? {}
        },
        '*'
      )
    } else {
      pendingActionRef.current = {
        actionId: actionTrigger.actionId,
        payload: actionTrigger.payload
      }
    }
  }, [actionTrigger])

  useEffect(() => {
    if (!incomingTransfer || incomingTransfer.seq === lastTransferSeqRef.current) return
    lastTransferSeqRef.current = incomingTransfer.seq
    const payload = incomingTransfer.payload
    if (iframeReadyRef.current && iframeRef.current?.contentWindow) {
      iframeRef.current.contentWindow.postMessage(
        { __tb: true, type: 'receiveTransfer', payload },
        '*'
      )
      if (payload.filePaths && payload.filePaths.length > 0) {
        iframeRef.current.contentWindow.postMessage(
          { __tb: true, type: 'filesDrop', paths: payload.filePaths },
          '*'
        )
      }
    } else {
      pendingTransferRef.current = payload
    }
  }, [incomingTransfer])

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
          const options = (args.options ?? {}) as {
            engine?: 'auto' | 'uv' | 'python'
            aiProfileId?: string
          }
          const input = (args.input ?? {}) as Record<string, unknown>
          activeRunIdsRef.current.add(runId)
          try {
            return await window.toolbox.plugins.runExternal({
              pluginId: manifest.id,
              runId,
              input,
              engine: options.engine ?? 'auto',
              aiProfileId:
                typeof options.aiProfileId === 'string' ? options.aiProfileId : undefined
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
        case 'pickPaths': {
          return await window.toolbox.app.pickPaths(args as FilePickOptions)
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
        case 'openExternal': {
          const url = String(args.url ?? '').trim()
          if (
            url.startsWith('https://') ||
            url.startsWith('http://') ||
            url.startsWith('ms-settings:')
          ) {
            await window.toolbox.app.openExternal(url)
            return true
          }
          throw new Error('仅允许打开 http(s):// 或 ms-settings: 链接')
        }
        case 'focusWindow': {
          onFocusSelfRef.current?.()
          await window.toolbox.app.focusWindow()
          return true
        }
        case 'minimizeWindow': {
          await window.toolbox.app.minimizeWindow()
          return true
        }
        case 'ai.listProfiles': {
          return await window.toolbox.ai.listPublicProfiles()
        }
        case 'ai.chat': {
          return await window.toolbox.ai.chat(args as unknown as AiChatRequest)
        }
        case 'ai.openSettings': {
          onOpenAiSettingsRef.current?.()
          await window.toolbox.app.focusWindow()
          return true
        }
        case 'secrets.set': {
          return await window.toolbox.secrets.set(
            manifest.id,
            String(args.key ?? ''),
            String(args.value ?? '')
          )
        }
        case 'secrets.get': {
          return await window.toolbox.secrets.get(manifest.id, String(args.key ?? ''))
        }
        case 'secrets.has': {
          return await window.toolbox.secrets.has(manifest.id, String(args.key ?? ''))
        }
        case 'secrets.delete': {
          return await window.toolbox.secrets.delete(manifest.id, String(args.key ?? ''))
        }
        case 'secrets.listKeys': {
          return await window.toolbox.secrets.listKeys(manifest.id)
        }
        case 'storage.get': {
          return await window.toolbox.storage.get(manifest.id, String(args.key ?? ''))
        }
        case 'storage.set': {
          return await window.toolbox.storage.set(
            manifest.id,
            String(args.key ?? ''),
            args.value,
            (args.meta as { title?: string; tags?: string[]; searchableText?: string } | undefined)
          )
        }
        case 'storage.delete': {
          return await window.toolbox.storage.delete(manifest.id, String(args.key ?? ''))
        }
        case 'storage.list': {
          return await window.toolbox.storage.list(manifest.id, {
            prefix: typeof args.prefix === 'string' ? args.prefix : undefined,
            limit: typeof args.limit === 'number' ? args.limit : undefined
          })
        }
        case 'storage.search': {
          const opts = (args.options as { limit?: number } | undefined) || {}
          return await window.toolbox.storage.search(String(args.query ?? ''), {
            scope: manifest.id,
            limit: typeof opts.limit === 'number' ? opts.limit : undefined
          })
        }
        case 'transfer.listTargets': {
          return await window.toolbox.transfer.listTargets(
            args.payload as TransferPayload | undefined
          )
        }
        case 'transfer.dispatch': {
          const payload = (args.payload as TransferPayload | undefined) || { kind: 'text' }
          return await window.toolbox.transfer.dispatch(String(args.targetId ?? ''), {
            ...payload,
            sourcePluginId: manifest.id
          })
        }
        case 'jobs.create': {
          const input = args as unknown as BackgroundJobCreateInput
          return await window.toolbox.jobs.create({
            ...input,
            pluginId: manifest.id
          })
        }
        case 'jobs.update': {
          return await window.toolbox.jobs.update(
            String(args.jobId ?? ''),
            (args.patch as BackgroundJobUpdatePatch) || {}
          )
        }
        case 'jobs.complete': {
          return await window.toolbox.jobs.complete(
            String(args.jobId ?? ''),
            args.result as { summary?: string; artifacts?: BackgroundJobArtifact[] } | undefined
          )
        }
        case 'jobs.fail': {
          return await window.toolbox.jobs.fail(
            String(args.jobId ?? ''),
            String(args.error ?? '任务失败')
          )
        }
        case 'browser.listProfiles': {
          const snap = await window.toolbox.browser.getSnapshot()
          return {
            executableAvailable: Boolean(snap.executablePath),
            profiles: snap.profiles.map((p) => ({
              id: p.id,
              name: p.name,
              description: p.description,
              running: p.running,
              headless: p.headless,
              tabsCount: p.tabsCount
            }))
          }
        }
        case 'browser.listTabs': {
          return await window.toolbox.browser.listTabs(
            typeof args.profileId === 'string' && args.profileId ? args.profileId : 'default'
          )
        }
        case 'browser.openPage': {
          const opts = (args.options as { profileId?: string; headless?: boolean; waitMs?: number } | undefined) || {}
          return await window.toolbox.browser.openPage(
            opts.profileId || 'default',
            String(args.url ?? ''),
            { headless: opts.headless, waitMs: opts.waitMs }
          )
        }
        case 'browser.readText': {
          const profileId =
            typeof args.profileId === 'string' && args.profileId ? args.profileId : 'default'
          return await window.toolbox.browser.readText(profileId, {
            tabId: typeof args.tabId === 'string' ? args.tabId : undefined,
            url: typeof args.url === 'string' ? args.url : undefined,
            selector: typeof args.selector === 'string' ? args.selector : undefined,
            maxLength: typeof args.maxLength === 'number' ? args.maxLength : undefined
          })
        }
        case 'browser.evalJs': {
          const opts =
            (args.options as { profileId?: string; tabId?: string; awaitPromise?: boolean } | undefined) ||
            {}
          return await window.toolbox.browser.evalJs(
            opts.profileId || 'default',
            String(args.expression ?? ''),
            { tabId: opts.tabId, awaitPromise: opts.awaitPromise }
          )
        }
        case 'browser.click': {
          const opts = (args.options as { profileId?: string; tabId?: string } | undefined) || {}
          return await window.toolbox.browser.click(
            opts.profileId || 'default',
            String(args.selector ?? ''),
            { tabId: opts.tabId }
          )
        }
        case 'browser.fill': {
          const opts = (args.options as { profileId?: string; tabId?: string } | undefined) || {}
          return await window.toolbox.browser.fill(
            opts.profileId || 'default',
            String(args.selector ?? ''),
            String(args.value ?? ''),
            { tabId: opts.tabId }
          )
        }
        case 'browser.screenshot': {
          const profileId =
            typeof args.profileId === 'string' && args.profileId ? args.profileId : 'default'
          return await window.toolbox.browser.screenshot(profileId, {
            tabId: typeof args.tabId === 'string' ? args.tabId : undefined,
            fullPage: Boolean(args.fullPage)
          })
        }
        case 'pet.notify': {
          const req = args as unknown as PetNotifyRequest
          return await window.toolbox.pet.notifyFromPlugin({
            ...req,
            pluginId: manifest.id,
            pluginName:
              typeof req.pluginName === 'string' && req.pluginName.trim()
                ? req.pluginName.trim()
                : manifest.name
          })
        }
        case 'pet.react': {
          const req = args as unknown as PetReactRequest
          return await window.toolbox.pet.reactFromPlugin({
            ...req,
            pluginId: manifest.id
          })
        }
        case 'pet.dismissBubble': {
          window.toolbox.pet.dismissBubble()
          return true
        }
        case 'pet.getStatus': {
          return await window.toolbox.pet.getPluginStatus(manifest.id)
        }
        case 'background.call': {
          const params =
            args.params && typeof args.params === 'object' && !Array.isArray(args.params)
              ? (args.params as Record<string, unknown>)
              : {}
          return await window.toolbox.plugins.callBackgroundRpc(
            manifest.id,
            String(args.method ?? ''),
            params,
            typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined
          )
        }
        case 'background.getStatus': {
          const snap = await window.toolbox.plugins.getBackgroundSnapshot()
          return snap.services.find((s) => s.pluginId === manifest.id) ?? null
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
          const queued = pendingActionRef.current
          pendingActionRef.current = null
          postToIframe({
            type: 'action',
            actionId: queued.actionId,
            payload: queued.payload ?? {}
          })
        }
        if (pendingTransferRef.current) {
          const queuedPayload = pendingTransferRef.current
          pendingTransferRef.current = null
          postToIframe({ type: 'receiveTransfer', payload: queuedPayload })
          if (queuedPayload.filePaths && queuedPayload.filePaths.length > 0) {
            postToIframe({ type: 'filesDrop', paths: queuedPayload.filePaths })
          }
        }
        return
      }

      if (data.type === 'startDrag' && Array.isArray(data.paths)) {
        suppressDragUntilRef.current = Date.now() + 1000
        setNativeFileDragActive(false)
        window.toolbox.app.startDrag(data.paths.map((p) => String(p)))
        return
      }

      if (data.type === 'enableNativeFileDrop') {
        setNativeFileDropEnabled(Boolean(data.enabled))
        return
      }

      if (data.type === 'nativeFileDragEnter') {
        if (Date.now() < suppressDragUntilRef.current) return
        setNativeFileDragActive(true)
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
    const offMcpChanged = window.toolbox.mcp.onPluginDataChanged((payload) => {
      if (payload.pluginId === manifest.id) {
        postToIframe({ type: 'mcpDataChanged', toolName: payload.toolName })
      }
    })
    const offAiChanged = window.toolbox.ai.onConfigChange(() => {
      postToIframe({ type: 'aiConfigChanged' })
    })
    const offBgEvent = window.toolbox.plugins.onBackgroundEvent((ev) => {
      if (ev.pluginId === manifest.id) {
        postToIframe({ type: 'bgEvent', event: ev.event, data: ev.data })
      }
    })
    return () => {
      window.removeEventListener('message', onMessage)
      offMcpChanged()
      offAiChanged()
      offBgEvent()
      if (exportTipTimerRef.current) {
        clearTimeout(exportTipTimerRef.current)
        exportTipTimerRef.current = null
      }
      for (const runId of Array.from(activeRunIdsRef.current)) {
        void window.toolbox.python.cancel(runId)
      }
      activeRunIdsRef.current.clear()
    }
  }, [manifest.id])

  const handleReload = () => {
    for (const runId of Array.from(activeRunIdsRef.current)) {
      void window.toolbox.python.cancel(runId)
    }
    activeRunIdsRef.current.clear()
    setReloadKey((k) => k + 1)
  }

  const handleExport = async () => {
    const res = await window.toolbox.plugins.exportPackage(manifest.id)
    if (res.ok && res.filePath) {
      setExportTip('已导出 .tbplugin')
      if (exportTipTimerRef.current) clearTimeout(exportTipTimerRef.current)
      exportTipTimerRef.current = setTimeout(() => {
        exportTipTimerRef.current = null
        setExportTip(null)
      }, 2400)
    }
  }

  return (
    <div
      ref={containerRef}
      data-plugin-file-drop={nativeFileDropEnabled ? 'true' : undefined}
      className="surface-panel relative flex h-full min-h-0 flex-col overflow-hidden rounded-xl"
    >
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
            onClick={handleReload}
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
      <div className="relative min-h-0 flex-1">
        <iframe
          key={`${manifest.id}_${reloadKey}`}
          ref={iframeRef}
          src={entryUrl}
          title={manifest.name}
          sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-pointer-lock"
          allow="microphone; speaker-selection; autoplay; fullscreen"
          onLoad={() => {
            iframeRef.current?.contentWindow?.postMessage(
              { __tb: true, type: 'theme', theme: getCurrentHostTheme() },
              '*'
            )
          }}
          className="h-full w-full border-0 bg-[var(--canvas-bg)]"
        />

        {/* Native File Drop Catcher Overlay (resolves real OS file paths via preload webUtils) */}
        {nativeFileDropEnabled && nativeFileDragActive && (
          <div
            onDragOver={(e) => {
              e.preventDefault()
              e.stopPropagation()
              if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                setNativeFileDragActive(false)
              }
            }}
            onDrop={(e) => {
              e.preventDefault()
              e.stopPropagation()
              setNativeFileDragActive(false)
              const files = Array.from(e.dataTransfer?.files ?? [])
              const paths = files
                .map((file) => window.toolbox.app.getFilePath(file))
                .filter((p): p is string => Boolean(p))
              if (paths.length > 0) {
                iframeRef.current?.contentWindow?.postMessage(
                  { __tb: true, type: 'filesDrop', paths },
                  '*'
                )
              }
            }}
            className="absolute inset-0 z-30 flex items-center justify-center bg-black/45 p-6"
          >
            <div className="pointer-events-none flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-[var(--text-1)] bg-[var(--surface-1)]/95 px-9 py-6 text-center shadow-2xl">
              <div className="text-sm font-semibold text-[var(--text-1)]">
                松开鼠标添加到「{manifest.name}」
              </div>
              <div className="font-mono text-[11px] text-[var(--text-3)]">
                直接捕获原文件本地路径（支持多文件与文件夹 · 零复制秒级加入）
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
})
