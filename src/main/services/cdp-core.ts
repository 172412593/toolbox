import { existsSync } from 'node:fs'
import path from 'node:path'

export interface DetectedBrowserExecutable {
  label: string
  path: string
}

export interface BrowserLaunchArgsOptions {
  port: number
  userDataDir: string
  headless: boolean
  startUrl?: string
  platform?: NodeJS.Platform
}

export interface CdpSocketLike {
  readonly readyState: number
  send(data: string): void
  close(): void
  addEventListener(type: string, listener: (event: unknown) => void): void
  removeEventListener(type: string, listener: (event: unknown) => void): void
}

export type CdpSocketFactory = (url: string) => CdpSocketLike

const RESERVED_PROFILE_IDS = new Set(['.', '..', 'con', 'prn', 'aux', 'nul'])

export function sanitizeBrowserProfileId(raw: string): string {
  const trimmed = String(raw || '').trim()
  const cleaned = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 48)

  if (!cleaned || RESERVED_PROFILE_IDS.has(cleaned)) {
    throw new Error('无效的浏览器配置 ID（仅允许字母、数字、点、下划线和短横线）')
  }
  return cleaned
}

export function validateNavigationUrl(raw: string): string {
  const trimmed = String(raw || '').trim()
  if (!trimmed) {
    throw new Error('URL 不能为空')
  }
  if (trimmed === 'about:blank') return 'about:blank'
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    // Allow shorthand domain like "example.com" -> https://example.com
    try {
      parsed = new URL(`https://${trimmed}`)
    } catch {
      throw new Error(`无效的 URL: ${trimmed}`)
    }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`出于安全限制，仅允许访问 http:// 或 https:// 网址（收到 ${parsed.protocol}）`)
  }
  return parsed.toString()
}

export function getDefaultBrowserCandidates(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env
): DetectedBrowserExecutable[] {
  if (platform === 'win32') {
    const pf = env['ProgramFiles'] || 'C:\\Program Files'
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
    const local = env['LOCALAPPDATA'] || ''
    const out: DetectedBrowserExecutable[] = [
      {
        label: 'Microsoft Edge',
        path: path.win32.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
      },
      {
        label: 'Microsoft Edge (64-bit)',
        path: path.win32.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
      },
      {
        label: 'Google Chrome',
        path: path.win32.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe')
      },
      {
        label: 'Google Chrome (x86)',
        path: path.win32.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe')
      }
    ]
    if (local) {
      out.push(
        {
          label: 'Google Chrome (用户目录)',
          path: path.win32.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe')
        },
        {
          label: 'Microsoft Edge (用户目录)',
          path: path.win32.join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
        },
        {
          label: 'Brave Browser',
          path: path.win32.join(local, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')
        }
      )
    }
    return out
  }

  if (platform === 'darwin') {
    return [
      {
        label: 'Google Chrome',
        path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
      },
      {
        label: 'Microsoft Edge',
        path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
      },
      {
        label: 'Brave Browser',
        path: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'
      },
      {
        label: 'Chromium',
        path: '/Applications/Chromium.app/Contents/MacOS/Chromium'
      }
    ]
  }

  return [
    { label: 'Google Chrome', path: '/usr/bin/google-chrome' },
    { label: 'Chromium', path: '/usr/bin/chromium' },
    { label: 'Chromium Browser', path: '/usr/bin/chromium-browser' },
    { label: 'Microsoft Edge', path: '/usr/bin/microsoft-edge' }
  ]
}

export function detectSystemChromiumExecutables(
  candidates?: DetectedBrowserExecutable[],
  existsFn: (filePath: string) => boolean = existsSync
): DetectedBrowserExecutable[] {
  const list = candidates ?? getDefaultBrowserCandidates()
  const seen = new Set<string>()
  const found: DetectedBrowserExecutable[] = []
  for (const item of list) {
    const key = item.path.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    try {
      if (existsFn(item.path)) {
        found.push(item)
      }
    } catch {
      // ignore fs errors
    }
  }
  return found
}

export function buildBrowserLaunchArgs(options: BrowserLaunchArgsOptions): string[] {
  const port = Math.max(1024, Math.min(65535, Math.floor(options.port)))
  const platform = options.platform ?? process.platform
  const args = [
    `--remote-debugging-port=${port}`,
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${options.userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-sync',
    '--metrics-recording-only'
  ]

  if (platform !== 'win32') {
    args.push('--password-store=basic')
  }

  if (options.headless) {
    args.push('--headless=new', '--disable-gpu', '--window-size=1440,900')
  } else {
    args.push('--window-size=1280,860')
  }

  args.push(options.startUrl ? validateNavigationUrl(options.startUrl) : 'about:blank')
  return args
}

export function buildReadTextExpression(selector?: string, maxLength = 8000): string {
  const limit = Math.max(200, Math.min(50_000, Math.floor(maxLength || 8000)))
  const selJson = JSON.stringify(selector ? String(selector).trim() : '')
  return `(() => {
    const sel = ${selJson};
    const root = sel ? document.querySelector(sel) : (document.body || document.documentElement);
    if (!root) return { ok: false, error: '未找到匹配元素: ' + sel, title: document.title || '', url: location.href };
    const raw = (root.innerText || root.textContent || '').replace(/\\r\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
    const truncated = raw.length > ${limit};
    return {
      ok: true,
      title: document.title || '',
      url: location.href,
      text: truncated ? raw.slice(0, ${limit}) : raw,
      truncated
    };
  })()`
}

export function buildClickExpression(selector: string): string {
  const selJson = JSON.stringify(String(selector || '').trim())
  return `(() => {
    const sel = ${selJson};
    const el = document.querySelector(sel);
    if (!el) return { ok: false, matched: false, error: '未找到元素: ' + sel };
    if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', inline: 'center' });
    el.click();
    return { ok: true, matched: true };
  })()`
}

export function buildFillExpression(selector: string, value: string): string {
  const selJson = JSON.stringify(String(selector || '').trim())
  const valJson = JSON.stringify(String(value ?? ''))
  return `(() => {
    const sel = ${selJson};
    const val = ${valJson};
    const el = document.querySelector(sel);
    if (!el) return { ok: false, matched: false, error: '未找到输入元素: ' + sel };
    if (typeof el.focus === 'function') el.focus();
    if ('value' in el) {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && typeof desc.set === 'function') desc.set.call(el, val);
      else el.value = val;
    } else if (el.isContentEditable) {
      el.textContent = val;
    } else {
      return { ok: false, matched: true, error: '目标元素不支持文本输入' };
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, matched: true };
  })()`
}

interface PendingCdpCommand {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export class CdpSessionClient {
  private ws: CdpSocketLike | null = null
  private nextId = 1
  private pending = new Map<number, PendingCdpCommand>()
  private closed = false
  private readonly socketFactory: CdpSocketFactory

  constructor(socketFactory?: CdpSocketFactory) {
    this.socketFactory =
      socketFactory ??
      ((url: string) => {
        const WsCtor = (globalThis as unknown as { WebSocket?: new (u: string) => CdpSocketLike })
          .WebSocket
        if (!WsCtor) {
          throw new Error('当前 Node 运行时不支持原生 WebSocket')
        }
        return new WsCtor(url)
      })
  }

  async connect(wsUrl: string, timeoutMs = 10_000): Promise<void> {
    if (this.ws) {
      this.close()
    }
    this.closed = false

    const ws = this.socketFactory(wsUrl)
    this.ws = ws

    await new Promise<void>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        this.close()
        reject(new Error(`连接浏览器 CDP 超时 (${timeoutMs}ms)`))
      }, timeoutMs)

      const onOpen = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve()
      }

      const onError = (ev: unknown) => {
        const msg =
          ev && typeof ev === 'object' && 'message' in ev && typeof (ev as { message: unknown }).message === 'string'
            ? (ev as { message: string }).message
            : 'CDP WebSocket 连接失败'
        if (!settled) {
          settled = true
          clearTimeout(timer)
          reject(new Error(msg))
        } else {
          this.rejectAll(new Error(msg))
        }
      }

      const onClose = () => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          reject(new Error('CDP 连接在握手完成前已关闭'))
        }
        this.rejectAll(new Error('CDP 连接已关闭'))
      }

      const onMessage = (ev: unknown) => {
        const raw =
          ev && typeof ev === 'object' && 'data' in ev ? (ev as { data: unknown }).data : ev
        this.handleMessage(raw)
      }

      ws.addEventListener('open', onOpen)
      ws.addEventListener('error', onError)
      ws.addEventListener('close', onClose)
      ws.addEventListener('message', onMessage)
    })
  }

  private handleMessage(raw: unknown): void {
    let text = ''
    if (typeof raw === 'string') {
      text = raw
    } else if (raw instanceof ArrayBuffer) {
      text = Buffer.from(raw).toString('utf-8')
    } else if (ArrayBuffer.isView(raw)) {
      text = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf-8')
    } else {
      return
    }

    let parsed: { id?: number; result?: unknown; error?: { message?: string; code?: number } }
    try {
      parsed = JSON.parse(text) as typeof parsed
    } catch {
      return
    }

    if (typeof parsed.id !== 'number') return
    const entry = this.pending.get(parsed.id)
    if (!entry) return
    this.pending.delete(parsed.id)
    clearTimeout(entry.timer)

    if (parsed.error) {
      entry.reject(new Error(parsed.error.message || `CDP 错误 (${parsed.error.code ?? 'unknown'})`))
    } else {
      entry.resolve(parsed.result ?? {})
    }
  }

  async send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 15_000
  ): Promise<T> {
    if (!this.ws || this.closed) {
      throw new Error('CDP 会话尚未连接或已关闭')
    }
    const id = this.nextId++
    return await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP 命令 ${method} 超时 (${timeoutMs}ms)`))
      }, timeoutMs)

      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer
      })

      try {
        this.ws!.send(JSON.stringify({ id, method, params }))
      } catch (err) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  async evaluate(
    expression: string,
    options?: { awaitPromise?: boolean; timeoutMs?: number }
  ): Promise<unknown> {
    const res = await this.send<{
      result?: { value?: unknown; description?: string; type?: string }
      exceptionDetails?: { text?: string; exception?: { description?: string } }
    }>(
      'Runtime.evaluate',
      {
        expression,
        returnByValue: true,
        awaitPromise: options?.awaitPromise !== false,
        userGesture: true
      },
      options?.timeoutMs ?? 15_000
    )

    if (res.exceptionDetails) {
      const detail =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        '页面脚本执行异常'
      throw new Error(detail)
    }

    if (!res.result) return undefined
    if ('value' in res.result) return res.result.value
    return res.result.description ?? null
  }

  async navigate(url: string, waitMs = 1200): Promise<void> {
    const safeUrl = validateNavigationUrl(url)
    await this.send('Page.enable', {})
    await this.send('Page.navigate', { url: safeUrl }, 20_000)
    const settleMs = Math.max(0, Math.min(10_000, waitMs))
    if (settleMs > 0) {
      await new Promise((r) => setTimeout(r, settleMs))
    }
  }

  async captureScreenshot(fullPage = false): Promise<string> {
    await this.send('Page.enable', {})
    const res = await this.send<{ data?: string }>(
      'Page.captureScreenshot',
      {
        format: 'png',
        captureBeyondViewport: Boolean(fullPage)
      },
      20_000
    )
    if (!res.data) {
      throw new Error('未能获取页面截图数据')
    }
    return `data:image/png;base64,${res.data}`
  }

  private rejectAll(err: Error): void {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(err)
    }
    this.pending.clear()
  }

  close(): void {
    this.closed = true
    this.rejectAll(new Error('CDP 会话已主动关闭'))
    if (this.ws) {
      try {
        this.ws.close()
      } catch {
        // ignore close error
      }
      this.ws = null
    }
  }
}
