"""Contact sheet of the hybrid cross check (tools/mixcheck.js): body down, coat across.

python3 tools/mixsheet.py mx captures/mix-sheet.png
"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw

P = ['anemone', 'straws', 'helix', 'pompom', 'dendrite', 'medusa', 'urchin', 'chenille', 'arche', 'volants', 'ecailles', 'trompe']
D = Path(__file__).resolve().parent.parent / 'captures'
W, H, L = 180, 150, 80


def main(prefix: str, out: str) -> None:
    sheet = Image.new('RGB', (L + W * 12, 24 + H * 12), (30, 30, 30))
    d = ImageDraw.Draw(sheet)
    for j, c in enumerate(P):
        d.text((L + j * W + 6, 6), 'coat: ' + c, fill=(230, 230, 230))
    for i, a in enumerate(P):
        d.text((4, 24 + i * H + H // 2), a, fill=(230, 230, 230))
        for j, c in enumerate(P):
            f = D / f'{prefix}-{a}-{c}.png'
            if not f.exists():
                continue
            im = Image.open(f).convert('RGB')
            im.thumbnail((W - 2, H - 2))
            sheet.paste(im, (L + j * W + 1, 24 + i * H + 1))
    sheet.save(out)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
