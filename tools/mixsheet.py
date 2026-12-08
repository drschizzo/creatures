"""Contact sheets of the hybrid checks (tools/mixcheck.js).

python3 tools/mixsheet.py mx captures/mix-sheet.png            mixCheck: body down, coat across
python3 tools/mixsheet.py cx captures/compose-sheet.png compose composeCheck: body down, layout across
"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw

BODIES = ['cluster', 'lobed', 'globes', 'pebble', 'chain', 'serpent', 'spiral', 'arch', 'star', 'coral', 'club', 'trunk']
LAYOUTS = ['crowns', 'patches', 'bands', 'sides', 'ends', 'parts']
P = ['anemone', 'straws', 'helix', 'pompom', 'dendrite', 'medusa', 'urchin', 'chenille', 'arche', 'volants', 'ecailles', 'trompe']
D = Path(__file__).resolve().parent.parent / 'captures'
W, H, L = 180, 150, 80


def main(prefix: str, out: str, mode: str = 'cross') -> None:
    rows, cols = (BODIES, LAYOUTS) if mode == 'compose' else (P, P)
    sheet = Image.new('RGB', (L + W * len(cols), 24 + H * len(rows)), (30, 30, 30))
    d = ImageDraw.Draw(sheet)
    for j, c in enumerate(cols):
        d.text((L + j * W + 6, 6), c if mode == 'compose' else 'coat: ' + c, fill=(230, 230, 230))
    for i, a in enumerate(rows):
        d.text((4, 24 + i * H + H // 2), a, fill=(230, 230, 230))
        for j, c in enumerate(cols):
            f = D / f'{prefix}-{a}-{c}.png'
            if not f.exists():
                continue
            im = Image.open(f).convert('RGB')
            im.thumbnail((W - 2, H - 2))
            sheet.paste(im, (L + j * W + 1, 24 + i * H + 1))
    sheet.save(out)


if __name__ == '__main__':
    main(*sys.argv[1:4])
