import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildLobes } from '../../geometry';
import { anyPerpendicular, jitterDir, lerpColor, type Builder } from '../builder';
import { growLobes, openness } from './lobes';

/**
 * Budding balls bristling with fat tapering spines (film 0:54): each bud has a crown where the
 * spines are short and pale, ringed by long ones; colour drifts between two tones over the body
 * and the roots sink into a warm, saturated shade.
 */
export function buildUrchin(b: Builder) {
  const { rng, pal } = b;
  const lobes = growLobes(b, rng.range(0.8, 0.95), rng.int(2, 4) + b.traitInt(0, -2, 3), { size: [0.74, 1.0], chain: [1, 2], reach: 2.1 });
  const deep = lerpColor(pal.p4, pal.p1, 0.15);
  b.pushBody(buildLobes(lobes, b.lumps(1.2, 0.04), (_p, out) => out.copy(lerpColor(pal.p1, pal.p4, 0.55)).multiplyScalar(0.6)));
  const body = mergeGeometries(b.body);
  // About 3 000 spines whatever the size of the body (a rough area: the balls overlap).
  const area = 4 * Math.PI * 0.62 * lobes.reduce((sum, l) => sum + l.r * l.r, 0);
  const s = Math.max(0.062, Math.sqrt(area / 3900)) / Math.sqrt(b.p.density);
  const size = (0.55 + 0.45 * b.p.elementSize) * b.trait(1, 0.7, 1.45);
  // Each bud's crown faces away from the centre, a little off: the core's faces the camera's side.
  const poles = lobes.map((l, i) => (i === 0 ? jitterDir(new THREE.Vector3(0.2, 0.6, 0.75).normalize(), 0.5, rng) : jitterDir(l.c.clone().normalize(), 0.35, rng)));
  const rel = new THREE.Vector3();
  /** 1 at the middle of the crown of the bud this point belongs to, falling to -1 at its back. */
  const crownAt = (p: THREE.Vector3) => {
    let best = -1, w = 0;
    for (let i = 0; i < lobes.length; i++) {
      const q = (lobes[i].r * lobes[i].r) / (rel.subVectors(p, lobes[i].c).lengthSq() + 1e-9);
      if (q > w) (w = q), (best = i);
    }
    return rel.subVectors(p, lobes[best].c).normalize().dot(poles[best]);
  };
  const reach = s * 6 * size;
  const pts = b.scatter(body, (p, n) => s * (0.74 + 0.26 * openness(lobes, p, n, reach)), s * 0.72);
  b.coatDepth = reach * 0.6;
  const white = new THREE.Color(1, 1, 1);
  for (const { p, n, nearest } of pts) {
    const open = openness(lobes, p, n, reach);
    const crown = crownAt(p) + 0.08 * b.n3(p, 1.6, 21);
    // Short in the eye of the crown, longest on the ring around it, medium on the flanks.
    const eye = THREE.MathUtils.smoothstep(crown, 0.72, 0.95);
    const ring = THREE.MathUtils.smoothstep(crown, 0.25, 0.6) * (1 - eye);
    const len = s * (3.7 + 2.3 * ring - 1.3 * eye) * rng.range(0.88, 1.08) * (0.3 + 0.7 * open) * size;
    const zone = THREE.MathUtils.smoothstep(0.5 + 0.7 * b.fbm(p, 0.5, 11) + 0.35 * eye - 0.2 * ring, 0.35, 0.7);
    const tone = b.vary(lerpColor(pal.p1, pal.p2, zone), 0.02);
    const w = Math.min(s * (0.84 + 0.1 * ring), nearest * 0.9) * (0.62 + 0.38 * open);
    // Spines lean away from the eye of their crown, like a parted fur.
    const dir = jitterDir(n, 0.07 * open, rng);
    b.add('spine', p.clone().addScaledVector(n, -s * 0.15), dir, anyPerpendicular(n, rng), w, len, lerpColor(tone, pal.p4, 0.22 - 0.14 * zone), lerpColor(tone, white, 0.34), 1, rng.range(-0.03, 0.03) * open, undefined, lerpColor(pal.p4, tone, 0.25 + 0.6 * zone));
  }
}
