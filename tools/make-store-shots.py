#!/usr/bin/env python3
"""
生成 Chrome Web Store 用的 1280x800 截图（3 张）。

源图来自 docs/screenshots/：
  reading.png（网页阅读，3200x1800）
  pdf.png（PDF 阅读器）
  popup.png（单词本，800x1240）

用法：python tools/make-store-shots.py
输出：docs/screenshots/store-1.png ... store-3.png
"""
from __future__ import annotations

import os

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOTS = os.path.join(ROOT, "docs", "screenshots")
W, H = 1280, 800


def corner_color(img: Image.Image) -> tuple:
    px = img.convert("RGB").load()
    return px[2, 2]


def fit_with_bars(src: Image.Image, size=(W, H)) -> Image.Image:
    """按宽/高适配后居中，用图片角落的颜色补边，看不出黑边"""
    tw, th = size
    scale = min(tw / src.width, th / src.height)
    new = src.resize((max(1, round(src.width * scale)), max(1, round(src.height * scale))), Image.LANCZOS)
    canvas = Image.new("RGB", size, corner_color(src))
    canvas.paste(new, ((tw - new.width) // 2, (th - new.height) // 2))
    return canvas


def gradient(size, top, bottom) -> Image.Image:
    w, h = size
    arr = np.zeros((h, w, 3), np.float32)
    for i in range(3):
        arr[:, :, i] = np.linspace(top[i], bottom[i], h)[:, None]
    return Image.fromarray(arr.astype(np.uint8), "RGB")


def rounded(img: Image.Image, radius: int) -> Image.Image:
    mask = Image.new("L", img.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, img.width - 1, img.height - 1], radius=radius, fill=255)
    out = img.convert("RGBA")
    out.putalpha(mask)
    return out


def popup_scene() -> Image.Image:
    canvas = gradient((W, H), (238, 244, 249), (214, 228, 240))
    popup = Image.open(os.path.join(SHOTS, "popup.png")).convert("RGB")
    scale = 720 / popup.height
    popup = popup.resize((round(popup.width * scale), 720), Image.LANCZOS)
    popup = rounded(popup, 18)

    # 阴影
    shadow = Image.new("RGBA", (popup.width + 80, popup.height + 80), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle(
        [40, 46, popup.width + 40, popup.height + 46], radius=18, fill=(15, 23, 42, 70)
    )
    shadow = shadow.filter(ImageFilter.GaussianBlur(18))
    x = (W - popup.width) // 2
    y = (H - popup.height) // 2
    canvas = canvas.convert("RGBA")
    canvas.alpha_composite(shadow, (x - 40, y - 40))
    canvas.alpha_composite(popup, (x, y))
    return canvas.convert("RGB")


def main() -> None:
    reading = Image.open(os.path.join(SHOTS, "reading.png"))
    fit_with_bars(reading).save(os.path.join(SHOTS, "store-1.png"))

    pdf = Image.open(os.path.join(SHOTS, "pdf.png"))
    fit_with_bars(pdf).save(os.path.join(SHOTS, "store-2.png"))

    popup_scene().save(os.path.join(SHOTS, "store-3.png"))

    for name in ("store-1.png", "store-2.png", "store-3.png"):
        path = os.path.join(SHOTS, name)
        im = Image.open(path)
        print(name, im.size, "%.0f KB" % (os.path.getsize(path) / 1024))


if __name__ == "__main__":
    main()
