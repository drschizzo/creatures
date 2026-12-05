#!/usr/bin/env python3
"""
Frame-against-frame comparison of a render with a reference frame from the film.

    python3 tools/compare.py public/ref/crest.png captures/crest.png [--diff out.png]

Both images are resized to 800x450. Prints:
  - luminance percentiles (10/30/50/70/90/98): overall tone curve / contrast;
  - background samples (top corners, top centre), mean RGB: backdrop and vignette;
  - colour families (hue window, saturated pixels): count, mean hue (deg), saturation, value;
  - near-white pixels: count and mean RGB (milky parts);
  - mean absolute difference per channel (only meaningful once the framing matches).
With --diff, writes the two frames side by side above their absolute difference.
Requires Pillow.
"""
import colorsys
import statistics as st
import sys

from PIL import Image, ImageChops, ImageStat

FAMILIES = {  # name: (hue min, hue max) in [0, 1]
    'orange': (0.04, 0.14),
    'green': (0.25, 0.5),
    'purple': (0.65, 0.85),
}


def load(path):
    return Image.open(path).convert('RGB').resize((800, 450))


def tones(im):
    lum = sorted(im.convert('L').getdata())
    n = len(lum)
    return [lum[int(n * q)] for q in (0.1, 0.3, 0.5, 0.7, 0.9, 0.98)]


def colours(im):
    px = [colorsys.rgb_to_hsv(*(c / 255 for c in p)) for p in im.resize((400, 225)).getdata()]
    out = {}
    for name, (h0, h1) in FAMILIES.items():
        sel = [p for p in px if h0 < p[0] < h1 and p[1] > 0.18 and p[2] > 0.15]
        out[name] = (len(sel), *((round(st.mean(p[i] for p in sel) * (360 if i == 0 else 1), 2) if sel else 0) for i in range(3)))
    whites = [p for p in px if p[1] < 0.12 and p[2] > 0.6]
    out['white'] = (len(whites), round(st.mean(p[2] for p in whites) * 255) if whites else 0)
    return out


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    if len(args) < 2:
        sys.exit(__doc__)
    ref, ren = load(args[0]), load(args[1])
    print('tones 10/30/50/70/90/98')
    print('  ref   ', tones(ref))
    print('  render', tones(ren))
    print('background mean RGB (ref | render)')
    for name, box in [('top-left', (0, 0, 60, 40)), ('top-right', (740, 0, 800, 40)), ('top', (370, 0, 430, 20))]:
        a = [round(x) for x in ImageStat.Stat(ref.crop(box)).mean]
        b = [round(x) for x in ImageStat.Stat(ren.crop(box)).mean]
        print(f'  {name:9}', a, '|', b)
    print('colour families: count, hue deg, sat, value  (white: count, value 0-255)')
    cr, cn = colours(ref), colours(ren)
    for k in cr:
        print(f'  {k:6} ref', cr[k], ' render', cn[k])
    diff = ImageChops.difference(ref, ren)
    print('mean abs diff RGB', [round(x, 1) for x in ImageStat.Stat(diff).mean])
    if '--diff' in sys.argv:
        out = sys.argv[sys.argv.index('--diff') + 1]
        sheet = Image.new('RGB', (1600, 900))
        sheet.paste(ref, (0, 0))
        sheet.paste(ren, (800, 0))
        sheet.paste(diff.point(lambda v: min(255, v * 3)).resize((800, 450)), (400, 450))
        sheet.save(out)
        print('wrote', out)


if __name__ == '__main__':
    main()
