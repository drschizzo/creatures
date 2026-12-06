#!/usr/bin/env python3
"""
Pixel difference between two captures of the same view (see tools/bench.js).

    python3 tools/imgdiff.py before-helix after-helix [sheet-name]

Names are files of captures/ without the extension. Prints the mean and the largest difference
per channel (0-255) and the share of pixels that differ by more than 2 and by more than 8;
with a third name, writes captures/<sheet-name>.png (the difference × 8). Requires Pillow.
"""
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageStat

CAPTURES = Path(__file__).resolve().parent.parent / 'captures'


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    a, b = (Image.open(CAPTURES / f'{n}.png').convert('RGB') for n in sys.argv[1:3])
    if a.size != b.size:
        print('sizes differ', a.size, b.size, '(second resized)')
        b = b.resize(a.size)
    d = ImageChops.difference(a, b)
    h = d.convert('L').histogram()
    n = sum(h)
    print(sys.argv[1], 'vs', sys.argv[2], a.size,
          'mean', [round(x, 3) for x in ImageStat.Stat(d).mean],
          'max', [e[1] for e in d.getextrema()],
          f'>2: {100 * sum(h[3:]) / n:.3f}%  >8: {100 * sum(h[9:]) / n:.3f}%')
    if len(sys.argv) > 3:
        d.point(lambda v: min(255, v * 8)).save(CAPTURES / f'{sys.argv[3]}.png')


if __name__ == '__main__':
    main()
