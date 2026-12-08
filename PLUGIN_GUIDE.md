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

参考示例：[plugins/color-contrast-studio/](plugins/color-contrast-studio/manifest.json)。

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

---

## 模式 C：内置 React 全自定义插件（仅源码仓内扩展）

在 `src/plugins/<plugin-id>/` 下创建 `manifest.ts` 和 `index.tsx` 即可自动发现并编译进主程序，直接复用 `@renderer/components/CodeEditor`、`SplitPane`、`JsonTreeView`、`TerminalConsole` 与 `window.toolbox` 原生 IPC。
