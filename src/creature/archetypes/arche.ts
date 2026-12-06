import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { anyPerpendicular, jitterDir, lerpColor, tubeAlong, type Builder } from '../builder';

const X = new THREE.Vector3(1, 0, 0);
const LEAN = 0.7;

/**
 * An arch in one colour (film 0:41): its back paved with stacks of discs of all sizes and beads
 * between them, its flanks and feet a fringe of long pins.
 */
export function buildArche(b: Builder) {
  const { rng, pal } = b;
  const R = rng.range(1.15, 1.4);
  const span = Math.PI * rng.range(0.58, 0.72) * b.trait(1, 0.75, 1.3);
  const tall = rng.range(0.85, 1.2) * b.trait(1, 0.8, 1.3), twist = rng.range(-0.5, 0.5) * b.trait(1, 0, 2.5), ph = rng() * 6.28;
  const N = 120;
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N, a = (t - 0.5) * 2 * span;
    // (Leaning towards the viewer, who looks at its back from above as in the film.)
    pts.push(new THREE.Vector3(Math.sin(a) * R, Math.cos(a) * R * tall, twist * Math.sin(a) + 0.12 * Math.sin(t * 9 + ph)).applyAxisAngle(X, LEAN));
  }
  const across = new THREE.Vector3(0, 0, 1).applyAxisAngle(X, LEAN);
  const girth = (t: number) => 0.44 * (0.9 + 0.1 * Math.sin(t * 13 + ph)) * (0.72 + 0.28 * Math.sin(Math.PI * t));
  // (Kept in the shade like every body: lit, the little that shows between the discs catches the
  // screen-space occlusion of everything standing on it, as dark patches that move with the view.)
  tubeAlong(b, pts, girth, lerpColor(pal.p2, pal.p4, 0.5), 0.05);
  const body = mergeGeometries(b.body);
  const s = 0.052 / Math.sqrt(b.p.density);
  const size = (0.6 + 0.4 * b.p.elementSize) * b.trait(1, 0.75, 1.5);
  b.coatDepth = s * 3;
  // 1 on the back of the arch (facing away from its centre), -1 inside it.
  const centre = new THREE.Vector3(0, 0.1 * R, 0).applyAxisAngle(X, LEAN);
  const out = new THREE.Vector3();
  const back = (p: THREE.Vector3, n: THREE.Vector3) => {
    out.subVectors(p, centre);
    return n.dot(out.addScaledVector(across, -out.dot(across)).normalize()) + 0.12 * b.n3(p, 1.1, 8);
  };
  const white = new THREE.Color(1, 1, 1);
  const tone = (p: THREE.Vector3) => b.vary(lerpColor(pal.p1, pal.p2, 0.5 + 0.5 * b.fbm(p, 0.6, 5)), 0.02);
  // The stacks first, of mixed sizes, each with its own room.
  const drumAt = (p: THREE.Vector3) => s * (3.1 + 1.9 * b.n3(p, 0.8, 12));
  const drums: { p: THREE.Vector3; r: number }[] = [];
  for (const { p, n, nearest } of b.scatter(body, (p, n) => (back(p, n) > 0.25 ? drumAt(p) : 0), s * 1.1)) {
    if (!rng.chance(0.85)) continue;
    const d = Math.min(drumAt(p), nearest) * rng.range(0.82, 1.06);
    const c = tone(p);
    b.addUniform('drum', p.clone().addScaledVector(n, -d * 0.04), jitterDir(n, 0.22, rng), anyPerpendicular(n, rng), d, lerpColor(c, pal.p4, 0.3), lerpColor(c, pal.p3, 0.3), 0.9);
    drums.push({ p, r: d * 0.46 });
  }
  const beads: { p: THREE.Vector3; r: number }[] = [];
  for (const { p, n, gap, nearest } of b.scatter(body, (p, n) => (back(p, n) > 0.1 ? s * (1.0 + 0.3 * b.n3(p, 0.9, 30)) : s * 1.1), s)) {
    const k = back(p, n);
    const c = tone(p);
    if (k > 0.1) {
      const d = gap * rng.range(1.1, 1.22);
      if (drums.some((o) => o.p.distanceToSquared(p) < (o.r + d * 0.38) ** 2)) continue;
      b.addUniform('bead', p.clone().addScaledVector(n, -s * 0.12), n, anyPerpendicular(n, rng), d, lerpColor(c, pal.p4, 0.25), lerpColor(c, pal.p3, 0.5), 0.9);
      beads.push({ p, r: d * 0.5 });
    } else {
      // Pins of mixed lengths, a few stubs among them; longer towards the feet.
      const pick = rng();
      const h = s * (pick < 0.3 ? rng.range(0.45, 0.6) : rng.range(0.62, 1.0)) * (0.85 - 0.5 * Math.max(k, -0.6)) * size;
      const w = Math.min(h, nearest * 1.5);
      b.addUniform('hair', p.clone().addScaledVector(n, -s * 0.1), jitterDir(n, 0.12, rng), anyPerpendicular(n, rng), w, lerpColor(c, pal.p4, 0.35), lerpColor(c, white, 0.35), 1, rng.range(-0.06, 0.06));
    }
  }
  // Small beads in what is left between discs and beads, so the back is paved and no bare body shows.
  const f = s * 0.5;
  for (const { p, n, gap } of b.scatter(body, (p, n) => (back(p, n) > 0.1 ? f : 0), f)) {
    const d = Math.min(gap, f * 1.6) * 1.1;
    if (drums.some((o) => o.p.distanceToSquared(p) < (o.r + d * 0.3) ** 2)) continue;
    if (beads.some((o) => o.p.distanceToSquared(p) < (o.r + d * 0.3) ** 2)) continue;
    const c = tone(p);
    b.addUniform('bead', p.clone().addScaledVector(n, -f * 0.12), n, anyPerpendicular(n, rng), d, lerpColor(c, pal.p4, 0.3), lerpColor(c, pal.p3, 0.4), 0.9);
  }
}
