#!/usr/bin/env python3
"""Cuts the presentation film from the clips recorded by tools/film.js.

    python3 tools/film_edit.py tools/film_cut.json out.mp4 [--preview]

The cut is a JSON list of segments (see tools/film_cut.json); clips are read from
captures/film/<name>/00000.png …. Frames are composed with Pillow and piped to ffmpeg
(H.264, 24 fps, 1920×1080). --preview renders at half size, faster, for checking the cut.

Segment kinds (all have "dur", seconds):
  solo   {clip, fog?}                 one clip, full frame; fog = seconds of rising out of milk
  split  {big, a, b, mirror?}         a large pane (2/3 width) and two stacked small ones
  grid   {cols, rows, clips, inset?, insetAt?, insetScale?}
                                      edge-to-edge tiles; an inset card may appear over them
  sheet  {clips, centre, from, to, ink?}
                                      contact sheet with dark gutters zooming out, `from` → `to`
                                      columns across, the `centre` clip pinned in the middle; the
                                      other tiles fade out over the last `ink` seconds
  title  {lines, fadeIn?, fadeOut?}   text on black
  matrix {n, clips, labels, ...}      the upper triangle of an n×n table (clips row by row, the
                                      diagonal included), labels along the top and down the
                                      diagonal; the view pulls back from its first cells to all

  multi  {factor, from, to, tiles}    the multiplier: tiles above, a band below with the factor
                                      (e.g. "× 13 bodies") and a count rolling from `from` to `to`
                                      (a number, or "∞"); tiles is one of
                                        {type: grid, cols, rows, clips, labels?}
                                        {type: cycle, cols, rows, sets, rate}  each tile flicks
                                          through its own set of stills, `rate` per second
                                        {type: flick, pool, cols: [a, b], rate: [a, b]}  a wall of
                                          tiles drawn from a pool of stills, ever smaller and faster

Any segment may carry:
  caption "text", span?               a line at the lower left, fading in and out, up for `span`
                                      seconds (over the next segments) or the segment
  label "text"                        a smaller line at the lower right (solo)
  labels [..]                         one per tile (grid), at each tile's foot
  gutter px                           dark lines between grid tiles
  title {text, at, out}               a large title over a solo, fading in at `at`, out at `out`
"""
import json
import math
import subprocess
import sys
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
CLIPS = ROOT / 'captures' / 'film'
FPS = 24
PREVIEW = '--preview' in sys.argv
W, H = (960, 540) if PREVIEW else (1920, 1080)
GUTTER_INK = (6, 6, 7)


@lru_cache(maxsize=None)
def clip_len(name):
    return len(list((CLIPS / name).glob('*.png')))


@lru_cache(maxsize=4096)
def _load(name, i):
    return Image.open(CLIPS / name / f'{i:05d}.png').convert('RGB')


def frame_of(name, i):
    """Frame i of a clip; a clip shorter than needed plays back and forth."""
    n = clip_len(name)
    if n == 0:
        raise SystemExit(f'missing clip {name}')
    if n > 1:
        p = 2 * (n - 1)
        i %= p
        if i >= n:
            i = p - i
    else:
        i = 0
    return _load(name, i)


def cover(img, w, h):
    """Scales and centre-crops img to exactly w×h."""
    s = max(w / img.width, h / img.height)
    nw, nh = max(w, round(img.width * s)), max(h, round(img.height * s))
    img = img.resize((nw, nh), Image.Resampling.LANCZOS if s < 1 else Image.Resampling.BICUBIC)
    x, y = (nw - w) // 2, (nh - h) // 2
    return img.crop((x, y, x + w, y + h))


@lru_cache(maxsize=8192)
def _thumb(name, i, w, h):
    return cover(frame_of(name, i), w, h)


def thumb(name, i, w, h):
    # Small tiles are cached per size; large ones are resized each time (they change every frame).
    if w * h <= 400 * 225:
        return _thumb(name, i, w, h)
    return cover(frame_of(name, i), w, h)


def solo(seg, f, t):
    img = cover(frame_of(seg['clip'], f), W, H)
    fog = seg.get('fog', 0)
    ttl = seg.get('title')
    if ttl and ttl['at'] <= t:
        a = min(1, (t - ttl['at']) / 0.9, max(0, (ttl['out'] - t) / 0.7))
        if a > 0:
            img = overlay_text(img, ttl['text'], round(96 * W / 1920), (W / 2, H * 0.83), a, centre=True)
    if fog and t < fog:
        # Rising out of the milk: blurred and veiled at first, clearing with an ease.
        k = 1 - t / fog
        k = k * k * (3 - 2 * k)
        img = img.filter(ImageFilter.GaussianBlur(radius=k * W / 40))
        milk = Image.new('RGB', (W, H), tuple(seg.get('milk', (205, 211, 212))))
        img = Image.blend(img, milk, 0.92 * k)
    return img


def split(seg, f, t):
    out = Image.new('RGB', (W, H))
    bw = round(W * 2 / 3)
    sw, sh = W - bw, H // 2
    bx, sx = (sw, 0) if seg.get('mirror') else (0, bw)
    out.paste(cover(frame_of(seg['big'], f), bw, H), (bx, 0))
    out.paste(cover(frame_of(seg['a'], f), sw, sh), (sx, 0))
    out.paste(cover(frame_of(seg['b'], f), sw, H - sh), (sx, sh))
    return out


def grid(seg, f, t):
    out = Image.new('RGB', (W, H), GUTTER_INK)
    cols, rows = seg['cols'], seg['rows']
    g = round(seg.get('gutter', 0) * W / 1920)
    xs = [round(W * c / cols) for c in range(cols + 1)]
    ys = [round(H * r / rows) for r in range(rows + 1)]
    labels = seg.get('labels')
    for k, name in enumerate(seg['clips'][: cols * rows]):
        c, r = k % cols, k // cols
        x0, y0 = xs[c] + (g // 2 if c else 0), ys[r] + (g // 2 if r else 0)
        x1, y1 = xs[c + 1] - (g - g // 2 if c < cols - 1 else 0), ys[r + 1] - (g - g // 2 if r < rows - 1 else 0)
        out.paste(thumb(name, f, x1 - x0, y1 - y0), (x0, y0))
        if labels:
            a = min(1, t / 0.4, max(0, (seg['dur'] - t) / 0.3))
            out = overlay_text(out, labels[k], round(26 * W / 1920), ((x0 + x1) / 2, y1 - 44 * W / 1920), a, centre=True)
    inset = seg.get('inset')
    if inset and t >= seg.get('insetAt', 0.8):
        s = seg.get('insetScale', 0.62)
        iw, ih = round(W * s), round(H * s)
        fi = f - round(seg.get('insetAt', 0.8) * FPS)
        out.paste(cover(frame_of(inset, fi), iw, ih), ((W - iw) // 2, (H - ih) // 2))
    return out


def _mix(i, j):
    """Well-spread integer hash of a tile position (no rows or columns of the same clip)."""
    h = (i * 0x9E3779B1 + j * 0x85EBCA77 + 0x165667B1) & 0xFFFFFFFF
    h ^= h >> 15
    h = (h * 0x2C1B3C6D) & 0xFFFFFFFF
    h ^= h >> 12
    h = (h * 0x297A2D39) & 0xFFFFFFFF
    return h ^ (h >> 15)


def sheet(seg, f, t):
    out = Image.new('RGB', (W, H), GUTTER_INK)
    dur = seg['dur']
    k = t / dur
    k = k * k * (3 - 2 * k) * 0.35 + k * 0.65  # starts and ends a little softer than linear
    n = seg['from'] * (seg['to'] / seg['from']) ** k  # columns across, exponential
    pitch = W / n  # tile + gutter
    gut = max(1.0, pitch * 0.07)
    tw = pitch - gut
    th = tw * 9 / 16
    pitch_y = th + gut
    clips = seg['clips']
    ink = seg.get('ink', 0)
    fade = 0.0 if not ink or t < dur - ink else (t - (dur - ink)) / ink
    # The centre tile sits in the middle of the frame; a slow drift keeps the sheet alive.
    cx = W / 2 - tw / 2
    cy = H / 2 - th / 2
    i0, i1 = -math.ceil((cx + tw) / pitch) - 1, math.ceil((W - cx) / pitch) + 1
    j0, j1 = -math.ceil((cy + th) / pitch_y) - 1, math.ceil((H - cy) / pitch_y) + 1
    iw, ih = max(1, round(tw)), max(1, round(th))
    big = iw * ih > 400 * 225
    for j in range(j0, j1 + 1):
        for i in range(i0, i1 + 1):
            x, y = round(cx + i * pitch), round(cy + j * pitch_y)
            if x + iw < 0 or y + ih < 0 or x >= W or y >= H:
                continue
            centre = i == 0 and j == 0
            if centre:
                name = seg['centre']
            else:
                name = clips[_mix(i, j) % len(clips)]
            # Tiles too small to read move as stills (their first frame).
            fr = f if (big or iw >= 120 or centre) else 0
            tile = thumb(name, fr, iw, ih)
            if fade > 0 and not centre:
                tile = Image.blend(tile, Image.new('RGB', tile.size, GUTTER_INK), min(1, fade))
            out.paste(tile, (x, y))
    return out


_fonts = {}


def font(size, weight='light'):
    key = (size, weight)
    if key not in _fonts:
        idx = {'light': 7, 'regular': 0, 'thin': 8}.get(weight, 0)
        try:
            _fonts[key] = ImageFont.truetype('/System/Library/Fonts/HelveticaNeue.ttc', size, index=idx)
        except OSError:
            _fonts[key] = ImageFont.truetype('/System/Library/Fonts/Helvetica.ttc', size)
    return _fonts[key]


def title(seg, f, t):
    out = Image.new('RGB', (W, H), (0, 0, 0))
    d = ImageDraw.Draw(out)
    dur, fi, fo = seg['dur'], seg.get('fadeIn', 0.8), seg.get('fadeOut', 0.8)
    a = min(1, t / fi if fi else 1, (dur - t) / fo if fo else 1)
    a = max(0, a)
    y = H * seg.get('top', 0.42)
    for line in seg['lines']:
        size = round(line.get('size', 40) * W / 1920)
        fnt = font(size, line.get('weight', 'light'))
        c = round(255 * a * line.get('level', 1))
        tw = d.textlength(line['text'], font=fnt)
        d.text(((W - tw) / 2, y), line['text'], font=fnt, fill=(c, c, c))
        y += size * line.get('lead', 1.6)
    return out


def overlay_text(img, text, size, pos, alpha, centre=False, weight='light', level=1.0):
    """Draws white text with a soft dark halo, at `alpha` (0..1)."""
    if alpha <= 0:
        return img
    fnt = font(size, weight)
    tw = ImageDraw.Draw(img).textlength(text, font=fnt)
    x, y = (pos[0] - tw / 2 if centre else pos[0]), pos[1]
    pad = size
    box = (int(x - pad), int(y - pad), int(x + tw + pad), int(y + size * 1.3 + pad))
    halo = Image.new('L', (box[2] - box[0], box[3] - box[1]), 0)
    ImageDraw.Draw(halo).text((x - box[0], y - box[1]), text, font=fnt, fill=255)
    halo = halo.filter(ImageFilter.GaussianBlur(size / 5))
    shade = Image.new('RGB', halo.size, (0, 0, 0))
    region = img.crop(box)
    region = Image.composite(shade, region, halo.point(lambda v: int(v * 0.55 * alpha)))
    ink = Image.new('L', halo.size, 0)
    ImageDraw.Draw(ink).text((x - box[0], y - box[1]), text, font=fnt, fill=255)
    c = round(255 * level)
    region = Image.composite(Image.new('RGB', halo.size, (c, c, c)), region, ink.point(lambda v: int(v * alpha)))
    img = img.copy() if img is not None else img
    img.paste(region, box[:2])
    return img


def slanted_text(img, text, size, pos, alpha, angle=35, level=1.0):
    """Text rising to the right at `angle` degrees, its start at pos (lower left)."""
    if alpha <= 0:
        return img
    fnt = font(size)
    tw = round(ImageDraw.Draw(img).textlength(text, font=fnt))
    m = Image.new('L', (tw + 4, round(size * 1.4)), 0)
    ImageDraw.Draw(m).text((2, 0), text, font=fnt, fill=255)
    m = m.rotate(angle, expand=True, resample=Image.Resampling.BICUBIC)
    x, y = round(pos[0]), round(pos[1] - m.height)
    c = round(255 * level)
    ink = Image.new('RGB', m.size, (c, c, c))
    img = img.copy()
    img.paste(ink, (x, y), m.point(lambda v: int(v * alpha)))
    return img


def matrix(seg, f, t):
    """The upper triangle of the table of pairs, the view pulling back from its corner to all of it."""
    out = Image.new('RGB', (W, H), GUTTER_INK)
    n, dur = seg['n'], seg['dur']
    # Layout of the whole table in "full" pixels: cell pitch, origin; labels above the columns.
    full = (H - 200 * H / 1080) / n
    ox, oy = (W - n * full) / 2 + 60 * W / 1920, 170 * H / 1080
    # View: scale (1 = full table) and the point at the frame's centre, eased from close to all.
    hold0, hold1 = 1.6, 2.4
    k = min(1, max(0, (t - hold0) / (dur - hold0 - hold1)))
    k = k * k * (3 - 2 * k)
    s0 = 4.2
    s = s0 * (1 / s0) ** k
    fx0, fy0 = ox + 1.2 * full, oy + 1.1 * full
    fx1, fy1 = W / 2, H / 2
    fx, fy = fx0 + (fx1 - fx0) * k, fy0 + (fy1 - fy0) * k
    X = lambda x: W / 2 + (x - fx) * s
    Y = lambda y: H / 2 + (y - fy) * s
    pitch = full * s
    gut = max(1.0, pitch * 0.045)
    size = max(1, round(pitch - gut))
    idx = 0
    for i in range(n):
        for j in range(i, n):
            name = seg['clips'][idx]
            idx += 1
            x, y = round(X(ox + j * full)), round(Y(oy + i * full))
            if x + size < 0 or y + size < 0 or x >= W or y >= H:
                continue
            out.paste(thumb(name, f, size, size), (x, y))
    labels = seg.get('labels') or []
    fs = max(8, round(min(30 * W / 1920, pitch * 0.17)))
    a = min(1, t / 0.5, max(0, (dur - t) / 0.4))
    for j, lab in enumerate(labels):
        # Above each column, and left of each row's first (diagonal) cell.
        # (Slanted, so that long names do not run into each other once the cells are small.)
        cx = X(ox + (j + 0.5) * full)
        out = slanted_text(out, lab, fs, (cx - fs * 0.3, Y(oy) - fs * 0.5), a, level=0.85)
        fnt = font(fs)
        tw = ImageDraw.Draw(out).textlength(lab, font=fnt)
        out = overlay_text(out, lab, fs, (X(ox + j * full) - tw - fs * 0.8, Y(oy + (j + 0.5) * full) - fs * 0.6), a, level=0.85)
    return out


def captions(seg, img, t, cap):
    """cap: (text, seconds since it came up, how long it stays) or None."""
    dur = seg['dur']
    if cap and cap[1] < cap[2]:
        a = min(1, cap[1] / 0.35, max(0, (cap[2] - cap[1]) / 0.35))
        y = 60 * H / 1080 if seg.get('captionTop') else H - 120 * H / 1080
        img = overlay_text(img, cap[0], round(44 * W / 1920), (80 * W / 1920, y), a)
    lab = seg.get('label')
    if lab:
        a = min(1, t / 0.12, max(0, (dur - t) / 0.12))
        fs = round(34 * W / 1920)
        tw = ImageDraw.Draw(img).textlength(lab, font=font(fs))
        img = overlay_text(img, lab, fs, (W - 80 * W / 1920 - tw, H - 112 * H / 1080), a, level=0.9)
    return img


BAND = 200  # height of the multiplier's band, in 1080p pixels


def group(n):
    return f'{n:,}'.replace(',', ' ')


def multi(seg, f, t):
    out = Image.new('RGB', (W, H), GUTTER_INK)
    band = round(BAND * H / 1080)
    th = H - band
    tl, dur = seg['tiles'], seg['dur']
    g = max(1, round(3 * W / 1920))
    if tl['type'] in ('grid', 'cycle'):
        cols, rows = tl['cols'], tl['rows']
        xs = [round(W * c / cols) for c in range(cols + 1)]
        ys = [round(th * r / rows) for r in range(rows + 1)]
        items = tl['clips'] if tl['type'] == 'grid' else tl['sets']
        last = len(items) - (rows - 1) * cols  # a short last row is centred
        for k, it in enumerate(items[: cols * rows]):
            c, r = k % cols, k // cols
            dx = round((cols - last) * W / cols / 2) if r == rows - 1 and last < cols else 0
            x0, y0, x1, y1 = xs[c] + dx + g, ys[r] + (g if r else 0), xs[c + 1] + dx, ys[r + 1]
            if tl['type'] == 'grid':
                img = thumb(it, f, x1 - x0, y1 - y0)
            else:
                # Each tile on its own phase, so that they do not all change at once.
                i = int(t * tl['rate'] + _mix(k, 7) % 997 / 997) % len(it)
                img = thumb(it[i], 0, x1 - x0, y1 - y0)
            out.paste(img, (x0, y0))
            if tl.get('labels'):
                a = min(1, t / 0.3, max(0, (dur - t) / 0.25))
                out = overlay_text(out, tl['labels'][k], round(26 * W / 1920), ((x0 + x1) / 2, y1 - 42 * W / 1920), a, centre=True)
    else:
        k = t / dur
        k = k * k * (3 - 2 * k) * 0.4 + k * 0.6
        c0, c1 = tl['cols']
        n = c0 * (c1 / c0) ** k
        pitch = W / n
        rate = tl['rate'][0] * (tl['rate'][1] / tl['rate'][0]) ** k
        tw = max(1, round(pitch - max(1, pitch * 0.04)))
        rows = math.ceil(th / pitch) + 1
        y_off = (th - rows * pitch) / 2
        pool = tl['pool']
        cols = math.ceil(n) + 1
        x_off = (W - cols * pitch) / 2
        for j in range(rows):
            for i in range(cols):
                x, y = round(x_off + i * pitch), round(y_off + j * pitch)
                if x + tw < 0 or y + tw < 0 or x >= W or y >= th:
                    continue
                h = _mix(i - cols // 2, j - rows // 2)
                step = int(t * rate + (h % 1000) / 1000)
                img = thumb(pool[_mix(h & 0xFFFF, step) % len(pool)], 0, tw, tw)
                out.paste(img, (x, y))
        # (The wall overflows into the band: clear it.)
    out.paste(Image.new('RGB', (W, H - th), (0, 0, 0)), (0, th))
    # The band: the factor on the left, the count on the right.
    a = min(1, t / 0.25, max(0, (dur - t) / 0.2)) if seg.get('fade') else min(1, t / 0.25)
    out = overlay_text(out, seg['factor'], round(46 * W / 1920), (80 * W / 1920, th + band * 0.36), a, level=0.8)
    k = min(1, max(0, (t - 0.3) / 0.9))
    k = k * k * (3 - 2 * k)
    if seg['to'] == '\u221e':
        txt = group(seg['from']) if k < 0.5 else '\u221e'
        fs, al = (round(84 * W / 1920), 1 - 2 * k) if k < 0.5 else (round(150 * W / 1920), 2 * k - 1)
    else:
        v = seg['from'] * (seg['to'] / seg['from']) ** k
        txt, fs, al = group(round(v) if k < 1 else seg['to']), round(84 * W / 1920), 1
    tw = ImageDraw.Draw(out).textlength(txt, font=font(fs))
    out = overlay_text(out, txt, fs, (W - 80 * W / 1920 - tw, th + band / 2 - fs * 0.62), al)
    return out


KINDS = {'solo': solo, 'split': split, 'grid': grid, 'sheet': sheet, 'title': title, 'matrix': matrix, 'multi': multi}


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    cut = json.loads(Path(args[0]).read_text())
    out = args[1]
    ff = subprocess.Popen(
        ['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-',
         '-c:v', 'libx264', '-preset', 'slow', '-crf', '16' if not PREVIEW else '22', '-pix_fmt', 'yuv420p',
         '-profile:v', 'high', '-movflags', '+faststart', out],
        stdin=subprocess.PIPE)
    total = 0
    active = None  # the caption up: text, when it came up, how long it stays (`span`, else its segment)
    for s, seg in enumerate(cut):
        n = round(seg['dur'] * FPS)
        if seg.get('caption'):
            active = (seg['caption'], total / FPS, seg.get('span', seg['dur']))
        fn = KINDS[seg['kind']]
        for f in range(n):
            img = fn(seg, f, f / FPS)
            if img.size != (W, H):
                img = img.resize((W, H))
            cap = (active[0], (total + f) / FPS - active[1], active[2]) if active else None
            img = captions(seg, img, f / FPS, cap)
            ff.stdin.write(np.asarray(img, dtype=np.uint8).tobytes())
        total += n
        print(f'{s:2d} {seg["kind"]:6s} {n:4d} frames  → {total / FPS:6.2f} s', flush=True)
        _load.cache_clear()
    ff.stdin.close()
    ff.wait()


if __name__ == '__main__':
    main()
