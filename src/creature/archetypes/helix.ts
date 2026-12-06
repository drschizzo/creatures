import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { anyPerpendicular, jitterDir, lerpColor, tubeAlong, UP, type Builder } from '../builder';

/** Spiralling tube paved with pastel beads, its outer edge lined with ball-tipped tentacles. */
/** How far round the tube the tentacles reach (cosine of the angle from its outer edge). */
const EDGE = 0.7;

export function buildHelix(b: Builder) {
  const { rng, pal } = b;
  const turns = rng.range(1.1, 1.7) * b.trait(1, 0.7, 1.4);
  const R = rng.range(1.0, 1.35);
  const pitch = rng.range(1.9, 2.6);
  const wob = rng.range(0.06, 0.14) * b.trait(1, 0.3, 2.2), wobPhase = rng() * 6.28, lean = rng.range(-0.6, 0.6);
  // Three ways for the tube to run: coiled like a conch, snaking flat with humps, or bent into a
  // horseshoe. (Read off the seed rather than drawn: the other draws stay what they were, and
  // with them the creatures already known by their seed.)
  const form = (['conch', 'conch', 'conch', 'conch', 'snake', 'snake', 'horseshoe'] as const)[b.p.seed % 7];
  // How many of the edge points grow a tentacle rather than a bead.
  const tentacles = b.trait(0.42, 0.2, 0.7);
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 140; i++) {
    const t = i / 140;
    if (form === 'snake') {
      const x = (t - 0.5) * 3.4 * R * turns;
      const sway = 0.75 * R * Math.sin(t * Math.PI * 2 * (0.9 + 0.5 * turns) + wobPhase);
      pts.push(new THREE.Vector3(x, 0.38 * pitch * Math.sin(t * Math.PI * 2 * 1.3 + wobPhase * 1.7) * (0.4 + t), sway + lean * (t - 0.5)));
    } else if (form === 'horseshoe') {
      const a = (t - 0.5) * Math.PI * (1.35 + 0.25 * turns);
      const Rt = R * 1.45 * (1 + wob * Math.sin(t * 9 + wobPhase));
      pts.push(new THREE.Vector3(Math.sin(a) * Rt, 0.3 * pitch * Math.cos(a * 2 + wobPhase) + lean * (t - 0.5), Math.cos(a) * Rt - R * 0.4));
    } else {
      const a = t * turns * Math.PI * 2;
      // A conch rather than a spring: the coil tightens towards the top and its axis wanders.
      const Rt = R * (1.2 - 0.55 * t) * (1 + wob * Math.sin(t * 9 + wobPhase));
      pts.push(new THREE.Vector3(Math.cos(a) * Rt + lean * (t - 0.5), (t - 0.5) * turns * pitch, Math.sin(a) * Rt));
    }
  }
  // The tube swells in the middle, pinches now and then, and tapers to both ends.
  const girth = (t: number) => 0.5 * (0.8 + 0.28 * Math.sin(t * 17) + 0.12 * Math.sin(t * 41 + wobPhase)) * (0.45 + 0.75 * Math.sin(Math.PI * Math.pow(t, 0.8)) ** 0.6);
  tubeAlong(b, pts, girth, lerpColor(pal.p2, pal.p4, 0.3), 0.08);
  const body = mergeGeometries(b.body);
  const s = 0.06 / Math.sqrt(b.p.density);
  const size = b.p.elementSize;
  const outward = (p: THREE.Vector3) => new THREE.Vector3(p.x, 0, p.z).normalize();
  // The tentacles line the outside of the coil; on a body that lies flat, its back.
  const edge = form === 'conch' ? (p: THREE.Vector3, n: THREE.Vector3) => n.dot(outward(p)) : (_p: THREE.Vector3, n: THREE.Vector3) => n.y;
  // (The tentacled edge is sown as closely as the beaded flanks: two points in five grow a
  // tentacle, the others a bead at its foot, so the body does not show between the stalks.)
  const pts2 = b.scatter(body, (p, n) => (edge(p, n) > EDGE ? s * 0.85 : s), s * 0.85);
  b.coatDepth = s * 4 * size;
  const zones = [pal.p2, pal.p3, pal.p4, pal.p1];
  for (const { p, n, gap } of pts2) {
    const e = edge(p, n);
    const z = THREE.MathUtils.clamp(0.5 + 0.6 * b.fbm(p, 0.7, 4), 0, 0.999);
    const zi = z * (zones.length - 1);
    const i0 = Math.floor(zi);
    const zc = lerpColor(zones[i0], zones[Math.min(zones.length - 1, i0 + 1)], THREE.MathUtils.smoothstep(zi - i0, 0.55, 1));
    if (e > EDGE && rng.chance(tentacles)) {
      const tip = b.vary(lerpColor(pal.p1, pal.p3, 0.35), 0.03);
      const dir = jitterDir(n.clone().addScaledVector(UP, rng.range(-0.3, 0.3)).normalize(), 0.15, rng);
      // Tentacles of mixed sizes, a third of them short.
      b.addUniform(rng.chance(0.3) ? 'clubShort' : 'clubLong', p, dir, UP, s * rng.range(0.8, 1.3) * size, b.vary(lerpColor(pal.p4, pal.p1, 0.5), 0.03), tip, 1, rng.range(-0.25, 0.25));
    } else if (e < -0.8 && rng.chance(0.4)) {
      b.addUniform('clubShort', p, jitterDir(n, 0.2, rng), UP, s * rng.range(1.0, 1.25) * size, b.vary(zc, 0.03), b.vary(lerpColor(zc, pal.p1, 0.4), 0.03), 1);
    } else {
      const base = b.vary(zc, 0.035);
      b.addUniform('bead', p.clone().addScaledVector(n, -s * 0.12), n, anyPerpendicular(n, rng), gap * rng.range(1.12, 1.25), base, base.clone().lerp(pal.p1, 0.35), 0.9);
    }
  }
}
