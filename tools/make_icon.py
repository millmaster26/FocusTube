# Regenerates icons/icon{16,32,48,128}.png. Usage: python3 tools/make_icon.py icons [seed]

import sys
from PIL import Image, ImageDraw, ImageFilter

K = 8
N = 128 * K
out = sys.argv[1]


def hexrgb(h):
    return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))


def lerp(a, b, t):
    return tuple(round(a[j] + (b[j] - a[j]) * t) for j in range(3))


def soft_lights(lights, blur):
    layer = Image.new("RGBA", (N, N), (0, 0, 0, 0))
    for cx, cy, r, col, op in lights:
        disc = Image.new("RGBA", (N, N), (0, 0, 0, 0))
        ImageDraw.Draw(disc).ellipse([(cx - r) * K, (cy - r) * K, (cx + r) * K, (cy + r) * K], fill=hexrgb(col) + (int(255 * op),))
        layer = Image.alpha_composite(layer, disc)
    # Blur premultiplied so the transparent background doesn't bleed dark halos into the lights.
    return layer.convert("RGBa").filter(ImageFilter.GaussianBlur(blur * K)).convert("RGBA")


# Background bokeh: scattered at random, in all sizes, some tucked behind the button's edges,
# so it reads as out-of-focus light rather than a neat frame. Dim and soft so the button leads.
import random
rng = random.Random(int(sys.argv[2]) if len(sys.argv) > 2 else 7)  # 7 = the chosen layout
palette = ["#FF0033", "#FF3366", "#FF4F8B", "#FF7AA8", "#FFB3CB", "#C2185B"]
placed = []
while len(placed) < 17:
    r = rng.choice([4, 5, 6, 7, 8, 10, 12, 14])
    cx, cy = rng.uniform(4, 124), rng.uniform(4, 124)
    if any((cx - px) ** 2 + (cy - py) ** 2 < ((r + pr) * 0.75) ** 2 for px, py, pr, _, _ in placed):
        continue  # loose spacing: lights may touch, but not pile up
    if 34 < cx < 94 and 44 < cy < 84:
        continue  # nothing fully hidden in the middle of the button
    placed.append((cx, cy, r, rng.choice(palette), rng.uniform(0.25, 0.5)))
lights = soft_lights(placed, 3.0)

# The sharp YouTube-style button, red to pink, in front.
x, y, w, h = 18, 32, 92, 64
grad = Image.new("RGBA", (N, N))
gd = ImageDraw.Draw(grad)
a, b = hexrgb("#FF0033"), hexrgb("#FF4F8B")
for i in range(2 * N):
    t = min(max((i / K - (x + y)) / (w + h), 0), 1)
    gd.line([(i, 0), (0, i)], fill=lerp(a, b, t) + (255,), width=2)
mask = Image.new("L", (N, N), 0)
ImageDraw.Draw(mask).rounded_rectangle([x * K, y * K, (x + w) * K, (y + h) * K], radius=h * 0.29 * K, fill=255)
button = Image.new("RGBA", (N, N), (0, 0, 0, 0))
button.paste(grad, (0, 0), mask)

# Play triangle with softened corners.
s = 28
cx, cy = x + w / 2 + s * 0.06, y + h / 2
pts = [((cx - s * .38) * K, (cy - s * .5) * K), ((cx + s * .55) * K, cy * K), ((cx - s * .38) * K, (cy + s * .5) * K)]
d = ImageDraw.Draw(button)
d.polygon(pts, fill="white")
d.line(pts + [pts[0]], fill="white", width=int(s * .12 * K), joint="curve")
for px, py in pts:
    rr = s * .06 * K
    d.ellipse([px - rr, py - rr, px + rr, py + rr], fill="white")

icon = Image.alpha_composite(lights, button)
for size in (16, 32, 48, 128):
    icon.resize((size, size), Image.LANCZOS).save(f"{out}/icon{size}.png")
icon.resize((512, 512), Image.LANCZOS).save(f"{out}/preview512.png")
print("ok")
