function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatMB(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

function formatDateShort(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

const SHOWCASE_SLIDES = [
  {
    id: 'home-dark',
    tab: '工作台总览',
    badge: 'DARK WORKSPACE',
    title: '极简模块化桌面工作台',
    desc: '内置 9 款核心音视频/开发工具，无缝融合外部 Python / Node 热插拔插件，支持 Ctrl+K 秒级命令面板与置顶收藏。',
    src: '/assets/screenshots/home-dark.png',
    fileName: 'ToolBox-工作台总览-深色透明.png'
  },
  {
    id: 'marketplace',
    tab: '插件广场',
    badge: 'LAN MARKETPLACE',
    title: '团队专属局域网插件广场',
    desc: '按热门榜与最近更新排序，热门前三专属金属质感徽章；一键发布、热加载安装与版本同步，零重启即刻可用。',
    src: '/assets/screenshots/marketplace.png',
    fileName: 'ToolBox-插件广场-透明.png'
  },
  {
    id: 'api-client',
    tab: '接口测试工作台',
    badge: 'API WORKBENCH',
    title: '多标签免跨域 HTTP/HTTPS 调试',
    desc: '支持 cURL 一键导入与 cURL / fetch / Python 代码导出、{{环境变量}} 切换、可拖拽分栏与多语言代码语法高亮。',
    src: '/assets/screenshots/api-client.png',
    fileName: 'ToolBox-接口测试工作台-透明.png'
  },
  {
    id: 'virtual-mic',
    tab: '虚拟麦克风',
    badge: 'VIRTUAL AUDIO',
    title: '虚拟麦克风语音台 · 硬件直出',
    desc: '原生双路硬件直出音频引擎，支持波形可视化裁剪、微信 60s 上限适配、耳机独立监听与多种实时音色效果。',
    src: '/assets/screenshots/virtual-mic.png',
    fileName: 'ToolBox-虚拟麦克风-透明.png'
  },
  {
    id: 'home-light',
    tab: '浅色主题',
    badge: 'LIGHT MODE',
    title: '深浅双主题 · 通透极简美学',
    desc: '全界面支持暗色/亮色一键无感切换，外部自定义 UI 插件自动同步宿主主题变量与圆角质感。',
    src: '/assets/screenshots/home-light.png',
    fileName: 'ToolBox-浅色主题-透明.png'
  }
]

const CATEGORY_LABELS = {
  developer: '开发工具',
  media: '音视频媒体',
  python: 'Python',
  system: '系统与网络',
  text: '文本与编码',
  utility: '效率实用'
}

export function renderHubLandingPage({
  release,
  macRelease = null,
  hostHeader,
  gitRepos = [],
  marketStore = [],
  usersCount = 0,
  contributors = []
}) {
  const baseUrl = `http://${hostHeader}`
  const primarySetup =
    release?.artifacts?.setup || release?.latestFull?.artifacts?.setup || null
  const primaryPortable =
    release?.artifacts?.portable || release?.latestFull?.artifacts?.portable || null
  const primaryDownload = primarySetup || primaryPortable
  const macArts = macRelease?.artifacts || macRelease?.latestFull?.artifacts || {}
  const primaryMacDmg =
    macArts.dmgArm64 ||
    macArts.dmgUniversal ||
    macArts.dmgX64 ||
    macArts.zipArm64 ||
    macArts.zipUniversal ||
    macArts.zipX64 ||
    null
  const primaryMacAlt =
    primaryMacDmg && primaryMacDmg !== macArts.dmgX64 && macArts.dmgX64
      ? macArts.dmgX64
      : primaryMacDmg && primaryMacDmg !== macArts.zipArm64 && macArts.zipArm64
        ? macArts.zipArm64
        : null
  const displayVersion = release?.version || macRelease?.version || release?.latestFull?.version || '0.1.17'
  const macDisplayVersion = macRelease?.version || macRelease?.latestFull?.version || null
  const heroMacMeta = JSON.stringify(
    primaryMacDmg
      ? {
          version: macDisplayVersion,
          primaryUrl: primaryMacDmg.url,
          primaryLabel:
            primaryMacDmg === macArts.dmgArm64 || primaryMacDmg === macArts.zipArm64
              ? '下载 macOS 版 (Apple Silicon)'
              : primaryMacDmg === macArts.dmgX64 || primaryMacDmg === macArts.zipX64
                ? '下载 macOS 版 (Intel)'
                : '下载 macOS 版',
          primarySize: formatMB(primaryMacDmg.sizeBytes),
          altUrl: primaryMacAlt?.url || null,
          altLabel: primaryMacAlt === macArts.dmgX64 ? 'Intel Mac 版' : 'macOS ZIP 便携包',
          altSize: primaryMacAlt ? formatMB(primaryMacAlt.sizeBytes) : ''
        }
      : null
  ).replace(/</g, '\\u003c')

  const totalDownloads = marketStore.reduce((sum, p) => sum + (Number(p.downloads) || 0), 0)

  // Prepare client-side plugin explorer payload (safe JSON)
  const serializedPlugins = JSON.stringify(
    marketStore.map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      version: p.version,
      category: p.category || 'utility',
      categoryLabel: CATEGORY_LABELS[p.category] || '实用工具',
      runtime: p.runtime || 'node',
      authorName: p.authorName || 'ToolBox',
      authorUsername: p.authorUsername || 'toolbox',
      downloads: Number(p.downloads) || 0,
      sizeBytes: Number(p.sizeBytes) || 0,
      updatedAt: p.updatedAt || '',
      changelog: p.changelog || '',
      downloadUrl: `/api/market/plugins/${encodeURIComponent(p.id)}/download`
    }))
  ).replace(/</g, '\\u003c')

  const serializedSlides = JSON.stringify(SHOWCASE_SLIDES).replace(/</g, '\\u003c')

  const kindMeta = (kind) => {
    const map = {
      setup: {
        tag: '推荐 · 标准安装版',
        accent: 'primary',
        title: 'Windows 安装程序 (Setup)',
        desc: '自动安装并创建桌面与开始菜单快捷方式，后续版本更新可全自动静默完成。'
      },
      portable: {
        tag: '免安装 · 单文件',
        accent: 'secondary',
        title: 'Windows 便携单文件版 (Portable)',
        desc: '无需安装，下载即运行，支持 U 盘随身携带或在受限权限环境下直接启动。'
      },
      dmgArm64: {
        tag: '推荐 · Apple Silicon (M1~M4)',
        accent: 'primary',
        title: 'macOS 安装镜像 · Apple Silicon (DMG)',
        desc: '专为 M1 / M2 / M3 / M4 芯片原生编译，拖入「应用程序」即装即用，支持应用内自动更新。'
      },
      dmgUniversal: {
        tag: '推荐 · 全芯片通用',
        accent: 'primary',
        title: 'macOS 通用安装镜像 (Universal DMG)',
        desc: '同时原生适配 Apple Silicon 与 Intel Mac，拖入「应用程序」即可使用。'
      },
      dmgX64: {
        tag: 'Intel Mac (x64)',
        accent: 'secondary',
        title: 'macOS 安装镜像 · Intel 芯片 (DMG)',
        desc: '适配传统 Intel 处理器 MacBook / iMac，拖入「应用程序」即装即用。'
      },
      zipArm64: {
        tag: 'Apple Silicon · ZIP / 自动更新包',
        accent: 'secondary',
        title: 'macOS 绿色压缩包 · Apple Silicon (ZIP)',
        desc: '解压直接运行，同时供 Mac 客户端静默全量自动更新拉取使用。'
      },
      zipUniversal: {
        tag: '全芯片通用 · ZIP / 自动更新包',
        accent: 'secondary',
        title: 'macOS 通用压缩包 (Universal ZIP)',
        desc: '解压即用，同时用于客户端应用内静默全量升级。'
      },
      zipX64: {
        tag: 'Intel x64 · ZIP / 自动更新包',
        accent: 'secondary',
        title: 'macOS 绿色压缩包 · Intel 芯片 (ZIP)',
        desc: '解压直接运行，同时供 Intel Mac 客户端静默自动更新拉取。'
      },
      patch: {
        tag: '客户端自动热更新专用',
        accent: 'muted',
        title: '极速差量热更新包 (Patch)',
        desc: '已安装客户端自动拉取的轻量增量包，通常无需手动下载。'
      }
    }
    return map[kind] || map.patch
  }

  const kindOrder = {
    setup: 0,
    portable: 1,
    dmgArm64: 0,
    dmgUniversal: 1,
    dmgX64: 2,
    zipArm64: 3,
    zipUniversal: 4,
    zipX64: 5,
    patch: 9
  }
  const renderArtifactCards = (arts, verLabel) =>
    Object.entries(arts || {})
      .sort(([a], [b]) => (kindOrder[a] ?? 9) - (kindOrder[b] ?? 9))
      .map(([kind, item]) => {
        const meta = kindMeta(kind)
        return `
        <div class="dl-card ${meta.accent === 'primary' ? 'dl-card-featured' : ''}">
          <div class="dl-card-head">
            <span class="dl-tag ${meta.accent}">${escapeHtml(meta.tag)}</span>
            <span class="mono-dim">v${escapeHtml(verLabel)} · ${escapeHtml(formatMB(item.sizeBytes))}</span>
          </div>
          <div class="dl-title">${escapeHtml(meta.title)}</div>
          <p class="dl-desc">${escapeHtml(meta.desc)}</p>
          <div class="dl-file-meta">
            <span>${escapeHtml(item.fileName)}</span>
            ${item.electronVersion ? `<span>Electron v${escapeHtml(item.electronVersion)}</span>` : ''}
          </div>
          <div class="dl-footer">
            <button type="button" class="hash-pill" data-copy="${escapeHtml(item.sha256)}" title="点击复制完整 SHA-256 校验值">
              <span class="hash-label">SHA-256</span>
              <span class="hash-val">${escapeHtml(String(item.sha256 || '').slice(0, 18))}…</span>
            </button>
            <a class="btn ${meta.accent === 'primary' ? 'btn-primary' : 'btn-glass'}" href="${escapeHtml(item.url)}">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
              <span>立即下载</span>
            </a>
          </div>
        </div>`
      })
      .join('')

  const winDownloadsHtml = release
    ? (release.notes
        ? `<div class="release-notes-box">
            <span class="rn-badge">Windows v${escapeHtml(release.version)} 更新日志</span>
            <div class="rn-text">${escapeHtml(release.notes)}</div>
          </div>`
        : '') +
      `<div class="dl-grid">${renderArtifactCards(release.artifacts, release.version)}</div>` +
      (release.latestFull
        ? `<div class="sub-banner">首次安装请优先下载基础安装包 <strong>v${escapeHtml(release.latestFull.version)}</strong>，首次启动后将自动秒级热更新至 <strong>v${escapeHtml(release.version)}</strong>。</div>
           <div class="dl-grid">${renderArtifactCards(release.latestFull.artifacts, release.latestFull.version)}</div>`
        : '')
    : `<div class="empty-panel">暂未发布 Windows 安装包。</div>`

  const macDownloadsHtml = macRelease
    ? (macRelease.notes
        ? `<div class="release-notes-box">
            <span class="rn-badge" style="color:#38bdf8;background:rgba(56,189,248,0.12);border-color:rgba(56,189,248,0.28);">macOS v${escapeHtml(macRelease.version)} 更新日志</span>
            <div class="rn-text">${escapeHtml(macRelease.notes)}</div>
          </div>`
        : '') +
      `<div class="dl-grid">${renderArtifactCards(macRelease.artifacts, macRelease.version)}</div>` +
      (macRelease.latestFull
        ? `<div class="sub-banner">新 Mac 首次安装请下载基础完整版 <strong>v${escapeHtml(macRelease.latestFull.version)}</strong>，启动后将自动热更新至 <strong>v${escapeHtml(macRelease.version)}</strong>。</div>
           <div class="dl-grid">${renderArtifactCards(macRelease.latestFull.artifacts, macRelease.latestFull.version)}</div>`
        : '') +
      `<div class="mac-tip-box">
        <div>
          <strong>macOS 首次打开提示</strong>：若系统提示「已损坏，无法打开」或「无法验证开发者」（内网未公证包正常现象），请在终端执行右侧命令后重新打开即可：
        </div>
        <div class="mac-cmd-pill">
          <code>xattr -cr /Applications/ToolBox.app</code>
          <button type="button" class="btn-icon-sm" data-copy="xattr -cr /Applications/ToolBox.app">复制命令</button>
        </div>
      </div>`
    : `<div class="empty-panel">macOS 版本（Apple Silicon / Intel）即将上线，敬请期待。</div>`

  const accentGrad = (accent) => {
    const map = {
      amber: 'linear-gradient(135deg, rgba(245,158,11,0.42), rgba(217,119,6,0.16))',
      emerald: 'linear-gradient(135deg, rgba(16,185,129,0.42), rgba(5,150,105,0.16))',
      sky: 'linear-gradient(135deg, rgba(56,189,248,0.42), rgba(2,132,199,0.16))',
      violet: 'linear-gradient(135deg, rgba(168,85,247,0.44), rgba(126,34,206,0.16))',
      rose: 'linear-gradient(135deg, rgba(251,113,133,0.42), rgba(225,29,72,0.16))'
    }
    return map[accent] || map.amber
  }

  const contributorsGridClass =
    contributors.length === 1
      ? 'ctb-grid ctb-cols-1'
      : contributors.length === 2 || contributors.length === 4
        ? 'ctb-grid ctb-cols-2'
        : 'ctb-grid ctb-cols-3'

  const contributorsHtml =
    contributors.length > 0
      ? `<div class="${contributorsGridClass}">${contributors
          .map((c) => {
            const accent = ['amber', 'emerald', 'sky', 'violet', 'rose'].includes(c.accent) ? c.accent : 'amber'
            const initials = String(c.name || 'TB').trim().slice(0, 2).toUpperCase() || 'TB'
            const avatarInner = c.avatarUrl
              ? `<img src="${escapeHtml(c.avatarUrl)}" alt="${escapeHtml(c.name)}" loading="lazy" />`
              : `<span>${escapeHtml(initials)}</span>`
            const tagsHtml =
              Array.isArray(c.tags) && c.tags.length > 0
                ? `<div class="ctb-tags">${c.tags.slice(0, 4).map((t) => `<span class="ctb-tag">${escapeHtml(t)}</span>`).join('')}</div>`
                : ''
            const statsHtml =
              c.pluginCount > 0
                ? `<span class="ctb-stat-chip"><strong>${c.pluginCount}</strong> 款插件</span><span class="ctb-stat-chip"><strong>${c.pluginDownloads}</strong> 次下载</span>`
                : `<span class="ctb-stat-chip">ToolBox 核心共建</span>`

            return `
          <article class="ctb-card ctb-accent-${accent}">
            <div class="ctb-card-top">
              <div class="ctb-avatar-ring">
                <div class="ctb-avatar" style="background:${accentGrad(accent)};">${avatarInner}</div>
                ${c.featured !== false ? '<span class="ctb-verified-dot" title="核心贡献者"></span>' : ''}
              </div>
              <div class="ctb-identity">
                <div class="ctb-name-row">
                  <h3 class="ctb-name">${escapeHtml(c.name)}</h3>
                  ${c.featured !== false ? '<span class="ctb-core-badge">CORE</span>' : ''}
                </div>
                <div class="ctb-role">${escapeHtml(c.role || '核心贡献者')}</div>
                ${c.handle ? `<div class="ctb-handle">@${escapeHtml(c.handle)}</div>` : ''}
              </div>
            </div>
            ${c.bio ? `<p class="ctb-bio">${escapeHtml(c.bio)}</p>` : ''}
            ${tagsHtml}
            <div class="ctb-foot">
              <div class="ctb-stats">${statsHtml}</div>
            </div>
          </article>`
          })
          .join('')}</div>`
      : `<div class="empty-panel">暂未收录核心贡献者。</div>`

  const gitHtml =
    gitRepos.length > 0
      ? `<div class="git-grid">${gitRepos
          .map((r) => {
            const cloneCmd = `git clone ${baseUrl}${r.clonePath}`
            return `
          <div class="git-card">
            <div class="git-card-top">
              <div class="git-repo-name">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>
                <span>${escapeHtml(r.name)}.git</span>
              </div>
              <span class="pill-subtle">${r.empty ? '空仓库' : `${escapeHtml(r.branchCount)} 分支 · ${escapeHtml(r.commitCount)} 提交`}</span>
            </div>
            <p class="git-desc">${escapeHtml(r.description || '局域网 Git 协作代码库 · 免密克隆，使用 ToolBox 账号即可安全推送。')}</p>
            <div class="git-cmd-row">
              <code class="git-cmd">${escapeHtml(cloneCmd)}</code>
              <button type="button" class="btn-icon-sm" data-copy="${escapeHtml(cloneCmd)}" title="复制克隆命令">复制</button>
            </div>
            <div class="git-card-actions">
              <span class="mono-dim">${escapeHtml(r.clonePath)}</span>
              <a class="link-arrow" href="/git?repo=${encodeURIComponent(r.name)}">浏览代码与提交 →</a>
            </div>
          </div>`
          })
          .join('')}</div>`
      : `<div class="empty-panel">暂无 Git 仓库，点击右上角前往 <a href="/git">Git 协作中心</a> 一键初始化团队代码库。</div>`

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>ToolBox · 模块化团队桌面工作台与局域网中心</title>
  <link rel="icon" type="image/png" href="/assets/icon.png" />
  <style>
    :root {
      --bg: #050507;
      --bg-elevated: #0b0b0f;
      --surface: rgba(18, 18, 24, 0.72);
      --surface-solid: #111116;
      --surface-hover: rgba(28, 28, 36, 0.86);
      --border: rgba(255, 255, 255, 0.085);
      --border-strong: rgba(255, 255, 255, 0.16);
      --text: #f5f5f7;
      --text-2: #a1a1aa;
      --text-3: #71717a;
      --amber: #f59e0b;
      --amber-soft: rgba(245, 158, 11, 0.14);
      --emerald: #10b981;
      --sky: #38bdf8;
      --mono: ui-monospace, 'Cascadia Mono', 'JetBrains Mono', Consolas, monospace;
      --sans: 'Segoe UI Variable Text', 'Inter', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei UI', sans-serif;
    }

    *, *::before, *::after { box-sizing: border-box; }
    html { scroll-behavior: smooth; color-scheme: dark; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: var(--sans);
      font-size: 14px;
      line-height: 1.6;
      -webkit-font-smoothing: antialiased;
      overflow-x: hidden;
    }

    /* Subtle Ambient Backdrop */
    .ambient-bg {
      position: fixed;
      inset: 0;
      z-index: -1;
      pointer-events: none;
      background:
        radial-gradient(900px 460px at 50% -60px, rgba(245, 158, 11, 0.095), transparent 68%),
        radial-gradient(760px 480px at 82% 18%, rgba(56, 189, 248, 0.055), transparent 70%),
        radial-gradient(640px 420px at 14% 24%, rgba(168, 85, 247, 0.045), transparent 70%);
    }
    .grid-overlay {
      position: fixed;
      inset: 0;
      z-index: -1;
      pointer-events: none;
      background-image: radial-gradient(rgba(255, 255, 255, 0.07) 1px, transparent 1px);
      background-size: 28px 28px;
      mask-image: radial-gradient(ellipse 80% 55% at 50% 12%, #000 10%, transparent 78%);
      -webkit-mask-image: radial-gradient(ellipse 80% 55% at 50% 12%, #000 10%, transparent 78%);
    }

    a { color: inherit; text-decoration: none; }
    button { font-family: inherit; }

    .container {
      max-width: 1180px;
      margin: 0 auto;
      padding: 0 24px;
    }

    /* Sticky Glass Navbar */
    .nav-wrap {
      position: sticky;
      top: 0;
      z-index: 40;
      backdrop-filter: blur(20px) saturate(150%);
      -webkit-backdrop-filter: blur(20px) saturate(150%);
      background: rgba(5, 5, 7, 0.72);
      border-bottom: 1px solid rgba(255, 255, 255, 0.065);
    }
    .nav {
      height: 60px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 20px;
    }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      font-weight: 650;
      font-size: 15px;
      letter-spacing: -0.02em;
    }
    .brand-icon {
      width: 28px;
      height: 28px;
      border-radius: 8px;
      background: linear-gradient(145deg, rgba(255,255,255,0.11), rgba(255,255,255,0.03));
      border: 1px solid rgba(255,255,255,0.12);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      box-shadow: inset 0 1px 0 rgba(255,255,255,0.14);
    }
    .ver-pill {
      font-family: var(--mono);
      font-size: 11px;
      font-weight: 500;
      color: var(--text-2);
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: rgba(255, 255, 255, 0.03);
    }
    .nav-links {
      display: flex;
      align-items: center;
      gap: 4px;
    }
    .nav-links a {
      font-size: 13px;
      color: var(--text-2);
      padding: 6px 12px;
      border-radius: 8px;
      transition: color 0.15s, background-color 0.15s;
    }
    .nav-links a:hover {
      color: var(--text);
      background: rgba(255, 255, 255, 0.05);
    }
    .nav-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    /* Buttons */
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 7px;
      height: 36px;
      padding: 0 16px;
      border-radius: 10px;
      font-size: 13px;
      font-weight: 600;
      border: 1px solid transparent;
      cursor: pointer;
      white-space: nowrap;
      transition: transform 0.15s ease, background-color 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
    }
    .btn:active { transform: translateY(1px); }
    .btn-sm { height: 32px; padding: 0 12px; font-size: 12.5px; border-radius: 8px; }
    .btn-lg { height: 44px; padding: 0 22px; font-size: 14px; border-radius: 12px; }
    .btn-primary {
      background: linear-gradient(180deg, #ffffff 0%, #e4e4e7 100%);
      color: #09090b;
      box-shadow: 0 1px 0 rgba(255,255,255,0.6) inset, 0 8px 24px rgba(255,255,255,0.1);
    }
    .btn-primary:hover {
      background: #ffffff;
      box-shadow: 0 1px 0 rgba(255,255,255,0.8) inset, 0 12px 30px rgba(255,255,255,0.16);
    }
    .btn-glass {
      background: rgba(255, 255, 255, 0.045);
      color: var(--text);
      border-color: var(--border-strong);
      box-shadow: inset 0 1px 0 rgba(255,255,255,0.07);
    }
    .btn-glass:hover {
      background: rgba(255, 255, 255, 0.09);
      border-color: rgba(255, 255, 255, 0.25);
    }

    /* Hero Section */
    .hero {
      padding: 68px 0 42px;
      text-align: center;
      position: relative;
    }
    .status-pill {
      display: inline-flex;
      align-items: center;
      gap: 9px;
      padding: 5px 14px 5px 11px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.035);
      border: 1px solid rgba(255, 255, 255, 0.1);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
      font-size: 12px;
      color: var(--text-2);
      margin-bottom: 24px;
    }
    .status-dot {
      width: 7px;
      height: 7px;
      border-radius: 99px;
      background: var(--emerald);
      box-shadow: 0 0 0 4px rgba(16, 185, 129, 0.18);
      animation: pulse 2.4s infinite;
    }
    @keyframes pulse {
      0%, 100% { box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.22); }
      50% { box-shadow: 0 0 0 7px rgba(16, 185, 129, 0.04); }
    }
    .status-pill strong { color: var(--text); font-weight: 600; }

    .hero h1 {
      margin: 0 auto 18px;
      max-width: 820px;
      font-size: clamp(34px, 5.2vw, 58px);
      font-weight: 700;
      line-height: 1.12;
      letter-spacing: -0.038em;
      background: linear-gradient(180deg, #ffffff 18%, rgba(255, 255, 255, 0.68) 100%);
      -webkit-background-clip: text;
      background-clip: text;
      color: transparent;
    }
    .hero h1 .accent-word {
      background: linear-gradient(120deg, #fde68a 0%, #f59e0b 52%, #fb923c 100%);
      -webkit-background-clip: text;
      background-clip: text;
      color: transparent;
    }
    .hero-sub {
      max-width: 640px;
      margin: 0 auto 30px;
      font-size: 15.5px;
      line-height: 1.7;
      color: var(--text-2);
    }

    .hero-cta {
      display: flex;
      align-items: center;
      justify-content: center;
      flex-wrap: wrap;
      gap: 12px;
      margin-bottom: 18px;
    }
    .btn-meta {
      font-family: var(--mono);
      font-size: 11px;
      opacity: 0.65;
      font-weight: 500;
    }
    .server-addr-bar {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      padding: 5px 7px 5px 14px;
      border-radius: 10px;
      background: rgba(255, 255, 255, 0.03);
      border: 1px solid var(--border);
      font-size: 12px;
      color: var(--text-3);
    }
    .server-addr-bar code {
      font-family: var(--mono);
      color: #e4e4e7;
      font-size: 12px;
    }
    .btn-icon-sm {
      height: 26px;
      padding: 0 10px;
      border-radius: 7px;
      border: 1px solid var(--border);
      background: rgba(255, 255, 255, 0.05);
      color: var(--text-2);
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.15s;
    }
    .btn-icon-sm:hover {
      background: rgba(255, 255, 255, 0.11);
      color: var(--text);
      border-color: var(--border-strong);
    }

    /* Interactive Pure-Transparent Screenshot Showcase Stage */
    .showcase-section {
      padding: 18px 0 64px;
    }
    .showcase-tabs {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-wrap: wrap;
      gap: 4px;
      padding: 5px;
      border-radius: 14px;
      background: rgba(18, 18, 24, 0.85);
      border: 1px solid var(--border);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
      margin: 0 auto 28px;
    }
    .showcase-tabs-wrap {
      display: flex;
      justify-content: center;
    }
    .sc-tab {
      height: 34px;
      padding: 0 16px;
      border-radius: 10px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-2);
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.18s ease;
    }
    .sc-tab:hover { color: var(--text); }
    .sc-tab.active {
      background: rgba(255, 255, 255, 0.09);
      color: #ffffff;
      border-color: rgba(255, 255, 255, 0.13);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12), 0 4px 12px rgba(0, 0, 0, 0.25);
    }

    .stage-wrapper {
      position: relative;
      max-width: 1060px;
      margin: 0 auto;
    }
    .stage-aura {
      position: absolute;
      inset: 6% 8% -4%;
      z-index: 0;
      border-radius: 40px;
      background: radial-gradient(ellipse at 50% 42%, rgba(245, 158, 11, 0.14), rgba(56, 189, 248, 0.06) 45%, transparent 74%);
      filter: blur(42px);
      pointer-events: none;
      transition: opacity 0.35s ease;
    }
    .stage-viewport {
      position: relative;
      z-index: 1;
      display: flex;
      justify-content: center;
      align-items: center;
      background: transparent;
      cursor: zoom-in;
    }
    /* Pure transparent PNG floating directly on ambient backdrop */
    .stage-img {
      display: block;
      width: 100%;
      max-width: 1040px;
      height: auto;
      background: transparent !important;
      filter: drop-shadow(0 34px 68px rgba(0, 0, 0, 0.82)) drop-shadow(0 6px 18px rgba(0, 0, 0, 0.45));
      transition: opacity 0.24s ease, transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
      user-select: none;
    }
    .stage-img.switching {
      opacity: 0.22;
      transform: scale(0.992);
    }

    .stage-caption-bar {
      position: relative;
      z-index: 2;
      max-width: 1020px;
      margin: 22px auto 0;
      padding: 14px 18px;
      border-radius: 14px;
      background: rgba(16, 16, 22, 0.72);
      border: 1px solid var(--border);
      backdrop-filter: blur(14px);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
    }
    .stage-caption-text {
      min-width: 0;
      flex: 1;
    }
    .stage-caption-top {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-bottom: 3px;
    }
    .stage-badge {
      font-family: var(--mono);
      font-size: 10px;
      font-weight: 600;
      letter-spacing: 0.08em;
      color: var(--amber);
      background: var(--amber-soft);
      border: 1px solid rgba(245, 158, 11, 0.25);
      padding: 1px 7px;
      border-radius: 999px;
    }
    .stage-caption-title {
      font-size: 14px;
      font-weight: 600;
      color: var(--text);
    }
    .stage-caption-desc {
      margin: 0;
      font-size: 12.5px;
      color: var(--text-2);
    }
    .stage-caption-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }

    /* Filmstrip Thumbnails */
    .thumb-strip {
      max-width: 1020px;
      margin: 14px auto 0;
      display: grid;
      grid-template-columns: repeat(5, 1fr);
      gap: 10px;
    }
    .thumb-card {
      position: relative;
      padding: 8px 8px 9px;
      border-radius: 12px;
      border: 1px solid var(--border);
      background: rgba(16, 16, 22, 0.56);
      cursor: pointer;
      transition: all 0.18s ease;
      text-align: left;
    }
    .thumb-card:hover {
      border-color: var(--border-strong);
      background: rgba(24, 24, 32, 0.78);
      transform: translateY(-2px);
    }
    .thumb-card.active {
      border-color: rgba(245, 158, 11, 0.5);
      background: rgba(245, 158, 11, 0.07);
      box-shadow: 0 0 0 1px rgba(245, 158, 11, 0.2);
    }
    .thumb-card img {
      display: block;
      width: 100%;
      aspect-ratio: 1360 / 860;
      object-fit: contain;
      background: transparent;
      filter: drop-shadow(0 4px 10px rgba(0, 0, 0, 0.45));
      margin-bottom: 7px;
    }
    .thumb-label {
      display: block;
      font-size: 11.5px;
      font-weight: 500;
      color: var(--text-2);
      text-align: center;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .thumb-card.active .thumb-label { color: var(--text); font-weight: 600; }

    /* Section Headings */
    .section {
      padding: 64px 0;
      border-top: 1px solid rgba(255, 255, 255, 0.055);
    }
    .sec-head {
      display: flex;
      align-items: flex-end;
      justify-content: space-between;
      gap: 20px;
      flex-wrap: wrap;
      margin-bottom: 28px;
    }
    .sec-kicker {
      font-family: var(--mono);
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: var(--amber);
      margin-bottom: 8px;
    }
    .sec-title {
      margin: 0;
      font-size: clamp(22px, 3vw, 30px);
      font-weight: 700;
      letter-spacing: -0.03em;
      color: var(--text);
    }
    .sec-sub {
      margin: 6px 0 0;
      font-size: 13.5px;
      color: var(--text-2);
      max-width: 580px;
    }

    /* Bento Features Grid */
    .bento-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 14px;
    }
    .bento-card {
      position: relative;
      padding: 22px 22px 24px;
      border-radius: 16px;
      background: linear-gradient(180deg, rgba(22, 22, 30, 0.72) 0%, rgba(13, 13, 18, 0.85) 100%);
      border: 1px solid var(--border);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
      transition: border-color 0.2s ease, transform 0.2s ease;
    }
    .bento-card:hover {
      border-color: rgba(255, 255, 255, 0.18);
      transform: translateY(-2px);
    }
    .bento-icon {
      width: 38px;
      height: 38px;
      border-radius: 10px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      margin-bottom: 14px;
      background: rgba(255, 255, 255, 0.045);
      border: 1px solid rgba(255, 255, 255, 0.09);
      color: var(--text);
    }
    .bento-card h3 {
      margin: 0 0 8px;
      font-size: 15px;
      font-weight: 600;
      letter-spacing: -0.015em;
    }
    .bento-card p {
      margin: 0;
      font-size: 13px;
      line-height: 1.65;
      color: var(--text-2);
    }
    .bento-tags {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 14px;
    }
    .mini-chip {
      font-family: var(--mono);
      font-size: 10.5px;
      color: var(--text-2);
      padding: 2px 8px;
      border-radius: 6px;
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid rgba(255, 255, 255, 0.07);
    }

    /* Core Contributors Showcase */
    .ctb-grid {
      display: grid;
      gap: 16px;
      margin: 0 auto;
    }
    .ctb-cols-1 { grid-template-columns: 1fr; max-width: 460px; }
    .ctb-cols-2 { grid-template-columns: repeat(2, 1fr); max-width: 920px; }
    .ctb-cols-3 { grid-template-columns: repeat(3, 1fr); }
    .ctb-card {
      position: relative;
      padding: 24px;
      border-radius: 18px;
      background: linear-gradient(180deg, rgba(22, 22, 30, 0.84) 0%, rgba(11, 11, 16, 0.95) 100%);
      border: 1px solid var(--border);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.07), 0 18px 40px rgba(0, 0, 0, 0.32);
      overflow: hidden;
      display: flex;
      flex-direction: column;
      gap: 14px;
      transition: transform 0.22s ease, border-color 0.22s ease, box-shadow 0.22s ease;
    }
    .ctb-card:hover {
      transform: translateY(-3px);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.1), 0 24px 52px rgba(0, 0, 0, 0.48);
    }
    .ctb-card::before {
      content: '';
      position: absolute;
      inset: 0 0 auto 0;
      height: 126px;
      pointer-events: none;
    }
    .ctb-accent-amber { border-color: rgba(245, 158, 11, 0.28); }
    .ctb-accent-amber:hover { border-color: rgba(245, 158, 11, 0.5); }
    .ctb-accent-amber::before { background: radial-gradient(300px 115px at 18% 0%, rgba(245, 158, 11, 0.2), transparent 74%); }
    .ctb-accent-emerald { border-color: rgba(16, 185, 129, 0.28); }
    .ctb-accent-emerald:hover { border-color: rgba(16, 185, 129, 0.48); }
    .ctb-accent-emerald::before { background: radial-gradient(300px 115px at 18% 0%, rgba(16, 185, 129, 0.2), transparent 74%); }
    .ctb-accent-sky { border-color: rgba(56, 189, 248, 0.28); }
    .ctb-accent-sky:hover { border-color: rgba(56, 189, 248, 0.48); }
    .ctb-accent-sky::before { background: radial-gradient(300px 115px at 18% 0%, rgba(56, 189, 248, 0.2), transparent 74%); }
    .ctb-accent-violet { border-color: rgba(168, 85, 247, 0.28); }
    .ctb-accent-violet:hover { border-color: rgba(168, 85, 247, 0.5); }
    .ctb-accent-violet::before { background: radial-gradient(300px 115px at 18% 0%, rgba(168, 85, 247, 0.22), transparent 74%); }
    .ctb-accent-rose { border-color: rgba(251, 113, 133, 0.28); }
    .ctb-accent-rose:hover { border-color: rgba(251, 113, 133, 0.5); }
    .ctb-accent-rose::before { background: radial-gradient(300px 115px at 18% 0%, rgba(251, 113, 133, 0.2), transparent 74%); }

    .ctb-card-top {
      position: relative;
      display: flex;
      align-items: center;
      gap: 16px;
    }
    .ctb-avatar-ring {
      position: relative;
      padding: 3px;
      border-radius: 999px;
      background: linear-gradient(145deg, rgba(255, 255, 255, 0.26), rgba(255, 255, 255, 0.04));
      box-shadow: 0 12px 28px rgba(0, 0, 0, 0.52);
      flex-shrink: 0;
    }
    .ctb-avatar {
      width: 64px;
      height: 64px;
      border-radius: 999px;
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 21px;
      font-weight: 700;
      color: #ffffff;
      letter-spacing: -0.02em;
      background: #171720;
    }
    .ctb-avatar img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
    .ctb-verified-dot {
      position: absolute;
      right: 2px;
      bottom: 2px;
      width: 14px;
      height: 14px;
      border-radius: 999px;
      background: #10b981;
      border: 2.5px solid #0e0e13;
      box-shadow: 0 0 10px rgba(16, 185, 129, 0.6);
    }
    .ctb-identity { min-width: 0; flex: 1; }
    .ctb-name-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .ctb-name {
      margin: 0;
      font-size: 17px;
      font-weight: 700;
      letter-spacing: -0.02em;
      color: #ffffff;
    }
    .ctb-core-badge {
      font-family: var(--mono);
      font-size: 9.5px;
      font-weight: 700;
      letter-spacing: 0.08em;
      padding: 2px 7px;
      border-radius: 999px;
      color: #fbbf24;
      background: rgba(245, 158, 11, 0.14);
      border: 1px solid rgba(245, 158, 11, 0.34);
    }
    .ctb-role { font-size: 12.5px; color: #d4d4d8; margin-top: 3px; font-weight: 500; }
    .ctb-handle { font-family: var(--mono); font-size: 11px; color: var(--text-3); margin-top: 2px; }
    .ctb-bio {
      position: relative;
      margin: 0;
      font-size: 13px;
      line-height: 1.68;
      color: var(--text-2);
    }
    .ctb-tags {
      position: relative;
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .ctb-tag {
      font-size: 11px;
      padding: 2px 9px;
      border-radius: 999px;
      color: var(--text-2);
      background: rgba(255, 255, 255, 0.045);
      border: 1px solid rgba(255, 255, 255, 0.08);
    }
    .ctb-foot {
      position: relative;
      margin-top: auto;
      padding-top: 12px;
      border-top: 1px solid rgba(255, 255, 255, 0.06);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .ctb-stats { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .ctb-stat-chip {
      font-family: var(--mono);
      font-size: 11.5px;
      color: var(--text-3);
    }
    .ctb-stat-chip strong { color: var(--text); font-weight: 600; }

    /* Downloads Section */
    .plat-switcher {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 4px;
      border-radius: 12px;
      background: rgba(18, 18, 24, 0.9);
      border: 1px solid var(--border);
    }
    .plat-tab {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      height: 34px;
      padding: 0 14px;
      border-radius: 8px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-2);
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.16s ease;
    }
    .plat-tab:hover { color: var(--text); }
    .plat-tab.active {
      background: rgba(255, 255, 255, 0.095);
      color: #ffffff;
      border-color: rgba(255, 255, 255, 0.14);
      font-weight: 600;
    }
    .plat-ver {
      font-family: var(--mono);
      font-size: 10.5px;
      padding: 1px 6px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.06);
      color: var(--text-3);
    }
    .plat-tab.active .plat-ver { color: #fbbf24; background: rgba(245, 158, 11, 0.15); }
    .dl-panel { display: none; }
    .dl-panel.active { display: block; }
    .mac-tip-box {
      margin-top: 14px;
      padding: 13px 16px;
      border-radius: 12px;
      background: rgba(56, 189, 248, 0.06);
      border: 1px solid rgba(56, 189, 248, 0.2);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      flex-wrap: wrap;
      font-size: 12.5px;
      color: var(--text-2);
    }
    .mac-tip-box strong { color: #bae6fd; }
    .mac-cmd-pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 4px 6px 4px 11px;
      border-radius: 8px;
      background: #08080b;
      border: 1px solid rgba(255, 255, 255, 0.1);
    }
    .mac-cmd-pill code { font-family: var(--mono); font-size: 11.5px; color: #e4e4e7; }

    .release-notes-box {
      margin-bottom: 18px;
      padding: 16px 20px;
      border-radius: 14px;
      background: rgba(16, 16, 22, 0.72);
      border: 1px solid var(--border);
      display: flex;
      align-items: flex-start;
      gap: 14px;
    }
    .rn-badge {
      flex-shrink: 0;
      font-family: var(--mono);
      font-size: 11px;
      font-weight: 600;
      padding: 3px 9px;
      border-radius: 7px;
      color: #10b981;
      background: rgba(16, 185, 129, 0.12);
      border: 1px solid rgba(16, 185, 129, 0.28);
    }
    .rn-text {
      font-size: 13px;
      color: #d4d4d8;
      white-space: pre-wrap;
      line-height: 1.65;
    }
    .dl-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 14px;
    }
    .dl-card {
      padding: 22px;
      border-radius: 16px;
      background: linear-gradient(180deg, rgba(20, 20, 27, 0.8) 0%, rgba(12, 12, 16, 0.92) 100%);
      border: 1px solid var(--border);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .dl-card-featured {
      border-color: rgba(245, 158, 11, 0.34);
      background:
        radial-gradient(420px 180px at 100% 0%, rgba(245, 158, 11, 0.09), transparent 65%),
        linear-gradient(180deg, rgba(22, 22, 29, 0.88) 0%, rgba(12, 12, 16, 0.96) 100%);
    }
    .dl-card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .dl-tag {
      font-size: 11px;
      font-weight: 600;
      padding: 2px 9px;
      border-radius: 999px;
      border: 1px solid var(--border);
      color: var(--text-2);
      background: rgba(255, 255, 255, 0.04);
    }
    .dl-tag.primary {
      color: #fbbf24;
      background: rgba(245, 158, 11, 0.14);
      border-color: rgba(245, 158, 11, 0.3);
    }
    .dl-title { font-size: 16px; font-weight: 650; letter-spacing: -0.02em; }
    .dl-desc { margin: 0; font-size: 13px; color: var(--text-2); }
    .dl-file-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      font-family: var(--mono);
      font-size: 11.5px;
      color: var(--text-3);
    }
    .dl-footer {
      margin-top: auto;
      padding-top: 10px;
      border-top: 1px solid rgba(255, 255, 255, 0.06);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .hash-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 9px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: rgba(0, 0, 0, 0.28);
      font-family: var(--mono);
      font-size: 11px;
      color: var(--text-3);
      cursor: pointer;
      transition: border-color 0.15s, color 0.15s;
    }
    .hash-pill:hover { border-color: var(--border-strong); color: var(--text-2); }
    .hash-label { color: var(--text-2); font-weight: 600; }
    .sub-banner {
      margin: 18px 0 12px;
      padding: 12px 16px;
      border-radius: 12px;
      background: rgba(245, 158, 11, 0.08);
      border: 1px solid rgba(245, 158, 11, 0.24);
      font-size: 12.5px;
      color: #fde68a;
    }
    .quickstart-strip {
      margin-top: 18px;
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 10px;
    }
    .qs-item {
      padding: 13px 16px;
      border-radius: 12px;
      background: rgba(255, 255, 255, 0.025);
      border: 1px solid rgba(255, 255, 255, 0.065);
      display: flex;
      align-items: center;
      gap: 12px;
      font-size: 12.5px;
      color: var(--text-2);
    }
    .qs-num {
      width: 24px;
      height: 24px;
      border-radius: 7px;
      background: rgba(255, 255, 255, 0.07);
      color: var(--text);
      font-family: var(--mono);
      font-size: 11.5px;
      font-weight: 700;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }

    /* Marketplace Explorer */
    .market-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      margin-bottom: 18px;
    }
    .filter-pills {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
    }
    .f-pill {
      height: 30px;
      padding: 0 12px;
      border-radius: 9px;
      border: 1px solid var(--border);
      background: rgba(255, 255, 255, 0.03);
      color: var(--text-2);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.15s;
    }
    .f-pill:hover { color: var(--text); border-color: var(--border-strong); }
    .f-pill.active {
      background: #f4f4f6;
      color: #09090b;
      border-color: transparent;
      font-weight: 600;
    }
    .market-controls {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .search-box {
      height: 32px;
      width: 230px;
      padding: 0 12px;
      border-radius: 9px;
      border: 1px solid var(--border);
      background: rgba(14, 14, 19, 0.9);
      color: var(--text);
      font-size: 12.5px;
      outline: none;
    }
    .search-box:focus { border-color: var(--border-strong); }
    .search-box::placeholder { color: var(--text-3); }

    .market-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 14px;
    }
    .plugin-card {
      position: relative;
      padding: 18px;
      border-radius: 15px;
      background: linear-gradient(180deg, rgba(19, 19, 25, 0.8) 0%, rgba(12, 12, 16, 0.9) 100%);
      border: 1px solid var(--border);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.055);
      display: flex;
      flex-direction: column;
      gap: 10px;
      transition: border-color 0.18s ease, transform 0.18s ease;
    }
    .plugin-card:hover {
      border-color: rgba(255, 255, 255, 0.19);
      transform: translateY(-2px);
    }
    .plugin-card.rank-1 {
      border-color: rgba(245, 158, 11, 0.42);
      background:
        radial-gradient(280px 120px at 0% 0%, rgba(245, 158, 11, 0.12), transparent 70%),
        linear-gradient(180deg, rgba(22, 21, 24, 0.9) 0%, rgba(12, 12, 16, 0.94) 100%);
    }
    .plugin-card.rank-2 {
      border-color: rgba(203, 213, 225, 0.28);
      background:
        radial-gradient(260px 120px at 0% 0%, rgba(203, 213, 225, 0.09), transparent 70%),
        linear-gradient(180deg, rgba(20, 21, 26, 0.88) 0%, rgba(12, 12, 16, 0.94) 100%);
    }
    .plugin-card.rank-3 {
      border-color: rgba(217, 119, 6, 0.3);
      background:
        radial-gradient(260px 120px at 0% 0%, rgba(217, 119, 6, 0.09), transparent 70%),
        linear-gradient(180deg, rgba(21, 19, 22, 0.88) 0%, rgba(12, 12, 16, 0.94) 100%);
    }
    .pc-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .pc-badges { display: flex; align-items: center; gap: 6px; }
    .rank-tag {
      font-family: var(--mono);
      font-size: 10px;
      font-weight: 700;
      padding: 2px 7px;
      border-radius: 6px;
    }
    .rank-tag.r1 { color: #fbbf24; background: rgba(245, 158, 11, 0.16); border: 1px solid rgba(245, 158, 11, 0.34); }
    .rank-tag.r2 { color: #e2e8f0; background: rgba(203, 213, 225, 0.12); border: 1px solid rgba(203, 213, 225, 0.26); }
    .rank-tag.r3 { color: #fdba74; background: rgba(217, 119, 6, 0.15); border: 1px solid rgba(217, 119, 6, 0.3); }
    .rt-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-family: var(--mono);
      font-size: 10.5px;
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: rgba(255, 255, 255, 0.035);
      color: var(--text-2);
    }
    .rt-dot { width: 6px; height: 6px; border-radius: 99px; }
    .rt-node .rt-dot { background: #10b981; }
    .rt-python .rt-dot { background: #f59e0b; }
    .rt-web .rt-dot { background: #38bdf8; }
    .pc-title {
      font-size: 15px;
      font-weight: 650;
      letter-spacing: -0.015em;
      display: flex;
      align-items: baseline;
      gap: 7px;
    }
    .pc-ver { font-family: var(--mono); font-size: 11px; color: var(--text-3); font-weight: 500; }
    .pc-desc {
      margin: 0;
      font-size: 12.5px;
      color: var(--text-2);
      line-height: 1.6;
      display: -webkit-box;
      -webkit-line-clamp: 3;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .pc-foot {
      margin-top: auto;
      padding-top: 10px;
      border-top: 1px solid rgba(255, 255, 255, 0.06);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .pc-meta {
      font-size: 11.5px;
      color: var(--text-3);
      display: flex;
      flex-direction: column;
      gap: 1px;
      min-width: 0;
    }
    .pc-meta strong { color: var(--text-2); font-weight: 500; }

    /* Git Section */
    .git-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 14px;
    }
    .git-card {
      padding: 20px;
      border-radius: 16px;
      background: linear-gradient(180deg, rgba(19, 19, 25, 0.8) 0%, rgba(12, 12, 16, 0.92) 100%);
      border: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .git-card-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .git-repo-name {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-family: var(--mono);
      font-size: 14.5px;
      font-weight: 600;
    }
    .pill-subtle {
      font-family: var(--mono);
      font-size: 11px;
      color: var(--text-2);
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: rgba(255, 255, 255, 0.03);
    }
    .git-desc { margin: 0; font-size: 12.5px; color: var(--text-2); }
    .git-cmd-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 7px 8px 7px 12px;
      border-radius: 9px;
      background: #08080b;
      border: 1px solid rgba(255, 255, 255, 0.08);
    }
    .git-cmd {
      font-family: var(--mono);
      font-size: 11.5px;
      color: #d4d4d8;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .git-card-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-top: 2px;
    }
    .link-arrow {
      font-size: 12.5px;
      font-weight: 500;
      color: #f4f4f6;
      transition: color 0.15s;
    }
    .link-arrow:hover { color: var(--amber); }

    .mono-dim { font-family: var(--mono); font-size: 11.5px; color: var(--text-3); }
    .empty-panel {
      padding: 28px;
      border-radius: 14px;
      border: 1px dashed rgba(255, 255, 255, 0.14);
      background: rgba(18, 18, 24, 0.5);
      text-align: center;
      color: var(--text-2);
      font-size: 13px;
    }
    .empty-panel a { color: #fff; text-decoration: underline; }

    /* Footer */
    .footer {
      border-top: 1px solid rgba(255, 255, 255, 0.06);
      padding: 34px 0 48px;
      color: var(--text-3);
      font-size: 12.5px;
    }
    .footer-inner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
    }
    .footer-links {
      display: flex;
      align-items: center;
      gap: 16px;
      flex-wrap: wrap;
      font-family: var(--mono);
      font-size: 11.5px;
    }
    .footer-links a:hover { color: var(--text); }

    /* Lightbox Modal (supports Dark / Light / Transparent Checkerboard preview!) */
    .lightbox {
      position: fixed;
      inset: 0;
      z-index: 80;
      background: rgba(4, 4, 6, 0.86);
      backdrop-filter: blur(18px);
      display: none;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 24px;
      gap: 14px;
    }
    .lightbox.open { display: flex; }
    .lb-bar {
      width: 100%;
      max-width: 1180px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }
    .lb-title { font-size: 14px; font-weight: 600; color: #fff; }
    .lb-controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .lb-stage {
      width: 100%;
      max-width: 1180px;
      max-height: 78vh;
      padding: 22px;
      border-radius: 20px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: auto;
      transition: background 0.2s ease;
    }
    .lb-stage.bg-dark {
      background: radial-gradient(circle at 50% 30%, #171722, #09090d);
    }
    .lb-stage.bg-light {
      background: linear-gradient(145deg, #f4f4f7, #e4e4ec);
    }
    .lb-stage.bg-alpha {
      background-color: #1c1c22;
      background-image:
        linear-gradient(45deg, #2b2b34 25%, transparent 25%),
        linear-gradient(-45deg, #2b2b34 25%, transparent 25%),
        linear-gradient(45deg, transparent 75%, #2b2b34 75%),
        linear-gradient(-45deg, transparent 75%, #2b2b34 75%);
      background-size: 20px 20px;
      background-position: 0 0, 0 10px, 10px -10px, -10px 0;
    }
    .lb-stage img {
      max-width: 100%;
      max-height: 70vh;
      width: auto;
      height: auto;
      background: transparent;
      filter: drop-shadow(0 20px 44px rgba(0, 0, 0, 0.45));
    }

    /* Toast */
    .toast {
      position: fixed;
      right: 22px;
      bottom: 22px;
      z-index: 100;
      padding: 9px 16px;
      border-radius: 10px;
      background: #f4f4f6;
      color: #09090b;
      font-size: 12.5px;
      font-weight: 600;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
      opacity: 0;
      transform: translateY(8px);
      pointer-events: none;
      transition: opacity 0.18s, transform 0.18s;
    }
    .toast.show { opacity: 1; transform: translateY(0); }

    @media (max-width: 960px) {
      .bento-grid, .market-grid, .ctb-cols-3 { grid-template-columns: repeat(2, 1fr); }
      .dl-grid, .git-grid, .quickstart-strip { grid-template-columns: 1fr; }
      .thumb-strip { grid-template-columns: repeat(3, 1fr); }
      .nav-links { display: none; }
    }
    @media (max-width: 620px) {
      .bento-grid, .market-grid, .ctb-cols-2, .ctb-cols-3 { grid-template-columns: 1fr; }
      .thumb-strip { grid-template-columns: repeat(2, 1fr); }
      .hero { padding-top: 44px; }
    }
  </style>
</head>
<body>
  <div class="ambient-bg"></div>
  <div class="grid-overlay"></div>

  <!-- Sticky Frosted Navbar -->
  <header class="nav-wrap">
    <div class="container nav">
      <a href="#" class="brand">
        <span class="brand-icon">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect x="1.2" y="1.2" width="5.8" height="5.8" rx="1.5" fill="#f5f5f7" />
            <rect x="9" y="1.2" width="5.8" height="5.8" rx="1.5" stroke="#f5f5f7" stroke-width="1.2" opacity="0.45" />
            <circle cx="11.9" cy="4.1" r="1.45" fill="#f59e0b" />
            <rect x="1.2" y="9" width="5.8" height="5.8" rx="1.5" stroke="#f5f5f7" stroke-width="1.2" opacity="0.45" />
            <rect x="9" y="9" width="5.8" height="5.8" rx="1.5" fill="#f5f5f7" opacity="0.88" />
          </svg>
        </span>
        <span>ToolBox</span>
        <span class="ver-pill">v${escapeHtml(displayVersion)}</span>
      </a>

      <nav class="nav-links" aria-label="主导航">
        <a href="#showcase">界面预览</a>
        <a href="#features">核心特性</a>
        <a href="#contributors">核心贡献</a>
        <a href="#downloads">客户端下载</a>
        <a href="#marketplace">插件广场</a>
        <a href="#git">Git 协作</a>
      </nav>

      <div class="nav-actions">
        <a class="btn btn-sm btn-glass" href="/git">Git 协作中心 ↗</a>
        <a class="btn btn-sm btn-primary" href="${primaryDownload ? escapeHtml(primaryDownload.url) : '#downloads'}">下载客户端</a>
      </div>
    </div>
  </header>

  <main>
    <!-- Hero -->
    <section class="hero">
      <div class="container">
        <div class="status-pill">
          <span class="status-dot"></span>
          <span>局域网中心在线</span>
          <span>·</span>
          <strong>v${escapeHtml(displayVersion)}</strong>
          <span>·</span>
          <span>${marketStore.length} 款插件</span>
          <span>·</span>
          <span>${gitRepos.length} 个 Git 仓库</span>
          <span>·</span>
          <span>${usersCount} 位成员</span>
        </div>

        <h1>为团队打造的<span class="accent-word">模块化</span>桌面工作台</h1>
        <p class="hero-sub">
          内置 Python (<code>uv</code>)、Node (<code>pnpm</code>) 与 FFmpeg 引擎，将常用效率工具、团队热插拔插件广场、MCP AI 工具服务与局域网 Git 协作融于一体，开箱即用。
        </p>

        <div class="hero-cta" id="heroCtaBar">
          ${
            primarySetup
              ? `<a id="heroPrimaryBtn" class="btn btn-lg btn-primary" href="${escapeHtml(primarySetup.url)}">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                  <span id="heroPrimaryLabel">下载 Windows 安装包</span>
                  <span id="heroPrimaryMeta" class="btn-meta">v${escapeHtml(release?.artifacts?.setup ? release.version : release?.latestFull?.version || displayVersion)} · ${escapeHtml(formatMB(primarySetup.sizeBytes))}</span>
                </a>`
              : `<a id="heroPrimaryBtn" class="btn btn-lg btn-primary" href="#downloads"><span id="heroPrimaryLabel">查看下载选项</span><span id="heroPrimaryMeta" class="btn-meta"></span></a>`
          }
          ${
            primaryPortable
              ? `<a id="heroSecondaryBtn" class="btn btn-lg btn-glass" href="${escapeHtml(primaryPortable.url)}">
                  <span id="heroSecondaryLabel">免安装便携版</span>
                  <span id="heroSecondaryMeta" class="btn-meta">${escapeHtml(formatMB(primaryPortable.sizeBytes))}</span>
                </a>`
              : ''
          }
          <a class="btn btn-lg btn-glass" href="#marketplace">探索插件广场 (${marketStore.length})</a>
        </div>

        <div class="server-addr-bar">
          <span>局域网服务地址</span>
          <code>${escapeHtml(baseUrl)}</code>
          <button type="button" class="btn-icon-sm" data-copy="${escapeHtml(baseUrl)}">复制地址</button>
        </div>
      </div>
    </section>

    <!-- Pure Transparent Screenshot Showcase -->
    <section id="showcase" class="showcase-section">
      <div class="container">
        <div class="showcase-tabs-wrap">
          <div class="showcase-tabs" id="showcaseTabs" role="tablist">
            ${SHOWCASE_SLIDES.map(
              (s, idx) =>
                `<button type="button" class="sc-tab ${idx === 0 ? 'active' : ''}" data-slide="${idx}" role="tab" aria-selected="${idx === 0 ? 'true' : 'false'}">${escapeHtml(s.tab)}</button>`
            ).join('')}
          </div>
        </div>

        <div class="stage-wrapper">
          <div class="stage-aura"></div>
          <div class="stage-viewport" id="stageViewport" title="点击放大查看高清透明原图">
            <img
              id="stageImg"
              class="stage-img"
              src="${escapeHtml(SHOWCASE_SLIDES[0].src)}"
              alt="${escapeHtml(SHOWCASE_SLIDES[0].title)}"
            />
          </div>

          <div class="stage-caption-bar">
            <div class="stage-caption-text">
              <div class="stage-caption-top">
                <span class="stage-badge" id="stageBadge">${escapeHtml(SHOWCASE_SLIDES[0].badge)}</span>
                <span class="stage-caption-title" id="stageTitle">${escapeHtml(SHOWCASE_SLIDES[0].title)}</span>
              </div>
              <p class="stage-caption-desc" id="stageDesc">${escapeHtml(SHOWCASE_SLIDES[0].desc)}</p>
            </div>
            <div class="stage-caption-actions">
              <button type="button" class="btn btn-sm btn-glass" id="openLightboxBtn">高清预览 / 透明核验</button>
              <a class="btn btn-sm btn-primary" id="downloadShotBtn" href="${escapeHtml(SHOWCASE_SLIDES[0].src)}" download="${escapeHtml(SHOWCASE_SLIDES[0].fileName)}">下载透明 PNG</a>
            </div>
          </div>

          <div class="thumb-strip" id="thumbStrip">
            ${SHOWCASE_SLIDES.map(
              (s, idx) => `
              <button type="button" class="thumb-card ${idx === 0 ? 'active' : ''}" data-slide="${idx}">
                <img src="${escapeHtml(s.src)}" alt="${escapeHtml(s.tab)}" loading="lazy" />
                <span class="thumb-label">${escapeHtml(s.tab)}</span>
              </button>`
            ).join('')}
          </div>
        </div>
      </div>
    </section>

    <!-- Core Features Bento Grid -->
    <section id="features" class="section">
      <div class="container">
        <div class="sec-head">
          <div>
            <div class="sec-kicker">ARCHITECTURE</div>
            <h2 class="sec-title">不止于工具合集，更是团队桌面基础设施</h2>
            <p class="sec-sub">从本地音视频处理到 AI 插件开发、从 MCP 协议开放到内网 Git 协同，所有环节开箱打通。</p>
          </div>
        </div>

        <div class="bento-grid">
          <div class="bento-card">
            <div class="bento-icon">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M15 2v2"/><path d="M15 20v2"/><path d="M2 15h2"/><path d="M2 9h2"/><path d="M20 15h2"/><path d="M20 9h2"/><path d="M9 2v2"/><path d="M9 20v2"/></svg>
            </div>
            <h3>全栈内置沙箱运行时</h3>
            <p>内置 <code>uv</code> (Python)、<code>pnpm</code> (Node.js) 与 <code>FFmpeg</code>，插件声明的第三方依赖首次运行时按需自动安装并隔离缓存，告别环境配置。</p>
            <div class="bento-tags"><span class="mini-chip">uv Python</span><span class="mini-chip">pnpm Node</span><span class="mini-chip">FFmpeg</span></div>
          </div>

          <div class="bento-card">
            <div class="bento-icon">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>
            </div>
            <h3>局域网插件广场与热加载</h3>
            <p>将团队自研脚本打包为 <code>.tbplugin</code> 一键发布至本服务；同事在客户端直接浏览热门榜、一键热装与在线升级，全程免重启。</p>
            <div class="bento-tags"><span class="mini-chip">${marketStore.length} 款插件</span><span class="mini-chip">累计 ${totalDownloads} 次下载</span></div>
          </div>

          <div class="bento-card">
            <div class="bento-icon">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>
            </div>
            <h3>MCP 服务与全局 AI 中心</h3>
            <p>客户端内置本地 MCP Server，可将插件能力作为标准化 Tool 暴露给外部 AI Agent；集中配置多套大模型 API 供全部插件安全复用。</p>
            <div class="bento-tags"><span class="mini-chip">MCP Server</span><span class="mini-chip">多模型配置</span></div>
          </div>

          <div class="bento-card">
            <div class="bento-icon">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#a855f7" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
            </div>
            <h3>极速热补丁 & 自动全量升级</h3>
            <p>常规迭代自动下发约 1 MB 差量热补丁秒级完成；涉及底座或运行时大版本变更时，客户端自动触发静默全量升级，无需手动重装。</p>
            <div class="bento-tags"><span class="mini-chip">智能路由</span><span class="mini-chip">SHA-256 校验</span></div>
          </div>

          <div class="bento-card">
            <div class="bento-icon">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fb7185" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 8h.001"/><path d="M10 8h.001"/><path d="M14 8h.001"/><path d="M18 8h.001"/><path d="M8 12h.001"/><path d="M12 12h.001"/><path d="M16 12h.001"/><path d="M7 16h10"/></svg>
            </div>
            <h3>托盘常驻与全局静默热键</h3>
            <p>关闭主窗口自动退居系统托盘后台运行；支持为任意插件动作绑定全局快捷键，免弹窗静默直达区域截图翻译或语音投放。</p>
            <div class="bento-tags"><span class="mini-chip">系统托盘</span><span class="mini-chip">零弹窗热键</span></div>
          </div>

          <div class="bento-card">
            <div class="bento-icon">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#e4e4e7" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>
            </div>
            <h3>局域网 Git 代码托管</h3>
            <p>服务端直接集成 Smart HTTP Git 协议与现代化网页代码浏览器，内网免密克隆、ToolBox 账号鉴权推送，轻量级协作零依赖。</p>
            <div class="bento-tags"><span class="mini-chip">Smart HTTP</span><span class="mini-chip">${gitRepos.length} 个仓库</span></div>
          </div>
        </div>
      </div>
    </section>

    <!-- Core Contributors Showcase -->
    <section id="contributors" class="section">
      <div class="container">
        <div class="sec-head">
          <div>
            <div class="sec-kicker">CORE CONTRIBUTORS</div>
            <h2 class="sec-title">核心贡献者 (${contributors.length})</h2>
            <p class="sec-sub">致谢持续共建 ToolBox 桌面底座与团队插件生态的核心成员，插件贡献数据随广场发布实时同步。</p>
          </div>
        </div>

        ${contributorsHtml}
      </div>
    </section>

    <!-- Downloads (Windows + macOS) -->
    <section id="downloads" class="section">
      <div class="container">
        <div class="sec-head">
          <div>
            <div class="sec-kicker">MULTI-PLATFORM RELEASE</div>
            <h2 class="sec-title">下载 ToolBox 桌面客户端</h2>
            <p class="sec-sub">全面支持 Windows 10 / 11 与 macOS（Apple Silicon / Intel），安装后自动接入本局域网中心并支持应用内自动更新。</p>
          </div>
          <div class="plat-switcher" id="platSwitcher" role="tablist">
            <button type="button" class="plat-tab active" data-plat="win32" role="tab" aria-selected="true">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M1 2.5L7.3 1.6V7.5H1V2.5ZM8.2 1.5L15 0.5V7.5H8.2V1.5ZM1 8.4H7.3V14.3L1 13.4V8.4ZM8.2 8.4H15V15.4L8.2 14.4V8.4Z"/></svg>
              <span>Windows</span>
              <span class="plat-ver">${release ? `v${escapeHtml(release.version)}` : '暂无'}</span>
            </button>
            <button type="button" class="plat-tab" data-plat="darwin" role="tab" aria-selected="false">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.96 6.32c.67-.81 1.12-1.94 1-3.07-.96.04-2.13.64-2.82 1.45-.61.7-.115 1.85-.99 2.95 1.07.08 2.15-.52 2.81-1.33Z"/></svg>
              <span>macOS</span>
              <span class="plat-ver">${macDisplayVersion ? `v${escapeHtml(macDisplayVersion)}` : '即将上线'}</span>
            </button>
          </div>
        </div>

        <div id="dlPanelWin" class="dl-panel active">
          ${winDownloadsHtml}
        </div>
        <div id="dlPanelMac" class="dl-panel">
          ${macDownloadsHtml}
        </div>

        <div class="quickstart-strip">
          <div class="qs-item"><span class="qs-num">1</span><span>下载适配系统的 <strong>Windows / macOS 安装包</strong></span></div>
          <div class="qs-item"><span class="qs-num">2</span><span>首次启动自动连接 <code>${escapeHtml(baseUrl)}</code></span></div>
          <div class="qs-item"><span class="qs-num">3</span><span>进入「插件广场」一键热装团队工具，按 <code>Ctrl+K / ⌘K</code> 秒级唤起</span></div>
        </div>
      </div>
    </section>

    <!-- Interactive Plugin Marketplace -->
    <section id="marketplace" class="section">
      <div class="container">
        <div class="sec-head">
          <div>
            <div class="sec-kicker">PLUGIN MARKETPLACE</div>
            <h2 class="sec-title">局域网插件广场 (${marketStore.length})</h2>
            <p class="sec-sub">支持在网页直接下载 <code>.tbplugin</code> 离线包，或在 ToolBox 客户端内一键热加载安装与更新。</p>
          </div>
        </div>

        <div class="market-toolbar">
          <div class="filter-pills" id="runtimeFilters">
            <button type="button" class="f-pill active" data-rt="all">全部 (${marketStore.length})</button>
            <button type="button" class="f-pill" data-rt="node">Node</button>
            <button type="button" class="f-pill" data-rt="python">Python</button>
            <button type="button" class="f-pill" data-rt="web">Web</button>
          </div>
          <div class="market-controls">
            <input id="pluginSearch" class="search-box" type="search" placeholder="搜索插件名称、简介或作者..." />
            <div class="filter-pills" id="sortPills">
              <button type="button" class="f-pill active" data-sort="popular">🔥 热门</button>
              <button type="button" class="f-pill" data-sort="newest">最近更新</button>
            </div>
          </div>
        </div>

        <div id="marketGrid" class="market-grid"></div>
      </div>
    </section>

    <!-- Git Collaboration -->
    <section id="git" class="section">
      <div class="container">
        <div class="sec-head">
          <div>
            <div class="sec-kicker">LAN GIT SERVICE</div>
            <h2 class="sec-title">局域网 Git 代码仓库 (${gitRepos.length})</h2>
            <p class="sec-sub">内置轻量级 Git HTTP 服务与在线代码浏览器，克隆免密，推送直接使用 ToolBox 账号密码。</p>
          </div>
          <a class="btn btn-glass" href="/git">进入 Git 协作中心 →</a>
        </div>

        ${gitHtml}
      </div>
    </section>
  </main>

  <footer class="footer">
    <div class="container footer-inner">
      <div style="display:flex;align-items:center;gap:10px;">
        <span class="status-dot" style="width:6px;height:6px;box-shadow:none;animation:none;"></span>
        <span>ToolBox LAN Hub · ${escapeHtml(baseUrl)}</span>
      </div>
      <div class="footer-links">
        <a href="/health">/health</a>
        <a href="/api/contributors">/api/contributors</a>
        <a href="/api/latest.json">/api/latest.json</a>
        <a href="/api/market/plugins">/api/market/plugins</a>
        <a href="/git">/git</a>
      </div>
    </div>
  </footer>

  <!-- Fullscreen Transparent Screenshot Lightbox -->
  <div id="lightbox" class="lightbox" role="dialog" aria-modal="true" aria-label="高清截图预览">
    <div class="lb-bar">
      <div class="lb-title" id="lbTitle"></div>
      <div class="lb-controls">
        <button type="button" class="f-pill active" data-lb-bg="bg-dark">深色底</button>
        <button type="button" class="f-pill" data-lb-bg="bg-light">浅色底</button>
        <button type="button" class="f-pill" data-lb-bg="bg-alpha">透明网格</button>
        <button type="button" class="btn btn-sm btn-glass" id="lbPrevBtn">← 上一张</button>
        <button type="button" class="btn btn-sm btn-glass" id="lbNextBtn">下一张 →</button>
        <a class="btn btn-sm btn-primary" id="lbDownloadBtn" href="#" download>下载原图 PNG</a>
        <button type="button" class="btn btn-sm btn-glass" id="lbCloseBtn">关闭</button>
      </div>
    </div>
    <div id="lbStage" class="lb-stage bg-dark">
      <img id="lbImg" src="" alt="" />
    </div>
  </div>

  <div id="toast" class="toast"></div>

  <script>
    (function () {
      const SLIDES = ${serializedSlides};
      const PLUGINS = ${serializedPlugins};
      const HERO_MAC = ${heroMacMeta};

      // Platform Download Switcher + Smart macOS Visitor Detection
      function selectDownloadPlatform(plat) {
        document.querySelectorAll('#platSwitcher [data-plat]').forEach((btn) => {
          const on = btn.getAttribute('data-plat') === plat;
          btn.classList.toggle('active', on);
          btn.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        const winP = document.getElementById('dlPanelWin');
        const macP = document.getElementById('dlPanelMac');
        if (winP) winP.classList.toggle('active', plat === 'win32');
        if (macP) macP.classList.toggle('active', plat === 'darwin');
      }

      document.querySelectorAll('#platSwitcher [data-plat]').forEach((btn) => {
        btn.addEventListener('click', () => selectDownloadPlatform(btn.getAttribute('data-plat')));
      });

      const isMacVisitor = /Macintosh|Mac OS X/i.test(navigator.userAgent || '');
      if (isMacVisitor && HERO_MAC) {
        selectDownloadPlatform('darwin');
        const pBtn = document.getElementById('heroPrimaryBtn');
        const pLbl = document.getElementById('heroPrimaryLabel');
        const pMeta = document.getElementById('heroPrimaryMeta');
        if (pBtn && pLbl && pMeta) {
          pBtn.href = HERO_MAC.primaryUrl;
          pLbl.textContent = HERO_MAC.primaryLabel;
          pMeta.textContent = 'v' + HERO_MAC.version + ' · ' + HERO_MAC.primarySize;
        }
        const sBtn = document.getElementById('heroSecondaryBtn');
        const sLbl = document.getElementById('heroSecondaryLabel');
        const sMeta = document.getElementById('heroSecondaryMeta');
        if (sBtn && sLbl && sMeta) {
          if (HERO_MAC.altUrl) {
            sBtn.href = HERO_MAC.altUrl;
            sLbl.textContent = HERO_MAC.altLabel;
            sMeta.textContent = HERO_MAC.altSize;
          } else {
            sBtn.href = '#downloads';
            sLbl.textContent = '查看 Windows 版';
            sMeta.textContent = '';
          }
        }
      }

      let activeSlide = 0;
      let activeRuntime = 'all';
      let activeSort = 'popular';
      let searchQuery = '';
      let toastTimer = null;

      function showToast(msg) {
        const el = document.getElementById('toast');
        el.textContent = msg;
        el.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.classList.remove('show'), 2000);
      }

      async function copyText(text) {
        try {
          await navigator.clipboard.writeText(text);
          showToast('已复制到剪贴板');
        } catch {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
          showToast('已复制到剪贴板');
        }
      }

      document.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-copy]');
        if (btn) {
          copyText(btn.getAttribute('data-copy') || '');
        }
      });

      // ---- Showcase Switcher & Lightbox ----
      const stageImg = document.getElementById('stageImg');
      const stageBadge = document.getElementById('stageBadge');
      const stageTitle = document.getElementById('stageTitle');
      const stageDesc = document.getElementById('stageDesc');
      const downloadShotBtn = document.getElementById('downloadShotBtn');
      const lightbox = document.getElementById('lightbox');
      const lbImg = document.getElementById('lbImg');
      const lbTitle = document.getElementById('lbTitle');
      const lbDownloadBtn = document.getElementById('lbDownloadBtn');
      const lbStage = document.getElementById('lbStage');

      function selectSlide(index) {
        activeSlide = (index + SLIDES.length) % SLIDES.length;
        const slide = SLIDES[activeSlide];
        stageImg.classList.add('switching');
        setTimeout(() => {
          stageImg.src = slide.src;
          stageImg.alt = slide.title;
          stageBadge.textContent = slide.badge;
          stageTitle.textContent = slide.title;
          stageDesc.textContent = slide.desc;
          downloadShotBtn.href = slide.src;
          downloadShotBtn.download = slide.fileName;
          if (lightbox.classList.contains('open')) {
            lbImg.src = slide.src;
            lbImg.alt = slide.title;
            lbTitle.textContent = slide.title + ' · 纯净透明背景 PNG (1360×860)';
            lbDownloadBtn.href = slide.src;
            lbDownloadBtn.download = slide.fileName;
          }
          requestAnimationFrame(() => stageImg.classList.remove('switching'));
        }, 120);

        document.querySelectorAll('[data-slide]').forEach((el) => {
          const isMatch = Number(el.getAttribute('data-slide')) === activeSlide;
          el.classList.toggle('active', isMatch);
          if (el.getAttribute('role') === 'tab') el.setAttribute('aria-selected', isMatch ? 'true' : 'false');
        });
      }

      document.querySelectorAll('[data-slide]').forEach((el) => {
        el.addEventListener('click', () => selectSlide(Number(el.getAttribute('data-slide'))));
      });

      function openLightbox() {
        const slide = SLIDES[activeSlide];
        lbImg.src = slide.src;
        lbImg.alt = slide.title;
        lbTitle.textContent = slide.title + ' · 纯净透明背景 PNG (1360×860)';
        lbDownloadBtn.href = slide.src;
        lbDownloadBtn.download = slide.fileName;
        lightbox.classList.add('open');
      }

      function closeLightbox() {
        lightbox.classList.remove('open');
      }

      document.getElementById('stageViewport').addEventListener('click', openLightbox);
      document.getElementById('openLightboxBtn').addEventListener('click', openLightbox);
      document.getElementById('lbCloseBtn').addEventListener('click', closeLightbox);
      document.getElementById('lbPrevBtn').addEventListener('click', () => selectSlide(activeSlide - 1));
      document.getElementById('lbNextBtn').addEventListener('click', () => selectSlide(activeSlide + 1));
      lightbox.addEventListener('click', (e) => {
        if (e.target === lightbox) closeLightbox();
      });
      document.querySelectorAll('[data-lb-bg]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const bgCls = btn.getAttribute('data-lb-bg');
          lbStage.className = 'lb-stage ' + bgCls;
          document.querySelectorAll('[data-lb-bg]').forEach((b) => b.classList.toggle('active', b === btn));
        });
      });

      window.addEventListener('keydown', (e) => {
        if (lightbox.classList.contains('open')) {
          if (e.key === 'Escape') closeLightbox();
          else if (e.key === 'ArrowLeft') selectSlide(activeSlide - 1);
          else if (e.key === 'ArrowRight') selectSlide(activeSlide + 1);
        }
      });

      // ---- Marketplace Explorer ----
      function esc(s) {
        return String(s ?? '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');
      }
      function fmtSize(bytes) {
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
        return (bytes / 1024 / 1024).toFixed(1) + ' MB';
      }

      function renderPlugins() {
        const grid = document.getElementById('marketGrid');
        const q = searchQuery.trim().toLowerCase();
        let list = PLUGINS.filter((p) => {
          if (activeRuntime !== 'all' && p.runtime !== activeRuntime) return false;
          if (!q) return true;
          return (p.name + ' ' + p.description + ' ' + p.authorName + ' ' + p.authorUsername + ' ' + p.id)
            .toLowerCase()
            .includes(q);
        });

        if (activeSort === 'popular') {
          list.sort((a, b) => b.downloads - a.downloads || b.updatedAt.localeCompare(a.updatedAt));
        } else {
          list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        }

        if (list.length === 0) {
          grid.innerHTML = '<div class="empty-panel" style="grid-column:1/-1;">未找到匹配的插件，尝试更换筛选条件。</div>';
          return;
        }

        const showRanks = activeSort === 'popular' && activeRuntime === 'all' && !q;
        grid.innerHTML = list
          .map((p, idx) => {
            const rankCls = showRanks && idx < 3 ? ' rank-' + (idx + 1) : '';
            const rankBadge =
              showRanks && idx < 3
                ? '<span class="rank-tag r' + (idx + 1) + '">TOP ' + (idx + 1) + '</span>'
                : '<span class="mono-dim">' + esc(p.categoryLabel) + '</span>';
            const rtLabel = p.runtime === 'python' ? 'Python' : p.runtime === 'web' ? 'Web' : 'Node';
            return (
              '<div class="plugin-card' + rankCls + '">' +
                '<div class="pc-head">' +
                  '<div class="pc-badges">' + rankBadge + '</div>' +
                  '<span class="rt-badge rt-' + esc(p.runtime) + '"><span class="rt-dot"></span>' + rtLabel + '</span>' +
                '</div>' +
                '<div class="pc-title"><span>' + esc(p.name) + '</span><span class="pc-ver">v' + esc(p.version) + '</span></div>' +
                '<p class="pc-desc">' + esc(p.description) + '</p>' +
                '<div class="pc-foot">' +
                  '<div class="pc-meta">' +
                    '<span><strong>' + esc(p.authorName) + '</strong> · @' + esc(p.authorUsername) + '</span>' +
                    '<span>' + p.downloads + ' 次下载 · ' + fmtSize(p.sizeBytes) + '</span>' +
                  '</div>' +
                  '<a class="btn btn-sm btn-glass" href="' + esc(p.downloadUrl) + '">下载 .tbplugin</a>' +
                '</div>' +
              '</div>'
            );
          })
          .join('');
      }

      document.querySelectorAll('#runtimeFilters [data-rt]').forEach((btn) => {
        btn.addEventListener('click', () => {
          activeRuntime = btn.getAttribute('data-rt');
          document.querySelectorAll('#runtimeFilters [data-rt]').forEach((b) => b.classList.toggle('active', b === btn));
          renderPlugins();
        });
      });
      document.querySelectorAll('#sortPills [data-sort]').forEach((btn) => {
        btn.addEventListener('click', () => {
          activeSort = btn.getAttribute('data-sort');
          document.querySelectorAll('#sortPills [data-sort]').forEach((b) => b.classList.toggle('active', b === btn));
          renderPlugins();
        });
      });
      document.getElementById('pluginSearch').addEventListener('input', (e) => {
        searchQuery = e.target.value || '';
        renderPlugins();
      });

      renderPlugins();
    })();
  </script>
</body>
</html>`
}
