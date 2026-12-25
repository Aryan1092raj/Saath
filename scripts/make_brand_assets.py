"""Make Saath's social image and icon set from code, in the Ember colours.

Writes into client/public:
  og-image.png             1200x630 link preview (Open Graph / Twitter)
  apple-touch-icon.png     180x180, full bleed (iOS rounds the corners itself)
  icon-192.png, icon-512.png            rounded square, like favicon.svg
  icon-maskable-512.png    full bleed with the mark inside the safe zone (Android)
  favicon-32.png, favicon.ico (16, 32, 48)

The mark is drawn from the same shapes as client/public/favicon.svg (two speech
bubbles, orange for you and amber for them, overlapping). Needs Pillow; run with
the system Python, not the backend venv:

    python3 scripts/make_brand_assets.py
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "client" / "public"

BG = (0x14, 0x0E, 0x0B)
SURFACE = (0x22, 0x18, 0x13)
PRIMARY = (0xFF, 0x6A, 0x1A)
ACCENT = (0xFF, 0xC4, 0x6B)
TEXT = (0xFB, 0xF1, 0xE8)
TEXT_2 = (0xD0, 0xC6, 0xBD)  # --text-2 (76% text) flattened on the background

SS = 4  # supersampling for smooth edges

FONT_DIRS = [Path("/usr/share/fonts"), Path("/usr/local/share/fonts"), Path.home() / ".fonts",
             Path("/Library/Fonts"), Path("/System/Library/Fonts"), Path("C:/Windows/Fonts")]


def find_font(*names: str) -> Path | None:
    for d in FONT_DIRS:
        if not d.is_dir():
            continue
        for name in names:
            hits = sorted(d.rglob(name))
            if hits:
                return hits[0]
    return None


def font(size: int, *names: str) -> ImageFont.ImageFont:
    path = find_font(*names)
    if path:
        return ImageFont.truetype(str(path), size)
    print(f"note: none of {names} found, using Pillow's default font", file=sys.stderr)
    return ImageFont.load_default(size=size)


# ---------------- the mark ----------------


def mark(size: int, background: str = "rounded", inset: float = 0.0) -> Image.Image:
    """The Saath mark at `size` px. background: "rounded" (like favicon.svg), "full" or "none".
    inset shrinks the drawing toward the centre (0.1 = 10% margin each side) for maskable icons."""
    big = size * SS
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if background == "rounded":
        d.rounded_rectangle([0, 0, big - 1, big - 1], radius=round(big * 14 / 64), fill=BG)
    elif background == "full":
        d.rectangle([0, 0, big, big], fill=BG)

    scale = big * (1 - 2 * inset) / 64
    off = big * inset

    def p(x: float, y: float) -> tuple[float, float]:
        return (off + x * scale, off + y * scale)

    def circle_box(cx: float, cy: float, r: float) -> list[float]:
        (x0, y0), (x1, y1) = p(cx - r, cy - r), p(cx + r, cy + r)
        return [x0, y0, x1, y1]

    # The overlap of the two bubbles, filled amber (the SVG's clip-path).
    a = Image.new("L", (big, big), 0)
    b = Image.new("L", (big, big), 0)
    ImageDraw.Draw(a).ellipse(circle_box(24, 29, 14.5), fill=255)
    ImageDraw.Draw(b).ellipse(circle_box(40, 35, 14.5), fill=255)
    lens = ImageChops.multiply(a, b)
    img.paste(Image.new("RGBA", (big, big), ACCENT + (255,)), (0, 0), lens)

    w = max(1, round(4.5 * scale))

    def bubble(cx: float, cy: float, tail: list[tuple[float, float]], colour: tuple[int, int, int]) -> None:
        d.ellipse(circle_box(cx, cy, 14.5), outline=colour, width=w)
        pts = [p(x, y) for x, y in tail]
        d.line(pts, fill=colour, width=w, joint="curve")
        for x, y in (pts[0], pts[-1]):  # round caps
            d.ellipse([x - w / 2, y - w / 2, x + w / 2, y + w / 2], fill=colour)

    bubble(24, 29, [(14.5, 39.5), (10, 49), (21, 42.6)], PRIMARY)
    bubble(40, 35, [(49.5, 45.5), (54, 55), (43, 48.6)], ACCENT)
    return img.resize((size, size), Image.LANCZOS)


# ---------------- the social image ----------------


def lerp(c1: tuple[int, int, int], c2: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    t = max(0.0, min(1.0, t))
    return tuple(round(a + (b - a) * t) for a, b in zip(c1, c2))  # type: ignore[return-value]


def glow(size: tuple[int, int], centre: tuple[int, int], radius: int, colour: tuple[int, int, int], alpha: int) -> Image.Image:
    layer = Image.new("RGBA", size, (0, 0, 0, 0))
    cx, cy = centre
    ImageDraw.Draw(layer).ellipse([cx - radius, cy - radius, cx + radius, cy + radius], fill=colour + (alpha,))
    return layer.filter(ImageFilter.GaussianBlur(radius // 2))


def halftone(w: int, h: int) -> Image.Image:
    """A ribbon of halftone dots sweeping across the right side, orange into amber."""
    big = Image.new("RGBA", (w * 2, h * 2), (0, 0, 0, 0))
    d = ImageDraw.Draw(big)
    step = 17
    for gy in range(-step, h + step, step):
        for gx in range(-step, w + step, step):
            x = gx + (step / 2 if (gy // step) % 2 else 0)
            y = gy
            # Ribbon centre line: a gentle wave across the image, rising to the right.
            centre = h * 0.80 - (x / w) * h * 0.55 + math.sin(x / w * math.pi * 1.6) * h * 0.10
            band = math.exp(-(((y - centre) / (h * 0.16)) ** 2))
            fade = max(0.0, min(1.0, (x - w * 0.50) / (w * 0.26)))  # keep the text side clear
            t = band * fade
            if t < 0.06:
                continue
            r = 0.5 + t * 5.6
            colour = lerp(PRIMARY, ACCENT, (x - w * 0.45) / (w * 0.55))
            a = round(70 + 185 * t)
            d.ellipse([(x - r) * 2, (y - r) * 2, (x + r) * 2, (y + r) * 2], fill=colour + (a,))
    return big.resize((w, h), Image.LANCZOS)


def og_image(path: Path) -> None:
    w, h = 1200, 630
    img = Image.new("RGBA", (w, h), BG + (255,))
    img.alpha_composite(glow((w, h), (1080, -40), 420, PRIMARY, 46))
    img.alpha_composite(glow((w, h), (60, 700), 380, ACCENT, 26))
    img.alpha_composite(halftone(w, h))

    left = 84
    m = mark(132, background="none")
    img.alpha_composite(m, (left - 10, 92))

    display = font(170, "InterDisplay-Bold.otf", "SpaceGrotesk-Bold.ttf", "Inter-Bold.otf", "DejaVuSans-Bold.ttf")
    body = font(40, "Inter-Medium.otf", "DejaVuSans.ttf")
    small = font(24, "Inter-SemiBold.otf", "DejaVuSans-Bold.ttf")
    d = ImageDraw.Draw(img)

    word_y = 236
    d.text((left - 6, word_y), "Saath", font=display, fill=TEXT)
    word_w = d.textlength("Saath", font=display)

    # साथ ("together") beside the wordmark, when a Devanagari font and text shaping are here.
    deva = find_font("FreeSansBold.ttf", "NotoSansDevanagari-Bold.ttf", "Lohit-Devanagari.ttf")
    from PIL import features

    if deva and features.check("raqm"):
        hindi = ImageFont.truetype(str(deva), 64)
        d.text((left + word_w + 22, word_y + 78), "साथ", font=hindi, fill=ACCENT)

    tag = ["Talk to your family in their language,", "in your own voice."]
    for i, line in enumerate(tag):
        d.text((left, 440 + i * 52), line, font=body, fill=TEXT_2)

    label = "LIVE TRANSLATED FAMILY CALLS"
    d.rounded_rectangle([left, 581, left + 32, 585], radius=2, fill=PRIMARY)
    lx = left + 48
    for ch in label:  # letter-spaced caps
        d.text((lx, 568), ch, font=small, fill=ACCENT)
        lx += d.textlength(ch, font=small) + 3.2

    img.convert("RGB").save(path, optimize=True)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    og_image(OUT / "og-image.png")
    mark(180, background="full", inset=0.08).convert("RGB").save(OUT / "apple-touch-icon.png", optimize=True)
    mark(192).save(OUT / "icon-192.png", optimize=True)
    mark(512).save(OUT / "icon-512.png", optimize=True)
    mark(512, background="full", inset=0.14).convert("RGB").save(OUT / "icon-maskable-512.png", optimize=True)
    mark(32).save(OUT / "favicon-32.png", optimize=True)
    mark(256).save(OUT / "favicon.ico", sizes=[(16, 16), (32, 32), (48, 48)])
    for name in ("og-image.png", "apple-touch-icon.png", "icon-192.png", "icon-512.png", "icon-maskable-512.png",
                 "favicon-32.png", "favicon.ico"):
        f = OUT / name
        print(f"{f.relative_to(ROOT)}  {f.stat().st_size / 1024:.1f} KB")


if __name__ == "__main__":
    main()
