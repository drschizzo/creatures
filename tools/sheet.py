"""Usage: python3 tools/sheet.py <shot> [frames=4] — tiles captures/<shot>-t0..tN.png into captures/<shot>-anim.png."""
import sys
from PIL import Image
name = sys.argv[1]
n = int(sys.argv[2]) if len(sys.argv) > 2 else 4
sheet = Image.new('RGB', (1600, 450 * ((n + 1) // 2)))
for i in range(n):
    frame = Image.open(f'captures/{name}-t{i}.png').convert('RGB').resize((800, 450))
    sheet.paste(frame, ((i % 2) * 800, (i // 2) * 450))
sheet.save(f'captures/{name}-anim.png')
