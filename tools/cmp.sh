#!/bin/sh
# Usage: tools/cmp.sh <shot>  — compare captures/<shot>.png with public/ref/<shot>.png and write the diff sheet.
cd "$(dirname "$0")/.." && python3 tools/compare.py public/ref/$1.png captures/$1.png --diff captures/$1-diff.png
python3 - "$1" <<'PY'
import sys
from PIL import Image
n = sys.argv[1]
a = Image.open(f'public/ref/{n}.png').convert('RGB').resize((800, 450))
b = Image.open(f'captures/{n}.png').convert('RGB').resize((800, 450), Image.LANCZOS)
s = Image.new('RGB', (1600, 450)); s.paste(a, (0, 0)); s.paste(b, (800, 0)); s.save(f'captures/{n}-pair.png')
PY
