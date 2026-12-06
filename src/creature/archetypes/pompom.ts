import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildLobes } from '../../geometry';
import { anyPerpendicular, jitterDir, lerpColor, type Builder } from '../builder';
import { growLobes, openness } from './lobes';

/** Furry spheres of white bristles with glossy blue coins stuck in, and green straw patches. */
export function buildPompom(b: Builder) {
  const { rng, pal } = b;
  // A core with buds and short arms rather than a ball (the film's furry lobes).
  const lobes = growLobes(b, rng.range(0.85, 1.05), rng.int(3, 5) + b.traitInt(0, -3, 2), { size: [0.5, 0.8], chain: [1, 3], reach: 1.2 });
  b.pushBody(buildLobes(lobes, b.lumps(1.2, 0.08), (_p, out) => out.copy(pal.p1).multiplyScalar(0.6)));
  const body = mergeGeometries(b.body);
  const s = 0.058 / Math.sqrt(b.p.density);
  const size = b.p.elementSize * b.trait(1, 0.75, 1.2);
  const discShare = b.trait(0.75, 0.15, 1);
  const patch = (p: THREE.Vector3) => b.fbm(p, 0.95, 6);
  const pts = b.scatter(body, (p) => (patch(p) > 0.3 ? s * 1.3 : s), s);
  b.coatDepth = s * 8 * size;
  const white = pal.p1;
  for (const { p, n: nn } of pts) {
    const open = openness(lobes, p, nn, s * 8 * size);
    if (patch(p) > 0.3) {
      const base = b.vary(pal.p2, 0.04);
      b.add('straw', p, jitterDir(nn, 0.08, rng), anyPerpendicular(nn, rng), s * 1.08, s * rng.range(1.6, 3.2) * open * (0.5 + 0.5 * size), base.clone().multiplyScalar(0.8), lerpColor(base, white, 0.3), 0.8);
    } else {
      // Fur of mixed lengths: an undercoat of short bristles, the bulk, and long guard hairs.
      const pick = rng();
      const len = s * (pick < 0.2 ? rng.range(3.5, 5.5) : pick < 0.9 ? rng.range(5.5, 8.5) : rng.range(9, 10.5)) * (0.8 + 0.25 * b.n3(p, 1.4, 3)) * open * (0.4 + 0.6 * size);
      const base = b.vary(white, 0.02);
      b.add('bristle', p, jitterDir(nn, 0.07 * open, rng), anyPerpendicular(nn, rng), s * rng.range(0.55, 0.7) * (0.6 + 0.4 * open), len, base.clone().multiplyScalar(0.92), base, 0.9, rng.range(-0.05, 0.05));
    }
  }
  // Blue discs standing on stalks in the fur (the film's blue-disc shot): rooted on the body, they
  // sway with the coat and part it instead of floating in it.
  const discs = b.scatter(body, () => s * 7, s * 7, 120);
  for (const { p, n: nn } of discs) {
    if (!rng.chance(discShare)) continue;
    const open = openness(lobes, p, nn, s * 8 * size);
    const d = s * rng.range(3.2, 5.2) * (0.5 + 0.5 * open);
    b.addUniform('paddle', p, jitterDir(nn, 0.25 * open, rng), anyPerpendicular(nn, rng), d * (0.7 + 0.3 * size), b.vary(lerpColor(pal.p3, pal.p4, 0.4), 0.04), b.vary(pal.p3, 0.04), 0.5, rng.range(-0.1, 0.1));
  }
}
