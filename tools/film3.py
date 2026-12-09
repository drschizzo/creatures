#!/usr/bin/env python3
"""The third presentation film: colour, light through the flesh, and every combination.

    python3 tools/film3.py            writes tools/film3_cast.json and tools/film3_cut.json

Then, in the page (dev server): await import('/tools/film.js'); creatureFilm.batch('/tools/film3_cast.json')
(or creatureFilm.batch('/tools/film3_cast.json', /^w01/, true) for framing stills), and
python3 tools/film_edit.py tools/film3_cut.json captures/out/creature-machine-3.mp4.

Against the first two films: every clip is lit against the light — the studio turned to the
camera, the key high and a little behind the subject, a strong back light — so thin parts glow
through, on dark backdrops tinted to each palette (a complementary hue). Element pairs are shown
all 78 of them (each element alone on the diagonal, every pair above it), bodies in a fast run.
"""
import json
import random
from pathlib import Path

ROOT = Path(__file__).resolve().parent
LOOK = {'density': 1.45, 'elementSize': 1.5, 'lumpiness': 1.75, 'variety': 1}
PALETTES = ['lavande', 'corail', 'orange', 'pastel', 'cobalt', 'citron', 'lagon', 'jade', 'corolle', 'nacre', 'calice', 'peche']
BODIES = ['cluster', 'lobed', 'globes', 'pebble', 'chain', 'serpent', 'spiral', 'arch', 'star', 'coral', 'club', 'trunk', 'sheet']
BODY_LABELS = {'cluster': 'Cluster', 'lobed': 'Lobes', 'globes': 'Globes', 'pebble': 'Pebble', 'chain': 'Chain', 'serpent': 'Serpent', 'spiral': 'Spiral', 'arch': 'Arch', 'star': 'Star', 'coral': 'Coral', 'club': 'Club', 'trunk': 'Trunk', 'sheet': 'Sheet'}
ELEMENTS = ['straws', 'cups', 'heap', 'knobs', 'drums', 'frills', 'fingers', 'beads', 'spines', 'fur', 'rods', 'scales']
ELEMENT_LABELS = {'straws': 'Tubes', 'cups': 'Cups', 'heap': 'Cup heap', 'knobs': 'Ball stalks', 'drums': 'Stacked discs', 'frills': 'Frills', 'fingers': 'Fingers', 'beads': 'Beads', 'spines': 'Spines', 'fur': 'Fur', 'rods': 'Rods', 'scales': 'Scales'}
COUNTS = {'cluster': (3, 10), 'lobed': (1, 7), 'globes': (1, 6), 'pebble': (1, 5), 'chain': (2, 7), 'serpent': (1, 5), 'spiral': (1, 3), 'star': (3, 10), 'coral': (2, 7), 'sheet': (3, 8)}

# Dark backdrops, one per palette: a deep hue set against the creature's colours.
# The most colourful palettes, for the random draws (lavande and nacre are mostly white).
VIVID = [p for p in PALETTES if p not in ('lavande', 'nacre')]

BACKDROPS = {
    'lavande': '#3a3462', 'corail': '#173f52', 'orange': '#1b3a5a', 'pastel': '#3b2c5e', 'cobalt': '#4a2c52',
    'citron': '#20504a', 'lagon': '#35577a', 'jade': '#24443f', 'corolle': '#5a3a6a', 'nacre': '#2c4058',
    'calice': '#2a3f60', 'peche': '#43305e',
}


def backdrop(palette, x=0.75):
    h = BACKDROPS[palette].lstrip('#')
    r, g, b = (int(h[i:i + 2], 16) for i in (0, 2, 4))
    return [f'#{h}', '#%02x%02x%02x' % (r * 12 // 100, g * 12 // 100, b * 12 // 100), x]


# Against the light (studio frame, the camera on +Z): the key high, on the left and a little
# behind the subject, a strong back light on the right, some ambient so faces turned to the lens
# are not black; deeper scattering so the light crosses thin parts.
BACKLIT_RENDER = {'keyX': -4, 'keyY': 5, 'keyZ': -2.2, 'keyLight': 6.5, 'backLight': 4, 'environment': 0.6, 'gradeSat': 1.1, 'exposure': 1.06}
BACKLIT_STUDIO = {'back': 1.3, 'ambient': 0.5}
BACKLIT_SSS = {'uSsMfp': 0.07, 'uSssThrough': 1.3}


def creature(seed, body, elements, palette, layout=None, count=None, trunk=None):
    return {'seed': seed, 'archetype': 'hybride', 'body': body, 'elements': list(elements), 'layout': layout, 'count': count, 'trunk': trunk,
            'parents': None, 'sizes': None, 'shares': None, 'palette': palette, **LOOK}


def clip(name, params, size, seconds=2.6, r=(10.5, 9.3), az=(10, 22), el=(10, 13), warm=4, target=(0, 0, 0), target_to=None, fov=20, yaw=0, bx=0.75, render=None, motes=0.2, **extra):
    """One clip lit against the light. Distances in world units (every creature fits 4.4 across)."""
    cam = {'relative': False, 'target': list(target), 'from': {'r': r[0], 'az': az[0], 'el': el[0]}, 'to': {'r': r[1], 'az': az[1], 'el': el[1]}, 'fov': fov}
    if target_to:
        cam['targetTo'] = list(target_to)
    return {'name': name, 'params': params, 'seconds': seconds, 'size': list(size), 'warm': warm, 'cam': cam,
            'light': {'yaw': yaw}, 'render': {**BACKLIT_RENDER, 'backdropX': bx, **(render or {})}, 'studio': BACKLIT_STUDIO, 'sss': BACKLIT_SSS,
            'backdrop': backdrop(params['palette'], bx), 'motion': {'motes': motes}, **extra}


HD, TILE3, TILE4, SQ = (1920, 1080), (640, 360), (480, 270), (360, 360)
cast, cut = [], []


def solo(name, params, dur=2.6, swing=1, caption=None, label=None, **kw):
    a = kw.pop('az0', 10 * swing)
    kw.setdefault('az', (a, a + 16 * swing))
    cast.append(clip(name, params, HD, seconds=dur + 0.3, bx=0.75 if swing > 0 else 0.25, **kw))
    seg = {'kind': 'solo', 'clip': name, 'dur': dur}
    if caption:
        seg['caption'] = caption
    if label:
        seg['label'] = label
    cut.append(seg)
    return seg


def grid(name, cols, rows, creatures, size, r, dur=3.4, labels=None, caption=None):
    names = []
    for k, p in enumerate(creatures):
        n = f'{name}-{k:02d}'
        cast.append(clip(n, p, size, seconds=dur + 0.3, r=r, az=(18, 32), el=(12, 12), warm=3, motes=0.1))
        names.append(n)
    seg = {'kind': 'grid', 'cols': cols, 'rows': rows, 'clips': names, 'dur': dur, 'gutter': 3}
    if labels:
        seg['labels'] = labels
    if caption:
        seg['caption'] = caption
        seg['captionTop'] = True
    cut.append(seg)


rnd = random.Random(3033)
decks = {}


def deal(key, items, k=1):
    """Draws from a shuffled deck, so every item shows up about as often as the others."""
    out = []
    while len(out) < k:
        d = decks.setdefault(key, [])
        if not d:
            d.extend(rnd.sample(items, len(items)))
        x = d.pop()
        if x not in out:
            out.append(x)
        else:
            d.insert(0, x)
    return out


def anything(seed, body=None, k=None):
    body = body or deal('body', BODIES)[0]
    k = k or rnd.choices([2, 3], [0.5, 0.5])[0]
    els = deal('el', ELEMENTS, k)
    count = rnd.randint(*COUNTS[body]) if body in COUNTS and rnd.random() < 0.5 else None
    return creature(seed, body, els, deal('pal', VIVID)[0], count=count)


# ---- the cut ------------------------------------------------------------------------------
# Opening: the owner's coral spiral comes out of the dark, against the light; the title over it.
cast.append(clip('w01-open', creature(972549910, 'spiral', ['fur', 'drums', 'straws'], 'corail'), HD, seconds=7.3, r=(13.5, 8.6), az=(-6, 18), el=(4, 12), motes=0.3))
cut.append({'kind': 'solo', 'clip': 'w01-open', 'dur': 7.0, 'fog': 2.6, 'milk': [0, 0, 0], 'title': {'text': 'Creature Machine', 'at': 2.6, 'out': 6.2}})
# Close: the light through the flesh.
solo('w02-macro', creature(21, 'serpent', ['frills', 'spines'], 'corolle', count=4), dur=2.8, r=(5.6, 4.6), az0=-20, target=(0.3, 0.4, 0), render={'aperture': 1.6})
solo('w03-macro', creature(31, 'sheet', ['cups', 'fingers'], 'lagon', count=6), dur=2.8, swing=-1, r=(6.2, 5.2), el=(22, 26), target=(0, 0.5, 0), render={'aperture': 1.6})
solo('w04-macro', creature(5, 'spiral', ['beads', 'fur'], 'citron', count=2), dur=2.8, r=(6, 5), target=(0, 0.6, 0), render={'aperture': 1.6})
# The twelve elements, each alone on the same body.
grid('w05-el', 4, 3, [creature(77 + k, 'globes', [e], PALETTES[(k * 5) % 12], count=3) for k, e in enumerate(ELEMENTS)], TILE4, r=(12.8, 12.2),
     labels=[ELEMENT_LABELS[e] for e in ELEMENTS], caption='12 elements')
solo('w06-star', creature(12, 'star', ['heap', 'knobs', 'fur'], 'pastel', count=7), swing=-1, r=(8.6, 7.6))
solo('w07-trunk', creature(19, 'trunk', ['heap', 'rods', 'frills'], 'calice'), r=(11.5, 10.2), el=(6, 12))
# Every pair: the elements alone on the diagonal, each pair of them above it.
pairs = []
for i, a in enumerate(ELEMENTS):
    for j in range(i, 12):
        b = ELEMENTS[j]
        n = f'w08-m{i:02d}{j:02d}'
        els = [a] if i == j else [a, b]
        cast.append(clip(n, creature(500 + i * 12 + j, 'globes', els, PALETTES[(i + 2 * j) % 12], count=3), SQ, seconds=5, r=(12.4, 12), az=(18, 34), el=(12, 12), warm=3, motes=0.1))
        pairs.append(n)
cut.append({'kind': 'matrix', 'n': 12, 'clips': pairs, 'labels': [ELEMENT_LABELS[e] for e in ELEMENTS], 'dur': 9.5,
            'caption': '1, 2 or 3 elements: 12 + 66 pairs + 220 trios = 298'})

# ---- the multiplier: what each choice multiplies the count by (exact, see count_compositions) ----
LAYOUTS = ['crowns', 'patches', 'bands', 'sides', 'ends', 'parts']
FORMS = {'cluster': 'buds', 'lobed': 'buds', 'globes': 'buds', 'pebble': 'blob', 'chain': 'string', 'serpent': 'coil', 'spiral': 'coil', 'arch': 'coil',
         'star': 'star', 'coral': 'star', 'club': 'stalk', 'trunk': 'stalk', 'sheet': 'sheet'}


def layout_fits(l, b, e):
    """src/creature/mix/catalog.ts layoutFits."""
    return not ((l == 'parts' and FORMS[b] == 'coil') or (l == 'crowns' and b == 'sheet') or (l == 'parts' and b == 'club' and len(e) > 2)
                or (l == 'patches' and 'frills' in e) or (l == 'bands' and b in ('coral', 'sheet') and 'frills' in e) or (l == 'sides' and b == 'club' and 'frills' in e))


def count_compositions():
    """The running count, step by step: element sets, × bodies, × layouts, × palettes, × counts and trunks.
    (Unordered element sets; a single element has one layout. A trunk: none, solid or hollow where it fits.)"""
    from itertools import combinations
    sets = [c for k in (1, 2, 3) for c in combinations(ELEMENTS, k)]
    lay = lambda b, e: 1 if len(e) == 1 else sum(layout_fits(l, b, e) for l in LAYOUTS)
    shape = lambda b: (COUNTS[b][1] - COUNTS[b][0] + 1 if b in COUNTS else 1) * (1 if b in ('trunk', 'club') else 3)
    n_l = sum(lay(b, e) for b in BODIES for e in sets)
    n_s = 12 * sum(shape(b) * lay(b, e) for b in BODIES for e in sets)
    return [len(sets), len(sets) * 13, n_l, n_l * 12, n_s, n_s * 2 ** 32]


STEPS = count_compositions()
BAND_TILE = lambda cols, rows: (1920 // cols, 880 // rows)
mcast = []


def mclip(name, params, size, seconds, r=13, **kw):
    c = clip(name, params, size, seconds=seconds, r=(r, r - 0.5), az=(16, 30), el=(12, 12), warm=3, motes=0.1, **kw)
    cast.append(c)
    return name


M_ELS = ['straws', 'spines']
# × 13 bodies: the same two elements on each body.
m1 = [mclip(f'w08b-body-{k:02d}', creature(900 + k, b, M_ELS, 'corolle'), BAND_TILE(5, 3), 3.1) for k, b in enumerate(BODIES)]
cut.append({'kind': 'multi', 'dur': 2.8, 'factor': '× 13 bodies', 'from': STEPS[0], 'to': STEPS[1],
            'tiles': {'type': 'grid', 'cols': 5, 'rows': 3, 'clips': m1, 'labels': [BODY_LABELS[b] for b in BODIES]}})
# × layouts: two elements sharing one body six ways.
m2 = [mclip(f'w08c-lay-{k}', creature(42, 'globes', M_ELS, 'corolle', layout=l, count=4), BAND_TILE(3, 2), 3.1, r=12) for k, l in enumerate(LAYOUTS)]
cut.append({'kind': 'multi', 'dur': 2.8, 'factor': '× how the elements share the body', 'from': STEPS[1], 'to': STEPS[2],
            'tiles': {'type': 'grid', 'cols': 3, 'rows': 2, 'clips': m2, 'labels': LAYOUTS}})
# × 12 palettes: the bodies again, each flicking through the palettes (stills).
m3 = [[mclip(f'w08d-pal-{k:02d}-{q:02d}', creature(900 + k, b, M_ELS, pal), BAND_TILE(5, 3), 1 / 24) for q, pal in enumerate(PALETTES[k % 12:] + PALETTES[:k % 12])] for k, b in enumerate(BODIES)]
cut.append({'kind': 'multi', 'dur': 2.8, 'factor': '× 12 palettes', 'from': STEPS[2], 'to': STEPS[3],
            'tiles': {'type': 'cycle', 'cols': 5, 'rows': 3, 'sets': m3, 'rate': 4}})
# × counts and trunks.
SHAPES = [('star', 3, None, '3 arms'), ('star', 6, None, '6 arms'), ('star', 10, None, '10 arms'), ('chain', 2, None, '2 balls'),
          ('chain', 7, None, '7 balls'), ('cluster', 6, None, 'no trunk'), ('cluster', 6, 'solid', 'a trunk'), ('cluster', 6, 'hollow', 'a hollow trunk')]
m4 = [mclip(f'w08e-shape-{k}', creature(61, b, ['rods', 'fingers'], 'lagon', count=n, trunk=tr), BAND_TILE(4, 2), 3.1) for k, (b, n, tr, _) in enumerate(SHAPES)]
cut.append({'kind': 'multi', 'dur': 2.8, 'factor': '× arms, balls, buds… and trunks', 'from': STEPS[3], 'to': STEPS[4],
            'tiles': {'type': 'grid', 'cols': 4, 'rows': 2, 'clips': m4, 'labels': [x[3] for x in SHAPES]}})
# × seeds, then the sliders: a wall of creatures drawn at random, ever more and faster.
prnd = random.Random(4096)
pool = []
for k in range(240):
    b = prnd.choice(BODIES)
    els = prnd.sample(ELEMENTS, prnd.choice([1, 2, 3]))
    lays = [l for l in LAYOUTS if layout_fits(l, b, els)]
    pool.append(mclip(f'w08f-pool-{k:03d}', creature(prnd.randrange(2 ** 32), b, els, prnd.choice(VIVID), layout=prnd.choice(lays) if len(els) > 1 else None,
                                                       count=prnd.randint(*COUNTS[b]) if b in COUNTS else None,
                                                       trunk=prnd.choice([None, None, None, 'solid', 'hollow']) if b not in ('trunk', 'club') else None), (300, 300), 1 / 24, r=12.5))
cut.append({'kind': 'multi', 'dur': 3.4, 'factor': '× 4 294 967 296 seeds', 'from': STEPS[4], 'to': STEPS[5],
            'tiles': {'type': 'flick', 'pool': pool, 'cols': [6, 11], 'rate': [1.5, 5]}})
cut.append({'kind': 'multi', 'dur': 3.4, 'factor': '× density, length, relief, size and share of each element: continuous', 'from': STEPS[5], 'to': '∞', 'fade': True,
            'tiles': {'type': 'flick', 'pool': pool, 'cols': [11, 30], 'rate': [5, 10]}})
solo('w09-coral', creature(56, 'coral', ['knobs', 'frills'], 'corail', count=5), r=(11, 9.5), el=(14, 18))
solo('w10-club', creature(41, 'club', ['scales', 'beads'], 'nacre'), swing=-1, r=(11, 9.6))
solo('w11-macro', creature(14, 'arch', ['drums', 'straws'], 'orange'), dur=2.6, r=(6, 5.2), target=(0, 1.0, 0), render={'aperture': 1.5})
# Thirteen bodies, in a run.
for k, b in enumerate(BODIES):
    s = solo(f'w12-b{k:02d}', anything(700 + k, body=b), dur=0.8, swing=1 if k % 2 else -1, az0=-14 if k % 2 else 14, label=BODY_LABELS[b], warm=4, r=(10.4, 9.4))
    if k == 0:
        s['caption'] = '13 bodies'
        s['span'] = 13 * 0.8
solo('w14-globes', creature(4242, 'globes', ['frills', 'knobs', 'straws'], 'peche'), swing=-1, r=(12.5, 11))
solo('w15-macro', creature(61, 'cluster', ['spines', 'cups'], 'cobalt', count=5), dur=2.8, r=(6, 5), target=(0, 0.6, 0), render={'aperture': 1.6})
# Anything at all, pulling back from one to a hundred.
cast.append(clip('w16-centre', creature(8, 'chain', ['rods', 'scales', 'fingers'], 'lagon', count=5), HD, seconds=11, r=(9.6, 9), az=(10, 26), el=(10, 13), motes=0.25))
sheet = []
for k in range(72):
    n = f'w-s{k:02d}'
    cast.append(clip(n, anything(2000 + k), TILE3, seconds=3, r=(12.8, 12.3), az=(20, 30), el=(12, 12), warm=3, motes=0.1))
    sheet.append(n)
cut.append({'kind': 'sheet', 'clips': sheet, 'centre': 'w16-centre', 'from': 1.0, 'to': 30, 'dur': 10.5, 'ink': 2.5})
cut.append({'kind': 'title', 'dur': 4.5, 'lines': [
    {'text': 'Creature Machine', 'size': 88, 'weight': 'light', 'lead': 1.9},
    {'text': '13 bodies · 12 elements · 12 palettes · real time in the browser', 'size': 38, 'weight': 'light', 'level': 0.7, 'lead': 2.2},
    {'text': 'drschizzo.github.io/creatures', 'size': 36, 'weight': 'light', 'level': 0.5}]})

(ROOT / 'film3_cast.json').write_text(json.dumps(cast, indent=1))
(ROOT / 'film3_cut.json').write_text(json.dumps(cut, indent=1))
print(STEPS)
print(len(cast), 'clips,', round(sum(s['dur'] for s in cut), 1), 's,', sum(round(c['seconds'] * 24) * c['size'][0] * c['size'][1] for c in cast) / (1920 * 1080 * 24), 'HD-seconds')
