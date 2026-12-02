#!/usr/bin/env python
"""Generate the MiniIDE icon set.

Design: a dark rounded square (IDE chrome) holding two opposing angle brackets
with a text caret between them — reads as "code" rather than "document".

Run from the repo root:  python tools/make_icon.py
"""
from __future__ import annotations

import os
import struct
from io import BytesIO

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

S = 1024  # master canvas
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "src-tauri", "icons")

# ---------------------------------------------------------------- palette ----
BG_TOP = np.array([59, 74, 128])      # deep indigo
BG_BOT = np.array([22, 27, 48])       # near-black navy
ACCENT = (94, 234, 212)               # teal caret
GLYPH = (246, 248, 252)               # off-white brackets
BRIGHT = (255, 196, 87)               # amber caret (warmer alternative)


def rounded_mask(size: int, radius: int) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(mask)
    d.rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
    return mask


def diagonal_gradient(size: int, top: np.ndarray, bot: np.ndarray) -> Image.Image:
    y, x = np.mgrid[0:size, 0:size]
    t = (x + y) / (2.0 * (size - 1))
    t = t ** 0.85  # bias towards the lighter end
    rgb = top[None, None, :] * (1 - t[..., None]) + bot[None, None, :] * t[..., None]
    return Image.fromarray(rgb.astype(np.uint8), "RGB").convert("RGBA")


def thick_polyline(draw: ImageDraw.ImageDraw, points, width: int, fill) -> None:
    """A polyline with round caps/joins, drawn as filled circles + quads."""
    r = width / 2.0
    for (x, y) in points:
        draw.ellipse((x - r, y - r, x + r, y + r), fill=fill)
    for a, b in zip(points, points[1:]):
        dx, dy = b[0] - a[0], b[1] - a[1]
        length = (dx * dx + dy * dy) ** 0.5 or 1.0
        nx, ny = -dy / length * r, dx / length * r
        draw.polygon(
            [(a[0] + nx, a[1] + ny), (b[0] + nx, b[1] + ny), (b[0] - nx, b[1] - ny), (a[0] - nx, a[1] - ny)],
            fill=fill,
        )


def build_master() -> Image.Image:
    canvas = diagonal_gradient(S, BG_TOP, BG_BOT)

    # subtle top highlight so the tile does not read as flat black
    glow = Image.new("L", (S, S), 0)
    ImageDraw.Draw(glow).ellipse((-S * 0.25, -S * 0.55, S * 1.25, S * 0.55), fill=70)
    glow = glow.filter(ImageFilter.GaussianBlur(S * 0.06))
    canvas = Image.composite(Image.new("RGBA", (S, S), (255, 255, 255, 255)), canvas, glow.point(lambda v: int(v * 0.35)))

    draw = ImageDraw.Draw(canvas)

    stroke = int(S * 0.085)

    # left angle bracket
    thick_polyline(draw, [(S * 0.415, S * 0.265), (S * 0.245, S * 0.5), (S * 0.415, S * 0.735)], stroke, GLYPH)
    # right angle bracket
    thick_polyline(draw, [(S * 0.585, S * 0.265), (S * 0.755, S * 0.5), (S * 0.585, S * 0.735)], stroke, GLYPH)

    # caret between the brackets
    caret_w = int(S * 0.075)
    caret_top, caret_bot = int(S * 0.315), int(S * 0.685)
    draw.rounded_rectangle(
        (S * 0.5 - caret_w / 2, caret_top, S * 0.5 + caret_w / 2, caret_bot),
        radius=caret_w / 2,
        fill=BRIGHT,
    )

    mask = rounded_mask(S, int(S * 0.225))
    canvas.putalpha(mask)
    return canvas


def resized(img: Image.Image, size: int) -> Image.Image:
    return img.resize((size, size), Image.LANCZOS)


def write_ico(master: Image.Image, path: str) -> None:
    sizes = [16, 24, 32, 48, 64, 128, 256]
    frames = [resized(master, s) for s in sizes]
    frames[-1].save(path, format="ICO", sizes=[(s, s) for s in sizes], append_images=frames[:-1])


def write_icns(master: Image.Image, path: str) -> None:
    """Minimal ICNS writer: type/length/png chunks."""
    chunks = []
    for icns_type, size in [("ic07", 128), ("ic08", 256), ("ic09", 512), ("ic10", 1024)]:
        buf = BytesIO()
        resized(master, size).save(buf, format="PNG")
        data = buf.getvalue()
        chunks.append(icns_type.encode("ascii") + struct.pack(">I", len(data) + 8) + data)
    body = b"".join(chunks)
    with open(path, "wb") as f:
        f.write(b"icns" + struct.pack(">I", len(body) + 8) + body)


def main() -> None:
    os.makedirs(OUT, exist_ok=True)
    master = build_master()

    master.save(os.path.join(OUT, "icon.png"))
    resized(master, 512).save(os.path.join(OUT, "128x128@2x.png"))
    for name, size in [
        ("32x32.png", 32),
        ("64x64.png", 64),
        ("128x128.png", 128),
        ("Square30x30Logo.png", 30),
        ("Square44x44Logo.png", 44),
        ("Square71x71Logo.png", 71),
        ("Square89x89Logo.png", 89),
        ("Square107x107Logo.png", 107),
        ("Square142x142Logo.png", 142),
        ("Square150x150Logo.png", 150),
        ("Square284x284Logo.png", 284),
        ("Square310x310Logo.png", 310),
        ("StoreLogo.png", 50),
    ]:
        resized(master, size).save(os.path.join(OUT, name))

    write_ico(master, os.path.join(OUT, "icon.ico"))
    write_icns(master, os.path.join(OUT, "icon.icns"))

    # Titlebar / web asset, referenced from index.html.
    favicon = os.path.join(os.path.dirname(OUT), "..", "public")
    os.makedirs(favicon, exist_ok=True)
    resized(master, 64).save(os.path.join(favicon, "favicon.png"))

    print("wrote icons to", OUT)


if __name__ == "__main__":
    main()
