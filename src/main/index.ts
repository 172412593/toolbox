import {
  app,
  BrowserWindow,
  desktopCapturer,
  Menu,
  nativeImage,
  protocol,
  session,
  shell,
  Tray
} from 'electron'
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { createDisplayCaptureGrant } from '@shared/capture-capabilities'
import { registerIpcHandlers } from './ipc'
import { disposeAutomationService } from './services/automation-service'
import { disposeClipboardService } from './services/clipboard-service'
import { getExternalPluginDirById } from './services/external-plugins'
import { disposeHotkeyService } from './services/hotkey-service'
import { disposeLauncherService } from './services/launcher-service'
import { disposeManagedBrowserService } from './services/managed-browser-service'
import { disposeMcpService } from './services/mcp-server'
import { consumePendingCaptureSource, disposeAllMediaJobs } from './services/media-service'
import { disposeAllActiveRuns } from './services/python-runner'
import {
  disposePetService,
  getPetSnapshot,
  initPetService,
  updatePetConfig
} from './services/pet-service'
import {
  dispatchActionToBackgroundService,
  disposePluginBackgroundServices,
  syncPluginBackgroundServices
} from './services/plugin-background-service'
import { disposeScreenshotService } from './services/screenshot-service'
import { disposeSelectionService } from './services/selection-service'
import { handleToolboxDeepLink, registerToolboxUriProtocol } from './services/transfer-service'
import { stopAutoUpdater } from './services/updater-service'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false
let hasShownTrayHint = false

function bootstrapDarwinPath(): void {
  if (process.platform !== 'darwin') return
  const current = (process.env.PATH || '').split(path.delimiter).filter(Boolean)
  const seen = new Set(current)
  const home = os.homedir()
  const candidates = [
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    '/usr/local/sbin',
    path.join(home, '.local', 'bin'),
    path.join(home, '.cargo', 'bin')
  ]
  for (const dir of candidates) {
    if (!seen.has(dir) && existsSync(dir)) {
      current.push(dir)
      seen.add(dir)
    }
  }
  process.env.PATH = current.join(path.delimiter)
}

function setupDarwinMenu(): void {
  if (process.platform !== 'darwin') return
  const template: Electron.MenuItemConstructorOptions[] = [
    { role: 'appMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        { type: 'separator' },
        { role: 'front', label: '前置全部窗口' },
        { type: 'separator' },
        { role: 'close', accelerator: 'Shift+Cmd+W', label: '关闭窗口' }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

bootstrapDarwinPath()

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'toolbox-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true
    }
  },
  {
    scheme: 'toolbox-plugin',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true
    }
  }
])

const MEDIA_MIME_MAP: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.flv': 'video/x-flv',
  '.ogv': 'video/ogg',
  '.ts': 'video/mp2t',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.aac': 'audio/aac',
  '.glb': 'model/gltf-binary'
}

function registerMediaProtocol(): void {
  protocol.handle('toolbox-media', (request) => {
    try {
      const url = new URL(request.url)
      const filePath = url.searchParams.get('path')
      if (!filePath || !existsSync(filePath)) {
        return new Response('Not Found', { status: 404 })
      }

      const stat = statSync(filePath)
      const fileSize = stat.size
      const ext = path.extname(filePath).toLowerCase()
      const contentType = MEDIA_MIME_MAP[ext] || 'application/octet-stream'
      const rangeHeader = request.headers.get('range')

      if (rangeHeader) {
        const match = rangeHeader.match(/bytes=(\d*)-(\d*)/)
        const start = match?.[1] ? Number(match[1]) : 0
        const end = match?.[2] ? Math.min(Number(match[2]), fileSize - 1) : fileSize - 1

        if (start >= fileSize || start > end) {
          return new Response(null, {
            status: 416,
            headers: { 'Content-Range': `bytes */${fileSize}` }
          })
        }

        const chunkSize = end - start + 1
        const nodeStream = createReadStream(filePath, { start, end })
        const webStream = Readable.toWeb(nodeStream) as ReadableStream

        return new Response(webStream, {
          status: 206,
          headers: {
            'Content-Range': `bytes ${start}-${end}/${fileSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(chunkSize),
            'Content-Type': contentType,
            'Access-Control-Allow-Origin': '*'
          }
        })
      }

      const nodeStream = createReadStream(filePath)
      const webStream = Readable.toWeb(nodeStream) as ReadableStream
      return new Response(webStream, {
        status: 200,
        headers: {
          'Accept-Ranges': 'bytes',
          'Content-Length': String(fileSize),
          'Content-Type': contentType,
          'Access-Control-Allow-Origin': '*'
        }
      })
    } catch {
      return new Response('Media Error', { status: 500 })
    }
  })
}

const PLUGIN_MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm'
}

const PLUGIN_INJECTED_HEAD = `
<style id="toolbox-host-theme">
:root {
  --tb-bg: #ffffff;
  --tb-surface: #ffffff;
  --tb-surface-2: #f5f5f7;
  --tb-code-bg: #f7f7f9;
  --tb-border: rgba(9, 9, 11, 0.09);
  --tb-border-strong: rgba(9, 9, 11, 0.16);
  --tb-text: #09090b;
  --tb-text-2: #52525b;
  --tb-text-3: #8c8c96;
  --tb-btn-bg: #111114;
  --tb-btn-fg: #fafafa;
  --tb-accent: #f59e0b;
  color-scheme: light;
}
html.dark {
  --tb-bg: #0e0e11;
  --tb-surface: #131317;
  --tb-surface-2: #1a1a20;
  --tb-code-bg: #0a0a0d;
  --tb-border: rgba(255, 255, 255, 0.08);
  --tb-border-strong: rgba(255, 255, 255, 0.15);
  --tb-text: #f4f4f6;
  --tb-text-2: #9e9ea9;
  --tb-text-3: #63636e;
  --tb-btn-bg: #f4f4f6;
  --tb-btn-fg: #09090b;
  --tb-accent: #f59e0b;
  color-scheme: dark;
}
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0; padding: 0; height: 100%;
  background: var(--tb-bg); color: var(--tb-text);
  font-family: 'Segoe UI Variable Text', 'Inter', -apple-system, 'Microsoft YaHei UI', sans-serif;
  -webkit-font-smoothing: antialiased;
}
</style>
<script id="toolbox-plugin-sdk">
(function () {
  var pending = new Map();
  var streamListeners = new Set();
  var themeListeners = new Set();
  var actionListeners = new Set();
  var filesDropListeners = new Set();
  var mcpDataListeners = new Set();
  var aiConfigListeners = new Set();
  var transferListeners = new Set();
  var bgEventListeners = new Set();
  var pendingActions = [];
  var pendingTransfers = [];
  var currentTheme = 'dark';
  var seq = 0;
  var suppressNextFileDragUntil = 0;

  function applyTheme(theme) {
    currentTheme = theme === 'light' ? 'light' : 'dark';
    document.documentElement.classList.toggle('dark', currentTheme === 'dark');
    themeListeners.forEach(function (fn) { try { fn(currentTheme); } catch (e) {} });
  }

  window.addEventListener('message', function (ev) {
    var msg = ev.data;
    if (!msg || typeof msg !== 'object' || msg.__tb !== true) return;
    if (msg.type === 'response' && pending.has(msg.reqId)) {
      var entry = pending.get(msg.reqId);
      pending.delete(msg.reqId);
      if (msg.ok) entry.resolve(msg.result);
      else entry.reject(new Error(msg.error || 'Host call failed'));
    } else if (msg.type === 'stream') {
      streamListeners.forEach(function (fn) { try { fn(msg.event); } catch (e) {} });
    } else if (msg.type === 'theme') {
      applyTheme(msg.theme);
    } else if (msg.type === 'action' && msg.actionId) {
      if (actionListeners.size > 0) {
        actionListeners.forEach(function (fn) { try { fn(msg.actionId, msg.payload || {}); } catch (e) {} });
      } else {
        pendingActions.push({ actionId: msg.actionId, payload: msg.payload || {} });
      }
    } else if (msg.type === 'filesDrop' && Array.isArray(msg.paths)) {
      filesDropListeners.forEach(function (fn) { try { fn(msg.paths); } catch (e) {} });
    } else if (msg.type === 'mcpDataChanged') {
      mcpDataListeners.forEach(function (fn) { try { fn(msg.toolName || ''); } catch (e) {} });
    } else if (msg.type === 'aiConfigChanged') {
      aiConfigListeners.forEach(function (fn) { try { fn(); } catch (e) {} });
    } else if (msg.type === 'receiveTransfer' && msg.payload) {
      if (transferListeners.size > 0) {
        transferListeners.forEach(function (fn) { try { fn(msg.payload); } catch (e) {} });
      } else {
        pendingTransfers.push(msg.payload);
      }
    } else if (msg.type === 'bgEvent' && msg.event) {
      bgEventListeners.forEach(function (fn) { try { fn(msg.event, msg.data); } catch (e) {} });
    }
  });

  window.addEventListener('dragenter', function (e) {
    if (filesDropListeners.size === 0) return;
    if (Date.now() < suppressNextFileDragUntil) return;
    var types = e.dataTransfer && e.dataTransfer.types;
    if (types && Array.prototype.indexOf.call(types, 'Files') !== -1) {
      window.parent.postMessage({ __tb: true, type: 'nativeFileDragEnter' }, '*');
    }
  }, true);

  function callHost(method, args) {
    return new Promise(function (resolve, reject) {
      var reqId = 'tb_' + (++seq) + '_' + Date.now();
      pending.set(reqId, { resolve: resolve, reject: reject });
      window.parent.postMessage({ __tb: true, type: 'request', reqId: reqId, method: method, args: args }, '*');
    });
  }

  window.toolboxPlugin = {
    runScript: function (input, options) { return callHost('runScript', { input: input || {}, options: options || {} }); },
    cancelRun: function () { return callHost('cancelRun', {}); },
    pickPath: function (options) { return callHost('pickPath', options || {}); },
    pickPaths: function (options) { return callHost('pickPaths', options || {}); },
    startDrag: function (filePaths) {
      suppressNextFileDragUntil = Date.now() + 800;
      var paths = Array.isArray(filePaths) ? filePaths : [filePaths];
      window.parent.postMessage({ __tb: true, type: 'startDrag', paths: paths }, '*');
    },
    readTextFile: function (filePath) { return callHost('readTextFile', { filePath: filePath }); },
    saveFile: function (options) { return callHost('saveFile', options || {}); },
    copyText: function (text) { return callHost('copyText', { text: String(text || '') }); },
    copyImage: function (dataUrl) { return callHost('copyImage', { dataUrl: dataUrl }); },
    readClipboardImage: function () { return callHost('readClipboardImage', {}); },
    openPath: function (targetPath) { return callHost('openPath', { targetPath: targetPath }); },
    showInFolder: function (targetPath) { return callHost('showInFolder', { targetPath: targetPath }); },
    openExternal: function (url) { return callHost('openExternal', { url: String(url || '') }); },
    focusWindow: function () { return callHost('focusWindow', {}); },
    minimizeWindow: function () { return callHost('minimizeWindow', {}); },
    getMediaUrl: function (localFilePath) { return 'toolbox-media://local?path=' + encodeURIComponent(localFilePath); },
    getTheme: function () { return currentTheme; },
    onStream: function (cb) {
      streamListeners.add(cb);
      return function () { streamListeners.delete(cb); };
    },
    onThemeChange: function (cb) {
      themeListeners.add(cb);
      return function () { themeListeners.delete(cb); };
    },
    onFilesDrop: function (cb) {
      filesDropListeners.add(cb);
      window.parent.postMessage({ __tb: true, type: 'enableNativeFileDrop', enabled: true }, '*');
      return function () {
        filesDropListeners.delete(cb);
        if (filesDropListeners.size === 0) {
          window.parent.postMessage({ __tb: true, type: 'enableNativeFileDrop', enabled: false }, '*');
        }
      };
    },
    onAction: function (cb) {
      actionListeners.add(cb);
      if (pendingActions.length > 0) {
        var queued = pendingActions.splice(0, pendingActions.length);
        queued.forEach(function (item) {
          try { cb(item.actionId, item.payload); } catch (e) {}
        });
      }
      return function () { actionListeners.delete(cb); };
    },
    onMcpDataChanged: function (cb) {
      mcpDataListeners.add(cb);
      return function () { mcpDataListeners.delete(cb); };
    },
    ai: {
      listProfiles: function () { return callHost('ai.listProfiles', {}); },
      chat: function (request) { return callHost('ai.chat', request || {}); },
      openSettings: function () { return callHost('ai.openSettings', {}); },
      onConfigChange: function (cb) {
        aiConfigListeners.add(cb);
        return function () { aiConfigListeners.delete(cb); };
      }
    },
    secrets: {
      set: function (key, value) { return callHost('secrets.set', { key: String(key || ''), value: String(value || '') }); },
      get: function (key) { return callHost('secrets.get', { key: String(key || '') }); },
      has: function (key) { return callHost('secrets.has', { key: String(key || '') }); },
      delete: function (key) { return callHost('secrets.delete', { key: String(key || '') }); },
      listKeys: function () { return callHost('secrets.listKeys', {}); }
    },
    storage: {
      get: function (key) { return callHost('storage.get', { key: String(key || '') }); },
      set: function (key, value, meta) { return callHost('storage.set', { key: String(key || ''), value: value, meta: meta || undefined }); },
      delete: function (key) { return callHost('storage.delete', { key: String(key || '') }); },
      list: function (options) { return callHost('storage.list', options || {}); },
      search: function (query, options) { return callHost('storage.search', { query: String(query || ''), options: options || {} }); }
    },
    transfer: {
      listTargets: function (payload) { return callHost('transfer.listTargets', { payload: payload }); },
      send: function (targetId, payload) { return callHost('transfer.dispatch', { targetId: String(targetId || ''), payload: payload || {} }); },
      onReceive: function (cb) {
        transferListeners.add(cb);
        if (pendingTransfers.length > 0) {
          var queued = pendingTransfers.splice(0, pendingTransfers.length);
          queued.forEach(function (p) { try { cb(p); } catch (e) {} });
        }
        return function () { transferListeners.delete(cb); };
      }
    },
    jobs: {
      create: function (input) { return callHost('jobs.create', input || {}); },
      update: function (jobId, patch) { return callHost('jobs.update', { jobId: jobId, patch: patch || {} }); },
      complete: function (jobId, result) { return callHost('jobs.complete', { jobId: jobId, result: result || {} }); },
      fail: function (jobId, error) { return callHost('jobs.fail', { jobId: jobId, error: String(error || '') }); }
    },
    browser: {
      listProfiles: function () { return callHost('browser.listProfiles', {}); },
      listTabs: function (profileId) { return callHost('browser.listTabs', { profileId: profileId || 'default' }); },
      openPage: function (url, options) { return callHost('browser.openPage', { url: String(url || ''), options: options || {} }); },
      readText: function (options) { return callHost('browser.readText', options || {}); },
      evalJs: function (expression, options) { return callHost('browser.evalJs', { expression: String(expression || ''), options: options || {} }); },
      click: function (selector, options) { return callHost('browser.click', { selector: String(selector || ''), options: options || {} }); },
      fill: function (selector, value, options) { return callHost('browser.fill', { selector: String(selector || ''), value: String(value ?? ''), options: options || {} }); },
      screenshot: function (options) { return callHost('browser.screenshot', options || {}); }
    },
    pet: {
      notify: function (payload) {
        if (typeof payload === 'string') return callHost('pet.notify', { text: payload });
        return callHost('pet.notify', payload || {});
      },
      speak: function (text, options) {
        var opts = options && typeof options === 'object' ? options : {};
        return callHost('pet.notify', Object.assign({}, opts, { text: String(text || '') }));
      },
      react: function (options) { return callHost('pet.react', options || {}); },
      dismissBubble: function () { return callHost('pet.dismissBubble', {}); },
      getStatus: function () { return callHost('pet.getStatus', {}); }
    },
    background: {
      call: function (method, params, timeoutMs) {
        return callHost('background.call', {
          method: String(method || ''),
          params: params || {},
          timeoutMs: typeof timeoutMs === 'number' ? timeoutMs : undefined
        });
      },
      getStatus: function () { return callHost('background.getStatus', {}); },
      onEvent: function (cb) {
        bgEventListeners.add(cb);
        return function () { bgEventListeners.delete(cb); };
      }
    }
  };

  applyTheme('dark');
  window.parent.postMessage({ __tb: true, type: 'ready' }, '*');
})();
</script>
`

function registerPluginProtocol(): void {
  protocol.handle('toolbox-plugin', (request) => {
    try {
      const url = new URL(request.url)
      let pluginId = decodeURIComponent(url.hostname)
      let relPath = decodeURIComponent(url.pathname).replace(/^\/+/, '')
      if (pluginId === 'local') {
        const slashIdx = relPath.indexOf('/')
        if (slashIdx === -1) {
          pluginId = relPath
          relPath = 'index.html'
        } else {
          pluginId = relPath.slice(0, slashIdx)
          relPath = relPath.slice(slashIdx + 1) || 'index.html'
        }
      } else if (!relPath) {
        relPath = 'index.html'
      }

      const pluginDir = getExternalPluginDirById(pluginId)
      if (!pluginDir) {
        return new Response('Plugin Not Found', { status: 404 })
      }

      const resolved = path.resolve(pluginDir, relPath)
      const normalizedBase = path.resolve(pluginDir) + path.sep
      if (!resolved.startsWith(normalizedBase) || !existsSync(resolved)) {
        return new Response('File Not Found', { status: 404 })
      }

      const ext = path.extname(resolved).toLowerCase()
      const contentType = PLUGIN_MIME_MAP[ext] || 'application/octet-stream'

      if (ext === '.html' || ext === '.htm') {
        let html = readFileSync(resolved, 'utf-8')
        if (/<head[^>]*>/i.test(html)) {
          html = html.replace(/<head[^>]*>/i, (match) => `${match}\n${PLUGIN_INJECTED_HEAD}`)
        } else {
          html = `${PLUGIN_INJECTED_HEAD}\n${html}`
        }
        return new Response(html, {
          status: 200,
          headers: {
            'Content-Type': contentType,
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*'
          }
        })
      }

      const data = readFileSync(resolved)
      return new Response(data, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*'
        }
      })
    } catch {
      return new Response('Plugin Protocol Error', { status: 500 })
    }
  })
}

function resolveResourceFile(fileName: string): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, fileName)
    : path.join(process.cwd(), 'resources', fileName)
}

function loadTrayIcon(): Electron.NativeImage {
  const icoPath = resolveResourceFile('icon.ico')
  if (process.platform === 'win32' && existsSync(icoPath)) {
    const img = nativeImage.createFromPath(icoPath)
    if (!img.isEmpty()) return img
  }
  const pngPath = resolveResourceFile('icon.png')
  if (existsSync(pngPath)) {
    const img = nativeImage.createFromPath(pngPath)
    if (!img.isEmpty()) {
      const size = process.platform === 'darwin' ? 18 : 32
      return img.resize({ width: size, height: size, quality: 'best' })
    }
  }
  return nativeImage.createEmpty()
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore()
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show()
  }
  mainWindow.focus()
}

function triggerSystemUiAction(
  action: 'command-palette' | 'open-settings',
  bindingIdOverride?: string
): void {
  showMainWindow()
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.webContents.send('hotkeys:trigger', {
    bindingId: bindingIdOverride || `tray_${action}`,
    targetKind: 'system',
    systemAction: action,
    focusWindow: true,
    source: 'manual',
    timestamp: Date.now()
  })
}

function refreshTrayMenu(): void {
  if (!tray || tray.isDestroyed()) return
  const visible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible())
  const petEnabled = getPetSnapshot().config.enabled
  const menu = Menu.buildFromTemplate([
    {
      label: visible ? '聚焦主窗口' : '显示主窗口',
      click: () => showMainWindow()
    },
    ...(visible
      ? [
          {
            label: '隐藏到托盘',
            click: () => {
              if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.hide()
              }
            }
          }
        ]
      : []),
    { type: 'separator' },
    {
      label: petEnabled ? '隐藏桌面宠物 (曼波)' : '启用桌面宠物 (曼波)',
      click: () => {
        updatePetConfig({ enabled: !petEnabled })
      }
    },
    {
      label: '桌面宠物设置',
      click: () => triggerSystemUiAction('open-settings', 'pet_open_settings_pet')
    },
    { type: 'separator' },
    {
      label: '命令面板 (Ctrl+K)',
      click: () => triggerSystemUiAction('command-palette')
    },
    {
      label: '设置 / 全局热键 / MCP',
      click: () => triggerSystemUiAction('open-settings')
    },
    { type: 'separator' },
    {
      label: '退出 ToolBox',
      click: () => {
        isQuitting = true
        app.quit()
      }
    }
  ])
  tray.setContextMenu(menu)
}

function createTray(): void {
  if (tray && !tray.isDestroyed()) return
  tray = new Tray(loadTrayIcon())
  tray.setToolTip('ToolBox · 开发者工具箱')
  refreshTrayMenu()

  tray.on('click', () => {
    showMainWindow()
  })
  tray.on('double-click', () => {
    showMainWindow()
  })
}

function createWindow(): void {
  const iconPath = resolveResourceFile('icon.png')

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 620,
    show: false,
    backgroundColor: '#09090b',
    ...(existsSync(iconPath) ? { icon: iconPath } : {}),
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin'
      ? {
          trafficLightPosition: { x: 14, y: 13 }
        }
      : {}),
    ...(process.platform === 'win32'
      ? {
          titleBarOverlay: {
            color: '#09090b',
            symbolColor: '#a1a1aa',
            height: 38
          }
        }
      : {}),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
  })

  mainWindow.on('show', () => {
    refreshTrayMenu()
  })

  mainWindow.on('hide', () => {
    refreshTrayMenu()
  })

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault()
      mainWindow?.hide()
      if (!hasShownTrayHint && tray && !tray.isDestroyed() && process.platform === 'win32') {
        hasShownTrayHint = true
        try {
          tray.displayBalloon({
            title: 'ToolBox 已转入后台运行',
            content: '全局热键与 MCP 服务保持在线；点击托盘图标可恢复窗口，右键托盘图标可退出。'
          })
        } catch {
          // Ignore balloon failure on restricted OS environments
        }
      }
    }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

if (gotSingleInstanceLock) {
  app.on('second-instance', (_event, argv) => {
    showMainWindow()
    const uri = argv.find((arg) => typeof arg === 'string' && arg.toLowerCase().startsWith('toolbox://'))
    if (uri) {
      void handleToolboxDeepLink(uri)
    }
  })

  app.on('open-url', (event, url) => {
    event.preventDefault()
    if (url.toLowerCase().startsWith('toolbox://')) {
      void handleToolboxDeepLink(url)
    }
  })

  app.whenReady().then(() => {
  setupDarwinMenu()
  registerToolboxUriProtocol()
  registerMediaProtocol()
  registerPluginProtocol()

  const isTrustedLocalUrl = (rawUrl: string): boolean => {
    const u = String(rawUrl || '').trim()
    return (
      !u ||
      u === 'null' ||
      u.startsWith('toolbox-plugin://') ||
      u.startsWith('file://') ||
      u.startsWith('http://localhost') ||
      u.startsWith('http://127.0.0.1')
    )
  }

  const ALLOWED_LOCAL_PERMISSIONS = new Set<string>([
    'media',
    'display-capture',
    'speaker-selection',
    'clipboard-read',
    'clipboard-sanitized-write',
    'notifications',
    'fullscreen',
    'pointerLock',
    'mediaKeySystem'
  ])

  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    if (!ALLOWED_LOCAL_PERMISSIONS.has(permission)) return false
    const frameUrl = requestingOrigin && requestingOrigin !== 'null'
      ? requestingOrigin
      : (webContents?.getURL() || '')
    return isTrustedLocalUrl(frameUrl)
  })

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (!ALLOWED_LOCAL_PERMISSIONS.has(permission)) {
      callback(false)
      return
    }
    const reqUrl =
      details?.requestingUrl && details.requestingUrl !== 'null'
        ? details.requestingUrl
        : (webContents?.getURL() || '')
    callback(isTrustedLocalUrl(reqUrl))
  })

  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const pending = consumePendingCaptureSource()
      const preferredTypes: ('screen' | 'window')[] = pending?.sourceId?.startsWith('screen:')
        ? ['screen']
        : pending?.sourceId?.startsWith('window:')
          ? ['window']
          : ['screen', 'window']

      // Skip thumbnail & icon rendering here: we only need source IDs to match the selected target
      let sources = await desktopCapturer.getSources({
        types: preferredTypes,
        thumbnailSize: { width: 0, height: 0 },
        fetchWindowIcons: false
      })
      let matched = pending?.sourceId ? sources.find((s) => s.id === pending.sourceId) : undefined

      if (!matched && preferredTypes.length === 1) {
        sources = await desktopCapturer.getSources({
          types: ['screen', 'window'],
          thumbnailSize: { width: 0, height: 0 },
          fetchWindowIcons: false
        })
        matched = pending?.sourceId ? sources.find((s) => s.id === pending.sourceId) : undefined
      }

      matched = matched ?? sources.find((s) => s.id.startsWith('screen:')) ?? sources[0]

      if (!matched) {
        callback(null)
        return
      }

      // Omit the audio property entirely when no loopback source is available.
      // Electron rejects an explicit `audio: undefined` when audio was requested.
      callback(createDisplayCaptureGrant(matched, pending?.includeSystemAudio === true, process.platform, process.getSystemVersion()))
    } catch {
      callback(null)
    }
  })

  registerIpcHandlers(() => mainWindow)
  createTray()
  createWindow()
  initPetService({
    getMainWindow: () => mainWindow,
    onStateChanged: () => refreshTrayMenu(),
    onOpenMainSettings: (tab) => {
      triggerSystemUiAction('open-settings', `pet_open_settings_${tab}`)
    },
    onOpenPluginAction: (pluginId, actionId, payload, focusWindow) => {
      if (focusWindow !== false) {
        showMainWindow()
      }
      if (!mainWindow || mainWindow.isDestroyed()) return
      mainWindow.webContents.send('hotkeys:trigger', {
        bindingId: `pet_bubble_${pluginId}_${actionId || 'open'}`,
        targetKind: actionId ? 'plugin-action' : 'open-plugin',
        pluginId,
        actionId,
        payload,
        focusWindow: focusWindow !== false,
        source: 'manual',
        timestamp: Date.now()
      })
    },
    onBackgroundPluginAction: (pluginId, actionId, payload) => {
      return dispatchActionToBackgroundService(pluginId, actionId, payload)
    }
  })
  setTimeout(() => {
    void syncPluginBackgroundServices()
  }, 1200)

  app.on('activate', () => {
    showMainWindow()
  })
  })
}

app.on('before-quit', () => {
  isQuitting = true
})

app.on('will-quit', () => {
  if (tray && !tray.isDestroyed()) {
    tray.destroy()
    tray = null
  }
  disposeAllActiveRuns()
  disposeAllMediaJobs()
  disposePluginBackgroundServices()
  disposeAutomationService()
  disposeClipboardService()
  disposePetService()
  disposeLauncherService()
  disposeManagedBrowserService()
  disposeScreenshotService()
  disposeSelectionService()
  disposeHotkeyService()
  void disposeMcpService()
  stopAutoUpdater()
})

app.on('window-all-closed', () => {
  if (isQuitting && process.platform !== 'darwin') {
    app.quit()
  }
})
