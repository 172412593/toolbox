# /// script
# requires-python = ">=3.11,<3.13"
# dependencies = [
#   "rembg[cpu]>=2.0.50",
#   "pillow>=10.0.0",
#   "numpy>=1.24.0",
# ]
# ///

import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

for _s in (sys.stdin, sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

PROGRESS_PREFIX = "__REMBG_PROGRESS__:"

# Supported rembg ONNX models and filenames in ~/.u2net
MODEL_FILES = {
    "u2netp": "u2netp.onnx",
    "silueta": "silueta.onnx",
    "u2net": "u2net.onnx",
    "isnet-general-use": "isnet-general-use.onnx",
    "u2net_human_seg": "u2net_human_seg.onnx",
    "isnet-anime": "isnet-anime.onnx",
}


def emit_progress(data: dict) -> None:
    print(PROGRESS_PREFIX + json.dumps(data, ensure_ascii=False), flush=True)


def log(msg: str) -> None:
    print(msg, flush=True)


def die(msg: str) -> None:
    sys.stderr.write(str(msg).rstrip() + "\n")
    sys.stderr.flush()
    sys.exit(1)


def get_u2net_dir() -> Path:
    custom = os.environ.get("U2NET_HOME")
    base = Path(custom) if custom else (Path.home() / ".u2net")
    base.mkdir(parents=True, exist_ok=True)
    return base


def get_cached_models() -> dict:
    u2dir = get_u2net_dir()
    cached = {}
    for model_key, filename in MODEL_FILES.items():
        p = u2dir / filename
        cached[model_key] = p.is_file() and p.stat().st_size > 100_000
    return cached


def ensure_model_downloaded(model_name: str) -> Path:
    filename = MODEL_FILES.get(model_name)
    if not filename:
        die(f"不支持的模型名称: {model_name}")

    u2dir = get_u2net_dir()
    target = u2dir / filename
    if target.is_file() and target.stat().st_size > 100_000:
        return target

    urls = [
        f"https://hf-mirror.com/tomjackson2023/rembg/resolve/main/{filename}",
        f"https://github.com/danielgatis/rembg/releases/download/v0.0.0/{filename}",
    ]

    part = target.with_suffix(".onnx.part")
    last_err = ""

    for idx, url in enumerate(urls):
        source_label = "国内镜像 (hf-mirror)" if idx == 0 else "GitHub Releases"
        log(f"正在从 {source_label} 下载模型 {filename} ...")
        emit_progress({"stage": "download", "model": model_name, "percent": 0, "message": f"正在从 {source_label} 下载 {filename}..."})
        try:
            req = urllib.request.Request(
                url,
                headers={"User-Agent": "ToolBox-Rembg/1.0"},
            )
            with urllib.request.urlopen(req, timeout=30) as resp:
                total = int(resp.headers.get("Content-Length") or 0)
                downloaded = 0
                last_emit = 0.0
                with open(part, "wb") as f:
                    while True:
                        chunk = resp.read(256 * 1024)
                        if not chunk:
                            break
                        f.write(chunk)
                        downloaded += len(chunk)
                        now = time.time()
                        if now - last_emit >= 0.25:
                            last_emit = now
                            pct = int(min(99, (downloaded / total) * 100)) if total > 0 else 0
                            mb_done = downloaded / 1024 / 1024
                            mb_tot = total / 1024 / 1024 if total > 0 else 0
                            msg = (
                                f"下载模型 {filename}: {mb_done:.1f} / {mb_tot:.1f} MB ({pct}%)"
                                if total > 0
                                else f"下载模型 {filename}: {mb_done:.1f} MB"
                            )
                            emit_progress({"stage": "download", "model": model_name, "percent": pct, "message": msg})
            if part.stat().st_size < 100_000:
                raise RuntimeError("下载的模型文件体积异常，可能被拦截")
            if target.exists():
                target.unlink()
            part.replace(target)
            emit_progress({"stage": "download", "model": model_name, "percent": 100, "message": f"模型 {filename} 下载完成"})
            log(f"模型下载完成：{target}")
            return target
        except Exception as exc:
            last_err = f"{source_label}: {type(exc).__name__}: {exc}"
            log(f"{source_label} 下载失败，尝试备用源... ({exc})")
            try:
                if part.exists():
                    part.unlink()
            except Exception:
                pass

    die(
        f"模型 {filename} 自动下载失败，请检查网络后重试，或手动将 {filename} 放入 {u2dir} 目录。\n"
        f"最后一次错误：{last_err}"
    )


def parse_hex_color(hex_str: str) -> tuple[int, int, int]:
    s = str(hex_str or "#ffffff").strip().lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    if len(s) != 6:
        return (255, 255, 255)
    try:
        return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16))
    except ValueError:
        return (255, 255, 255)


def parse_fraction(rate_str: str) -> float:
    if not rate_str:
        return 0.0
    parts = str(rate_str).split("/")
    try:
        num = float(parts[0])
        den = float(parts[1]) if len(parts) > 1 else 1.0
        return round(num / den, 3) if den != 0 else 0.0
    except Exception:
        return 0.0


def probe_video_file(file_path: str) -> dict:
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        die("未在 PATH 中找到 ffprobe，请确认 ToolBox 内置二进制完整")

    cmd = [
        ffprobe,
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        file_path,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20)
    if proc.returncode != 0:
        die(f"ffprobe 探测视频失败: {proc.stderr.strip()}")

    data = json.loads(proc.stdout or "{}")
    streams = data.get("streams") or []
    vstream = next((s for s in streams if s.get("codec_type") == "video" and (s.get("disposition") or {}).get("attached_pic") != 1), None)
    astream = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if not vstream:
        die("未在文件中检测到有效视频流")

    fps = parse_fraction(vstream.get("avg_frame_rate")) or parse_fraction(vstream.get("r_frame_rate")) or 24.0
    dur = float((data.get("format") or {}).get("duration") or vstream.get("duration") or 0)
    return {
        "width": int(vstream.get("width") or 0),
        "height": int(vstream.get("height") or 0),
        "fps": fps,
        "duration": round(dur, 3),
        "videoCodec": str(vstream.get("codec_name") or "").upper(),
        "hasAudio": astream is not None,
        "fileSizeBytes": os.path.getsize(file_path),
    }


def make_output_dir() -> Path:
    out_dir = Path(tempfile.gettempdir()) / "toolbox-rembg-out"
    out_dir.mkdir(parents=True, exist_ok=True)
    return out_dir


def composite_bg(rgba_img, bg_color_hex: str):
    from PIL import Image

    rgb = parse_hex_color(bg_color_hex)
    bg = Image.new("RGBA", rgba_img.size, (*rgb, 255))
    return Image.alpha_composite(bg, rgba_img).convert("RGB")


def handle_probe(payload: dict) -> dict:
    file_path = str(payload.get("filePath") or "").strip()
    video_info = None
    if file_path and os.path.isfile(file_path):
        ext = Path(file_path).suffix.lower().lstrip(".")
        if ext in {"mp4", "mov", "webm", "mkv", "avi", "flv", "m4v", "ts", "gif"}:
            video_info = probe_video_file(file_path)
    return {
        "cachedModels": get_cached_models(),
        "u2netDir": str(get_u2net_dir()),
        "ffmpegAvailable": bool(shutil.which("ffmpeg")),
        "videoInfo": video_info,
    }


def handle_image(payload: dict) -> dict:
    started = time.time()
    file_path = str(payload.get("filePath") or "").strip()
    if not file_path or not os.path.isfile(file_path):
        die(f"找不到输入图片：{file_path}")

    model_name = str(payload.get("model") or "u2netp")
    only_mask = bool(payload.get("onlyMask", False))
    alpha_matting = bool(payload.get("alphaMatting", False))
    fg_thresh = int(payload.get("fgThreshold") or 240)
    bg_thresh = int(payload.get("bgThreshold") or 10)
    erode_size = int(payload.get("erodeSize") or 10)
    post_process = bool(payload.get("postProcessMask", False))
    bg_mode = str(payload.get("bgMode") or "transparent")
    bg_color = str(payload.get("bgColor") or "#ffffff")

    ensure_model_downloaded(model_name)
    emit_progress({"stage": "load", "percent": 20, "message": f"正在加载 {model_name} ONNX 模型..."})

    try:
        from PIL import Image, ImageOps
        from rembg import new_session, remove
    except Exception as exc:
        die(f"加载 rembg / PIL 依赖失败：{type(exc).__name__}: {exc}")

    session = new_session(model_name)
    emit_progress({"stage": "infer", "percent": 55, "message": "正在执行 AI 抠图推理..."})

    src = Image.open(file_path)
    src = ImageOps.exif_transpose(src).convert("RGBA")

    out = remove(
        src,
        session=session,
        only_mask=only_mask,
        alpha_matting=alpha_matting,
        alpha_matting_foreground_threshold=fg_thresh,
        alpha_matting_background_threshold=bg_thresh,
        alpha_matting_erode_size=erode_size,
        post_process_mask=post_process,
    )

    if not only_mask and bg_mode == "color":
        out = composite_bg(out.convert("RGBA"), bg_color)

    out_dir = make_output_dir()
    stem = Path(file_path).stem
    out_path = out_dir / f"{stem}_rembg_{int(time.time() * 1000)}.png"
    out.save(out_path, format="PNG")

    emit_progress({"stage": "done", "percent": 100, "message": "图片抠图完成"})
    return {
        "kind": "image",
        "outputPath": str(out_path),
        "width": out.width,
        "height": out.height,
        "sizeBytes": out_path.stat().st_size,
        "durationMs": int((time.time() - started) * 1000),
        "model": model_name,
        "hasAlpha": (not only_mask) and bg_mode == "transparent",
        "cachedModels": get_cached_models(),
    }


def compute_target_size(src_w: int, src_h: int, max_width: int) -> tuple[int, int]:
    if max_width > 0 and src_w > max_width:
        scale = max_width / float(src_w)
        w = int(round(src_w * scale))
        h = int(round(src_h * scale))
    else:
        w, h = src_w, src_h
    # Ensure even dimensions required by VP9 / VP8 / H.264
    w = max(2, w - (w % 2))
    h = max(2, h - (h % 2))
    return w, h


def handle_video(payload: dict) -> dict:
    started = time.time()
    file_path = str(payload.get("filePath") or "").strip()
    if not file_path or not os.path.isfile(file_path):
        die(f"找不到输入视频：{file_path}")

    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        die("未在 PATH 中找到 ffmpeg，无法进行视频逐帧抠图")

    model_name = str(payload.get("model") or "u2netp")
    output_format = str(payload.get("outputFormat") or "webm-vp9")
    start_time = max(0.0, float(payload.get("startTime") or 0.0))
    req_duration = max(0.0, float(payload.get("duration") or 0.0))
    target_fps = float(payload.get("fps") or 0.0)
    max_width = int(payload.get("maxWidth") or 720)
    keep_audio = bool(payload.get("keepAudio", True))
    only_mask = bool(payload.get("onlyMask", False))
    alpha_matting = bool(payload.get("alphaMatting", False))
    fg_thresh = int(payload.get("fgThreshold") or 240)
    bg_thresh = int(payload.get("bgThreshold") or 10)
    erode_size = int(payload.get("erodeSize") or 10)
    post_process = bool(payload.get("postProcessMask", False))
    bg_color = str(payload.get("bgColor") or "#00b140")

    vinfo = probe_video_file(file_path)
    src_w, src_h, src_fps, src_dur = vinfo["width"], vinfo["height"], vinfo["fps"], vinfo["duration"]
    out_w, out_h = compute_target_size(src_w, src_h, max_width)
    out_fps = target_fps if target_fps > 0 else min(src_fps, 60.0)
    if out_fps <= 0:
        out_fps = 24.0

    remaining_dur = max(0.1, src_dur - start_time) if src_dur > 0 else req_duration
    clip_dur = min(req_duration, remaining_dur) if (req_duration > 0 and remaining_dur > 0) else remaining_dur
    est_total = max(1, int(round(clip_dur * out_fps))) if clip_dur > 0 else 0

    ensure_model_downloaded(model_name)
    emit_progress({"stage": "load", "percent": 5, "message": f"正在加载 {model_name} ONNX 模型..."})

    try:
        from PIL import Image
        from rembg import new_session, remove
    except Exception as exc:
        die(f"加载 rembg / PIL 依赖失败：{type(exc).__name__}: {exc}")

    session = new_session(model_name)
    log(f"视频参数：{src_w}×{src_h}@{src_fps:.1f}fps -> 输出 {out_w}×{out_h}@{out_fps:.1f}fps，预计约 {est_total} 帧")

    out_dir = make_output_dir()
    stem = Path(file_path).stem
    ts = int(time.time() * 1000)

    is_seq = output_format == "png-seq"
    is_mp4 = output_format == "mp4-color"
    is_vp8 = output_format == "webm-vp8"

    if is_seq:
        out_path = out_dir / f"{stem}_frames_{ts}"
        out_path.mkdir(parents=True, exist_ok=True)
    elif is_mp4:
        out_path = out_dir / f"{stem}_rembg_{ts}.mp4"
    else:
        out_path = out_dir / f"{stem}_alpha_{ts}.webm"

    # Build FFmpeg decoder pipe -> raw RGB24 frames
    dec_cmd = [ffmpeg, "-hide_banner", "-loglevel", "error"]
    if start_time > 0:
        dec_cmd += ["-ss", f"{start_time:.3f}"]
    if req_duration > 0:
        dec_cmd += ["-t", f"{req_duration:.3f}"]
    dec_cmd += [
        "-i",
        file_path,
        "-vf",
        f"fps={out_fps:.3f},scale={out_w}:{out_h}:flags=lanczos",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-",
    ]

    # Build FFmpeg encoder pipe <- raw RGBA/RGB24 frames
    enc_cmd = None
    if not is_seq:
        in_pix = "rgb24" if is_mp4 else "rgba"
        enc_cmd = [
            ffmpeg,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "rawvideo",
            "-pix_fmt",
            in_pix,
            "-s",
            f"{out_w}x{out_h}",
            "-r",
            f"{out_fps:.3f}",
            "-i",
            "-",
        ]
        attach_audio = keep_audio and vinfo["hasAudio"]
        if attach_audio:
            if start_time > 0:
                enc_cmd += ["-ss", f"{start_time:.3f}"]
            if req_duration > 0:
                enc_cmd += ["-t", f"{req_duration:.3f}"]
            enc_cmd += ["-i", file_path, "-map", "0:v:0", "-map", "1:a:0?", "-shortest"]
        else:
            enc_cmd += ["-an"]

        if is_mp4:
            enc_cmd += [
                "-c:v",
                "libx264",
                "-preset",
                "medium",
                "-crf",
                "20",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
            ]
            if attach_audio:
                enc_cmd += ["-c:a", "aac", "-b:a", "192k"]
        elif is_vp8:
            # VP8 alpha WebM (yuva420p + auto-alt-ref 0 is required for alpha preservation)
            enc_cmd += [
                "-c:v",
                "libvpx",
                "-pix_fmt",
                "yuva420p",
                "-auto-alt-ref",
                "0",
                "-deadline",
                "realtime",
                "-cpu-used",
                "4",
                "-crf",
                "22",
                "-b:v",
                "2M",
            ]
            if attach_audio:
                enc_cmd += ["-c:a", "libopus", "-b:a", "128k"]
        else:
            # VP9 alpha WebM (yuva420p + auto-alt-ref 0 preserves true AlphaMode=1 channel)
            enc_cmd += [
                "-c:v",
                "libvpx-vp9",
                "-pix_fmt",
                "yuva420p",
                "-auto-alt-ref",
                "0",
                "-deadline",
                "realtime",
                "-cpu-used",
                "5",
                "-row-mt",
                "1",
                "-crf",
                "30",
                "-b:v",
                "0",
            ]
            if attach_audio:
                enc_cmd += ["-c:a", "libopus", "-b:a", "128k"]

        enc_cmd.append(str(out_path))

    dec_proc = None
    enc_proc = None
    frame_bytes = out_w * out_h * 3
    frames_done = 0
    infer_start = time.time()

    try:
        dec_proc = subprocess.Popen(dec_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        if enc_cmd:
            enc_proc = subprocess.Popen(enc_cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)

        assert dec_proc.stdout is not None
        while True:
            raw = dec_proc.stdout.read(frame_bytes)
            if not raw or len(raw) < frame_bytes:
                break

            img = Image.frombytes("RGB", (out_w, out_h), raw)
            matted = remove(
                img,
                session=session,
                only_mask=only_mask,
                alpha_matting=alpha_matting,
                alpha_matting_foreground_threshold=fg_thresh,
                alpha_matting_background_threshold=bg_thresh,
                alpha_matting_erode_size=erode_size,
                post_process_mask=post_process,
            )

            frames_done += 1

            if is_seq:
                if only_mask:
                    matted.save(out_path / f"frame_{frames_done:05d}.png", format="PNG")
                else:
                    matted.convert("RGBA").save(out_path / f"frame_{frames_done:05d}.png", format="PNG")
            else:
                assert enc_proc is not None and enc_proc.stdin is not None
                if is_mp4:
                    if only_mask:
                        frame_out = matted.convert("RGB")
                    else:
                        frame_out = composite_bg(matted.convert("RGBA"), bg_color)
                    enc_proc.stdin.write(frame_out.tobytes())
                else:
                    if only_mask:
                        rgba = matted.convert("RGBA")
                    else:
                        rgba = matted.convert("RGBA")
                    enc_proc.stdin.write(rgba.tobytes())

            elapsed = max(0.01, time.time() - infer_start)
            speed = frames_done / elapsed
            pct = int(min(97, (frames_done / est_total) * 95 + 5)) if est_total > 0 else 50
            eta = int(max(0, (est_total - frames_done) / speed)) if (est_total > frames_done and speed > 0) else 0
            emit_progress({
                "stage": "frames",
                "current": frames_done,
                "total": est_total,
                "percent": pct,
                "fps": round(speed, 2),
                "etaSec": eta,
                "message": f"逐帧抠图 {frames_done}/{est_total or '?'} 帧 · {speed:.1f} 帧/秒"
                + (f" · 预计剩余 {eta}s" if eta > 0 else ""),
            })

        if enc_proc and enc_proc.stdin:
            emit_progress({"stage": "encode", "percent": 98, "message": "正在封装最终视频文件..."})
            enc_proc.stdin.close()

        dec_err = dec_proc.stderr.read().decode("utf-8", errors="replace") if dec_proc.stderr else ""
        dec_code = dec_proc.wait()
        if dec_code != 0 and frames_done == 0:
            die(f"FFmpeg 解码失败: {dec_err.strip()}")

        if enc_proc:
            enc_err = enc_proc.stderr.read().decode("utf-8", errors="replace") if enc_proc.stderr else ""
            enc_code = enc_proc.wait()
            if enc_code != 0:
                die(f"FFmpeg 编码透明视频失败: {enc_err.strip()}")

        if frames_done == 0:
            die("未解码到任何视频帧，请检查起始时间或视频文件是否完整")

    finally:
        for p in (dec_proc, enc_proc):
            if p and p.poll() is None:
                try:
                    p.kill()
                except Exception:
                    pass

    if is_seq:
        size_bytes = sum(f.stat().st_size for f in out_path.glob("*.png"))
    else:
        size_bytes = out_path.stat().st_size if out_path.exists() else 0

    emit_progress({"stage": "done", "percent": 100, "message": f"视频抠图完成，共处理 {frames_done} 帧"})
    return {
        "kind": "video",
        "outputPath": str(out_path),
        "outputFormat": output_format,
        "width": out_w,
        "height": out_h,
        "fps": round(out_fps, 2),
        "framesProcessed": frames_done,
        "sizeBytes": size_bytes,
        "durationMs": int((time.time() - started) * 1000),
        "model": model_name,
        "hasAlpha": not is_mp4,
        "cachedModels": get_cached_models(),
    }


def handle_save_copy(payload: dict) -> dict:
    src_path = Path(str(payload.get("sourcePath") or "").strip())
    target_dir = Path(str(payload.get("targetDir") or "").strip())
    file_name = str(payload.get("fileName") or src_path.name).strip()
    if not src_path.exists():
        die(f"源文件不存在：{src_path}")
    if not target_dir.is_dir():
        die(f"目标目录不存在：{target_dir}")

    dest = target_dir / file_name
    stem = dest.stem
    suffix = dest.suffix
    counter = 1
    while dest.exists():
        dest = target_dir / f"{stem}_{counter}{suffix}"
        counter += 1

    if src_path.is_dir():
        shutil.copytree(src_path, dest)
    else:
        shutil.copy2(src_path, dest)

    return {"savedPath": str(dest)}


def main() -> None:
    raw = sys.stdin.read() or "{}"
    payload = json.loads(raw)
    action = str(payload.get("action") or "probe")

    if action == "probe":
        result = handle_probe(payload)
    elif action == "image":
        result = handle_image(payload)
    elif action == "video":
        result = handle_video(payload)
    elif action == "save_copy":
        result = handle_save_copy(payload)
    else:
        die(f"未知操作: {action}")

    print("__TOOLBOX_RESULT__:" + json.dumps(result, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as exc:
        die(f"执行失败: {type(exc).__name__}: {exc}")
