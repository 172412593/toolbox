# /// script
# requires-python = ">=3.11"
# dependencies = [
#   "playwright>=1.48.0",
# ]
# ///

import datetime as dt
import json
import os
import re
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

for _s in (sys.stdin, sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

SHARED_DRAFT_PATH = Path(tempfile.gettempdir()) / "toolbox-weekly-report-latest.json"
APP_DATA_DIR = Path(os.environ.get("APPDATA") or Path.home()) / "tool-box"
PROFILE_DIR = APP_DATA_DIR / "daily-autofill-browser-profile"
CONFIG_PATH = APP_DATA_DIR / "daily-autofill-config.json"

DAY_KEYS = ["mon", "tue", "wed", "thu", "fri"]
DAY_LABELS: dict[str, str] = {
    "mon": "周一",
    "tue": "周二",
    "wed": "周三",
    "thu": "周四",
    "fri": "周五",
}
DAY_ALIASES: dict[str, list[str]] = {
    "mon": ["周一", "星期一", "周1", "礼拜一", "Monday", "Mon"],
    "tue": ["周二", "星期二", "周2", "礼拜二", "Tuesday", "Tue"],
    "wed": ["周三", "星期三", "周3", "礼拜三", "Wednesday", "Wed"],
    "thu": ["周四", "星期四", "周4", "礼拜四", "Thursday", "Thu"],
    "fri": ["周五", "星期五", "周5", "礼拜五", "Friday", "Fri"],
}
CONFIG_FIELDS = (
    "docUrl",
    "userName",
    "layoutMode",
    "browser",
    "inputMethod",
    "afterFill",
    "loginWaitSec",
    "editorSelector",
    "customTargetSelector",
)


def _extract_json_objects_after_key(raw_text: str, key_name: str) -> list[dict[str, Any]]:
    found: list[dict[str, Any]] = []
    start = 0
    while True:
        idx = raw_text.find(key_name, start)
        if idx == -1:
            break
        start = idx + len(key_name)
        brace = raw_text.find("{", start, start + 96)
        if brace == -1:
            continue
        depth = 0
        in_str = False
        esc = False
        end_idx = -1
        for i in range(brace, min(len(raw_text), brace + 8192)):
            ch = raw_text[i]
            if in_str:
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == '"':
                    in_str = False
            else:
                if ch == '"':
                    in_str = True
                elif ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                    if depth == 0:
                        end_idx = i
                        break
        if end_idx > brace:
            try:
                obj = json.loads(raw_text[brace : end_idx + 1])
                if isinstance(obj, dict):
                    found.append(obj)
            except Exception:
                pass
    return found


def _extract_utf16le_json_after_key(raw_bytes: bytes, key_ascii: bytes) -> list[dict[str, Any]]:
    """Chromium LevelDB LocalStorage stores values with prefix 0x00 (UTF-16LE) or 0x01 (Latin1/UTF-8)."""
    found: list[dict[str, Any]] = []
    start = 0
    while True:
        idx = raw_bytes.find(key_ascii, start)
        if idx == -1:
            break
        start = idx + len(key_ascii)
        # Search for UTF-16LE '{"' (b'{\x00"\x00') shortly after the key
        brace = raw_bytes.find(b'{\x00"\x00', start, start + 128)
        if brace == -1:
            continue
        chunk = raw_bytes[brace : brace + 16384]
        if len(chunk) % 2 == 1:
            chunk = chunk[:-1]
        try:
            text = chunk.decode("utf-16-le", errors="ignore")
        except Exception:
            continue
        depth = 0
        in_str = False
        esc = False
        end_idx = -1
        for i, ch in enumerate(text):
            if in_str:
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == '"':
                    in_str = False
            else:
                if ch == '"':
                    in_str = True
                elif ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                    if depth == 0:
                        end_idx = i
                        break
        if end_idx > 0:
            try:
                obj = json.loads(text[: end_idx + 1])
                if isinstance(obj, dict):
                    found.append(obj)
            except Exception:
                pass
    return found


def recover_cfg_from_electron_localstorage() -> dict[str, Any]:
    """Read-only migration fallback: recover saved UI config from Electron's Local Storage leveldb."""
    ldb_dir = APP_DATA_DIR / "Local Storage" / "leveldb"
    if not ldb_dir.is_dir():
        return {}
    files = sorted(
        [p for p in ldb_dir.iterdir() if p.is_file() and p.suffix.lower() in (".log", ".ldb")],
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    key_name = "tb_daily_autofill_cfg_v1"
    key_bytes = key_name.encode("ascii")
    for fp in files[:16]:
        try:
            raw_bytes = fp.read_bytes()
        except Exception:
            continue
        candidates: list[dict[str, Any]] = []
        # 1. Exact UTF-16LE JSON (Chromium standard when value has Chinese/Unicode chars!)
        candidates.extend(_extract_utf16le_json_after_key(raw_bytes, key_bytes))
        # 2. Exact UTF-8 / Latin1 JSON (Chromium standard when value is pure ASCII)
        try:
            candidates.extend(
                _extract_json_objects_after_key(raw_bytes.decode("utf-8", errors="ignore"), key_name)
            )
        except Exception:
            pass
        for obj in reversed(candidates):
            doc_url = str(obj.get("docUrl") or "").strip()
            user_name = str(obj.get("userName") or "").strip()
            if doc_url or user_name:
                migrated: dict[str, Any] = {}
                for key in CONFIG_FIELDS:
                    val = obj.get(key)
                    if key == "browser" and not val:
                        val = obj.get("browserChannel")
                    if val is not None:
                        migrated[key] = val.strip() if isinstance(val, str) else val
                return migrated
    return {}


def load_saved_config() -> dict[str, Any]:
    cur: dict[str, Any] = {}
    if CONFIG_PATH.is_file():
        try:
            data = json.loads(CONFIG_PATH.read_text("utf-8"))
            if isinstance(data, dict):
                cur = data
        except Exception:
            cur = {}

    if not str(cur.get("docUrl") or "").strip() or not str(cur.get("userName") or "").strip():
        recovered = recover_cfg_from_electron_localstorage()
        if recovered:
            merged = {**recovered, **{k: v for k, v in cur.items() if v not in ("", None)}}
            if merged != cur:
                cur = save_config(merged)
    return cur


def normalize_multiline_text(raw: str) -> str:
    s = str(raw or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if "\\n" in s and "\n" not in s:
        s = s.replace("\\n", "\n").strip()
    return s


def save_config(patch: dict[str, Any]) -> dict[str, Any]:
    cur = load_saved_config()
    changed = False
    for key in CONFIG_FIELDS:
        if key not in patch:
            continue
        val = patch.get(key)
        if val is None:
            continue
        if isinstance(val, str):
            cleaned = val.strip()
            if key in ("docUrl", "userName") and not cleaned:
                continue
            if cur.get(key) != cleaned:
                cur[key] = cleaned
                changed = True
        else:
            if cur.get(key) != val:
                cur[key] = val
                changed = True
    if changed or not CONFIG_PATH.is_file():
        try:
            CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
            CONFIG_PATH.write_text(json.dumps(cur, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception:
            pass
    return cur


def log(msg: str) -> None:
    print(msg, flush=True)


def die(msg: str) -> None:
    sys.stderr.write(str(msg).rstrip() + "\n")
    sys.stderr.flush()
    sys.exit(1)


def get_today_info(week_offset: int = 0) -> dict[str, Any]:
    now = dt.datetime.now().astimezone()
    wd = now.weekday()
    today_key = DAY_KEYS[wd] if wd < 5 else "fri"
    monday = now.date() - dt.timedelta(days=wd) + dt.timedelta(days=week_offset * 7)
    day_dates = {DAY_KEYS[i]: (monday + dt.timedelta(days=i)).isoformat() for i in range(5)}
    return {
        "todayDate": now.date().isoformat(),
        "todayKey": today_key,
        "todayWeekday": wd,
        "isWeekend": wd >= 5,
        "dayDates": day_dates,
    }


def parse_iso_date(raw: Any) -> dt.date | None:
    s = str(raw or "").strip()
    if not s:
        return None
    m = re.match(r"^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$", s)
    if not m:
        return None
    try:
        return dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    except ValueError:
        return None


def normalize_day_token(token: Any) -> tuple[str | None, str | None]:
    """Return (dayKey, explicitIsoDate) for mon..fri / 周一..周五 / YYYY-MM-DD / today / yesterday."""
    s = str(token or "").strip()
    if not s:
        return None, None
    low = s.lower()
    today = dt.datetime.now().astimezone().date()
    if low in ("today", "今天", "今日", "当天"):
        wd = today.weekday()
        return (DAY_KEYS[wd] if wd < 5 else None), today.isoformat()
    if low in ("yesterday", "昨天", "昨日"):
        y = today - dt.timedelta(days=1)
        wd = y.weekday()
        return (DAY_KEYS[wd] if wd < 5 else None), y.isoformat()

    d = parse_iso_date(s)
    if d is not None:
        wd = d.weekday()
        return (DAY_KEYS[wd] if wd < 5 else None), d.isoformat()

    if low in DAY_KEYS:
        return low, None
    digit_map = {"1": "mon", "2": "tue", "3": "wed", "4": "thu", "5": "fri"}
    if low in digit_map:
        return digit_map[low], None
    for dk, aliases in DAY_ALIASES.items():
        if any(low == a.lower() for a in aliases):
            return dk, None
    return None, None


def date_aliases_for(iso_date: str) -> list[str]:
    if not iso_date or "-" not in iso_date:
        return []
    try:
        _, m_str, d_str = iso_date.split("-")
        m, d = int(m_str), int(d_str)
        return [
            f"{m_str}-{d_str}",
            f"{m}-{d}",
            f"{m_str}/{d_str}",
            f"{m}/{d}",
            f"{m_str}.{d_str}",
            f"{m}.{d}",
            f"{m}月{d}日",
            f"{m}月{d}号",
        ]
    except Exception:
        return []


def detect_browser_channel(preferred: str = "auto") -> str:
    if preferred in ("msedge", "chrome"):
        return preferred
    if sys.platform == "darwin":
        if os.path.isfile("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"):
            return "chrome"
        if os.path.isfile("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"):
            return "msedge"
        return "chrome"
    edge_paths = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    ]
    chrome_paths = [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        os.path.expandvars(r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"),
    ]
    if any(os.path.isfile(p) for p in chrome_paths):
        return "chrome"
    if any(os.path.isfile(p) for p in edge_paths):
        return "msedge"
    return "msedge"


# JavaScript helper injected into page/frame to locate <userName> + <weekday> accurately
JS_LOCATE_TARGET = r"""
({ userName, weekdayAliases, layoutMode, editorSelector, customTargetSelector, peerStopRegex }) => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const lower = (s) => norm(s).toLowerCase();
  const isVisible = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const tagUid = (el) => {
    if (!el.dataset.tbAutoId) {
      el.dataset.tbAutoId = 'tb_' + Math.random().toString(36).slice(2, 10);
    }
    return el.dataset.tbAutoId;
  };

  if (customTargetSelector) {
    const direct = document.querySelector(customTargetSelector);
    if (direct && isVisible(direct)) {
      const r = direct.getBoundingClientRect();
      return {
        found: true,
        strategy: 'custom-selector',
        targetId: tagUid(direct),
        insertMode: 'inside_end',
        tagName: direct.tagName,
        matchedText: norm(direct.innerText).slice(0, 80),
        rect: { x: r.x, y: r.y, width: r.width, height: r.height }
      };
    }
  }

  let root = document.body;
  if (editorSelector) {
    const customRoot = document.querySelector(editorSelector);
    if (customRoot) root = customRoot;
  } else {
    const ce = document.querySelector('[contenteditable="true"], .ProseMirror, .ql-editor, [role="textbox"]');
    if (ce && isVisible(ce)) root = ce;
  }

  const nameLower = lower(userName);
  const aliasLowers = (weekdayAliases || []).map(lower).filter(Boolean);

  const matchesWeekday = (text) => {
    const t = lower(text);
    if (!t || t.length > 60) return false;
    return aliasLowers.some((a) => t === a || t.startsWith(a + ' ') || t.startsWith(a + ':') || t.startsWith(a + '：') || t.includes(a));
  };

  const matchesName = (text) => {
    const t = lower(text);
    if (!t || t.length > 80) return false;
    return t === nameLower || t.includes(nameLower);
  };

  // Strategy 1: Table Layout (Name row x Weekday column OR Weekday row x Name column)
  if (layoutMode === 'auto' || layoutMode === 'table') {
    const tables = Array.from(root.querySelectorAll('table'));
    if (root.tagName === 'TABLE') tables.unshift(root);
    for (const table of tables) {
      if (!isVisible(table)) continue;
      const rows = Array.from(table.querySelectorAll('tr'));
      if (rows.length < 2) continue;

      const matrix = rows.map((tr) => Array.from(tr.querySelectorAll('th, td')));
      // Orientation A: header row has weekday columns, one body row has userName
      let weekdayCol = -1;
      for (let r = 0; r < Math.min(3, matrix.length); r++) {
        for (let c = 0; c < matrix[r].length; c++) {
          if (matchesWeekday(matrix[r][c].innerText)) {
            weekdayCol = c;
            break;
          }
        }
        if (weekdayCol !== -1) break;
      }
      if (weekdayCol !== -1) {
        for (let r = 0; r < matrix.length; r++) {
          const hasName = matrix[r].some((cell) => matchesName(cell.innerText));
          if (hasName && matrix[r][weekdayCol]) {
            const cell = matrix[r][weekdayCol];
            const rect = cell.getBoundingClientRect();
            return {
              found: true,
              strategy: 'table-row-name-col-day',
              targetId: tagUid(cell),
              insertMode: 'inside_end',
              tagName: cell.tagName,
              matchedText: `${userName} × ${norm(matrix[0][weekdayCol]?.innerText || '')}`,
              rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
            };
          }
        }
      }

      // Orientation B: header row has userName column, one body row has weekday
      let nameCol = -1;
      for (let r = 0; r < Math.min(3, matrix.length); r++) {
        for (let c = 0; c < matrix[r].length; c++) {
          if (matchesName(matrix[r][c].innerText)) {
            nameCol = c;
            break;
          }
        }
        if (nameCol !== -1) break;
      }
      if (nameCol !== -1) {
        for (let r = 0; r < matrix.length; r++) {
          const hasDay = matrix[r].some((cell) => matchesWeekday(cell.innerText));
          if (hasDay && matrix[r][nameCol]) {
            const cell = matrix[r][nameCol];
            const rect = cell.getBoundingClientRect();
            return {
              found: true,
              strategy: 'table-row-day-col-name',
              targetId: tagUid(cell),
              insertMode: 'inside_end',
              tagName: cell.tagName,
              matchedText: `${norm(matrix[r][0]?.innerText || '')} × ${userName}`,
              rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
            };
          }
        }
      }
    }
  }

  // Strategy 2: Document Outline / Heading / Block Editor Layout
  if (layoutMode === 'auto' || layoutMode === 'outline') {
    const blockSel = 'h1,h2,h3,h4,h5,h6,p,li,div[data-block-id],div[data-node-id],div[data-slate-node="element"],div[role="heading"],div,section';
    const rawBlocks = Array.from(root.querySelectorAll(blockSel)).filter((el) => {
      if (!isVisible(el)) return false;
      const txt = norm(el.innerText);
      if (!txt) return false;
      // Keep leaf-like blocks (avoid huge outer containers wrapping entire document)
      if (el.tagName === 'DIV' || el.tagName === 'SECTION') {
        const hasChildBlocks = el.querySelector('h1,h2,h3,h4,h5,h6,p,li,div[data-block-id],div[data-node-id]');
        if (hasChildBlocks) return false;
      }
      return true;
    });

    // Find the block containing userName (prefer exact or shorter heading-like matches)
    let nameIdx = -1;
    let bestScore = -1;
    for (let i = 0; i < rawBlocks.length; i++) {
      const el = rawBlocks[i];
      const txt = norm(el.innerText);
      if (!matchesName(txt)) continue;
      let score = 10;
      if (lower(txt) === nameLower) score += 20;
      if (/^H[1-6]$/.test(el.tagName)) score += 15;
      score -= Math.min(10, Math.floor(txt.length / 8));
      if (score > bestScore) {
        bestScore = score;
        nameIdx = i;
      }
    }

    if (nameIdx !== -1) {
      const nameEl = rawBlocks[nameIdx];
      const nameTag = nameEl.tagName;
      const stopRe = peerStopRegex ? new RegExp(peerStopRegex) : null;

      // Scan blocks strictly AFTER userName until next peer heading or 45 blocks
      for (let j = nameIdx + 1; j < Math.min(rawBlocks.length, nameIdx + 45); j++) {
        const cand = rawBlocks[j];
        const txt = norm(cand.innerText);
        // Stop if we hit a same-or-higher-level heading that does not match weekday (likely next teammate!)
        if (
          /^H[1-6]$/.test(nameTag) &&
          /^H[1-6]$/.test(cand.tagName) &&
          Number(cand.tagName[1]) <= Number(nameTag[1]) &&
          !matchesWeekday(txt)
        ) {
          break;
        }
        if (stopRe && stopRe.test(txt) && !matchesWeekday(txt)) {
          break;
        }

        if (matchesWeekday(txt)) {
          // Check if the immediate next sibling element is an empty placeholder line right below the weekday label
          const nextSib = cand.nextElementSibling;
          const nextIsEmpty =
            nextSib &&
            isVisible(nextSib) &&
            norm(nextSib.innerText) === '' &&
            ['P', 'DIV', 'LI'].includes(nextSib.tagName);

          const targetEl = nextIsEmpty ? nextSib : cand;
          const rect = targetEl.getBoundingClientRect();
          return {
            found: true,
            strategy: nextIsEmpty ? 'outline-empty-line-below' : 'outline-after-weekday-heading',
            targetId: tagUid(targetEl),
            insertMode: nextIsEmpty ? 'inside_empty' : 'after_enter',
            tagName: targetEl.tagName,
            nameMatched: norm(nameEl.innerText).slice(0, 60),
            matchedText: txt.slice(0, 80),
            rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
          };
        }
      }
      return {
        found: false,
        nameFound: true,
        nameMatched: norm(nameEl.innerText).slice(0, 60),
        reason: `找到了姓名「${norm(nameEl.innerText).slice(0, 40)}」，但下方未匹配到「${weekdayAliases[0]}」对应块`
      };
    }
  }

  return {
    found: false,
    nameFound: false,
    reason: `当前文档内未找到「${userName}」`
  };
}
"""

JS_INSPECT_DOM = r"""
({ userName, editorSelector }) => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const lower = (s) => norm(s).toLowerCase();
  const isVisible = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const st = window.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const editors = Array.from(document.querySelectorAll(editorSelector || '[contenteditable="true"], .ProseMirror, .ql-editor, [role="textbox"], table')).filter(isVisible);
  const root = editors[0] || document.body;
  const blocks = Array.from(root.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,tr,td,th,div[data-block-id],div[data-node-id],div')).filter((el) => {
    if (!isVisible(el)) return false;
    const t = norm(el.innerText);
    if (!t) return false;
    if (el.tagName === 'DIV' && el.querySelector('h1,h2,h3,h4,h5,h6,p,li,tr,div[data-block-id],div[data-node-id]')) return false;
    return true;
  });

  const nameLower = lower(userName);
  const idx = nameLower ? blocks.findIndex((el) => lower(el.innerText).includes(nameLower)) : -1;
  const sliceStart = idx >= 0 ? Math.max(0, idx - 2) : 0;
  const sample = blocks.slice(sliceStart, sliceStart + 20).map((el, k) => ({
    index: sliceStart + k,
    tag: el.tagName,
    className: String(el.className || '').slice(0, 60),
    contentEditable: el.isContentEditable,
    text: norm(el.innerText).slice(0, 80)
  }));

  return {
    title: document.title,
    url: location.href,
    editorCount: editors.length,
    rootTag: root.tagName,
    rootClass: String(root.className || '').slice(0, 80),
    hasTable: root.querySelectorAll('table').length > 0 || root.tagName === 'TABLE',
    nameFoundAtIndex: idx,
    sampleBlocks: sample
  };
}
"""

JS_SHOW_OVERLAY = r"""
({ targetId, overlayKey, label, color }) => {
  const el = document.querySelector(`[data-tb-auto-id="${targetId}"]`);
  if (!el) return { ok: false };
  // Instant scroll so getBoundingClientRect() immediately reflects final on-screen coordinates
  el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });

  const domId = '__toolbox_autofill_overlay_' + String(overlayKey || 'default');
  const old = document.getElementById(domId);
  if (old) {
    if (typeof old._tbCleanup === 'function') old._tbCleanup();
    old.remove();
  }

  const box = document.createElement('div');
  box.id = domId;
  box.style.cssText = `
    position: fixed;
    border: 2.5px dashed ${color || '#10b981'};
    background: rgba(16, 185, 129, 0.14);
    border-radius: 6px;
    pointer-events: none;
    z-index: 2147483647;
    box-sizing: border-box;
    transition: none;
  `;

  const tag = document.createElement('div');
  tag.textContent = label || 'ToolBox 定位目标';
  tag.style.cssText = `
    position: absolute;
    top: -26px;
    left: 0;
    background: ${color || '#10b981'};
    color: #09090b;
    font-family: 'Segoe UI', 'Microsoft YaHei UI', sans-serif;
    font-size: 12px;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 5px;
    white-space: nowrap;
    box-shadow: 0 4px 12px rgba(0,0,0,0.28);
  `;
  box.appendChild(tag);
  document.body.appendChild(box);

  const syncPos = () => {
    const r = el.getBoundingClientRect();
    box.style.left = Math.max(4, r.left - 4) + 'px';
    box.style.top = Math.max(28, r.top - 4) + 'px';
    box.style.width = Math.max(80, r.width + 8) + 'px';
    box.style.height = Math.max(28, r.height + 8) + 'px';
    // Keep badge visible if target is near top edge
    tag.style.top = r.top < 36 ? (Math.max(28, r.height + 8) + 4) + 'px' : '-26px';
  };

  syncPos();
  // Re-sync after a frame in case editor layout shifts, and follow any inner scroll container
  requestAnimationFrame(syncPos);
  setTimeout(syncPos, 150);
  window.addEventListener('scroll', syncPos, true);
  window.addEventListener('resize', syncPos);
  box._tbCleanup = () => {
    window.removeEventListener('scroll', syncPos, true);
    window.removeEventListener('resize', syncPos);
  };

  const finalRect = el.getBoundingClientRect();
  return {
    ok: true,
    rect: {
      left: Math.round(finalRect.left),
      top: Math.round(finalRect.top),
      width: Math.round(finalRect.width),
      height: Math.round(finalRect.height),
      vh: window.innerHeight
    }
  };
}
"""

JS_FOCUS_TARGET_END = r"""
({ targetId }) => {
  const el = document.querySelector(`[data-tb-auto-id="${targetId}"]`);
  if (!el) return false;
  el.scrollIntoView({ behavior: 'instant', block: 'center' });
  const editable = el.isContentEditable ? el : (el.closest('[contenteditable="true"]') || el.querySelector('[contenteditable="true"]') || el);
  editable.focus();
  const sel = window.getSelection();
  if (sel) {
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false); // move caret to exact end
    sel.removeAllRanges();
    sel.addRange(range);
  }
  return true;
}
"""


def find_target_across_frames(page, params: dict) -> tuple[Any, dict]:
    last_info = {"found": False, "reason": "未找到匹配元素"}
    for frame in page.frames:
        try:
            res = frame.evaluate(JS_LOCATE_TARGET, params)
            if isinstance(res, dict):
                if res.get("found"):
                    return frame, res
                if res.get("nameFound"):
                    last_info = res
        except Exception:
            continue
    return None, last_info


def wait_until_document_ready(page, user_name: str, wait_sec: int, editor_selector: str = "") -> bool:
    deadline = time.time() + max(5, wait_sec)
    logged_wait = False
    while time.time() < deadline:
        for frame in page.frames:
            try:
                has_name = frame.evaluate(
                    """({ userName, editorSelector }) => {
                        const root = (editorSelector && document.querySelector(editorSelector)) || document.body;
                        if (!root) return false;
                        return (root.innerText || '').toLowerCase().includes(String(userName || '').toLowerCase());
                    }""",
                    {"userName": user_name, "editorSelector": editor_selector},
                )
                if has_name:
                    return True
            except Exception:
                continue
        if not logged_wait:
            log(f"正在等待文档加载或登录完成（若浏览器停在登录页，请直接登录，最多等待 {wait_sec}s）...")
            logged_wait = True
        time.sleep(1.0)
    return False


def launch_browser_context(pw, preferred_browser: str, headless: bool = False, profile_dir_override: str = ""):
    target_profile = Path(profile_dir_override) if profile_dir_override else PROFILE_DIR
    target_profile.mkdir(parents=True, exist_ok=True)
    channel = detect_browser_channel(preferred_browser)
    log(f"正在启动本机浏览器（{channel}，持久化登录目录：{target_profile}）...")
    try:
        return pw.chromium.launch_persistent_context(
            user_data_dir=str(target_profile),
            channel=channel,
            headless=headless,
            no_viewport=True,
            args=[
                "--disable-blink-features=AutomationControlled",
                "--disable-session-crashed-bubble",
                "--no-first-run",
                "--no-default-browser-check",
            ],
        )
    except Exception as exc:
        msg = str(exc)
        if "ProcessSingleton" in msg or "Lock file" in msg or "already in use" in msg:
            die("检测到上一次打开的日报浏览器窗口仍在运行，请先关闭那个 Chrome/Edge 窗口后再重试。")
        raise


def wait_for_user_close(context, keep_open_sec: int) -> None:
    if keep_open_sec <= 0:
        return
    log(f"浏览器保持打开供核对（关闭浏览器窗口或点插件「中止」即可结束，最长保持 {keep_open_sec}s）...")
    deadline = time.time() + keep_open_sec
    while time.time() < deadline:
        try:
            if len(context.pages) == 0:
                return
        except Exception:
            return
        time.sleep(0.6)


def load_shared_draft_file() -> dict[str, Any] | None:
    if SHARED_DRAFT_PATH.is_file():
        try:
            data = json.loads(SHARED_DRAFT_PATH.read_text("utf-8"))
            return data if isinstance(data, dict) else None
        except Exception:
            return None
    return None


def handle_load_draft() -> dict:
    today = get_today_info()
    draft = load_shared_draft_file()
    return {
        **today,
        "sharedDraftPath": str(SHARED_DRAFT_PATH),
        "profileDir": str(PROFILE_DIR),
        "configPath": str(CONFIG_PATH),
        "savedConfig": load_saved_config(),
        "draft": draft,
    }


def handle_save_config(payload: dict) -> dict:
    saved = save_config(payload)
    return {"ok": True, "configPath": str(CONFIG_PATH), "savedConfig": saved}


def handle_login_session(payload: dict) -> dict:
    from playwright.sync_api import sync_playwright

    doc_url = str(payload.get("docUrl") or "").strip()
    if not doc_url:
        die("请先填写日报文档链接 URL")
    save_config(payload)
    browser = str(payload.get("browser") or "auto")
    wait_sec = int(payload.get("waitSec") or 300)

    with sync_playwright() as pw:
        ctx = launch_browser_context(pw, browser, headless=False)
        try:
            page = ctx.pages[0] if ctx.pages else ctx.new_page()
            page.goto(doc_url, wait_until="domcontentloaded", timeout=60000)
            log("请在弹出的浏览器中完成登录并打开文档，确认登录成功后直接关闭浏览器窗口即可保存登录态。")
            wait_for_user_close(ctx, wait_sec)
        finally:
            try:
                ctx.close()
            except Exception:
                pass
    return {"ok": True, "profileDir": str(PROFILE_DIR)}


def handle_inspect(payload: dict) -> dict:
    from playwright.sync_api import sync_playwright

    doc_url = str(payload.get("docUrl") or "").strip()
    user_name = str(payload.get("userName") or "").strip()
    editor_selector = str(payload.get("editorSelector") or "").strip()
    browser = str(payload.get("browser") or "auto")
    login_wait_sec = int(payload.get("loginWaitSec") or 120)
    headless = bool(payload.get("headless", False))

    if not doc_url:
        die("请先填写日报文档链接 URL")

    with sync_playwright() as pw:
        ctx = launch_browser_context(pw, browser, headless=headless)
        try:
            page = ctx.pages[0] if ctx.pages else ctx.new_page()
            page.goto(doc_url, wait_until="domcontentloaded", timeout=60000)
            if user_name:
                wait_until_document_ready(page, user_name, login_wait_sec, editor_selector)
            else:
                time.sleep(2.5)

            frames_info = []
            for idx, frame in enumerate(page.frames):
                try:
                    info = frame.evaluate(JS_INSPECT_DOM, {"userName": user_name, "editorSelector": editor_selector})
                    frames_info.append({"frameIndex": idx, **info})
                except Exception:
                    continue
            return {"ok": True, "frames": frames_info}
        finally:
            try:
                ctx.close()
            except Exception:
                pass


def handle_preview_or_fill(payload: dict, dry_run: bool) -> dict:
    from playwright.sync_api import sync_playwright

    doc_url = str(payload.get("docUrl") or "").strip()
    user_name = str(payload.get("userName") or "").strip()
    layout_mode = str(payload.get("layoutMode") or "auto")
    editor_selector = str(payload.get("editorSelector") or "").strip()
    custom_target_selector = str(payload.get("customTargetSelector") or "").strip()
    extra_aliases_map = payload.get("customDayAliases") or {}
    input_method = str(payload.get("inputMethod") or "insert_text")
    browser = str(payload.get("browser") or "auto")
    login_wait_sec = int(payload.get("loginWaitSec") or 120)
    after_fill = str(payload.get("afterFill") or ("keep_open" if dry_run else "auto_close"))
    raw_keep = payload.get("keepOpenSec")
    if raw_keep is not None:
        keep_open_sec = int(raw_keep)
    else:
        keep_open_sec = (120 if dry_run else 180) if after_fill == "keep_open" else 0
    headless = bool(payload.get("headless", False))
    profile_override = str(payload.get("profileDir") or "")
    tasks = payload.get("tasks") or []  # [{ dayKey, date, label, text }]

    if not doc_url:
        die("请先填写日报文档链接 URL")
    if not user_name and not custom_target_selector:
        die("请填写你在文档中的姓名（用于定位填写区域）")
    if not tasks:
        die("没有待定位或填写的日期内容")
    save_config(payload)

    results = []
    with sync_playwright() as pw:
        ctx = launch_browser_context(pw, browser, headless=headless, profile_dir_override=profile_override)
        try:
            page = ctx.pages[0] if ctx.pages else ctx.new_page()
            log(f"正在打开文档：{doc_url}")
            page.goto(doc_url, wait_until="domcontentloaded", timeout=60000)

            if user_name:
                ready = wait_until_document_ready(page, user_name, login_wait_sec, editor_selector)
                if not ready:
                    die(f"等待 {login_wait_sec} 秒后仍未在页面中找到姓名「{user_name}」，请确认已登录且姓名与文档一致。")
            else:
                time.sleep(2.0)

            time.sleep(0.8)  # let collaborative editor hydrate completely

            for task in tasks:
                dk = str(task.get("dayKey") or "mon")
                label = str(task.get("label") or dk)
                iso_date = str(task.get("date") or "")
                text = str(task.get("text") or "").strip()

                aliases = []
                custom_kw = str(extra_aliases_map.get(dk) or "").strip()
                if custom_kw:
                    aliases.extend([a.strip() for a in custom_kw.replace("，", ",").split(",") if a.strip()])
                aliases.extend(DAY_ALIASES.get(dk, [label]))
                aliases.extend(date_aliases_for(iso_date))

                frame, match_info = find_target_across_frames(
                    page,
                    {
                        "userName": user_name,
                        "weekdayAliases": aliases,
                        "layoutMode": layout_mode,
                        "editorSelector": editor_selector,
                        "customTargetSelector": custom_target_selector,
                        "peerStopRegex": "",
                    },
                )

                if not frame or not match_info.get("found"):
                    results.append({
                        "dayKey": dk,
                        "label": label,
                        "ok": False,
                        "reason": match_info.get("reason") or f"未定位到 {user_name} -> {label}",
                    })
                    log(f"⚠ {label} 定位失败：{match_info.get('reason')}")
                    continue

                target_id = match_info["targetId"]
                strategy = match_info.get("strategy", "")
                insert_mode = match_info.get("insertMode", "after_enter")

                if dry_run:
                    ov = frame.evaluate(
                        JS_SHOW_OVERLAY,
                        {
                            "targetId": target_id,
                            "overlayKey": dk,
                            "label": f"预览定位：{user_name} → {label} ({strategy})",
                            "color": "#10b981",
                        },
                    )
                    log(f"✓ 预览定位成功：{label}（策略：{strategy}，锚点：{match_info.get('matchedText')}，坐标：{ov.get('rect') if isinstance(ov, dict) else ov}）")
                    results.append({
                        "dayKey": dk,
                        "label": label,
                        "ok": True,
                        "dryRun": True,
                        "strategy": strategy,
                        "matchedText": match_info.get("matchedText"),
                        "overlayRect": ov.get("rect") if isinstance(ov, dict) else None,
                    })
                    continue

                if not text:
                    results.append({"dayKey": dk, "label": label, "ok": False, "reason": "内容为空，已跳过"})
                    continue

                # First scroll into view and perform a real Playwright click (required by ProseMirror / TipTap / BlockNote!)
                target_loc = frame.locator(f'[data-tb-auto-id="{target_id}"]').first
                try:
                    target_loc.scroll_into_view_if_needed(timeout=5000)
                    target_loc.click(timeout=5000)
                except Exception:
                    pass

                focused = frame.evaluate(JS_FOCUS_TARGET_END, {"targetId": target_id})
                if not focused:
                    results.append({"dayKey": dk, "label": label, "ok": False, "reason": "无法聚焦目标编辑区域"})
                    continue

                time.sleep(0.15)
                text = normalize_multiline_text(text)
                lines = [ln.strip() for ln in text.splitlines() if ln.strip()]

                if insert_mode == "after_enter":
                    page.keyboard.press("End")
                    page.keyboard.press("Enter")
                elif insert_mode == "inside_end":
                    # If table cell already has content, append on a new line
                    existing_len = frame.evaluate(
                        """({ targetId }) => {
                            const el = document.querySelector(`[data-tb-auto-id="${targetId}"]`);
                            return el ? (el.innerText || '').trim().length : 0;
                        }""",
                        {"targetId": target_id},
                    )
                    if existing_len > 0:
                        page.keyboard.press("End")
                        page.keyboard.press("Enter")

                if input_method == "type_keys":
                    for i, ln in enumerate(lines):
                        if i > 0:
                            page.keyboard.press("Enter")
                        page.keyboard.type(ln, delay=8)
                else:
                    # insert_text sends native IME commit events (fast, supports Chinese & rich-text editors)
                    for i, ln in enumerate(lines):
                        if i > 0:
                            page.keyboard.press("Enter")
                        page.keyboard.insert_text(ln)

                frame.evaluate(
                    JS_SHOW_OVERLAY,
                    {
                        "targetId": target_id,
                        "overlayKey": dk,
                        "label": f"已填入 {label}（等待自动保存）",
                        "color": "#10b981",
                    },
                )
                log(f"✓ 已成功填入 {label}（{len(lines)} 行，策略：{strategy}）")
                results.append({
                    "dayKey": dk,
                    "label": label,
                    "ok": True,
                    "linesWritten": len(lines),
                    "strategy": strategy,
                })
                time.sleep(0.4)

            if not dry_run:
                log("等待编辑器自动保存完成...")
                save_deadline = time.time() + 5.0
                time.sleep(1.8)
                while time.time() < save_deadline:
                    try:
                        saved_hint = page.evaluate(
                            "() => /保存成功|已保存|saved/i.test((document.body && document.body.innerText) || '')"
                        )
                        if saved_hint:
                            log("✓ 已检测到页面提示「保存成功」")
                            time.sleep(1.0)
                            break
                    except Exception:
                        break
                    time.sleep(0.5)

            if not headless and keep_open_sec > 0:
                wait_for_user_close(ctx, keep_open_sec)
            elif not dry_run:
                log("自动保存完成，正在关闭浏览器并结束任务...")

        finally:
            try:
                ctx.close()
            except Exception:
                pass

    return {"ok": any(r.get("ok") for r in results), "dryRun": dry_run, "results": results}


def extract_draft_text_for_day(draft: dict[str, Any] | None, dk: str, iso_date: str) -> str:
    if not isinstance(draft, dict):
        return ""
    # Priority 1: exact date match inside draft.byDate (written by range_report v1.2+)
    by_date = draft.get("byDate")
    if isinstance(by_date, dict) and iso_date and isinstance(by_date.get(iso_date), dict):
        entry = by_date[iso_date]
        summary = str(entry.get("summary") or "").strip()
        if summary:
            return summary
        items = [str(x).strip() for x in (entry.get("items") or []) if str(x).strip()]
        if items:
            return "\n".join(f"{i}. {t}" for i, t in enumerate(items, start=1))

    # Priority 2: draft.days[dk] (only when date matches or draft has no conflicting date)
    days_map = draft.get("days")
    if isinstance(days_map, dict) and isinstance(days_map.get(dk), dict):
        d_obj = days_map[dk]
        draft_date = str(d_obj.get("date") or "").strip()
        if not iso_date or not draft_date or draft_date == iso_date:
            summary = str(d_obj.get("summary") or "").strip()
            if summary:
                return summary
            items = [str(x).strip() for x in (d_obj.get("items") or []) if str(x).strip()]
            if items:
                return "\n".join(f"{i}. {t}" for i, t in enumerate(items, start=1))
    return ""


def resolve_mcp_fill_plan(payload: dict[str, Any]) -> dict[str, Any]:
    saved = load_saved_config()
    draft = load_shared_draft_file()

    def pick_str(key: str, default: str = "") -> str:
        raw = payload.get(key)
        if isinstance(raw, str) and raw.strip():
            return raw.strip()
        sv = saved.get(key)
        if isinstance(sv, str) and sv.strip():
            return sv.strip()
        return default

    doc_url = pick_str("docUrl")
    user_name = pick_str("userName")
    layout_mode = pick_str("layoutMode", "auto")
    browser = pick_str("browser", "auto")
    input_method = pick_str("inputMethod", "insert_text")
    after_fill = pick_str("afterFill", "auto_close")
    editor_selector = pick_str("editorSelector", "")
    custom_target_selector = pick_str("customTargetSelector", "")
    raw_wait = payload.get("loginWaitSec")
    if raw_wait is None:
        raw_wait = saved.get("loginWaitSec", 120)
    login_wait_sec = max(10, int(raw_wait or 120))

    dry_run = bool(payload.get("dryRun", False))
    preview_only = bool(payload.get("previewOnly", False))
    use_shared_draft = bool(payload.get("useSharedDraft", True))
    week_offset = int(payload.get("weekOffset") or 0)

    range_mode = str(payload.get("range") or "").strip().lower()
    single_date = parse_iso_date(payload.get("date"))
    start_date = parse_iso_date(payload.get("startDate"))
    end_date = parse_iso_date(payload.get("endDate"))
    raw_days = payload.get("days") if isinstance(payload.get("days"), list) else []

    if range_mode == "last_week" and week_offset == 0:
        week_offset = -1
    today_info = get_today_info(week_offset)
    day_dates: dict[str, str] = dict(today_info["dayDates"])
    today_date = dt.datetime.now().astimezone().date()

    # Build ordered list of target (dayKey, isoDate) slots
    target_slots: list[tuple[str, str]] = []
    range_label = ""

    if single_date is not None:
        wd = single_date.weekday()
        if wd >= 5:
            die(f"指定日期 {single_date.isoformat()} 为周末，在线周报通常只包含周一至周五，请指定工作日日期或传入 days。")
        dk = DAY_KEYS[wd]
        target_slots = [(dk, single_date.isoformat())]
        range_label = f"指定日期（{DAY_LABELS[dk]} {single_date.isoformat()}）"
    elif start_date is not None or end_date is not None:
        s_d = start_date or end_date
        e_d = end_date or start_date
        assert s_d is not None and e_d is not None
        if s_d > e_d:
            s_d, e_d = e_d, s_d
        if (e_d - s_d).days > 14:
            die("单次自动填写的日期范围不能超过 14 天，请缩小时间范围后重试。")
        cur_d = s_d
        seen_keys: set[str] = set()
        while cur_d <= e_d:
            wd = cur_d.weekday()
            if wd < 5:
                dk = DAY_KEYS[wd]
                if dk not in seen_keys:
                    seen_keys.add(dk)
                    target_slots.append((dk, cur_d.isoformat()))
            cur_d += dt.timedelta(days=1)
        range_label = f"自定义日期范围（{s_d.isoformat()} 至 {e_d.isoformat()}）"
    elif raw_days:
        seen_keys = set()
        for tok in raw_days:
            dk, explicit_iso = normalize_day_token(tok)
            if dk and dk not in seen_keys:
                seen_keys.add(dk)
                target_slots.append((dk, explicit_iso or day_dates.get(dk, "")))
        range_label = "指定工作日（" + "、".join(DAY_LABELS[k] for k, _ in target_slots) + "）"
    elif range_mode in ("week", "this_week", "last_week", "all"):
        target_slots = [(dk, day_dates[dk]) for dk in DAY_KEYS]
        prefix = "上周" if week_offset == -1 else ("本周" if week_offset == 0 else f"第 {week_offset:+d} 周")
        range_label = f"{prefix}全部工作日（{day_dates['mon']} 至 {day_dates['fri']}）"
    elif range_mode in ("yesterday", "昨天"):
        y = today_date - dt.timedelta(days=1)
        if y.weekday() >= 5:
            die(f"昨天（{y.isoformat()}）是周末，请指定工作日 date 或 range='week'。")
        dk = DAY_KEYS[y.weekday()]
        target_slots = [(dk, y.isoformat())]
        range_label = f"昨天（{DAY_LABELS[dk]} {y.isoformat()}）"
    else:
        # Default: today (if weekend, fall back to Friday of this week when content exists)
        if today_date.weekday() < 5:
            dk = DAY_KEYS[today_date.weekday()]
            target_slots = [(dk, today_date.isoformat())]
            range_label = f"今天（{DAY_LABELS[dk]} {today_date.isoformat()}）"
        else:
            dk = "fri"
            target_slots = [(dk, day_dates["fri"])]
            range_label = f"本周五（周末默认对应周五 {day_dates['fri']}）"

    if not target_slots:
        die("所选时间范围内没有有效的工作日（周一至周五），请检查 range / days / startDate / endDate 参数。")

    # Normalize explicit per-day content overrides
    raw_day_contents = payload.get("dayContents") if isinstance(payload.get("dayContents"), dict) else {}
    explicit_by_key: dict[str, str] = {}
    explicit_by_date: dict[str, str] = {}
    for k, v in raw_day_contents.items():
        txt = normalize_multiline_text(str(v or ""))
        if not txt:
            continue
        dk, iso = normalize_day_token(k)
        if iso:
            explicit_by_date[iso] = txt
        if dk:
            explicit_by_key[dk] = txt

    single_content = normalize_multiline_text(str(payload.get("content") or ""))

    tasks: list[dict[str, Any]] = []
    skipped_empty: list[str] = []
    for dk, iso_date in target_slots:
        text = explicit_by_date.get(iso_date) or explicit_by_key.get(dk) or ""
        if not text and single_content and len(target_slots) == 1:
            text = single_content
        if not text and use_shared_draft:
            text = normalize_multiline_text(extract_draft_text_for_day(draft, dk, iso_date))

        if not text and not dry_run:
            skipped_empty.append(f"{DAY_LABELS[dk]}({iso_date})")
            continue
        tasks.append(
            {
                "dayKey": dk,
                "label": DAY_LABELS[dk],
                "date": iso_date,
                "text": text,
                "charCount": len(text),
            }
        )

    if not doc_url:
        die("尚未配置日报文档链接 URL，请在调用参数中传入 docUrl，或先在 ToolBox「文档日报自动填写」插件界面填入并保存一次链接。")
    if not user_name and not custom_target_selector:
        die("尚未配置文档中的个人姓名，请在调用参数中传入 userName，或先在「文档日报自动填写」插件界面保存姓名。")
    if not tasks:
        if single_content and len(target_slots) > 1:
            die(
                f"当前选择了多天范围（{range_label}），但只传入了单段 content。"
                "多天填写请改用 dayContents（如 {\"mon\": \"...\", \"thu\": \"...\"}），或先将 range 改为 today / 单日。"
            )
        die(
            f"所选时间范围【{range_label}】暂无可填写的日报内容。"
            "请先传入 content / dayContents，或先调用「AI 周报采集分析」的 generate_range_report 工具生成对应时间范围的草稿。"
        )

    caller = ""
    mcp_meta = payload.get("__mcp")
    if isinstance(mcp_meta, dict) and mcp_meta.get("clientName"):
        caller = str(mcp_meta["clientName"])

    mode_desc = (
        "仅高亮定位预览（不写入）"
        if dry_run
        else ("输入后保持浏览器打开供核对" if after_fill == "keep_open" else "输入并等待自动保存后关闭浏览器")
    )
    day_summary_str = "、".join(f"{t['label']}({t['date']})" for t in tasks)
    detail_lines = [
        f"文档链接：{doc_url}",
        f"填写人姓名：{user_name or '（自定义选择器）'}",
        f"时间范围：{range_label}",
        f"待填写日期（共 {len(tasks)} 天）：{day_summary_str}",
        f"执行模式：{mode_desc}（布局：{layout_mode} / 浏览器：{browser}）",
    ]
    if skipped_empty:
        detail_lines.append(f"自动跳过无内容日期：{'、'.join(skipped_empty)}")
    detail_lines.append("")
    detail_lines.append("—— 即将写入的日报内容 ——")
    for t in tasks:
        snippet = t["text"]
        if len(snippet) > 480:
            snippet = snippet[:480] + f"\n...(共 {len(t['text'])} 字)"
        detail_lines.append(f"【{t['label']} {t['date']}】")
        detail_lines.append(snippet)
        detail_lines.append("")

    confirm_summary = {
        "title": "确认执行：文档日报自动填写",
        "message": f"{'「' + caller + '」' if caller else 'AI '}请求向在线周报文档自动填写内容，请核对以下参数：",
        "detail": "\n".join(detail_lines).strip(),
        "confirmLabel": "确认并开始填写",
        "cancelLabel": "取消",
    }

    return {
        "docUrl": doc_url,
        "userName": user_name,
        "layoutMode": layout_mode,
        "browser": browser,
        "inputMethod": input_method,
        "afterFill": after_fill,
        "loginWaitSec": login_wait_sec,
        "editorSelector": editor_selector,
        "customTargetSelector": custom_target_selector,
        "dryRun": dry_run,
        "previewOnly": preview_only,
        "rangeLabel": range_label,
        "tasks": tasks,
        "skippedEmptyDays": skipped_empty,
        "confirmSummary": confirm_summary,
    }


def handle_mcp_fill(payload: dict[str, Any]) -> dict[str, Any]:
    plan = resolve_mcp_fill_plan(payload)
    public_plan = {
        "docUrl": plan["docUrl"],
        "userName": plan["userName"],
        "rangeLabel": plan["rangeLabel"],
        "layoutMode": plan["layoutMode"],
        "browser": plan["browser"],
        "inputMethod": plan["inputMethod"],
        "afterFill": plan["afterFill"],
        "dryRun": plan["dryRun"],
        "tasks": plan["tasks"],
        "skippedEmptyDays": plan["skippedEmptyDays"],
    }

    if payload.get("__mcpConfirmPreview"):
        return {
            "ok": True,
            "confirmPreview": True,
            "plan": public_plan,
            "__mcpConfirmSummary": plan["confirmSummary"],
        }

    if plan["previewOnly"]:
        return {
            "ok": True,
            "previewOnly": True,
            "message": "参数解析与校验通过（尚未打开浏览器，也未修改文档）。请向用户展示 plan 内容供核对，确认后再以 previewOnly=false 调用执行填写。",
            "plan": public_plan,
        }

    exec_payload = {
        "docUrl": plan["docUrl"],
        "userName": plan["userName"],
        "layoutMode": plan["layoutMode"],
        "browser": plan["browser"],
        "inputMethod": plan["inputMethod"],
        "afterFill": plan["afterFill"],
        "loginWaitSec": plan["loginWaitSec"],
        "editorSelector": plan["editorSelector"],
        "customTargetSelector": plan["customTargetSelector"],
        "tasks": plan["tasks"],
        "headless": bool(payload.get("headless", False)),
        "keepOpenSec": payload.get("keepOpenSec"),
        "profileDir": payload.get("profileDir") or "",
        "customDayAliases": payload.get("customDayAliases") or {},
    }
    res = handle_preview_or_fill(exec_payload, dry_run=plan["dryRun"])
    return {
        **res,
        "rangeLabel": plan["rangeLabel"],
        "docUrl": plan["docUrl"],
        "userName": plan["userName"],
        "skippedEmptyDays": plan["skippedEmptyDays"],
    }


def main() -> None:
    raw = sys.stdin.read() or "{}"
    payload = json.loads(raw)
    action = str(payload.get("action") or "load_draft")

    if action == "load_draft":
        result = handle_load_draft()
    elif action == "save_config":
        result = handle_save_config(payload)
    elif action == "login":
        result = handle_login_session(payload)
    elif action == "inspect":
        result = handle_inspect(payload)
    elif action == "preview":
        result = handle_preview_or_fill(payload, dry_run=True)
    elif action == "fill":
        result = handle_preview_or_fill(payload, dry_run=False)
    elif action == "mcp_fill":
        result = handle_mcp_fill(payload)
    else:
        die(f"未知操作：{action}")

    print("__TOOLBOX_RESULT__:" + json.dumps(result, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as exc:
        die(f"执行失败：{type(exc).__name__}: {exc}")
