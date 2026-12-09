const { app, BrowserWindow, ipcMain, protocol } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

const ROOT_DIR = path.resolve(__dirname, '..')
const PLUGINS_DIR = path.join(ROOT_DIR, 'plugins')
const RENDERER_INDEX = path.join(ROOT_DIR, 'out', 'renderer', 'index.html')
const PRELOAD_PATH = path.join(ROOT_DIR, 'out', 'preload', 'index.js')
const OUT_DIR = path.join(ROOT_DIR, 'scripts', 'hub-assets', 'screenshots')

fs.mkdirSync(OUT_DIR, { recursive: true })

app.disableHardwareAcceleration()

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'toolbox-media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true }
  },
  {
    scheme: 'toolbox-plugin',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
  }
])

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2'
}

function loadLocalPlugins() {
  const list = []
  for (const entry of fs.readdirSync(PLUGINS_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const dir = path.join(PLUGINS_DIR, entry.name)
    const mfPath = path.join(dir, 'manifest.json')
    if (!fs.existsSync(mfPath)) continue
    try {
      const m = JSON.parse(fs.readFileSync(mfPath, 'utf-8'))
      list.push({ ...m, source: 'external', dirPath: dir })
    } catch {
      // skip
    }
  }
  return list
}

function buildDemoPeaks(seed, count = 160) {
  const out = []
  let s = seed
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 0xffffffff
  }
  for (let i = 0; i < count; i++) {
    const t = i / count
    const phrase = Math.sin(t * Math.PI * 5.2 + seed) * 0.5 + 0.5
    const env = Math.sin(t * Math.PI) * 0.85 + 0.15
    const amp = 0.08 + phrase * env * (0.45 + rand() * 0.48)
    out.push(Number(Math.max(0.05, Math.min(0.98, amp)).toFixed(3)))
  }
  return out
}

const DEMO_VIRTUAL_MIC_CLIPS = [
  {
    id: 'vm_demo_1',
    name: '会议开场白（标准播音）',
    sourceName: 'meeting_intro.mp3',
    wavPath: 'C:/demo/meeting_intro.wav',
    durationSec: 18.4,
    sizeBytes: 3532800,
    peaks: buildDemoPeaks(11),
    trimStart: 1.2,
    trimEnd: 16.8,
    volume: 1.0,
    speed: 1.0,
    fx: 'normal',
    favorite: true,
    note: '',
    playCount: 16,
    addedAt: Date.now() - 86400000 * 2,
    ready: true
  },
  {
    id: 'vm_demo_2',
    name: '收到，马上安排上线',
    sourceName: 'roger_deploy.wav',
    wavPath: 'C:/demo/roger_deploy.wav',
    durationSec: 4.8,
    sizeBytes: 921600,
    peaks: buildDemoPeaks(29),
    trimStart: 0,
    trimEnd: 4.8,
    volume: 1.15,
    speed: 1.0,
    fx: 'radio',
    favorite: true,
    note: '',
    playCount: 24,
    addedAt: Date.now() - 86400000,
    ready: true
  },
  {
    id: 'vm_demo_3',
    name: '稍等一下，我在看日志',
    sourceName: 'checking_logs.m4a',
    wavPath: 'C:/demo/checking_logs.wav',
    durationSec: 6.2,
    sizeBytes: 1190400,
    peaks: buildDemoPeaks(47),
    trimStart: 0,
    trimEnd: 6.2,
    volume: 1.0,
    speed: 1.0,
    fx: 'phone',
    favorite: false,
    note: '',
    playCount: 9,
    addedAt: Date.now() - 3600000 * 6,
    ready: true
  },
  {
    id: 'vm_demo_4',
    name: '下班倒计时提示音',
    sourceName: 'countdown_bell.mp3',
    wavPath: 'C:/demo/countdown_bell.wav',
    durationSec: 12.6,
    sizeBytes: 2419200,
    peaks: buildDemoPeaks(83),
    trimStart: 0.5,
    trimEnd: 11.4,
    volume: 0.95,
    speed: 1.0,
    fx: 'bright',
    favorite: false,
    note: '',
    playCount: 5,
    addedAt: Date.now() - 3600000 * 2,
    ready: true
  }
]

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
  var currentTheme = 'dark';
  var seq = 0;

  // Showcase mock audio devices so virtual-mic displays a clean VB-Cable connected state
  if (navigator.mediaDevices) {
    navigator.mediaDevices.enumerateDevices = function () {
      return Promise.resolve([
        { deviceId: 'vb-cable-in', kind: 'audiooutput', label: 'CABLE Input (VB-Audio Virtual Cable)', groupId: 'g1' },
        { deviceId: 'headset-out', kind: 'audiooutput', label: '扬声器 (Studio Monitor Headphones)', groupId: 'g2' },
        { deviceId: 'vb-cable-out', kind: 'audioinput', label: 'CABLE Output (VB-Audio Virtual Cable)', groupId: 'g1' }
      ]);
    };
  }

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
    } else if (msg.type === 'theme') {
      applyTheme(msg.theme);
    }
  });

  function callHost(method, args) {
    return new Promise(function (resolve, reject) {
      var reqId = 'tb_' + (++seq) + '_' + Date.now();
      pending.set(reqId, { resolve: resolve, reject: reject });
      window.parent.postMessage({ __tb: true, type: 'request', reqId: reqId, method: method, args: args }, '*');
    });
  }

  window.toolboxPlugin = {
    runScript: function (input, options) { return callHost('runScript', { input: input || {}, options: options || {} }); },
    cancelRun: function () { return Promise.resolve({ ok: true }); },
    pickPath: function () { return Promise.resolve(null); },
    pickPaths: function () { return Promise.resolve([]); },
    startDrag: function () {},
    readTextFile: function () { return Promise.resolve({ ok: false }); },
    saveFile: function () { return Promise.resolve({ ok: true }); },
    copyText: function () { return Promise.resolve(true); },
    copyImage: function () { return Promise.resolve(true); },
    readClipboardImage: function () { return Promise.resolve({ ok: false }); },
    openPath: function () { return Promise.resolve(true); },
    showInFolder: function () { return Promise.resolve(true); },
    openExternal: function () { return Promise.resolve(true); },
    focusWindow: function () { return Promise.resolve(true); },
    minimizeWindow: function () { return Promise.resolve(true); },
    getMediaUrl: function (p) { return 'toolbox-media://local?path=' + encodeURIComponent(p); },
    getTheme: function () { return currentTheme; },
    onStream: function (cb) { streamListeners.add(cb); return function () { streamListeners.delete(cb); }; },
    onThemeChange: function (cb) { themeListeners.add(cb); return function () { themeListeners.delete(cb); }; },
    onFilesDrop: function (cb) { filesDropListeners.add(cb); return function () { filesDropListeners.delete(cb); }; },
    onAction: function (cb) { actionListeners.add(cb); return function () { actionListeners.delete(cb); }; },
    onMcpDataChanged: function (cb) { mcpDataListeners.add(cb); return function () { mcpDataListeners.delete(cb); }; },
    ai: {
      listProfiles: function () { return Promise.resolve({ defaultProfileId: 'ai_1', profiles: [] }); },
      chat: function () { return Promise.resolve({ ok: true, content: '' }); },
      openSettings: function () { return Promise.resolve(true); },
      onConfigChange: function (cb) { aiConfigListeners.add(cb); return function () { aiConfigListeners.delete(cb); }; }
    }
  };

  applyTheme('dark');
  window.parent.postMessage({ __tb: true, type: 'ready' }, '*');
})();
</script>
`

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function fetchLiveMarketPlugins() {
  try {
    const resp = await fetch('http://127.0.0.1:17890/api/market/plugins')
    const data = await resp.json()
    const list = Array.isArray(data.plugins) ? data.plugins : []
    // Provide clean showcase popularity order if downloads are small/equal
    const boost = {
      'ext-api-client': 48,
      'ext-virtual-mic': 39,
      'ext-oss-zip-uploader': 31,
      'ext-file-transfer-hub': 26,
      'ext-image-ocr': 22,
      'ext-rembg-matting': 19,
      'ext-daily-doc-autofill': 15,
      'ext-weekly-report-analyzer': 12
    }
    return list.map((p) => ({
      ...p,
      downloads: Math.max(p.downloads || 0, boost[p.id] || 6)
    }))
  } catch {
    return []
  }
}

async function main() {
  const plugins = loadLocalPlugins()
  const pluginById = new Map(plugins.map((p) => [p.id.toLowerCase(), p]))
  const marketPlugins = await fetchLiveMarketPlugins()
  const pkgVer = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8')).version || '0.1.17'

  protocol.handle('toolbox-plugin', (request) => {
    const u = new URL(request.url)
    let pluginId = decodeURIComponent(u.hostname).toLowerCase()
    let relPath = decodeURIComponent(u.pathname).replace(/^\/+/, '')
    if (pluginId === 'local') {
      const idx = relPath.indexOf('/')
      pluginId = decodeURIComponent(relPath.slice(0, idx)).toLowerCase()
      relPath = relPath.slice(idx + 1)
    }
    const plugin = pluginById.get(pluginId)
    if (!plugin) return new Response('Plugin not found', { status: 404 })
    const filePath = path.join(plugin.dirPath, relPath || plugin.entry || 'index.html')
    if (!fs.existsSync(filePath)) return new Response('File not found', { status: 404 })
    const ext = path.extname(filePath).toLowerCase()
    const mime = MIME_MAP[ext] || 'application/octet-stream'
    if (ext === '.html' || ext === '.htm') {
      let html = fs.readFileSync(filePath, 'utf-8')
      html = html.includes('<head>')
        ? html.replace('<head>', `<head>${PLUGIN_INJECTED_HEAD}`)
        : `${PLUGIN_INJECTED_HEAD}${html}`
      return new Response(html, { status: 200, headers: { 'Content-Type': mime } })
    }
    return new Response(fs.readFileSync(filePath), { status: 200, headers: { 'Content-Type': mime } })
  })

  // Register clean showcase IPC handlers
  ipcMain.handle('app:getSystemInfo', () => ({
    platform: 'win32',
    release: '10.0.22631',
    arch: 'x64',
    hostname: 'TOOLBOX-WORKSTATION',
    cpus: 16,
    cpuModel: 'AMD Ryzen 9 / Intel Core Ultra',
    totalMemMB: 32768,
    freeMemMB: 18420,
    uptimeSeconds: 14280,
    nodeVersion: process.versions.node,
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    appVersion: pkgVer,
    pluginsDir: 'C:\\ToolBox\\plugins',
    networkInterfaces: [{ name: 'Ethernet', address: '172.168.1.52', family: 'IPv4', internal: false }]
  }))
  ipcMain.handle('app:setThemeOverlay', () => true)
  ipcMain.handle('app:copyText', () => true)
  ipcMain.handle('app:openPath', () => true)
  ipcMain.handle('app:showInFolder', () => true)
  ipcMain.handle('app:openExternal', () => true)
  ipcMain.handle('app:focusWindow', () => true)
  ipcMain.handle('app:minimizeWindow', () => true)

  ipcMain.handle('python:getEnv', () => ({
    uvAvailable: true,
    uvVersion: 'uv 0.10.5',
    uvPath: 'resources/bin/uv.exe',
    pythonAvailable: true,
    pythonVersion: 'Python 3.12.8',
    pythonPath: 'C:/ToolBox/python/python.exe'
  }))

  ipcMain.handle('plugins:getNodeEnv', () => ({
    nodeVersion: process.versions.node,
    managerAvailable: true,
    managerName: 'pnpm',
    managerBundled: true,
    managerVersion: '10.28.2',
    managerPath: 'resources/bin/pnpm.exe',
    registry: 'https://registry.npmmirror.com',
    cacheDir: 'C:\\ToolBox\\node-deps',
    cachedEnvCount: 3,
    cacheSizeBytes: 18_400_000
  }))

  ipcMain.handle('plugins:listExternal', () => ({
    plugins,
    pluginsDir: 'C:\\ToolBox\\plugins',
    errors: []
  }))
  ipcMain.handle('plugins:reloadExternal', () => ({
    plugins,
    pluginsDir: 'C:\\ToolBox\\plugins',
    errors: []
  }))

  ipcMain.handle('plugins:runExternal', async (_ev, req) => {
    if (req.pluginId === 'ext-virtual-mic') {
      return {
        runId: req.runId,
        ok: true,
        durationMs: 12,
        stdout: '',
        stderr: '',
        engineUsed: 'node',
        result: {
          storeDir: 'C:\\ToolBox\\virtual-mic',
          ffmpegAvailable: true,
          clips: DEMO_VIRTUAL_MIC_CLIPS
        }
      }
    }
    if (req.pluginId === 'ext-api-client') {
      const sampleBody = JSON.stringify(
        {
          ok: true,
          service: 'ToolBox LAN Hub',
          version: pkgVer,
          runtime: { python: 'uv 0.10.5', node: 'pnpm 10.28.2', ffmpeg: 'ready' },
          marketplace: {
            total: marketPlugins.length,
            featured: [
              { id: 'ext-api-client', name: '接口测试工作台', version: '1.1.1', runtime: 'node' },
              { id: 'ext-virtual-mic', name: '虚拟麦克风语音台', version: '1.0.1', runtime: 'node' },
              { id: 'ext-oss-zip-uploader', name: '阿里云 OSS 批量上传', version: '1.0.2', runtime: 'node' }
            ]
          },
          mcp: { enabled: true, endpoint: 'http://127.0.0.1:17891/mcp', tools: 12 }
        },
        null,
        2
      )
      return {
        runId: req.runId,
        ok: true,
        durationMs: 28,
        stdout: '',
        stderr: '',
        engineUsed: 'node',
        result: {
          finalUrl: req.input?.url || 'http://172.168.1.52:17890/api/market/plugins',
          statusCode: 200,
          statusMessage: 'OK',
          httpVersion: '1.1',
          durationMs: 28,
          sizeBytes: Buffer.byteLength(sampleBody),
          wireSizeBytes: Buffer.byteLength(sampleBody),
          truncated: false,
          previewTruncated: false,
          savedTempPath: null,
          contentType: 'application/json; charset=utf-8',
          bodyKind: 'json',
          bodyText: sampleBody,
          headers: [
            { key: 'Content-Type', value: 'application/json; charset=utf-8' },
            { key: 'X-ToolBox-Hub', value: `v${pkgVer}` },
            { key: 'Cache-Control', value: 'no-store' }
          ],
          cookies: [],
          redirects: []
        }
      }
    }
    return { runId: req.runId, ok: true, durationMs: 10, stdout: '', stderr: '', result: {} }
  })

  ipcMain.handle('hub:getAuth', () => ({
    loggedIn: true,
    serverUrl: 'http://172.168.1.52:17890',
    user: {
      id: 'usr_showcase',
      username: 'toolbox',
      displayName: 'ToolBox Studio',
      bio: 'Team Productivity Hub',
      createdAt: '2026-12-01T00:00:00.000Z'
    }
  }))

  ipcMain.handle('hub:listMarketPlugins', (_ev, params = {}) => {
    let list = [...marketPlugins]
    if (params.category && params.category !== 'all') {
      list = list.filter((p) => p.category === params.category)
    }
    if (params.q) {
      const q = String(params.q).toLowerCase()
      list = list.filter((p) => `${p.name} ${p.description} ${p.id}`.toLowerCase().includes(q))
    }
    if (params.sort === 'popular') {
      list.sort((a, b) => (b.downloads || 0) - (a.downloads || 0))
    } else {
      list.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    }
    return { ok: true, plugins: list, total: list.length }
  })

  ipcMain.handle('updater:getStatus', () => ({
    state: 'idle',
    currentVersion: pkgVer,
    serverUrl: 'http://172.168.1.52:17890',
    autoDownload: true
  }))

  ipcMain.handle('hotkeys:getSnapshot', () => ({ bindings: [], statuses: {} }))
  ipcMain.handle('mcp:getSnapshot', () => ({
    config: { enabled: true, port: 17891, requireAuth: false, authToken: '', toolOverrides: {} },
    running: true,
    endpointUrl: 'http://127.0.0.1:17891/mcp',
    activeCalls: 0,
    connectedClients: 2,
    tools: [],
    enabledToolsCount: 12,
    totalToolsCount: 12,
    recentLogs: []
  }))
  ipcMain.handle('ai:getConfig', () => ({
    defaultProfileId: 'ai_demo',
    profiles: [
      {
        id: 'ai_demo',
        name: 'Claude / GPT-4o',
        provider: 'openai-compatible',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-showcase-demo-key',
        model: 'gpt-4o',
        models: ['gpt-4o', 'claude-sonnet-4'],
        enabled: true,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-09T00:00:00.000Z'
      }
    ]
  }))
  ipcMain.handle('media:checkFfmpeg', () => ({ available: true, path: 'resources/bin/ffmpeg.exe' }))

  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: {
      offscreen: true,
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false
    }
  })

  win.webContents.setFrameRate(60)
  await win.loadFile(RENDERER_INDEX)
  await sleep(700)

  // Seed 3 balanced curated favorites + clean dark theme
  await win.webContents.executeJavaScript(`
    localStorage.setItem('toolbox.theme.v1', 'dark');
    localStorage.setItem('toolbox.favorites.v1', JSON.stringify(['ext-api-client', 'ext-virtual-mic', 'ext-oss-zip-uploader']));
  `)
  await win.reload()
  await sleep(900)

  const injectFrameCss = async (isLight) => {
    await win.webContents.executeJavaScript(`
      (() => {
        let st = document.getElementById('tb-showcase-frame-css');
        if (!st) {
          st = document.createElement('style');
          st.id = 'tb-showcase-frame-css';
          document.head.appendChild(st);
        }
        st.textContent = \`
          html, body {
            background: transparent !important;
            overflow: hidden !important;
            width: 100vw !important;
            height: 100vh !important;
          }
          body {
            padding: 6px !important;
            box-sizing: border-box !important;
          }
          #root {
            width: 100% !important;
            height: 100% !important;
            border-radius: 18px !important;
            overflow: hidden !important;
            border: 1px solid ${isLight ? 'rgba(9, 9, 11, 0.14)' : 'rgba(255, 255, 255, 0.13)'} !important;
            box-shadow: inset 0 1px 0 ${isLight ? 'rgba(255,255,255,0.9)' : 'rgba(255,255,255,0.08)'} !important;
          }
          #root > div {
            height: 100% !important;
          }
        \`;
      })()
    `)
  }

  const captureAndVerify = async (fileName) => {
    await sleep(450)
    const img = await win.webContents.capturePage()
    const pngBuf = img.toPNG()
    const outPath = path.join(OUT_DIR, fileName)
    fs.writeFileSync(outPath, pngBuf)
    const bmp = img.toBitmap()
    const cornerAlpha = bmp[3]
    const size = img.getSize()
    console.log(`Captured ${fileName}: ${size.width}x${size.height}, ${(pngBuf.length / 1024).toFixed(1)} KB, cornerAlpha=${cornerAlpha}`)
    if (cornerAlpha !== 0) {
      throw new Error(`Expected transparent alpha=0 at corner for ${fileName}, got ${cornerAlpha}`)
    }
  }

  const clickButtonByText = async (needle) => {
    const ok = await win.webContents.executeJavaScript(`
      (() => {
        const btns = Array.from(document.querySelectorAll('button'));
        const hit = btns.find((b) => (b.textContent || '').includes(${JSON.stringify(needle)}));
        if (hit) { hit.click(); return true; }
        return false;
      })()
    `)
    if (!ok) throw new Error('Could not find button with text: ' + needle)
  }

  // 1. Home (Dark)
  await injectFrameCss(false)
  await captureAndVerify('home-dark.png')

  // 2. Marketplace (Popular sort showing Top 3 podium cards)
  await clickButtonByText('插件广场')
  await sleep(900)
  await clickButtonByText('热门').catch(() => {})
  await sleep(600)
  await captureAndVerify('marketplace.png')

  // 3. API Client Plugin v1.1.1 (multi-tab + live syntax-highlighted 200 OK JSON response)
  await clickButtonByText('接口测试工作台')
  await sleep(1600)
  for (const frame of win.webContents.mainFrame.frames) {
    if (frame.url && frame.url.includes('ext-api-client')) {
      await frame.executeJavaScript(`
        (() => {
          // Open the 2nd sample request in a new tab, then switch back to tab 1 and send
          const items = Array.from(document.querySelectorAll('.req-item'));
          if (items[1]) items[1].click();
          const tabs = Array.from(document.querySelectorAll('.wb-tab'));
          if (tabs[0]) tabs[0].click();
          const sendBtn = document.getElementById('sendBtn');
          if (sendBtn) sendBtn.click();
          return Boolean(sendBtn);
        })()
      `).catch(() => {})
    }
  }
  await sleep(1000)
  await captureAndVerify('api-client.png')

  // 4. Virtual Mic Plugin v1.0.1 (with curated demo waveforms & VB-Cable connected)
  await clickButtonByText('虚拟麦克风语音台')
  await sleep(1600)
  await captureAndVerify('virtual-mic.png')

  // 5. Home (Light Mode)
  await clickButtonByText('工作台')
  await sleep(500)
  await win.webContents.executeJavaScript(`
    (() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) =>
        (b.getAttribute('title') || '').includes('主题') || (b.getAttribute('title') || '').includes('浅色')
      );
      if (btn) btn.click();
      else document.documentElement.classList.remove('dark');
    })()
  `)
  await injectFrameCss(true)
  await sleep(700)
  await captureAndVerify('home-light.png')

  console.log('ALL 5 transparent showcase screenshots captured successfully!')
  app.quit()
}

app.whenReady().then(main).catch((err) => {
  console.error(err)
  app.exit(1)
})
