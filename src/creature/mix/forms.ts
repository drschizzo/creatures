import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildLobes, buildTube, type Lobe } from '../../geometry';
import { jitterDir, UP, type Builder } from '../builder';
import { growLobes, openness } from '../archetypes/lobes';

/**
 * Bodies for the hybrids (archetypes/hybride.ts): the shapes of the archetypes, built apart from
 * their coats so that any coat can be grown on any of them. Each one pushes its geometry and its
 * spine (the contraction wave) to the builder and says, for any point of its surface, where on
 * the body it is (Probe) and how much room an element standing there has (open).
 */
export type FormKind = 'buds' | 'blob' | 'string' | 'coil' | 'star' | 'stalk';

export interface Probe {
  /** Which part of the body (a bud, a ball of the string, an arm; 0 for the core or a lone tube). */
  part: number;
  /** 0 at the root of the body (its core, its foot, one end), 1 at its far end. */
  along: number;
  /** 1 where the surface faces away from its part's centre the way that part points (a bud's crown, the top of a ball, the outside of a coil), -1 opposite. */
  crown: number;
}

export interface Form {
  geo: THREE.BufferGeometry;
  /** Typical radius of the parts. */
  girth: number;
  probe(p: THREE.Vector3, n: THREE.Vector3): Probe;
  /** 1 on open convex ground, down to 0.4 where elements h long from facing surfaces would meet. */
  open(p: THREE.Vector3, n: THREE.Vector3, h: number): number;
  /** True for a point of one part's surface buried in another part (the arms start inside the core). */
  buried(p: THREE.Vector3): boolean;
  /** Signed height of a point over the body, roughly (balls and tubes, without the lumps: compare heights near one place). */
  skin(p: THREE.Vector3): number;
  /**
   * The way things lying on the skin point at p (scales: towards a tube's far end, down from a
   * ball's crown), not yet flattened onto the skin; `rank` grows that way (the order to lay them in).
   */
  flow(p: THREE.Vector3, n: THREE.Vector3): { dir: THREE.Vector3; rank: number };
  /** Its tubes, centre lines and radii (for the frills, mix/frills.ts). */
  axes?: { pts: THREE.Vector3[]; r: number[] }[];
  /** Its balls and the way each one's crown faces (the same). */
  lobes?: { c: THREE.Vector3; r: number; pole: THREE.Vector3 }[];
}

/** A tube part: its centre line and radii, for the probes (union of balls along it). */
interface Axis {
  pts: THREE.Vector3[];
  r: number[];
  part: number;
  /** Outward reference for the crown: the tube's own way (null: up). */
  crown: 'up' | 'out' | 'tip';
}

const _q = new THREE.Vector3(), _d = new THREE.Vector3(), _t = new THREE.Vector3();
/** Down from a pole over a ball: away from it, and outwards round it right at the pole. */
const fromPole = (n: THREE.Vector3, pole: THREE.Vector3) => {
  const c = n.dot(pole);
  return { dir: pole.clone().multiplyScalar(-1).addScaledVector(n, 1.5).addScaledVector(pole, -1.5 * c), rank: -c };
};
/** The body's colour, what shows between the elements (set by buildForm). */
let flesh = new THREE.Color();

/** Probes, openness and burial for a body made of tube parts (and balls: a one-point axis). */
function tubeForm(b: Builder, axes: Axis[], girth: number): Form {
  b.pushBody(mergeGeometries(axes.filter((a) => a.pts.length > 1).map((a) => buildTube(a.pts, a.r, { radial: 40, color: (_t, out) => out.copy(flesh), thin: () => 0.03, capStart: true, capEnd: true }))));
  const geo = mergeGeometries(b.body);
  /** Signed distance to the union of balls, and the nearest axis point (which axis, which index). */
  const near = (p: THREE.Vector3, skip = -1) => {
    let best = Infinity, ax = 0, at = 0;
    for (let k = 0; k < axes.length; k++) {
      if (k === skip) continue;
      const A = axes[k];
      const step = A.pts.length > 120 ? 2 : 1;
      for (let i = 0; i < A.pts.length; i += step) {
        const d = p.distanceTo(A.pts[i]) - A.r[i];
        if (d < best) (best = d), (ax = k), (at = i);
      }
    }
    return { d: best, ax, at };
  };
  return {
    geo,
    girth,
    axes: axes.filter((a) => a.pts.length > 1),
    probe(p, n) {
      const { ax, at } = near(p);
      const A = axes[ax];
      const along = A.pts.length > 1 ? at / (A.pts.length - 1) : 0;
      let crown = n.y;
      if (A.crown === 'out') crown = n.dot(_q.set(A.pts[at].x, 0, A.pts[at].z).normalize());
      else if (A.crown === 'tip' && A.pts.length > 1) crown = n.dot(_d.subVectors(A.pts[A.pts.length - 1], A.pts[0]).normalize());
      return { part: A.part, along, crown };
    },
    open(p, n, h) {
      // How far the tip of an element h long would stand from the body, against h.
      _q.copy(p).addScaledVector(n, h);
      return THREE.MathUtils.clamp(near(_q).d / h, 0.4, 1);
    },
    buried(p) {
      const own = near(p).ax;
      return axes.some((A, k) => k !== own && nearAxis(A, p) < -0.02 * girth);
    },
    skin(p) {
      const { d } = near(p);
      let best = Infinity;
      // (The tubes near enough to be the nearest; balls as they are.)
      for (const A of axes) {
        if (A.pts.length < 2) best = Math.min(best, p.distanceTo(A.pts[0]) - A.r[0]);
        else if (nearAxis(A, p) < d + girth) best = Math.min(best, overTube(A, p));
      }
      return best;
    },
    flow(p, n) {
      const { ax, at } = near(p);
      const A = axes[ax];
      // (A ball part: down from its top, laid before the tubes.)
      if (A.pts.length < 2) {
        const f = fromPole(n, UP);
        return { dir: f.dir, rank: f.rank - 2 };
      }
      const last = A.pts.length - 1;
      return { dir: new THREE.Vector3().subVectors(A.pts[Math.min(last, at + 1)], A.pts[Math.max(0, at - 1)]), rank: at / last };
    },
  };
}

/**
 * Height over a tube: in the plane of the ring through the point, its distance from the ring,
 * slope corrected (a union of balls bulges out where the girth changes fast).
 */
function overTube(A: Axis, p: THREE.Vector3) {
  let best = Infinity, prev = 0;
  const last = A.pts.length - 1;
  for (let j = 0; j <= last; j++) {
    const t = _t.subVectors(A.pts[Math.min(last, j + 1)], A.pts[Math.max(0, j - 1)]).normalize();
    const next = _q.subVectors(p, A.pts[j]).dot(t);
    if (j > 0 && prev >= 0 && next < 0) {
      const w = prev / (prev - next);
      const c = _d.copy(A.pts[j - 1]).lerp(A.pts[j], w);
      const r = A.r[j - 1] + (A.r[j] - A.r[j - 1]) * w;
      const dr = (A.r[j] - A.r[j - 1]) / Math.max(A.pts[j].distanceTo(A.pts[j - 1]), 1e-6);
      const h = (p.distanceTo(c) - r) / Math.sqrt(1 + dr * dr);
      if (Math.abs(h) < Math.abs(best)) best = h;
    }
    prev = next;
  }
  // Beyond the ends: from the end points.
  return Math.min(best, p.distanceTo(A.pts[0]) - A.r[0], p.distanceTo(A.pts[last]) - A.r[last]);
}

function nearAxis(A: Axis, p: THREE.Vector3) {
  let best = Infinity;
  for (let i = 0; i < A.pts.length; i++) best = Math.min(best, p.distanceTo(A.pts[i]) - A.r[i]);
  return best;
}

/**
 * Budding balls, as each archetype buds (the proportions of its own builder): the anemone's
 * cluster of many small buds, the pompom's core with short arms, the urchin's few big balls, the
 * straws' blob.
 */
function buds(b: Builder, kind: 'anemone' | 'pompom' | 'urchin' | 'blob'): Form {
  const { rng } = b;
  const lobes: Lobe[] =
    kind === 'anemone'
      ? growLobes(b, rng.range(0.6, 0.68), rng.int(6, 8) + b.traitInt(0, -3, 2), { size: [0.58, 0.78], chain: [1, 2], reach: 1.45 })
      : kind === 'pompom'
        ? growLobes(b, rng.range(0.85, 1.05), rng.int(3, 5) + b.traitInt(0, -2, 2), { size: [0.5, 0.8], chain: [1, 3], reach: 1.2 })
        : kind === 'urchin'
          ? growLobes(b, rng.range(0.8, 0.95), rng.int(2, 4) + b.traitInt(0, -1, 2), { size: [0.74, 1.0], chain: [1, 2], reach: 2.1 })
          : growLobes(b, rng.range(1.15, 1.35), rng.int(2, 3), { size: [0.45, 0.65], chain: [1, 2], reach: 1 });
  b.pushBody(buildLobes(lobes, b.lumps(1.2, 0.05), (_p, out) => out.copy(flesh)));
  const geo = mergeGeometries(b.body);
  const poles = lobes.map((l, i) => (i === 0 ? jitterDir(UP, 0.5, rng) : jitterDir(l.c.clone().normalize(), 0.35, rng)));
  const extent = Math.max(...lobes.map((l) => l.c.length() + l.r));
  return {
    geo,
    girth: lobes[0].r,
    lobes: lobes.map((l, i) => ({ c: l.c, r: l.r, pole: poles[i] })),
    probe(p) {
      let best = 0, w = 0;
      for (let i = 0; i < lobes.length; i++) {
        const q = (lobes[i].r * lobes[i].r) / (_q.subVectors(p, lobes[i].c).lengthSq() + 1e-9);
        if (q > w) (w = q), (best = i);
      }
      return { part: best, along: THREE.MathUtils.clamp(p.length() / extent, 0, 1), crown: _q.subVectors(p, lobes[best].c).normalize().dot(poles[best]) };
    },
    open: (p, n, h) => openness(lobes, p, n, h),
    buried: () => false,
    skin: (p) => Math.min(...lobes.map((l) => p.distanceTo(l.c) - l.r)),
    flow(p, n) {
      let best = 0, w = 0;
      for (let i = 0; i < lobes.length; i++) {
        const q = (lobes[i].r * lobes[i].r) / (_q.subVectors(p, lobes[i].c).lengthSq() + 1e-9);
        if (q > w) (w = q), (best = i);
      }
      // (The lobe's own normal, not the skin's: where lobes blend the skin's turns between them.)
      return fromPole(_d.subVectors(p, lobes[best].c).normalize(), poles[best]);
    },
  };
}

/** A string of balls pinched between them (chenille). */
function string(b: Builder): Form {
  const { rng } = b;
  const balls = rng.int(3, 5), R = rng.range(0.62, 0.74), L = balls * R * 1.75;
  const sag = rng.range(-0.5, 0.5), bend = rng.range(-0.9, 0.9), ph = rng() * 6.28;
  const N = 40 * balls;
  const sizes = Array.from({ length: balls }, () => rng.range(0.82, 1.1));
  const pts: THREE.Vector3[] = [], r: number[] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N, u = Math.min(balls - 1e-6, t * balls), k = Math.floor(u);
    pts.push(new THREE.Vector3((t - 0.5) * L, sag * Math.cos(t * Math.PI * 1.3 + ph), bend * Math.sin((t - 0.5) * Math.PI)));
    r.push(R * sizes[k] * (0.3 + 0.7 * Math.pow(Math.sin(Math.PI * (u - k)), 0.5)));
  }
  b.addSpine(pts);
  const form = tubeForm(b, [{ pts, r, part: 0, crown: 'up' }], R);
  return { ...form, probe: (p, n) => ({ ...form.probe(p, n), part: Math.min(balls - 1, Math.floor(form.probe(p, n).along * balls)) }) };
}

/** A tube coiled like a conch (helix), snaking (volants) or bent into an arch (arche). */
function coil(b: Builder, shape: 'conch' | 'snake' | 'arch'): Form {
  const { rng } = b;
  const N = 220, R = rng.range(0.42, 0.55), ph = rng() * 6.28, turns = rng.range(1.2, 1.5);
  const pts: THREE.Vector3[] = [], r: number[] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    if (shape === 'conch') {
      const a = t * turns * Math.PI * 2, Rt = 1.25 * (1.2 - 0.55 * t);
      pts.push(new THREE.Vector3(Math.cos(a) * Rt, (t - 0.5) * turns * 2.3, Math.sin(a) * Rt));
      r.push(R * (0.45 + 0.75 * Math.sin(Math.PI * Math.pow(t, 0.8)) ** 0.6));
    } else if (shape === 'snake') {
      pts.push(new THREE.Vector3((t - 0.5) * 5.6, 0.9 * Math.sin(t * Math.PI * 2.1 + ph), 0.7 * Math.cos(t * Math.PI * 1.7 + ph * 1.3)));
      r.push(R * (0.8 + 0.2 * Math.sin(Math.PI * t)) * Math.min(1, Math.sqrt(Math.min(t, 1 - t) / 0.04)));
    } else {
      const a = (t - 0.5) * Math.PI * 1.15;
      pts.push(new THREE.Vector3(Math.sin(a) * 2.3, Math.cos(a) * 2.3 - 1.4, 0.3 * Math.sin(t * 5 + ph)));
      r.push(R * 1.1 * (0.85 + 0.15 * Math.cos((t - 0.5) * Math.PI * 2)));
    }
  }
  b.addSpine(pts);
  return tubeForm(b, [{ pts, r, part: 0, crown: shape === 'conch' ? 'out' : 'up' }], R);
}

/**
 * A core with arms: the medusa's round head with arms curling down and away from it, or the
 * dendrite's small knot with arms fanning out and forking, a twig at each fork.
 */
function star(b: Builder, branching: boolean): Form {
  const { rng } = b;
  const core = branching ? rng.range(0.55, 0.7) : rng.range(0.85, 1), count = branching ? rng.int(3, 5) : rng.int(5, 8);
  const droop = branching ? rng.range(-0.15, 0.2) : rng.range(-0.75, -0.35), curl = (branching ? rng.range(0.1, 0.5) : rng.range(0.6, 1.3)) * (rng.chance(0.5) ? 1 : -1), reach = branching ? rng.range(1.7, 2.2) : rng.range(2, 2.8);
  const N = 40;
  const axes: Axis[] = [{ pts: [new THREE.Vector3()], r: [core], part: 0, crown: 'up' }];
  b.spineSource = new THREE.Vector3();
  b.addSpine([new THREE.Vector3()]);
  const arm = (p: THREE.Vector3, d: THREE.Vector3, L: number, r0: number, taper: number, steps: number) => {
    const pts: THREE.Vector3[] = [], r: number[] = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      pts.push(p.clone());
      r.push(r0 * (1 - taper * t));
      d.applyAxisAngle(UP, (curl * (0.5 + t)) / N);
      d.y += ((droop * 1.6) / N) * (0.3 + t);
      d.normalize();
      p.addScaledVector(d, L / N);
    }
    b.addSpine(pts);
    axes.push({ pts, r, part: axes.length, crown: 'up' });
    return { pts, r, d };
  };
  for (let k = 0; k < count; k++) {
    const a0 = ((k + rng.range(-0.2, 0.2)) / count) * Math.PI * 2;
    // (The dendrite fans out upwards, the medusa's arms leave the head level and droop.)
    const d = new THREE.Vector3(Math.cos(a0), branching ? rng.range(0.2, 0.6) : rng.range(-0.15, 0.15), Math.sin(a0)).normalize();
    const p = d.clone().multiplyScalar(core * 0.55);
    const L = reach * rng.range(0.75, 1.1), r0 = core * (branching ? rng.range(0.45, 0.55) : rng.range(0.34, 0.42));
    if (!branching) {
      arm(p, d, L, r0, 0.68, N);
      continue;
    }
    // Forks: the arm runs half its length, then splits in two thinner ones.
    const fork = Math.round(N * rng.range(0.4, 0.55));
    const stem = arm(p, d, L, r0, 0.3, fork);
    const at = stem.pts[stem.pts.length - 1], rAt = stem.r[stem.r.length - 1];
    const side = new THREE.Vector3().crossVectors(stem.d, UP).normalize();
    for (const sgn of [1, -1]) {
      const d2 = stem.d.clone().addScaledVector(side, sgn * rng.range(0.45, 0.75)).normalize();
      arm(at.clone(), d2, L * rng.range(0.6, 0.8), rAt * 0.85, 0.6, N - fork);
    }
  }
  b.pushBody(buildLobes([{ c: new THREE.Vector3(), r: core }], b.lumps(1.2, 0.04), (_p, out) => out.copy(flesh)));
  const form = tubeForm(b, axes, core * 0.4);
  // (Arms report how far out they are; the core is 0.)
  return { ...form, probe: (p, n) => { const q = form.probe(p, n); return { ...q, along: q.part === 0 ? 0 : q.along }; } };
}

/** A lumpy body lying down, its neck rising from one end and flaring into a bell (trompe). */
function trunk(b: Builder): Form {
  const { rng } = b;
  const R = rng.range(0.9, 1.1), rs = R * rng.range(0.32, 0.4), bell = R * rng.range(0.7, 0.85), t1 = rng.range(0.4, 0.48);
  const rise = rng.range(1.6, 2.3), lean = rng.range(-0.4, 0.4), ph = rng() * 6.28;
  const N = 220;
  const pts: THREE.Vector3[] = [], r: number[] = [];
  const smax = (a: number, c: number, k: number) => 0.5 * (a + c + Math.sqrt((a - c) ** 2 + k * k));
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    // Along the ground under the body, then up in a curve over to the bell.
    const up = THREE.MathUtils.smoothstep(t, t1 * 0.8, 1);
    pts.push(new THREE.Vector3((t - 0.45) * 4.2 * (1 - 0.35 * up), rise * up * up - 0.8, lean * up + 0.2 * Math.sin(t * 4 + ph)));
    const body = t < t1 ? R * Math.pow(Math.sin(Math.PI * Math.min(1, (t / t1) * 0.9 + 0.05)), 0.6) : 0;
    const neck = rs * (1 - 0.2 * t);
    const flare = bell * Math.pow(THREE.MathUtils.smoothstep(t, 0.8, 1), 1.6);
    r.push(smax(smax(body, neck, R * 0.14), flare, R * 0.1) * Math.min(1, Math.sqrt(Math.min(t, 1 - t) / 0.02)));
  }
  b.addSpine(pts);
  const form = tubeForm(b, [{ pts, r, part: 0, crown: 'up' }], R * 0.6);
  return { ...form, probe: (p, n) => { const q = form.probe(p, n); return { ...q, part: q.along < t1 ? 0 : q.along > 0.8 ? 2 : 1 }; } };
}

/** An egg on a stalk (ecailles' club). */
function stalk(b: Builder): Form {
  const { rng } = b;
  const H = rng.range(4.4, 5.2), R = rng.range(0.85, 1.05), t1 = rng.range(0.38, 0.5), rs = R * rng.range(0.3, 0.38);
  const lean = rng.range(-0.5, 0.5), sway = rng.range(0.3, 0.55), ph = rng() * 6.28;
  const N = 200;
  const pts: THREE.Vector3[] = [], r: number[] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    pts.push(new THREE.Vector3(lean * t * t + sway * Math.sin(t * 3.4 + ph) * (1 - 0.6 * t), (t - 0.5) * H, 0.6 * sway * Math.cos(t * 2.7 + ph)));
    const u = (t - t1) / (1 - t1);
    const head = u <= 0 || u >= 1 ? 0 : R * Math.pow(Math.sin(Math.PI * Math.pow(u, 0.65)), 0.75);
    const stem = rs * Math.min(1, Math.sqrt(t / 0.03)) * (1 - 0.15 * t);
    r.push(0.5 * (stem + head + Math.sqrt((stem - head) ** 2 + (R * 0.14) ** 2)));
  }
  b.addSpine([...pts].reverse());
  const form = tubeForm(b, [{ pts, r, part: 0, crown: 'tip' }], R * 0.6);
  return { ...form, probe: (p, n) => { const q = form.probe(p, n); return { ...q, part: q.along > t1 ? 1 : 0 }; } };
}

/** The body of an archetype, for a hybrid it is the mother of. */
export function buildForm(b: Builder, mother: BodyOf, color: THREE.Color): Form {
  flesh = color;
  switch (mother) {
    case 'anemone':
    case 'pompom':
    case 'urchin':
      return buds(b, mother);
    case 'straws':
      return buds(b, 'blob');
    case 'chenille':
      return string(b);
    case 'helix':
      return coil(b, 'conch');
    case 'volants':
      return coil(b, 'snake');
    case 'arche':
      return coil(b, 'arch');
    case 'medusa':
      return star(b, false);
    case 'dendrite':
      return star(b, true);
    case 'ecailles':
      return stalk(b);
    case 'trompe':
      return trunk(b);
  }
}

/** The archetypes that hand down a body (all but the hybrid). */
export type BodyOf = 'anemone' | 'straws' | 'helix' | 'pompom' | 'dendrite' | 'medusa' | 'urchin' | 'chenille' | 'arche' | 'volants' | 'ecailles' | 'trompe';

