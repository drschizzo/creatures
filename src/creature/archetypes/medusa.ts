import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildLobes } from '../../geometry';
import { anyPerpendicular, jitterDir, lerpColor, tubeAlong, UP, type Builder } from '../builder';
import { FINGER } from '../kinds';

/**
 * A round head crowned with ruffled cups, and a ring of tapering arms that curl away from it:
 * their backs paved with beads in bands, a fringe of fat fingers along both flanks, short open
 * tubes underneath.
 */
export function buildMedusa(b: Builder) {
  const { rng, pal } = b;
  const core = rng.range(0.75, 0.95);
  const count = Math.max(3, rng.int(5, 8) + b.traitInt(0, -2, 3));
  // Arms that rise into a cup or hang like an umbrella, and spiral one way round.
  const droop = rng.range(-0.55, 0.4);
  const curl = rng.range(0.5, 1.5) * (rng.chance(0.5) ? 1 : -1) * b.trait(1, 0.2, 1.8);
  const reach = rng.range(2.1, 3.0) * b.trait(1, 0.7, 1.3);
  const N = 40;
  // The wave starts in the head and runs out along the arms.
  b.spineSource = new THREE.Vector3();
  b.addSpine([new THREE.Vector3()]);
  const arms: { pts: THREE.Vector3[]; r: (t: number) => number }[] = [];
  const flesh = lerpColor(pal.p2, pal.p4, 0.3);
  for (let k = 0; k < count; k++) {
    const a0 = ((k + rng.range(-0.2, 0.2)) / count) * Math.PI * 2;
    const d = new THREE.Vector3(Math.cos(a0), rng.range(-0.15, 0.15), Math.sin(a0)).normalize();
    const p = d.clone().multiplyScalar(core * 0.55);
    const L = reach * rng.range(0.75, 1.1);
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      pts.push(p.clone());
      d.applyAxisAngle(UP, (curl * (0.5 + t)) / N);
      d.y += ((droop * 1.6) / N) * (0.3 + t);
      d.normalize();
      p.addScaledVector(d, L / N);
    }
    const r0 = core * rng.range(0.34, 0.42), ph = rng() * 6.28;
    const r = (t: number) => r0 * (1 - 0.7 * t) * (1 + 0.07 * Math.sin(t * 14 + ph));
    tubeAlong(b, pts, r, flesh, 0.04);
    arms.push({ pts, r });
  }
  b.pushBody(buildLobes([{ c: new THREE.Vector3(), r: core }], b.lumps(1.2, 0.05), (_p, out) => out.copy(flesh).multiplyScalar(0.5)));
  const body = mergeGeometries(b.body);
  const s = 0.06 / Math.sqrt(b.p.density);
  const size = b.p.elementSize;
  b.coatDepth = s * 4 * size;
  // Which part a point of the surface belongs to (-1: the head) and how far along it; null where
  // it lies inside another part (the arms start inside the head).
  const where = (p: THREE.Vector3): { arm: number; t: number } | null => {
    let own = -1, t = 0, best = p.length() / core, least = best;
    for (let k = 0; k < arms.length; k++) {
      const A = arms[k];
      let q = Infinity, at = 0;
      for (let i = 0; i <= N; i++) {
        const v = p.distanceTo(A.pts[i]) / A.r(i / N);
        if (v < q) (q = v), (at = i / N);
      }
      least = Math.min(least, q);
      if (Math.abs(q - 1) < Math.abs(best - 1)) (best = q), (own = k), (t = at);
    }
    return least < 0.86 ? null : { arm: own, t };
  };
  const crown = (n: THREE.Vector3) => n.y > 0.05;
  const pts = b.scatter(body, (p, n) => (p.length() < core * 1.2 && crown(n) ? s * 2.3 : s), s);
  const white = new THREE.Color(1, 1, 1);
  const bands = [pal.p2, pal.p3, pal.p1, pal.p4];
  for (const { p, n, gap, nearest } of pts) {
    const at = where(p);
    if (!at) continue;
    if (at.arm < 0) {
      if (crown(n)) {
        // Ruffled cups of mixed heights, pale outside and dark inside.
        const w = Math.min(nearest, s * 2.6) * rng.range(1.15, 1.4);
        const tip = b.vary(lerpColor(pal.p3, pal.p4, rng.range(0, 0.35)), 0.03);
        const inside = new THREE.Color(pal.p4.r * 0.45, pal.p4.g * 0.6, pal.p4.b * 0.6);
        b.add('trumpet', p.clone().addScaledVector(n, -s * 0.1), jitterDir(n, 0.14, rng), anyPerpendicular(n, rng), w, w * rng.range(1.9, 3.1) * (0.6 + 0.4 * size), b.vary(lerpColor(pal.p2, white, 0.5), 0.02), tip, 1, rng.range(-0.08, 0.08), undefined, inside);
      } else {
        const base = b.vary(lerpColor(pal.p2, pal.p1, 0.3), 0.03);
        b.addUniform('bead', p.clone().addScaledVector(n, -s * 0.12), n, anyPerpendicular(n, rng), gap * rng.range(1.12, 1.25), base, base.clone().lerp(pal.p1, 0.35), 0.9);
      }
      continue;
    }
    // Thinner towards the end of an arm: everything on it shrinks with it.
    const taper = 1 - 0.45 * at.t;
    if (Math.abs(n.y) < 0.38 && rng.chance(0.55)) {
      // The fringe: fat milky fingers standing out sideways, drooping a little.
      const girth = Math.min(nearest, s * 1.5) * rng.range(1.25, 1.5) * taper;
      const want = rng.range(2.4, 4.4) * (0.6 + 0.4 * size);
      const kind = want < 2.8 ? 'fingerS' : want < 3.95 ? 'finger' : 'fingerL';
      const milk = b.vary(lerpColor(pal.p1, white, 0.3), 0.015).multiplyScalar(0.86);
      const dir = jitterDir(n.clone().addScaledVector(UP, -0.25).normalize(), 0.12, rng);
      b.add(kind, p.clone().addScaledVector(n, -s * 0.15), dir, anyPerpendicular(n, rng), girth, (girth * want) / FINGER[kind], milk, milk, 1, rng.range(-0.1, 0.1), undefined, b.vary(lerpColor(pal.p3, pal.p2, 0.4), 0.04));
    } else if (n.y < -0.38) {
      if (!rng.chance(0.6)) continue;
      // Open tubes underneath.
      const base = b.vary(lerpColor(pal.p2, pal.p3, 0.5), 0.04);
      b.add('straw', p.clone().addScaledVector(n, -s * 0.2), jitterDir(n, 0.1, rng), anyPerpendicular(n, rng), Math.min(nearest * 0.95, gap) * taper, s * rng.range(1.6, 3) * taper * (0.5 + 0.5 * size), base.clone().multiplyScalar(0.8), lerpColor(base, white, 0.3), 0.8, 0, undefined, base.clone().multiplyScalar(0.3));
    } else {
      // The back: beads in bands that run across the arm, each band its own colour.
      const band = bands[Math.floor(at.t * 9 + at.arm * 0.37 + 0.6 * b.fbm(p, 0.9, 5) + 8) % bands.length];
      const base = b.vary(band, 0.035);
      b.addUniform('bead', p.clone().addScaledVector(n, -s * 0.12), n, anyPerpendicular(n, rng), gap * rng.range(1.12, 1.25), base, base.clone().lerp(pal.p1, 0.35), 0.9);
    }
  }
  // Understory: small beads of the arm's flesh between the roots of everything above.
  b.understory(body, s * 0.5, { color: () => b.vary(lerpColor(flesh, pal.p1, 0.35), 0.04) });
}
