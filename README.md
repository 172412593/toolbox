# ToolBox · 开发者万能工具箱

基于 **Electron + React 19 + TypeScript + Tailwind CSS v4 + Python (`uv`)** 打造的面向开发者的插件化桌面工具箱。

## 核心特性

- **现代桌面体验**：无边框集成标题栏（支持暗/亮双主题同步）、`Ctrl + K` 全局命令面板、系统全局热键（`manifest.actions`）、常用工具收藏、分类过滤。
- **双模插件架构**：
  - **内置 React 插件 (`src/plugins/<id>/`)**：基于 Vite `import.meta.glob` 按需懒加载自动发现，无需修改路由。
  - **外部热加载插件 (`plugins/<id>/`)**：零构建！支持全自定义 HTML/JS UI 与声明式表单两种模式，搭配 Python (`uv` PEP 723) / Node 22 后端，拖入 `.tbplugin` 或从团队插件广场一键安装热加载。
- **全局多 AI 配置与统一网关**：在「设置 → AI 配置」集中管理多组 OpenAI 兼容 / Anthropic / Gemini / 本地 Ollama 接口（DPAPI 加密存储），插件通过 `window.toolboxPlugin.ai.*` 托管调用或声明 `"usesAi": true` 自动注入 `TOOLBOX_AI_*` 环境变量共享使用。
- **内置本地 MCP Server（Streamable HTTP）**：默认监听 `http://127.0.0.1:17891/mcp`，支持插件通过 `manifest.mcpTools` 向 Antigravity、Cursor、Claude Code、Codex 等外部 AI 暴露工具，在设置页按工具粒度开关放行。
- **极速热更新与局域网中心**：内置团队插件广场、Git Smart HTTP 仓库与 `pnpm dist:patch` 1 秒级 `app.asar` 增量热更新。
- **Python (`uv`) 原生执行引擎**：优先使用 `uv run --no-project`，原生支持 PEP 723 单文件内联依赖隔离、UTF-8 编码保护、实时流式控制台日志与进程树中止。

## 快速开始

```bash
# 安装依赖
pnpm install

# 启动开发模式（带热重载）
pnpm dev

# 类型检查
pnpm typecheck

# 生产构建
pnpm build

# 打包发给同事（自动内置 ffmpeg / ffprobe / uv 及默认外部插件，开箱即用）
pnpm dist:dir       # 绿色免安装文件夹 (dist/win-unpacked)
pnpm dist:portable  # 单文件绿色便携版 (dist/ToolBox-*-Portable.exe)
pnpm dist:setup     # Windows 标准安装包 (dist/ToolBox-*-Setup.exe)
pnpm dist:win       # 同时构建安装包 + 单文件便携版
pnpm dist:mac       # 当前 Mac 架构的 DMG 和 ZIP
pnpm dist:mac:dmg   # 当前 Mac 架构的 DMG
```

macOS 首次打包会下载与目标架构匹配的独立版 ffmpeg、ffprobe 和 uv，并校验文件及动态库依赖；构建机无需通过 Homebrew 安装它们。下载失败或校验不通过时打包会失败。uv 本身随安装包提供，Python 解释器和插件依赖仍由 uv 在首次运行时按需准备，可能需要联网。

屏幕录制支持 Windows 系统声音，以及 macOS 14.2 及以上的系统声音；macOS 需按系统提示授予屏幕录制和系统音频录制权限。麦克风声音可单独选择并混入。

## 已内置示例工具

1. **JSON 工坊**（Web）：格式化、压缩、按键排序、实时校验、一键生成 TypeScript 类型。
2. **编解码与 JWT 工具箱**（Web）：UTF-8 Base64、URL 编解码、JWT Header/Payload 解析、时间戳互转、UUID 批量生成。
3. **本机端口与环境检查**（Node）：查看主机硬件、IPv4 网卡信息与本机监听端口占用（支持按端口/PID/进程名检索）。
4. **Python 实验室 (uv)**（Python）：在线编写与运行 Python 脚本，支持 PEP 723 内联依赖、JSON 传参与实时流式日志。
5. **外部热加载示例**：
   - `plugins/python-text-stats/`：文本词频与统计分析（Python + `uv`）
   - `plugins/node-file-hasher/`：本地文件流式哈希校验（Node `crypto`）

## 用 AI 快速扩展新工具

详细规范与提示词模板请直接查看 [`PLUGIN_GUIDE.md`](./PLUGIN_GUIDE.md)。
