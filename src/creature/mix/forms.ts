import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildLobes, buildRevolve, buildTube, type Lobe } from '../../geometry';
import { jitterDir, lerpColor, UP, type Builder } from '../builder';
import { growLobes, openness } from '../archetypes/lobes';
import { BODIES, trunkFits, type BodyKind } from './catalog';
import { fallbackSpine } from '../spine';
import { swimHeading } from '../../gaits';

/**
 * Bodies for the hybrids (archetypes/hybride.ts): the shapes of the archetypes, built apart from
 * their coats so that any coat can be grown on any of them. Each one pushes its geometry and its
 * spine (the contraction wave) to the builder and says, for any point of its surface, where on
 * the body it is (Probe) and how much room an element standing there has (open).
 */
export type FormKind = 'buds' | 'blob' | 'string' | 'coil' | 'star' | 'stalk' | 'sheet';

export interface Probe {
  /** Which part of the body (a bud, a ball of the string, an arm; 0 for the core or a lone tube). */
  part: number;
  /** 0 at the root of the body (its core, its foot, one end), 1 at its far end. */
  along: number;
  /** 1 where the surface faces away from its part's centre the way that part points (a bud's crown, the top of a ball, the outside of a coil), -1 opposite. */
  crown: number;
  /**
   * On a tube: 1 on the outside of the bend there (the back of each turn, from one side to the
   * other as the tube winds), -1 on its inside; none on a ball. (The crowns' layout on the tubes,
   * whose `crown`, their top, is the sides' back and belly again.)
   */
  bend?: number;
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
  /** How many of what the body counts (its buds, arms, balls, turns…: BODIES[…].count) it has. */
  count?: number;
}

/** What may be asked of a body: how many of its parts, and a trunk rising from it. */
export interface BodyOptions {
  count?: number | null;
  /** A trunk rising from it: a solid neck coated like the rest, or the trompe's hollow bell, bare. */
  trunk?: TrunkKind | null;
}
export type TrunkKind = 'solid' | 'hollow';

/** The count asked for, within the body's range, or the one the seed drew. */
let asked: number | null = null;
const countOf = (drawn: number) => (asked == null ? drawn : asked);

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
  // The way out of each tube's bend at each point: the curvature over a window of about a twelfth
  // of the tube, summed over twice that so the way holds through the straighter stretches.
  const bends = axes.map((A) => {
    const N = A.pts.length;
    if (N < 5) return null;
    const w = Math.max(2, Math.round(N / 12));
    const k = A.pts.map((p, i) => {
      const a = A.pts[Math.max(0, i - w)], c = A.pts[Math.min(N - 1, i + w)];
      return new THREE.Vector3().addVectors(a, c).addScaledVector(p, -2).negate();
    });
    return A.pts.map((_, i) => {
      const out = new THREE.Vector3();
      for (let j = Math.max(0, i - w); j <= Math.min(N - 1, i + w); j++) out.add(k[j]);
      // (Square to the tube there.)
      const t = _t.subVectors(A.pts[Math.min(N - 1, i + 1)], A.pts[Math.max(0, i - 1)]).normalize();
      return out.addScaledVector(t, -out.dot(t)).normalize();
    });
  });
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
      const bend = bends[ax]?.[at];
      return { part: A.part, along, crown, bend: bend ? n.dot(bend) : undefined };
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
  // (Core and count drawn first, as the seed always drew them; the count asked for replaces it.)
  let core: number, count: number;
  const lobes: Lobe[] =
    kind === 'anemone'
      ? ((core = rng.range(0.6, 0.68)), (count = countOf(rng.int(6, 8) + b.traitInt(0, -3, 2))), growLobes(b, core, count, { size: [0.58, 0.78], chain: [1, 2], reach: 1.45 }))
      : kind === 'pompom'
        ? ((core = rng.range(0.85, 1.05)), (count = countOf(rng.int(3, 5) + b.traitInt(0, -2, 2))), growLobes(b, core, count, { size: [0.5, 0.8], chain: [1, 3], reach: 1.2 }))
        : kind === 'urchin'
          ? ((core = rng.range(0.8, 0.95)), (count = countOf(rng.int(2, 4) + b.traitInt(0, -1, 2))), growLobes(b, core, count, { size: [0.74, 1.0], chain: [1, 2], reach: 2.1 }))
          : ((core = rng.range(1.15, 1.35)), (count = countOf(rng.int(2, 3))), growLobes(b, core, count, { size: [0.45, 0.65], chain: [1, 2], reach: 1 }));
  b.pushBody(buildLobes(lobes, b.lumps(1.2, 0.05), (_p, out) => out.copy(flesh)));
  const geo = mergeGeometries(b.body);
  const poles = lobes.map((l, i) => (i === 0 ? jitterDir(UP, 0.5, rng) : jitterDir(l.c.clone().normalize(), 0.35, rng)));
  const extent = Math.max(...lobes.map((l) => l.c.length() + l.r));
  return {
    geo,
    girth: lobes[0].r,
    count,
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
  const balls = countOf(rng.int(3, 5)), R = rng.range(0.62, 0.74), L = balls * R * 1.75;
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
  return { ...form, count: balls, probe: (p, n) => ({ ...form.probe(p, n), part: Math.min(balls - 1, Math.floor(form.probe(p, n).along * balls)) }) };
}

/** A tube coiled like a conch (helix), snaking (volants) or bent into an arch (arche). */
function coil(b: Builder, shape: 'conch' | 'snake' | 'arch'): Form {
  const { rng } = b;
  const R = rng.range(0.42, 0.55), ph = rng() * 6.28, drawnTurns = rng.range(1.2, 1.5);
  // (The count: the conch's whole turns, the snake's bends; the snake drawn has about two.)
  const turns = shape === 'conch' && asked != null ? asked + drawnTurns - 1 : drawnTurns;
  const bends = shape === 'snake' ? countOf(2) : 2;
  const N = Math.round(220 * Math.max(1, turns / 1.5, bends / 2.5));
  const pts: THREE.Vector3[] = [], r: number[] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    if (shape === 'conch') {
      const a = t * turns * Math.PI * 2, Rt = 1.25 * (1.2 - 0.55 * t);
      pts.push(new THREE.Vector3(Math.cos(a) * Rt, (t - 0.5) * turns * 2.3, Math.sin(a) * Rt));
      r.push(R * (0.45 + 0.75 * Math.sin(Math.PI * Math.pow(t, 0.8)) ** 0.6));
    } else if (shape === 'snake') {
      // (Two bends as the volants have them; more, on a longer snake.)
      const f = bends === 2 ? 1 : bends / 2, len = bends === 2 ? 1 : 0.75 + 0.125 * bends;
      pts.push(new THREE.Vector3((t - 0.5) * 5.6 * len, 0.9 * Math.sin(t * Math.PI * 2.1 * f + ph), 0.7 * Math.cos(t * Math.PI * 1.7 * f + ph * 1.3)));
      r.push(R * (0.8 + 0.2 * Math.sin(Math.PI * t)) * Math.min(1, Math.sqrt(Math.min(t, 1 - t) / 0.04)));
    } else {
      const a = (t - 0.5) * Math.PI * 1.15;
      pts.push(new THREE.Vector3(Math.sin(a) * 2.3, Math.cos(a) * 2.3 - 1.4, 0.3 * Math.sin(t * 5 + ph)));
      r.push(R * 1.1 * (0.85 + 0.15 * Math.cos((t - 0.5) * Math.PI * 2)));
    }
  }
  b.addSpine(pts);
  const form = tubeForm(b, [{ pts, r, part: 0, crown: shape === 'conch' ? 'out' : 'up' }], R);
  return { ...form, count: shape === 'conch' ? Math.max(1, Math.round(turns - 0.3)) : shape === 'snake' ? bends : undefined };
}

/**
 * A core with arms: the medusa's round head with arms curling down and away from it, or the
 * dendrite's small knot with arms fanning out and forking, a twig at each fork.
 */
function star(b: Builder, branching: boolean): Form {
  const { rng } = b;
  const core = branching ? rng.range(0.55, 0.7) : rng.range(0.85, 1), count = countOf(branching ? rng.int(3, 5) : rng.int(5, 8));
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
  return { ...form, count, probe: (p, n) => { const q = form.probe(p, n); return { ...q, along: q.part === 0 ? 0 : q.along }; } };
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

/**
 * A wide sheet, thick in the middle and thinner to its rounded rim: lobed round its edge, waving
 * up and down as it goes round, cupped or domed. Elements grow on both faces and round the rim;
 * its parts are its lobes; the frills run round its rim.
 */
function sheet(b: Builder): Form {
  const { rng } = b;
  const k = countOf(rng.int(4, 6));
  const R = rng.range(2.0, 2.4), lobe = rng.range(0.12, 0.2), ph = rng() * 6.28, ph2 = rng() * 6.28;
  const c = rng.range(0.14, 0.18), swell = rng.range(0.8, 1.3);
  // (The waves no tighter than a radius of about 1.1 in their troughs, wave · (waves / R)²: long
  // elements standing in a tighter trough close in on one another.)
  const waves = k + (rng.chance(0.5) ? k : 0), wave = Math.min(rng.range(0.28, 0.42), 0.9 * (R / waves) ** 2), cup = rng.range(-0.25, 0.55);
  // (Stood up like a sea fan, its face to the camera's usual place (stage.ts) and a little up:
  // edge on, a sheet reads as a slab.)
  const face = new THREE.Vector3(-4.23, -1.55, -10.6).normalize().multiplyScalar(0.8).add(new THREE.Vector3(rng.range(-0.25, 0.25), rng.range(0.35, 0.55), rng.range(-0.25, 0.25))).normalize();
  const tilt = new THREE.Quaternion().setFromUnitVectors(UP, face).multiply(new THREE.Quaternion().setFromAxisAngle(UP, rng() * 6.28));
  const untilt = tilt.clone().invert();
  const local = (p: THREE.Vector3) => _t.copy(p).applyQuaternion(untilt);
  // Rim of the flat part, height of the mid-surface, half thickness: by angle and distance out.
  const rim = (th: number) => R * (1 + lobe * Math.cos(k * th + ph)) - c;
  const W = (r: number, th: number) => (r / R) ** 2 * (wave * Math.cos(waves * th + ph2) + cup);
  const half = (r: number, rf: number) => c * (1 + swell * (1 - Math.min(1, r / rf) ** 2));
  const NT = 288, NR = 44, NA = 14;
  const pos: number[] = [], index: number[] = [];
  let rows = 0;
  for (let i = 0; i <= NT; i++) {
    const th = (i / NT) * Math.PI * 2, rf = rim(th), cs = Math.cos(th), sn = Math.sin(th);
    const put = (r: number, y: number) => pos.push(r * cs, y + W(r, th), r * sn);
    // Over the top from the middle out, round the rim, and back under.
    for (let j = 0; j <= NR; j++) {
      const r = rf * Math.sqrt(j / NR);
      put(r, half(r, rf));
    }
    for (let j = 1; j < NA; j++) {
      const a = Math.PI / 2 - (j / NA) * Math.PI;
      put(rf + c * Math.cos(a), c * Math.sin(a));
    }
    for (let j = NR; j >= 0; j--) {
      const r = rf * Math.sqrt(j / NR);
      put(r, -half(r, rf));
    }
    rows = 2 * (NR + 1) + NA - 1;
  }
  // (Faces turned outwards: a triangle of the top, halfway out, must face up.)
  const P = (i: number) => new THREE.Vector3(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
  const t0 = NR >> 1, A = P(t0), Bv = P(t0 + 1), D = P(t0 + rows);
  const flip = new THREE.Vector3().subVectors(Bv, A).cross(new THREE.Vector3().subVectors(D, A)).y < 0;
  for (let i = 0; i < NT; i++)
    for (let j = 0; j < rows - 1; j++) {
      const a = i * rows + j, d = a + rows;
      if (flip) index.push(a, d, a + 1, a + 1, d, d + 1);
      else index.push(a, a + 1, d, a + 1, d + 1, d);
    }
  let g: THREE.BufferGeometry = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  g = mergeVertices(g);
  g.computeVertexNormals();
  const n = g.getAttribute('position').count;
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).map((_, i) => [flesh.r, flesh.g, flesh.b][i % 3]), 3));
  g.setAttribute('aThin', new THREE.BufferAttribute(new Float32Array(n).fill(0.15), 1));
  g.applyQuaternion(tilt);
  b.pushBody(g);
  const geo = mergeGeometries(b.body);

  // The wave runs out from the middle along each lobe (gently: a wide sheet folds under a full
  // wave, and the elements on its face crowd together).
  b.spineSource = new THREE.Vector3();
  for (let j = 0; j < k; j++) {
    const th = (j * Math.PI * 2 - ph) / k, rf = rim(th);
    b.addSpine(Array.from({ length: 24 }, (_, i) => new THREE.Vector3(Math.cos(th) * rf * (i / 23), W(rf * (i / 23), th), Math.sin(th) * rf * (i / 23)).applyQuaternion(tilt)), 0.5);
  }
  /** Signed distance to the sheet, roughly (the mid-surface's slope taken into account). */
  const sd = (q: THREE.Vector3) => {
    const p = local(q);
    const r = Math.hypot(p.x, p.z), th = Math.atan2(p.z, p.x), rf = rim(th);
    const y = p.y - W(Math.min(r, rf + c), th);
    if (r > rf) return Math.hypot(r - rf, y) - c;
    const e = 0.02, gx = (W(Math.hypot(p.x + e, p.z), Math.atan2(p.z, p.x + e)) - W(r, th)) / e, gz = (W(Math.hypot(p.x, p.z + e), Math.atan2(p.z + e, p.x)) - W(r, th)) / e;
    return (Math.abs(y) - half(r, rf)) / Math.sqrt(1 + gx * gx + gz * gz);
  };
  const M = 240;
  const rimLine = Array.from({ length: M + 1 }, (_, i) => {
    const th = (i / M) * Math.PI * 2, rf = rim(th);
    return new THREE.Vector3(Math.cos(th) * rf, W(rf, th), Math.sin(th) * rf).applyQuaternion(tilt);
  });
  return {
    geo,
    girth: c * 2,
    count: k,
    axes: [{ pts: rimLine, r: rimLine.map(() => c * 0.98) }],
    probe(q, nrm) {
      const p = local(q), r = Math.hypot(p.x, p.z), th = Math.atan2(p.z, p.x);
      const part = (((Math.round((k * th + ph) / (Math.PI * 2)) % k) + k) % k);
      return { part, along: THREE.MathUtils.clamp(r / (rim(th) + c), 0, 1), crown: _d.copy(nrm).applyQuaternion(untilt).y };
    },
    open(p, nrm, h) {
      _q.copy(p).addScaledVector(nrm, h);
      return THREE.MathUtils.clamp(sd(_q) / h, 0.4, 1);
    },
    buried: () => false,
    skin: sd,
    flow(q) {
      const p = local(q), r = Math.hypot(p.x, p.z);
      return { dir: new THREE.Vector3(p.x, 0, p.z).applyQuaternion(tilt), rank: r / (rim(Math.atan2(p.z, p.x)) + c) };
    },
  };
}

/**
 * A trunk grown on any body (trompe's): a neck rising from its highest outer point, curving over
 * and flaring into a bell. The neck is one more part of the body, the far end of it.
 */
function trunkSite(base: Form) {
  const pos = base.geo.getAttribute('position'), nor = base.geo.getAttribute('normal');
  const box = new THREE.Box3().setFromBufferAttribute(pos as THREE.BufferAttribute), mid = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3()).length() / Math.sqrt(3);
  // Where it rises from: high and out, on open skin facing up.
  const v = new THREE.Vector3(), nv = new THREE.Vector3(), at = new THREE.Vector3(), atN = new THREE.Vector3();
  let best = -Infinity;
  for (let i = 0; i < pos.count; i += 11) {
    v.fromBufferAttribute(pos, i);
    nv.fromBufferAttribute(nor, i);
    if (nv.y < 0.35 || base.buried(v)) continue;
    const s = v.y - mid.y + 0.6 * Math.hypot(v.x - mid.x, v.z - mid.z) + 0.3 * nv.y;
    if (s > best) (best = s), at.copy(v), atN.copy(nv);
  }
  const out = new THREE.Vector3(at.x - mid.x, 0, at.z - mid.z);
  if (out.lengthSq() < 1e-4) out.set(atN.x, 0, atN.z);
  if (out.lengthSq() < 1e-4) out.set(1, 0, 0);
  out.normalize();
  return { at, atN, out, size };
}

/**
 * Where a hollow trunk stands: the rear of the body along `back`, on its axis (the core's, not an
 * arm's tip or a flank), on open skin facing back.
 */
function rearSite(base: Form, back: THREE.Vector3) {
  const pos = base.geo.getAttribute('position'), nor = base.geo.getAttribute('normal');
  const box = new THREE.Box3().setFromBufferAttribute(pos as THREE.BufferAttribute), mid = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3()).length() / Math.sqrt(3);
  const v = new THREE.Vector3(), nv = new THREE.Vector3(), d = new THREE.Vector3(), at = new THREE.Vector3(), atN = new THREE.Vector3();
  let best = -Infinity;
  for (let pass = 0; pass < 2 && best === -Infinity; pass++)
    for (let i = 0; i < pos.count; i += 5) {
      v.fromBufferAttribute(pos, i);
      nv.fromBufferAttribute(nor, i);
      const facing = nv.dot(back);
      if (facing < (pass ? 0 : 0.45) || base.buried(v)) continue;
      d.subVectors(v, mid);
      const a = d.dot(back), off = Math.sqrt(Math.max(0, d.lengthSq() - a * a));
      const s = a - 1.3 * off + 0.25 * size * facing;
      if (s > best) (best = s), at.copy(v), atN.copy(nv);
    }
  return { at, atN, size };
}

function withTrunk(b: Builder, base: Form): Form {
  const { rng } = b;
  const { at, atN, out, size } = trunkSite(base);
  const L = size * rng.range(0.4, 0.5), rs = THREE.MathUtils.clamp(size * 0.055, 0.13, 0.24), bell = rs * rng.range(2.4, 2.9);
  const P0 = at.clone().addScaledVector(atN, -rs * 1.3), P1 = at.clone().addScaledVector(atN, L * 0.35);
  const P2 = at.clone().addScaledVector(UP, L * 0.75).addScaledVector(out, L * 0.3), P3 = at.clone().addScaledVector(UP, L * 0.72).addScaledVector(out, L * 0.85);
  const curve = new THREE.CubicBezierCurve3(P0, P1, P2, P3);
  const N = 160;
  const pts = curve.getSpacedPoints(N);
  const smax = (a: number, c: number, k: number) => 0.5 * (a + c + Math.sqrt((a - c) ** 2 + k * k));
  const r = pts.map((_, i) => {
    const t = i / N;
    return smax(rs * (1.2 - 0.25 * t), bell * Math.pow(THREE.MathUtils.smoothstep(t, 0.78, 1), 1.6), rs * 0.3) * Math.min(1, Math.sqrt((1 - t) / 0.02 + 1e-6));
  });
  b.addSpine(pts);
  b.pushBody(buildTube(pts, r, { radial: 40, color: (_t, o) => o.copy(flesh), thin: () => 0.03, capStart: true, capEnd: true }));
  const geo = mergeGeometries(b.body);
  const neck: Axis = { pts, r, part: base.probe(at, atN).part + 1, crown: 'up' };
  const a0 = base.probe(at, atN).along;
  const onNeck = (p: THREE.Vector3) => overTube(neck, p) < base.skin(p);
  return {
    ...base,
    geo,
    axes: [...(base.axes ?? []), { pts, r }],
    probe(p, n) {
      if (!onNeck(p)) return base.probe(p, n);
      let at = 0, d = Infinity;
      for (let i = 0; i < pts.length; i += 2) {
        const e = p.distanceToSquared(pts[i]);
        if (e < d) (d = e), (at = i);
      }
      const t = at / N;
      return { part: neck.part, along: THREE.MathUtils.lerp(a0, a0 > 0.5 || a0 === 0 ? 1 : 0, t), crown: n.y };
    },
    open(p, n, h) {
      _q.copy(p).addScaledVector(n, h);
      return Math.min(base.open(p, n, h), THREE.MathUtils.clamp(overTube(neck, _q) / h, 0.4, 1));
    },
    buried(p) {
      return onNeck(p) ? base.skin(p) < -0.02 * rs : base.buried(p) || nearAxis(neck, p) < -0.02 * rs;
    },
    skin: (p) => Math.min(base.skin(p), overTube(neck, p)),
    flow(p, n) {
      if (!onNeck(p)) return base.flow(p, n);
      let at = 0, d = Infinity;
      for (let i = 0; i < pts.length; i++) {
        const e = p.distanceToSquared(pts[i]);
        if (e < d) (d = e), (at = i);
      }
      return { dir: new THREE.Vector3().subVectors(pts[Math.min(N, at + 1)], pts[Math.max(0, at - 1)]), rank: 1 + at / N };
    },
  };
}

/**
 * The trompe's trunk on any body: a ribbed neck flaring into a bell, hollow down into the neck (a
 * deep well, ripples inside, shaded as it sinks). It is the body's jet (gaits.ts, assist): it
 * stands at the rear of the way the body swims, on that axis, its mouth backwards (a little
 * raised when the body does not turn as it goes), so that its stroke drives the body on and a
 * body that rolls or screws along turns it about its own axis. It is bare, like the trompe's: no
 * element grows on it, and the body's own keep clear of it (it is not in the form's geometry;
 * the physics holds the flexible ones off it with spheres down its axis).
 */
function withHollowTrunk(b: Builder, base: Form, body: BodyKind): Form {
  const { rng, pal } = b;
  // (It was set high and out, its mouth turned towards the eye; once the body swam, rolled or
  // screwed along, it stood off an arm's tip, sideways or upside down.)
  const skeleton = b.spine.length
    ? { source: (b.spineSource ?? b.spine[0].points[0]).clone(), branches: b.spine.map((s) => s.points) }
    : (({ source, branches }) => ({ source, branches: branches.map((s) => s.points) }))(fallbackSpine(base.geo));
  const { heading, spins } = swimHeading(body, skeleton, base.geo, b.anchor);
  const back = heading.clone().negate();
  const { at, atN, size } = rearSite(base, back);
  // (The body's up as it swims: motion.ts's frame, which its elevation only tips.)
  const side = new THREE.Vector3().crossVectors(heading, Math.abs(heading.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : UP).normalize();
  const up = new THREE.Vector3().crossVectors(side, heading);
  const A = back.clone().addScaledVector(atN, 0.2).addScaledVector(up, spins ? 0 : 0.3).normalize();
  const L = size * rng.range(0.42, 0.52), rNeck = THREE.MathUtils.clamp(size * 0.085, 0.18, 0.32), rRim = rNeck * rng.range(2.0, 2.4), wall = rNeck * 0.14;
  // (Its foot goes down into the body, closed like a bulb, never deeper than the body is thick
  // there: through a thin sheet it came out the other side.)
  let deep = 0;
  const step = rNeck * 0.1;
  while (deep < rNeck * 2.6 && base.skin(_q.copy(at).addScaledVector(A, -(deep + step))) < 0) deep += step;
  const x0 = -Math.max(rNeck * 0.3, deep * 0.75), xNeck = L * 0.45, xRim = L;
  const xFloor = Math.max(rNeck * 0.6, xNeck * 0.4), depth = Math.min(rNeck * 0.6, xFloor * 0.8);
  const flare = (x: number) => rNeck + (rRim - rNeck) * Math.pow(THREE.MathUtils.clamp((x - xNeck) / (xRim - xNeck), 0, 1), 2.1);
  b.bell = { origin: at.clone(), axis: A.clone(), from: xNeck, to: xRim, radius: rRim, own: false, swim: heading.clone() };
  // (Its foot flares into the body, as the trompe's grows out of its heap: a plain cylinder met
  // the skin at a sharp edge.)
  const outer = (x: number) => (flare(x) + rNeck * 0.9 * Math.pow(1 - THREE.MathUtils.smoothstep(x, x0 * 0.3, xNeck * 0.75), 2)) * Math.sqrt(THREE.MathUtils.smoothstep(x, x0, x0 * 0.4));
  const nOut = 90, nLip = 8, nIn = 110, nFloor = 20;
  const ribs = rng.int(26, 34), twist = rng.range(0.7, 1.3) * (rng.chance(0.5) ? 1 : -1), rph = rng() * 6.28, ripples = rng.range(30, 38);
  const white = new THREE.Color(1, 1, 1);
  const deepC = lerpColor(pal.p4, pal.p2, 0.3), pinkC = lerpColor(pal.p2, white, 0.25), milk = lerpColor(pal.p1, white, 0.55);
  const stretch = (xRim - xFloor) / ((xRim - xNeck) * 0.5);
  const profile = (i: number, a: number, c: THREE.Color) => {
    if (i < nOut) {
      // Outside: ribs swirling round the neck, pale on their crests, dying out on the flare.
      const x = x0 + ((xRim - x0) * i) / (nOut - 1);
      const f = THREE.MathUtils.smoothstep(x, xNeck * 0.95, xRim);
      const ridge = Math.pow(0.5 + 0.5 * Math.cos(a * ribs + twist * 5 * (x / rNeck) * 0.3 + 1.3 * Math.sin(x * 2.3 + rph)), 1.6);
      c.copy(pinkC).lerp(milk, ridge * (1 - 0.6 * f) * 0.9 + 0.45 * (1 - f)).lerp(pal.p2, 0.35 * f * (1 - ridge));
      c.multiplyScalar(0.62 + 0.38 * ridge * (1 - 0.5 * f) + 0.2 * f);
      // (Its foot in the body's colour, the ribs fading into it.)
      const foot = 1 - THREE.MathUtils.smoothstep(x, x0 * 0.2, xNeck * 0.55);
      c.lerp(flesh, foot * 0.85);
      return { x, r: outer(x) + rNeck * (0.12 - 0.09 * f) * (ridge - 0.5) * (1 - foot), thin: 0.55 + 0.35 * f };
    }
    if (i < nOut + nLip) {
      const th = ((i - nOut + 1) / (nLip + 1)) * Math.PI;
      c.copy(pinkC).lerp(pal.p3, 0.35);
      return { x: xRim + Math.sin(th) * wall * 0.5, r: rRim - wall * 0.5 + Math.cos(th) * wall * 0.5, thin: 0.7 };
    }
    // Inside: ripples round the throat, deep down dark, pink towards the lip.
    let x: number, r: number, t: number;
    if (i < nOut + nLip + nIn) {
      t = (i - nOut - nLip) / (nIn - 1);
      x = xRim + (xFloor - xRim) * t;
      r = flare(x) - wall;
      t *= 0.75;
    } else {
      const th = ((i - nOut - nLip - nIn + 1) / nFloor) * (Math.PI / 2);
      x = xFloor - depth * Math.sin(th);
      r = (flare(xFloor) - wall) * Math.cos(th);
      t = 0.75 + 0.25 * (th / (Math.PI / 2));
    }
    const ridge = 0.5 + 0.5 * Math.sin(t * ripples * stretch + 1.6 * Math.sin(a * 2 + rph) + 0.9 * Math.sin(a * 5 - t * 6 + rph * 2));
    const lipward = 1 - THREE.MathUtils.smoothstep(t * stretch, 0.02, 0.5);
    c.copy(deepC).lerp(lerpColor(pal.p4, pal.p1, 0.55), 0.55 * ridge * (1 - 0.5 * lipward)).lerp(pinkC, lipward * 0.85);
    c.multiplyScalar(0.8 + 0.25 * ridge);
    // (How much of the sky the wall does not see down the well: aOcc, as on the trompe.)
    const h = (0.6 * (xRim - x)) / Math.max(flare(x) - wall, rNeck * 0.3);
    return { x, r: Math.max(0, r - rNeck * 0.08 * (ridge - 0.5) * Math.min(1, r / (rNeck * 0.4))), thin: 0.95, occ: h / Math.sqrt(h * h + 4) };
  };
  b.pushBody(buildRevolve({ rows: nOut + nLip + nIn + nFloor, radial: 200, origin: at, axis: A, vertex: profile }));
  // (No contraction of its own: the body's waves carry it. A branch of the wave up it shook the
  // body's long elements into one another while it settled.)
  // The fringe, as the trompe's: rods all round the rim in two staggered rows, following the
  // flare outwards.
  {
    const size = 0.55 + 0.45 * b.p.elementSize;
    const U = new THREE.Vector3().crossVectors(A, Math.abs(A.y) < 0.9 ? UP : new THREE.Vector3(1, 0, 0)).normalize(), V = new THREE.Vector3().crossVectors(A, U);
    const slope = ((rRim - rNeck) * 2.1) / (xRim - xNeck);
    const violet = rng.pick([pal.p3, pal.p3, pal.p4, pal.p2]);
    // (Thick for the neck: at the trompe's scale they came out as hairs on a slimmer one.)
    const rodW = (rNeck * 0.15) / Math.sqrt(b.p.density);
    const count = Math.floor((2 * Math.PI * rRim) / (rodW * 1.08));
    const rows = rng.int(1, 2);
    for (let row = 0; row < rows; row++)
      for (let k = 0; k < count; k++) {
        const a = ((k + (row % 2) * 0.5) / count) * Math.PI * 2;
        const rad = U.clone().multiplyScalar(Math.cos(a)).addScaledVector(V, Math.sin(a));
        const root = at.clone().addScaledVector(A, xRim - wall * (0.2 + row * 0.9)).addScaledVector(rad, rRim - wall * 0.15 - (row * wall * 0.9) / slope);
        const dir = rad.clone().multiplyScalar(slope).add(A).normalize().lerp(rad, 0.25 + 0.2 * row).normalize();
        const tone = b.vary(violet, 0.03);
        b.add('rod', root, jitterDir(dir, 0.05, rng), A, rodW, rNeck * rng.range(0.75, 1.0) * (1 - 0.25 * Math.min(row, 1.6)) * size, lerpColor(tone, pal.p4, 0.15).multiplyScalar(0.7), lerpColor(tone, new THREE.Color(1, 1, 1), 0.35), 1, rng.range(-0.03, 0.03));
      }
  }
  // The flexible elements are held off it (short of the mouth, clear of the fringe).
  for (let x = Math.max(0, x0 * 0.5); x < xRim * 0.8; x += outer(x) * 0.5) b.statics.push({ root: at.clone().addScaledVector(A, x), offset: new THREE.Vector3(), radius: outer(x) * 0.92 });
  /** Height over the trunk's outer wall (its mouth taken as closed). */
  const _p = new THREE.Vector3();
  const over = (p: THREE.Vector3) => {
    _p.subVectors(p, at);
    const x = _p.dot(A), rad = Math.sqrt(Math.max(0, _p.lengthSq() - x * x));
    if (x < x0) return Infinity;
    if (x > xRim) return Math.hypot(x - xRim, Math.max(0, rad - rRim));
    return rad - outer(x);
  };
  return {
    ...base,
    open(p, n, h) {
      _q.copy(p).addScaledVector(n, h);
      return Math.min(base.open(p, n, h), THREE.MathUtils.clamp(over(_q) / h, 0.4, 1));
    },
    buried: (p) => base.buried(p) || over(p) < 0.05 * rNeck,
    skin: (p) => Math.min(base.skin(p), over(p)),
  };
}

/** A body of the catalog (mix/catalog.ts), each as the specimen it comes from grows it. */
export function buildForm(b: Builder, body: BodyKind, color: THREE.Color, o: BodyOptions = {}): Form {
  const range = BODIES[body].count;
  asked = range && o.count != null ? THREE.MathUtils.clamp(Math.round(o.count), range.min, range.max) : null;
  const form = bodyOf(b, body, color);
  asked = null;
  if (!o.trunk || !trunkFits(body)) return form;
  // (Framed a little wider: the trunk reaches out of the body's frame.)
  b.fit = 0.88;
  return o.trunk === 'hollow' ? withHollowTrunk(b, form, body) : withTrunk(b, form);
}

function bodyOf(b: Builder, body: BodyKind, color: THREE.Color): Form {
  flesh = color;
  switch (body) {
    case 'cluster':
      return buds(b, 'anemone');
    case 'lobed':
      return buds(b, 'pompom');
    case 'globes':
      return buds(b, 'urchin');
    case 'pebble':
      return buds(b, 'blob');
    case 'chain':
      return string(b);
    case 'spiral':
      return coil(b, 'conch');
    case 'serpent':
      return coil(b, 'snake');
    case 'arch':
      return coil(b, 'arch');
    case 'star':
      return star(b, false);
    case 'coral':
      return star(b, true);
    case 'club':
      return stalk(b);
    case 'trunk':
      return trunk(b);
    case 'sheet':
      return sheet(b);
  }
}

