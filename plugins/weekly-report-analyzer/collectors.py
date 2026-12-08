"""Local AI chat history & Git commit collectors for ToolBox Weekly Report Analyzer."""

from __future__ import annotations

import datetime as dt
import io
import json
import os
import re
import sqlite3
import subprocess
from pathlib import Path
from typing import Any

DAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
DAY_LABELS = {
    "mon": "周一",
    "tue": "周二",
    "wed": "周三",
    "thu": "周四",
    "fri": "周五",
    "sat": "周六",
    "sun": "周日",
}

NOISE_BLOCK_RE = re.compile(
    r"<(?:CONTEXT_SUMMARY|SYSTEM_MESSAGE|ADDITIONAL_METADATA|environment_context|permissions instructions|INSTRUCTIONS)[^>]*>[\s\S]*?</(?:CONTEXT_SUMMARY|SYSTEM_MESSAGE|ADDITIONAL_METADATA|environment_context|permissions instructions|INSTRUCTIONS)>",
    re.IGNORECASE,
)


def get_week_bounds(week_offset: int = 0) -> tuple[dt.datetime, dt.datetime, dict[str, str]]:
    """Return local timezone-aware Monday 00:00 and Sunday 23:59:59 for current week + offset."""
    local_tz = dt.datetime.now().astimezone().tzinfo
    today = dt.datetime.now(local_tz).date()
    monday = today - dt.timedelta(days=today.weekday()) + dt.timedelta(days=week_offset * 7)
    start_dt = dt.datetime.combine(monday, dt.time.min, tzinfo=local_tz)
    end_dt = dt.datetime.combine(monday + dt.timedelta(days=6), dt.time.max, tzinfo=local_tz)
    day_dates = {
        DAY_KEYS[i]: (monday + dt.timedelta(days=i)).isoformat()
        for i in range(7)
    }
    return start_dt, end_dt, day_dates


def parse_timestamp(val: Any) -> dt.datetime | None:
    if val is None:
        return None
    local_tz = dt.datetime.now().astimezone().tzinfo
    try:
        if isinstance(val, (int, float)):
            ts = float(val)
            if ts > 1e12:
                ts = ts / 1000.0
            if ts < 1e9:
                return None
            return dt.datetime.fromtimestamp(ts, tz=dt.timezone.utc).astimezone(local_tz)
        if isinstance(val, str):
            s = val.strip()
            if not s:
                return None
            if s.isdigit():
                return parse_timestamp(int(s))
            if s.endswith("Z"):
                s = s[:-1] + "+00:00"
            parsed = dt.datetime.fromisoformat(s)
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=local_tz)
            return parsed.astimezone(local_tz)
    except Exception:
        return None
    return None


def extract_text_content(content: Any) -> str:
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict):
                t = item.get("type")
                if t in ("text", "input_text", "output_text", None):
                    txt = item.get("text") or item.get("content") or ""
                    if isinstance(txt, str):
                        parts.append(txt)
        return "\n".join(p for p in parts if p)
    if isinstance(content, dict):
        return extract_text_content(content.get("content") or content.get("text") or content.get("message"))
    return ""


def clean_snippet(raw: str, max_len: int = 360) -> str:
    if not raw:
        return ""
    s = NOISE_BLOCK_RE.sub(" ", raw)
    # Strip <USER_REQUEST> wrapper tags while keeping inner user text
    s = re.sub(r"</?USER_REQUEST>", "", s, flags=re.IGNORECASE)
    # Remove giant fenced code blocks to save LLM tokens
    s = re.sub(r"```[\s\S]*?```", " [代码块] ", s)
    s = re.sub(r"\s+", " ", s).strip()
    if len(s) > max_len:
        s = s[:max_len] + "…"
    return s


def is_in_range(ts: dt.datetime | None, start_dt: dt.datetime, end_dt: dt.datetime) -> bool:
    return ts is not None and start_dt <= ts <= end_dt


def default_source_paths() -> dict[str, dict[str, Any]]:
    home = Path.home()
    appdata = Path(os.environ.get("APPDATA", ""))
    defs = {
        "antigravity": {
            "id": "antigravity",
            "name": "Antigravity",
            "desc": "本地 ~/.gemini/antigravity/brain 对话日志",
            "path": str(home / ".gemini" / "antigravity" / "brain"),
        },
        "codex": {
            "id": "codex",
            "name": "Codex",
            "desc": "本地 ~/.codex/sessions 会话记录",
            "path": str(home / ".codex" / "sessions"),
        },
        "claude_code": {
            "id": "claude_code",
            "name": "Claude Code",
            "desc": "本地 ~/.claude/projects 会话记录",
            "path": str(home / ".claude" / "projects"),
        },
        "deepseek_harness": {
            "id": "deepseek_harness",
            "name": "DeepSeek Harness",
            "desc": "本地 ~/.dsh/sessions (.jsonl.zstd)",
            "path": str(home / ".dsh" / "sessions"),
        },
        "workbuddy": {
            "id": "workbuddy",
            "name": "WorkBuddy",
            "desc": "本地 ~/.workbuddy/projects 会话记录",
            "path": str(home / ".workbuddy" / "projects"),
        },
        "cursor": {
            "id": "cursor",
            "name": "Cursor",
            "desc": "AppData/Cursor workspaceStorage SQLite",
            "path": str(appdata / "Cursor" / "User" / "workspaceStorage"),
        },
        "vscode": {
            "id": "vscode",
            "name": "VS Code Copilot Chat",
            "desc": "AppData/Code workspaceStorage chatSessions",
            "path": str(appdata / "Code" / "User" / "workspaceStorage"),
        },
        "kimi_code": {
            "id": "kimi_code",
            "name": "Kimi Code",
            "desc": "本地 ~/.kimi-code/sessions 会话记录",
            "path": str(home / ".kimi-code" / "sessions"),
        },
    }
    for info in defs.values():
        p = Path(info["path"])
        info["detected"] = p.exists() and any(True for _ in p.iterdir()) if p.is_dir() else p.exists()
    return defs


def make_entry(
    source_id: str,
    source_name: str,
    ts: dt.datetime,
    project: str,
    user_texts: list[str],
    assistant_summary: str = "",
    session_id: str = "",
) -> dict[str, Any]:
    day_key = DAY_KEYS[ts.weekday()]
    # Keep concise list of unique user intents for this session-day
    deduped: list[str] = []
    seen = set()
    for t in user_texts:
        c = clean_snippet(t, 260)
        if not c or len(c) < 2:
            continue
        if c not in seen:
            seen.add(c)
            deduped.append(c)
    if not deduped and not assistant_summary:
        return {}
    return {
        "id": f"{source_id}:{session_id or ts.isoformat()}:{day_key}",
        "sourceId": source_id,
        "sourceName": source_name,
        "dayKey": day_key,
        "dayLabel": DAY_LABELS[day_key],
        "date": ts.date().isoformat(),
        "time": ts.strftime("%H:%M"),
        "project": project or "",
        "messageCount": len(deduped),
        "userMessages": deduped[:25],
        "assistantSummary": clean_snippet(assistant_summary, 300),
    }


def file_mtime_in_or_after(path: Path, start_dt: dt.datetime) -> bool:
    try:
        # Allow 12h slack for timezone differences
        return path.stat().st_mtime >= (start_dt.timestamp() - 43200)
    except Exception:
        return False


def collect_antigravity(base_dir: Path, start_dt: dt.datetime, end_dt: dt.datetime) -> list[dict[str, Any]]:
    if not base_dir.is_dir():
        return []
    entries: list[dict[str, Any]] = []
    for tf in base_dir.rglob("transcript.jsonl"):
        if not file_mtime_in_or_after(tf, start_dt):
            continue
        conv_id = tf.parents[2].name if len(tf.parents) >= 3 else tf.stem
        by_day: dict[str, dict[str, Any]] = {}
        try:
            with open(tf, "r", encoding="utf-8", errors="replace") as fh:
                for line in fh:
                    if not line.strip():
                        continue
                    try:
                        obj = json.loads(line)
                    except Exception:
                        continue
                    step_type = obj.get("type")
                    if step_type not in ("USER_INPUT", "PLANNER_RESPONSE"):
                        continue
                    ts = parse_timestamp(obj.get("created_at"))
                    if not is_in_range(ts, start_dt, end_dt):
                        continue
                    assert ts is not None
                    dk = DAY_KEYS[ts.weekday()]
                    bucket = by_day.setdefault(dk, {"ts": ts, "users": [], "last_ai": ""})
                    txt = extract_text_content(obj.get("content"))
                    if step_type == "USER_INPUT":
                        if txt.strip():
                            bucket["users"].append(txt)
                    elif step_type == "PLANNER_RESPONSE":
                        if txt.strip():
                            bucket["last_ai"] = txt
        except Exception:
            continue

        for dk, b in by_day.items():
            e = make_entry("antigravity", "Antigravity", b["ts"], "", b["users"], b["last_ai"], conv_id)
            if e:
                entries.append(e)
    return entries


def collect_codex(base_dir: Path, start_dt: dt.datetime, end_dt: dt.datetime) -> list[dict[str, Any]]:
    if not base_dir.is_dir():
        return []
    entries: list[dict[str, Any]] = []
    for jf in base_dir.rglob("*.jsonl"):
        if not file_mtime_in_or_after(jf, start_dt):
            continue
        project = ""
        by_day: dict[str, dict[str, Any]] = {}
        try:
            with open(jf, "r", encoding="utf-8", errors="replace") as fh:
                for line in fh:
                    if not line.strip():
                        continue
                    try:
                        obj = json.loads(line)
                    except Exception:
                        continue
                    t = obj.get("type")
                    payload = obj.get("payload") or {}
                    if not isinstance(payload, dict):
                        continue
                    if t == "turn_context" and payload.get("cwd"):
                        project = Path(str(payload["cwd"])).name
                        continue
                    if t == "response_item" and payload.get("type") == "message":
                        role = payload.get("role")
                        if role not in ("user", "assistant"):
                            continue
                        ts = parse_timestamp(obj.get("timestamp"))
                        if not is_in_range(ts, start_dt, end_dt):
                            continue
                        assert ts is not None
                        txt = extract_text_content(payload.get("content"))
                        if not txt.strip():
                            continue
                        # Skip Codex system/agents instruction injections
                        if role == "user" and ("# AGENTS.md instructions" in txt or "<environment_context>" in txt[:120]):
                            continue
                        dk = DAY_KEYS[ts.weekday()]
                        bucket = by_day.setdefault(dk, {"ts": ts, "users": [], "last_ai": ""})
                        if role == "user":
                            bucket["users"].append(txt)
                        else:
                            bucket["last_ai"] = txt
        except Exception:
            continue

        for dk, b in by_day.items():
            e = make_entry("codex", "Codex", b["ts"], project, b["users"], b["last_ai"], jf.stem[:24])
            if e:
                entries.append(e)
    return entries


def collect_claude_code(base_dir: Path, start_dt: dt.datetime, end_dt: dt.datetime) -> list[dict[str, Any]]:
    if not base_dir.is_dir():
        return []
    entries: list[dict[str, Any]] = []
    for jf in base_dir.rglob("*.jsonl"):
        if not file_mtime_in_or_after(jf, start_dt):
            continue
        project = ""
        by_day: dict[str, dict[str, Any]] = {}
        try:
            with open(jf, "r", encoding="utf-8", errors="replace") as fh:
                for line in fh:
                    if not line.strip():
                        continue
                    try:
                        obj = json.loads(line)
                    except Exception:
                        continue
                    if obj.get("cwd") and not project:
                        project = Path(str(obj["cwd"])).name
                    t = obj.get("type")
                    if t not in ("user", "assistant"):
                        continue
                    if obj.get("isSidechain"):
                        continue
                    ts = parse_timestamp(obj.get("timestamp"))
                    if not is_in_range(ts, start_dt, end_dt):
                        continue
                    assert ts is not None
                    msg = obj.get("message") or {}
                    txt = extract_text_content(msg.get("content") if isinstance(msg, dict) else msg)
                    if not txt.strip():
                        continue
                    dk = DAY_KEYS[ts.weekday()]
                    bucket = by_day.setdefault(dk, {"ts": ts, "users": [], "last_ai": ""})
                    if t == "user":
                        bucket["users"].append(txt)
                    else:
                        bucket["last_ai"] = txt
        except Exception:
            continue

        for dk, b in by_day.items():
            e = make_entry("claude_code", "Claude Code", b["ts"], project, b["users"], b["last_ai"], jf.stem[:24])
            if e:
                entries.append(e)
    return entries


def collect_deepseek_harness(base_dir: Path, start_dt: dt.datetime, end_dt: dt.datetime) -> list[dict[str, Any]]:
    if not base_dir.is_dir():
        return []
    try:
        import zstandard
    except ImportError:
        return []

    entries: list[dict[str, Any]] = []
    dctx = zstandard.ZstdDecompressor()

    for zf in base_dir.rglob("*.jsonl.zstd"):
        if not file_mtime_in_or_after(zf, start_dt):
            continue
        project = ""
        title = ""
        by_day: dict[str, dict[str, Any]] = {}
        try:
            with open(zf, "rb") as fh:
                with dctx.stream_reader(fh) as reader:
                    for line in io.TextIOWrapper(reader, encoding="utf-8", errors="replace"):
                        if not line.strip():
                            continue
                        try:
                            obj = json.loads(line)
                        except Exception:
                            continue
                        t = obj.get("type")
                        if t == "session":
                            if obj.get("cwd"):
                                project = Path(str(obj["cwd"])).name
                            continue
                        if t == "session/title":
                            data = obj.get("data") or {}
                            if isinstance(data, dict) and data.get("title"):
                                title = str(data["title"])
                            continue
                        if t not in ("user/message", "assistant/message"):
                            continue
                        ts = parse_timestamp(obj.get("time"))
                        if not is_in_range(ts, start_dt, end_dt):
                            continue
                        assert ts is not None
                        data = obj.get("data") or {}
                        if not isinstance(data, dict):
                            continue
                        if t == "user/message":
                            txt = extract_text_content(data.get("content"))
                            if not txt.strip():
                                continue
                            dk = DAY_KEYS[ts.weekday()]
                            bucket = by_day.setdefault(dk, {"ts": ts, "users": [], "last_ai": ""})
                            bucket["users"].append(txt)
                        else:
                            msg = data.get("message")
                            txt = extract_text_content(msg)
                            if txt.strip():
                                dk = DAY_KEYS[ts.weekday()]
                                bucket = by_day.setdefault(dk, {"ts": ts, "users": [], "last_ai": ""})
                                bucket["last_ai"] = txt
        except Exception:
            continue

        proj_label = title or project
        for dk, b in by_day.items():
            e = make_entry("deepseek_harness", "DeepSeek Harness", b["ts"], proj_label, b["users"], b["last_ai"], zf.parent.name[:24])
            if e:
                entries.append(e)
    return entries


def collect_workbuddy(base_dir: Path, start_dt: dt.datetime, end_dt: dt.datetime) -> list[dict[str, Any]]:
    if not base_dir.is_dir():
        return []
    entries: list[dict[str, Any]] = []
    for jf in base_dir.rglob("*.jsonl"):
        if not file_mtime_in_or_after(jf, start_dt):
            continue
        project = ""
        title = ""
        by_day: dict[str, dict[str, Any]] = {}
        try:
            with open(jf, "r", encoding="utf-8", errors="replace") as fh:
                for line in fh:
                    if not line.strip():
                        continue
                    try:
                        obj = json.loads(line)
                    except Exception:
                        continue
                    t = obj.get("type")
                    if t == "ai-title" and obj.get("aiTitle"):
                        title = str(obj["aiTitle"])
                    if obj.get("cwd") and not project:
                        project = Path(str(obj["cwd"])).name
                    if t != "message":
                        continue
                    role = obj.get("role")
                    if role not in ("user", "assistant"):
                        continue
                    ts = parse_timestamp(obj.get("timestamp"))
                    if not is_in_range(ts, start_dt, end_dt):
                        continue
                    assert ts is not None
                    txt = extract_text_content(obj.get("content"))
                    if not txt.strip():
                        continue
                    dk = DAY_KEYS[ts.weekday()]
                    bucket = by_day.setdefault(dk, {"ts": ts, "users": [], "last_ai": ""})
                    if role == "user":
                        bucket["users"].append(txt)
                    else:
                        bucket["last_ai"] = txt
        except Exception:
            continue

        proj_label = title or project
        for dk, b in by_day.items():
            e = make_entry("workbuddy", "WorkBuddy", b["ts"], proj_label, b["users"], b["last_ai"], jf.stem[:24])
            if e:
                entries.append(e)
    return entries


def collect_cursor(base_dir: Path, start_dt: dt.datetime, end_dt: dt.datetime) -> list[dict[str, Any]]:
    if not base_dir.is_dir():
        return []
    entries: list[dict[str, Any]] = []
    for db in base_dir.rglob("state.vscdb"):
        if not file_mtime_in_or_after(db, start_dt):
            continue
        project = ""
        ws_json = db.parent / "workspace.json"
        if ws_json.is_file():
            try:
                ws_obj = json.loads(ws_json.read_text("utf-8", errors="replace"))
                folder = str(ws_obj.get("folder") or "")
                if folder:
                    project = Path(folder.replace("file:///", "")).name
            except Exception:
                pass
        by_day: dict[str, dict[str, Any]] = {}
        try:
            con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
            row = con.execute("SELECT value FROM ItemTable WHERE key='aiService.generations'").fetchone()
            if row and row[0]:
                gens = json.loads(row[0])
                if isinstance(gens, list):
                    for g in gens:
                        if not isinstance(g, dict):
                            continue
                        ts = parse_timestamp(g.get("unixMs"))
                        if not is_in_range(ts, start_dt, end_dt):
                            continue
                        assert ts is not None
                        txt = str(g.get("textDescription") or "").strip()
                        if not txt:
                            continue
                        dk = DAY_KEYS[ts.weekday()]
                        bucket = by_day.setdefault(dk, {"ts": ts, "users": [], "last_ai": ""})
                        bucket["users"].append(txt)
            con.close()
        except Exception:
            continue

        for dk, b in by_day.items():
            e = make_entry("cursor", "Cursor", b["ts"], project, b["users"], "", db.parent.name[:16])
            if e:
                entries.append(e)
    return entries


def collect_vscode(base_dir: Path, start_dt: dt.datetime, end_dt: dt.datetime) -> list[dict[str, Any]]:
    if not base_dir.is_dir():
        return []
    entries: list[dict[str, Any]] = []
    for jf in base_dir.rglob("chatSessions/*.json"):
        if not file_mtime_in_or_after(jf, start_dt):
            continue
        project = ""
        ws_json = jf.parents[1] / "workspace.json"
        if ws_json.is_file():
            try:
                ws_obj = json.loads(ws_json.read_text("utf-8", errors="replace"))
                folder = str(ws_obj.get("folder") or "")
                if folder:
                    project = Path(folder.replace("file:///", "")).name
            except Exception:
                pass
        by_day: dict[str, dict[str, Any]] = {}
        try:
            obj = json.loads(jf.read_text("utf-8", errors="replace"))
            reqs = obj.get("requests") if isinstance(obj, dict) else []
            default_ts = parse_timestamp(obj.get("creationDate")) if isinstance(obj, dict) else None
            for req in reqs or []:
                if not isinstance(req, dict):
                    continue
                ts = parse_timestamp(req.get("timestamp")) or default_ts
                if not is_in_range(ts, start_dt, end_dt):
                    continue
                assert ts is not None
                msg = req.get("message") or {}
                txt = msg.get("text") if isinstance(msg, dict) else str(msg)
                if not txt or not str(txt).strip():
                    continue
                dk = DAY_KEYS[ts.weekday()]
                bucket = by_day.setdefault(dk, {"ts": ts, "users": [], "last_ai": ""})
                bucket["users"].append(str(txt))
        except Exception:
            continue

        for dk, b in by_day.items():
            e = make_entry("vscode", "VS Code Copilot", b["ts"], project, b["users"], "", jf.stem[:16])
            if e:
                entries.append(e)
    return entries


def collect_kimi_code(base_dir: Path, start_dt: dt.datetime, end_dt: dt.datetime) -> list[dict[str, Any]]:
    if not base_dir.is_dir():
        return []
    entries: list[dict[str, Any]] = []
    for jf in base_dir.rglob("*.jsonl"):
        if not file_mtime_in_or_after(jf, start_dt):
            continue
        by_day: dict[str, dict[str, Any]] = {}
        try:
            with open(jf, "r", encoding="utf-8", errors="replace") as fh:
                for line in fh:
                    if not line.strip():
                        continue
                    try:
                        obj = json.loads(line)
                    except Exception:
                        continue
                    role = obj.get("role")
                    t = str(obj.get("type") or "")
                    if role not in ("user", "assistant") and "user" not in t and "assistant" not in t:
                        continue
                    ts = parse_timestamp(obj.get("time") or obj.get("timestamp") or obj.get("created_at"))
                    if not is_in_range(ts, start_dt, end_dt):
                        continue
                    assert ts is not None
                    txt = extract_text_content(obj.get("content") or obj.get("message") or obj.get("text"))
                    if not txt.strip():
                        continue
                    dk = DAY_KEYS[ts.weekday()]
                    bucket = by_day.setdefault(dk, {"ts": ts, "users": [], "last_ai": ""})
                    if role == "user" or "user" in t:
                        bucket["users"].append(txt)
                    else:
                        bucket["last_ai"] = txt
        except Exception:
            continue

        for dk, b in by_day.items():
            e = make_entry("kimi_code", "Kimi Code", b["ts"], "", b["users"], b["last_ai"], jf.stem[:16])
            if e:
                entries.append(e)
    return entries


def collect_git_repos(repo_dirs: list[str], start_dt: dt.datetime, end_dt: dt.datetime) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    since = start_dt.strftime("%Y-%m-%d 00:00:00")
    until = end_dt.strftime("%Y-%m-%d 23:59:59")
    for raw_dir in repo_dirs:
        p = Path(str(raw_dir).strip())
        if not p.is_dir():
            continue
        try:
            proc = subprocess.run(
                [
                    "git",
                    "-C",
                    str(p),
                    "log",
                    f"--since={since}",
                    f"--until={until}",
                    "--pretty=format:%aI\t%s",
                    "-n",
                    "100",
                ],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=10,
            )
            if proc.returncode != 0 or not proc.stdout.strip():
                continue
            by_day: dict[str, dict[str, Any]] = {}
            for line in proc.stdout.splitlines():
                parts = line.split("\t", 1)
                if len(parts) != 2:
                    continue
                ts = parse_timestamp(parts[0])
                if not is_in_range(ts, start_dt, end_dt):
                    continue
                assert ts is not None
                dk = DAY_KEYS[ts.weekday()]
                bucket = by_day.setdefault(dk, {"ts": ts, "users": []})
                bucket["users"].append(f"[Git Commit] {parts[1].strip()}")
            for dk, b in by_day.items():
                e = make_entry("git_repos", "Git 提交", b["ts"], p.name, b["users"], "", p.name)
                if e:
                    entries.append(e)
        except Exception:
            continue
    return entries


COLLECTOR_FNS = {
    "antigravity": collect_antigravity,
    "codex": collect_codex,
    "claude_code": collect_claude_code,
    "deepseek_harness": collect_deepseek_harness,
    "workbuddy": collect_workbuddy,
    "cursor": collect_cursor,
    "vscode": collect_vscode,
    "kimi_code": collect_kimi_code,
}


def scan_selected_sources(
    selected_ids: list[str],
    week_offset: int = 0,
    custom_paths: dict[str, str] | None = None,
    git_repos: list[str] | None = None,
) -> dict[str, Any]:
    start_dt, end_dt, day_dates = get_week_bounds(week_offset)
    defaults = default_source_paths()
    custom_paths = custom_paths or {}

    all_entries: list[dict[str, Any]] = []
    source_stats: dict[str, int] = {}

    for sid in selected_ids:
        if sid == "git_repos":
            items = collect_git_repos(git_repos or [], start_dt, end_dt)
            source_stats[sid] = len(items)
            all_entries.extend(items)
            continue
        fn = COLLECTOR_FNS.get(sid)
        if not fn:
            continue
        raw_path = custom_paths.get(sid) or (defaults.get(sid) or {}).get("path", "")
        if not raw_path:
            source_stats[sid] = 0
            continue
        items = fn(Path(raw_path), start_dt, end_dt)
        source_stats[sid] = len(items)
        all_entries.extend(items)

    all_entries.sort(key=lambda x: (x["date"], x["time"], x["sourceId"]))
    return {
        "weekStart": day_dates["mon"],
        "weekEnd": day_dates["fri"],
        "dayDates": day_dates,
        "entries": all_entries,
        "sourceStats": source_stats,
        "totalEntries": len(all_entries),
    }
