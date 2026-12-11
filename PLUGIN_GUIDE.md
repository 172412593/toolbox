# ToolBox 插件开发规范（AI 协作与打包指南）

ToolBox 支持**三种插件开发模式**，既可以在源码仓内编写内置 React 插件，也可以完全独立地编写并打包为 `.tbplugin` 文件，发给同事拖入应用窗口即可热加载安装（或发布到插件广场）。

---

## 模式 A：外部全自定义 UI 插件（`.tbplugin` 推荐模式，无 UI 限制）

适用于任何复杂交互界面：**画布 / 图表 / 分栏编辑器 / 音视频预览 / 拖拽工作流**，既可做纯前端 `web` 插件，也可搭配 `python` (`uv` PEP 723) 或 `node` (Node 22 ESM) 后端脚本！

### 目录结构（打包成 ZIP 即为 `.tbplugin`）
```text
ext-my-tool/
├── manifest.json   # 必填：声明 entry: "index.html"（以及可选的 pythonScript / nodeScript）
├── index.html      # 自定义 UI 入口（支持相对路径拆分 ./app.js、./style.css）
└── main.py         # 可选：Python 后端脚本（或 main.mjs）
```

### 1. `manifest.json`
```json
{
  "id": "ext-my-tool",
  "name": "我的自定义插件",
  "description": "一句话描述工具功能",
  "version": "1.0.0",
  "category": "developer",
  "runtime": "python",
  "icon": "Sparkles",
  "keywords": ["custom", "tool"],
  "entry": "index.html",
  "pythonScript": "main.py"
}
```
- 若为纯前端无后端插件：设 `"runtime": "web"`、`"entry": "index.html"`，省略 `pythonScript` / `nodeScript`。
- 合法 `category`：`developer` | `media` | `text` | `system` | `python` | `utility`。

### 2. 宿主自动注入能力（`toolbox-plugin://` 协议）
加载 `index.html` 时，宿主自动注入：
- **主题 CSS 变量**（随暗/亮色切换实时同步 `html.dark`）：
  `--tb-bg`、`--tb-surface`、`--tb-surface-2`、`--tb-code-bg`、`--tb-border`、`--tb-border-strong`、`--tb-text`、`--tb-text-2`、`--tb-text-3`、`--tb-btn-bg`、`--tb-btn-fg`、`--tb-accent`。
- **原生 Bridge SDK `window.toolboxPlugin`**：
  - `runScript(input, options?)` / `cancelRun()` / `onStream(cb)`：调用本插件 Python / Node 后端脚本并订阅流式日志
  - `pickPath({ title?, mode?: 'file' | 'directory', filters? })` / `pickPaths(...)`：原生单选/多选文件与目录选择框
  - `onFilesDrop(cb)` / `startDrag(filePaths)`：双向系统原生文件拖拽（拖入直接拿到真实绝对路径，拖出可直接拖进微信/浏览器/桌面）
  - `readTextFile(filePath)`：读取 UTF-8 文本文件
  - `saveFile({ text? | dataBase64? | dataUrl?, defaultName, filters? })`：系统保存文件对话框
  - `copyText(text)` / `copyImage(dataUrl)` / `readClipboardImage()`：读写系统剪贴板文本与图片
  - `openPath(path)` / `showInFolder(path)`：打开或定位本地文件
  - `focusWindow()` / `minimizeWindow()`：按需唤起并切到本插件 Tab 或最小化主窗口（配合 `actions` 中的 `"focusWindow": false`，可实现“先静默截屏/采集，出结果后再弹窗，取消不打扰”）
  - `getMediaUrl(localFilePath)`：生成 `toolbox-media://` URL 用于本地音视频/图片预览
  - `getTheme()` / `onThemeChange(cb)`：读取与监听主题变更
  - `onAction(cb)`：订阅用户在「应用设置 → 热键」或 `Ctrl+K` 触发的无参快捷动作（`cb(actionId, payload)`）
  - `onMcpDataChanged(cb)`：当外部 AI 通过 MCP 修改了本插件数据后触发实时刷新
  - `ai.listProfiles()` / `ai.chat(req)` / `ai.openSettings()` / `ai.onConfigChange(cb)`：直接复用 ToolBox「设置 → AI 配置」中的多组全局 AI 模型（API Key 永不离开主进程，自动兼容 OpenAI 兼容 / Anthropic / Gemini 协议）
  - `secrets.set(key, val)` / `secrets.get(key)` / `secrets.has(key)` / `secrets.delete(key)` / `secrets.listKeys()`：基于 OS 原生加密（DPAPI / Keychain）的插件隔离凭据保险箱
  - `storage.get(key)` / `storage.set(key, val, meta?)` / `storage.delete(key)` / `storage.list(opts?)` / `storage.search(query, opts?)`：统一命名空间持久化 KV 数据层与全文检索（自动支持加密备份和 `Alt+Space` 全局 `kv` 搜索）
  - `transfer.listTargets(payload?)` / `transfer.send(targetId, payload)` / `transfer.onReceive(cb)`：跨插件「发送到（Send To）」数据流转总线
  - `jobs.create(input)` / `jobs.update(jobId, patch)` / `jobs.complete(jobId, res?)` / `jobs.fail(jobId, err)`：向主窗口底栏「后台任务中心」上报长任务进度与产物文件
  - `browser.listProfiles()` / `browser.listTabs(profileId?)` / `browser.openPage(url, opts?)` / `browser.readText(opts?)` / `browser.evalJs(expr, opts?)` / `browser.click(sel, opts?)` / `browser.fill(sel, val, opts?)` / `browser.screenshot(opts?)`：共享托管 Chromium/Edge CDP 浏览器会话池（复用已登录内网/办公态）

### 2.5 无参外部调用与全局热键协议（`manifest.actions`）
任意插件（内置或外部）均可在 `manifest.json` 中声明 `actions` 数组，声明后会自动出现在 ToolBox「设置 → 热键与插件动作」与 `Ctrl+K` 中：
```json
"actions": [
  {
    "id": "ocr-clipboard-silent",
    "name": "静默识别剪贴板截图并复制",
    "description": "不弹出主窗口，后台执行并自动复制结果",
    "mode": "background",
    "defaultInput": { "source": "clipboard" },
    "copyResultField": "fullText",
    "focusWindow": false
  },
  {
    "id": "ocr-clipboard",
    "name": "打开界面识别剪贴板截图",
    "mode": "ui",
    "focusWindow": true
  }
]
```
- `mode: "ui"`：打开/聚焦插件 Tab，并通过 `window.toolboxPlugin.onAction(actionId)`（内置 React 插件为 `props.actionTrigger`）派发触发。
- `mode: "background"`：无需界面，宿主直接将 `defaultInput` 传给 `pythonScript` / `nodeScript` 静默执行；若指定 `copyResultField`，完成后自动将 `result[field]` 复制到剪贴板并发送桌面通知。

### 2.6 向外部 AI 暴露 MCP 工具协议（`manifest.mcpTools`）
ToolBox 内置本地 **MCP Streamable HTTP 服务**（默认 `http://127.0.0.1:17891/mcp`，可在「设置 → MCP 服务」开关、配置端口/Bearer Token 及逐工具勾选放行）。任意 `python` / `node` 外部插件只需在 `manifest.json` 声明 `mcpTools` 数组即可让 Antigravity / Cursor / Claude Code / Codex 等外部 AI 直接调用你的插件能力：
```json
"mcpTools": [
  {
    "name": "list_files",
    "title": "查看中转站暂存文件",
    "description": "列出用户当前存放在文件中转站中的所有本地文件路径引用",
    "inputSchema": {
      "type": "object",
      "properties": {}
    },
    "fixedInput": { "action": "list" },
    "readOnly": true
  },
  {
    "name": "add_files",
    "title": "添加文件到中转站",
    "description": "将本地文件路径加入中转站",
    "inputSchema": {
      "type": "object",
      "properties": {
        "paths": { "type": "array", "items": { "type": "string" } }
      },
      "required": ["paths"]
    },
    "fixedInput": { "action": "add_paths" },
    "readOnly": false,
    "timeoutMs": 60000
  }
]
```
- **工具名规范**：宿主自动加命名空间 `<pluginSlug>__<name>`（如 `file_transfer_hub__list_files`），避免多插件冲突。
- **`fixedInput` 锁定路由**：宿主将 `{ ...aiArgs, ...fixedInput }` 合并后通过 `stdin` 传给 `pythonScript` / `nodeScript`（或可选独立 `script`），`fixedInput` 优先级最高，防止 AI 篡改 `action`。
- **声明式表单插件快捷暴露**：若插件已定义 `uiSchema.fields`，可直接写 `"fromUiSchema": true` 并省略 `inputSchema`，宿主自动生成标准 JSON Schema。
- **权限默认策略**：`readOnly: true` 的工具默认开启；写操作（`readOnly: false`）与破坏性工具（`destructive: true`）默认关闭，需用户在「设置 → MCP 服务」手动勾选后直接放行。
- **实时 UI 刷新**：写操作执行成功后宿主会向该插件界面触发 `window.toolboxPlugin.onMcpDataChanged(cb)`，自定义 UI 可自动刷新最新状态。

### 2.7 全局多 AI 配置与统一调用约定（`window.toolboxPlugin.ai` & `manifest.usesAi`）
ToolBox 在 **「设置 → AI 配置」** 中统一管理多组 AI API 配置（支持 OpenAI 兼容、Anthropic Messages、Google Gemini 与本地 Ollama，密钥通过本机 DPAPI 加密存储）。所有需要调用大模型的插件必须优先遵守以下约定：

#### 方式 1（推荐，密钥不出主进程）：前端托管调用 `window.toolboxPlugin.ai`
适用于绝大多数翻译、摘要、润色、分类提取、视觉多模态识图插件，无需自己写 HTTP 请求、无 CORS 限制、免适配多厂商协议：
```js
// 1. 拉取已启用的全局 AI 配置列表（脱敏，不含明文 API Key）
const { defaultProfileId, profiles } = await window.toolboxPlugin.ai.listProfiles()
if (profiles.length === 0) {
  // 引导用户一键跳转到 ToolBox 全局 AI 设置页
  await window.toolboxPlugin.ai.openSettings()
}

// 2. 调用统一对话网关（省略 profileId 则自动使用全局默认模型）
const res = await window.toolboxPlugin.ai.chat({
  profileId: selectedProfileId || undefined,
  messages: [
    { role: 'system', content: '你是一名专业技术翻译助手。' },
    {
      role: 'user',
      content: [
        { type: 'text', text: '请识别并翻译这张截图中的内容：' },
        { type: 'image_url', image_url: { url: pngDataUrl } }
      ]
    }
  ],
  temperature: 0.2,
  responseFormat: 'text' // 可选 'json'
})
if (res.ok) console.log(res.content)

// 3. 监听用户在设置中修改 AI 配置，实时刷新下拉框
window.toolboxPlugin.ai.onConfigChange(() => refreshAiDropdown())
```

#### 方式 2（后端脚本直连）：`manifest.usesAi` + `TOOLBOX_AI_*` 环境变量
当 `main.py` / `main.mjs` 需要直接调用第三方 SDK 或编排复杂多轮后端任务时，在 `manifest.json` 显式声明：
```json
{
  "usesAi": true
}
```
前端调用后端时可通过 `window.toolboxPlugin.runScript(payload, { aiProfileId })` 指定要使用的配置（省略则使用全局默认）。宿主会自动向子进程注入以下环境变量（**未声明 `"usesAi": true` 的插件绝不会收到 `TOOLBOX_AI_API_KEY`**）：

| 环境变量 | 说明 |
| --- | --- |
| `TOOLBOX_AI_PROVIDER` | 协议类型：`openai-compatible` / `anthropic` / `gemini` |
| `TOOLBOX_AI_BASE_URL` | 接口基础地址（已去除末尾斜杠） |
| `TOOLBOX_AI_API_KEY` | 对应配置的 API Key（本地免密服务可能为空） |
| `TOOLBOX_AI_MODEL` | 默认模型 ID |
| `TOOLBOX_AI_PROFILE_ID` / `TOOLBOX_AI_PROFILE_NAME` | 当前生效的配置 ID 与名称 |
| `TOOLBOX_AI_TEMPERATURE` / `TOOLBOX_AI_MAX_TOKENS` | 可选默认采样参数 |
| `TOOLBOX_AI_HEADERS_JSON` | 可选自定义额外请求头 JSON |
| `TOOLBOX_AI_PROFILES_JSON` | 所有已启用全局配置的脱敏元信息数组 JSON |

#### 约定与安全规则
1. **避免重复配置**：凡调用大模型的插件都应默认接入全局 AI，仅在兼容旧版或用户明确需要独立接口时提供折叠式手动配置项。
2. **禁止泄露密钥**：后端脚本严禁把 `TOOLBOX_AI_API_KEY` 打印到 `stdout` / `stderr` 或写进 `__TOOLBOX_RESULT__`。
3. **空状态友好**：当 `profiles.length === 0` 时，必须提供一键跳转 `window.toolboxPlugin.ai.openSettings()` 的引导按钮。

参考示例：[plugins/weekly-report-analyzer/](plugins/weekly-report-analyzer/manifest.json)、[plugins/color-contrast-studio/](plugins/color-contrast-studio/manifest.json)。

### 2.8 底层平台能力集成（密钥保险箱 / 统一存储 / Send To 总线 / 后台任务 / 托管浏览器）
1. **OS 加密凭据保险箱（`window.toolboxPlugin.secrets`）**：
   宿主以当前插件 `manifest.id` 作为隔离命名空间，所有密文经 Electron `safeStorage`（Windows DPAPI / macOS Keychain）落盘，支持在「设置 → 存储与备份」中加密导出与换机迁移：
   ```js
   await window.toolboxPlugin.secrets.set('access_token', token)
   const saved = await window.toolboxPlugin.secrets.get('access_token')
   ```
2. **统一持久化数据与全局搜索（`window.toolboxPlugin.storage`）**：
   支持写入任意 JSON 数据并附带 `meta: { title, tags, searchableText }`，自动进入全插件检索索引（用户按 `Alt+Space` 输入 `kv 关键词` 可全局直达）：
   ```js
   await window.toolboxPlugin.storage.set('snippet:nginx', { conf }, {
     title: 'Nginx 反向代理模板',
     tags: ['nginx', 'ops'],
     searchableText: 'nginx proxy_pass websocket'
   })
   const hits = await window.toolboxPlugin.storage.search('nginx')
   ```
3. **跨插件「发送到（Send To）」总线与深链（`manifest.accepts` + `window.toolboxPlugin.transfer`）**：
   在 `manifest.json` 声明 `"accepts": ["text", "json", "file", "image", "url"]` 后，即可被剪贴板、区域截图、命令面板与其他插件一键投递；通过 `toolbox://open/<pluginId>` 可从外部脚本或浏览器直达本插件：
   ```js
   window.toolboxPlugin.transfer.onReceive((payload) => {
     if (payload.text) loadInputText(payload.text)
     if (payload.filePaths?.length) loadFiles(payload.filePaths)
   })
   ```
4. **统一后台任务中心（`window.toolboxPlugin.jobs`）**：
   耗时批处理/上传/转换可上报到主窗口底栏的「后台任务」抽屉，实时显示进度、阶段与可点击打开的产物文件。
5. **共享托管浏览器会话池（`window.toolboxPlugin.browser`）**：
   零打包复用系统已安装的 Edge / Chrome，通过原生 CDP 协议读写页面与操作 DOM。用户只需在「设置 → 托管浏览器」点击一次 **「有头打开登录」** 登录公司内网/OA/文档，所有插件与桌面宠物曼波即可共享持久化登录态：
   ```js
   const page = await window.toolboxPlugin.browser.readText({
     profileId: 'default',
     url: 'https://internal.example.com/dashboard',
     maxLength: 6000
   })
   if (page.ok) console.log(page.title, page.text)
   ```

### 3. 打包为 `.tbplugin`
`.tbplugin` 是根目录包含 `manifest.json` 的标准 ZIP 压缩包。可直接用应用右上角 **「AI 插件 → 导出插件包」**，或用一行 Python 命令打包：
```bash
python -c "import json, pathlib, zipfile; d=pathlib.Path('ext-my-tool'); m=json.loads((d/'manifest.json').read_text('utf-8')); out=pathlib.Path(f\"{m['id']}-v{m.get('version','1.0.0')}.tbplugin\"); zf=zipfile.ZipFile(out,'w',zipfile.ZIP_DEFLATED); [zf.write(p, p.relative_to(d).as_posix()) for p in sorted(d.rglob('*')) if p.is_file()]; zf.close(); print(out)"
```

---

## 模式 B：外部声明式表单插件（免写前端，最快开发 Python / Node 工具）

适用于批处理、脚本工具等标准“参数表单 + 结果面板 + 控制台”场景：在 `manifest.json` 中省略 `entry`，改用 `uiSchema`：

```json
{
  "id": "ext-my-py-tool",
  "name": "我的 Python 工具",
  "description": "描述信息",
  "version": "1.0.0",
  "category": "python",
  "runtime": "python",
  "icon": "Sparkles",
  "keywords": ["python", "tool"],
  "pythonScript": "main.py",
  "uiSchema": {
    "submitLabel": "开始执行",
    "outputMode": "cards",
    "fields": [
      { "key": "filePath", "label": "输入文件", "type": "file", "accept": ["pdf", "txt"] },
      { "key": "mode", "label": "模式", "type": "select", "defaultValue": "fast", "options": [
        { "label": "快速", "value": "fast" },
        { "label": "精确", "value": "accurate" }
      ]}
    ]
  }
}
```

### Python (`main.py` + PEP 723 `uv`) 协议
```python
# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow"]
# ///

import json
import sys

sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8")

payload = json.loads(sys.stdin.read() or "{}")
print("实时日志会流式显示在控制台...", flush=True)

result = {"status": "done", "echo": payload}
print("__TOOLBOX_RESULT__:" + json.dumps(result, ensure_ascii=False))
```

若 `runtime` 为 `"node"`，配置 `"nodeScript": "main.mjs"`，同样从 `process.stdin` 读取 JSON，并以 `__TOOLBOX_RESULT__:{...}` 输出结构化结果。

### Node (`main.mjs` + 内置 `pnpm` 按需自动装依赖) 协议
- 若插件仅使用 Node 22 内置模块（如 `node:fs/promises`、`node:crypto`、`node:zlib`），无需声明依赖，零开销秒启动。
- 若需要第三方 npm 包，可在 `manifest.json` 中声明 `nodeDependencies`（亦兼容插件根目录 `package.json` 中的 `dependencies`），打包 `.tbplugin` 时**无需包含 `node_modules/`**：
```json
{
  "runtime": "node",
  "nodeScript": "main.mjs",
  "nodeDependencies": {
    "marked": "^15.0.0",
    "ali-oss": "^6.22.0"
  }
}
```
- 首次运行时，宿主会自动调用内置单文件 `pnpm`（默认走国内 `https://registry.npmmirror.com` 镜像与共享 `pnpm-store`；若旧版客户端未内置则自动回退到本机 `pnpm` / `bun` / `npm`），按依赖哈希安装到独立隔离缓存目录（`userData/node-deps/<pluginId>-<hash>/node_modules`），并通过目录联接挂载至插件目录供 ESM `import` / CJS `require` 直接加载。插件升级若依赖未变则毫秒级复用，卸载插件时自动回收对应缓存。

---

## 模式 C：内置 React 全自定义插件（仅源码仓内扩展）

在 `src/plugins/<plugin-id>/` 下创建 `manifest.ts` 和 `index.tsx` 即可自动发现并编译进主程序，直接复用 `@renderer/components/CodeEditor`、`SplitPane`、`JsonTreeView`、`TerminalConsole` 与 `window.toolbox` 原生 IPC。
