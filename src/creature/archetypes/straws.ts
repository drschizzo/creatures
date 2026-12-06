import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createRng } from '../../rng';
import { buildBlob, buildSheet } from '../../geometry';
import { ribbonSpan } from '../../waves';
import { anyPerpendicular, jitterDir, lerpColor, UP, type Builder } from '../builder';

const PALE_TEAL = new THREE.Color(0.8, 0.93, 0.9);

/** Columns or a blob bristling with open straws in waving colour bands (orange/teal shot). */
export function buildStraws(b: Builder) {
  const { rng, pal } = b;
  // Variant drawn from its own stream so it does not shift the rest of the creature.
  const columns = createRng(b.p.seed ^ 0x2c1b3c6d)() < 0.7;
  const size = b.p.elementSize;
  if (columns) {
    // One large sheet standing on its edge, folded back and forth on itself like a ribbon of
    // pasta (film 0:55), open at the top: the folds lean, flare and are of uneven depth. Straws
    // grow straight out of both faces and splay over the thick rounded rim (the fringe). The gait
    // (motion.ts) runs a wave of compression across the folds, which close up and open out.
    const flip = b.p.seed % 2 === 0 ? -1 : 1;
    // (Shorter than it was, -2.3, and with one fold less: the coat's area is what its physics costs.)
    const bottom = -1.15;
    const wall = 0.22;
    const s = 0.064 / Math.sqrt(b.p.density);
    const bandPeriod = rng.range(0.58, 0.66) * b.trait(1, 0.6, 1.8);
    const bandPhase = rng() * 6.28;
    b.anchor.set(0, bottom, 0);
    // A small creature: scaled up to the common size its straws would be coarse, or as many as before.
    b.fit = 0.8;
    b.coatDepth = s * 3 * size;
    // What shows between the straws is the sheet itself: deep red-orange, never black.
    const deep = new THREE.Color(pal.p1.r * 0.22, pal.p1.g * 0.1, pal.p1.b * 0.04);

    // The sheet is built flat, along x, and folded by the shader into meanders that travel along
    // it (flesh.ts, setRibbon): the coat is placed, pruned and simulated on the flat sheet, where
    // nothing ever closes in on it, and carried rigidly onto the folds.
    const FOLDS = b.traitInt(4, 3, 5);
    const angle = rng.range(1.4, 1.48);
    // Two folds to a wave, 1.1 apart once folded.
    const kappa = (Math.PI * 2 * ribbonSpan(angle)) / 2.2;
    const S = (FOLDS * Math.PI) / kappa;
    const M = 260;
    const line: [number, number][] = [];
    for (let j = 0; j <= M; j++) line.push([(j / M - 0.5) * S, 0]);
    // Rim: uneven, sagging towards the free edges, with one deep notch.
    const ph = rng() * 6.28, ph2 = rng() * 6.28;
    const topY = rng.range(0.62, 0.74) * b.trait(1, 0.75, 1.35);
    const notchAt = rng.range(0.3, 0.7);
    const top = (u: number) =>
      topY + 0.22 * Math.sin(u * 9.5 + ph) + 0.1 * Math.sin(u * 23 + ph2) - 0.35 * Math.exp(-((Math.min(u, 1 - u) / 0.06) ** 2)) - 0.5 * Math.exp(-(((u - notchAt) / 0.035) ** 2));
    const place = (px: number, pz: number, y: number, out: THREE.Vector3) => out.set(px, y, pz);
    // (Coated down to and round its lower edge, which is rounded like the rim.)
    const sheet = buildSheet({ line, top, bottom, wall, place, color: deep, rows: 40 });
    b.pushBody(sheet);
    // Room between two facing walls once folded, of which each side takes under a third.
    const free = 1.1 * Math.sin(angle) - wall;

    let longest = 0;
    const pts = b.scatter(sheet, () => s, s);
    for (const { p, n, gap, nearest } of pts) {
      const u = THREE.MathUtils.clamp(p.x / S + 0.5, 0, 1);
      const rimY = top(u);
      const below = rimY - p.y;
      // 0 on the wall, 1 on the rim.
      const rim = THREE.MathUtils.smoothstep(p.y, rimY - 0.12, rimY + 0.04);
      // Straight out of the wall (open ends towards the viewer); over the rim the surface normal
      // turns from one face to the other through the vertical, which splays the fringe.
      // They tilt upwards, so a camera looking down sees their open ends as rings.
      // …and near the lower edge they turn down instead, splaying over it as they do over the rim.
      const low = 1 - THREE.MathUtils.smoothstep(p.y, bottom - 0.05, bottom + 0.3);
      const dir = n.clone().addScaledVector(UP, THREE.MathUtils.lerp(0.4 + 0.4 * rim, -0.45, low)).normalize();
      // Narrow teal rings, zigzagging along the sheet, on orange; the rim stays orange.
      const zig = Math.abs((((u * FOLDS * 3.2 + ph) % 2) + 2) % 2 - 1);
      const v = ((p.y - topY) / bandPeriod) * 6.2832 + bandPhase + 2.2 * zig + 0.5 * b.fbm(p, 0.8, 2);
      const kk = THREE.MathUtils.smoothstep(Math.sin(v), 0.4, 0.6);
      const teal = kk > 0.5 && below > 0.3;
      const zone = b.vary(teal ? pal.p2 : pal.p1, 0.05);
      // Lit ends go creamy yellow, like dried pasta; most of all along the rim.
      const cream = 1 - THREE.MathUtils.smoothstep(below, 0.0, 0.6);
      // (Kept light orange: with more of the cream the lit straws went pale yellow, almost white,
      // where the film's stay orange.)
      const base = lerpColor(zone, pal.p3, 0.3 * cream);
      // Teal straws pale towards a blue-green white at the tip (mixing in the cream turned them olive).
      const tip = teal ? lerpColor(zone, PALE_TEAL, 0.3) : lerpColor(zone, pal.p3, 0.27 + 0.3 * cream);
      // The bore: light that reaches its bottom has crossed the wall, deep red-brown for the
      // orange straws, dark blue-green for the teal ones.
      const bore = teal ? zone.clone().multiplyScalar(0.22) : new THREE.Color(zone.r * 0.32, zone.g * 0.13, zone.b * 0.08);
      // The soft box is close above: its light falls off towards the foot (the shadows of the
      // folds themselves come from the shader, which knows where they are).
      const sky = 1 - 0.5 * THREE.MathUtils.smoothstep(below, 0.2, 2.2);
      base.multiplyScalar(sky);
      tip.multiplyScalar(sky);
      // Lengths are mixed: mostly the bulk, some stubs, a few that stand out of the pack.
      const pick = rng();
      // (Long ones only on the rim: inside a fold they would reach the facing wall's.)
      const mix = pick < 0.16 ? rng.range(0.55, 0.75) : pick > 0.9 && rim > 0.5 ? rng.range(1.2, 1.4) : 1;
      const len = Math.min(Math.max(s * 0.9, free * 0.29), s * (rng.range(1.5, 2.0) + 0.9 * rim) * mix * size) * Math.min(1, mix);
      if (rim < 0.5) longest = Math.max(longest, len);
      // Tilted straws stand closer than their roots (by the cosine of the tilt): thin them to fit.
      const fit = Math.max(0.6, dir.dot(n));
      b.add('straw', p.clone().addScaledVector(n, -s * 0.25), jitterDir(dir, 0.1, rng), anyPerpendicular(dir, rng), Math.min(nearest * 0.93, gap * 0.9) * fit * rng.range(0.95, 1), len, base, tip, 1.0, rng.range(-0.05, 0.05), undefined, bore);
    }
    b.ribbon = { kappa, angle, length: longest * 1.05, half: wall / 2, top: topY, shade: 0.3 };
    return;
  }
  const g = buildBlob(1.6, b.lumps(0.6, 0.25), (_p, out) => out.copy(pal.p4));
  g.scale(b.trait(1, 0.8, 1.35), rng.range(0.8, 1.2), rng.range(0.8, 1.1));
  b.pushBody(g);
  const body = mergeGeometries(b.body);
  const s = 0.085 / Math.sqrt(b.p.density);
  const bandFreq = rng.range(1.6, 2.6) * b.trait(1, 0.5, 1.6);
  const bandPhase = rng() * 6.28;
  const pts = b.scatter(body, () => s, s);
  b.coatDepth = s * 3.5 * size;
  // How the straws around each root lean towards it (< 0, a hollow of the body) or away from it:
  // the change of the normal with distance, averaged over the neighbours. Per unit of length.
  const curve = pts.map(({ p, n }) => {
    let sum = 0, count = 0;
    for (const o of pts) {
      const dx = o.p.x - p.x, dy = o.p.y - p.y, dz = o.p.z - p.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > s * s * 9 || d2 < 1e-9) continue;
      sum += ((o.n.x - n.x) * dx + (o.n.y - n.y) * dy + (o.n.z - n.z) * dz) / d2;
      count++;
    }
    return count ? sum / count : 0;
  });
  for (const [i, { p, n, gap, nearest }] of pts.entries()) {
    // Waving bands: a sine of height, warped by noise.
    const band = 0.5 + 0.5 * Math.sin(p.y * bandFreq + bandPhase + 2.4 * b.fbm(p, 0.45, 2));
    const k = THREE.MathUtils.smoothstep(band, 0.42, 0.58);
    // Each straw has the colour of its band; only the lip lightens slightly.
    const zone = b.vary(lerpColor(pal.p2, pal.p1, k), 0.05);
    const base = zone.clone().multiplyScalar(0.7);
    const tip = lerpColor(zone, pal.p3, 0.12);
    // In a hollow the straws converge: no longer than where they would stand at 0.72 of their
    // spacing, and thinned by as much, or they jam and are pruned.
    const k0 = Math.min(0, curve[i]);
    const len = Math.min(s * rng.range(2.6, 3.6) * (0.85 + 0.3 * b.n3(p, 1.1, 9)) * size, k0 < 0 ? 0.28 / -k0 : Infinity);
    const close = 1 + k0 * len;
    // Each straw as wide as its own gap allows, less the bulge of its curl: at one width for all
    // (0.9–1 s on roots that stand 1 s apart at the closest) and three times the curl, nearly
    // half of them crossed a neighbour at the root and were pruned, and the body showed.
    const bend = rng.range(-0.06, 0.06);
    const width = Math.min(nearest * 0.88, gap * 0.86) * close * rng.range(0.96, 1) - Math.abs(bend) * len * 0.5;
    b.add('straw', p.clone().addScaledVector(n, -s * 0.3), jitterDir(n, 0.06, rng), anyPerpendicular(n, rng), width, len, base.multiplyScalar(0.85), tip, 0.8, bend);
  }
}
