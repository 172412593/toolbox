function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function renderAdminPage({ hostHeader, adminHint = '' }) {
  const baseUrl = `http://${hostHeader}`
  const hintText = adminHint || '@172412593 / @zenghaoran'

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>ToolBox 后台管理中心</title>
  <link rel="icon" type="image/png" href="/assets/icon.png" />
  <style>
    :root {
      --bg: #050507;
      --surface: #0e0e13;
      --surface-2: #15151d;
      --surface-3: #1c1c26;
      --border: rgba(255, 255, 255, 0.085);
      --border-strong: rgba(255, 255, 255, 0.16);
      --text: #f5f5f7;
      --text-2: #a1a1aa;
      --text-3: #71717a;
      --amber: #f59e0b;
      --emerald: #10b981;
      --sky: #38bdf8;
      --violet: #a855f7;
      --rose: #fb7185;
      --danger: #ef4444;
      --mono: ui-monospace, 'Cascadia Mono', 'JetBrains Mono', Consolas, monospace;
      --sans: 'Segoe UI Variable Text', 'Inter', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei UI', sans-serif;
    }

    *, *::before, *::after { box-sizing: border-box; }
    html { color-scheme: dark; }
    body {
      margin: 0;
      min-height: 100vh;
      background: var(--bg);
      color: var(--text);
      font-family: var(--sans);
      font-size: 13.5px;
      line-height: 1.55;
      -webkit-font-smoothing: antialiased;
    }
    .ambient {
      position: fixed;
      inset: 0;
      z-index: -1;
      pointer-events: none;
      background:
        radial-gradient(840px 420px at 50% -80px, rgba(245, 158, 11, 0.08), transparent 68%),
        radial-gradient(640px 420px at 88% 20%, rgba(56, 189, 248, 0.05), transparent 70%);
    }
    a { color: inherit; text-decoration: none; }
    button, input, textarea, select { font-family: inherit; }

    /* Shared buttons & inputs */
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      height: 34px;
      padding: 0 14px;
      border-radius: 9px;
      font-size: 12.5px;
      font-weight: 600;
      border: 1px solid var(--border);
      background: rgba(255, 255, 255, 0.045);
      color: var(--text);
      cursor: pointer;
      white-space: nowrap;
      transition: all 0.15s ease;
    }
    .btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.09); border-color: var(--border-strong); }
    .btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .btn-sm { height: 28px; padding: 0 10px; font-size: 12px; border-radius: 7px; }
    .btn-xs { height: 24px; padding: 0 8px; font-size: 11px; border-radius: 6px; }
    .btn-primary {
      background: linear-gradient(180deg, #ffffff 0%, #e4e4e7 100%);
      color: #09090b;
      border-color: transparent;
    }
    .btn-primary:hover:not(:disabled) { background: #ffffff; }
    .btn-danger {
      background: rgba(239, 68, 68, 0.12);
      border-color: rgba(239, 68, 68, 0.3);
      color: #f87171;
    }
    .btn-danger:hover:not(:disabled) { background: rgba(239, 68, 68, 0.22); border-color: rgba(239, 68, 68, 0.5); }

    .input, .textarea, .select {
      width: 100%;
      border-radius: 9px;
      border: 1px solid var(--border);
      background: #09090d;
      color: var(--text);
      font-size: 13px;
      padding: 0 11px;
      outline: none;
      transition: border-color 0.15s;
    }
    .input, .select { height: 36px; }
    .textarea { padding: 9px 11px; min-height: 76px; resize: vertical; line-height: 1.55; }
    .input:focus, .textarea:focus, .select:focus { border-color: rgba(255, 255, 255, 0.3); }
    .select option { background: #111116; color: var(--text); }

    .field { display: flex; flex-direction: column; gap: 5px; }
    .field label { font-size: 12px; font-weight: 500; color: var(--text-2); display: flex; align-items: center; justify-content: space-between; }
    .field-hint { font-size: 11px; color: var(--text-3); font-weight: 400; }

    /* Login Gate */
    .login-wrap {
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .login-card {
      width: 100%;
      max-width: 400px;
      padding: 28px;
      border-radius: 18px;
      background: linear-gradient(180deg, rgba(20, 20, 28, 0.92), rgba(11, 11, 16, 0.96));
      border: 1px solid var(--border-strong);
      box-shadow: 0 28px 64px rgba(0, 0, 0, 0.6), inset 0 1px 0 rgba(255, 255, 255, 0.08);
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .brand-row { display: flex; align-items: center; gap: 10px; }
    .brand-icon {
      width: 32px; height: 32px; border-radius: 9px;
      background: linear-gradient(145deg, rgba(255,255,255,0.12), rgba(255,255,255,0.03));
      border: 1px solid rgba(255,255,255,0.14);
      display: inline-flex; align-items: center; justify-content: center;
    }
    .login-title { font-size: 17px; font-weight: 700; letter-spacing: -0.02em; }
    .login-sub { font-size: 12.5px; color: var(--text-2); margin-top: 2px; }
    .err-box {
      display: none;
      padding: 9px 12px;
      border-radius: 9px;
      background: rgba(239, 68, 68, 0.12);
      border: 1px solid rgba(239, 68, 68, 0.3);
      color: #fca5a5;
      font-size: 12px;
    }
    .err-box.show { display: block; }

    /* Admin App Shell */
    .shell {
      display: none;
      grid-template-columns: 240px 1fr;
      min-height: 100vh;
    }
    .shell.active { display: grid; }

    .sidebar {
      position: sticky;
      top: 0;
      height: 100vh;
      display: flex;
      flex-direction: column;
      padding: 16px 12px;
      background: rgba(11, 11, 16, 0.9);
      border-right: 1px solid var(--border);
      backdrop-filter: blur(16px);
    }
    .sb-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 4px 8px 14px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 12px;
    }
    .sb-badge {
      font-family: var(--mono);
      font-size: 10px;
      font-weight: 600;
      color: var(--amber);
      background: rgba(245, 158, 11, 0.14);
      border: 1px solid rgba(245, 158, 11, 0.28);
      padding: 1px 7px;
      border-radius: 999px;
    }
    .nav-list { display: flex; flex-direction: column; gap: 4px; flex: 1; }
    .nav-btn {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      height: 36px;
      padding: 0 11px;
      border-radius: 9px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-2);
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.15s;
      text-align: left;
    }
    .nav-btn:hover { background: rgba(255, 255, 255, 0.045); color: var(--text); }
    .nav-btn.active {
      background: rgba(255, 255, 255, 0.08);
      border-color: var(--border-strong);
      color: #fff;
      font-weight: 600;
    }
    .nav-count {
      font-family: var(--mono);
      font-size: 10.5px;
      color: var(--text-3);
      background: rgba(255, 255, 255, 0.05);
      padding: 1px 7px;
      border-radius: 999px;
    }
    .sb-foot {
      padding-top: 12px;
      border-top: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .me-card {
      display: flex;
      align-items: center;
      gap: 9px;
      padding: 8px 10px;
      border-radius: 10px;
      background: rgba(255, 255, 255, 0.03);
      border: 1px solid var(--border);
    }
    .me-avatar {
      width: 30px; height: 30px; border-radius: 8px;
      background: linear-gradient(135deg, rgba(245, 158, 11, 0.3), rgba(245, 158, 11, 0.1));
      border: 1px solid rgba(245, 158, 11, 0.35);
      color: #fde68a;
      font-family: var(--mono);
      font-size: 11px; font-weight: 700;
      display: inline-flex; align-items: center; justify-content: center;
      flex-shrink: 0;
    }
    .me-meta { min-width: 0; flex: 1; }
    .me-name { font-size: 12.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .me-handle { font-family: var(--mono); font-size: 10.5px; color: var(--text-3); }

    /* Workspace */
    .main {
      padding: 26px 32px 56px;
      max-width: 1280px;
      width: 100%;
    }
    .view { display: none; }
    .view.active { display: block; }
    .page-head {
      display: flex;
      align-items: flex-end;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
      margin-bottom: 22px;
    }
    .page-title { margin: 0; font-size: 22px; font-weight: 700; letter-spacing: -0.025em; }
    .page-sub { margin: 4px 0 0; font-size: 13px; color: var(--text-2); }
    .head-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

    /* Contributors Manager Split Layout */
    .ctb-split {
      display: grid;
      grid-template-columns: 1fr 440px;
      gap: 20px;
      align-items: start;
    }
    .panel {
      border-radius: 16px;
      background: linear-gradient(180deg, rgba(20, 20, 27, 0.85), rgba(12, 12, 17, 0.94));
      border: 1px solid var(--border);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.055);
      overflow: hidden;
    }
    .panel-head {
      padding: 13px 18px;
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      font-size: 13px;
      font-weight: 600;
    }
    .panel-body { padding: 16px 18px; }

    .ctb-list { display: flex; flex-direction: column; gap: 10px; }
    .ctb-row {
      display: flex;
      align-items: center;
      gap: 13px;
      padding: 12px 14px;
      border-radius: 13px;
      border: 1px solid var(--border);
      background: rgba(255, 255, 255, 0.02);
      cursor: pointer;
      transition: all 0.16s ease;
    }
    .ctb-row:hover { border-color: var(--border-strong); background: rgba(255, 255, 255, 0.045); }
    .ctb-row.editing {
      border-color: rgba(245, 158, 11, 0.55);
      background: rgba(245, 158, 11, 0.07);
    }
    .av-sm {
      width: 46px; height: 46px; border-radius: 999px;
      overflow: hidden; flex-shrink: 0;
      display: inline-flex; align-items: center; justify-content: center;
      font-weight: 700; font-size: 15px;
      border: 1.5px solid rgba(255, 255, 255, 0.16);
      background: #181822;
    }
    .av-sm img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .ctb-info { min-width: 0; flex: 1; }
    .ctb-name-line { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
    .ctb-name { font-size: 14px; font-weight: 650; }
    .ctb-handle { font-family: var(--mono); font-size: 11px; color: var(--text-3); }
    .ctb-role { font-size: 12px; color: var(--text-2); margin-top: 2px; }
    .ctb-stats { font-family: var(--mono); font-size: 11px; color: var(--text-3); margin-top: 3px; }
    .ctb-row-acts { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }

    /* Live Preview Card (mirrors Homepage Contributor Card 1:1!) */
    .preview-stage {
      padding: 18px;
      border-radius: 14px;
      background: radial-gradient(circle at 50% 0%, rgba(255,255,255,0.03), #060609);
      border: 1px dashed rgba(255, 255, 255, 0.11);
      margin-bottom: 16px;
    }
    .preview-label {
      font-family: var(--mono);
      font-size: 10px;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--text-3);
      margin-bottom: 10px;
      display: flex;
      justify-content: space-between;
    }
    .hero-ctb-card {
      position: relative;
      padding: 20px;
      border-radius: 16px;
      border: 1px solid var(--border);
      background: linear-gradient(180deg, rgba(22, 22, 30, 0.85), rgba(12, 12, 17, 0.96));
      overflow: hidden;
    }
    .hero-ctb-card::before {
      content: '';
      position: absolute;
      inset: 0 0 auto 0;
      height: 110px;
      pointer-events: none;
      opacity: 0.95;
    }
    .accent-amber::before { background: radial-gradient(280px 100px at 20% 0%, rgba(245, 158, 11, 0.2), transparent 72%); }
    .accent-emerald::before { background: radial-gradient(280px 100px at 20% 0%, rgba(16, 185, 129, 0.2), transparent 72%); }
    .accent-sky::before { background: radial-gradient(280px 100px at 20% 0%, rgba(56, 189, 248, 0.2), transparent 72%); }
    .accent-violet::before { background: radial-gradient(280px 100px at 20% 0%, rgba(168, 85, 247, 0.22), transparent 72%); }
    .accent-rose::before { background: radial-gradient(280px 100px at 20% 0%, rgba(251, 113, 133, 0.2), transparent 72%); }
    .accent-amber { border-color: rgba(245, 158, 11, 0.34); }
    .accent-emerald { border-color: rgba(16, 185, 129, 0.32); }
    .accent-sky { border-color: rgba(56, 189, 248, 0.32); }
    .accent-violet { border-color: rgba(168, 85, 247, 0.34); }
    .accent-rose { border-color: rgba(251, 113, 133, 0.32); }

    .p-top { position: relative; display: flex; align-items: center; gap: 14px; }
    .p-avatar {
      width: 60px; height: 60px; border-radius: 999px; overflow: hidden; flex-shrink: 0;
      border: 2px solid rgba(255, 255, 255, 0.18);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
      display: inline-flex; align-items: center; justify-content: center;
      font-size: 20px; font-weight: 700;
    }
    .p-avatar img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .p-name { font-size: 16px; font-weight: 700; letter-spacing: -0.02em; display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
    .p-role { font-size: 12px; color: var(--text-2); margin-top: 2px; }
    .p-bio { position: relative; margin: 12px 0 0; font-size: 12.5px; color: var(--text-2); line-height: 1.6; }
    .p-tags { position: relative; display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; }
    .p-tag {
      font-size: 11px; padding: 2px 8px; border-radius: 999px;
      background: rgba(255, 255, 255, 0.05); border: 1px solid rgba(255, 255, 255, 0.09); color: var(--text-2);
    }

    /* Avatar Dropzone */
    .avatar-uploader {
      display: flex;
      align-items: center;
      gap: 14px;
      padding: 12px;
      border-radius: 12px;
      border: 1px dashed rgba(255, 255, 255, 0.18);
      background: rgba(255, 255, 255, 0.02);
      transition: border-color 0.16s, background 0.16s;
    }
    .avatar-uploader.dragover {
      border-color: var(--amber);
      background: rgba(245, 158, 11, 0.08);
    }
    .av-editor-thumb {
      width: 58px; height: 58px; border-radius: 999px; overflow: hidden; flex-shrink: 0;
      border: 1.5px solid var(--border-strong);
      display: inline-flex; align-items: center; justify-content: center;
      font-weight: 700; font-size: 18px;
      cursor: pointer;
    }
    .av-editor-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .av-uploader-meta { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
    .av-uploader-btns { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }

    /* Accent Swatches */
    .swatches { display: flex; align-items: center; gap: 8px; }
    .swatch {
      width: 26px; height: 26px; border-radius: 999px; cursor: pointer;
      border: 2px solid transparent; transition: transform 0.14s, border-color 0.14s;
    }
    .swatch:hover { transform: scale(1.08); }
    .swatch.active { border-color: #ffffff; box-shadow: 0 0 0 3px rgba(255, 255, 255, 0.18); }

    .form-grid { display: flex; flex-direction: column; gap: 12px; }
    .row-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .form-footer {
      margin-top: 6px;
      padding-top: 14px;
      border-top: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    /* Tables & KPI Cards */
    .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 18px; }
    .kpi-card {
      padding: 18px;
      border-radius: 14px;
      background: linear-gradient(180deg, rgba(20, 20, 28, 0.85), rgba(12, 12, 16, 0.94));
      border: 1px solid var(--border);
    }
    .kpi-label { font-size: 11.5px; color: var(--text-3); margin-bottom: 6px; }
    .kpi-val { font-size: 24px; font-weight: 700; letter-spacing: -0.03em; font-family: var(--mono); }
    .kpi-sub { font-size: 11.5px; color: var(--text-2); margin-top: 4px; }

    .data-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    .data-table th, .data-table td {
      text-align: left;
      padding: 11px 14px;
      border-bottom: 1px solid var(--border);
      vertical-align: middle;
    }
    .data-table th { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-3); background: rgba(255, 255, 255, 0.02); }
    .data-table tr:last-child td { border-bottom: none; }
    .pill {
      display: inline-flex; align-items: center; gap: 5px;
      padding: 2px 8px; border-radius: 999px; font-family: var(--mono); font-size: 10.5px;
      border: 1px solid var(--border); background: rgba(255, 255, 255, 0.04); color: var(--text-2);
    }
    .pill.admin { color: #fbbf24; background: rgba(245, 158, 11, 0.14); border-color: rgba(245, 158, 11, 0.32); }
    .pill.featured { color: #34d399; background: rgba(16, 185, 129, 0.14); border-color: rgba(16, 185, 129, 0.3); }
    .pill.mac { color: #93c5fd; background: rgba(56, 189, 248, 0.14); border-color: rgba(56, 189, 248, 0.32); }

    .rel-dropzone {
      padding: 26px 20px;
      border-radius: 14px;
      border: 1.5px dashed rgba(255, 255, 255, 0.18);
      background: rgba(255, 255, 255, 0.02);
      text-align: center;
      cursor: pointer;
      transition: border-color 0.16s, background 0.16s;
    }
    .rel-dropzone:hover, .rel-dropzone.dragover {
      border-color: var(--amber);
      background: rgba(245, 158, 11, 0.07);
    }
    .prog-track {
      height: 7px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.07);
      overflow: hidden;
      margin-top: 8px;
    }
    .prog-fill {
      height: 100%;
      width: 0%;
      background: linear-gradient(90deg, #f59e0b, #fbbf24);
      transition: width 0.12s linear;
    }
    .cli-box {
      padding: 11px 14px;
      border-radius: 10px;
      background: #08080b;
      border: 1px solid var(--border);
      font-family: var(--mono);
      font-size: 11.5px;
      color: #d4d4d8;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      overflow-x: auto;
    }

    .toast {
      position: fixed; right: 22px; bottom: 22px; z-index: 100;
      padding: 9px 16px; border-radius: 10px;
      background: #f4f4f6; color: #09090b; font-size: 12.5px; font-weight: 600;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
      opacity: 0; transform: translateY(8px); pointer-events: none;
      transition: opacity 0.18s, transform 0.18s;
    }
    .toast.show { opacity: 1; transform: translateY(0); }

    @media (max-width: 1040px) {
      .ctb-split { grid-template-columns: 1fr; }
      .kpi-grid { grid-template-columns: repeat(2, 1fr); }
    }
    @media (max-width: 780px) {
      .shell.active { grid-template-columns: 1fr; }
      .sidebar { position: static; height: auto; border-right: none; border-bottom: 1px solid var(--border); }
      .main { padding: 18px 16px 40px; }
    }
  </style>
</head>
<body>
  <div class="ambient"></div>

  <!-- Login View -->
  <div id="loginWrap" class="login-wrap">
    <form id="loginForm" class="login-card">
      <div class="brand-row">
        <span class="brand-icon">
          <svg width="17" height="17" viewBox="0 0 16 16" fill="none">
            <rect x="1.2" y="1.2" width="5.8" height="5.8" rx="1.5" fill="#f5f5f7" />
            <rect x="9" y="1.2" width="5.8" height="5.8" rx="1.5" stroke="#f5f5f7" stroke-width="1.2" opacity="0.45" />
            <circle cx="11.9" cy="4.1" r="1.45" fill="#f59e0b" />
            <rect x="1.2" y="9" width="5.8" height="5.8" rx="1.5" stroke="#f5f5f7" stroke-width="1.2" opacity="0.45" />
            <rect x="9" y="9" width="5.8" height="5.8" rx="1.5" fill="#f5f5f7" opacity="0.88" />
          </svg>
        </span>
        <div>
          <div class="login-title">ToolBox 后台管理中心</div>
          <div class="login-sub">管理主页核心贡献者、头像昵称、插件广场与团队权限</div>
        </div>
      </div>

      <div id="loginErr" class="err-box"></div>

      <div class="field">
        <label>管理员用户名 <span class="field-hint">默认：${escapeHtml(hintText)}</span></label>
        <input id="loginUser" class="input" type="text" autocomplete="username" placeholder="输入 ToolBox 用户名（如 172412593）" required />
      </div>
      <div class="field">
        <label>密码</label>
        <input id="loginPass" class="input" type="password" autocomplete="current-password" placeholder="输入账号密码" required />
      </div>

      <button id="loginSubmitBtn" class="btn btn-primary" type="submit" style="height:38px;">登录后台</button>
      <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;color:var(--text-3);">
        <span>服务地址：<code>${escapeHtml(baseUrl)}</code></span>
        <a href="/" style="color:var(--text-2);text-decoration:underline;">← 返回主页</a>
      </div>
    </form>
  </div>

  <!-- Authenticated Admin Shell -->
  <div id="adminShell" class="shell">
    <aside class="sidebar">
      <div class="sb-head">
        <a href="/" class="brand-row">
          <span class="brand-icon" style="width:28px;height:28px;">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
              <rect x="1.2" y="1.2" width="5.8" height="5.8" rx="1.5" fill="#f5f5f7" />
              <rect x="9" y="1.2" width="5.8" height="5.8" rx="1.5" stroke="#f5f5f7" stroke-width="1.2" opacity="0.45" />
              <circle cx="11.9" cy="4.1" r="1.45" fill="#f59e0b" />
              <rect x="1.2" y="9" width="5.8" height="5.8" rx="1.5" stroke="#f5f5f7" stroke-width="1.2" opacity="0.45" />
              <rect x="9" y="9" width="5.8" height="5.8" rx="1.5" fill="#f5f5f7" opacity="0.88" />
            </svg>
          </span>
          <span style="font-weight:700;font-size:14.5px;">ToolBox</span>
        </a>
        <span class="sb-badge">ADMIN</span>
      </div>

      <nav class="nav-list">
        <button type="button" class="nav-btn active" data-view="contributors">
          <span>核心贡献者</span>
          <span class="nav-count" id="navCntCtb">0</span>
        </button>
        <button type="button" class="nav-btn" data-view="releases">
          <span>版本发布</span>
          <span class="nav-count" id="navCntRel">0</span>
        </button>
        <button type="button" class="nav-btn" data-view="plugins">
          <span>插件广场管理</span>
          <span class="nav-count" id="navCntPlugins">0</span>
        </button>
        <button type="button" class="nav-btn" data-view="users">
          <span>用户与权限</span>
          <span class="nav-count" id="navCntUsers">0</span>
        </button>
        <button type="button" class="nav-btn" data-view="overview">
          <span>系统概览</span>
          <span class="nav-count" id="navVerBadge">-</span>
        </button>
      </nav>

      <div class="sb-foot">
        <div class="me-card">
          <div class="me-avatar" id="meAvatar">AD</div>
          <div class="me-meta">
            <div class="me-name" id="meName">管理员</div>
            <div class="me-handle" id="meHandle">@admin</div>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
          <a href="/" target="_blank" class="btn btn-sm">打开主页 ↗</a>
          <button type="button" id="logoutBtn" class="btn btn-sm">退出登录</button>
        </div>
      </div>
    </aside>

    <main class="main">
      <!-- View 1: Core Contributors -->
      <section id="view-contributors" class="view active">
        <div class="page-head">
          <div>
            <h1 class="page-title">核心贡献者展示配置</h1>
            <p class="page-sub">自由上传头像、配置昵称、角色头衔、简介与主题光晕色，保存后立即同步到官网主页展示区。</p>
          </div>
          <div class="head-actions">
            <select id="importUserSelect" class="select" style="width:210px;height:34px;font-size:12px;">
              <option value="">＋ 从已注册用户快速导入...</option>
            </select>
            <button type="button" id="newCtbBtn" class="btn btn-primary">＋ 新增空白贡献者</button>
          </div>
        </div>

        <div class="ctb-split">
          <!-- Left: Ordered List -->
          <div class="panel">
            <div class="panel-head">
              <span>主页展示顺序（支持上下微调）</span>
              <span class="field-hint" id="ctbCountLabel">0 位核心贡献者</span>
            </div>
            <div class="panel-body">
              <div id="ctbList" class="ctb-list"></div>
            </div>
          </div>

          <!-- Right: Live Editor + WYSIWYG Preview -->
          <div class="panel" style="position:sticky;top:20px;">
            <div class="panel-head">
              <span id="editorTitle">新增核心贡献者</span>
              <span class="field-hint">实时所见即所得</span>
            </div>
            <div class="panel-body">
              <div class="preview-stage">
                <div class="preview-label">
                  <span>HOMEPAGE LIVE PREVIEW</span>
                  <span id="prevStatsText">自动关联插件数</span>
                </div>
                <div id="prevCard" class="hero-ctb-card accent-amber"></div>
              </div>

              <form id="ctbForm" class="form-grid">
                <div class="field">
                  <label>头像上传 <span class="field-hint">支持点击选图、拖拽或 Ctrl+V 粘贴截图（自动高清裁切）</span></label>
                  <div id="avatarDropzone" class="avatar-uploader">
                    <div id="avEditorThumb" class="av-editor-thumb" title="点击选择头像图片">?</div>
                    <div class="av-uploader-meta">
                      <div class="av-uploader-btns">
                        <button type="button" id="pickAvatarBtn" class="btn btn-sm btn-primary">上传头像</button>
                        <button type="button" id="clearAvatarBtn" class="btn btn-sm">恢复默认头像</button>
                      </div>
                      <input id="fAvatarUrl" class="input" style="height:28px;font-size:11.5px;font-family:var(--mono);" placeholder="或直接粘贴图片 URL（/uploads/avatars/... 或 https://...）" />
                    </div>
                    <input id="avatarFileInput" type="file" accept="image/png,image/jpeg,image/webp,image/gif" style="display:none;" />
                  </div>
                </div>

                <div class="row-2">
                  <div class="field">
                    <label>展示昵称 *</label>
                    <input id="fName" class="input" maxlength="32" placeholder="例如：牢大" required />
                  </div>
                  <div class="field">
                    <label>关联账号 Handle <span class="field-hint">可选</span></label>
                    <input id="fHandle" class="input" maxlength="32" placeholder="如 172412593（自动同步插件数）" />
                  </div>
                </div>

                <div class="field">
                  <label>角色 / 头衔</label>
                  <input id="fRole" class="input" maxlength="48" placeholder="例如：核心作者 · 架构维护" />
                </div>

                <div class="field">
                  <label>个人简介</label>
                  <textarea id="fBio" class="textarea" maxlength="140" placeholder="一句话介绍 TA 对 ToolBox 或团队工具的贡献..."></textarea>
                </div>

                <div class="field">
                  <label>标签 <span class="field-hint">用逗号分隔，最多 4 个</span></label>
                  <input id="fTags" class="input" placeholder="例如：核心架构, 插件生态, 音视频引擎" />
                </div>

                <div class="row-2" style="align-items:center;">
                  <div class="field">
                    <label>卡片光晕主题色</label>
                    <div class="swatches" id="accentSwatches">
                      <button type="button" class="swatch active" data-accent="amber" style="background:#f59e0b;" title="暖琥珀"></button>
                      <button type="button" class="swatch" data-accent="emerald" style="background:#10b981;" title="翡翠绿"></button>
                      <button type="button" class="swatch" data-accent="sky" style="background:#38bdf8;" title="天空蓝"></button>
                      <button type="button" class="swatch" data-accent="violet" style="background:#a855f7;" title="紫罗兰"></button>
                      <button type="button" class="swatch" data-accent="rose" style="background:#fb7185;" title="珊瑚玫"></button>
                    </div>
                  </div>
                  <label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;font-size:12.5px;color:var(--text-2);margin-top:14px;">
                    <input id="fFeatured" type="checkbox" checked style="accent-color:#f59e0b;width:15px;height:15px;" />
                    <span>显示「CORE」核心徽标</span>
                  </label>
                </div>

                <div class="form-footer">
                  <button type="button" id="deleteCtbBtn" class="btn btn-danger" style="display:none;">删除此成员</button>
                  <div style="display:flex;gap:8px;margin-left:auto;">
                    <button type="button" id="resetFormBtn" class="btn">重置</button>
                    <button type="submit" id="saveCtbBtn" class="btn btn-primary">保存配置</button>
                  </div>
                </div>
              </form>
            </div>
          </div>
        </div>
      </section>

      <!-- View 1.5: Multi-Platform Release Publishing (Windows + macOS) -->
      <section id="view-releases" class="view">
        <div class="page-head">
          <div>
            <h1 class="page-title">客户端版本发布（Windows &amp; macOS）</h1>
            <p class="page-sub">直接拖拽上传打包好的安装包（支持大文件流式直传与实时进度），上传后主页下载区与应用内自动更新即刻生效。</p>
          </div>
          <div class="head-actions">
            <button type="button" id="refreshBtnRel" class="btn">刷新列表</button>
          </div>
        </div>

        <div class="ctb-split" style="grid-template-columns:1fr 400px;margin-bottom:18px;">
          <div class="panel">
            <div class="panel-head">
              <span>上传安装包 / 热更新包</span>
              <span class="field-hint">支持 .dmg / .zip / .exe（单文件上限 2 GB）</span>
            </div>
            <div class="panel-body" style="display:flex;flex-direction:column;gap:12px;">
              <div id="relDropzone" class="rel-dropzone">
                <div style="font-size:14px;font-weight:600;margin-bottom:4px;">点击选择或将安装包拖放到此处上传</div>
                <div style="font-size:12px;color:var(--text-3);line-height:1.6;">
                  推荐命名：<code>ToolBox-0.1.18-mac-arm64.dmg</code> · <code>ToolBox-0.1.18-mac-arm64.zip</code>（Mac 自动更新用）· <code>ToolBox-0.1.18-mac-x64.dmg</code> · <code>ToolBox-0.1.18-Setup.exe</code> · <code>ToolBox-0.1.18-Patch.zip</code>
                </div>
                <input id="relFileInput" type="file" multiple accept=".dmg,.zip,.exe,.json" style="display:none;" />
              </div>

              <div id="relUploadStatus" style="display:none;padding:12px 14px;border-radius:11px;background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.28);">
                <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;">
                  <span id="relUploadName" style="font-family:var(--mono);font-weight:600;">上传中...</span>
                  <span id="relUploadPct" style="font-family:var(--mono);color:#fbbf24;">0%</span>
                </div>
                <div class="prog-track"><div id="relProgFill" class="prog-fill"></div></div>
              </div>

              <div>
                <div style="font-size:11.5px;color:var(--text-3);margin-bottom:6px;">命令行一键推包（Mac / Windows 终端打包完直接运行）：</div>
                <div class="cli-box">
                  <code id="cliPublishCmd">pnpm publish:release --server ${escapeHtml(baseUrl)} --user &lt;管理员用户名&gt; --pass &lt;密码&gt;</code>
                  <button type="button" id="copyCliBtn" class="btn btn-xs">复制命令</button>
                </div>
              </div>
            </div>
          </div>

          <div class="panel">
            <div class="panel-head">
              <span>平台更新日志</span>
              <div style="display:flex;gap:4px;">
                <button type="button" class="btn btn-xs btn-primary" data-notes-plat="darwin">macOS</button>
                <button type="button" class="btn btn-xs" data-notes-plat="win32">Windows</button>
              </div>
            </div>
            <div class="panel-body" style="display:flex;flex-direction:column;gap:10px;">
              <textarea id="relNotesArea" class="textarea" style="min-height:132px;" placeholder="输入该平台的版本更新日志，将展示在官网下载区与客户端更新弹窗中..."></textarea>
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span class="field-hint" id="relNotesHint">当前编辑：macOS 更新日志</span>
                <button type="button" id="saveRelNotesBtn" class="btn btn-sm btn-primary">保存更新日志</button>
              </div>
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <span>已发布的安装包文件</span>
            <span class="field-hint" id="relSummaryText">-</span>
          </div>
          <div style="overflow-x:auto;">
            <table class="data-table">
              <thead>
                <tr>
                  <th>平台 / 架构</th>
                  <th>文件名</th>
                  <th>版本 / 类型</th>
                  <th>体积</th>
                  <th>上传时间</th>
                  <th style="text-align:right;">操作</th>
                </tr>
              </thead>
              <tbody id="releasesTbody"></tbody>
            </table>
          </div>
        </div>
      </section>

      <!-- View 2: Marketplace Plugins -->
      <section id="view-plugins" class="view">
        <div class="page-head">
          <div>
            <h1 class="page-title">插件广场管理</h1>
            <p class="page-sub">查看全站已发布的局域网插件，管理员可直接下载排查或下架异常包。</p>
          </div>
          <div class="head-actions">
            <input id="pluginFilterInput" class="input" style="width:240px;height:34px;" placeholder="搜索插件名、ID 或作者..." />
            <button type="button" id="refreshBtn1" class="btn">刷新</button>
          </div>
        </div>

        <div class="panel">
          <div style="overflow-x:auto;">
            <table class="data-table">
              <thead>
                <tr>
                  <th>插件名称</th>
                  <th>版本 / 运行时</th>
                  <th>发布作者</th>
                  <th>下载量 / 体积</th>
                  <th>更新时间</th>
                  <th style="text-align:right;">操作</th>
                </tr>
              </thead>
              <tbody id="pluginsTbody"></tbody>
            </table>
          </div>
        </div>
      </section>

      <!-- View 3: Users & Admin Roles -->
      <section id="view-users" class="view">
        <div class="page-head">
          <div>
            <h1 class="page-title">用户与管理员权限</h1>
            <p class="page-sub">管理已注册的团队成员账号，支持授权后台管理员或一键将成员加入主页「核心贡献者」。</p>
          </div>
          <div class="head-actions">
            <button type="button" id="refreshBtn2" class="btn">刷新</button>
          </div>
        </div>

        <div class="panel">
          <div style="overflow-x:auto;">
            <table class="data-table">
              <thead>
                <tr>
                  <th>昵称 / 用户名</th>
                  <th>角色权限</th>
                  <th>已发布插件</th>
                  <th>注册时间</th>
                  <th style="text-align:right;">操作</th>
                </tr>
              </thead>
              <tbody id="usersTbody"></tbody>
            </table>
          </div>
        </div>
      </section>

      <!-- View 4: Overview -->
      <section id="view-overview" class="view">
        <div class="page-head">
          <div>
            <h1 class="page-title">系统概览</h1>
            <p class="page-sub">ToolBox 局域网中心服务实时运行指标与快捷入口。</p>
          </div>
          <div class="head-actions">
            <a href="/" target="_blank" class="btn">官网主页 ↗</a>
            <a href="/git" target="_blank" class="btn">Git 协作中心 ↗</a>
            <button type="button" id="refreshBtn3" class="btn btn-primary">刷新状态</button>
          </div>
        </div>

        <div class="kpi-grid" id="kpiGrid"></div>

        <div class="panel">
          <div class="panel-head">
            <span>当前客户端发布信息</span>
            <span class="field-hint" id="ovUpdateMode">-</span>
          </div>
          <div class="panel-body">
            <div id="ovReleaseNotes" style="white-space:pre-wrap;color:var(--text-2);font-size:13px;line-height:1.65;"></div>
          </div>
        </div>
      </section>
    </main>
  </div>

  <div id="resetPwdModal" style="display:none;position:fixed;inset:0;z-index:1200;background:rgba(0,0,0,.62);backdrop-filter:blur(6px);align-items:center;justify-content:center;padding:16px;">
    <div class="panel" style="width:100%;max-width:420px;box-shadow:0 24px 60px rgba(0,0,0,.55);">
      <div class="panel-head">
        <span>重置用户密码</span>
        <button type="button" id="resetPwdCloseBtn" class="btn btn-xs">关闭</button>
      </div>
      <div class="panel-body" style="display:flex;flex-direction:column;gap:12px;">
        <div id="resetPwdTargetInfo" style="font-size:13px;color:var(--text-2);"></div>
        <div class="field" style="margin:0;">
          <label>新密码（至少 6 位）</label>
          <div style="display:flex;gap:8px;">
            <input id="resetPwdInput" class="input" type="text" autocomplete="new-password" placeholder="输入临时新密码，如 123456" style="flex:1;font-family:var(--mono);" />
            <button type="button" id="resetPwdGenBtn" class="btn btn-xs">随机生成</button>
          </div>
        </div>
        <label style="display:flex;align-items:center;gap:8px;font-size:12px;color:var(--text-2);cursor:pointer;">
          <input id="resetPwdRevokeChk" type="checkbox" checked />
          同时使该用户的旧登录态失效（推荐）
        </label>
        <div id="resetPwdErr" style="display:none;font-size:12px;color:#f87171;"></div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
          <button type="button" id="resetPwdCancelBtn" class="btn">取消</button>
          <button type="button" id="resetPwdConfirmBtn" class="btn btn-primary">确认重置并复制</button>
        </div>
      </div>
    </div>
  </div>

  <div id="toast" class="toast"></div>

  <script>
    (function () {
      const TOKEN_KEY = 'tb_hub_admin_token_v1';
      let token = localStorage.getItem(TOKEN_KEY) || '';
      let data = { me: null, overview: null, contributors: [], plugins: [], users: [], adminUsernames: [] };
      let editingId = null; // null = create mode
      let currentAccent = 'amber';
      let activeNotesPlatform = 'darwin';

      const $ = (id) => document.getElementById(id);
      let toastTimer = null;
      function showToast(msg) {
        const el = $('toast');
        el.textContent = msg;
        el.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
      }

      function esc(s) {
        return String(s ?? '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');
      }

      function initials(name) {
        const clean = String(name || '').trim();
        if (!clean) return 'TB';
        return clean.slice(0, 2).toUpperCase();
      }

      function accentGrad(accent) {
        const map = {
          amber: 'linear-gradient(135deg, rgba(245,158,11,0.42), rgba(217,119,6,0.16))',
          emerald: 'linear-gradient(135deg, rgba(16,185,129,0.42), rgba(5,150,105,0.16))',
          sky: 'linear-gradient(135deg, rgba(56,189,248,0.42), rgba(2,132,199,0.16))',
          violet: 'linear-gradient(135deg, rgba(168,85,247,0.45), rgba(126,34,206,0.16))',
          rose: 'linear-gradient(135deg, rgba(251,113,133,0.42), rgba(225,29,72,0.16))'
        };
        return map[accent] || map.amber;
      }

      async function api(url, opts = {}) {
        const headers = { ...(opts.headers || {}) };
        if (token) headers['Authorization'] = 'Bearer ' + token;
        if (opts.body && typeof opts.body === 'object') {
          headers['Content-Type'] = 'application/json';
          opts.body = JSON.stringify(opts.body);
        }
        const resp = await fetch(url, { ...opts, headers });
        const json = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          const err = new Error(json.error || ('请求失败 (HTTP ' + resp.status + ')'));
          err.status = resp.status;
          throw err;
        }
        return json;
      }

      function setLoggedInUI(isLoggedIn) {
        $('loginWrap').style.display = isLoggedIn ? 'none' : 'flex';
        $('adminShell').classList.toggle('active', isLoggedIn);
      }

      async function loadBootstrap() {
        if (!token) {
          setLoggedInUI(false);
          return;
        }
        try {
          data = await api('/api/admin/bootstrap');
          setLoggedInUI(true);
          renderAll();
        } catch (err) {
          if (err.status === 401 || err.status === 403) {
            token = '';
            localStorage.removeItem(TOKEN_KEY);
            setLoggedInUI(false);
            if (err.status === 403) {
              $('loginErr').textContent = err.message;
              $('loginErr').classList.add('show');
            }
          } else {
            showToast(err.message);
          }
        }
      }

      function computeLiveStatsForHandle(handle) {
        const norm = String(handle || '').trim().toLowerCase();
        if (!norm) return { count: 0, downloads: 0 };
        let count = 0, downloads = 0;
        for (const p of data.plugins || []) {
          if (String(p.authorUsername || '').toLowerCase() === norm) {
            count += 1;
            downloads += Number(p.downloads) || 0;
          }
        }
        return { count, downloads };
      }

      function renderPreview() {
        const name = $('fName').value.trim() || '未命名贡献者';
        const handle = $('fHandle').value.trim();
        const role = $('fRole').value.trim() || '核心贡献者';
        const bio = $('fBio').value.trim() || '持续共建 ToolBox 桌面效率工作台与团队插件生态。';
        const avatarUrl = $('fAvatarUrl').value.trim();
        const featured = $('fFeatured').checked;
        const tags = $('fTags').value
          .split(/[,，]/)
          .map((t) => t.trim())
          .filter(Boolean)
          .slice(0, 4);

        const stats = computeLiveStatsForHandle(handle);
        $('prevStatsText').textContent =
          stats.count > 0 ? stats.count + ' 款发布插件 · ' + stats.downloads + ' 次下载' : '自定义成员资料';

        const avHtml = avatarUrl
          ? '<img src="' + esc(avatarUrl) + '" alt="" onerror="this.remove()" />'
          : esc(initials(name));

        $('avEditorThumb').style.background = accentGrad(currentAccent);
        $('avEditorThumb').innerHTML = avHtml;

        const card = $('prevCard');
        card.className = 'hero-ctb-card accent-' + currentAccent;
        card.innerHTML =
          '<div class="p-top">' +
            '<div class="p-avatar" style="background:' + accentGrad(currentAccent) + ';">' + avHtml + '</div>' +
            '<div style="min-width:0;flex:1;">' +
              '<div class="p-name"><span>' + esc(name) + '</span>' +
                (featured ? '<span class="pill admin" style="font-size:9.5px;">CORE</span>' : '') +
              '</div>' +
              '<div class="p-role">' + esc(role) + (handle ? ' · <span style="font-family:var(--mono);color:var(--text-3);">@' + esc(handle) + '</span>' : '') + '</div>' +
            '</div>' +
          '</div>' +
          '<p class="p-bio">' + esc(bio) + '</p>' +
          (tags.length > 0
            ? '<div class="p-tags">' + tags.map((t) => '<span class="p-tag">' + esc(t) + '</span>').join('') + '</div>'
            : '');
      }

      function fillEditor(ctb) {
        if (!ctb) {
          editingId = null;
          $('editorTitle').textContent = '新增核心贡献者';
          $('saveCtbBtn').textContent = '添加到主页';
          $('deleteCtbBtn').style.display = 'none';
          $('fName').value = '';
          $('fHandle').value = '';
          $('fRole').value = '核心贡献者';
          $('fBio').value = '';
          $('fTags').value = '';
          $('fAvatarUrl').value = '';
          $('fFeatured').checked = true;
          setAccent('amber');
        } else {
          editingId = ctb.id;
          $('editorTitle').textContent = '编辑：' + ctb.name;
          $('saveCtbBtn').textContent = '保存修改';
          $('deleteCtbBtn').style.display = '';
          $('fName').value = ctb.name || '';
          $('fHandle').value = ctb.handle || '';
          $('fRole').value = ctb.role || '';
          $('fBio').value = ctb.bio || '';
          $('fTags').value = (ctb.tags || []).join(', ');
          $('fAvatarUrl').value = ctb.avatarUrl || '';
          $('fFeatured').checked = ctb.featured !== false;
          setAccent(ctb.accent || 'amber');
        }
        renderContributorsList();
        renderPreview();
      }

      function setAccent(accent) {
        currentAccent = ['amber', 'emerald', 'sky', 'violet', 'rose'].includes(accent) ? accent : 'amber';
        document.querySelectorAll('#accentSwatches .swatch').forEach((b) => {
          b.classList.toggle('active', b.dataset.accent === currentAccent);
        });
        renderPreview();
      }

      function renderContributorsList() {
        const list = data.contributors || [];
        $('navCntCtb').textContent = String(list.length);
        $('ctbCountLabel').textContent = list.length + ' 位核心贡献者';

        const host = $('ctbList');
        if (list.length === 0) {
          host.innerHTML = '<div style="padding:28px;text-align:center;color:var(--text-3);font-size:12.5px;">暂无核心贡献者，请在右侧表单新建或从上方导入已注册用户。</div>';
          return;
        }
        host.innerHTML = list
          .map((c, idx) => {
            const av = c.avatarUrl
              ? '<img src="' + esc(c.avatarUrl) + '" alt="" />'
              : esc(initials(c.name));
            return (
              '<div class="ctb-row ' + (c.id === editingId ? 'editing' : '') + '" data-edit-id="' + esc(c.id) + '">' +
                '<div class="av-sm" style="background:' + accentGrad(c.accent) + ';">' + av + '</div>' +
                '<div class="ctb-info">' +
                  '<div class="ctb-name-line">' +
                    '<span class="ctb-name">' + esc(c.name) + '</span>' +
                    (c.handle ? '<span class="ctb-handle">@' + esc(c.handle) + '</span>' : '') +
                    (c.featured ? '<span class="pill featured" style="font-size:9.5px;">CORE</span>' : '') +
                  '</div>' +
                  '<div class="ctb-role">' + esc(c.role || '核心贡献者') + '</div>' +
                  '<div class="ctb-stats">' +
                    (c.pluginCount > 0 ? c.pluginCount + ' 款插件 · ' + c.pluginDownloads + ' 次下载' : (c.tags || []).join(' · ') || '主页展示成员') +
                  '</div>' +
                '</div>' +
                '<div class="ctb-row-acts">' +
                  '<button type="button" class="btn btn-xs" data-move="up" data-idx="' + idx + '" ' + (idx === 0 ? 'disabled' : '') + ' title="上移">↑</button>' +
                  '<button type="button" class="btn btn-xs" data-move="down" data-idx="' + idx + '" ' + (idx === list.length - 1 ? 'disabled' : '') + ' title="下移">↓</button>' +
                '</div>' +
              '</div>'
            );
          })
          .join('');

        host.querySelectorAll('[data-edit-id]').forEach((row) => {
          row.onclick = (e) => {
            const moveBtn = e.target.closest('[data-move]');
            if (moveBtn) {
              e.stopPropagation();
              const idx = Number(moveBtn.dataset.idx);
              const dir = moveBtn.dataset.move === 'up' ? -1 : 1;
              void reorderContributors(idx, idx + dir);
              return;
            }
            const found = (data.contributors || []).find((x) => x.id === row.dataset.editId);
            if (found) fillEditor(found);
          };
        });
      }

      async function reorderContributors(fromIdx, toIdx) {
        const list = [...(data.contributors || [])];
        if (toIdx < 0 || toIdx >= list.length) return;
        const [moved] = list.splice(fromIdx, 1);
        list.splice(toIdx, 0, moved);
        try {
          const res = await api('/api/admin/contributors/reorder', {
            method: 'POST',
            body: { ids: list.map((x) => x.id) }
          });
          data.contributors = res.contributors;
          renderContributorsList();
          showToast('排序已更新');
        } catch (err) {
          showToast(err.message);
        }
      }

      function renderImportDropdown() {
        const sel = $('importUserSelect');
        const users = data.users || [];
        sel.innerHTML =
          '<option value="">＋ 从已注册用户快速导入...</option>' +
          users
            .map((u) => {
              const s = computeLiveStatsForHandle(u.username);
              return '<option value="' + esc(u.username) + '">' + esc(u.displayName) + ' (@' + esc(u.username) + (s.count ? ' · ' + s.count + '款插件' : '') + ')</option>';
            })
            .join('');
      }

      function renderPluginsTable() {
        const q = ($('pluginFilterInput').value || '').trim().toLowerCase();
        const all = data.plugins || [];
        $('navCntPlugins').textContent = String(all.length);
        const list = q
          ? all.filter((p) => (p.name + ' ' + p.id + ' ' + p.authorName + ' ' + p.authorUsername).toLowerCase().includes(q))
          : all;
        const tbody = $('pluginsTbody');
        if (list.length === 0) {
          tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--text-3);padding:24px;">无匹配插件</td></tr>';
          return;
        }
        tbody.innerHTML = list
          .map((p) => {
            const dt = p.updatedAt ? String(p.updatedAt).slice(0, 10) : '-';
            const kb = ((Number(p.sizeBytes) || 0) / 1024).toFixed(1) + ' KB';
            return (
              '<tr>' +
                '<td><div style="font-weight:600;">' + esc(p.name) + '</div><div style="font-family:var(--mono);font-size:11px;color:var(--text-3);">' + esc(p.id) + '</div></td>' +
                '<td><span class="pill">v' + esc(p.version) + '</span> <span class="pill">' + esc(p.runtime) + '</span></td>' +
                '<td><div>' + esc(p.authorName) + '</div><div style="font-family:var(--mono);font-size:11px;color:var(--text-3);">@' + esc(p.authorUsername) + '</div></td>' +
                '<td style="font-family:var(--mono);font-size:12px;">' + (p.downloads || 0) + ' 次 · ' + kb + '</td>' +
                '<td style="font-family:var(--mono);font-size:11.5px;color:var(--text-3);">' + esc(dt) + '</td>' +
                '<td style="text-align:right;white-space:nowrap;">' +
                  '<a class="btn btn-xs" href="/api/market/plugins/' + encodeURIComponent(p.id) + '/download">下载</a> ' +
                  '<button type="button" class="btn btn-xs btn-danger" data-del-plugin="' + esc(p.id) + '" data-plugin-name="' + esc(p.name) + '">下架</button>' +
                '</td>' +
              '</tr>'
            );
          })
          .join('');

        tbody.querySelectorAll('[data-del-plugin]').forEach((btn) => {
          btn.onclick = async () => {
            const pid = btn.dataset.delPlugin;
            const pname = btn.dataset.pluginName;
            if (!confirm('确认从插件广场永久下架「' + pname + '」吗？')) return;
            try {
              await api('/api/admin/plugins/' + encodeURIComponent(pid), { method: 'DELETE' });
              showToast('已下架插件「' + pname + '」');
              await loadBootstrap();
            } catch (err) {
              showToast(err.message);
            }
          };
        });
      }

      function renderUsersTable() {
        const users = data.users || [];
        $('navCntUsers').textContent = String(users.length);
        const admins = new Set((data.adminUsernames || []).map((x) => String(x).toLowerCase()));
        const existingHandles = new Set((data.contributors || []).map((c) => String(c.handle || '').toLowerCase()).filter(Boolean));
        const tbody = $('usersTbody');
        tbody.innerHTML = users
          .map((u) => {
            const isAdmin = admins.has(String(u.username).toLowerCase());
            const isCtb = existingHandles.has(String(u.username).toLowerCase());
            const stats = computeLiveStatsForHandle(u.username);
            const dt = u.createdAt ? String(u.createdAt).slice(0, 10) : '-';
            return (
              '<tr>' +
                '<td><div style="font-weight:600;">' + esc(u.displayName) + '</div><div style="font-family:var(--mono);font-size:11px;color:var(--text-3);">@' + esc(u.username) + '</div></td>' +
                '<td>' + (isAdmin ? '<span class="pill admin">管理员</span>' : '<span class="pill">团队成员</span>') + (isCtb ? ' <span class="pill featured">核心贡献者</span>' : '') + '</td>' +
                '<td style="font-family:var(--mono);font-size:12px;">' + stats.count + ' 款 · ' + stats.downloads + ' 下载</td>' +
                '<td style="font-family:var(--mono);font-size:11.5px;color:var(--text-3);">' + esc(dt) + '</td>' +
                '<td style="text-align:right;white-space:nowrap;">' +
                  '<button type="button" class="btn btn-xs" data-promote-ctb="' + esc(u.username) + '">' + (isCtb ? '编辑展示卡片' : '加入核心贡献者') + '</button> ' +
                  '<button type="button" class="btn btn-xs" data-reset-pwd="' + esc(u.id) + '">重置密码</button> ' +
                  '<button type="button" class="btn btn-xs ' + (isAdmin ? 'btn-danger' : '') + '" data-toggle-admin="' + esc(u.id) + '" data-next-admin="' + (isAdmin ? '0' : '1') + '">' + (isAdmin ? '撤销管理员' : '设为管理员') + '</button>' +
                '</td>' +
              '</tr>'
            );
          })
          .join('');

        tbody.querySelectorAll('[data-promote-ctb]').forEach((btn) => {
          btn.onclick = () => {
            const uname = btn.dataset.promoteCtb;
            switchView('contributors');
            const existing = (data.contributors || []).find((c) => String(c.handle || '').toLowerCase() === uname.toLowerCase());
            if (existing) {
              fillEditor(existing);
            } else {
              const user = (data.users || []).find((x) => x.username === uname);
              if (user) prefillFromUser(user);
            }
          };
        });

        tbody.querySelectorAll('[data-reset-pwd]').forEach((btn) => {
          btn.onclick = () => {
            const uid = btn.dataset.resetPwd;
            const user = (data.users || []).find((x) => x.id === uid);
            if (user) openResetPwdModal(user);
          };
        });

        tbody.querySelectorAll('[data-toggle-admin]').forEach((btn) => {
          btn.onclick = async () => {
            const uid = btn.dataset.toggleAdmin;
            const nextAdmin = btn.dataset.nextAdmin === '1';
            try {
              const res = await api('/api/admin/users/' + encodeURIComponent(uid) + '/role', {
                method: 'PATCH',
                body: { isAdmin: nextAdmin }
              });
              data.adminUsernames = res.adminUsernames;
              renderUsersTable();
              showToast(nextAdmin ? '已授予管理员权限' : '已撤销管理员权限');
            } catch (err) {
              showToast(err.message);
            }
          };
        });
      }

      let resetPwdTargetUser = null;

      function openResetPwdModal(user) {
        resetPwdTargetUser = user;
        $('resetPwdTargetInfo').innerHTML =
          '正在为 <strong>' + esc(user.displayName) + '</strong> <span style="font-family:var(--mono);color:var(--text-3);">(@' + esc(user.username) + ')</span> 设置新密码';
        $('resetPwdInput').value = '';
        $('resetPwdRevokeChk').checked = true;
        $('resetPwdErr').style.display = 'none';
        $('resetPwdModal').style.display = 'flex';
        setTimeout(() => $('resetPwdInput').focus(), 20);
      }

      function closeResetPwdModal() {
        resetPwdTargetUser = null;
        $('resetPwdModal').style.display = 'none';
      }

      $('resetPwdCloseBtn').onclick = closeResetPwdModal;
      $('resetPwdCancelBtn').onclick = closeResetPwdModal;
      $('resetPwdModal').onclick = (e) => {
        if (e.target === $('resetPwdModal')) closeResetPwdModal();
      };
      $('resetPwdGenBtn').onclick = () => {
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
        let out = '';
        for (let i = 0; i < 10; i++) out += chars[Math.floor(Math.random() * chars.length)];
        $('resetPwdInput').value = out;
        $('resetPwdInput').select();
      };
      $('resetPwdConfirmBtn').onclick = async () => {
        if (!resetPwdTargetUser) return;
        const newPassword = $('resetPwdInput').value;
        const errEl = $('resetPwdErr');
        if (!newPassword || newPassword.length < 6) {
          errEl.textContent = '新密码长度至少为 6 位';
          errEl.style.display = 'block';
          return;
        }
        errEl.style.display = 'none';
        const btn = $('resetPwdConfirmBtn');
        btn.disabled = true;
        try {
          const res = await api('/api/admin/users/' + encodeURIComponent(resetPwdTargetUser.id) + '/password', {
            method: 'PATCH',
            body: {
              newPassword,
              revokeSessions: $('resetPwdRevokeChk').checked
            }
          });
          const uname = resetPwdTargetUser.username;
          try {
            await navigator.clipboard.writeText(newPassword);
            showToast('已重置 @' + uname + ' 的密码并复制到剪贴板' + (res.revokedSessions ? '（已清理 ' + res.revokedSessions + ' 个旧会话）' : ''));
          } catch {
            showToast('已重置 @' + uname + ' 的密码');
          }
          closeResetPwdModal();
        } catch (err) {
          errEl.textContent = err.message || '重置失败';
          errEl.style.display = 'block';
        } finally {
          btn.disabled = false;
        }
      };

      function fmtSizeMB(bytes) {
        const n = Number(bytes) || 0;
        if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
        return (n / 1024 / 1024).toFixed(1) + ' MB';
      }

      function renderReleasesView() {
        const rel = data.releases || { files: [], win32: null, darwin: null, winNotes: '', macNotes: '' };
        const files = rel.files || [];
        $('navCntRel').textContent = String(files.length);

        const winTag = rel.win32 ? 'Windows v' + rel.win32.version : 'Windows 暂无';
        const macTag = rel.darwin ? 'macOS v' + rel.darwin.version : 'macOS 待上传';
        $('relSummaryText').textContent = winTag + ' · ' + macTag + '（共 ' + files.length + ' 个文件）';

        $('relNotesArea').value = activeNotesPlatform === 'darwin' ? (rel.macNotes || '') : (rel.winNotes || '');
        $('relNotesHint').textContent =
          activeNotesPlatform === 'darwin'
            ? '当前编辑：macOS 更新日志（留空则复用 Windows 日志）'
            : '当前编辑：Windows 更新日志';
        document.querySelectorAll('[data-notes-plat]').forEach((b) => {
          b.classList.toggle('btn-primary', b.dataset.notesPlat === activeNotesPlatform);
        });

        const tbody = $('releasesTbody');
        if (files.length === 0) {
          tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--text-3);padding:24px;">dist/ 目录下暂无安装包，拖拽上传即可立即发布</td></tr>';
          return;
        }
        const platBadge = (f) => {
          if (f.platform === 'darwin') {
            const archLabel = f.arch === 'arm64' ? 'Apple Silicon' : f.arch === 'x64' ? 'Intel x64' : 'Universal';
            return '<span class="pill mac">macOS · ' + archLabel + '</span>';
          }
          if (f.platform === 'shared') return '<span class="pill featured">跨平台热补丁</span>';
          return '<span class="pill">Windows · x64</span>';
        };
        const kindMap = { setup: '标准安装版', portable: '便携单文件', patch: '差量热补丁', dmg: 'DMG 镜像', zip: 'ZIP 自动更新包' };
        tbody.innerHTML = files
          .map((f) => {
            const dt = f.updatedAt ? String(f.updatedAt).slice(0, 16).replace('T', ' ') : '-';
            return (
              '<tr>' +
                '<td>' + platBadge(f) + '</td>' +
                '<td style="font-family:var(--mono);font-size:12px;">' + esc(f.fileName) + '</td>' +
                '<td><span class="pill">v' + esc(f.version) + '</span> <span class="pill">' + esc(kindMap[f.kind] || f.kind) + '</span></td>' +
                '<td style="font-family:var(--mono);font-size:12px;">' + fmtSizeMB(f.sizeBytes) + '</td>' +
                '<td style="font-family:var(--mono);font-size:11.5px;color:var(--text-3);">' + esc(dt) + '</td>' +
                '<td style="text-align:right;white-space:nowrap;">' +
                  '<a class="btn btn-xs" href="' + esc(f.url) + '">下载</a> ' +
                  '<button type="button" class="btn btn-xs btn-danger" data-del-rel="' + esc(f.fileName) + '">删除</button>' +
                '</td>' +
              '</tr>'
            );
          })
          .join('');

        tbody.querySelectorAll('[data-del-rel]').forEach((btn) => {
          btn.onclick = async () => {
            const fn = btn.dataset.delRel;
            if (!confirm('确认删除版本文件「' + fn + '」吗？删除后将无法再下载该文件。')) return;
            try {
              const res = await api('/api/admin/releases/' + encodeURIComponent(fn), { method: 'DELETE' });
              data.releases = res.releases;
              renderReleasesView();
              renderOverview();
              showToast('已删除 ' + fn);
            } catch (err) {
              showToast(err.message);
            }
          };
        });
      }

      async function uploadReleaseFiles(fileList) {
        const files = Array.from(fileList || []);
        if (files.length === 0) return;
        const box = $('relUploadStatus');
        box.style.display = 'block';
        let okCount = 0;

        for (let i = 0; i < files.length; i++) {
          const file = files[i];
          $('relUploadName').textContent = '正在上传 (' + (i + 1) + '/' + files.length + ')：' + file.name;
          $('relUploadPct').textContent = '0%';
          $('relProgFill').style.width = '0%';
          const startedAt = Date.now();

          try {
            const res = await new Promise((resolve, reject) => {
              const xhr = new XMLHttpRequest();
              xhr.open('POST', '/api/admin/releases/upload?fileName=' + encodeURIComponent(file.name));
              xhr.setRequestHeader('Authorization', 'Bearer ' + token);
              xhr.setRequestHeader('Content-Type', 'application/octet-stream');
              xhr.upload.onprogress = (ev) => {
                if (!ev.lengthComputable) return;
                const pct = Math.min(100, Math.round((ev.loaded / ev.total) * 100));
                const elapsedSec = Math.max(0.1, (Date.now() - startedAt) / 1000);
                const mbps = (ev.loaded / 1024 / 1024 / elapsedSec).toFixed(1);
                $('relProgFill').style.width = pct + '%';
                $('relUploadPct').textContent = pct + '% · ' + fmtSizeMB(ev.loaded) + ' / ' + fmtSizeMB(ev.total) + ' (' + mbps + ' MB/s)';
              };
              xhr.onload = () => {
                let parsed = {};
                try { parsed = JSON.parse(xhr.responseText || '{}'); } catch {}
                if (xhr.status >= 200 && xhr.status < 300 && parsed.ok) resolve(parsed);
                else reject(new Error(parsed.error || ('上传失败 HTTP ' + xhr.status)));
              };
              xhr.onerror = () => reject(new Error('网络中断，上传失败'));
              xhr.send(file);
            });
            data.releases = res.releases;
            okCount += 1;
            renderReleasesView();
          } catch (err) {
            showToast(file.name + ' 上传失败：' + err.message);
          }
        }
        setTimeout(() => { box.style.display = 'none'; }, 1200);
        if (okCount > 0) {
          showToast('成功发布 ' + okCount + ' 个版本文件，主页与自动更新已同步生效');
          await loadBootstrap();
        }
      }

      function renderOverview() {
        const ov = data.overview || {};
        $('navVerBadge').textContent = ov.latestVersion ? 'v' + ov.latestVersion : '-';
        $('ovUpdateMode').textContent = ov.updateMode === 'full' ? '当前策略：全量静默升级' : '当前策略：极速差量热更新';
        $('ovReleaseNotes').textContent = ov.releaseNotes || '暂无更新说明';

        const upMin = Math.floor((ov.uptimeSeconds || 0) / 60);
        const upText = upMin >= 60 ? Math.floor(upMin / 60) + 'h ' + (upMin % 60) + 'm' : upMin + ' 分钟';
        const verSub = ov.latestMacVersion ? 'macOS v' + ov.latestMacVersion + ' · 运行 ' + upText : '已稳定运行 ' + upText;
        $('kpiGrid').innerHTML =
          '<div class="kpi-card"><div class="kpi-label">客户端最新版本</div><div class="kpi-val">v' + esc(ov.latestVersion || '-') + '</div><div class="kpi-sub">' + esc(verSub) + '</div></div>' +
          '<div class="kpi-card"><div class="kpi-label">插件广场总数</div><div class="kpi-val">' + (ov.pluginsCount || 0) + '</div><div class="kpi-sub">累计下载 ' + (ov.totalDownloads || 0) + ' 次</div></div>' +
          '<div class="kpi-card"><div class="kpi-label">核心贡献者</div><div class="kpi-val">' + ((data.contributors || []).length) + '</div><div class="kpi-sub">实时展示于官网主页</div></div>' +
          '<div class="kpi-card"><div class="kpi-label">团队成员 / Git 仓库</div><div class="kpi-val">' + (ov.usersCount || 0) + ' / ' + (ov.gitReposCount || 0) + '</div><div class="kpi-sub">管理员 ' + ((data.adminUsernames || []).length) + ' 人</div></div>';
      }

      function renderAll() {
        if (data.me) {
          $('meName').textContent = data.me.displayName || data.me.username;
          $('meHandle').textContent = '@' + data.me.username;
          $('meAvatar').textContent = initials(data.me.displayName || data.me.username);
        }
        renderImportDropdown();
        renderContributorsList();
        renderReleasesView();
        if (editingId && !(data.contributors || []).some((x) => x.id === editingId)) {
          fillEditor(data.contributors[0] || null);
        } else if (!editingId && (data.contributors || []).length > 0 && !$('fName').value.trim()) {
          fillEditor(data.contributors[0]);
        } else {
          renderPreview();
        }
        renderPluginsTable();
        renderUsersTable();
        renderOverview();
      }

      function switchView(name) {
        document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
        document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
      }

      function prefillFromUser(u) {
        fillEditor(null);
        $('fName').value = u.displayName || u.username;
        $('fHandle').value = u.username;
        $('fRole').value = '核心贡献者 · 插件研发';
        $('fBio').value = u.bio || '参与 ToolBox 团队效率工具与插件共建。';
        $('fTags').value = '插件贡献, 团队效率';
        renderPreview();
        $('fName').focus();
      }

      // ---- Avatar Upload (Auto Center-Crop 320x320 via Canvas) ----
      async function processAndUploadAvatarFile(file) {
        if (!file || !file.type.startsWith('image/')) {
          showToast('请选择 PNG / JPG / WEBP / GIF 图片文件');
          return;
        }
        showToast('正在裁切并上传头像...');
        try {
          const dataUrl = await new Promise((resolve, reject) => {
            // Preserve GIF animation directly without rasterizing to static frame
            if (file.type === 'image/gif') {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result || ''));
              reader.onerror = () => reject(new Error('读取图片失败'));
              reader.readAsDataURL(file);
              return;
            }
            const img = new Image();
            const objUrl = URL.createObjectURL(file);
            img.onload = () => {
              try {
                const size = 320;
                const side = Math.min(img.naturalWidth || size, img.naturalHeight || size);
                const sx = Math.floor(((img.naturalWidth || side) - side) / 2);
                const sy = Math.floor(((img.naturalHeight || side) - side) / 2);
                const canvas = document.createElement('canvas');
                canvas.width = size;
                canvas.height = size;
                const ctx = canvas.getContext('2d');
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
                const out = canvas.toDataURL('image/webp', 0.9);
                resolve(out.startsWith('data:image/webp') ? out : canvas.toDataURL('image/png'));
              } catch (e) {
                reject(e);
              } finally {
                URL.revokeObjectURL(objUrl);
              }
            };
            img.onerror = () => {
              URL.revokeObjectURL(objUrl);
              reject(new Error('无法解析该图片'));
            };
            img.src = objUrl;
          });

          const res = await api('/api/admin/upload-avatar', {
            method: 'POST',
            body: { dataUrl }
          });
          $('fAvatarUrl').value = res.avatarUrl;
          renderPreview();
          showToast('头像上传成功，点击「保存」生效');
        } catch (err) {
          showToast('上传失败：' + err.message);
        }
      }

      // ---- Event Wiring ----
      $('loginForm').onsubmit = async (e) => {
        e.preventDefault();
        $('loginErr').classList.remove('show');
        $('loginSubmitBtn').disabled = true;
        try {
          const res = await api('/api/auth/login', {
            method: 'POST',
            body: { username: $('loginUser').value.trim(), password: $('loginPass').value }
          });
          token = res.token;
          localStorage.setItem(TOKEN_KEY, token);
          $('loginPass').value = '';
          await loadBootstrap();
        } catch (err) {
          $('loginErr').textContent = err.message;
          $('loginErr').classList.add('show');
        } finally {
          $('loginSubmitBtn').disabled = false;
        }
      };

      $('logoutBtn').onclick = async () => {
        try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
        token = '';
        localStorage.removeItem(TOKEN_KEY);
        setLoggedInUI(false);
        showToast('已退出登录');
      };

      document.querySelectorAll('.nav-btn').forEach((btn) => {
        btn.onclick = () => switchView(btn.dataset.view);
      });

      $('newCtbBtn').onclick = () => {
        fillEditor(null);
        $('fName').focus();
      };
      $('resetFormBtn').onclick = () => {
        const cur = editingId ? (data.contributors || []).find((x) => x.id === editingId) : null;
        fillEditor(cur || null);
      };
      $('importUserSelect').onchange = (e) => {
        const uname = e.target.value;
        e.target.value = '';
        if (!uname) return;
        const existing = (data.contributors || []).find((c) => String(c.handle || '').toLowerCase() === uname.toLowerCase());
        if (existing) {
          fillEditor(existing);
          showToast('该用户已在核心贡献者中，已切换到编辑模式');
          return;
        }
        const user = (data.users || []).find((x) => x.username === uname);
        if (user) prefillFromUser(user);
      };

      ['fName', 'fHandle', 'fRole', 'fBio', 'fTags', 'fAvatarUrl'].forEach((id) => {
        $(id).addEventListener('input', renderPreview);
      });
      $('fFeatured').addEventListener('change', renderPreview);

      document.querySelectorAll('#accentSwatches .swatch').forEach((btn) => {
        btn.onclick = () => setAccent(btn.dataset.accent);
      });

      $('pickAvatarBtn').onclick = () => $('avatarFileInput').click();
      $('avEditorThumb').onclick = () => $('avatarFileInput').click();
      $('clearAvatarBtn').onclick = () => {
        $('fAvatarUrl').value = '';
        renderPreview();
      };
      $('avatarFileInput').onchange = (e) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (f) void processAndUploadAvatarFile(f);
      };

      const dz = $('avatarDropzone');
      dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
      dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
      dz.addEventListener('drop', (e) => {
        e.preventDefault();
        dz.classList.remove('dragover');
        const f = e.dataTransfer?.files?.[0];
        if (f) void processAndUploadAvatarFile(f);
      });
      window.addEventListener('paste', (e) => {
        if (!$('view-contributors').classList.contains('active') || !$('adminShell').classList.contains('active')) return;
        const items = e.clipboardData?.items || [];
        for (const it of items) {
          if (it.type && it.type.startsWith('image/')) {
            const f = it.getAsFile();
            if (f) {
              e.preventDefault();
              void processAndUploadAvatarFile(f);
              break;
            }
          }
        }
      });

      $('ctbForm').onsubmit = async (e) => {
        e.preventDefault();
        const payload = {
          name: $('fName').value.trim(),
          handle: $('fHandle').value.trim(),
          role: $('fRole').value.trim(),
          bio: $('fBio').value.trim(),
          avatarUrl: $('fAvatarUrl').value.trim(),
          accent: currentAccent,
          featured: $('fFeatured').checked,
          tags: $('fTags').value.split(/[,，]/).map((t) => t.trim()).filter(Boolean).slice(0, 4)
        };
        if (!payload.name) return showToast('请填写展示昵称');

        $('saveCtbBtn').disabled = true;
        try {
          let res;
          if (editingId) {
            res = await api('/api/admin/contributors/' + encodeURIComponent(editingId), {
              method: 'PATCH',
              body: payload
            });
            showToast('已保存「' + payload.name + '」的展示配置');
          } else {
            res = await api('/api/admin/contributors', {
              method: 'POST',
              body: payload
            });
            editingId = res.contributor?.id || null;
            showToast('已将「' + payload.name + '」添加到主页核心贡献者');
          }
          data.contributors = res.contributors;
          renderAll();
          const saved = (data.contributors || []).find((x) => x.id === editingId);
          if (saved) fillEditor(saved);
        } catch (err) {
          showToast(err.message);
        } finally {
          $('saveCtbBtn').disabled = false;
        }
      };

      $('deleteCtbBtn').onclick = async () => {
        if (!editingId) return;
        const cur = (data.contributors || []).find((x) => x.id === editingId);
        if (!confirm('确认从主页核心贡献者中移除「' + (cur?.name || '') + '」吗？')) return;
        try {
          const res = await api('/api/admin/contributors/' + encodeURIComponent(editingId), { method: 'DELETE' });
          data.contributors = res.contributors;
          editingId = null;
          fillEditor(data.contributors[0] || null);
          renderAll();
          showToast('已移除该核心贡献者');
        } catch (err) {
          showToast(err.message);
        }
      };

      $('pluginFilterInput').oninput = renderPluginsTable;
      $('refreshBtnRel').onclick = loadBootstrap;
      $('refreshBtn1').onclick = loadBootstrap;
      $('refreshBtn2').onclick = loadBootstrap;
      $('refreshBtn3').onclick = loadBootstrap;

      // Releases upload & notes wiring
      const relDz = $('relDropzone');
      relDz.onclick = () => $('relFileInput').click();
      relDz.addEventListener('dragover', (e) => { e.preventDefault(); relDz.classList.add('dragover'); });
      relDz.addEventListener('dragleave', () => relDz.classList.remove('dragover'));
      relDz.addEventListener('drop', (e) => {
        e.preventDefault();
        relDz.classList.remove('dragover');
        if (e.dataTransfer?.files?.length) void uploadReleaseFiles(e.dataTransfer.files);
      });
      $('relFileInput').onchange = (e) => {
        const files = e.target.files;
        if (files && files.length) void uploadReleaseFiles(files);
        e.target.value = '';
      };
      document.querySelectorAll('[data-notes-plat]').forEach((btn) => {
        btn.onclick = () => {
          activeNotesPlatform = btn.dataset.notesPlat;
          renderReleasesView();
        };
      });
      $('saveRelNotesBtn').onclick = async () => {
        try {
          const res = await api('/api/admin/releases/notes', {
            method: 'POST',
            body: { platform: activeNotesPlatform, notes: $('relNotesArea').value }
          });
          data.releases = res.releases;
          renderReleasesView();
          showToast('更新日志已保存');
        } catch (err) {
          showToast(err.message);
        }
      };
      $('copyCliBtn').onclick = async () => {
        const text = $('cliPublishCmd').textContent || '';
        try {
          await navigator.clipboard.writeText(text);
          showToast('已复制推包命令');
        } catch {
          showToast('复制失败，请手动选中复制');
        }
      };

      void loadBootstrap();
    })();
  </script>
</body>
</html>`
}
