#!/usr/bin/env python3
"""
PatternMark å›¾æ ‡ç”Ÿæˆå™¨

é£Žæ ¼ï¼šæ¸…çˆ½æµ…è“ + å¤§ç•™ç™½ + åœ†è§’æ–¹ç³–ï¼ˆå‚è€ƒ adaptionlabs.ai çš„
#E9F4FA / #46A5D8 / #FAFAFA ä½“ç³»ï¼‰ï¼Œå•è‰²å¤§å—é¢ã€æ— æ–‡å­—ï¼Œ
16/32 å°å°ºå¯¸è‡ªåŠ¨åŽ»ç»†èŠ‚ï¼ˆåŽ»æŽ‰ä¸‹åˆ’æ¡ã€åŠ ç²—ç¬”ç”»ï¼‰ï¼Œä¿è¯ä»»åŠ¡æ é‡Œæ¸…æ¥šã€‚

ç”¨æ³•ï¼š
    python tools/make-icons.py preview                 # å››æ–¹æ¡ˆå¯¹æ¯”
    python tools/make-icons.py zoom                    # 16px æ”¾å¤§æ£€æŸ¥
    python tools/make-icons.py apply --concept ice-p   # å†™å…¥ icons/

ä¾èµ–ï¼šPillowã€numpy
"""
from __future__ import annotations

import argparse
import math
import os

import numpy as np
from PIL import Image, ImageDraw

# ---- é…è‰²ï¼ˆå‚è€ƒ adaptionlabs.ai ç«™ç‚¹è‰²ï¼Œä»…ä½œé£Žæ ¼å‚è€ƒï¼‰---------------------
ICE = (233, 244, 250)        # #E9F4FA
SKY = (70, 165, 216)         # #46A5D8
SKY_DEEP = (44, 130, 178)    # ç™½åº•ä¸Šçš„æ·±è“ï¼Œä¿è¯å¯¹æ¯”åº¦
SKY_LIGHT = (96, 172, 210)   # æ¬¡çº§è“ï¼ˆä¸‹åˆ’æ¡ï¼‰
SKY_SOFT = (169, 218, 240)   # è“åº•æ¸å˜èµ·ç‚¹
LINE = (219, 235, 244)

SS = 8  # è¶…é‡‡æ ·

CONCEPTS = {
    "ice-p": "å†°è“æ¸å˜åº• + è“è‰²å‡ ä½• Pï¼ˆæ¸…çˆ½ã€æœ‰å±‚æ¬¡ï¼ŒæŽ¨èï¼‰",
    "ice-ring": "ç™½åº• + æžæµ…æè¾¹ + è“è‰² Pï¼ˆæœ€å¹²å‡€ã€æœ€æŽ¥è¿‘ Adaption ç•™ç™½æ„Ÿï¼‰",
    "sky-p": "è“æ¸å˜æ–¹ç³– + ç™½è‰² Pï¼ˆå¯¹æ¯”æœ€å¼ºï¼Œæ·±è‰²å·¥å…·æ ä¹Ÿæ¸…æ¥šï¼‰",
    "line-p": "è“æè¾¹ + è“ P çš„çº¿æ€§å›¾æ ‡ï¼ˆè½»é‡ï¼Œåƒæ–°æ´¾ AI å·¥å…·ï¼‰",
}


# ----------------------------------------------------------------------
def linear_gradient(size: int, c0, c1, angle_deg: float) -> Image.Image:
    y, x = np.mgrid[0:size, 0:size].astype(np.float32)
    a = math.radians(angle_deg)
    t = x * math.cos(a) + y * math.sin(a)
    t = (t - t.min()) / max(t.max() - t.min(), 1e-6)
    arr = np.zeros((size, size, 3), np.float32)
    for i in range(3):
        arr[:, :, i] = c0[i] + (c1[i] - c0[i]) * t
    return Image.fromarray(arr.astype(np.uint8), "RGB")


def squircle_mask(size: int, n: float = 4.6) -> Image.Image:
    y, x = np.mgrid[0:size, 0:size].astype(np.float32)
    c = (size - 1) / 2.0
    nx = (x - c) / (size / 2.0)
    ny = (y - c) / (size / 2.0)
    return Image.fromarray((((np.abs(nx) ** n + np.abs(ny) ** n) <= 1.0) * 255).astype(np.uint8), "L")


def top_light(img: Image.Image, cx=0.30, cy=0.08, radius=0.9, strength=0.2) -> Image.Image:
    size = img.width
    y, x = np.mgrid[0:size, 0:size].astype(np.float32)
    d = np.sqrt((x - cx * size) ** 2 + (y - cy * size) ** 2) / (radius * size)
    glow = np.clip(1.0 - d, 0.0, 1.0) ** 2
    arr = np.array(img.convert("RGBA")).astype(np.float32)
    arr[:, :, :3] = arr[:, :, :3] + (255 - arr[:, :, :3]) * (glow[:, :, None] * strength)
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGBA")


def punch(layer: Image.Image, shape_fn) -> Image.Image:
    hole = Image.new("L", layer.size, 0)
    shape_fn(ImageDraw.Draw(hole))
    alpha = Image.composite(Image.new("L", layer.size, 0), layer.getchannel("A"), hole)
    layer.putalpha(alpha)
    return layer


def draw_p(layer: Image.Image, s: int, color, bar_color, *, bar: bool, weight: float = 1.0) -> None:
    """å‡ ä½• Pï¼šç«–ç¬” + åœ†è§’ç¢—å½¢ï¼ˆæŒ–ç©ºï¼‰ï¼Œå¯é€‰ä¸‹åˆ’æ¡"""
    stem_w = s * 0.150 * weight
    stem_x = s * 0.320
    top = s * 0.215
    bottom = s * 0.700 if bar else s * 0.750
    bowl_w = s * 0.295 * weight
    bowl_h = s * 0.260 * weight
    bowl_x = stem_x + stem_w * 0.36

    d = ImageDraw.Draw(layer)
    d.rounded_rectangle([stem_x, top, stem_x + stem_w, bottom], radius=stem_w / 2, fill=color)
    d.rounded_rectangle([bowl_x, top, bowl_x + bowl_w, top + bowl_h], radius=bowl_h / 2, fill=color)

    inset = bowl_h * 0.40
    punch(
        layer,
        lambda hd: hd.rounded_rectangle(
            [bowl_x + inset, top + inset, bowl_x + bowl_w - inset * 1.12, top + bowl_h - inset],
            radius=bowl_h,
            fill=255,
        ),
    )

    if bar:
        d = ImageDraw.Draw(layer)
        bar_w, bar_h = s * 0.415, s * 0.090
        bar_y = s * 0.800
        d.rounded_rectangle(
            [stem_x, bar_y, stem_x + bar_w, bar_y + bar_h], radius=bar_h / 2, fill=bar_color
        )


def glyph_layer(size: int, color, bar_color, bar: bool, weight: float) -> Image.Image:
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw_p(layer, size, color, bar_color, bar=bar, weight=weight)
    return layer


def make_icon(size: int, concept: str) -> Image.Image:
    s = size * SS
    small = size <= 20
    bar = not small
    weight = 1.16 if small else 1.0

    if concept in ("ice-p", "ice-ring"):
        if concept == "ice-p":
            bg = linear_gradient(s, (244, 250, 254), (186, 222, 241), 140)
            bg = top_light(bg, 0.32, 0.05, 0.95, 0.22)
        else:
            bg = linear_gradient(s, (255, 255, 255), (250, 252, 254), 140)
        icon = bg.convert("RGBA")
        icon.putalpha(squircle_mask(s))
        if concept == "ice-ring":
            ring = Image.new("RGBA", (s, s), (0, 0, 0, 0))
            ImageDraw.Draw(ring).rounded_rectangle(
                [2, 2, s - 3, s - 3], radius=s * 0.235, outline=(*LINE, 255),
                width=max(2, int(s * 0.016)),
            )
            icon.alpha_composite(ring)
        icon.alpha_composite(glyph_layer(s, (36, 118, 166, 255), (80, 160, 208, 255), bar, weight))
        return icon.resize((size, size), Image.LANCZOS)

    if concept == "sky-p":
        bg = linear_gradient(s, SKY_SOFT, (56, 143, 189), 135)
        bg = top_light(bg, 0.28, 0.05, 0.85, 0.3)
        icon = bg.convert("RGBA")
        icon.putalpha(squircle_mask(s))
        icon.alpha_composite(glyph_layer(s, (255, 255, 255, 255), (255, 255, 255, 235), bar, weight))
        return icon.resize((size, size), Image.LANCZOS)

    if concept == "line-p":
        icon = Image.new("RGBA", (s, s), (0, 0, 0, 0))
        ring_w = max(3, int(s * 0.060))
        ImageDraw.Draw(icon).rounded_rectangle(
            [ring_w / 2, ring_w / 2, s - ring_w / 2, s - ring_w / 2],
            radius=s * 0.245, outline=(*SKY, 255), width=ring_w,
        )
        icon.putalpha(Image.composite(icon.getchannel("A"), Image.new("L", (s, s), 0), squircle_mask(s)))

        inner = int(s * 0.70)
        inner = inner - (inner % SS)
        glyph = glyph_layer(inner, (*SKY_DEEP, 255), (*SKY_LIGHT, 255), bar, weight)
        icon.alpha_composite(glyph, ((s - inner) // 2, (s - inner) // 2))
        return icon.resize((size, size), Image.LANCZOS)

    raise SystemExit("unknown concept: " + concept)


# ----------------------------------------------------------------------
def build_preview(out_path: str) -> None:
    pad, cell = 26, 196
    keys = list(CONCEPTS)
    width = pad * 2 + len(keys) * (cell + pad)
    height = 620
    sheet = Image.new("RGB", (width, height), (255, 255, 255))
    d = ImageDraw.Draw(sheet)

    d.text((pad, 14), "PatternMark icons  |  light toolbar  |  152 / 48 / 32 / 16 px", fill=(40, 40, 40))
    for i, key in enumerate(keys):
        x = pad + i * (cell + pad)
        big = make_icon(152, key)
        sheet.paste(big, (x + (cell - 152) // 2, 40), big)
        sx = x + 8
        for sz in (48, 32, 16):
            ic = make_icon(sz, key)
            sheet.paste(ic, (sx, 206), ic)
            sx += ic.width + 14
        d.text((x + 4, 262), key, fill=(20, 20, 20))
        d.text((x + 4, 280), CONCEPTS[key][:30], fill=(110, 110, 110))

    y0 = 320
    d.rectangle([0, y0, width, height], fill=(32, 33, 36))
    d.text((pad, y0 + 12), "dark toolbar (#202124)", fill=(205, 205, 205))
    for i, key in enumerate(keys):
        x = pad + i * (cell + pad)
        for j, sz in enumerate((88, 48, 32, 16)):
            ic = make_icon(sz, key)
            sheet.paste(ic, (x + 10 + j * 100, y0 + 50), ic)

    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    sheet.save(out_path)
    print("preview ->", out_path, sheet.size)


def build_zoom(out_path: str, size: int = 16, scale: int = 8) -> None:
    keys = list(CONCEPTS)
    tile = size * scale
    sheet = Image.new("RGB", (len(keys) * (tile + 20) + 20, tile + 40), (246, 248, 250))
    x = 20
    for key in keys:
        ic = make_icon(size, key).resize((tile, tile), Image.NEAREST)
        sheet.paste(ic, (x, 20), ic)
        x += tile + 20
    sheet.save(out_path)
    print("zoom ->", out_path)


def apply_concept(concept: str, out_dir: str) -> None:
    os.makedirs(out_dir, exist_ok=True)
    for size in (16, 32, 48, 128):
        path = os.path.join(out_dir, f"icon{size}.png")
        make_icon(size, concept).save(path)
        print("wrote", path)


def main() -> None:
    ap = argparse.ArgumentParser(description="PatternMark icon generator")
    ap.add_argument("action", choices=["preview", "apply", "zoom"])
    ap.add_argument("--concept", default="ice-p", choices=sorted(CONCEPTS))
    ap.add_argument("--out", default="_preview/icons-preview.png")
    ap.add_argument("--dir", default="icons")
    args = ap.parse_args()

    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    if args.action == "preview":
        build_preview(os.path.join(root, args.out))
    elif args.action == "zoom":
        build_zoom(os.path.join(root, "_preview/zoom16.png"))
    else:
        apply_concept(args.concept, os.path.join(root, args.dir))


if __name__ == "__main__":
    main()
