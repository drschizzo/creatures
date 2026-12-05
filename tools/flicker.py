"""Usage: python3 tools/flicker.py <shot> [frames=4]
Counts pixels that blink between consecutive captures captures/<shot>-t*.png (taken a frame or
two apart, grain off): a pixel that jumps by more than 60 levels while its 3x3 neighbourhood
average moves by less than 15. Writes captures/<shot>-flicker.png (blinking pixels in red)."""
import sys
from PIL import Image, ImageFilter, ImageChops
name = sys.argv[1]
n = int(sys.argv[2]) if len(sys.argv) > 2 else 4
frames = [Image.open(f'captures/{name}-t{i}.png').convert('RGB') for i in range(n)]
total = 0
mark = frames[0].copy()
for a, b in zip(frames, frames[1:]):
    d = ImageChops.difference(a, b).convert('L')
    soft = ImageChops.difference(a.filter(ImageFilter.BoxBlur(2)), b.filter(ImageFilter.BoxBlur(2))).convert('L')
    dp, sp = d.load(), soft.load()
    mp = mark.load()
    for y in range(d.height):
        for x in range(d.width):
            if dp[x, y] > 60 and sp[x, y] < 15:
                total += 1
                mp[x, y] = (255, 0, 0)
mark.save(f'captures/{name}-flicker.png')
print(f'blinking pixels over {n - 1} frame pairs: {total} ({frames[0].width}x{frames[0].height})')
