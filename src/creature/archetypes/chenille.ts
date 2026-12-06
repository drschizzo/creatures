import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { anyPerpendicular, jitterDir, lerpColor, tubeAlong, UP, type Builder } from '../builder';

/**
 * A string of balls (film 1:18): each one crowned with thick pale rods, belted with thinner
 * ones of another colour, skirted with long drooping spines, and ruffled cups hanging underneath.
 */
export function buildChenille(b: Builder) {
  const { rng, pal } = b;
  const balls = Math.max(2, rng.int(4, 6) + b.traitInt(0, -2, 3));
  const R = rng.range(0.62, 0.72);
  const L = balls * R * 1.72;
  const sag = rng.range(-0.5, 0.5) * b.trait(1, 0.3, 2), bendZ = rng.range(-0.9, 0.9) * b.trait(1, 0.3, 1.8), ph = rng() * 6.28;
  const N = 40 * balls;
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N, x = (t - 0.5) * L;
    pts.push(new THREE.Vector3(x, sag * Math.cos(t * Math.PI * 1.3 + ph) + 0.25 * (t - 0.5), bendZ * Math.sin((t - 0.5) * Math.PI) + 0.15 * Math.sin(t * 7 + ph)));
  }
  // Balls of slightly different sizes, pinched to a narrow waist between them.
  const sizes = Array.from({ length: balls }, () => rng.range(0.82, 1.08));
  const girth = (t: number) => {
    const u = Math.min(balls - 1e-6, t * balls), k = Math.floor(u);
    return R * sizes[k] * (0.3 + 0.7 * Math.pow(Math.sin(Math.PI * (u - k)), 0.5));
  };
  // (The body in the colour of the belt, a shade down: what shows between the rods reads as their shade.)
  tubeAlong(b, pts, girth, lerpColor(pal.p2, pal.p4, 0.15).multiplyScalar(1.25), 0.02);
  const body = mergeGeometries(b.body);
  const s = 0.056 / Math.sqrt(b.p.density);
  const size = (0.55 + 0.45 * b.p.elementSize) * b.trait(1, 0.75, 1.35);
  b.coatDepth = s * 4 * size;
  /** Where along the string a point is (0..1), from the nearest sample of the centre line. */
  const along = (p: THREE.Vector3) => {
    let best = 0, d = Infinity;
    for (let i = 0; i <= N; i += 2) {
      const q = p.distanceToSquared(pts[i]);
      if (q < d) (d = q), (best = i);
    }
    return best / N;
  };
  // Latitude on a ball, with a border that wanders a little.
  const lat = (p: THREE.Vector3, n: THREE.Vector3) => n.y + 0.1 * b.n3(p, 1.3, 4);
  const scatter = b.scatter(body, (p, n) => s * (lat(p, n) > 0.25 ? 1.3 : lat(p, n) < -0.8 ? 3.2 : 0.96), s * 0.9);
  const white = new THREE.Color(1, 1, 1);
  for (const { p, n, nearest } of scatter) {
    const t = along(p);
    const u = (t * balls) % 1;
    // How far from the waist: elements there are short, or the balls would not read apart.
    const waist = THREE.MathUtils.smoothstep(Math.sin(Math.PI * u), 0.12, 0.55);
    if (waist < 0.05) continue;
    const la = lat(p, n);
    const root = p.clone().addScaledVector(n, -s * 0.15);
    if (la > 0.25) {
      const tone = b.vary(pal.p1, 0.015);
      const w = Math.min(s * 1.2, nearest * 0.95);
      b.add('rod', root, jitterDir(n, 0.06, rng), anyPerpendicular(n, rng), w, s * rng.range(3.6, 4.6) * (0.45 + 0.55 * waist) * size, lerpColor(tone, pal.p2, 0.4), lerpColor(tone, white, 0.3), 1, rng.range(-0.04, 0.04), undefined, lerpColor(pal.p2, pal.p4, 0.2));
    } else if (la > -0.45) {
      const tone = b.vary(pal.p2, 0.02);
      const w = Math.min(s * 0.86, nearest * 0.94);
      b.add('rod', root, jitterDir(n, 0.05, rng), anyPerpendicular(n, rng), w, s * rng.range(2.6, 3.2) * (0.45 + 0.55 * waist) * size, lerpColor(tone, pal.p4, 0.06), lerpColor(tone, white, 0.55), 1, rng.range(-0.04, 0.04), undefined, lerpColor(pal.p2, pal.p4, 0.3));
    } else if (la > -0.8) {
      // The skirt: long thin spines hanging down and outwards.
      const tone = b.vary(pal.p3, 0.025);
      const w = Math.min(s * 0.6, nearest * 0.9);
      const dir = jitterDir(n.clone().addScaledVector(UP, -0.55).normalize(), 0.1, rng);
      b.add('spine', root, dir, anyPerpendicular(n, rng), w, s * rng.range(4.5, 6.2) * (0.4 + 0.6 * waist) * size, lerpColor(tone, pal.p4, 0.3), lerpColor(tone, pal.p1, 0.35), 1, rng.range(-0.1, 0.1), undefined, lerpColor(pal.p4, pal.p3, 0.3));
    } else if (waist > 0.6 && rng.chance(0.8)) {
      // Underneath: ruffled cups, mouths down.
      const w = Math.min(nearest, s * 3.4) * rng.range(1.25, 1.5);
      const tone = b.vary(pal.p4, 0.03);
      b.add('trumpet', root, jitterDir(n, 0.2, rng), anyPerpendicular(n, rng), w, w * rng.range(1.25, 1.7), lerpColor(tone, pal.p1, 0.25), tone, 1, rng.range(-0.08, 0.08), undefined, tone.clone().multiplyScalar(0.4));
    }
  }
}
