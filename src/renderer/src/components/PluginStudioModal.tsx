import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Check,
  Download,
  FileArchive,
  FolderOpen,
  Package,
  Sparkles,
  Trash2,
  Upload,
  X
} from 'lucide-react'
import type { PluginManifest, PluginPackagePreview } from '@shared/types'
import { cn } from '../lib/cn'
import { getPluginIcon } from '../lib/icons'
import { CodeEditor } from './CodeEditor'
import {
  Button,
  CopyButton,
  Input,
  Kbd,
  RuntimeBadge,
  SegmentedControl
} from './ui'

export type StudioTab = 'prompt' | 'install' | 'export'
type PromptDeliveryMode = 'agent' | 'chat'
type PromptArchMode = 'custom-py' | 'custom-web' | 'custom-node' | 'schema-py'

interface PluginStudioModalProps {
  open: boolean
  initialTab?: StudioTab
  pendingDropPreview?: PluginPackagePreview | null
  externalPlugins: PluginManifest[]
  onClose: () => void
  onInstalled: (pluginId: string, pluginName: string) => Promise<void>
  onUninstalled: (pluginId: string) => Promise<void>
}

const VALID_ICONS =
  'Activity, AudioLines, Binary, Braces, Clapperboard, Code2, Cpu, Database, FileCode2, FileText, Film, FolderOpen, Globe, Hash, Image, KeyRound, Layers, Mic, Monitor, Music, Network, Palette, Puzzle, Regex, Scissors, Search, Server, Shield, Sparkles, Terminal, Video, Wand2, Wrench'

function buildCustomUiSpec(hasBackend: boolean): string {
  const backendBridgeDoc = hasBackend
    ? `  - \`window.toolboxPlugin.runScript(input, options?)\` -> \`Promise<{ ok, result, stdout, stderr, error, durationMs, engineUsed, cancelled }>\`
    调用本插件后端脚本（stdin 传入 JSON \`input\`，脚本输出 \`__TOOLBOX_RESULT__:{...}\` 会解析到 \`result\`）。\`options\` 可选 \`{ engine?: "auto" | "uv" | "python", aiProfileId?: string }\`（当 \`manifest.usesAi === true\` 时可通过 \`aiProfileId\` 指定注入哪套全局 AI 配置）。
  - \`window.toolboxPlugin.cancelRun()\` -> \`Promise<boolean>\` 中止当前运行中的后端脚本。
  - \`window.toolboxPlugin.onStream(cb)\` -> \`unsubscribe\` 实时监听后端日志：\`cb({ runId, stream: "stdout"|"stderr"|"system", data, timestamp })\`。`
    : `  - 本插件为纯前端 Web 插件（无需后端脚本），所有计算与渲染直接在页面 JS / Canvas / WebAssembly 中完成（如需调用大模型，可直接走下方宿主托管网关 \`window.toolboxPlugin.ai.chat(...)\`，无需自建后端且无 CORS 限制）。`

  return `## 自定义 UI 运行环境与宿主 SDK（无 UI 限制）
宿主通过隔离协议加载 \`manifest.entry\`（默认 \`index.html\`），你可以自由构建任意复杂交互界面（分栏编辑器、拖拽画布、Canvas/SVG 图表、实时音视频预览、多步骤向导、局部状态持久化 \`localStorage\` 等），也可以拆分多个本地文件并用相对路径（\`./app.js\`、\`./style.css\`）引用。

### 1. 宿主自动注入的主题 CSS 变量（明暗模式实时联动）
HTML 加载时宿主会自动注入 \`<style id="toolbox-host-theme">\` 并在暗色模式为 \`<html>\` 切换 \`.dark\` 类。请优先使用以下 CSS 变量保持与桌面宿主一致的精致单色工业风格（勿使用刺眼紫蓝渐变，勿依赖外部 CDN 以便离线运行）：
- \`--tb-bg\`（主画布背景）、\`--tb-surface\`（卡片表面）、\`--tb-surface-2\`（次级面板/悬停）、\`--tb-code-bg\`（输入框/代码区底色）
- \`--tb-border\`（细边框）、\`--tb-border-strong\`（强调边框）
- \`--tb-text\`（主文字）、\`--tb-text-2\`（次级文字）、\`--tb-text-3\`（弱化文字）
- \`--tb-btn-bg\` / \`--tb-btn-fg\`（主按钮底色与前景色）、\`--tb-accent\`（点缀色）

### 2. 宿主自动注入的全局 Bridge SDK：\`window.toolboxPlugin\`
（注意：请勿访问 \`window.parent\`，所有原生能力均通过 \`window.toolboxPlugin\` 异步调用）
${backendBridgeDoc}
  - \`window.toolboxPlugin.pickPath({ title?, mode?: "file" | "directory", filters?: [{ name, extensions }] })\` -> \`Promise<string | null>\` 打开原生文件/目录选择器（\`extensions\` 不含点，如 \`["png", "jpg"]\`）。
  - \`window.toolboxPlugin.pickPaths({ title?, mode?: "file" | "directory", filters? })\` -> \`Promise<string[]>\` 多选本地文件或目录。
  - \`window.toolboxPlugin.onFilesDrop(cb)\` -> \`unsubscribe\` 订阅从系统资源管理器拖入插件窗口的真实本地绝对路径数组 \`cb(paths: string[])\`（零复制直接拿到路径）。
  - \`window.toolboxPlugin.startDrag(filePaths: string | string[])\` -> 发起系统原生 OLE 文件向外拖拽（用户可直接从插件卡片将本地文件拖进微信、浏览器或桌面）。
  - \`window.toolboxPlugin.readTextFile(filePath)\` -> \`Promise<{ ok, content?, error? }>\` 读取本地 UTF-8 文本文件。
  - \`window.toolboxPlugin.saveFile({ text? | dataBase64? | dataUrl?, defaultName, defaultDir?, silent?, filters? })\` -> \`Promise<{ ok, canceled?, filePath?, error? }>\` 弹出系统保存框并写入文本或二进制文件（支持直接传 \`text\`、纯 Base64 或 Canvas \`dataUrl\`）。
  - \`window.toolboxPlugin.copyText(text)\` -> \`Promise<boolean>\` 复制文本到系统剪贴板。
  - \`window.toolboxPlugin.copyImage(dataUrl)\` -> \`Promise<boolean>\` 复制 PNG/JPEG DataURL 图片到系统剪贴板。
  - \`window.toolboxPlugin.readClipboardImage()\` -> \`Promise<string | null>\` 读取系统剪贴板中的图片并返回 PNG DataURL（无图片时返回 \`null\`）。
  - \`window.toolboxPlugin.openPath(targetPath)\` -> \`Promise<string>\` 用系统默认程序打开文件或目录。
  - \`window.toolboxPlugin.showInFolder(targetPath)\` -> \`Promise<boolean>\` 在资源管理器中定位文件。
  - \`window.toolboxPlugin.focusWindow()\` -> \`Promise<boolean>\` 主动将 ToolBox 主窗口恢复置顶并切到本插件 Tab（非常适合“热键触发时 \`focusWindow: false\` 不挡屏幕直接截屏/采集，完成后再调用 \`focusWindow()\` 弹出结果，取消则全程不打扰”的场景）。
  - \`window.toolboxPlugin.minimizeWindow()\` -> \`Promise<boolean>\` 将 ToolBox 主窗口最小化。
  - \`window.toolboxPlugin.getMediaUrl(localFilePath)\` -> \`string\` 将本地图片/视频/音频绝对路径转为可直接在 \`<img>\` / \`<video>\` / \`<audio>\` 中播放的 \`toolbox-media://\` URL。
  - \`window.toolboxPlugin.getTheme()\` -> \`"dark" | "light"\`；\`window.toolboxPlugin.onThemeChange(cb)\` -> \`unsubscribe\`。
  - \`window.toolboxPlugin.onAction(cb)\` -> \`unsubscribe\` 订阅宿主全局热键 / \`Ctrl+K\` 触发的无参动作：\`cb(actionId, payload)\`（与 \`manifest.json\` 中的 \`actions\` 对应；即使插件刚打开也会自动补发）。
  - \`window.toolboxPlugin.onMcpDataChanged(cb)\` -> \`unsubscribe\` 当外部 AI 通过 MCP 调用了本插件的非只读工具并修改数据后触发，插件界面可借此自动刷新展示。
  - \`window.toolboxPlugin.ai.listProfiles()\` -> \`Promise<{ defaultProfileId: string | null, profiles: Array<{ id, name, provider, baseUrl, model, models, hasApiKey, apiKeyMasked, tags, enabled, isDefault }> }>\` 获取用户在「设置 → AI 配置」中启用的全局多 AI 配置清单（已脱敏，不含明文 API Key）。
  - \`window.toolboxPlugin.ai.chat({ profileId?, model?, messages, temperature?, maxTokens?, reasoningEffort?: "none" | "minimal" | "low" | "medium" | "high" | "xhigh", responseFormat?: "text" | "json", tools?, toolChoice?, timeoutMs? })\` -> \`Promise<{ ok, content?, toolCalls?, model?, profileId?, profileName?, provider?, usage?, durationMs, error? }>\` 通过宿主主进程统一调用大模型（API Key 永不离开主进程，自动适配 \`openai-compatible\` / \`anthropic\` / \`gemini\` 三类协议及各厂商思考强度参数与 function calling，\`messages\` 支持标准 OpenAI 格式及多模态 \`{ type: "image_url", image_url: { url: "data:image/png;base64,..." } }\`）。
  - \`window.toolboxPlugin.ai.openSettings()\` -> \`Promise<boolean>\` 直接跳转到 ToolBox「设置 → AI 配置」页面，方便用户在未配置模型时一键添加。
  - \`window.toolboxPlugin.ai.onConfigChange(cb)\` -> \`unsubscribe\` 监听用户在设置中增删改全局 AI 配置，实时刷新插件内的模型下拉框。
  - \`window.toolboxPlugin.secrets.{set(key, value), get(key), has(key), delete(key), listKeys()}\` -> 基于操作系统原生密钥库（Windows DPAPI / macOS Keychain）的插件隔离加密保险箱，适合存 Token / Cookie / 密码 / AK-SK（严禁再明文存 \`localStorage\`）。
  - \`window.toolboxPlugin.storage.{get(key), set(key, value, meta?), delete(key), list(options?), search(query, options?)}\` -> 统一命名空间持久化 KV 数据层与全文检索（\`meta\` 支持 \`{ title?, tags?, searchableText? }\`）；存入的数据会自动纳入「设置 → 存储与备份」加密备份，并支持全局命令面板（\`Alt+Space\` 输入 \`kv 关键词\`）一键检索。
  - \`window.toolboxPlugin.transfer.{listTargets(payload?), send(targetId, payload), onReceive(cb)}\` -> 跨插件「发送到（Send To）」数据总线，支持在插件间直接流转文本 / JSON / 图片 DataURL / 本地文件路径；若在 \`manifest.json\` 中声明 \`"accepts": ["text", "json", "file", "image", "url"]\`，本插件将自动出现在剪贴板、截图、命令面板与其他插件的「发送到」菜单中，并支持 \`toolbox://open/<pluginId>\` 深链唤起。
  - \`window.toolboxPlugin.jobs.{create(input), update(jobId, patch), complete(jobId, result?), fail(jobId, error)}\` -> 将耗时批处理/下载/转换任务接入主窗口底栏统一的「后台任务中心」，展示进度条、阶段提示与可一键打开的产出文件（后台完成或失败时若开启桌宠会自动由宠物播报）。
  - \`window.toolboxPlugin.browser.{listProfiles(), listTabs(profileId?), openPage(url, options?), readText(options?), evalJs(expression, options?), click(selector, options?), fill(selector, value, options?), screenshot(options?)}\` -> 复用 ToolBox「设置 → 托管浏览器」的共享持久化 Chromium/Edge CDP 会话池（零打包、无需安装 Playwright/Puppeteer，直接复用用户已登录的内网/办公系统 Cookie；\`options\` 均可传 \`profileId\` 默认 \`"default"\` 与 \`tabId\`）。
  - \`window.toolboxPlugin.pet.{notify(options), speak(text, options?), react(options), dismissBubble(), getStatus()}\` -> 让桌面宠物弹出互动气泡、切换表情/动作（支持队列、防刷屏限流、同会话折叠 \`collapseKey\`、隐私模式自动脱敏 \`sensitive: true\` 或 \`tone: "message"\`，且桌宠未开启时自动降级系统通知）：
    - \`notify({ title?, text, sensitive?, tone?: "info"|"success"|"warning"|"error"|"message", expression?, anim?, durationMs?, priority?: "normal"|"high", collapseKey?, fallbackToSystemNotification?, actions?: [{ id, label, kind?: "plugin-action"|"open-plugin"|"open-path"|"show-in-folder"|"open-url"|"dismiss", actionId?, payload?, targetPath?, url?, focusWindow?, primary? }] })\`（最多 2 个操作按钮；点击 \`plugin-action\` 会自动带 \`payload\` 回调 \`onAction(actionId, payload)\` 或后台常驻服务）。
    - \`react({ expression?, anim?, durationMs? })\` 仅触发表情/动作不弹气泡；\`getStatus()\` 查询桌宠是否开启、当前宠物名、隐私模式及本插件是否被静音。
  - \`window.toolboxPlugin.background.{call(method, params?, timeoutMs?), onEvent(cb), getStatus()}\` -> 与本插件在 \`manifest.json\` 中声明的 \`backgroundScript\` 常驻后台服务进行双向 RPC 通信，并实时订阅后台推送事件 \`cb(eventName, data)\`。

### 3. 强制约定：调用大模型的插件必须优先复用 ToolBox 全局 AI 配置
如果本插件需要调用 LLM / 视觉多模态模型（如翻译、总结、润色、结构化提取、识图等），请**严格遵守以下约定**：
1. **禁止要求用户重复手填 API Key**：优先读取 \`window.toolboxPlugin.ai.listProfiles()\` 提供「跟随全局默认」及各已配模型的下拉选择器，并附带「管理全局 AI」按钮调用 \`window.toolboxPlugin.ai.openSettings()\`（仅在需要兼容老版本或独立配置时才提供可选的折叠式手动配置兜底）。
2. **前端优先走托管网关**：常规对话/翻译/识图直接调用 \`window.toolboxPlugin.ai.chat(...)\`，零 CORS、免写多厂商协议适配、密钥零外泄。
3. **后端直连必须声明 \`"usesAi": true\`**：仅当 Python/Node 后端脚本需要自己直接请求 LLM API 时，才在 \`manifest.json\` 中设置 \`"usesAi": true\`，宿主会在运行后端脚本时按 \`runScript(input, { aiProfileId })\`（或全局默认）自动注入环境变量 \`TOOLBOX_AI_BASE_URL\`、\`TOOLBOX_AI_API_KEY\`、\`TOOLBOX_AI_MODEL\`、\`TOOLBOX_AI_PROVIDER\`、\`TOOLBOX_AI_REASONING_EFFORT\`、\`TOOLBOX_AI_HEADERS_JSON\`、\`TOOLBOX_AI_PROFILES_JSON\`。
4. **安全红线**：后端脚本严禁将 \`TOOLBOX_AI_API_KEY\` 打印到 \`stdout\` / \`stderr\` 或写入 \`__TOOLBOX_RESULT__\`。

### 4. 可选：声明无参外部调用动作（支持系统全局热键绑定）
若本插件存在无需手填参数即可一键触发的快捷功能，请在 \`manifest.json\` 中添加 \`actions\` 数组：
- \`mode: "ui"\`：按热键后宿主自动挂载插件并通过 \`window.toolboxPlugin.onAction(actionId)\` 触发。若该动作需要先截屏或采集桌面画面，**强烈建议设 \`"focusWindow": false\`**（避免主窗口挡住屏幕），等拿到结果后再主动调用 \`window.toolboxPlugin.focusWindow()\` 弹出界面展示结果！
- \`mode: "background"\`：不弹窗口，宿主直接以 \`defaultInput\` 静默运行后端脚本；若设置 \`copyResultField\`（如 \`"fullText"\`），完成后自动把 \`result[copyResultField]\` 复制到剪贴板并弹系统通知。

### 5. 可选：向外部 AI 暴露 MCP 工具（\`manifest.mcpTools\`，仅 python / node 插件）
ToolBox 内置本地 MCP Streamable HTTP 服务（\`127.0.0.1:17891/mcp\`）。若本插件有适合外部 AI（Cursor / Claude Code / Antigravity / Codex）直接调用的无头能力，可在 \`manifest.json\` 添加 \`mcpTools\` 数组：
- 每项包含 \`name\`（英文下划线短名，宿主自动加前缀 \`<pluginSlug>__<name>\`）、\`title\`、\`description\`、\`inputSchema\`（标准 JSON Schema object；或表单插件可设 \`fromUiSchema: true\`）、可选 \`fixedInput\`（锁定如 \`{ "action": "list" }\` 防止 AI 篡改）、\`readOnly\`（\`true\` 只读默认开启，\`false\` 写操作需用户在设置勾选后放行）、可选 \`destructive\` / \`timeoutMs\`。
- 后端脚本可直接复用现有 \`pythonScript\` / \`nodeScript\`，无需额外重写；若需返回图片给多模态 AI，可在 \`__TOOLBOX_RESULT__\` 对象中包含 \`_mcpContent: [{ type: "image", data: base64, mimeType: "image/png" }]\`。

### 6. 可选：平台总线与全局命令面板集成（\`manifest.accepts\` & \`manifest.quickActions\`）
- \`"accepts": ["text" | "json" | "url" | "file" | "image"]\`：声明后本插件会自动注册到全局「发送到（Send To）」目标清单，用户可在剪贴板、区域截图、命令面板或其他插件一键把数据送入本插件，并在 \`window.toolboxPlugin.transfer.onReceive(payload => ...)\` 中接收处理。
- \`"quickActions": [{ "id": "...", "name": "...", "description": "...", "keywords": ["..."], "actionId": "..." }]\`：声明后会直接出现在全局命令面板（\`Alt+Space\`）的实时搜索结果中。

### 7. 可选：后台常驻服务（\`manifest.backgroundScript\`，适用于聊天消息监听 / WebSocket / 定时轮询）
若插件需要在用户关闭/切换插件页面甚至隐藏主窗口到托盘后依然持续运行并随时通过桌面宠物播报消息，可在 \`manifest.json\` 中添加 \`"backgroundScript": "background.mjs"\`（可选 \`"backgroundAutoStart": true\`，默认 \`true\`）。宿主会以隔离 Node 进程托管该脚本，并通过 \`stdin\` / \`stdout\` 按行 JSON（NDJSON）通信：
- 宿主发给脚本（按行读 \`process.stdin\`）：\`{ "type": "init", "pluginId", "pluginName", "pluginDir", "dataDir" }\`、\`{ "type": "action", "actionId", "payload" }\`（用户点击宠物气泡按钮时触发，若按钮设 \`focusWindow: false\` 可全程静默处理不弹主窗口）、\`{ "type": "rpc", "id", "method", "params" }\`（前端调 \`background.call\` 时触发，脚本回 \`{ "type": "rpc-response", "id", "ok": true, "result" }\`）、\`{ "type": "shutdown" }\`。
- 脚本调宿主（按行写 \`process.stdout\`）：\`{ "type": "call", "id": "c1", "method": "pet.notify" | "pet.react" | "pet.getStatus" | "storage.get" | "storage.set" | "storage.delete" | "storage.list" | "secrets.get" | "secrets.has" | "secrets.listKeys" | "jobs.create" | "jobs.update" | "jobs.complete" | "jobs.fail" | "ui.emit", "params": { ... } }\`，宿主回 \`{ "type": "call-response", "id": "c1", "ok": true, "result" }\`。`
}

function buildBackendSpec(kind: 'python' | 'node'): string {
  if (kind === 'python') {
    return `## Python 后端脚本协议（\`main.py\` + 内置 \`uv\`）
- 宿主已内置 \`uv\`、MSVC C++ 运行库 DLL 及 \`ffmpeg\` / \`ffprobe\`（均已注入 \`PATH\`，可直接 \`subprocess.run(["ffmpeg", ...])\`），并默认开启国内 PyPI 与便携 Python 镜像加速，无需用户手动配环境。
- \`main.py\` 顶部**必须**声明 PEP 723 依赖头（只用标准库时 \`dependencies = []\`），宿主以 \`uv run --no-project main.py\` 隔离运行并自动安装第三方包（如 \`pillow\`、\`pymupdf\`、\`pypdf\`、\`openpyxl\`、\`pandas\` 等）：
  \`\`\`python
  # /// script
  # requires-python = ">=3.11"
  # dependencies = []
  # ///
  \`\`\`
- 入口先强制 UTF-8，避免 Windows 乱码：
  \`\`\`python
  import json, sys
  sys.stdin.reconfigure(encoding="utf-8")
  sys.stdout.reconfigure(encoding="utf-8")
  sys.stderr.reconfigure(encoding="utf-8")
  payload = json.loads(sys.stdin.read() or "{}")
  \`\`\`
- 实时进度日志用 \`print("正在处理 1/10...", flush=True)\` 输出；异常信息写入 \`sys.stderr\` 并 \`sys.exit(1)\`。
- **严禁吞掉底层异常**：捕获 \`ImportError\` / \`OSError\` / 运行异常时，必须把原始异常详情（如 \`f"{type(exc).__name__}: {exc}"\`）一起打印到 \`stderr\`，不要只输出模糊提示，方便跨机排障。
- **结构化返回值**：最后一行必须打印 \`print("__TOOLBOX_RESULT__:" + json.dumps(result_dict, ensure_ascii=False))\`，宿主会自动解析为 \`result\` 对象。
- **通过桌面宠物播报进度或结果**：脚本执行过程中可随时打印 \`print("__TOOLBOX_EVENT__:" + json.dumps({"type":"pet.notify","title":"进度提醒","text":"已完成！","tone":"success"}, ensure_ascii=False), flush=True)\` 实时让宠物说话（也可在最终 \`__TOOLBOX_RESULT__\` 对象中携带 \`petNotify\` 或 \`petSpeak\` 字段，宿主会自动播报）。
- **使用全局 AI 配置（当 \`manifest.usesAi === true\` 时）**：宿主会自动注入环境变量 \`TOOLBOX_AI_BASE_URL\`、\`TOOLBOX_AI_API_KEY\`、\`TOOLBOX_AI_MODEL\`、\`TOOLBOX_AI_PROVIDER\`（\`openai-compatible\` | \`anthropic\` | \`gemini\`）、\`TOOLBOX_AI_PROFILE_ID\`、\`TOOLBOX_AI_HEADERS_JSON\`；脚本优先读取这些环境变量，严禁把 \`TOOLBOX_AI_API_KEY\` 输出到日志或返回值。`
  }

  return `## Node.js 后端脚本协议（\`main.mjs\`，Node 22 ESM + 内置 \`pnpm\` 按需依赖托管）
- 宿主以 \`ELECTRON_RUN_AS_NODE=1\` 隔离进程运行 \`main.mjs\`，原生支持 Node.js 22 全部内置模块（\`node:fs/promises\`、\`node:path\`、\`node:crypto\`、\`node:child_process\` 等）以及内置 \`ffmpeg\` / \`ffprobe\`。
- **第三方 npm 依赖按需自动安装**：简单工具推荐零依赖开箱秒跑；若确实需要第三方 npm 包（如 \`ali-oss\`、\`marked\`、\`xlsx\`、\`sharp\` 等），只需在 \`manifest.json\` 中声明 \`"nodeDependencies": { "marked": "^15.0.0" }\`（或在插件目录附带 \`package.json\` 的 \`dependencies\`），**不要打包 \`node_modules/\`**。宿主首次运行会自动使用内置 \`pnpm\`（走国内 \`npmmirror\` 镜像）在独立缓存目录安装并通过目录联接挂载给 \`main.mjs\`，后续运行秒级复用。
- 从 \`process.stdin\` 读取完整 UTF-8 JSON 字符串并 \`JSON.parse\`：
  \`\`\`js
  let raw = ''
  for await (const chunk of process.stdin) raw += chunk
  const payload = JSON.parse(raw || '{}')
  \`\`\`
- 实时日志用 \`console.log(...)\` 输出；错误写 \`console.error(...)\` 并 \`process.exit(1)\`。
- **结构化返回值**：最后一行必须打印 \`console.log("__TOOLBOX_RESULT__:" + JSON.stringify(resultObj))\`。
- **通过桌面宠物播报进度或结果**：脚本可随时输出 \`console.log("__TOOLBOX_EVENT__:" + JSON.stringify({ type: "pet.notify", title: "完成", text: "全部处理完毕！", tone: "success" }))\`，或在最终 \`resultObj\` 中附带 \`petNotify\` / \`petSpeak\` 字段让宠物自动播报。
- **使用全局 AI 配置（当 \`manifest.usesAi === true\` 时）**：宿主自动注入 \`process.env.TOOLBOX_AI_BASE_URL\` / \`TOOLBOX_AI_API_KEY\` / \`TOOLBOX_AI_MODEL\` / \`TOOLBOX_AI_PROVIDER\` / \`TOOLBOX_AI_HEADERS_JSON\`，严禁在日志或结果中泄露 \`TOOLBOX_AI_API_KEY\`。`
}

function buildExampleSkeleton(arch: PromptArchMode): string {
  if (arch === 'custom-py') {
    return `## 最小可运行参考骨架（自定义 UI + Python）
\`manifest.json\`:
\`\`\`json
{
  "id": "ext-demo-tool",
  "name": "示例工具",
  "description": "一句话说明功能",
  "version": "1.0.0",
  "category": "python",
  "runtime": "python",
  "icon": "Sparkles",
  "keywords": ["demo", "tool"],
  "entry": "index.html",
  "pythonScript": "main.py",
  "actions": [
    {
      "id": "quick-run",
      "name": "一键快捷执行",
      "description": "支持在应用设置中绑定系统全局热键",
      "mode": "ui",
      "focusWindow": true
    }
  ]
}
\`\`\`
\`index.html\` 核心调用示例：
\`\`\`js
const filePath = await window.toolboxPlugin.pickPath({ title: '选择文件', mode: 'file' })
const off = window.toolboxPlugin.onStream((ev) => appendLog(ev.data))
const res = await window.toolboxPlugin.runScript({ action: 'process', filePath })
off()
if (res.ok) renderResult(res.result)
else showError(res.error)

// 响应全局热键 / Ctrl+K 触发的无参快捷动作
window.toolboxPlugin.onAction((actionId) => {
  if (actionId === 'quick-run') handleQuickRun()
})
\`\`\``
  }

  if (arch === 'custom-web') {
    return `## 最小可运行参考骨架（自定义纯前端 Web UI）
\`manifest.json\`:
\`\`\`json
{
  "id": "ext-demo-web",
  "name": "示例前端工具",
  "description": "一句话说明功能",
  "version": "1.0.0",
  "category": "developer",
  "runtime": "web",
  "icon": "Palette",
  "keywords": ["demo", "web"],
  "entry": "index.html"
}
\`\`\`
\`index.html\` 可直接调用 \`window.toolboxPlugin.copyText(str)\`、\`window.toolboxPlugin.saveFile({ text, defaultName: "out.txt" })\`、\`window.toolboxPlugin.pickPath(...)\`、\`window.toolboxPlugin.readTextFile(path)\`。`
  }

  if (arch === 'custom-node') {
    return `## 最小可运行参考骨架（自定义 UI + Node.js）
\`manifest.json\`:
\`\`\`json
{
  "id": "ext-demo-node",
  "name": "示例 Node 工具",
  "description": "一句话说明功能",
  "version": "1.0.0",
  "category": "utility",
  "runtime": "node",
  "icon": "Terminal",
  "keywords": ["demo", "node"],
  "entry": "index.html",
  "nodeScript": "main.mjs"
}
\`\`\`
\`index.html\` 通过 \`window.toolboxPlugin.runScript({ ... })\` 调用 \`main.mjs\`，通过 \`onStream\` 实时接收日志。`
  }

  return `## 声明式表单 \`uiSchema\` 规范（免写前端）
\`\`\`json
{
  "id": "ext-demo-form",
  "name": "示例表单工具",
  "description": "一句话说明功能",
  "version": "1.0.0",
  "category": "python",
  "runtime": "python",
  "icon": "Sparkles",
  "keywords": ["demo", "python"],
  "pythonScript": "main.py",
  "uiSchema": {
    "submitLabel": "开始执行",
    "outputMode": "cards",
    "fields": [
      { "key": "filePath", "label": "输入文件", "type": "file", "required": true, "accept": ["pdf", "txt"] },
      { "key": "mode", "label": "模式", "type": "select", "defaultValue": "fast", "options": [{ "label": "快速", "value": "fast" }, { "label": "精确", "value": "accurate" }] },
      { "key": "overwrite", "label": "覆盖输出", "type": "boolean", "defaultValue": false }
    ]
  }
}
\`\`\`
- \`uiSchema.outputMode\`：仅允许 \`"cards"\`（扁平指标卡 + 嵌套 JSON） | \`"json"\` | \`"text"\` | \`"auto"\`。
- \`uiSchema.fields[].type\`：仅允许 \`"text"\` | \`"textarea"\` | \`"number"\` | \`"select"\` | \`"boolean"\` | \`"file"\` | \`"directory"\`。
- **可选全局热键无参动作（\`actions\`）**：若插件支持无需手填参数的快捷调用，可在 \`manifest.json\` 中增加 \`actions\` 数组（如 \`{ "id": "quick-run", "name": "后台快捷执行", "mode": "background", "defaultInput": { ... }, "copyResultField": "text", "focusWindow": false }\`），用户即可在 ToolBox「设置 → 热键」中绑定系统全局热键。`
}

function buildDeliverySpec(delivery: PromptDeliveryMode, arch: PromptArchMode): string {
  const fileList =
    arch === 'custom-py'
      ? '`manifest.json`、`index.html`（可拆分 `./app.js` / `./style.css`）、`main.py`'
      : arch === 'custom-web'
        ? '`manifest.json`、`index.html`（可拆分 `./app.js` / `./style.css`）'
        : arch === 'custom-node'
          ? '`manifest.json`、`index.html`（可拆分 `./app.js` / `./style.css`）、`main.mjs`'
          : '`manifest.json`、`main.py`'

  const smokeTestLine =
    arch === 'custom-py' || arch === 'schema-py'
      ? `2. **本地自检后端脚本**：用构造的样例 JSON 通过 stdin 试跑 \`main.py\`（\`uv run --no-project main.py\` 或 \`python main.py\`），确认退出码为 0 且输出合法的 \`__TOOLBOX_RESULT__:{...}\` 行。`
      : arch === 'custom-node'
        ? `2. **本地自检后端脚本**：用样例 JSON 通过 stdin 试跑 \`node main.mjs\`，确认退出码为 0 且输出合法的 \`__TOOLBOX_RESULT__:{...}\`。`
        : `2. **静态自检**：确认 \`manifest.json\` 是合法 JSON、\`index.html\` 中没有外部 CDN 链接且无明显 JS 语法错误。`

  if (delivery === 'agent') {
    return `## 交付方式：直接生成可拖入安装的 \`.tbplugin\` 插件包
你具备本地文件写入与命令行执行能力，请按以下步骤完整交付：
1. 在当前工作目录创建插件源码文件夹 \`./<plugin-id>/\`，写入全部完整文件（${fileList}），禁止省略代码或留 TODO。
${smokeTestLine}
3. **直接打包生成 \`.tbplugin\` 文件**（\`.tbplugin\` 本质是根目录包含 \`manifest.json\` 的标准 ZIP 压缩包，排除 \`__pycache__\` / \`.venv\` / \`node_modules\` / \`.git\`）。请直接运行以下打包命令生成 \`./<plugin-id>-v1.0.0.tbplugin\`：
\`\`\`bash
python -c "import json, pathlib, zipfile; d=pathlib.Path('<plugin-id>'); m=json.loads((d/'manifest.json').read_text('utf-8')); out=pathlib.Path(f\"{m['id']}-v{m.get('version','1.0.0')}.tbplugin\"); skip={'__pycache__','.venv','venv','node_modules','.git'}; zf=zipfile.ZipFile(out,'w',zipfile.ZIP_DEFLATED); [zf.write(p, p.relative_to(d).as_posix()) for p in sorted(d.rglob('*')) if p.is_file() and not any(part in skip for part in p.relative_to(d).parts)]; zf.close(); print('PACKAGED:', out.resolve(), out.stat().st_size, 'bytes')"
\`\`\`
4. 校验生成的 \`.tbplugin\` 压缩包根目录确实包含 \`manifest.json\` 及所有入口文件，最后在回复中明确给出 \`.tbplugin\` 文件的完整路径，我直接把它拖进 ToolBox 窗口即可一键热加载安装！`
  }

  const exampleBlocks =
    arch === 'custom-py'
      ? `<!-- FILE: manifest.json -->
\`\`\`json
{ ... }
\`\`\`

<!-- FILE: index.html -->
\`\`\`html
<!doctype html>
...
\`\`\`

<!-- FILE: main.py -->
\`\`\`python
# /// script
...
\`\`\``
      : arch === 'custom-web'
        ? `<!-- FILE: manifest.json -->
\`\`\`json
{ ... }
\`\`\`

<!-- FILE: index.html -->
\`\`\`html
<!doctype html>
...
\`\`\``
        : arch === 'custom-node'
          ? `<!-- FILE: manifest.json -->
\`\`\`json
{ ... }
\`\`\`

<!-- FILE: index.html -->
\`\`\`html
<!doctype html>
...
\`\`\`

<!-- FILE: main.mjs -->
\`\`\`js
import ...
\`\`\``
          : `<!-- FILE: manifest.json -->
\`\`\`json
{ ... }
\`\`\`

<!-- FILE: main.py -->
\`\`\`python
# /// script
...
\`\`\``

  return `## 交付方式：输出免转义多文件代码块（直接粘贴进 ToolBox 安装并可导出 \`.tbplugin\`）
请按以下**严格标记格式**逐个输出所有文件（${fileList}），**千万不要**把源码塞进 JSON 字符串里做转义！ToolBox 会自动解析所有 \`<!-- FILE: 相对路径 -->\` 代码块并一步安装打包：

${exampleBlocks}

规则：
- 每个文件前必须紧跟一行 \`<!-- FILE: 相对路径 -->\`，下一行立即开始 fenced 代码块（若代码内部包含三个反引号，请用四个反引号 \`\`\`\` 包裹）。
- 必须输出每个文件的**完整可运行代码**，禁止使用 \`// ... 其余省略\` 或占位符。`
}

function buildAiPluginPrompt(
  delivery: PromptDeliveryMode,
  arch: PromptArchMode,
  userIdea: string
): string {
  const ideaText = userIdea.trim()
    ? userIdea.trim()
    : '（请在此替换为你要做的工具需求，例如：可视化 PDF 合并/按页拆分/页面排序工具；或交互式图片批量压缩加水印预览器）'

  const archLabelMap: Record<PromptArchMode, string> = {
    'custom-py': '自定义完整 HTML/CSS/JS 界面 (`entry: "index.html"`) + Python (`uv` PEP 723) 后端',
    'custom-web': '自定义纯前端 HTML/CSS/JS 界面 (`runtime: "web"`, `entry: "index.html"`)',
    'custom-node': '自定义完整 HTML/CSS/JS 界面 (`entry: "index.html"`) + Node.js 22 ESM 后端',
    'schema-py': '声明式表单 (`uiSchema`) + Python (`uv` PEP 723) 后端'
  }

  const runtimeRule =
    arch === 'custom-web'
      ? '`runtime` 设为 `"web"`，必须设置 `"entry": "index.html"`。'
      : arch === 'custom-node'
        ? '`runtime` 设为 `"node"`，必须设置 `"entry": "index.html"` 和 `"nodeScript": "main.mjs"`。'
        : arch === 'custom-py'
          ? '`runtime` 设为 `"python"`，必须设置 `"entry": "index.html"` 和 `"pythonScript": "main.py"`。'
          : '`runtime` 设为 `"python"`，必须设置 `"pythonScript": "main.py"` 和 `"uiSchema"`（不设 `entry`）。'

  const sections: string[] = [
    `你是一名资深桌面应用与全栈插件架构师。请为我的桌面工具箱「ToolBox」（Electron + React 桌面端）开发一个完整、可直接热加载安装的外部插件。`,
    `## 用户工具需求\n${ideaText}\n\n## 选定插件架构\n${archLabelMap[arch]}`,
    `## \`manifest.json\` 必填协议与合法枚举
- \`id\`：必填，唯一标识，仅允许字母/数字/连字符(-)/下划线(_)/点(.)，推荐 \`ext-\` 开头且全小写短横线（如 \`ext-pdf-studio\`）。
- \`name\`：必填，简洁中文工具名；\`description\`：必填，一句话核心功能描述；\`version\`：语义化版本号（如 \`"1.0.0"\`）。
- \`category\`：仅允许 \`"media"\` | \`"developer"\` | \`"python"\` | \`"system"\` | \`"text"\` | \`"utility"\`。
- \`runtime\` 与入口：${runtimeRule}
- \`icon\`：仅允许以下 Lucide 图标名之一：${VALID_ICONS}。
- \`keywords\`：字符串数组，用于命令面板搜索。`
  ]

  if (arch !== 'schema-py') {
    sections.push(buildCustomUiSpec(arch !== 'custom-web'))
  }

  if (arch === 'custom-py' || arch === 'schema-py') {
    sections.push(buildBackendSpec('python'))
  } else if (arch === 'custom-node') {
    sections.push(buildBackendSpec('node'))
  }

  sections.push(buildExampleSkeleton(arch))
  sections.push(buildDeliverySpec(delivery, arch))
  sections.push(`## 质量底线与安全规范
- 完整实现所有交互、参数校验、加载态、错误提示与空状态，严禁留 TODO、伪数据或未绑定事件。
- 界面布局适配 \`100vh\` 桌面工作区（无多余外层滚动条，左右分栏或顶部操作栏清晰克制），支持离线无外网运行，正确处理 Windows 路径与中文 UTF-8。
- 若插件依赖大模型能力：优先接入 ToolBox 全局 AI 配置（\`window.toolboxPlugin.ai.*\` 托管调用，或 \`"usesAi": true\` 读取 \`TOOLBOX_AI_*\` 环境变量），提供全局模型下拉选择与 \`openSettings()\` 快捷引导，绝不在日志/界面/返回值中明文暴露 API Key。
- 若插件需保存凭据/Token/密码：优先使用 \`window.toolboxPlugin.secrets.*\` 加密存储，业务数据优先使用 \`window.toolboxPlugin.storage.*\` 以便纳入统一搜索与加密迁移；若需访问带登录态网页，优先使用 \`window.toolboxPlugin.browser.*\` 共享托管会话。`)

  return sections.join('\n\n---\n\n')
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

export function PluginStudioModal({
  open,
  initialTab = 'prompt',
  pendingDropPreview = null,
  externalPlugins,
  onClose,
  onInstalled,
  onUninstalled
}: PluginStudioModalProps) {
  const [tab, setTab] = useState<StudioTab>(initialTab)
  const [deliveryMode, setDeliveryMode] = useState<PromptDeliveryMode>('agent')
  const [archMode, setArchMode] = useState<PromptArchMode>('custom-py')
  const [userIdea, setUserIdea] = useState('')

  // Install tab state
  const [pasteText, setPasteText] = useState('')
  const [preview, setPreview] = useState<PluginPackagePreview | null>(null)
  const [previewMode, setPreviewMode] = useState<'path' | 'paste' | null>(null)
  const [installing, setInstalling] = useState(false)
  const [dragActive, setDragActive] = useState(false)

  // Feedback
  const [feedback, setFeedback] = useState<{
    kind: 'ok' | 'err'
    text: string
    filePath?: string
  } | null>(null)

  const dragDepthRef = useRef(0)

  useEffect(() => {
    if (!open) return
    setFeedback(null)
    if (pendingDropPreview) {
      setTab('install')
      setPreview(pendingDropPreview)
      setPreviewMode('path')
    } else {
      setTab(initialTab)
    }
  }, [open, initialTab, pendingDropPreview])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  const promptText = useMemo(
    () => buildAiPluginPrompt(deliveryMode, archMode, userIdea),
    [deliveryMode, archMode, userIdea]
  )

  const handleInspectFilePath = async (filePath: string) => {
    setFeedback(null)
    const res = await window.toolbox.plugins.inspectPackagePath(filePath)
    setPreview(res)
    setPreviewMode('path')
  }

  const handlePickPackageFile = async () => {
    const picked = await window.toolbox.app.pickPath({
      title: '选择插件包 (.tbplugin / .zip / .tbplugin.json)',
      mode: 'file',
      filters: [{ name: 'ToolBox 插件包', extensions: ['tbplugin', 'zip', 'json'] }]
    })
    if (picked) {
      await handleInspectFilePath(picked)
    }
  }

  const handleInspectPaste = async () => {
    if (!pasteText.trim()) return
    setFeedback(null)
    const res = await window.toolbox.plugins.inspectBundleText(pasteText)
    setPreview(res)
    setPreviewMode('paste')
  }

  const handleConfirmInstall = async () => {
    if (!preview?.ok) return
    setInstalling(true)
    setFeedback(null)
    try {
      const res =
        previewMode === 'paste'
          ? await window.toolbox.plugins.installFromBundleText(pasteText)
          : preview.sourcePath
            ? await window.toolbox.plugins.installFromPath(preview.sourcePath)
            : { ok: false, error: '无效的安装源' }

      if (res.ok && res.pluginId) {
        setPreview(null)
        setPasteText('')
        await onInstalled(res.pluginId, res.pluginName || res.pluginId)
        onClose()
      } else {
        setFeedback({ kind: 'err', text: res.error || '安装失败' })
      }
    } finally {
      setInstalling(false)
    }
  }

  const handleExport = async (pluginId: string) => {
    setFeedback(null)
    const res = await window.toolbox.plugins.exportPackage(pluginId)
    if (res.ok && res.filePath) {
      setFeedback({
        kind: 'ok',
        text: `已导出插件包 (${formatBytes(res.sizeBytes ?? 0)})`,
        filePath: res.filePath
      })
    } else if (!res.canceled) {
      setFeedback({ kind: 'err', text: res.error || '导出失败' })
    }
  }

  const handleUninstall = async (plugin: PluginManifest) => {
    setFeedback(null)
    const res = await window.toolbox.plugins.uninstallExternal(plugin.id)
    if (res.ok) {
      await onUninstalled(plugin.id)
      setFeedback({ kind: 'ok', text: `已卸载外部插件「${plugin.name}」` })
    } else {
      setFeedback({ kind: 'err', text: res.error || '卸载失败' })
    }
  }

  const onDropLocal = async (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current = 0
    setDragActive(false)
    const file = e.dataTransfer.files?.[0]
    if (!file) return
    const p = window.toolbox.app.getFilePath(file)
    if (p) {
      setTab('install')
      await handleInspectFilePath(p)
    }
  }

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/62 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      onDragEnter={(e) => {
        e.preventDefault()
        dragDepthRef.current += 1
        setDragActive(true)
      }}
      onDragOver={(e) => {
        e.preventDefault()
      }}
      onDragLeave={(e) => {
        e.preventDefault()
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
        if (dragDepthRef.current === 0) setDragActive(false)
      }}
      onDrop={onDropLocal}
    >
      <div className="relative flex h-[84vh] max-h-[740px] w-full max-w-[860px] flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-1)] shadow-[0_24px_64px_-12px_rgba(0,0,0,0.7),var(--specular-top)]">
        {/* Drop Overlay inside modal */}
        {dragActive && (
          <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-[var(--canvas-bg)]/94">
            <div className="flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-[var(--text-1)] px-10 py-8">
              <FileArchive className="h-7 w-7 text-[var(--text-1)]" />
              <div className="text-sm font-semibold text-[var(--text-1)]">
                松开鼠标解析并安装插件包
              </div>
              <div className="font-mono text-xs text-[var(--text-3)]">
                支持 .tbplugin / .zip / .tbplugin.json / 插件文件夹
              </div>
            </div>
          </div>
        )}

        {/* Modal Header */}
        <div className="flex h-13 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-5">
          <div className="flex items-center gap-3">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-1)]">
              <Sparkles className="h-3.5 w-3.5" />
            </div>
            <span className="text-[13.5px] font-semibold tracking-[-0.01em]">
              AI 插件工作室
            </span>
          </div>

          <SegmentedControl<StudioTab>
            value={tab}
            onChange={(next) => {
              setTab(next)
              setFeedback(null)
            }}
            options={[
              { value: 'prompt', label: 'AI 生成 Prompt' },
              { value: 'install', label: '拖拽 / 粘贴安装' },
              { value: 'export', label: '导出插件包', count: externalPlugins.length }
            ]}
          />

          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-3)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--text-1)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-5">
          {/* TAB 1: AI PROMPT GENERATOR */}
          {tab === 'prompt' && (
            <div className="flex min-h-0 flex-1 flex-col gap-3">
              <Input
                value={userIdea}
                onChange={(e) => setUserIdea(e.target.value)}
                placeholder="输入你想做的工具需求（实时写入下方完整开发 Prompt，如：可视化 PDF 合并拆分排序工具、批量图片压缩加水印）..."
              />

              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-medium text-[var(--text-3)]">交付模式</span>
                  <SegmentedControl<PromptDeliveryMode>
                    value={deliveryMode}
                    onChange={setDeliveryMode}
                    options={[
                      { value: 'agent', label: 'AI 编程助手 → 直接打 .tbplugin 包' },
                      { value: 'chat', label: '网页对话 AI → 多文件免转义粘贴' }
                    ]}
                  />
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-medium text-[var(--text-3)]">插件形态</span>
                  <SegmentedControl<PromptArchMode>
                    value={archMode}
                    onChange={setArchMode}
                    options={[
                      { value: 'custom-py', label: '自定义 UI + Py' },
                      { value: 'custom-web', label: '纯前端 UI' },
                      { value: 'custom-node', label: '自定义 UI + Node' },
                      { value: 'schema-py', label: '快捷表单' }
                    ]}
                  />
                </div>
              </div>

              <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[var(--border-hairline)]">
                <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--surface-1)] px-3.5">
                  <span className="truncate font-mono text-[11px] text-[var(--text-3)]">
                    {deliveryMode === 'agent'
                      ? '适用于 Cursor / Claude Code / Codex / Windsurf / Antigravity · 自动生成 .tbplugin'
                      : '适用于 ChatGPT / Claude / DeepSeek / Gemini 网页版 · 免 JSON 转义直接粘贴'}
                  </span>
                  <div className="flex shrink-0 items-center gap-2">
                    <CopyButton text={promptText} label="复制完整 Prompt" />
                    <Button size="xs" variant="primary" onClick={() => setTab('install')}>
                      去拖包 / 粘贴安装 →
                    </Button>
                  </div>
                </div>
                <div className="min-h-0 flex-1">
                  <CodeEditor
                    value={promptText}
                    language="plain"
                    readOnly
                    lineNumbers={false}
                    lineWrapping
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--text-3)]">
                <span>
                  {deliveryMode === 'agent' ? (
                    <>
                      流程：1. 复制 Prompt 发给 AI 编程工具 → 2. AI 写完源码并自动打包出{' '}
                      <code className="font-mono text-[var(--text-2)]">*.tbplugin</code> → 3. 直接把该文件拖入 ToolBox 任意位置即装即用。
                    </>
                  ) : (
                    <>
                      流程：1. 复制 Prompt 发给网页 AI → 2. 全选复制 AI 输出的多文件代码块粘贴到「拖拽 / 粘贴安装」页 → 3. 安装后可在「导出插件包」页一键生成{' '}
                      <code className="font-mono text-[var(--text-2)]">.tbplugin</code> 分享给同事。
                    </>
                  )}
                </span>
              </div>
            </div>
          )}

          {/* TAB 2: DRAG & DROP / PASTE INSTALL */}
          {tab === 'install' && (
            <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto">
              {/* Parsed Package Confirmation Card */}
              {preview && (
                <div
                  className={cn(
                    'rounded-xl border p-4',
                    preview.ok
                      ? 'border-[var(--border-strong)] bg-[var(--code-bg)]'
                      : 'border-red-500/30 bg-red-500/[0.06]'
                  )}
                >
                  {preview.ok && preview.manifest ? (
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3">
                          {(() => {
                            const Icon = getPluginIcon(preview.manifest.icon)
                            return (
                              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-1)]">
                                <Icon className="h-4.5 w-4.5" strokeWidth={1.7} />
                              </div>
                            )
                          })()}
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-semibold text-[var(--text-1)]">
                                {preview.manifest.name}
                              </span>
                              <span className="font-mono text-[11px] text-[var(--text-3)]">
                                v{preview.manifest.version}
                              </span>
                              <RuntimeBadge runtime={preview.manifest.runtime} />
                              <span className="rounded border border-[var(--border-hairline)] bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-2)]">
                                {preview.manifest.entry ? '自定义 UI' : '声明式表单'}
                              </span>
                            </div>
                            <p className="mt-0.5 text-xs text-[var(--text-2)]">
                              {preview.manifest.description}
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => setPreview(null)}
                          className="rounded p-1 text-[var(--text-3)] hover:bg-[var(--surface-2)] hover:text-[var(--text-1)] cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-hairline)] pt-2.5 font-mono text-[11px] text-[var(--text-3)]">
                        <span>ID: {preview.manifest.id}</span>
                        <span>·</span>
                        <span>包含文件 ({preview.files?.length ?? 0}):</span>
                        {(preview.files ?? []).slice(0, 8).map((f) => (
                          <span
                            key={f}
                            className="rounded border border-[var(--border-hairline)] bg-[var(--surface-1)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-2)]"
                          >
                            {f}
                          </span>
                        ))}
                      </div>

                      {preview.alreadyInstalled && (
                        <div className="flex items-center gap-1.5 text-xs text-amber-500">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          已存在同 ID 插件，点击安装将覆盖更新为新版本。
                        </div>
                      )}

                      <div className="flex items-center justify-end gap-2 pt-1">
                        <Button size="sm" variant="ghost" onClick={() => setPreview(null)}>
                          取消
                        </Button>
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={handleConfirmInstall}
                          disabled={installing}
                        >
                          <Package className="h-3.5 w-3.5" />
                          {installing
                            ? '正在安装...'
                            : preview.alreadyInstalled
                              ? '覆盖更新并打开'
                              : '确认安装并打开'}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-3 text-xs text-red-500 dark:text-red-400">
                      <span className="font-mono">{preview.error}</span>
                      <button
                        type="button"
                        onClick={() => setPreview(null)}
                        className="shrink-0 underline cursor-pointer"
                      >
                        关闭
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Drop Zone */}
              <div
                onClick={handlePickPackageFile}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') handlePickPackageFile()
                }}
                className="flex shrink-0 items-center justify-between gap-4 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--code-bg)] px-5 py-4 transition-colors hover:border-[var(--border-focus)] cursor-pointer"
              >
                <div className="flex items-center gap-3.5">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-2)]">
                    <Upload className="h-4.5 w-4.5" />
                  </div>
                  <div>
                    <div className="text-[13px] font-semibold text-[var(--text-1)]">
                      拖拽 .tbplugin 插件包到此（或应用任意空白处）快速安装
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-[var(--text-3)]">
                      支持 .tbplugin · .zip · .tbplugin.json · 插件源码文件夹
                    </div>
                  </div>
                </div>
                <Button size="xs" variant="secondary" type="button">
                  <FolderOpen className="h-3 w-3" />
                  选择文件
                </Button>
              </div>

              {/* Paste Multi-File Markdown Blocks or JSON directly */}
              <div className="flex min-h-[220px] flex-1 flex-col overflow-hidden rounded-xl border border-[var(--border-hairline)]">
                <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--surface-1)] px-3.5">
                  <span className="truncate font-mono text-[11px] text-[var(--text-3)]">
                    或粘贴网页 AI 输出的多文件代码块（&lt;!-- FILE: manifest.json --&gt; ...）或插件 JSON
                  </span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {pasteText && (
                      <Button size="xs" variant="ghost" onClick={() => setPasteText('')}>
                        清空
                      </Button>
                    )}
                    <Button
                      size="xs"
                      variant="primary"
                      onClick={handleInspectPaste}
                      disabled={!pasteText.trim()}
                    >
                      解析并预览安装
                    </Button>
                  </div>
                </div>
                <div className="min-h-0 flex-1">
                  <CodeEditor
                    value={pasteText}
                    onChange={setPasteText}
                    language="plain"
                    lineWrapping
                    placeholder={`支持直接粘贴网页 AI 完整回复，例如：\n<!-- FILE: manifest.json -->\n\`\`\`json\n{ "id": "ext-...", "entry": "index.html", ... }\n\`\`\`\n<!-- FILE: index.html -->\n\`\`\`html\n<!doctype html>...\n\`\`\``}
                  />
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: EXPORT SHAREABLE PACKAGES */}
          {tab === 'export' && (
            <div className="flex min-h-0 flex-1 flex-col gap-3.5">
              <div className="flex items-center justify-between text-xs text-[var(--text-3)]">
                <span>
                  将已安装的外部插件打包为标准{' '}
                  <code className="font-mono text-[var(--text-2)]">.tbplugin</code>{' '}
                  文件，发给同事拖入窗口即可直接安装，或发布到插件广场。
                </span>
                <Button
                  size="xs"
                  variant="secondary"
                  onClick={() => window.toolbox.plugins.openPluginsDir()}
                >
                  <FolderOpen className="h-3 w-3" />
                  打开插件目录
                </Button>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-[var(--border-hairline)]">
                {externalPlugins.length === 0 ? (
                  <div className="flex h-full min-h-[200px] flex-col items-center justify-center text-xs text-[var(--text-3)]">
                    暂无可导出的外部插件，先用「AI 生成 Prompt」创建一个吧！
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border-hairline)]">
                    {externalPlugins.map((plugin) => {
                      const Icon = getPluginIcon(plugin.icon)
                      return (
                        <div
                          key={plugin.id}
                          className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-[var(--surface-2)]/50"
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            <div className="flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-2)]">
                              <Icon className="h-4 w-4" strokeWidth={1.7} />
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="truncate text-[13px] font-medium text-[var(--text-1)]">
                                  {plugin.name}
                                </span>
                                <span className="font-mono text-[10.5px] text-[var(--text-3)]">
                                  v{plugin.version}
                                </span>
                                <RuntimeBadge runtime={plugin.runtime} minimal />
                                {plugin.entry && (
                                  <span className="rounded border border-[var(--border-hairline)] bg-[var(--surface-2)] px-1.5 py-px font-mono text-[10px] text-[var(--text-3)]">
                                    自定义 UI
                                  </span>
                                )}
                              </div>
                              <p className="truncate text-xs text-[var(--text-3)]">
                                {plugin.description}
                              </p>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <Button
                              size="xs"
                              variant="primary"
                              onClick={() => handleExport(plugin.id)}
                            >
                              <Download className="h-3 w-3" />
                              导出 .tbplugin
                            </Button>
                            <Button
                              size="xs"
                              variant="ghost"
                              onClick={() => handleUninstall(plugin)}
                              title="卸载该外部插件"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Feedback banner */}
          {feedback && (
            <div
              className={cn(
                'mt-3 flex shrink-0 items-center justify-between gap-2 rounded-lg border px-3.5 py-2 text-xs',
                feedback.kind === 'ok'
                  ? 'border-emerald-500/25 bg-emerald-500/[0.06] text-emerald-600 dark:text-emerald-400'
                  : 'border-red-500/25 bg-red-500/[0.06] text-red-500 dark:text-red-400'
              )}
            >
              <span className="flex min-w-0 items-center gap-1.5 truncate">
                {feedback.kind === 'ok' && <Check className="h-3.5 w-3.5 shrink-0" />}
                <span className="truncate">{feedback.text}</span>
              </span>
              {feedback.filePath && (
                <button
                  type="button"
                  onClick={() => window.toolbox.app.showInFolder(feedback.filePath!)}
                  className="shrink-0 font-medium underline cursor-pointer"
                >
                  定位插件包
                </button>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex h-9 shrink-0 items-center justify-between border-t border-[var(--border-hairline)] bg-[var(--code-bg)] px-5 text-[11px] text-[var(--text-3)]">
          <span>任意界面拖入 .tbplugin / .zip / 插件文件夹 均可触发快捷安装</span>
          <span className="flex items-center gap-1">
            <Kbd>ESC</Kbd> 关闭
          </span>
        </div>
      </div>
    </div>
  )
}
