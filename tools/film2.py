#!/usr/bin/env python3
"""The second presentation film: the composed creatures (bodies × elements × palettes).

    python3 tools/film2.py            writes tools/film2_cast.json and tools/film2_cut.json

Then, in the page (dev server): await import('/tools/film.js'); creatureFilm.batch('/tools/film2_cast.json')
(or creatureFilm.batch('/tools/film2_cast.json', /^v-/, true) for framing stills), and
python3 tools/film_edit.py tools/film2_cut.json captures/out/creature-machine-2.mp4.
Only creatures, no interface: the clips are drawn by tools/film.js, the cut by tools/film_edit.py.
"""
import json
import random
from pathlib import Path

ROOT = Path(__file__).resolve().parent
LOOK = {'density': 1.45, 'elementSize': 1.5, 'lumpiness': 1.75, 'variety': 1}
PALETTES = ['lavande', 'corail', 'orange', 'pastel', 'cobalt', 'citron', 'lagon', 'jade', 'corolle', 'nacre', 'calice', 'peche']
BODIES = ['cluster', 'lobed', 'globes', 'pebble', 'chain', 'serpent', 'spiral', 'arch', 'star', 'coral', 'club', 'trunk', 'sheet']
ELEMENTS = ['straws', 'cups', 'heap', 'knobs', 'drums', 'frills', 'fingers', 'beads', 'spines', 'fur', 'rods', 'scales']
COUNTS = {'cluster': (3, 10), 'lobed': (1, 7), 'globes': (1, 6), 'pebble': (1, 5), 'chain': (2, 7), 'serpent': (1, 5), 'spiral': (1, 3), 'star': (3, 10), 'coral': (2, 7), 'sheet': (3, 8)}


def creature(seed, body, elements, palette, layout=None, count=None, trunk=None):
    return {'seed': seed, 'archetype': 'hybride', 'body': body, 'elements': list(elements), 'layout': layout, 'count': count, 'trunk': trunk, 'parents': None, 'palette': palette, **LOOK}


def clip(name, params, size, seconds=2.6, r=(10.5, 9.3), az=(10, 22), el=(10, 13), warm=4, **extra):
    # (Distances in world units: every creature is scaled to the same largest extent, 4.4, so one
    # distance frames them all alike; `relative` is in units of the creature's raw size, which a
    # composed creature's body sets at anything.)
    return {'name': name, 'params': params, 'seconds': seconds, 'size': list(size), 'warm': warm,
            'cam': {'relative': False, 'target': [0, 0, 0], 'from': {'r': r[0], 'az': az[0], 'el': el[0]}, 'to': {'r': r[1], 'az': az[1], 'el': el[1]}}, **extra}


HD, BIG, SMALL, TILE, TILE3, TILE4 = (1920, 1080), (1280, 1080), (640, 540), (640, 540), (640, 360), (480, 270)
cast, cut = [], []


def solo(name, params, dur=2.2, swing=1, **kw):
    a = 10 * swing
    cast.append(clip(name, params, HD, seconds=dur + 0.3, az=(a, a + 12 * swing), motion={'motes': 0.35}, **kw))
    cut.append({'kind': 'solo', 'clip': name, 'dur': dur})


def split(name, big, a, b, mirror=False, dur=2.5):
    cast.append(clip(f'{name}-big', big, BIG, r=(12, 11)))
    cast.append(clip(f'{name}-a', a, SMALL, r=(12.5, 12)))
    cast.append(clip(f'{name}-b', b, SMALL, r=(12.5, 12), az=(-10, 2)))
    cut.append({'kind': 'split', 'big': f'{name}-big', 'a': f'{name}-a', 'b': f'{name}-b', 'dur': dur, **({'mirror': True} if mirror else {})})


def grid(name, cols, rows, creatures, size, r, dur=2.8):
    names = []
    for k, p in enumerate(creatures):
        n = f'{name}-{k:02d}'
        cast.append(clip(n, p, size, r=r, az=(20, 30), el=(12, 12), warm=3))
        names.append(n)
    cut.append({'kind': 'grid', 'cols': cols, 'rows': rows, 'clips': names, 'dur': dur})


# ---- the cut ------------------------------------------------------------------------------
# Opening: one rising out of the milk.
cast.append(clip('v01-globes', creature(4242, 'globes', ['frills', 'knobs', 'straws'], 'corail'), HD, seconds=4.8, r=(13, 10.5), az=(4, 20), el=(6, 11), motion={'motes': 0.35}))
cut.append({'kind': 'solo', 'clip': 'v01-globes', 'dur': 4.5, 'fog': 3.2})
solo('v02-sheet', creature(31, 'sheet', ['cups', 'fingers'], 'lagon', count=6), swing=-1, r=(12.5, 11.2))
solo('v03-star', creature(12, 'star', ['heap', 'knobs', 'fur'], 'pastel', count=7))
split('v04', creature(5, 'spiral', ['beads', 'fur'], 'peche', count=2), creature(8, 'chain', ['rods', 'scales'], 'citron', count=5), creature(9, 'coral', ['knobs', 'drums'], 'cobalt'))
solo('v05-serpent', creature(21, 'serpent', ['frills', 'spines'], 'corolle', count=4), swing=-1)
# The same body, other elements: what an association changes.
grid('v06-assoc', 3, 2, [creature(77, 'globes', e, 'jade', count=3) for e in (['straws'], ['fingers', 'knobs'], ['frills', 'fur'], ['heap', 'beads'], ['scales', 'rods'], ['drums', 'cups', 'spines'])], TILE, r=(15, 14.5))
solo('v07-arch', creature(14, 'arch', ['drums', 'straws'], 'orange'))
solo('v08-trunk', creature(19, 'trunk', ['heap', 'rods', 'frills'], 'calice'), swing=-1, r=(12, 10.8))
# The same creature in six palettes.
grid('v09-colour', 3, 2, [creature(303, 'lobed', ['straws', 'knobs', 'frills'], p, count=4) for p in ('corail', 'cobalt', 'citron', 'lavande', 'lagon', 'peche')], TILE, r=(14.5, 14))
split('v10', creature(41, 'club', ['scales', 'beads'], 'nacre'), creature(42, 'pebble', ['frills', 'fingers'], 'lavande'), creature(43, 'sheet', ['heap', 'straws'], 'corail', count=4), mirror=True)
solo('v11-coral', creature(55, 'coral', ['fingers', 'straws'], 'lagon', trunk='solid'), r=(9.2, 8.2))
# The same elements on six shapes (and counts).
grid('v12-shape', 3, 2, [creature(88, b, ['straws', 'spines'], 'peche', count=n) for b, n in (('star', 4), ('star', 10), ('chain', 2), ('chain', 7), ('sheet', 3), ('spiral', 3))], TILE, r=(12, 11.5))
solo('v13-globes', creature(61, 'cluster', ['spines', 'cups'], 'cobalt', count=5, trunk='hollow'), swing=-1)
# Anything at all: sixteen drawn at random.
rnd = random.Random(2026)


# Bodies, elements and palettes are dealt from shuffled decks, so that every one of them shows up
# about as often as the others (a plain draw clumps); a trunk only now and then.
decks = {}


def deal(key, items, k=1):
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


def anything(seed):
    body = deal('body', BODIES)[0]
    k = rnd.choices([1, 2, 3], [0.15, 0.55, 0.3])[0]
    els = deal('el', ELEMENTS, k)
    count = rnd.randint(*COUNTS[body]) if body in COUNTS and rnd.random() < 0.5 else None
    trunk = None if body in ('trunk', 'club') or rnd.random() > 0.06 else rnd.choice(['hollow', 'solid'])
    return creature(seed, body, els, deal('pal', PALETTES)[0], count=count, trunk=trunk)


grid('v14-any', 4, 4, [anything(1000 + k) for k in range(16)], TILE4, r=(12.8, 12.3), dur=3.0)
# The sheet: one full frame, and sixty more around it as the eye pulls back.
cast.append(clip('v15-lobed', creature(71, 'spiral', ['knobs', 'frills', 'fur'], 'citron', count=2), HD, seconds=6, r=(14, 13), az=(10, 24), el=(10, 13), motion={'motes': 0.35}))
sheet = []
for k in range(60):
    n = f'v-s{k:02d}'
    cast.append(clip(n, anything(2000 + k), TILE3, r=(12.8, 12.3), az=(20, 30), el=(12, 12), warm=3))
    sheet.append(n)
cut.append({'kind': 'sheet', 'clips': sheet, 'centre': 'v15-lobed', 'from': 1.0, 'to': 40, 'dur': 12.5, 'ink': 3.0})
cut.append({'kind': 'title', 'dur': 4.5, 'lines': [
    {'text': 'Creature Machine', 'size': 88, 'weight': 'light', 'lead': 1.9},
    {'text': 'compose your own: 13 bodies · 12 elements · 12 palettes', 'size': 40, 'weight': 'light', 'level': 0.7, 'lead': 2.2},
    {'text': 'drschizzo.github.io/creatures', 'size': 36, 'weight': 'light', 'level': 0.5}]})

(ROOT / 'film2_cast.json').write_text(json.dumps(cast, indent=1))
(ROOT / 'film2_cut.json').write_text(json.dumps(cut, indent=1))
print(len(cast), 'clips,', round(sum(s['dur'] for s in cut), 1), 's')
