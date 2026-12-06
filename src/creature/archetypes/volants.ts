import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildFrill, buildTube, frames } from '../../geometry';
import { anyPerpendicular, jitterDir, lerpColor, type Builder } from '../builder';

/**
 * A snaking tube in a fur of short spines, with ruffled frills running along it (film 0:12): a
 * wide pale one, and a narrower one of another colour nested against it.
 */
export function buildVolants(b: Builder) {
  const { rng, pal } = b;
  const R = rng.range(0.46, 0.56);
  const L = rng.range(5.2, 6.4) * b.trait(1, 0.7, 1.2);
  const bendY = rng.range(0.7, 1.15), bendZ = rng.range(0.5, 1.0), ph = rng() * 6.28, turns = rng.range(0.85, 1.25);
  const N = 640;
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    pts.push(new THREE.Vector3((t - 0.5) * L, bendY * Math.sin(t * Math.PI * 2 * turns + ph), bendZ * Math.cos(t * Math.PI * 2 * turns * 0.8 + ph * 1.3)));
  }
  const radius = (t: number) => R * (0.8 + 0.2 * Math.sin(Math.PI * t)) * (0.93 + 0.07 * Math.sin(t * 23 + ph));
  const radii = pts.map((_, i) => radius(i / N));
  const flesh = lerpColor(pal.p2, pal.p4, 0.3);
  b.addSpine(pts);
  b.pushBody(buildTube(pts, radii, { radial: 48, color: (_t, out) => out.copy(flesh).multiplyScalar(0.6), thin: () => 0.03, capStart: true, capEnd: true, bump: b.lumps(1.1, 0.02) }));
  const tube = mergeGeometries(b.body);

  // The frills: rooted along lines that wind slowly round the tube, fading out at both ends.
  // Half-way along, the wide frill stands up across the view (and a little towards the viewer):
  // its face is what shows, as in the film. Pointed at the viewer it was seen edge on.
  const twist = rng.range(1.2, 2.6) * (rng.chance(0.5) ? 1 : -1) * b.trait(1, 0.3, 1.6);
  const mid = Math.round(N / 2), fr = frames(pts);
  const facing = new THREE.Vector3(rng.range(-0.3, 0.3), 1, rng.range(0.25, 0.6)).normalize();
  const a0 = Math.atan2(facing.dot(fr.B[mid]), facing.dot(fr.N[mid])) - twist * 0.5;
  const fade = (t: number) => THREE.MathUtils.smoothstep(Math.min(t, 1 - t), 0.02, 0.14);
  const white = new THREE.Color(1, 1, 1);
  const black = new THREE.Color(0, 0, 0);
  // Proportions read off the film (0:12), in tube radii: the wide frill stands about 1.2 out (1.4-1.7 here, part of it hidden in the fur) with
  // a fold every 0.5, the dark one 0.6-0.7 with a fold every 0.33, the violet one just shows past
  // the wide one; the three are rooted side by side (under half a radian apart), and the fur is a
  // quarter of a radius long. (First version: frills twice as wide, fur twice as long.)
  // Each is a meander: a swing of 0.6 of a fold's length and a curl of 1.17 are those of the curve
  // whose direction swings by 1.9 rad (loops that just overhang).
  // The wide one, pale and translucent; against it on the fur's side a narrow dark one, glossy,
  // tightly crimped (it is the one that takes the iridescence); sometimes a third, pale violet.
  const rows = [
    { da: 0, w: R * rng.range(1.4, 1.7), swing: 0.25, pleat: rng.range(0.4, 0.44), curl: 1.17, thick: 0.1, edge: lerpColor(pal.p1, white, 0.25), root: lerpColor(pal.p4, pal.p2, 0.35), sheen: pal.p1 },
    { da: rng.range(0.44, 0.52), w: R * rng.range(0.68, 0.8), swing: 0.3, pleat: rng.range(0.48, 0.52), curl: 1.17, thick: 0.12, edge: lerpColor(pal.p3, black, 0.72), root: lerpColor(lerpColor(pal.p3, pal.p4, 0.4), black, 0.86), sheen: lerpColor(pal.p3, black, 0.45) },
  ];
  if (rng.chance(0.6)) rows.push({ da: -rng.range(0.46, 0.55), w: R * rng.range(1.5, 1.8), swing: 0.14, pleat: rng.range(0.22, 0.25), curl: 1.17, thick: 0.08, edge: lerpColor(pal.p3, white, 0.55), root: lerpColor(pal.p4, pal.p2, 0.3), sheen: lerpColor(pal.p3, white, 0.3) });
  const angleOf = (da: number) => (t: number) => a0 + da + twist * t;
  for (const row of rows) {
    // (A fold about a fifth as long as its frill is wide: a ruffle, not a wave.)
    const folds = Math.round((L * 1.15) / (row.w * row.pleat));
    b.pushBody(
      buildFrill({
        points: pts,
        radii,
        angle: angleOf(row.da),
        width: (t) => row.w * fade(t) + 1e-3,
        folds,
        swing: row.swing,
        curl: row.curl,
        phase: ph + row.da * 2,
        thickness: R * row.thick,
        // Deep at the root, pale at the edge, with a pearly drift of tone along the folds.
        color: (t, v, out) => out.copy(row.root).lerp(row.edge, THREE.MathUtils.smoothstep(v, 0.1, 0.8)).lerp(row.sheen, 0.22 * v * (0.5 + 0.5 * Math.sin(t * folds * 2.1 + v * 3))),
        thin: 0.9,
      }),
    );
  }

  // The fur: short tapering spines, about 4 500 whatever the length, none where a frill stands.
  const area = 2 * Math.PI * R * 0.9 * L * 1.15;
  const s = Math.max(0.05, Math.sqrt(area / 7800)) / Math.sqrt(b.p.density);
  const size = 0.55 + 0.45 * b.p.elementSize;
  const h = R * 0.27 * size;
  b.coatDepth = h * 0.6;
  const { N: FN, B: FB } = frames(pts);
  const rel = new THREE.Vector3();
  const where = (p: THREE.Vector3) => {
    let best = 0, d = Infinity;
    for (let i = 0; i <= N; i += 2) {
      const q = p.distanceToSquared(pts[i]);
      if (q < d) (d = q), (best = i);
    }
    rel.subVectors(p, pts[best]);
    return { t: best / N, a: Math.atan2(rel.dot(FB[best]), rel.dot(FN[best])), r: Math.sqrt(d) };
  };
  for (const { p, n, nearest } of b.scatter(tube, () => s, s)) {
    const at = where(p);
    // Clear of the foot of every frill, by what its first folds swing over at the height of a spine.
    let clear = true;
    for (const row of rows) {
      const da = Math.atan2(Math.sin(at.a - angleOf(row.da)(at.t)), Math.cos(at.a - angleOf(row.da)(at.t)));
      if (Math.abs(da) * at.r < (h * row.swing * 1.1 + s * 0.9 + R * 0.06) * fade(at.t)) clear = false;
    }
    // Nor between the frills, which stand too close for a hair to sway there without touching one.
    const mid = Math.atan2(Math.sin(at.a - angleOf(0)(at.t)), Math.cos(at.a - angleOf(0)(at.t)));
    if (fade(at.t) > 0.5 && mid > Math.min(...rows.map((r) => r.da)) && mid < Math.max(...rows.map((r) => r.da))) clear = false;
    if (!clear) continue;
    const zone = 0.5 + 0.5 * b.fbm(p, 0.45, 9);
    const tone = b.vary(lerpColor(pal.p2, pal.p4, 0.02 + 0.2 * zone), 0.02);
    const w = Math.min(s * 0.82, nearest * 0.9);
    b.add('spine', p.clone().addScaledVector(n, -s * 0.15), jitterDir(n, 0.08, rng), anyPerpendicular(n, rng), w, h * rng.range(0.8, 1.1), lerpColor(tone, pal.p4, 0.12), lerpColor(tone, white, 0.6), 1, rng.range(-0.04, 0.04), undefined, lerpColor(pal.p4, tone, 0.6));
  }
}
