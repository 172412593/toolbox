# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow", "numpy"]
# ///

from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter


def squircle_sdf(x: np.ndarray, y: np.ndarray, cx: float, cy: float, rx: float, ry: float, n: float = 4.6) -> np.ndarray:
    """Continuous curvature superellipse signed distance approximation (Apple-style squircle)."""
    dx = np.abs(x - cx) / rx
    dy = np.abs(y - cy) / ry
    val = (dx**n + dy**n) ** (1.0 / n)
    return (val - 1.0) * min(rx, ry)


def rounded_box_sdf(x: np.ndarray, y: np.ndarray, cx: float, cy: float, hw: float, hh: float, r: float) -> np.ndarray:
    qx = np.abs(x - cx) - (hw - r)
    qy = np.abs(y - cy) - (hh - r)
    outside = np.hypot(np.maximum(qx, 0.0), np.maximum(qy, 0.0))
    inside = np.minimum(np.maximum(qx, qy), 0.0)
    return outside + inside - r


def smoothstep(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def composite_layer(base_rgb: np.ndarray, base_a: np.ndarray, rgb: np.ndarray, alpha: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    a = np.clip(alpha, 0.0, 1.0)[..., None]
    out_a = a[..., 0] + base_a * (1.0 - a[..., 0])
    safe_a = np.where(out_a > 1e-6, out_a, 1.0)[..., None]
    out_rgb = (rgb * a + base_rgb * base_a[..., None] * (1.0 - a)) / safe_a
    return out_rgb, out_a


def gaussian_blur_array(arr: np.ndarray, radius: float) -> np.ndarray:
    img = Image.fromarray(np.clip(arr * 255.0, 0, 255).astype(np.uint8), mode="L")
    blurred = img.filter(ImageFilter.GaussianBlur(radius=radius))
    return np.asarray(blurred, dtype=np.float32) / 255.0


def render_master_icon(size: int = 1024) -> Image.Image:
    # Coordinate grid in [0, 1024]
    coords = np.linspace(0.5, size - 0.5, size, dtype=np.float32)
    xx, yy = np.meshgrid(coords, coords)
    cx = cy = size * 0.5

    rgb = np.zeros((size, size, 3), dtype=np.float32)
    alpha = np.zeros((size, size), dtype=np.float32)

    # Subtle brushed aluminum micro-grain (horizontally stretched)
    rng = np.random.default_rng(42)
    grain_small = rng.normal(0.0, 1.0, (size, size // 6)).astype(np.float32)
    grain = np.repeat(grain_small, 6, axis=1)
    if grain.shape[1] < size:
        grain = np.pad(grain, ((0, 0), (0, size - grain.shape[1])), mode="edge")
    else:
        grain = grain[:, :size]
    grain = gaussian_blur_array(np.clip(grain * 0.15 + 0.5, 0.0, 1.0), 0.7) - 0.5

    # 1. Outer Apple-style continuous squircle chassis (uniform architectural bezel)
    chassis_r = size * 0.442
    d_chassis = rounded_box_sdf(xx, yy, cx, cy, chassis_r, chassis_r, size * 0.205)
    chassis_mask = np.clip(0.5 - d_chassis / 1.4, 0.0, 1.0)

    # Soft grounding shadow beneath outer squircle (very subtle, stays inside canvas)
    d_outer_shadow = rounded_box_sdf(
        xx, yy, cx, cy + size * 0.016, chassis_r * 0.992, chassis_r * 0.992, size * 0.202
    )
    outer_shadow = gaussian_blur_array((d_outer_shadow < 0).astype(np.float32), radius=size * 0.020)
    rgb, alpha = composite_layer(rgb, alpha, np.zeros((size, size, 3), dtype=np.float32), outer_shadow * 0.40)

    # Obsidian anodized aluminum metallic fill with overhead softbox reflection
    ny = np.clip((yy - (cy - chassis_r)) / (2.0 * chassis_r), 0.0, 1.0)
    nx = (xx - cx) / chassis_r
    softbox = np.exp(-((nx * 1.15) ** 2 + ((ny - 0.06) * 1.9) ** 2))

    bg_r = 0.065 + (1.0 - ny) * 0.075 + softbox * 0.095 + grain * 0.028
    bg_g = 0.066 + (1.0 - ny) * 0.076 + softbox * 0.098 + grain * 0.028
    bg_b = 0.076 + (1.0 - ny) * 0.088 + softbox * 0.112 + grain * 0.030
    chassis_rgb = np.stack([bg_r, bg_g, bg_b], axis=-1)

    # Precision outer chamfer bevel (bright specular top rim, subtle side/bottom reflection)
    rim_band = np.exp(-((d_chassis + 3.2) / 2.2) ** 2)
    top_weight = smoothstep(0.65, 0.0, ny) * 0.42 + smoothstep(0.65, 1.0, ny) * 0.08 + 0.07
    chassis_rgb += (rim_band * top_weight)[..., None]

    # Secondary inner dark chamfer groove right inside the bright rim
    inner_groove = np.exp(-((d_chassis + 10.0) / 3.5) ** 2)
    chassis_rgb *= (1.0 - inner_groove * 0.28)[..., None]

    rgb, alpha = composite_layer(rgb, alpha, np.clip(chassis_rgb, 0.0, 1.0), chassis_mask)

    # 2. Recessed Precision Instrument Cavity (milled well inside the obsidian body)
    tray_half = size * 0.315
    tray_r = size * 0.078
    d_tray = rounded_box_sdf(xx, yy, cx, cy, tray_half, tray_half, tray_r)
    tray_mask = np.clip(0.5 - d_tray / 1.4, 0.0, 1.0)

    # Bottom rim catch-light just outside the milled tray cavity
    d_tray_rim = rounded_box_sdf(xx, yy, cx, cy - 3.5, tray_half + 1.5, tray_half + 1.5, tray_r + 1.5)
    tray_catch = np.clip(0.5 - d_tray_rim / 1.4, 0.0, 1.0) * (1.0 - tray_mask) * smoothstep(0.35, 0.95, ny)
    rgb, alpha = composite_layer(rgb, alpha, np.ones((size, size, 3), dtype=np.float32), tray_catch * 0.15)

    # Dark recessed tray interior with top ambient occlusion shadow
    tray_ny = np.clip((yy - (cy - tray_half)) / (2.0 * tray_half), 0.0, 1.0)
    tray_base = np.stack([
        np.full((size, size), 0.032, dtype=np.float32) + tray_ny * 0.018,
        np.full((size, size), 0.033, dtype=np.float32) + tray_ny * 0.018,
        np.full((size, size), 0.040, dtype=np.float32) + tray_ny * 0.022,
    ], axis=-1)

    # Recessed inner shadow along top and sides of cavity
    cavity_ao = gaussian_blur_array((d_tray > 0).astype(np.float32), radius=size * 0.016)
    cavity_top_ao = gaussian_blur_array(
        (rounded_box_sdf(xx, yy, cx, cy + size * 0.014, tray_half, tray_half, tray_r) > 0).astype(np.float32),
        radius=size * 0.022,
    )
    tray_base *= (1.0 - cavity_ao * 0.45 - cavity_top_ao * 0.35)[..., None]
    rgb, alpha = composite_layer(rgb, alpha, np.clip(tray_base, 0.0, 1.0), tray_mask)

    # 3. Four Precision 2x2 Tactile Modules inside the tray
    offset = size * 0.146
    mod_half = size * 0.126
    mod_r = size * 0.042

    modules = [
        ("tl", cx - offset, cy - offset),
        ("tr", cx + offset, cy - offset),
        ("bl", cx - offset, cy + offset),
        ("br", cx + offset, cy + offset),
    ]

    for kind, mcx, mcy in modules:
        d_mod = rounded_box_sdf(xx, yy, mcx, mcy, mod_half, mod_half, mod_r)
        mod_mask = np.clip(0.5 - d_mod / 1.4, 0.0, 1.0)

        # Contact & elevation drop shadow inside tray
        d_sh = rounded_box_sdf(xx, yy, mcx, mcy + size * 0.016, mod_half * 0.98, mod_half * 0.98, mod_r)
        sh_blur = gaussian_blur_array((d_sh < 0).astype(np.float32), radius=size * 0.018)
        rgb, alpha = composite_layer(
            rgb, alpha, np.zeros((size, size, 3), dtype=np.float32), sh_blur * tray_mask * 0.65
        )

        m_ny = np.clip((yy - (mcy - mod_half)) / (2.0 * mod_half), 0.0, 1.0)
        m_nx = (xx - mcx) / mod_half

        if kind in ("tl", "br"):
            # Elevated Satin Brushed Pearl-Silver Anodized Aluminum Keycap
            base_v = 0.95 - m_ny * 0.165 - (m_nx**2) * 0.025 + grain * 0.022
            if kind == "br":
                base_v -= 0.04  # subtle depth hierarchy
            mod_rgb = np.stack([base_v, base_v, base_v + 0.012], axis=-1)

            # Top specular bevel highlight
            bevel = np.exp(-((d_mod + 3.0) / 2.2) ** 2)
            top_bevel = smoothstep(0.55, 0.0, m_ny)
            bot_shade = smoothstep(0.55, 1.0, m_ny)
            mod_rgb += (bevel * top_bevel * 0.22)[..., None]
            mod_rgb -= (bevel * bot_shade * 0.24)[..., None]

            # Subtle recessed tactile detail on each silver module
            if kind == "tl":
                # Minimal machined circular concave dimple (Braun/Apple tactile indent)
                dist_dot = np.hypot(xx - (mcx - mod_half * 0.44), yy - (mcy - mod_half * 0.44))
                dot_mask = np.clip((9.5 - dist_dot) / 1.4, 0.0, 1.0)
                mod_rgb *= (1.0 - dot_mask * 0.20)[..., None]
            else:
                # Minimal precision engraved '>' chevron (developer execution symbol)
                def seg_sdf(px, py, ax, ay, bx, by):
                    pax, pay = px - ax, py - ay
                    bax, bay = bx - ax, by - ay
                    h = np.clip((pax * bax + pay * bay) / (bax * bax + bay * bay), 0.0, 1.0)
                    return np.hypot(pax - bax * h, pay - bay * h)

                s = mod_half * 0.30
                x_left = mcx - s * 0.55
                x_tip = mcx + s * 0.65
                d_top = seg_sdf(xx, yy, x_left, mcy - s * 0.85, x_tip, mcy)
                d_bot = seg_sdf(xx, yy, x_left, mcy + s * 0.85, x_tip, mcy)
                d_chev = np.minimum(d_top, d_bot) - mod_half * 0.088
                chev_mask = np.clip(0.5 - d_chev / 1.3, 0.0, 1.0)

                d_top_c = seg_sdf(xx, yy - 3.0, x_left, mcy - s * 0.85, x_tip, mcy)
                d_bot_c = seg_sdf(xx, yy - 3.0, x_left, mcy + s * 0.85, x_tip, mcy)
                d_chev_c = np.minimum(d_top_c, d_bot_c) - mod_half * 0.088
                chev_catch = np.clip(0.5 - d_chev_c / 1.3, 0.0, 1.0) * (1.0 - chev_mask)

                mod_rgb = mod_rgb * (1.0 - chev_mask[..., None] * 0.72) + chev_catch[..., None] * 0.26

            rgb, alpha = composite_layer(rgb, alpha, np.clip(mod_rgb, 0.0, 1.0), mod_mask)

        elif kind == "tr":
            # Dark Smoked-Glass Precision Optical Tile + Warm Amber Leica/Dieter Rams LED
            g_base = 0.085 + (1.0 - m_ny) * 0.058 + grain * 0.012
            mod_rgb = np.stack([g_base, g_base + 0.002, g_base + 0.012], axis=-1)

            # Diagonal subtle glass reflection across upper-left corner
            diag = smoothstep(0.16, -0.36, m_nx * 0.55 + (m_ny - 0.36))
            mod_rgb += (diag * 0.05)[..., None]

            # Crisp rim specular
            bevel = np.exp(-((d_mod + 2.8) / 2.0) ** 2)
            mod_rgb += (bevel * (smoothstep(0.65, 0.0, m_ny) * 0.28 + 0.05))[..., None]

            # Machined circular lens bezel ring
            dist_c = np.hypot(xx - mcx, yy - mcy)
            ring_r = mod_half * 0.44
            ring_band = np.exp(-((dist_c - ring_r) / 2.8) ** 2)
            mod_rgb += (ring_band * (0.14 + smoothstep(0.6, 0.0, m_ny) * 0.16))[..., None]

            # Warm Amber Optical Micro-LED core + tight refined optical bloom
            led_r = mod_half * 0.24
            led_core = np.clip((led_r - dist_c) / 1.6, 0.0, 1.0)
            led_hotspot = np.exp(-((dist_c / (led_r * 0.52)) ** 2))
            led_bloom = np.exp(-((dist_c / (mod_half * 0.44)) ** 2))
            led_wide = np.exp(-((dist_c / (mod_half * 0.74)) ** 2))

            amber_bloom = np.stack([
                led_bloom * 0.68 + led_wide * 0.13,
                led_bloom * 0.33 + led_wide * 0.05,
                led_bloom * 0.03 + led_wide * 0.005,
            ], axis=-1)
            mod_rgb += amber_bloom

            led_rgb = np.stack([
                np.full((size, size), 1.0, dtype=np.float32),
                0.58 + led_hotspot * 0.38,
                0.10 + led_hotspot * 0.58,
            ], axis=-1)
            mod_rgb = mod_rgb * (1.0 - led_core[..., None]) + led_rgb * led_core[..., None]

            rgb, alpha = composite_layer(rgb, alpha, np.clip(mod_rgb, 0.0, 1.0), mod_mask)

        elif kind == "bl":
            # Machined Dark Gunmetal Module with 3 Precision Horizontal Grip Grooves
            gm = 0.135 + (1.0 - m_ny) * 0.070 + grain * 0.022
            mod_rgb = np.stack([gm, gm + 0.002, gm + 0.012], axis=-1)

            bevel = np.exp(-((d_mod + 2.8) / 2.0) ** 2)
            mod_rgb += (bevel * (smoothstep(0.6, 0.0, m_ny) * 0.24 + 0.04))[..., None]
            mod_rgb -= (bevel * smoothstep(0.65, 1.0, m_ny) * 0.12)[..., None]

            # 3 precision milled horizontal grooves
            groove_hw = mod_half * 0.52
            groove_hh = mod_half * 0.055
            for gy_off in (-mod_half * 0.32, 0.0, mod_half * 0.32):
                d_g = rounded_box_sdf(xx, yy, mcx, mcy + gy_off, groove_hw, groove_hh, groove_hh * 0.95)
                g_mask = np.clip(0.5 - d_g / 1.2, 0.0, 1.0)
                d_g_bot = rounded_box_sdf(xx, yy, mcx, mcy + gy_off - 3.0, groove_hw, groove_hh, groove_hh * 0.95)
                g_catch = np.clip(0.5 - d_g_bot / 1.2, 0.0, 1.0) * (1.0 - g_mask)
                mod_rgb = mod_rgb * (1.0 - g_mask[..., None] * 0.65) + g_catch[..., None] * 0.14

            rgb, alpha = composite_layer(rgb, alpha, np.clip(mod_rgb, 0.0, 1.0), mod_mask)

    rgba = np.concatenate(
        [
            np.clip(rgb * 255.0, 0, 255).astype(np.uint8),
            np.clip(alpha * 255.0, 0, 255).astype(np.uint8)[..., None],
        ],
        axis=-1,
    )
    return Image.fromarray(rgba, mode="RGBA")


def main() -> None:
    out_dir = Path("resources")
    out_dir.mkdir(parents=True, exist_ok=True)

    master = render_master_icon(1024)
    icon_512 = master.resize((512, 512), Image.Resampling.LANCZOS)
    icon_512.save(out_dir / "icon.png", format="PNG", optimize=True)

    ico_sizes = [(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)]
    master.save(out_dir / "icon.ico", format="ICO", sizes=ico_sizes)
    print("Rendered resources/icon.png (512x512) and resources/icon.ico (multi-size)")


if __name__ == "__main__":
    main()
