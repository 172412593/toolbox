# /// script
# requires-python = ">=3.10"
# dependencies = []
# ///

import json
import re
import sys
from collections import Counter
from pathlib import Path


def main() -> None:
    raw_input = sys.stdin.read().strip()
    payload = json.loads(raw_input) if raw_input else {}

    file_path = str(payload.get("filePath") or "").strip()
    text = str(payload.get("text") or "")
    top_n = max(1, min(50, int(payload.get("topN") or 8)))
    case_sensitive = bool(payload.get("caseSensitive", False))

    source_label = "直接输入文本"
    if file_path:
        path = Path(file_path)
        if not path.exists() or not path.is_file():
            print(f"错误: 文件不存在 -> {file_path}", file=sys.stderr)
            sys.exit(1)
        print(f"正在读取文件: {path.name} ({path.stat().st_size} bytes)")
        text = path.read_text(encoding="utf-8", errors="replace")
        source_label = path.name

    print("开始分词与频次统计...")
    lines = text.splitlines()
    normalized = text if case_sensitive else text.lower()
    tokens = re.findall(r"[A-Za-z0-9_]+|[\u4e00-\u9fff]", normalized)
    counts = Counter(tokens)

    result = {
        "数据来源": source_label,
        "总字符数": len(text),
        "总行数": len(lines),
        "词元总数": len(tokens),
        "去重词数": len(counts),
        "UTF-8 字节数": len(text.encode("utf-8")),
        "top_words": [{"token": k, "count": v} for k, v in counts.most_common(top_n)],
    }

    print(f"分析完成，共提取 {len(tokens)} 个词元。")
    print("__TOOLBOX_RESULT__:" + json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
