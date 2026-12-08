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
    scan_selected_sources,
)

for _s in (sys.stdin, sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

SHARED_DRAFT_PATH = Path(tempfile.gettempdir()) / "toolbox-weekly-report-latest.json"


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
) -> str:
    clean_base = base_url.strip().rstrip("/")
    if not clean_base:
        die("请先配置 AI 接口 Base URL（可在 ToolBox「设置 → AI 配置」中全局添加）")

    prov = (provider or "openai-compatible").strip().lower()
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
        if system_text:
            body["system"] = system_text
        headers = {
            "Content-Type": "application/json",
            "anthropic-version": "2023-06-01",
            "User-Agent": "ToolBox-Weekly-Report/1.1",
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
        body = {"contents": contents, "generationConfig": {"temperature": temperature}}
        if system_text:
            body["systemInstruction"] = {"parts": [{"text": system_text}]}
        headers = {
            "Content-Type": "application/json",
            "User-Agent": "ToolBox-Weekly-Report/1.1",
            **(extra_headers or {}),
        }
        if api_key.strip():
            headers["x-goog-api-key"] = api_key.strip()
    else:
        return call_openai_compatible(base_url, api_key, model, messages, temperature, extra_headers)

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

    body = {
        "model": model.strip() or "gpt-4o-mini",
        "temperature": temperature,
        "messages": messages,
    }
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


def handle_analyze(payload: dict) -> dict:
    started = time.time()
    entries = payload.get("entries") or []
    day_dates = payload.get("dayDates") or get_week_bounds(int(payload.get("weekOffset") or 0))[2]
    use_global = bool(payload.get("useGlobalAi"))
    provider = os.environ.get("TOOLBOX_AI_PROVIDER", "openai-compatible") if use_global else "openai-compatible"
    base_url = str(payload.get("baseUrl") or "").strip() or os.environ.get("TOOLBOX_AI_BASE_URL", "")
    api_key = str(payload.get("apiKey") or "").strip() or os.environ.get("TOOLBOX_AI_API_KEY", "")
    model = str(payload.get("model") or "").strip() or os.environ.get("TOOLBOX_AI_MODEL", "")
    extra_headers = None
    if use_global and os.environ.get("TOOLBOX_AI_HEADERS_JSON"):
        try:
            extra_headers = json.loads(os.environ["TOOLBOX_AI_HEADERS_JSON"])
        except Exception:
            extra_headers = None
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
