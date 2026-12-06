#!/usr/bin/env python3
"""
Fits the grade of a shot (FinishShader in src/post.ts: slope / offset / power per channel) on
the film frame.

    python3 tools/fitgrade.py public/ref/straws.png captures/straws-ungraded.png

The capture must be taken with the grade at identity (set the render.grade* values of the shot
back to 1 / 0 from the console, or comment them out in src/shots.ts, then capture). Prints the
values to paste into the shot's `render` block and the colours before / after.

Method: both frames are split into the same populations as tools/families.py — hue family (warm,
green, violet, plus the unsaturated pixels: whites and backdrop) × brightness band — and the mean
colour of each population of the render is paired with the mean colour of the same population of
the film. The three numbers of the CDL are then fitted per channel on those pairs by least
squares, weighted by the size of the populations, inside narrow bounds: a colourist's
correction, not a way to paint the film over the render. Pairing populations rather than whole
histograms keeps the fit meaningful when the framing differs (more shadow or more backdrop in
one frame than in the other); a population missing from either frame is ignored. The top
corners, where both frames show the bare backdrop, are paired too, so that a correction meant
for the material cannot tint the backdrop. With --colours the unsaturated populations are left
out (when the whites or greys of the two frames are different things, not a different grade).
Requires Pillow.
"""
import sys

from PIL import Image, ImageStat

from families import BANDS, FAMILIES, stats

# Top corners (fractions of the frame) and the weight of each, in % of the frame like the populations.
CORNERS = {'top-left': (0, 0, 0.075, 0.09), 'top-right': (0.925, 0, 1, 0.09)}
CORNER_WEIGHT = 6.0


def corners(path):
    """Mean colour of each top corner that shows bare backdrop (flat and unsaturated), else nothing."""
    im = Image.open(path).convert('RGB')
    out = {}
    for name, (x0, y0, x1, y1) in CORNERS.items():
        st = ImageStat.Stat(im.crop((int(x0 * im.width), int(y0 * im.height), int(x1 * im.width), int(y1 * im.height))))
        if max(st.stddev) < 6 and max(st.mean) - min(st.mean) < 0.12 * max(st.mean):
            out[('bg', name)] = (CORNER_WEIGHT, 0, 0, tuple(round(v) for v in st.mean))
    return out

BOUNDS = {'slope': (0.85, 1.2), 'offset': (-0.04, 0.04), 'power': (0.85, 1.25)}


def cdl(x, slope, offset, power):
    return min(1.0, max(0.0, x * slope + offset)) ** power


def fit_channel(pairs):
    """Coordinate descent on (slope, offset, power) within BOUNDS; a small pull towards identity."""
    p = {'slope': 1.0, 'offset': 0.0, 'power': 1.0}
    total = sum(w for _, _, w in pairs)

    def cost(q):
        e = sum(w * (cdl(x, q['slope'], q['offset'], q['power']) - y) ** 2 for x, y, w in pairs) / total
        return e + 0.0005 * ((q['slope'] - 1) ** 2 + (10 * q['offset']) ** 2 + (q['power'] - 1) ** 2)

    best = cost(p)
    step = {'slope': 0.08, 'offset': 0.02, 'power': 0.1}
    for _ in range(80):
        for k in p:
            for sgn in (-1, 1):
                q = dict(p)
                q[k] = min(BOUNDS[k][1], max(BOUNDS[k][0], p[k] + sgn * step[k]))
                c = cost(q)
                if c < best:
                    best, p = c, q
        step = {k: v * 0.85 for k, v in step.items()}
    return p


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    if len(args) < 2:
        sys.exit(__doc__)
    ref, ren = stats(args[0], neutral=True), stats(args[1], neutral=True)
    ref.update(corners(args[0]))
    ren.update(corners(args[1]))
    # --colours: leave the unsaturated populations out (when whites or backdrop differ in kind, not in grade).
    families = [n for n, _, _ in FAMILIES] + ([] if '--colours' in sys.argv else ['grey'])
    keys = [(f, b) for f in families for b, _, _ in BANDS if (f, b) in ref and (f, b) in ren and min(ref[(f, b)][0], ren[(f, b)][0]) >= 0.3]
    keys += [k for k in ref if k[0] == 'bg' and k in ren]
    fits = []
    for c in range(3):
        # Weight: the smaller of the two shares, so a population that is marginal in either frame counts little.
        pairs = [(ren[k][3][c] / 255, ref[k][3][c] / 255, min(ren[k][0], ref[k][0])) for k in keys]
        fits.append(fit_channel(pairs))
    print('population          film rgb         render rgb       graded rgb')
    err0 = err1 = 0.0
    for k in keys:
        g = tuple(round(255 * cdl(ren[k][3][c] / 255, fits[c]['slope'], fits[c]['offset'], fits[c]['power'])) for c in range(3))
        w = min(ren[k][0], ref[k][0])
        err0 += w * sum(abs(ren[k][3][c] - ref[k][3][c]) for c in range(3)) / 3
        err1 += w * sum(abs(g[c] - ref[k][3][c]) for c in range(3)) / 3
        print(f'  {k[0]:6} {k[1]:9}  {str(ref[k][3]):16} {str(ren[k][3]):16} {g}')
    w = sum(min(ren[k][0], ref[k][0]) for k in keys)
    print(f'weighted mean error: {err0 / w:.1f} -> {err1 / w:.1f} levels')
    r = lambda v: round(v, 3)
    print('paste into the shot (src/shots.ts):')
    print('  ' + ', '.join(
        [f'gradeSlope{n}: {r(fits[c]["slope"])}' for c, n in enumerate('RGB')]
        + [f'gradeOffset{n}: {r(fits[c]["offset"])}' for c, n in enumerate('RGB')]
        + [f'gradePower{n}: {r(fits[c]["power"])}' for c, n in enumerate('RGB')]))


if __name__ == '__main__':
    main()
