#!/bin/sh
# Usage: tools/cmp.sh <shot> [capture]  — compare captures/<capture>.png (default: <shot>) with
# public/ref/<shot>.png; writes the diff sheet captures/<capture>-diff.png and the side-by-side
# captures/<capture>-pair.png.
cd "$(dirname "$0")/.." && python3 tools/compare.py public/ref/$1.png captures/${2:-$1}.png --diff captures/${2:-$1}-diff.png
python3 - "$1" "${2:-$1}" <<'PY'
import sys
from PIL import Image
s, n = sys.argv[1], sys.argv[2]
a = Image.open(f'public/ref/{s}.png').convert('RGB').resize((800, 450))
b = Image.open(f'captures/{n}.png').convert('RGB').resize((800, 450), Image.LANCZOS)
o = Image.new('RGB', (1600, 450)); o.paste(a, (0, 0)); o.paste(b, (800, 0)); o.save(f'captures/{n}-pair.png')
PY
