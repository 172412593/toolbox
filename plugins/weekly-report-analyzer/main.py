# /// script
# requires-python = ">=3.11"
# dependencies = [
#   "zstandard>=0.23.0",
# ]
# ///

import datetime as dt
import json
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

# Allow sibling imports from plugin directory
sys.path.insert(0, str(Path(__file__).resolve().parent))

from collectors import (  # noqa: E402
    DAY_KEYS,
    DAY_LABELS,
    default_source_paths,
    get_week_bounds,
    parse_iso_date,
    resolve_date_range,
    scan_selected_sources,
)

for _s in (sys.stdin, sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

SHARED_DRAFT_PATH = Path(tempfile.gettempdir()) / "toolbox-weekly-report-latest.json"
CONFIG_PATH = Path(os.environ.get("APPDATA") or Path.home()) / "tool-box" / "weekly-analyzer-config.json"


def load_saved_config() -> dict:
    if not CONFIG_PATH.is_file():
        return {}
    try:
        data = json.loads(CONFIG_PATH.read_text("utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def save_config(patch: dict) -> dict:
    cur = load_saved_config()
    for key in ("selectedSources", "gitRepos", "useGit", "workContext"):
        if key in patch and patch[key] is not None:
            cur[key] = patch[key]
    try:
        CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
        CONFIG_PATH.write_text(json.dumps(cur, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass
    return cur


def die(msg: str) -> None:
    sys.stderr.write(str(msg).rstrip() + "\n")
    sys.stderr.flush()
    sys.exit(1)


def log(msg: str) -> None:
    print(msg, flush=True)


def load_shared_draft() -> dict | None:
    if not SHARED_DRAFT_PATH.is_file():
        return None
    try:
        return json.loads(SHARED_DRAFT_PATH.read_text("utf-8"))
    except Exception:
        return None


def save_shared_draft(draft: dict) -> str:
    draft["schema"] = "toolbox-weekly-report-v1"
    draft["updatedAt"] = dt.datetime.now().astimezone().isoformat()
    SHARED_DRAFT_PATH.write_text(json.dumps(draft, ensure_ascii=False, indent=2), encoding="utf-8")
    return str(SHARED_DRAFT_PATH)


def extract_json_from_llm(raw_text: str) -> dict:
    s = raw_text.strip()
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", s, re.IGNORECASE)
    if fence:
        s = fence.group(1).strip()
    start = s.find("{")
    end = s.rfind("}")
    if start != -1 and end > start:
        s = s[start : end + 1]
    return json.loads(s)


def call_llm_unified(
    provider: str,
    base_url: str,
    api_key: str,
    model: str,
    messages: list[dict],
    temperature: float = 0.2,
    extra_headers: dict | None = None,
    reasoning_effort: str = "",
) -> str:
    clean_base = base_url.strip().rstrip("/")
    if not clean_base:
        die("请先配置 AI 接口 Base URL（可在 ToolBox「设置 → AI 配置」中全局添加）")

    prov = (provider or "openai-compatible").strip().lower()
    effort = (reasoning_effort or "").strip().lower()
    if prov == "anthropic":
        endpoint = (
            clean_base
            if clean_base.endswith("/v1/messages")
            else f"{clean_base}/messages" if clean_base.endswith("/v1") else f"{clean_base}/v1/messages"
        )
        system_text = "\n\n".join(m["content"] for m in messages if m.get("role") == "system")
        chat_msgs = [{"role": m["role"], "content": m["content"]} for m in messages if m.get("role") != "system"]
        body = {
            "model": model.strip(),
            "max_tokens": 4096,
            "temperature": temperature,
            "messages": chat_msgs,
        }
        if effort and effort != "none":
            budget_map = {"minimal": 1024, "low": 2048, "medium": 4096, "high": 8192, "xhigh": 12288}
            budget = budget_map.get(effort, 2048)
            body["thinking"] = {"type": "enabled", "budget_tokens": budget}
            body["max_tokens"] = max(int(body["max_tokens"]), budget + 2048)
            body.pop("temperature", None)
        if system_text:
            body["system"] = system_text
        headers = {
            "Content-Type": "application/json",
            "anthropic-version": "2023-06-01",
            "User-Agent": "ToolBox-Weekly-Report/1.2",
            **(extra_headers or {}),
        }
        if api_key.strip():
            headers["x-api-key"] = api_key.strip()
    elif prov == "gemini":
        ver_base = clean_base if re.search(r"/v\d+(?:beta)?$", clean_base, re.I) else f"{clean_base}/v1beta"
        model_path = model.strip() if model.strip().startswith("models/") else f"models/{model.strip()}"
        endpoint = f"{ver_base}/{model_path}:generateContent"
        system_text = "\n\n".join(m["content"] for m in messages if m.get("role") == "system")
        contents = [
            {"role": "model" if m.get("role") == "assistant" else "user", "parts": [{"text": m["content"]}]}
            for m in messages
            if m.get("role") != "system"
        ]
        gen_cfg: dict = {"temperature": temperature}
        if effort:
            gem_budget = {"none": 0, "minimal": 512, "low": 1024, "medium": 4096, "high": 8192, "xhigh": 16384}
            if effort in gem_budget:
                gen_cfg["thinkingConfig"] = {"thinkingBudget": gem_budget[effort]}
        body = {"contents": contents, "generationConfig": gen_cfg}
        if system_text:
            body["systemInstruction"] = {"parts": [{"text": system_text}]}
        headers = {
            "Content-Type": "application/json",
            "User-Agent": "ToolBox-Weekly-Report/1.2",
            **(extra_headers or {}),
        }
        if api_key.strip():
            headers["x-goog-api-key"] = api_key.strip()
    else:
        return call_openai_compatible(base_url, api_key, model, messages, temperature, extra_headers, effort)

    req = urllib.request.Request(
        endpoint,
        data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    log(f"正在调用 AI 接口（{prov}）：{endpoint}（模型：{model}）...")
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as err:
        err_body = ""
        try:
            err_body = err.read().decode("utf-8", errors="replace")[:800]
        except Exception:
            pass
        die(f"AI 接口返回 HTTP {err.code}：{err_body or err.reason}")
    except Exception as exc:
        die(f"请求 AI 接口失败（{endpoint}）：{type(exc).__name__}: {exc}")

    parsed = json.loads(raw)
    if prov == "anthropic":
        content = "".join(b.get("text", "") for b in (parsed.get("content") or []) if b.get("type") == "text")
    else:
        cands = parsed.get("candidates") or []
        parts = ((cands[0].get("content") or {}).get("parts") or []) if cands else []
        content = "".join(p.get("text", "") for p in parts)
    if not content:
        die(f"AI 接口返回内容为空：{raw[:400]}")
    return str(content)


def call_openai_compatible(
    base_url: str,
    api_key: str,
    model: str,
    messages: list[dict],
    temperature: float = 0.2,
    extra_headers: dict | None = None,
    reasoning_effort: str = "",
) -> str:
    clean_base = base_url.strip().rstrip("/")
    if not clean_base:
        die("请先填写 OpenAI 兼容接口的 Base URL")
    if clean_base.endswith("/chat/completions"):
        endpoint = clean_base
    elif clean_base.endswith("/v1") or "/v1/" in clean_base or re.search(r"/v\d+$", clean_base):
        endpoint = f"{clean_base}/chat/completions"
    else:
        endpoint = f"{clean_base}/v1/chat/completions"

    body: dict = {
        "model": model.strip() or "gpt-4o-mini",
        "temperature": temperature,
        "messages": messages,
    }
    if reasoning_effort:
        body["reasoning_effort"] = reasoning_effort
    headers = {
        "Content-Type": "application/json",
        "User-Agent": "ToolBox-Weekly-Report/1.1",
        **(extra_headers or {}),
    }
    if api_key.strip():
        headers["Authorization"] = f"Bearer {api_key.strip()}"

    req = urllib.request.Request(
        endpoint,
        data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        headers=headers,
        method="POST",
    )

    log(f"正在调用 AI 接口：{endpoint}（模型：{body['model']}）...")
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as err:
        err_body = ""
        try:
            err_body = err.read().decode("utf-8", errors="replace")[:800]
        except Exception:
            pass
        die(f"AI 接口返回 HTTP {err.code}：{err_body or err.reason}")
    except Exception as exc:
        die(f"请求 AI 接口失败（{endpoint}）：{type(exc).__name__}: {exc}")

    try:
        parsed = json.loads(raw)
        choices = parsed.get("choices") or []
        if not choices:
            die(f"AI 接口未返回 choices 字段：{raw[:400]}")
        msg = choices[0].get("message") or {}
        content = msg.get("content") or ""
        if not content:
            die(f"AI 接口返回内容为空：{raw[:400]}")
        return str(content)
    except SystemExit:
        raise
    except Exception as exc:
        die(f"解析 AI 响应失败：{type(exc).__name__}: {exc}\n原始响应：{raw[:500]}")


def build_digest_for_llm(entries: list[dict], day_dates: dict[str, str], include_weekend_to_fri: bool = True) -> str:
    grouped: dict[str, list[dict]] = {k: [] for k in ["mon", "tue", "wed", "thu", "fri"]}
    for item in entries:
        dk = item.get("dayKey")
        if dk in grouped:
            grouped[dk].append(item)
        elif dk in ("sat", "sun") and include_weekend_to_fri:
            grouped["fri"].append({**item, "weekendNote": f"（原记录于{item.get('dayLabel', '周末')}）"})

    lines: list[str] = []
    for dk in ["mon", "tue", "wed", "thu", "fri"]:
        day_items = grouped[dk]
        lines.append(f"=== {DAY_LABELS[dk]} ({day_dates.get(dk, '')}) ===")
        if not day_items:
            lines.append("（无采集到的本地记录）")
            continue
        for idx, it in enumerate(day_items[:20], start=1):
            proj = f" | 项目:{it['project']}" if it.get("project") else ""
            wk = it.get("weekendNote") or ""
            lines.append(f"[{idx}] 来源:{it['sourceName']} {it.get('time','')}{proj}{wk}")
            for m in (it.get("userMessages") or [])[:10]:
                lines.append(f"  - 用户: {m}")
            if it.get("assistantSummary"):
                lines.append(f"  - 结论摘要: {it['assistantSummary']}")
    return "\n".join(lines)


def handle_detect(payload: dict) -> dict:
    week_offset = int(payload.get("weekOffset") or 0)
    _, _, day_dates = get_week_bounds(week_offset)
    today_idx = dt.datetime.now().astimezone().weekday()
    today_key = DAY_KEYS[today_idx]
    return {
        "sources": list(default_source_paths().values()),
        "weekStart": day_dates["mon"],
        "weekEnd": day_dates["fri"],
        "dayDates": day_dates,
        "todayKey": today_key,
        "todayDate": dt.datetime.now().astimezone().date().isoformat(),
        "sharedDraftPath": str(SHARED_DRAFT_PATH),
        "existingDraft": load_shared_draft(),
    }


def handle_scan(payload: dict) -> dict:
    selected = payload.get("sources") or []
    week_offset = int(payload.get("weekOffset") or 0)
    custom_paths = payload.get("customPaths") or {}
    git_repos = payload.get("gitRepos") or []
    log(f"开始扫描 {len(selected)} 个本地数据源...")
    res = scan_selected_sources(selected, week_offset, custom_paths, git_repos)
    log(f"扫描完成，共采集到 {res['totalEntries']} 条本周会话片段")
    return res


def resolve_ai_credentials(payload: dict) -> dict:
    has_manual_base = bool(str(payload.get("baseUrl") or "").strip())
    use_global = bool(payload.get("useGlobalAi")) or (not has_manual_base and bool(os.environ.get("TOOLBOX_AI_BASE_URL")))
    provider = os.environ.get("TOOLBOX_AI_PROVIDER", "openai-compatible") if use_global else "openai-compatible"
    base_url = str(payload.get("baseUrl") or "").strip() or os.environ.get("TOOLBOX_AI_BASE_URL", "")
    api_key = str(payload.get("apiKey") or "").strip() or os.environ.get("TOOLBOX_AI_API_KEY", "")
    model = str(payload.get("model") or "").strip() or os.environ.get("TOOLBOX_AI_MODEL", "")
    reasoning_effort = (
        str(payload.get("reasoningEffort") or "").strip()
        or (os.environ.get("TOOLBOX_AI_REASONING_EFFORT", "") if use_global else "")
    )
    extra_headers = None
    if use_global and os.environ.get("TOOLBOX_AI_HEADERS_JSON"):
        try:
            extra_headers = json.loads(os.environ["TOOLBOX_AI_HEADERS_JSON"])
        except Exception:
            extra_headers = None
    return {
        "provider": provider,
        "baseUrl": base_url,
        "apiKey": api_key,
        "model": model,
        "extraHeaders": extra_headers,
        "reasoningEffort": reasoning_effort,
    }


def handle_analyze(payload: dict) -> dict:
    started = time.time()
    entries = payload.get("entries") or []
    day_dates = payload.get("dayDates") or get_week_bounds(int(payload.get("weekOffset") or 0))[2]
    creds = resolve_ai_credentials(payload)
    provider = creds["provider"]
    base_url = creds["baseUrl"]
    api_key = creds["apiKey"]
    model = creds["model"]
    extra_headers = creds["extraHeaders"]
    reasoning_effort = creds["reasoningEffort"]
    work_context = str(payload.get("workContext") or "").strip()
    style_hint = str(payload.get("styleHint") or "简洁条理，每条以动词开头，直接可贴进公司日报").strip()
    include_weekend = bool(payload.get("includeWeekendToFri", False))

    if not entries:
        die("没有选中的会话记录可供分析，请先扫描并至少勾选 1 条记录")

    digest = build_digest_for_llm(entries, day_dates, include_weekend)
    # Trim digest to safe token ceiling (~28k chars)
    if len(digest) > 28000:
        digest = digest[:28000] + "\n...（超出长度的较早记录已截断）"

    extra_ctx = f"\n用户的岗位与工作范围补充说明：{work_context}" if work_context else ""

    system_prompt = f"""你是一名专业的技术/职场日报整理助手。你会收到用户本周（周一至周五）在本地 AI 编程/对话工具中的历史记录摘要。
你的任务是：
1. **严格判断每一条对话是否属于工作内容**：
   - 工作内容包括：软件研发、代码编写、Bug 排查、架构设计、脚本工具、部署运维、技术调研、需求/方案/文档编写、产品设计、数据分析等；
   - 非工作内容包括：日常闲聊、娱乐八卦、生活琐事、旅游购物、情感咨询、与工作无关的纯测试问候等——必须剔除并简短记录到 filteredOut 数组中，便于用户复核。
2. **按周一 (mon) 到周五 (fri) 分别整理每天完成了什么工作**：
   - 将同一天围绕同一任务的多次碎片对话合并成 1 条清晰的工作项；
   - 语言风格：{style_hint}；
   - **严禁编造**：如果某一天没有工作记录，items 必须返回空数组 `[]`，summary 返回空字符串 `""`。
3. **严格只输出合法 JSON 对象**（不要输出任何解释文字），结构如下：
{{
  "weeklyHighlight": "一句话概括本周核心产出",
  "days": {{
    "mon": {{ "items": ["工作项1", "工作项2"], "summary": "1. 工作项1\\n2. 工作项2" }},
    "tue": {{ "items": [], "summary": "" }},
    "wed": {{ "items": [], "summary": "" }},
    "thu": {{ "items": [], "summary": "" }},
    "fri": {{ "items": [], "summary": "" }}
  }},
  "filteredOut": [
    {{ "day": "周一", "reason": "非工作闲聊", "snippet": "简短描述" }}
  ]
}}{extra_ctx}"""

    user_prompt = f"以下是本周（{day_dates.get('mon')} 至 {day_dates.get('fri')}）采集到的本地记录，请严格筛选工作内容并输出 JSON：\n\n{digest}"

    raw_reply = call_llm_unified(
        provider=provider,
        base_url=base_url,
        api_key=api_key,
        model=model,
        messages=[
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        temperature=0.2,
        extra_headers=extra_headers,
        reasoning_effort=reasoning_effort,
    )

    try:
        parsed = extract_json_from_llm(raw_reply)
    except Exception as exc:
        die(f"AI 返回的结果不是合法 JSON，请重试或更换模型：{exc}\n原始返回：\n{raw_reply[:1000]}")

    raw_days = parsed.get("days") if isinstance(parsed.get("days"), dict) else {}
    normalized_days = {}
    for dk in ["mon", "tue", "wed", "thu", "fri"]:
        d_obj = raw_days.get(dk) if isinstance(raw_days.get(dk), dict) else {}
        items = [str(x).strip() for x in (d_obj.get("items") or []) if str(x).strip()]
        summary = str(d_obj.get("summary") or "").strip()
        if not summary and items:
            summary = "\n".join(f"{i}. {txt}" for i, txt in enumerate(items, start=1))
        normalized_days[dk] = {
            "date": day_dates.get(dk, ""),
            "label": DAY_LABELS[dk],
            "items": items,
            "summary": summary,
        }

    report = {
        "schema": "toolbox-weekly-report-v1",
        "weekStart": day_dates.get("mon", ""),
        "weekEnd": day_dates.get("fri", ""),
        "generatedAt": dt.datetime.now().astimezone().isoformat(),
        "model": model,
        "weeklyHighlight": str(parsed.get("weeklyHighlight") or "").strip(),
        "days": normalized_days,
        "filteredOut": parsed.get("filteredOut") if isinstance(parsed.get("filteredOut"), list) else [],
        "durationMs": int((time.time() - started) * 1000),
    }

    draft_path = save_shared_draft(report)
    report["sharedDraftPath"] = draft_path
    log(f"AI 周报生成完成，已同步写入共享草稿：{draft_path}")
    return report


def handle_save_draft(payload: dict) -> dict:
    report = payload.get("report")
    if not isinstance(report, dict):
        die("缺少 report 对象")
    saved = save_shared_draft(report)
    return {"sharedDraftPath": saved, "ok": True}


def handle_update_draft(payload: dict) -> dict:
    """Update specific date(s) inside the shared weekly report draft directly (no LLM call)."""
    raw_content = str(payload.get("content") or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if "\\n" in raw_content and "\n" not in raw_content:
        raw_content = raw_content.replace("\\n", "\n").strip()
    raw_by_day = payload.get("dayContents") if isinstance(payload.get("dayContents"), dict) else {}

    try:
        r_info = resolve_date_range(
            range_mode=str(payload.get("range") or "today"),
            date_str=str(payload.get("date") or ""),
            start_date_str=str(payload.get("startDate") or ""),
            end_date_str=str(payload.get("endDate") or ""),
            week_offset=int(payload.get("weekOffset") or 0),
            days_filter=payload.get("days") if isinstance(payload.get("days"), list) else None,
        )
    except ValueError as exc:
        die(str(exc))

    updates_by_date: dict[str, dict] = {}

    def make_day_entry(iso: str, text: str) -> dict:
        d = parse_iso_date(iso)
        dk = DAY_KEYS[d.weekday()] if d else ""
        lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
        return {
            "date": iso,
            "dayKey": dk,
            "label": DAY_LABELS.get(dk, ""),
            "items": [re.sub(r"^\d+[.、)\s]+", "", ln).strip() for ln in lines],
            "summary": "\n".join(lines),
        }

    if raw_by_day:
        day_dates = r_info["dayDates"]
        alias_to_key = {
            "mon": "mon", "周一": "mon", "星期一": "mon",
            "tue": "tue", "周二": "tue", "星期二": "tue",
            "wed": "wed", "周三": "wed", "星期三": "wed",
            "thu": "thu", "周四": "thu", "星期四": "thu",
            "fri": "fri", "周五": "fri", "星期五": "fri",
        }
        for k, v in raw_by_day.items():
            txt = str(v or "").replace("\r\n", "\n").replace("\r", "\n").strip()
            if "\\n" in txt and "\n" not in txt:
                txt = txt.replace("\\n", "\n").strip()
            k_str = str(k or "").strip()
            pd = parse_iso_date(k_str)
            if pd is not None:
                iso = pd.isoformat()
            else:
                dk = alias_to_key.get(k_str.lower()) or alias_to_key.get(k_str)
                iso = day_dates.get(dk, "") if dk else ""
            if iso:
                updates_by_date[iso] = make_day_entry(iso, txt)
    elif raw_content:
        target_dates = r_info["targetDates"]
        if len(target_dates) != 1:
            die("更新单段 content 时请指定单日（如 range='today' 或 date='YYYY-MM-DD'），多日请使用 dayContents。")
        updates_by_date[target_dates[0]] = make_day_entry(target_dates[0], raw_content)
    else:
        die("请传入要写入草稿的 content（单日）或 dayContents（多日）文本。")

    highlight = str(payload.get("highlight") or "").strip()
    merged_draft, draft_path = merge_range_into_shared_draft(
        updates_by_date,
        r_info["dayDates"],
        highlight,
        [],
        "manual-edit",
        0,
    )
    return {
        "ok": True,
        "updatedDates": sorted(updates_by_date.keys()),
        "byDate": updates_by_date,
        "days": merged_draft.get("days"),
        "sharedDraftPath": draft_path,
    }


def handle_save_config(payload: dict) -> dict:
    saved = save_config(payload)
    return {"ok": True, "configPath": str(CONFIG_PATH), "savedConfig": saved}


def resolve_sources_and_git(payload: dict) -> tuple[list[str], list[str]]:
    saved = load_saved_config()
    defaults = default_source_paths()
    raw_sources = payload.get("sources")
    raw_git = payload.get("gitRepos")

    git_repos = (
        [str(x).strip() for x in raw_git if str(x).strip()]
        if isinstance(raw_git, list)
        else [str(x).strip() for x in (saved.get("gitRepos") or []) if str(x).strip()]
    )

    if isinstance(raw_sources, list) and len(raw_sources) > 0:
        sources = [str(x).strip() for x in raw_sources if str(x).strip()]
    else:
        saved_sources = [str(x).strip() for x in (saved.get("selectedSources") or []) if str(x).strip()]
        if saved_sources:
            sources = list(saved_sources)
        else:
            sources = [sid for sid, info in defaults.items() if info.get("detected")]
        if git_repos and (isinstance(raw_git, list) or saved.get("useGit")):
            if "git_repos" not in sources:
                sources.append("git_repos")
    return sources, git_repos


def extract_existing_draft_for_dates(target_dates: list[str]) -> dict[str, dict]:
    draft = load_shared_draft()
    if not isinstance(draft, dict):
        return {}
    out: dict[str, dict] = {}
    by_date = draft.get("byDate") if isinstance(draft.get("byDate"), dict) else {}
    days_map = draft.get("days") if isinstance(draft.get("days"), dict) else {}
    for iso in target_dates:
        if iso in by_date and isinstance(by_date[iso], dict):
            obj = by_date[iso]
            summary = str(obj.get("summary") or "").strip()
            items = [str(x).strip() for x in (obj.get("items") or []) if str(x).strip()]
            if summary or items:
                out[iso] = {
                    "date": iso,
                    "dayKey": obj.get("dayKey") or "",
                    "label": obj.get("label") or "",
                    "items": items,
                    "summary": summary or "\n".join(f"{i}. {t}" for i, t in enumerate(items, start=1)),
                }
                continue
        d = parse_iso_date(iso)
        if d is not None:
            dk = DAY_KEYS[d.weekday()]
            d_obj = days_map.get(dk)
            if isinstance(d_obj, dict) and str(d_obj.get("date") or "").strip() == iso:
                summary = str(d_obj.get("summary") or "").strip()
                items = [str(x).strip() for x in (d_obj.get("items") or []) if str(x).strip()]
                if summary or items:
                    out[iso] = {
                        "date": iso,
                        "dayKey": dk,
                        "label": DAY_LABELS[dk],
                        "items": items,
                        "summary": summary or "\n".join(f"{i}. {t}" for i, t in enumerate(items, start=1)),
                    }
    return out


def format_by_date_markdown(by_date: dict[str, dict], target_dates: list[str], highlight: str = "") -> str:
    parts: list[str] = []
    if highlight:
        parts.append(f"【阶段总结】{highlight}")
    for iso in target_dates:
        obj = by_date.get(iso)
        d = parse_iso_date(iso)
        dk = DAY_KEYS[d.weekday()] if d else ""
        label = (obj or {}).get("label") or (DAY_LABELS.get(dk, "") if dk else "")
        summary = str((obj or {}).get("summary") or "").strip()
        if summary:
            parts.append(f"【{label} {iso}】\n{summary}")
    return "\n\n".join(parts)


def build_digest_for_dates(entries: list[dict], target_dates: list[str]) -> str:
    grouped: dict[str, list[dict]] = {iso: [] for iso in target_dates}
    for item in entries:
        iso = str(item.get("date") or "")
        if iso in grouped:
            grouped[iso].append(item)

    lines: list[str] = []
    for iso in target_dates:
        d = parse_iso_date(iso)
        label = DAY_LABELS[DAY_KEYS[d.weekday()]] if d else ""
        day_items = grouped[iso]
        lines.append(f"=== {iso} ({label}) ===")
        if not day_items:
            lines.append("（无采集到的本地记录）")
            continue
        for idx, it in enumerate(day_items[:20], start=1):
            proj = f" | 项目:{it['project']}" if it.get("project") else ""
            lines.append(f"[{idx}] 来源:{it['sourceName']} {it.get('time', '')}{proj}")
            for m in (it.get("userMessages") or [])[:10]:
                lines.append(f"  - 用户: {m}")
            if it.get("assistantSummary"):
                lines.append(f"  - 结论摘要: {it['assistantSummary']}")
    return "\n".join(lines)


def merge_range_into_shared_draft(
    by_date: dict[str, dict],
    anchor_day_dates: dict[str, str],
    highlight: str,
    filtered_out: list,
    model: str,
    duration_ms: int,
) -> tuple[dict, str]:
    existing = load_shared_draft()
    same_week = (
        isinstance(existing, dict)
        and existing.get("weekStart") == anchor_day_dates.get("mon")
        and isinstance(existing.get("days"), dict)
    )
    merged_days: dict[str, dict] = {}
    for dk in ["mon", "tue", "wed", "thu", "fri"]:
        iso = anchor_day_dates.get(dk, "")
        if iso in by_date:
            entry = by_date[iso]
            merged_days[dk] = {
                "date": iso,
                "label": DAY_LABELS[dk],
                "items": entry.get("items") or [],
                "summary": entry.get("summary") or "",
            }
        elif same_week and isinstance(existing["days"].get(dk), dict):
            merged_days[dk] = existing["days"][dk]
        else:
            merged_days[dk] = {
                "date": iso,
                "label": DAY_LABELS[dk],
                "items": [],
                "summary": "",
            }

    merged_by_date: dict[str, dict] = {}
    if isinstance(existing, dict) and isinstance(existing.get("byDate"), dict):
        merged_by_date.update(existing["byDate"])
    merged_by_date.update(by_date)

    draft = {
        "schema": "toolbox-weekly-report-v1",
        "weekStart": anchor_day_dates.get("mon", ""),
        "weekEnd": anchor_day_dates.get("fri", ""),
        "generatedAt": dt.datetime.now().astimezone().isoformat(),
        "model": model,
        "weeklyHighlight": highlight or (existing.get("weeklyHighlight", "") if same_week and isinstance(existing, dict) else ""),
        "days": merged_days,
        "byDate": merged_by_date,
        "filteredOut": filtered_out,
        "durationMs": duration_ms,
    }
    draft_path = save_shared_draft(draft)
    return draft, draft_path


def handle_range_records(payload: dict) -> dict:
    try:
        r_info = resolve_date_range(
            range_mode=str(payload.get("range") or "this_week"),
            date_str=str(payload.get("date") or ""),
            start_date_str=str(payload.get("startDate") or ""),
            end_date_str=str(payload.get("endDate") or ""),
            recent_days=int(payload["recentDays"]) if payload.get("recentDays") is not None else None,
            week_offset=int(payload.get("weekOffset") or 0),
            days_filter=payload.get("days") if isinstance(payload.get("days"), list) else None,
        )
    except ValueError as exc:
        die(str(exc))

    sources, git_repos = resolve_sources_and_git(payload)
    custom_paths = payload.get("customPaths") or {}
    scan_res = scan_selected_sources(
        selected_ids=sources,
        custom_paths=custom_paths,
        git_repos=git_repos,
        start_dt=r_info["startDt"],
        end_dt=r_info["endDt"],
        day_dates=r_info["dayDates"],
        allowed_dates=r_info["allowedDates"],
    )

    entries_by_date: dict[str, list[dict]] = {iso: [] for iso in r_info["targetDates"]}
    for e in scan_res["entries"]:
        iso = str(e.get("date") or "")
        if iso in entries_by_date:
            entries_by_date[iso].append(e)

    include_draft = bool(payload.get("includeDraft", True))
    existing_by_date = extract_existing_draft_for_dates(r_info["targetDates"]) if include_draft else {}

    return {
        "ok": True,
        "rangeLabel": r_info["rangeLabel"],
        "startDate": r_info["startDate"],
        "endDate": r_info["endDate"],
        "targetDates": r_info["targetDates"],
        "sourcesUsed": scan_res["sourcesUsed"],
        "sourceStats": scan_res["sourceStats"],
        "totalEntries": scan_res["totalEntries"],
        "entriesByDate": entries_by_date,
        "existingDraftByDate": existing_by_date,
        "existingDraftMarkdown": format_by_date_markdown(existing_by_date, r_info["targetDates"]),
        "sharedDraftPath": str(SHARED_DRAFT_PATH),
    }


def handle_range_report(payload: dict) -> dict:
    mode = str(payload.get("mode") or "read_and_generate").strip().lower()
    if mode in ("read_only", "read"):
        return handle_range_records(payload)

    started = time.time()
    try:
        r_info = resolve_date_range(
            range_mode=str(payload.get("range") or "today"),
            date_str=str(payload.get("date") or ""),
            start_date_str=str(payload.get("startDate") or ""),
            end_date_str=str(payload.get("endDate") or ""),
            recent_days=int(payload["recentDays"]) if payload.get("recentDays") is not None else None,
            week_offset=int(payload.get("weekOffset") or 0),
            days_filter=payload.get("days") if isinstance(payload.get("days"), list) else None,
        )
    except ValueError as exc:
        die(str(exc))

    sources, git_repos = resolve_sources_and_git(payload)
    custom_paths = payload.get("customPaths") or {}
    scan_res = scan_selected_sources(
        selected_ids=sources,
        custom_paths=custom_paths,
        git_repos=git_repos,
        start_dt=r_info["startDt"],
        end_dt=r_info["endDt"],
        day_dates=r_info["dayDates"],
        allowed_dates=r_info["allowedDates"],
    )

    target_dates: list[str] = r_info["targetDates"]
    entries: list[dict] = scan_res["entries"]
    include_raw = bool(payload.get("includeRawEntries", False))
    save_to_draft = bool(payload.get("saveToDraft", True))

    if not entries:
        empty_by_date = {}
        for iso in target_dates:
            d = parse_iso_date(iso)
            dk = DAY_KEYS[d.weekday()] if d else ""
            empty_by_date[iso] = {
                "date": iso,
                "dayKey": dk,
                "label": DAY_LABELS.get(dk, ""),
                "items": [],
                "summary": "",
            }
        return {
            "ok": True,
            "rangeLabel": r_info["rangeLabel"],
            "startDate": r_info["startDate"],
            "endDate": r_info["endDate"],
            "targetDates": target_dates,
            "sourcesUsed": scan_res["sourcesUsed"],
            "sourceStats": scan_res["sourceStats"],
            "totalEntries": 0,
            "highlight": "",
            "byDate": empty_by_date,
            "markdown": "",
            "filteredOut": [],
            "savedToDraft": False,
            "note": f"在【{r_info['rangeLabel']}】内未采集到本地 AI 对话或 Git 提交记录。",
        }

    saved_cfg = load_saved_config()
    creds = resolve_ai_credentials(payload)
    work_context = str(payload.get("workContext") or saved_cfg.get("workContext") or "").strip()
    style_hint = str(payload.get("styleHint") or "简洁条理，每条以动词开头，直接可贴进公司日报").strip()

    digest = build_digest_for_dates(entries, target_dates)
    if len(digest) > 28000:
        digest = digest[:28000] + "\n...（超出长度的较早记录已截断）"

    extra_ctx = f"\n用户的岗位与工作范围补充说明：{work_context}" if work_context else ""
    date_keys_example = ",\n    ".join(
        f'"{iso}": {{ "items": ["工作项1"], "summary": "1. 工作项1" }}' for iso in target_dates[:3]
    )

    system_prompt = f"""你是一名专业的技术/职场日报整理助手。你会收到用户在指定时间范围【{r_info['rangeLabel']}】内的本地 AI 对话与 Git 提交记录摘要。
你的任务是：
1. **严格判断每一条记录是否属于工作内容**：
   - 工作内容包括：软件研发、代码编写、Bug 排查、架构设计、脚本工具、部署运维、技术调研、需求/方案/文档编写、产品设计、数据分析等；
   - 非工作内容包括：日常闲聊、娱乐八卦、生活琐事、旅游购物、情感咨询、与工作无关的纯测试问候等——必须剔除并简短记录到 filteredOut 数组中。
2. **严格按具体日期（YYYY-MM-DD）分别整理每天完成了什么工作**：
   - 只整理以下目标日期：{', '.join(target_dates)}；
   - 将同一天围绕同一任务的多次碎片对话合并成 1 条清晰的工作项；
   - 语言风格：{style_hint}；
   - **严禁编造**：若某天无工作内容，items 返回 `[]`，summary 返回 `""`。
3. **严格只输出合法 JSON 对象**（不要输出任何额外解释文字），结构如下：
{{
  "highlight": "一句话概括该时间段的核心产出",
  "byDate": {{
    {date_keys_example}
  }},
  "filteredOut": [
    {{ "date": "{target_dates[0]}", "reason": "非工作闲聊", "snippet": "简短描述" }}
  ]
}}{extra_ctx}"""

    user_prompt = f"以下是【{r_info['rangeLabel']}】采集到的本地记录（共 {len(entries)} 条），请严格筛选工作内容并按日期输出 JSON：\n\n{digest}"

    raw_reply = call_llm_unified(
        provider=creds["provider"],
        base_url=creds["baseUrl"],
        api_key=creds["apiKey"],
        model=creds["model"],
        messages=[
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        temperature=0.2,
        extra_headers=creds["extraHeaders"],
        reasoning_effort=creds["reasoningEffort"],
    )

    try:
        parsed = extract_json_from_llm(raw_reply)
    except Exception as exc:
        die(f"AI 返回的结果不是合法 JSON，请重试或更换模型：{exc}\n原始返回：\n{raw_reply[:1000]}")

    raw_by_date = parsed.get("byDate") if isinstance(parsed.get("byDate"), dict) else {}
    # Compatibility fallback if model returned `days` keyed by mon..fri
    raw_days = parsed.get("days") if isinstance(parsed.get("days"), dict) else {}

    normalized_by_date: dict[str, dict] = {}
    for iso in target_dates:
        d = parse_iso_date(iso)
        dk = DAY_KEYS[d.weekday()] if d else ""
        d_obj = raw_by_date.get(iso)
        if not isinstance(d_obj, dict) and dk and isinstance(raw_days.get(dk), dict):
            d_obj = raw_days[dk]
        if not isinstance(d_obj, dict):
            d_obj = {}
        items = [str(x).strip() for x in (d_obj.get("items") or []) if str(x).strip()]
        summary = str(d_obj.get("summary") or "").strip()
        if not summary and items:
            summary = "\n".join(f"{i}. {txt}" for i, txt in enumerate(items, start=1))
        normalized_by_date[iso] = {
            "date": iso,
            "dayKey": dk,
            "label": DAY_LABELS.get(dk, ""),
            "items": items,
            "summary": summary,
        }

    highlight = str(parsed.get("highlight") or parsed.get("weeklyHighlight") or "").strip()
    filtered_out = parsed.get("filteredOut") if isinstance(parsed.get("filteredOut"), list) else []
    duration_ms = int((time.time() - started) * 1000)

    draft_path = str(SHARED_DRAFT_PATH)
    days_view: dict[str, dict] = {}
    if save_to_draft:
        merged_draft, draft_path = merge_range_into_shared_draft(
            normalized_by_date,
            r_info["dayDates"],
            highlight,
            filtered_out,
            creds["model"],
            duration_ms,
        )
        days_view = merged_draft.get("days") or {}
    else:
        for iso, entry in normalized_by_date.items():
            dk = entry.get("dayKey")
            if dk in ("mon", "tue", "wed", "thu", "fri"):
                days_view[dk] = {
                    "date": iso,
                    "label": entry["label"],
                    "items": entry["items"],
                    "summary": entry["summary"],
                }

    markdown = format_by_date_markdown(normalized_by_date, target_dates, highlight)
    result = {
        "ok": True,
        "rangeLabel": r_info["rangeLabel"],
        "startDate": r_info["startDate"],
        "endDate": r_info["endDate"],
        "targetDates": target_dates,
        "sourcesUsed": scan_res["sourcesUsed"],
        "sourceStats": scan_res["sourceStats"],
        "totalEntries": len(entries),
        "model": creds["model"],
        "highlight": highlight,
        "byDate": normalized_by_date,
        "days": days_view,
        "markdown": markdown,
        "filteredOut": filtered_out,
        "savedToDraft": save_to_draft,
        "sharedDraftPath": draft_path,
        "durationMs": duration_ms,
    }
    if include_raw:
        result["rawEntries"] = entries
    return result


def main() -> None:
    raw = sys.stdin.read() or "{}"
    payload = json.loads(raw)
    action = str(payload.get("action") or "detect")

    if action == "detect":
        result = handle_detect(payload)
    elif action == "scan":
        result = handle_scan(payload)
    elif action == "analyze":
        result = handle_analyze(payload)
    elif action == "save_draft":
        result = handle_save_draft(payload)
    elif action == "update_draft":
        result = handle_update_draft(payload)
    elif action == "save_config":
        result = handle_save_config(payload)
    elif action == "range_records":
        result = handle_range_records(payload)
    elif action == "range_report":
        result = handle_range_report(payload)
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
