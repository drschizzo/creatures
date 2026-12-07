import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildTube } from '../../geometry';
import { anyPerpendicular, jitterDir, lerpColor, UP, type Builder } from '../builder';

/** Radial dendritic fan with ball-tipped twigs, glowing core fading to slate (dark shot). */
export function buildDendrite(b: Builder) {
  const { rng, pal } = b;
  const radiusMax = 3.2;
  const colorAt = (p: THREE.Vector3) => {
    const d = Math.min(1, p.length() / radiusMax);
    return d < 0.35 ? lerpColor(pal.p3, pal.p1, d / 0.35) : d < 0.7 ? lerpColor(pal.p1, pal.p2, (d - 0.35) / 0.35) : lerpColor(pal.p2, pal.p4, (d - 0.7) / 0.3);
  };
  const tips: { p: THREE.Vector3; d: THREE.Vector3; r: number }[] = [];
  const grow = (start: THREE.Vector3, dir: THREE.Vector3, length: number, radius: number, depth: number) => {
    const steps = 18;
    const pts = [start.clone()];
    const d = dir.clone();
    for (let i = 1; i <= steps; i++) {
      const p = pts[i - 1];
      d.add(new THREE.Vector3(b.n3(p, 0.8, 1), b.n3(p, 0.8, 2), b.n3(p, 0.8, 3)).multiplyScalar(0.12)).normalize();
      pts.push(p.clone().addScaledVector(d, length / steps));
    }
    const radii = pts.map((_, i) => radius * (1 - 0.35 * (i / steps)));
    b.addSpine(pts);
    b.pushBody(
      buildTube(pts, radii, {
        radial: 16,
        color: (t, out) => out.copy(colorAt(pts[Math.round(t * steps)])),
        thin: () => 0.15,
        capEnd: true,
        bump: b.lumps(3, 0.05),
      }),
    );
    const end = pts[steps];
    const endDir = end.clone().sub(pts[steps - 2]).normalize();
    if (depth >= 4 || radius < 0.04) {
      tips.push({ p: end, d: endDir, r: radii[steps] });
      return;
    }
    const forks = depth < 1 ? 2 : rng.int(2, 3);
    const axis = anyPerpendicular(endDir, rng);
    for (let k = 0; k < forks; k++) {
      const spin = axis.clone().applyAxisAngle(endDir, (k / forks) * Math.PI * 2 + rng.range(-0.3, 0.3));
      const cd = endDir.clone().applyAxisAngle(spin, THREE.MathUtils.degToRad(rng.range(22, 40)));
      // Keep the fan roughly planar and dome-shaped.
      cd.y = cd.y * 0.55 + 0.08;
      cd.normalize();
      grow(end, cd, length * rng.range(0.62, 0.78), radii[steps] * rng.range(0.7, 0.85), depth + 1);
    }
  };
  const arms = Math.max(3, rng.int(7, 11) + b.traitInt(0, -4, 3));
  for (let i = 0; i < arms; i++) {
    const a = (i / arms) * Math.PI * 2 + rng.range(-0.15, 0.15);
    grow(new THREE.Vector3(0, -0.2, 0), new THREE.Vector3(Math.cos(a), 0.35, Math.sin(a)).normalize(), rng.range(1.0, 1.3), 0.2, 0);
  }
  const size = b.p.elementSize;
  for (const t of tips) {
    const c = colorAt(t.p);
    b.addUniform('clubShort', t.p, t.d, UP, Math.max(0.06, t.r * 2.2) * size, b.vary(c, 0.03), b.vary(lerpColor(c, pal.p3, 0.25), 0.03), 0.9);
  }
  // Side twigs with knobs along every branch.
  const body = mergeGeometries(b.body);
  const s = 0.11 / Math.sqrt(b.p.density);
  for (const { p, n } of b.scatter(body, () => s, s)) {
    if (!rng.chance(0.6)) continue;
    const c = colorAt(p);
    b.addUniform('clubShort', p, jitterDir(n.clone().addScaledVector(UP, 0.4).normalize(), 0.4, rng), UP, s * rng.range(0.5, 0.75) * size, b.vary(c, 0.03), b.vary(lerpColor(c, pal.p3, 0.2), 0.03), 0.9, rng.range(-0.3, 0.3));
  }
  // Understory: the branches crusted with little polyps of their own colour.
  b.understory(body, 0.034 * size, { color: (p) => b.vary(lerpColor(colorAt(p), pal.p3, 0.1), 0.04) });
  b.coatDepth = 0.15;
}