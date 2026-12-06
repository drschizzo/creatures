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
    out = Image.new('RGB', (W, H))
    cols, rows = seg['cols'], seg['rows']
    xs = [round(W * c / cols) for c in range(cols + 1)]
    ys = [round(H * r / rows) for r in range(rows + 1)]
    for k, name in enumerate(seg['clips'][: cols * rows]):
        c, r = k % cols, k // cols
        out.paste(thumb(name, f, xs[c + 1] - xs[c], ys[r + 1] - ys[r]), (xs[c], ys[r]))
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


KINDS = {'solo': solo, 'split': split, 'grid': grid, 'sheet': sheet, 'title': title}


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
    for s, seg in enumerate(cut):
        n = round(seg['dur'] * FPS)
        fn = KINDS[seg['kind']]
        for f in range(n):
            img = fn(seg, f, f / FPS)
            if img.size != (W, H):
                img = img.resize((W, H))
            ff.stdin.write(np.asarray(img, dtype=np.uint8).tobytes())
        total += n
        print(f'{s:2d} {seg["kind"]:6s} {n:4d} frames  → {total / FPS:6.2f} s', flush=True)
        _load.cache_clear()
    ff.stdin.close()
    ff.wait()


if __name__ == '__main__':
    main()
