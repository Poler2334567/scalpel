"""Draws Scalpel's icon and writes Scalpel.icns. Run again after changing the drawing."""
import math, pathlib, subprocess, tempfile
from PIL import Image, ImageChops, ImageDraw, ImageFilter

N = 2048; k = N / 1024  # drawn at twice the size, on a 1024 grid
def layer(): im = Image.new("RGBA", (N, N)); return im, ImageDraw.Draw(im)
def poly(d, pts, fill): d.polygon([(x * k, y * k) for x, y in pts], fill=fill)
def fade(top, bottom):
    g = Image.new("RGBA", (1, 256)); g.putdata([tuple(int(p + (q - p) * i / 255) for p, q in zip(top, bottom)) + (255,) for i in range(256)]); return g.resize((N, N))

plate = Image.new("L", (N, N)); ImageDraw.Draw(plate).rounded_rectangle([100 * k, 100 * k, 924 * k, 924 * k], 186 * k, fill=255)
art = fade((58, 67, 76), (17, 20, 23)); d = ImageDraw.Draw(art)

# a cube, cut through, the right piece slid away
E, C = 262, (432, 610); X, Y, Z = (.866 * E, -.5 * E), (-.866 * E, -.5 * E), (0, E)
def at(x, y, z): return tuple(C[i] + X[i] * x + Y[i] * y + Z[i] * z for i in (0, 1))
def box(x0, x1, top, left, right):
    poly(d, [at(x0, 0, 0), at(x1, 0, 0), at(x1, 1, 0), at(x0, 1, 0)], top)
    poly(d, [at(x0, 0, 0), at(x0, 1, 0), at(x0, 1, 1), at(x0, 0, 1)], left)
    poly(d, [at(x0, 0, 0), at(x1, 0, 0), at(x1, 0, 1), at(x0, 0, 1)], right)
box(.74, 1.16, (226, 220, 104), (255, 122, 51), (150, 145, 46))
box(0, .58, (226, 220, 104), (190, 184, 70), (150, 145, 46))

# the scalpel: u along it from the tip, v across
tip, a = at(.66, .30, .10), math.radians(-52)
def s(u, v): return tip[0] + u * math.cos(a) - v * math.sin(a), tip[1] + u * math.sin(a) + v * math.cos(a)
def part(pts, fill): poly(d, [s(*p) for p in pts], fill)
knife, d = layer()
part([(150, -17), (215, -17), (215, 34), (150, 34)], (126, 136, 145))
part([(200, -26), (222, -34), (470, -34), (486, -18), (486, 30), (470, 46), (222, 46), (200, 38)], (196, 204, 211))
part([(200, 14), (486, 14), (486, 30), (470, 46), (222, 46), (200, 38)], (150, 160, 169))
for u in range(240, 340, 20): part([(u, -34), (u + 9, -34), (u + 9, 46), (u, 46)], (92, 101, 109))
part([(376, -34), (398, -34), (398, 46), (376, 46)], (255, 122, 51))
edge = [(0, 0), (30, 26), (66, 45), (110, 56), (165, 58)]
part(edge + [(165, 40), (108, 38), (60, 26)], (255, 255, 255))
part([(165, 40), (108, 38), (60, 26), (0, 0), (40, -8), (165, -24)], (203, 212, 219))

shade = Image.new("RGBA", (N, N)); shade.putalpha(knife.getchannel("A").filter(ImageFilter.GaussianBlur(16 * k)).point(lambda v: v * 6 // 10))
art.alpha_composite(ImageChops.offset(shade, int(-14 * k), int(20 * k))); art.alpha_composite(knife); art.putalpha(plate)
icon = art.resize((1024, 1024), Image.LANCZOS)
with tempfile.TemporaryDirectory() as t:
    folder = pathlib.Path(t) / "Scalpel.iconset"; folder.mkdir()
    for n in (16, 32, 128, 256, 512):
        for f, end in ((1, ""), (2, "@2x")): icon.resize((n * f, n * f), Image.LANCZOS).save(folder / f"icon_{n}x{n}{end}.png")
    subprocess.run(["iconutil", "-c", "icns", str(folder), "-o", str(pathlib.Path(__file__).parent / "Scalpel.icns")], check=True)
