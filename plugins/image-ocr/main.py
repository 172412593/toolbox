# /// script
# requires-python = ">=3.11"
# dependencies = ["rapidocr-onnxruntime>=1.3.24,<2.0", "pillow>=10.0.0", "numpy>=1.24", "pymupdf>=1.24.0"]
# ///
# ToolBox 外部插件 v1.1.0：图片 / 截图 / PDF 文字识别（本地离线 RapidOCR，文件不出本机）

import base64
import io
import json
import os
import sys
import time

IMAGE_EXTS = {"png", "jpg", "jpeg", "bmp", "webp", "tif", "tiff", "gif", "jfif"}
PDF_EXTS = {"pdf"}
MAX_TEXT_CHARS = 500000
MAX_DETAIL_BLOCKS = 1000
PROGRESS_PREFIX = "__OCR_PROGRESS__:"

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass


def log(msg):
    print(msg, flush=True)


def emit_progress(percent, message):
    print(
        PROGRESS_PREFIX + json.dumps({"percent": percent, "message": message}, ensure_ascii=False),
        flush=True,
    )


def die(msg):
    sys.stderr.write(str(msg).rstrip() + "\n")
    sys.stderr.flush()
    sys.exit(1)


def to_float(value, default):
    if value is None or (isinstance(value, str) and not value.strip()):
        return default
    try:
        return float(str(value).strip())
    except (TypeError, ValueError):
        return default


def to_bool(value, default=True):
    if value is None or (isinstance(value, str) and not value.strip()):
        return default
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in {"1", "true", "yes", "on", "y", "是", "开启"}


def box_to_bbox(box):
    if box is None:
        return None
    try:
        if hasattr(box, "tolist"):
            box = box.tolist()
        if isinstance(box, (list, tuple)) and len(box) == 4 and all(isinstance(v, (int, float)) for v in box):
            xs, ys = [float(box[0]), float(box[2])], [float(box[1]), float(box[3])]
        else:
            xs, ys = [], []
            for point in box:
                if hasattr(point, "tolist"):
                    point = point.tolist()
                xs.append(float(point[0]))
                ys.append(float(point[1]))
        if not xs or not ys:
            return None
        return (min(xs), min(ys), max(xs), max(ys))
    except Exception:
        return None


def normalize_rows(out):
    if out is None:
        return []
    payload = out[0] if isinstance(out, tuple) and out else out
    if payload is None:
        return []
    txts = getattr(payload, "txts", None)
    if txts is not None and not isinstance(payload, (list, tuple)):
        boxes = getattr(payload, "boxes", None) or []
        scores = getattr(payload, "scores", None) or []
        return [
            (boxes[i] if i < len(boxes) else None, txt, scores[i] if i < len(scores) else 1.0)
            for i, txt in enumerate(txts)
        ]
    try:
        items = list(payload)
    except TypeError:
        return []
    return [
        (it[0], it[1], it[2] if len(it) > 2 else 1.0)
        for it in items
        if isinstance(it, (list, tuple)) and len(it) >= 2
    ]


def build_engine():
    emit_progress(15, "正在加载离线 OCR 模型...")
    errors = []
    for name in ("rapidocr_onnxruntime", "rapidocr"):
        try:
            engine = __import__(name, fromlist=["RapidOCR"]).RapidOCR()
            log("模型加载完成（%s）" % name)
            return engine
        except Exception as exc:
            errors.append(f"{name}: {type(exc).__name__}: {exc}")
    die("OCR 引擎初始化失败，请检查依赖安装是否正常。\n详细信息：\n" + "\n".join(errors))


def ocr_image(engine, image, min_score):
    import numpy as np

    array = np.array(image.convert("RGB"))
    array = np.ascontiguousarray(array[:, :, ::-1])  # RGB -> BGR
    blocks = []
    for box, text, score in normalize_rows(engine(array)):
        text = str(text).replace("\r", " ").replace("\n", " ").strip()
        if not text:
            continue
        try:
            score = float(score)
        except (TypeError, ValueError):
            score = 1.0
        if score >= min_score:
            blocks.append({"text": text, "score": score, "bbox": box_to_bbox(box)})
    return blocks


def join_text(left, right):
    if not left or not right:
        return left or right
    if left[-1].isascii() and left[-1].isalnum() and right[0].isascii() and right[0].isalnum():
        return left + " " + right
    return left + right


def group_lines(blocks):
    """按 y 坐标把文本块合并成阅读顺序的文本行，返回 [{text, score, page?}, ...]。"""
    if not blocks:
        return []
    located = [(i, b["bbox"]) for i, b in enumerate(blocks) if b.get("bbox")]
    if not located:
        return [{"text": b["text"], "score": b["score"]} for b in blocks]
    heights = sorted(max(1.0, bb[3] - bb[1]) for _, bb in located)
    tolerance = max(6.0, heights[len(heights) // 2] * 0.6)
    located.sort(key=lambda p: (p[1][1], p[1][0]))
    lines = []
    for idx, bb in located:
        if lines and abs(bb[1] - lines[-1]["y"]) <= tolerance:
            lines[-1]["items"].append((bb[0], idx))
        else:
            lines.append({"y": bb[1], "items": [(bb[0], idx)]})
    lines.sort(key=lambda line: line["y"])
    result = []
    for line in lines:
        line["items"].sort(key=lambda p: p[0])
        text = ""
        scores = []
        for _, idx in line["items"]:
            text = join_text(text, blocks[idx]["text"])
            scores.append(blocks[idx]["score"])
        if text.strip():
            avg_score = sum(scores) / len(scores) if scores else 1.0
            result.append({"text": text.strip(), "score": round(avg_score, 3)})
    return result


def parse_pages(spec, total):
    raw = str(spec or "").strip().lower()
    if raw in {"", "all", "*", "全部", "所有"}:
        return list(range(total))
    pages = set()
    for chunk in raw.replace("，", ",").replace("、", ",").split(","):
        chunk = chunk.strip()
        if not chunk:
            continue
        try:
            if "-" in chunk:
                left, _, right = chunk.partition("-")
                start = int(left) if left.strip() else 1
                end = int(right) if right.strip() else total
                if start < 1 or end < 1:
                    die("页码范围必须从 1 开始：%s" % spec)
                if start > end:
                    start, end = end, start
                pages.update(range(start, min(end, total) + 1))
            else:
                page = int(chunk)
                if page < 1:
                    die("页码范围必须从 1 开始：%s" % spec)
                if page <= total:
                    pages.add(page)
        except ValueError:
            die("页码范围格式不正确：%s（示例：all、1-3、1,3,5）" % spec)
    if not pages:
        die("页码超出范围：该文件共 %d 页，请重新填写页码范围" % total)
    return [p - 1 for p in sorted(pages)]


def load_pdf_module():
    errors = []
    for name in ("pymupdf", "fitz"):
        try:
            return __import__(name)
        except Exception as exc:
            errors.append(f"{name}: {type(exc).__name__}: {exc}")
    die(
        "PDF 解析组件 PyMuPDF 加载失败（如提示缺少 DLL，请升级到 ToolBox v0.1.2+）：\n"
        + "\n".join(errors)
    )


def render_pages(path, page_spec, dpi):
    fitz = load_pdf_module()
    try:
        doc = fitz.open(path)
    except Exception as exc:
        die("PDF 打开失败，文件可能已损坏或被加密：%s" % exc)
    from PIL import Image

    try:
        if getattr(doc, "needs_pass", False):
            die("该 PDF 已加密，请先去除密码后再识别")
        total = doc.page_count
        if total == 0:
            die("PDF 中没有任何页面")
        selected = parse_pages(page_spec, total)
        emit_progress(10, f"共 {total} 页，正在渲染选中的 {len(selected)} 页 ({dpi} DPI)...")
        images = []
        matrix = fitz.Matrix(dpi / 72.0, dpi / 72.0)
        for idx_i, index in enumerate(selected, start=1):
            pixmap = doc.load_page(index).get_pixmap(matrix=matrix, alpha=False)
            images.append((index + 1, Image.frombytes("RGB", (pixmap.width, pixmap.height), pixmap.samples)))
            log("已渲染第 %d 页（%d×%d）" % (index + 1, pixmap.width, pixmap.height))
        return images, total
    finally:
        try:
            doc.close()
        except Exception:
            pass


def load_image_from_path(path):
    from PIL import Image, ImageOps

    try:
        image = Image.open(path)
        image = ImageOps.exif_transpose(image)
        image.load()
    except Exception as exc:
        die("图片打开失败，文件可能已损坏或格式不支持：%s" % exc)
    if image.mode not in ("RGB", "L"):
        image = image.convert("RGB")
    log("图片尺寸：%d×%d" % image.size)
    return [(1, image)], 1


def load_image_from_data_url(data_url):
    from PIL import Image

    try:
        raw_b64 = data_url.split(";base64,", 1)[1] if ";base64," in data_url else data_url
        data = base64.b64decode(raw_b64)
        image = Image.open(io.BytesIO(data))
        image.load()
    except Exception as exc:
        die("剪贴板图片解码失败：%s" % exc)
    if image.mode not in ("RGB", "L"):
        image = image.convert("RGB")
    log("剪贴板截图尺寸：%d×%d" % image.size)
    return [(1, image)], 1


def read_payload():
    try:
        raw_bytes = sys.stdin.buffer.read()
    except Exception:
        raw_bytes = b""
    text = ""
    for encoding in ("utf-8-sig", "gbk"):
        try:
            text = raw_bytes.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    if not text.strip():
        return {}
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        die("参数解析失败：传入的不是合法 JSON（%s）" % exc)
    if not isinstance(payload, dict):
        die("参数格式错误：期望一个 JSON 对象")
    return payload


def main():
    started = time.time()
    payload = read_payload()

    image_data_url = str(payload.get("imageDataUrl") or "").strip()
    input_path = str(payload.get("inputPath") or "").strip().strip('"').strip("'")
    source_mode = str(payload.get("source") or "").strip().lower()

    min_score = min(max(to_float(payload.get("minConfidence"), 0.5), 0.0), 0.99)
    dpi = min(max(int(to_float(payload.get("dpi"), 200)), 96), 400)
    merge_lines = to_bool(payload.get("mergeLines"), True)
    page_separator = to_bool(payload.get("pageSeparator"), True)
    page_spec = payload.get("pageRange") or "all"

    is_pdf = False
    source_name = "剪贴板截图.png"
    file_type_label = "剪贴板截图"

    if image_data_url:
        images, total_pages = load_image_from_data_url(image_data_url)
    elif source_mode == "clipboard" and not input_path:
        try:
            from PIL import Image, ImageGrab
        except Exception as exc:
            die(f"无法读取系统剪贴板图片（缺少 Pillow ImageGrab）：{type(exc).__name__}: {exc}")
        clip = ImageGrab.grabclipboard()
        if isinstance(clip, Image.Image):
            images, total_pages = [(1, clip.convert("RGB"))], 1
        elif isinstance(clip, list) and clip:
            first_file = next((p for p in clip if isinstance(p, str) and os.path.isfile(p)), "")
            if not first_file:
                die("剪贴板中没有可识别的图片，请先截图或复制图片后再按热键")
            ext = os.path.splitext(first_file)[1].lower().lstrip(".")
            if ext not in IMAGE_EXTS:
                die(f"剪贴板中的文件不是受支持的图片格式（.{ext or '未知'}）")
            source_name = os.path.basename(first_file)
            file_type_label = f"剪贴板图片 ({ext.upper()})"
            images, total_pages = load_image_from_path(first_file)
        else:
            die("剪贴板中没有图片，请先截图或复制图片后再触发热键")
    else:
        if not input_path:
            die("请先选择图片/PDF 文件，或按 Ctrl+V 粘贴截图")
        path = os.path.abspath(os.path.expanduser(input_path))
        if not os.path.exists(path):
            die("文件不存在：%s" % path)
        if os.path.isdir(path):
            die("请选择具体文件，而不是文件夹")
        if os.path.getsize(path) == 0:
            die("文件内容为空，无法识别")

        ext = os.path.splitext(path)[1].lower().lstrip(".")
        if ext not in IMAGE_EXTS and ext not in PDF_EXTS:
            die("暂不支持 .%s 格式，请选择图片（png / jpg / webp / bmp / tiff）或 PDF 文件" % (ext or "未知"))
        is_pdf = ext in PDF_EXTS
        source_name = os.path.basename(path)
        file_type_label = "PDF 文档" if is_pdf else f"图片 ({ext.upper()})"
        images, total_pages = render_pages(path, page_spec, dpi) if is_pdf else load_image_from_path(path)

    engine = build_engine()

    all_blocks = []
    all_lines = []
    page_texts = []
    empty_pages = []
    num_images = max(1, len(images))

    for idx_i, (page_no, image) in enumerate(images, start=1):
        pct = 25 + int(((idx_i - 1) / num_images) * 70)
        emit_progress(pct, f"正在识别第 {idx_i}/{num_images} 页...")
        try:
            blocks = ocr_image(engine, image, min_score)
        except Exception as exc:
            die("第 %d 页识别失败：%s" % (page_no, exc))

        if not blocks:
            empty_pages.append(page_no)
            continue

        for item in blocks:
            item["page"] = page_no
        all_blocks.extend(blocks)

        line_items = (
            group_lines(blocks)
            if merge_lines
            else [{"text": b["text"], "score": round(b["score"], 3)} for b in blocks]
        )
        for li in line_items:
            all_lines.append({"page": page_no, "text": li["text"], "score": li["score"]})

        page_body = "\n".join(li["text"] for li in line_items)
        if is_pdf and len(images) > 1 and page_separator:
            page_texts.append(f"── 第 {page_no} 页 ──\n{page_body}")
        else:
            page_texts.append(page_body)

    full_text = "\n\n".join(t for t in page_texts if t.strip())
    truncated = len(full_text) > MAX_TEXT_CHARS
    if truncated:
        full_text = full_text[:MAX_TEXT_CHARS] + "\n…（内容过长，已截断）"

    detail = []
    for order, item in enumerate(all_blocks[:MAX_DETAIL_BLOCKS], start=1):
        row = {"index": order, "page": item["page"], "text": item["text"], "confidence": round(item["score"], 3)}
        if item.get("bbox"):
            row["bbox"] = [int(round(v)) for v in item["bbox"]]
        detail.append(row)

    tips = []
    if not all_blocks:
        tips.append("未识别到文字，请确认图片清晰度、文字大小，或调低最低置信度后重试")
    if empty_pages:
        tips.append("第 %s 页未识别到文字" % "、".join(str(p) for p in empty_pages))

    scores = [b["score"] for b in all_blocks]
    avg_conf = round((sum(scores) / len(scores)) * 100, 1) if scores else 0.0
    elapsed_sec = round(time.time() - started, 2)

    emit_progress(100, f"识别完成，共 {len(all_lines)} 行 / {len(full_text)} 字")

    result = {
        "fileName": source_name,
        "fileType": file_type_label,
        "isPdf": is_pdf,
        "totalPages": total_pages,
        "processedPages": len(images),
        "lineCount": len(all_lines),
        "blockCount": len(all_blocks),
        "charCount": len(full_text),
        "avgConfidence": avg_conf,
        "elapsedSec": elapsed_sec,
        "fullText": full_text,
        "lines": all_lines,
        "blocks": detail,
        "tips": tips,
    }

    print("__TOOLBOX_RESULT__:" + json.dumps(result, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except KeyboardInterrupt:
        die("已取消执行")
    except Exception as exc:
        die(f"执行过程中出现未预期错误：{type(exc).__name__}: {exc}")
