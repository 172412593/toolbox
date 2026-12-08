# ToolBox · 开发者万能工具箱

基于 **Electron + React 19 + TypeScript + Tailwind CSS v4 + Python (`uv`)** 打造的面向开发者的插件化桌面工具箱。

## 核心特性

- **现代桌面体验**：无边框集成标题栏（支持暗/亮双主题同步）、`Ctrl + K` 全局命令面板、常用工具收藏、分类过滤。
- **双模插件架构**：
  - **内置 React 插件 (`src/plugins/<id>/`)**：基于 Vite `import.meta.glob` 自动发现，无需修改任何路由或注册表，适合复杂交互 UI。
  - **外部热加载插件 (`plugins/<id>/`)**：零构建！仅需 `manifest.json`（声明表单 UI）+ `main.py` / `main.mjs`，点击右上角刷新按钮即可热加载，无需重新编译主程序。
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
```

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
