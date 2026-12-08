import * as THREE from 'three';
import { buildFrill, frames } from '../../geometry';
import { lerpColor, UP, type Builder } from '../builder';
import type { Tones } from './coats';
import type { StaticSphere } from '../../physics';
import type { Form } from './forms';

/**
 * The frills of the volants as a coat of the hybrids: ruffled sheets standing on the body, a wide
 * pale one and a narrow dark one rooted side by side, in the zone of the frills coat only (the
 * coat's own elements, a short fuzz of spines, fill the rest of that zone, mix/coats.ts). Along
 * every tube of the body they wind slowly round it, as on the volants; on a budding body each
 * bud wears one as a collar under its crown. They are part of the body mesh (not simulated):
 * every root of any coat that would stand in their swing is left empty (`clear`).
 */
export interface Frills {
  /** Root line of every frill, the way it stands out there and how far. */
  roots: { p: THREE.Vector3; n: THREE.Vector3; w: number }[];
  /**
   * False for an element rooted at p, `h` long along n, that would stand in what a frill swings
   * through (or, without n, a point near one's root).
   */
  clear(p: THREE.Vector3, h: number, spacing: number, n?: THREE.Vector3): boolean;
  /**
   * Balls filling what the frills swing through, for the physics: they are body, not simulated,
   * and long elements next to them leaned into their folds as they moved.
   */
  statics: StaticSphere[];
}

interface Path {
  pts: THREE.Vector3[];
  radii: number[];
  /** Root direction at each point, as an angle in the path's frames. */
  angle: number[];
  /** Mean width of the wide frill. */
  w: number;
}

const white = new THREE.Color(1, 1, 1), black = new THREE.Color(0, 0, 0);

/** Radius of curvature of a path at i (large on a straight run). */
function curl(pts: THREE.Vector3[], i: number) {
  const a = pts[Math.max(0, i - 2)], b = pts[i], c = pts[Math.min(pts.length - 1, i + 2)];
  const ab = a.distanceTo(b), bc = b.distanceTo(c), ca = c.distanceTo(a);
  const cross = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).length();
  return cross < 1e-9 ? 1e9 : (ab * bc * ca) / (2 * cross);
}

/**
 * The path resampled finely (Catmull-Rom through its points; radii and angles in between): the
 * frill's folds are drawn on its points, and on the body's own axis (a collar's 72 points, a
 * tube's 220) a fold had 7 to 9 of them and came out angular.
 */
function densify(P: Path): Path {
  const n = P.pts.length;
  let len = 0;
  for (let i = 1; i < n; i++) len += P.pts[i].distanceTo(P.pts[i - 1]);
  const m = THREE.MathUtils.clamp(Math.ceil(len / (P.w * 0.012)), n, 1600);
  if (m <= n) return P;
  const curve = new THREE.CatmullRomCurve3(P.pts, false, 'catmullrom', 0.5);
  const lerp = (a: number[], u: number) => {
    const i = Math.min(n - 2, Math.floor(u));
    return a[i] + (a[i + 1] - a[i]) * (u - i);
  };
  const pts: THREE.Vector3[] = [], radii: number[] = [], angle: number[] = [];
  for (let i = 0; i < m; i++) {
    const t = i / (m - 1), u = t * (n - 1);
    pts.push(curve.getPoint(t));
    radii.push(lerp(P.radii, u));
    angle.push(lerp(P.angle, u));
  }
  return { pts, radii, angle, w: P.w };
}

/** Frills on a form. `gate(root)`: 1 where a frill may stand (its coat's zone), 0 elsewhere. */
export function layFrills(b: Builder, form: Form, gate: (root: THREE.Vector3, out: THREE.Vector3) => number, t: Tones): Frills {
  const { rng } = b;
  const paths: Path[] = [];
  const out = new THREE.Vector3();

  // Along the tubes: a line winding slowly round each, its middle on the upper side; or, where
  // the frills' zone is elsewhere round the tube (three zones: the flanks or the belly), turned
  // round to where the line runs most inside it.
  for (const A of form.axes ?? []) {
    if (A.pts.length < 8) continue;
    const { N, B } = frames(A.pts);
    const n = A.pts.length, mid = Math.round(n / 2);
    const twist = rng.range(1.2, 2.4) * (rng.chance(0.5) ? 1 : -1);
    const facing = new THREE.Vector3(rng.range(-0.3, 0.3), 1, rng.range(-0.3, 0.3)).normalize();
    const a0 = Math.atan2(facing.dot(B[mid]), facing.dot(N[mid])) - twist * 0.5;
    const inZone = (off: number) => {
      let sum = 0, c = 0;
      for (let i = 0; i < n; i += 4) {
        const a = a0 + off + (twist * i) / (n - 1);
        out.copy(N[i]).multiplyScalar(Math.cos(a)).addScaledVector(B[i], Math.sin(a));
        sum += gate(A.pts[i].clone().addScaledVector(out, A.r[i]), out);
        c++;
      }
      return sum / c;
    };
    let off = 0, best = inZone(0);
    if (best < 0.5)
      for (let m = 1; m < 6; m++) {
        const g = inZone((m * Math.PI) / 3);
        if (g > best + 0.1) (best = g), (off = (m * Math.PI) / 3);
      }
    const mean = A.r.reduce((s, r) => s + r, 0) / A.r.length;
    paths.push({ pts: A.pts, radii: A.r, angle: A.pts.map((_, i) => a0 + off + (twist * i) / (n - 1)), w: mean * rng.range(1.3, 1.6) });
  }
  // Round the buds: a collar under each crown, open on one side; or, where the frills' zone is
  // lower on the bud (three zones: the middle or the belly), at the height that is most in it.
  for (const L of form.lobes ?? []) {
    if (L.r < 0.3) continue;
    const u = new THREE.Vector3().crossVectors(L.pole, Math.abs(L.pole.y) < 0.9 ? UP : new THREE.Vector3(1, 0, 0)).normalize();
    const v = new THREE.Vector3().crossVectors(L.pole, u);
    let h = L.r * rng.range(0.15, 0.35);
    const inZone = (hr: number) => {
      const z = hr * L.r, ring = Math.sqrt(L.r * L.r - z * z);
      let sum = 0;
      for (let j = 0; j < 16; j++) {
        const d = u.clone().multiplyScalar(Math.cos((j / 16) * 6.283)).addScaledVector(v, Math.sin((j / 16) * 6.283));
        sum += gate(L.c.clone().addScaledVector(L.pole, z).addScaledVector(d, ring), d);
      }
      return sum / 16;
    };
    let best = inZone(h / L.r);
    if (best < 0.5)
      for (const hr of [0.55, 0.05, -0.25, -0.5]) {
        const g = inZone(hr);
        if (g > best + 0.1) (best = g), (h = hr * L.r);
      }
    const rho = Math.sqrt(L.r * L.r - h * h), rc = 0.72 * rho;
    const c = L.c.clone().addScaledVector(L.pole, h);
    const M = 72, gapAt = rng() * 6.28, span = Math.PI * 2 * rng.range(0.75, 0.85);
    const pts: THREE.Vector3[] = [], dirs: THREE.Vector3[] = [];
    for (let i = 0; i <= M; i++) {
      const a = gapAt + (span * i) / M;
      const d = u.clone().multiplyScalar(Math.cos(a)).addScaledVector(v, Math.sin(a));
      pts.push(c.clone().addScaledVector(d, rc));
      dirs.push(d);
    }
    const { N, B } = frames(pts);
    paths.push({ pts, radii: pts.map(() => rho - rc), angle: dirs.map((d, i) => Math.atan2(d.dot(B[i]), d.dot(N[i]))), w: L.r * rng.range(0.95, 1.15) });
  }

  // Where along each path a frill may stand, and how long a run that makes.
  const runs = paths.map(densify).map((P) => {
    const { N, B } = frames(P.pts);
    const n = P.pts.length;
    // Where along the path a frill may stand: the coat's zone, not buried in another part.
    const raw = P.pts.map((p, i) => {
      out.copy(N[i]).multiplyScalar(Math.cos(P.angle[i])).addScaledVector(B[i], Math.sin(P.angle[i]));
      const root = p.clone().addScaledVector(out, P.radii[i]);
      return form.buried(root) || form.skin(root.clone().addScaledVector(out, 0.04)) < 0 ? 0 : gate(root, out);
    });
    // (Smoothed, and only long enough runs: a scrap of frill reads as a fault.)
    // (Over about the same length as on the body's own points: some 2 % of a tube.)
    const k = Math.max(5, Math.round(n / 44));
    const g = raw.map((_, i) => {
      let s = 0, c = 0;
      for (let j = Math.max(0, i - k); j <= Math.min(n - 1, i + k); j++) (s += raw[j]), c++;
      return THREE.MathUtils.smoothstep(s / c, 0.35, 0.8);
    });
    // (Its length along the roots, which on a collar is longer than its path inside the bud.)
    const length = P.pts.reduce((s, p, i) => (i ? s + p.distanceTo(P.pts[i - 1]) * (1 + P.radii[i] / Math.max(1e-6, curl(P.pts, i))) : 0), 0);
    const share = g.reduce((s, x) => s + x, 0) / n;
    return { P, N, B, n, g, length, share };
  });
  // (Only long enough runs: a scrap of frill reads as a fault. Unless no run is long enough on
  // this body, cut in short pieces: then shorter ones, rather than no frills at all.)
  const long = (r: (typeof runs)[number], k: number) => r.share * r.length >= r.P.w * k;
  const least = runs.some((r) => long(r, 1.4)) ? 1.4 : 0.6;
  const roots: Frills['roots'] = [];
  for (const { P, N, B, n, g, length, share } of runs) {
    if (share * length < P.w * least) continue;
    const fade = (i: number) => g[i] * THREE.MathUtils.smoothstep(Math.min(i, n - 1 - i) / (n - 1), 0.0, 0.08);
    const at = (t: number) => Math.round(t * (n - 1));
    const rows = [
      { da: 0, w: P.w, swing: 0.25, pleat: rng.range(0.4, 0.44), thick: 0.1, edge: lerpColor(t.main, white, 0.25), root: lerpColor(t.deep, t.second, 0.35), sheen: t.main },
      { da: rng.range(0.44, 0.52), w: P.w * rng.range(0.45, 0.55), swing: 0.3, pleat: rng.range(0.48, 0.52), thick: 0.12, edge: lerpColor(t.accent, black, 0.72), root: lerpColor(lerpColor(t.accent, t.deep, 0.4), black, 0.86), sheen: lerpColor(t.accent, black, 0.45) },
    ];
    const ph = rng() * 6.28;
    const girth = P.radii.reduce((s, r) => s + r, 0) / n;
    for (const row of rows) {
      const folds = Math.max(3, Math.round((length * 1.15) / (row.w * row.pleat)));
      b.pushBody(
        buildFrill({
          points: P.pts,
          radii: P.radii,
          angle: (s) => P.angle[at(s)] + row.da,
          width: (s) => row.w * fade(at(s)) + 1e-3,
          folds,
          swing: row.swing,
          curl: 1.17,
          phase: ph + row.da * 2,
          thickness: girth * row.thick,
          color: (s, v, c) => c.copy(row.root).lerp(row.edge, THREE.MathUtils.smoothstep(v, 0.1, 0.8)).lerp(row.sheen, 0.22 * v * (0.5 + 0.5 * Math.sin(s * folds * 2.1 + v * 3))),
          thin: 0.9,
        }),
      );
    }
    // (Roots at about the spacing they had on the body's own points.)
    for (let i = 0; i < n; i += Math.max(2, Math.round(n / 110))) {
      const w = P.w * fade(i);
      if (w < P.w * 0.05) continue;
      for (const row of rows) {
        out.copy(N[i]).multiplyScalar(Math.cos(P.angle[i] + row.da)).addScaledVector(B[i], Math.sin(P.angle[i] + row.da));
        roots.push({ p: P.pts[i].clone().addScaledVector(out, P.radii[i]), n: out.clone(), w: row.w * fade(i) });
      }
    }
  }

  // (What a frill swings through, out from its root: its folds swing the edge a third to a half
  // of its width aside, much less near the root.)
  const reach = (v: number) => 0.08 + 0.42 * Math.pow(v, 1.5);
  const statics: StaticSphere[] = [];
  roots.forEach((r, i) => {
    if (i % 4 > 1 || r.w < 0.05) return;
    for (const v of [0.25, 0.55, 0.85]) statics.push({ root: r.p.clone(), offset: r.n.clone().multiplyScalar(r.w * v), radius: r.w * reach(v) });
  });
  // The same volume, finer, for laying the coat: an element whose shaft would pass through it is
  // not grown. (Testing its root's distance from the frill's root line only, the elements of a
  // bud under its collar stood up into the frill, which stands out over them.)
  const swept: { c: THREE.Vector3; r: number }[] = [];
  for (const r of roots) if (r.w > 0.02) for (const v of [0.1, 0.3, 0.5, 0.7, 0.9]) swept.push({ c: r.p.clone().addScaledVector(r.n, r.w * v), r: r.w * reach(v) });
  // (Bucketed in a grid, for the thousands of roots and grains asking.)
  const cell = Math.max(0.05, ...swept.map((x) => x.r)) * 2;
  const grid = new Map<string, number[]>();
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  swept.forEach((x, i) => {
    const k = key(Math.floor(x.c.x / cell), Math.floor(x.c.y / cell), Math.floor(x.c.z / cell));
    (grid.get(k) ?? grid.set(k, []).get(k)!).push(i);
  });
  const q = new THREE.Vector3();
  return {
    roots,
    statics,
    clear(p, h, spacing, n) {
      const L = n ? h * 1.15 : 0, m = 0.35 * spacing;
      for (const r of roots) {
        // Next to a frill's root line, the room its root needs.
        const band = 0.3 * Math.min(h, r.w) + 0.6 * spacing;
        if (p.distanceToSquared(r.p) < band * band) return false;
      }
      if (!swept.length) return true;
      const tip = n ? p.clone().addScaledVector(n, L) : p;
      const lo = new THREE.Vector3().copy(p).min(tip).subScalar(cell / 2 + m), hi = new THREE.Vector3().copy(p).max(tip).addScalar(cell / 2 + m);
      for (let x = Math.floor(lo.x / cell); x <= Math.floor(hi.x / cell); x++)
        for (let y = Math.floor(lo.y / cell); y <= Math.floor(hi.y / cell); y++)
          for (let z = Math.floor(lo.z / cell); z <= Math.floor(hi.z / cell); z++)
            for (const i of grid.get(key(x, y, z)) ?? []) {
              const S = swept[i];
              q.subVectors(S.c, p);
              const t = n ? THREE.MathUtils.clamp(q.dot(n), 0, L) : 0;
              if (n) q.addScaledVector(n, -t);
              if (q.lengthSq() < (S.r + m) ** 2) return false;
            }
      return true;
    },
  };
}
