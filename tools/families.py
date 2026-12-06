#!/usr/bin/env python3
"""
Colour of the warm (hue 10–65°) and green (65–200°) pixels of a frame, split by brightness.

    python3 tools/families.py public/ref/straws.png captures/straws.png

For each image and each value band (dark / mid / light / pale), prints the share of the frame,
mean hue (deg), saturation and mean sRGB. compare.py gives one average per family; this shows
where along the tone scale a render departs from the film (e.g. lit faces too saturated while the
shadows are right). Requires Pillow.
"""
import colorsys
import sys

from PIL import Image

BANDS = [('dark', 0.0, 0.3), ('mid', 0.3, 0.6), ('light', 0.6, 0.85), ('pale', 0.85, 1.01)]
FAMILIES = [('warm', 10 / 360, 65 / 360), ('green', 65 / 360, 200 / 360), ('violet', 220 / 360, 320 / 360)]


def stats(path, neutral=False):
    """{(family, band): (share %, hue deg, saturation, mean rgb)}; neutral adds the unsaturated pixels as 'grey'."""
    im = Image.open(path).convert('RGB').resize((400, 225))
    px = [(p, *colorsys.rgb_to_hsv(p[0] / 255, p[1] / 255, p[2] / 255)) for p in im.getdata()]
    out = {}
    for fam, h0, h1 in FAMILIES + ([('grey', 0, 0)] if neutral else []):
        for band, v0, v1 in BANDS:
            sel = []
            for p, h, s, v in px:
                if (s <= 0.12 if fam == 'grey' else h0 <= h < h1 and s > 0.12) and v0 <= v < v1:
                    sel.append((p, h, s))
            if len(sel) < 20:
                continue
            n = len(sel)
            out[(fam, band)] = (100 * n / len(px), 360 * sum(q[1] for q in sel) / n, sum(q[2] for q in sel) / n,
                                tuple(round(sum(q[0][c] for q in sel) / n) for c in range(3)))
    return out


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    a, b = stats(sys.argv[1]), stats(sys.argv[2])
    print('family band    | ref: share%  hue  sat  rgb            | render: share%  hue  sat  rgb')
    for fam, _, _ in FAMILIES:
        for band, _, _ in BANDS:
            k = (fam, band)
            if k not in a and k not in b:
                continue
            fmt = lambda s: f'{s[0]:5.1f} {s[1]:5.1f} {s[2]:.2f} {str(s[3]):16}' if s else ' ' * 35
            print(f'{fam:6} {band:6} | {fmt(a.get(k))} | {fmt(b.get(k))}')


if __name__ == '__main__':
    main()
