import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildLobes, lobeField } from '../../geometry';
import { anyPerpendicular, jitterDir, lerpColor, type Builder } from '../builder';
import { FINGER } from '../kinds';
import { growLobes, openness } from './lobes';

const _tip = new THREE.Vector3();

/**
 * Cobalt body of budding lobes, every bud a rosette of fat milky fingers with round tips — white,
 * some washed with lavender or pale green — and here and there a patch of open yellow-green
 * tubes; the blue shows where the fingers part (the anemone at 0:28 in the film).
 */
export function buildAnemone(b: Builder) {
  const { rng, pal } = b;
  const lobes = growLobes(b, rng.range(0.6, 0.68), rng.int(6, 8) + b.traitInt(0, -3, 3), { size: [0.58, 0.78], chain: [1, 2], reach: 1.45 });
  const blue = pal.p3;
  b.pushBody(buildLobes(lobes, b.lumps(1.3, 0.05), (_p, out) => out.copy(blue).multiplyScalar(0.55)));
  const body = mergeGeometries(b.body);
  const s = 0.108 / Math.sqrt(b.p.density);
  // (Fat fingers: their length follows the slider at half strength, or they turn into bristles.)
  const size = (0.7 + 0.2 * b.p.elementSize) * b.trait(1, 0.75, 1.3);
  const patch = (p: THREE.Vector3) => b.fbm(p, 0.8, 6);
  // Girth comes in zones (thin fingers here, fat ones there), length varies from one finger to
  // the next, and hollow tubes are mixed in everywhere, thicker in their own patches.
  const girth = (p: THREE.Vector3) => 1 + 0.32 * b.fbm(p, 0.6, 17);
  // In the valleys between buds the fingers of both sides converge: there they stand closer, thinner
  // and shorter, so the coat stays dense without crossing.
  const openAt = (p: THREE.Vector3, n: THREE.Vector3) => openness(lobes, p, n, s * 3.5 * size);
  const pts = b.scatter(body, (p, n) => s * girth(p) * (0.55 + 0.45 * openAt(p, n)), s * 0.37);
  b.coatDepth = s * 4 * size;
  const white = new THREE.Color(1, 1, 1);
  const lavender = new THREE.Color('#cdc4ea');
  const yellow = new THREE.Color('#d9d27a');
  // The film's fingers are milky white with a rosy glow from within: the flesh colour below is
  // what light is filtered by as it crosses a finger, not a paint.
  const flesh = new THREE.Color('#f2b0c2');
  // (Their inner colour — what the light takes on inside: rose for most, lilac or leaf green in the tinted zones.)
  const lilac = new THREE.Color('#b9aee8');
  const leaf = new THREE.Color('#c4d890');
  // With the physical subsurface model the inner colour sets how far each channel travels
  // (flesh.ts, uSsSpread): at full strength the fingers came out rose and lilac all over, the film's
  // are white with a faint tint in the shade. (Not paled until 2026-12-07, for the hand-made terms.)
  const INNER_PALE = 0.75;
  const green = lerpColor(pal.p2, white, 0.25);
  for (const { p, n, nearest } of pts) {
    const g = patch(p);
    const open = openAt(p, n);
    const local = s * girth(p);
    const w = Math.min(local * (0.55 + 0.45 * open) * 1.15, nearest) * 0.98;
    // On a convex bud the fingers splay: at their tips they stand further apart than at their
    // roots, by 1 + length / radius of curvature — which for the body's field is f^-1/4 at the
    // tip. They swell towards the tip by that much (the primitive is about half as wide at the
    // root), so the pack closes over the body without the heads pressing on each other.
    // Three lengths mixed: stubs, the bulk, and a few long ones that stand out of the pack.
    const pick = rng();
    const rel = (pick < 0.18 ? rng.range(1.7, 2.3) : pick < 0.88 ? rng.range(2.8, 3.8) : rng.range(4.2, 5)) * (0.9 + 0.2 * b.n3(p, 1.1, 9));
    const reach = local * rel * (0.6 + 0.4 * open) * size * 1.55;
    const tipAt = _tip.copy(p).addScaledVector(n, reach);
    const splay = THREE.MathUtils.clamp(Math.pow(Math.max(lobeField(lobes, tipAt.x, tipAt.y, tipAt.z), 0.02), -0.25), 1, 1.85);
    const fat = w * Math.min(splay, 1.32) * 0.9;
    const root = p.clone().addScaledVector(n, -s * 0.15);
    const dir = jitterDir(n, 0.1 * open, rng);
    // Tints come in soft zones: green around the tube patches, lavender elsewhere, most stay white.
    const tintG = THREE.MathUtils.smoothstep(g, 0.15, 0.45) * rng.range(0.3, 0.9);
    const tintL = THREE.MathUtils.smoothstep(b.fbm(p, 0.9, 31), 0.1, 0.5) * rng.range(0.2, 0.7);
    const tone = b.vary(lerpColor(lerpColor(pal.p1, lavender, tintL * 0.38), green, tintG * 0.38), 0.015);
    if (rng.chance(g > 0.42 ? 0.7 : 0.1)) {
      // Open tubes: yellow-green in their patches, pale like their neighbours elsewhere; dark inside.
      const base = b.vary(g > 0.3 ? lerpColor(pal.p2, yellow, rng.range(0.2, 0.7)) : lerpColor(tone, green, 0.5), 0.03);
      b.add('straw', root, dir, anyPerpendicular(n, rng), w * 1.0, w * Math.min(rel, 3.2) * 0.75 * (0.6 + 0.4 * open) * size, base.clone().multiplyScalar(0.75), lerpColor(base, white, 0.25), 0.8, 0, undefined, base.clone().multiplyScalar(0.3));
      continue;
    }
    // The proportion nearest to the wanted length, scaled the rest of the way.
    const want = Math.max(1.6, reach / fat);
    const kind = want < 2.8 ? 'fingerS' : want < 3.95 ? 'finger' : 'fingerL';
    const girth2 = fat * rng.range(0.92, 1);
    // One milky tone from root to tip: the colour comes from the light crossing the finger (`inner`).
    const milk = lerpColor(tone, white, 0.15).multiplyScalar(0.84);
    b.add(kind, root, dir, anyPerpendicular(n, rng), girth2, (girth2 * want) / FINGER[kind], milk, milk, 1, rng.range(-0.09, 0.09) * open, undefined, lerpColor(lerpColor(lerpColor(flesh, lilac, tintL * 1.3), leaf, tintG * 1.2), white, INNER_PALE));
  }
}
