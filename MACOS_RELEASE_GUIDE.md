# ToolBox macOS 版本发布与自动更新接入指南

本文档面向 macOS 客户端维护者，介绍如何通过命令行脚本将打包好的 Mac 安装包一键发布到局域网中心服务（默认 `http://172.168.1.52:17890`），并在官网主页展示以及触发 Mac 客户端应用内自动更新。

---

## 一、首次发布前准备

1. **开通管理员发布权限**
   - 先注册/确认你的 ToolBox 账号（例如 `@zhang`）。
   - 请服务维护者在后台管理页（`/admin` →「用户与权限」）为你点击 **「设为管理员」**。
2. **安装包命名规范（服务端按文件名自动识别平台、芯片架构与版本）**

| 文件名示例 | 识别结果 | 用途说明 |
| --- | --- | --- |
| `ToolBox-0.1.18-mac-arm64.dmg` | Apple Silicon (M1~M4) · DMG | **推荐**，官网主页首次安装镜像 |
| `ToolBox-0.1.18-mac-arm64.zip` | Apple Silicon (M1~M4) · ZIP | **推荐**，供 Mac 客户端应用内静默全量升级 |
| `ToolBox-0.1.18-mac-x64.dmg` | Intel Mac · DMG | Intel 芯片安装镜像（按需提供） |
| `ToolBox-0.1.18-mac-x64.zip` | Intel Mac · ZIP | Intel 芯片应用内自动更新包 |
| `ToolBox-0.1.18-mac-universal.dmg` | 全芯片通用 · DMG | 同时兼容 Apple Silicon 与 Intel |
| `ToolBox-0.1.18-mac-universal.zip` | 全芯片通用 · ZIP | 全芯片通用自动更新包 |
| `ToolBox-0.1.18-mac-Patch.zip` | macOS 差量热补丁 | 仅改 JS/前端代码时的 ~1 MB 秒级热更新包 |

> 也兼容 `ToolBox-0.1.18-arm64.dmg`、`ToolBox-0.1.18-arm64-mac.zip`、`ToolBox-0.1.18.dmg` 等 `electron-builder` 默认命名。
>
> **最佳实践**：全量发版时推荐同时上传 `.dmg`（给主页新用户拖入「应用程序」）和 `.zip`（给已安装用户 100% 静默替换 `.app`）；若只上传 `.dmg`，客户端同样支持后台静默挂载覆盖。

---

## 二、方式 A：在 ToolBox 仓库内一键打包并推包（推荐）

仓库根目录的 `electron-builder.yml` 和 `scripts/publish-release.mjs` 已完成 macOS 适配。

### 1. 配置本地环境变量（配置一次即可，免每次输密码）

将下面 3 行写入你的 `~/.zshrc`（然后执行 `source ~/.zshrc`）：

```bash
export TOOLBOX_HUB_SERVER="http://172.168.1.52:17890"
export TOOLBOX_HUB_USER="你的管理员用户名"
export TOOLBOX_HUB_PASS="你的密码"
```

### 2. 打包并发布

```bash
# 1) 构建当前 Mac 架构的 DMG 和 ZIP（先在 package.json 中升级 version）
pnpm dist:mac

# 如需构建另一种架构或同时构建两种架构：
# pnpm build
# npx electron-builder --mac --arm64 --x64

# 2) 自动扫描 dist/ 中当前版本号的 Mac 产物并流式上传到服务端
pnpm publish:release --platform darwin --notes "macOS v0.1.18：新增 xxx，修复 xxx"
```

构建前会按目标架构下载并校验独立版 ffmpeg、ffprobe 和 uv，缓存在 `resources/bin/mac-arm64/` 或 `resources/bin/mac-x64/`。直接使用 electron-builder 也会执行同样的准备和打包校验。首次下载需要联网，已有的有效缓存可供后续构建复用。uv 包含在安装包中；Python 解释器和插件依赖可能在首次运行时下载。

`pnpm dist:mac` 还会生成 `dist/full-release-meta-mac.json`，发布脚本会一并上传，确保缺少这些工具的旧客户端先获取完整安装包。修复已有安装时需要发布完整 DMG 或 ZIP，单独的热补丁不会添加这些二进制文件。

### 3. 手动指定上传具体文件

如果不希望自动扫描 `dist/`，也可以用 `--file` 显式指定一个或多个文件：

```bash
pnpm publish:release \
  --server http://172.168.1.52:17890 \
  --user 你的用户名 \
  --pass 你的密码 \
  --file dist/ToolBox-0.1.18-mac-arm64.dmg \
  --file dist/ToolBox-0.1.18-mac-arm64.zip \
  --notes "macOS v0.1.18 正式发布：适配 M 系列芯片与自动更新"
```

---

## 三、方式 B：零依赖独立 Shell 脚本（适合独立 Mac 工程）

如果你的 Mac 版本在单独的目录或仓库中开发，无需依赖主仓库代码，直接把下面脚本保存为 `publish-mac.sh` 即可使用（仅依赖 macOS 自带 `curl` 和 `python3`）：

```bash
#!/usr/bin/env bash
set -euo pipefail

# ====== 基础配置（也可以通过环境变量传入）======
HUB_SERVER="${TOOLBOX_HUB_SERVER:-http://172.168.1.52:17890}"
HUB_USER="${TOOLBOX_HUB_USER:-}"
HUB_PASS="${TOOLBOX_HUB_PASS:-}"
RELEASE_NOTES="${RELEASE_NOTES:-}"

if [[ $# -lt 1 ]]; then
  echo "用法: TOOLBOX_HUB_USER=xxx TOOLBOX_HUB_PASS=xxx RELEASE_NOTES='更新说明' $0 <安装包1> [安装包2 ...]"
  echo "示例: $0 dist/ToolBox-0.1.18-mac-arm64.dmg dist/ToolBox-0.1.18-mac-arm64.zip"
  exit 1
fi

if [[ -z "$HUB_USER" || -z "$HUB_PASS" ]]; then
  echo "错误：请先设置环境变量 TOOLBOX_HUB_USER 和 TOOLBOX_HUB_PASS"
  exit 1
fi

echo "→ 正在登录 ${HUB_SERVER} (@${HUB_USER})..."
LOGIN_PAYLOAD=$(python3 -c 'import json,sys; print(json.dumps({"username":sys.argv[1],"password":sys.argv[2]}))' "$HUB_USER" "$HUB_PASS")
LOGIN_RESP=$(curl -sS -X POST "${HUB_SERVER}/api/auth/login" \
  -H "Content-Type: application/json" \
  -d "$LOGIN_PAYLOAD")

TOKEN=$(python3 -c 'import json,sys; d=json.loads(sys.argv[1]); print(d.get("token",""))' "$LOGIN_RESP")
if [[ -z "$TOKEN" ]]; then
  echo "登录失败：$LOGIN_RESP"
  exit 1
fi

for FILE in "$@"; do
  if [[ ! -f "$FILE" ]]; then
    echo "找不到文件：$FILE"
    exit 1
  fi
  BASE_NAME="$(basename "$FILE")"
  ENC_NAME=$(python3 -c 'import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1]))' "$BASE_NAME")
  echo "→ 正在流式上传 ${BASE_NAME} ..."
  UP_RESP=$(curl --progress-bar -X POST "${HUB_SERVER}/api/admin/releases/upload?fileName=${ENC_NAME}" \
    -H "Authorization: Bearer ${TOKEN}" \
    -H "Content-Type: application/octet-stream" \
    --data-binary "@${FILE}")
  python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d.get("ok"), d; print(f"  ✓ 上传成功：{d[\"fileName\"]} ({d[\"sizeBytes\"]/1024/1024:.1f} MB) SHA256={d[\"sha256\"][:16]}…")' "$UP_RESP"
done

if [[ -n "$RELEASE_NOTES" ]]; then
  NOTES_PAYLOAD=$(python3 -c 'import json,sys; print(json.dumps({"platform":"darwin","notes":sys.argv[1]}))' "$RELEASE_NOTES")
  curl -sS -X POST "${HUB_SERVER}/api/admin/releases/notes" \
    -H "Authorization: Bearer ${TOKEN}" \
    -H "Content-Type: application/json" \
    -d "$NOTES_PAYLOAD" > /dev/null
  echo "  ✓ 已更新 macOS 版本更新日志"
fi

echo "✅ 发布完成！官网主页 ${HUB_SERVER}/ 已实时生效。"
```

赋予执行权限并运行：

```bash
chmod +x publish-mac.sh

RELEASE_NOTES="ToolBox macOS v0.1.18：修复 xxx，优化性能" \
./publish-mac.sh dist/ToolBox-0.1.18-mac-arm64.dmg dist/ToolBox-0.1.18-mac-arm64.zip
```

> 也可直接使用网页端发布：登录 `http://172.168.1.52:17890/admin` → 左侧 **「版本发布」** → 拖拽上传安装包并保存 macOS 更新日志。

---

## 四、Mac 客户端自动更新协议说明

主仓库 `src/main/services/updater-service.ts` 已经内置完整的 macOS 自动检测、下载校验与静默安装逻辑（合入主分支代码即可直接使用，无需额外开发）。

如果你的 Mac 端自行实现了更新检测，请按以下接口对接：

### 1. 查询最新版本清单

```http
GET http://172.168.1.52:17890/api/latest.json?platform=darwin&arch=arm64&currentVersion=0.1.17
```

- `platform`：固定传 `darwin`
- `arch`：传 `process.arch`（`arm64` 或 `x64`），服务端会自动匹配对应架构（或回退到 `universal`），不会向 Intel Mac 下发 ARM 包
- `currentVersion`：当前客户端版本号（用于判断是否需要跨版本强制全量升级）

### 2. 返回 JSON 结构示例

```json
{
  "version": "0.1.18",
  "platform": "darwin",
  "arch": "arm64",
  "publishedAt": "2026-12-10T03:00:00.000Z",
  "notes": "ToolBox macOS v0.1.18 更新日志...",
  "updateMode": "full",
  "artifacts": {
    "zip": {
      "fileName": "ToolBox-0.1.18-mac-arm64.zip",
      "url": "/downloads/ToolBox-0.1.18-mac-arm64.zip",
      "sizeBytes": 168420352,
      "sha256": "...",
      "arch": "arm64"
    },
    "dmg": {
      "fileName": "ToolBox-0.1.18-mac-arm64.dmg",
      "url": "/downloads/ToolBox-0.1.18-mac-arm64.dmg",
      "sizeBytes": 172104192,
      "sha256": "...",
      "arch": "arm64"
    }
  },
  "latestFull": null
}
```

### 3. 下载与升级策略

- 下载地址拼装：`http://172.168.1.52:17890` + `artifact.url`（支持 HTTP Range 断点续传与 SHA-256 校验）。
- 客户端优先级：`patch`（热补丁替换 `app.asar`） > `zip`（`ditto -xk` 原子替换 `ToolBox.app` 并执行 `xattr -cr`） > `dmg`（静默 `hdiutil attach` 拷贝覆盖或拉起 Finder）。

---

## 五、发布后验证与常见问题

1. **验证发布是否生效**：
   ```bash
   curl "http://172.168.1.52:17890/api/latest.json?platform=darwin&arch=arm64"
   ```
   然后打开 `http://172.168.1.52:17890/`，下载中心切换到 **macOS** 即可看到最新安装包（Mac 浏览器访问时会自动默认高亮 macOS 下载按钮）。
2. **版本号规则**：新版本必须严格高于旧版本（语义化版本号 `x.y.z`），服务端始终以最高版本号作为最新版；若误传了某文件，可在 `/admin` →「版本发布」中一键删除（或调用 `DELETE /api/admin/releases/<fileName>`）。
3. **未签名包首次打开提示「已损坏」**：内网自编译包无 Apple 公证时属正常现象，官网 macOS 下载区已提供一键复制命令：`xattr -cr /Applications/ToolBox.app`；后续通过应用内自动更新升级时，更新脚本会自动清理隔离属性。
4. **屏幕录制权限已开启但仍被要求授权**：ad-hoc 签名随构建内容变化，系统中原先的授权可能仍绑定旧安装包。完全退出 ToolBox，在「系统设置 → 隐私与安全性 → 屏幕与系统音频录制」中关闭再开启 ToolBox 的权限，然后重新打开应用。若仍无效，可执行 `tccutil reset ScreenCapture com.toolbox.desktop`，再打开 ToolBox 并重新授权；此命令只重置 ToolBox 的屏幕录制授权。长期发布应使用固定的 Apple Developer ID 签名，避免每次更新改变应用身份。

## 本机固定签名

在构建机的登录钥匙串中保留同一张代码签名证书及私钥。用 `security find-identity -p codesigning` 查看身份，将所选证书的 40 位 SHA-1 指纹单独一行写入 `~/.config/toolbox/mac-signing-sha1`。不要将私钥放入项目。使用原有的 `pnpm dist:mac:dmg` 等命令即可。

- 未配置该文件时仍使用 ad-hoc。配置后指纹无效、私钥缺失或验签失败都会中断打包。显式配置 electron-builder 签名身份时由它负责签名。
- 从旧的 ad-hoc 包切换到固定签名包，可能需要重新授权一次。用 `codesign -dr - /Applications/ToolBox.app` 检查身份，跨版本应保持相同的应用标识和证书指纹。
- 自签名仅供本地使用，不能替代 Developer ID 和 Apple 公证。删除密钥、换机后重新生成证书都会改变签名身份。
