import * as THREE from 'three';
import { waves } from './flesh';

/**
 * Physical motion of the coat. Every flexible element (straw, trumpet, club, bristle) is a
 * cantilever whose tip is a simulated particle (position-based dynamics):
 *  - a spring pulls the tip back to its rest position, carried along by the body's undulation;
 *  - a travelling water current pushes it, which is where the harmonious waves come from;
 *  - its distance to the root is kept (elements don't stretch);
 *  - it cannot go below the body surface;
 *  - tips of neighbouring elements collide and push each other apart.
 * The renderer bends each element so that its tip lands on the simulated position.
 *
 * Everything runs in the creature's own (unscaled) space, like the shaders.
 */

export interface PhysicsElement {
  /** Batch the element belongs to and its index there, to write its offset. */
  batch: number;
  index: number;
  root: THREE.Vector3;
  /** Root → rest tip vector (includes the static curl). */
  rest: THREE.Vector3;
  /** Surface normal at the root. */
  normal: THREE.Vector3;
  /**
   * Collision shape: a capsule along root → tip whose radius goes from `shaft` to `head`
   * between `headStart` and `headEnd` (fractions of the length). It follows the drawn profile:
   * a thin stalk with a ball, a stem flaring into a bell, a plain straw.
   */
  shaft: number;
  head: number;
  headStart: number;
  headEnd: number;
  /**
   * Choreographed motion: the rest tip swings by this vector (creature space) times
   * (0.5 + 0.5·sin(phase − time)), so rows of elements with a phase that varies smoothly along them open and
   * close like a wave. Optional.
   */
  swing?: THREE.Vector3;
  phase?: number;
  /** Multiplier of the random water current for this element (default 1). */
  current?: number;
}

/** Rigid element (bead, coin): a sphere carried by the body. */
export interface StaticSphere {
  /** Root on the body, which the wave field moves. */
  root: THREE.Vector3;
  /** Centre relative to the root. */
  offset: THREE.Vector3;
  radius: number;
}

export const physicsSettings = {
  /** Natural frequency of the elements, Hz. */
  stiffness: 0.88,
  /** Strength of the water current, in element lengths. */
  current: 0.54,
  /** Fraction of velocity kept per step. */
  damping: 0.94,
  iterations: 4,
  /** Choreographed swing of the elements that have one (crest fans): amplitude and tempo. */
  swing: 1,
  swingSpeed: 1.3,
};

// CPU mirror of the GLSL wave field in flesh.ts: roots must move exactly like the rendered body.
function waveFlex(px: number, py: number, pz: number): number {
  const a = waves.uAnchor.value;
  const d = Math.min(1, Math.max(0, Math.hypot(px - a.x, py - a.y, pz - a.z) / waves.uReach.value));
  return d * d * (3 - 2 * d) * 0.7 + d * 0.3;
}

function waveDisp(px: number, py: number, pz: number, out: Float32Array, o: number) {
  const t = waves.uTime.value * waves.uWaveSpeed.value;
  const k = (Math.PI * 2) / waves.uSize.value;
  const qx = px * k, qy = py * k, qz = pz * k;
  const amp = waves.uWaveAmp.value * waves.uSize.value * 0.022 * waveFlex(px, py, pz);
  out[o] = (Math.sin((qx * 0.9 + qy * 0.35 + qz * 0.2) * 0.9 - t * 1.1) + 0.45 * Math.sin((-qx * 0.2 + qy * 0.8 + qz * 0.55) * 1.9 - t * 1.7 + 1.7)) * amp;
  out[o + 1] = (Math.sin((qx * 0.25 + qy * 0.9 - qz * 0.3) * 0.8 - t * 0.9 + 2.1) + 0.45 * Math.sin((qx * 0.7 - qy * 0.2 + qz * 0.6) * 1.7 - t * 1.55 + 0.3)) * amp;
  out[o + 2] = (Math.sin((-qx * 0.4 + qy * 0.25 + qz * 0.9) * 1.0 - t * 1.0 + 4.2) + 0.45 * Math.sin((qx * 0.5 + qy * 0.6 - qz * 0.45) * 2.0 - t * 1.85 + 2.9)) * amp;
}

const MAX_NB = 12;
const MAX_STATIC = 8;

/** CSR neighbour lists from a candidate function, nearest first. */
function csr(n: number, gather: (i: number, out: { j: number; d: number }[]) => void, max: number) {
  const start = new Uint32Array(n + 1);
  const list: number[] = [];
  const cand: { j: number; d: number }[] = [];
  for (let i = 0; i < n; i++) {
    start[i] = list.length;
    cand.length = 0;
    gather(i, cand);
    cand.sort((a, b) => a.d - b.d);
    for (let k = 0; k < Math.min(max, cand.length); k++) list.push(cand[k].j);
  }
  start[n] = list.length;
  return { start, list: Uint32Array.from(list) };
}

function spatialHash(n: number, cell: number, pos: (i: number, out: number[]) => void) {
  const grid = new Map<string, number[]>();
  const p = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    pos(i, p);
    const k = `${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)},${Math.floor(p[2] / cell)}`;
    const l = grid.get(k);
    if (l) l.push(i);
    else grid.set(k, [i]);
  }
  return (x: number, y: number, z: number, visit: (j: number) => void) => {
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          const l = grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (l) for (const j of l) visit(j);
        }
  };
}

export class CoatPhysics {
  readonly count: number;
  private readonly root: Float32Array;
  private readonly rest: Float32Array;
  private readonly normal: Float32Array;
  private readonly len: Float32Array;
  private readonly shaft: Float32Array;
  private readonly head: Float32Array;
  private readonly h0: Float32Array;
  private readonly h1: Float32Array;
  private readonly tip: Float32Array;
  private readonly swing: Float32Array;
  private readonly phase: Float32Array;
  private readonly cur: Float32Array;
  private readonly prev: Float32Array;
  private readonly anchorNow: Float32Array;
  private readonly nbStart: Uint32Array;
  private readonly nbList: Uint32Array;
  /** Clearance of each neighbour pair at rest; a pair can only touch once the tips moved that much. */
  private readonly nbGap: Float32Array;
  /** How far each tip is from its rest position (updated every substep). */
  private readonly disp: Float32Array;
  // Static spheres (only those near a flexible element are kept).
  private readonly sCount: number;
  private readonly sRoot: Float32Array;
  private readonly sOffset: Float32Array;
  private readonly sRad: Float32Array;
  private readonly sNow: Float32Array;
  private readonly snStart: Uint32Array;
  private readonly snList: Uint32Array;
  private readonly targets: { attr: THREE.InstancedBufferAttribute; index: number }[];
  /** Deepest overlap left after the last step, in creature units (for debugging). */
  maxPenetration = 0;
  worst: unknown = null;

  /**
   * @param elements flexible elements
   * @param offsets one dynamic attribute per batch (vec3 tip offset per instance)
   * @param statics rigid elements the flexible ones must not go through
   */
  constructor(elements: PhysicsElement[], offsets: THREE.InstancedBufferAttribute[], statics: StaticSphere[] = []) {
    const n = elements.length;
    this.count = n;
    this.root = new Float32Array(n * 3);
    this.rest = new Float32Array(n * 3);
    this.normal = new Float32Array(n * 3);
    this.len = new Float32Array(n);
    this.shaft = new Float32Array(n);
    this.head = new Float32Array(n);
    this.h0 = new Float32Array(n);
    this.h1 = new Float32Array(n);
    this.tip = new Float32Array(n * 3);
    this.swing = new Float32Array(n * 3);
    this.phase = new Float32Array(n);
    this.cur = new Float32Array(n).fill(1);
    this.prev = new Float32Array(n * 3);
    this.anchorNow = new Float32Array(n * 3);
    this.targets = elements.map((e) => ({ attr: offsets[e.batch], index: e.index }));
    let maxLen = 0, maxRad = 0;
    elements.forEach((e, i) => {
      this.root.set([e.root.x, e.root.y, e.root.z], i * 3);
      this.rest.set([e.rest.x, e.rest.y, e.rest.z], i * 3);
      this.normal.set([e.normal.x, e.normal.y, e.normal.z], i * 3);
      this.len[i] = e.rest.length();
      this.shaft[i] = e.shaft;
      this.head[i] = e.head;
      if (e.swing) this.swing.set([e.swing.x, e.swing.y, e.swing.z], i * 3);
      this.phase[i] = e.phase ?? 0;
      this.cur[i] = e.current ?? 1;
      this.h0[i] = e.headStart;
      this.h1[i] = Math.max(e.headEnd, e.headStart + 1e-3);
      const tx = e.root.x + e.rest.x, ty = e.root.y + e.rest.y, tz = e.root.z + e.rest.z;
      this.tip.set([tx, ty, tz], i * 3);
      this.prev.set([tx, ty, tz], i * 3);
      maxLen = Math.max(maxLen, this.len[i]);
      maxRad = Math.max(maxRad, e.head, e.shaft);
    });

    // Flexible ↔ flexible: capsules that can reach each other.
    const mid = (i: number, out: number[]) => {
      out[0] = this.root[i * 3] + this.rest[i * 3] * 0.5;
      out[1] = this.root[i * 3 + 1] + this.rest[i * 3 + 1] * 0.5;
      out[2] = this.root[i * 3 + 2] + this.rest[i * 3 + 2] * 0.5;
    };
    const cell = Math.max(1e-3, maxLen + 2 * maxRad);
    const query = spatialHash(n, cell, mid);
    const a = [0, 0, 0], b = [0, 0, 0];
    const nb = csr(n, (i, out) => {
      mid(i, a);
      query(a[0], a[1], a[2], (j) => {
        if (j <= i) return;
        mid(j, b);
        const d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        const reach = (this.len[i] + this.len[j]) * 0.5 + Math.max(this.shaft[i], this.head[i]) + Math.max(this.shaft[j], this.head[j]);
        if (d < reach) out.push({ j, d });
      });
    }, MAX_NB);
    this.nbStart = nb.start;
    this.nbList = nb.list;
    this.disp = new Float32Array(n);
    this.nbGap = new Float32Array(nb.list.length);
    for (let i = 0; i < n; i++)
      for (let q = nb.start[i]; q < nb.start[i + 1]; q++) this.nbGap[q] = this.restGap(i, nb.list[q]);

    // Flexible ↔ static: spheres around the upper part of each element (the root region is
    // placed without overlap by construction and cannot move anyway).
    let maxS = 0;
    for (const s of statics) maxS = Math.max(maxS, s.radius);
    const sCell = Math.max(1e-3, maxLen * 0.5 + maxRad + maxS);
    const sPos = (k: number, out: number[]) => {
      const s = statics[k];
      out[0] = s.root.x + s.offset.x;
      out[1] = s.root.y + s.offset.y;
      out[2] = s.root.z + s.offset.z;
    };
    const sQuery = spatialHash(statics.length, sCell, sPos);
    const used = new Map<number, number>();
    const raw = csr(n, (i, out) => {
      // Point at 70% of the length: the part that swings.
      const o = i * 3;
      const px = this.root[o] + this.rest[o] * 0.7, py = this.root[o + 1] + this.rest[o + 1] * 0.7, pz = this.root[o + 2] + this.rest[o + 2] * 0.7;
      sQuery(px, py, pz, (k) => {
        sPos(k, b);
        const d = Math.hypot(px - b[0], py - b[1], pz - b[2]);
        if (d < this.len[i] * 0.5 + Math.max(this.shaft[i], this.head[i]) + statics[k].radius) out.push({ j: k, d });
      });
    }, MAX_STATIC);
    // Compact: keep only the statics actually referenced.
    const remapped = new Uint32Array(raw.list.length);
    raw.list.forEach((k, q) => {
      let r = used.get(k);
      if (r === undefined) {
        r = used.size;
        used.set(k, r);
      }
      remapped[q] = r;
    });
    this.sCount = used.size;
    this.sRoot = new Float32Array(this.sCount * 3);
    this.sOffset = new Float32Array(this.sCount * 3);
    this.sRad = new Float32Array(this.sCount);
    this.sNow = new Float32Array(this.sCount * 3);
    for (const [k, r] of used) {
      const s = statics[k];
      this.sRoot.set([s.root.x, s.root.y, s.root.z], r * 3);
      this.sOffset.set([s.offset.x, s.offset.y, s.offset.z], r * 3);
      this.sRad[r] = s.radius;
    }
    this.snStart = raw.start;
    this.snList = remapped;
  }

  /** Runs the simulation for a while without rendering, so the first frame is already settled. */
  relax(seconds: number) {
    const steps = Math.round(seconds * 60);
    const saved = physicsSettings.current;
    const savedIt = physicsSettings.iterations;
    physicsSettings.current = 0;
    physicsSettings.iterations = 12;
    for (let s = 0; s < steps; s++) this.substep(1 / 60);
    physicsSettings.current = saved;
    physicsSettings.iterations = savedIt;
    this.writeOffsets();
  }

  step(dt: number) {
    if (this.count === 0) return;
    const sub = 2;
    for (let s = 0; s < sub; s++) this.substep(Math.min(dt, 1 / 30) / sub);
    this.writeOffsets();
  }

  /** Distance between the surfaces of two capsules at rest (negative if they overlap). */
  private restGap(i: number, j: number): number {
    const { root, rest } = this;
    const oi = i * 3, oj = j * 3;
    const d1x = rest[oi], d1y = rest[oi + 1], d1z = rest[oi + 2];
    const d2x = rest[oj], d2y = rest[oj + 1], d2z = rest[oj + 2];
    const rx = root[oi] - root[oj], ry = root[oi + 1] - root[oj + 1], rz = root[oi + 2] - root[oj + 2];
    const A = d1x * d1x + d1y * d1y + d1z * d1z, E = d2x * d2x + d2y * d2y + d2z * d2z;
    const F = d2x * rx + d2y * ry + d2z * rz, C = d1x * rx + d1y * ry + d1z * rz, B = d1x * d2x + d1y * d2y + d1z * d2z;
    const den = A * E - B * B;
    let s = den > 1e-9 * A * E ? Math.min(1, Math.max(0, (B * F - C * E) / den)) : 1;
    let u = (B * s + F) / E;
    if (u < 0) (u = 0), (s = Math.min(1, Math.max(0, -C / A)));
    else if (u > 1) (u = 1), (s = Math.min(1, Math.max(0, (B - C) / A)));
    const dx = rx + d1x * s - d2x * u, dy = ry + d1y * s - d2y * u, dz = rz + d1z * s - d2z * u;
    return Math.hypot(dx, dy, dz) - this.radiusAt(i, s) - this.radiusAt(j, u);
  }

  /** Collision radius of element i at fraction t of its length. */
  private radiusAt(i: number, t: number): number {
    const h0 = this.h0[i], h1 = this.h1[i];
    let k = (t - h0) / (h1 - h0);
    k = k < 0 ? 0 : k > 1 ? 1 : k;
    return this.shaft[i] + (this.head[i] - this.shaft[i]) * k * k * (3 - 2 * k);
  }

  private substep(dt: number) {
    const n = this.count;
    const { root, rest, normal, len, tip, prev, anchorNow, swing, phase, cur } = this;
    const beat = waves.uTime.value * waves.uWaveSpeed.value * physicsSettings.swingSpeed;
    const swingAmp = physicsSettings.swing;
    const omega = Math.PI * 2 * physicsSettings.stiffness;
    const kSpring = omega * omega;
    const damping = physicsSettings.damping;
    const t = waves.uTime.value * waves.uWaveSpeed.value;
    const current = physicsSettings.current * waves.uSway.value;
    const k = (Math.PI * 2) / waves.uSize.value;

    // Body undulation carries the roots, and the rigid elements with them.
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      waveDisp(root[o], root[o + 1], root[o + 2], anchorNow, o);
      anchorNow[o] += root[o];
      anchorNow[o + 1] += root[o + 1];
      anchorNow[o + 2] += root[o + 2];
    }
    const { sRoot, sOffset, sNow, sRad } = this;
    for (let r = 0; r < this.sCount; r++) {
      const o = r * 3;
      waveDisp(sRoot[o], sRoot[o + 1], sRoot[o + 2], sNow, o);
      sNow[o] += sRoot[o] + sOffset[o];
      sNow[o + 1] += sRoot[o + 1] + sOffset[o + 1];
      sNow[o + 2] += sRoot[o + 2] + sOffset[o + 2];
    }

    // Integrate: spring towards rest + travelling current, Verlet with damping.
    const dt2 = dt * dt;
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      // Target: the rest pose, swung by the choreography (kept at the element's length).
      const lift = 0.5 + 0.5 * Math.sin(phase[i] - beat);
      const sw = swingAmp * lift * lift * (3 - 2 * lift);
      let ux = rest[o] + swing[o] * sw, uy = rest[o + 1] + swing[o + 1] * sw, uz = rest[o + 2] + swing[o + 2] * sw;
      const ul = len[i] / (Math.hypot(ux, uy, uz) || 1);
      ux *= ul; uy *= ul; uz *= ul;
      const rx = anchorNow[o] + ux, ry = anchorNow[o + 1] + uy, rz = anchorNow[o + 2] + uz;
      const px = root[o] * k, py = root[o + 1] * k, pz = root[o + 2] * k;
      // The current is a sum of waves travelling across the creature: neighbours move together, with a phase lag.
      const cx = Math.sin(px * 1.3 + py * 0.4 - t * 1.6) + 0.5 * Math.sin(pz * 1.7 - py * 0.6 - t * 2.3 + 1.1);
      const cy = 0.35 * Math.sin(py * 1.1 + pz * 0.5 - t * 1.25 + 0.7);
      const cz = Math.cos(pz * 1.2 + px * 0.5 - t * 1.4 + 2.0) + 0.5 * Math.sin(px * 1.9 + py * 0.3 - t * 2.1);
      const f = kSpring * len[i] * current * cur[i];
      const ax = kSpring * (rx - tip[o]) + f * cx;
      const ay = kSpring * (ry - tip[o + 1]) + f * cy;
      const az = kSpring * (rz - tip[o + 2]) + f * cz;
      const vx = (tip[o] - prev[o]) * damping;
      const vy = (tip[o + 1] - prev[o + 1]) * damping;
      const vz = (tip[o + 2] - prev[o + 2]) * damping;
      prev[o] = tip[o];
      prev[o + 1] = tip[o + 1];
      prev[o + 2] = tip[o + 2];
      tip[o] += vx + ax * dt2;
      tip[o + 1] += vy + ay * dt2;
      tip[o + 2] += vz + az * dt2;
      // Every point of a rigidly turning element moves at most as much as its tip.
      this.disp[i] = Math.hypot(tip[o] - anchorNow[o] - rest[o], tip[o + 1] - anchorNow[o + 1] - rest[o + 1], tip[o + 2] - anchorNow[o + 2] - rest[o + 2]) * 1.25 + 1e-4;
    }
    const disp = this.disp, nbGap = this.nbGap;

    // Small, tightly packed populations (the crest's fans of stems) need more passes to untangle
    // and cost next to nothing.
    const iterations = Math.max(physicsSettings.iterations, n < 1500 ? 12 : n < 4500 ? 10 : 0);
    for (let it = 0; it < iterations; it++) {
      const last = it === iterations - 1;
      let worst = 0;
      for (let i = 0; i < n; i++) {
        const oi = i * 3;
        const ax = anchorNow[oi], ay = anchorNow[oi + 1], az = anchorNow[oi + 2];
        // Capsule ↔ capsule: closest points of the two axes (Ericson, Real-Time Collision Detection 5.1.9).
        for (let q = this.nbStart[i]; q < this.nbStart[i + 1]; q++) {
          const j = this.nbList[q];
          if (nbGap[q] > disp[i] + disp[j]) continue; // too far apart to touch yet
          const oj = j * 3;
          const d1x = tip[oi] - ax, d1y = tip[oi + 1] - ay, d1z = tip[oi + 2] - az;
          const bx = anchorNow[oj], by = anchorNow[oj + 1], bz = anchorNow[oj + 2];
          const d2x = tip[oj] - bx, d2y = tip[oj + 1] - by, d2z = tip[oj + 2] - bz;
          const rx = ax - bx, ry = ay - by, rz = az - bz;
          const A = d1x * d1x + d1y * d1y + d1z * d1z;
          const E = d2x * d2x + d2y * d2y + d2z * d2z;
          const F = d2x * rx + d2y * ry + d2z * rz;
          const C = d1x * rx + d1y * ry + d1z * rz;
          const B = d1x * d2x + d1y * d2y + d1z * d2z;
          const den = A * E - B * B;
          // Parallel axes: the tips are where they first meet.
          let s = den > 1e-9 * A * E ? Math.min(1, Math.max(0, (B * F - C * E) / den)) : 1;
          let u = (B * s + F) / E;
          if (u < 0) {
            u = 0;
            s = Math.min(1, Math.max(0, -C / A));
          } else if (u > 1) {
            u = 1;
            s = Math.min(1, Math.max(0, (B - C) / A));
          }
          const px = ax + d1x * s, py = ay + d1y * s, pz = az + d1z * s;
          const qx = bx + d2x * u, qy = by + d2y * u, qz = bz + d2z * u;
          const dx = qx - px, dy = qy - py, dz = qz - pz;
          const minD = this.radiusAt(i, s) + this.radiusAt(j, u);
          const dd = dx * dx + dy * dy + dz * dz;
          if (dd >= minD * minD) continue;
          const w = s * s + u * u;
          if (w < 0.04) continue; // both contacts at the roots: placement already keeps them apart
          let d = Math.sqrt(dd);
          let nx = dx, ny = dy, nz = dz;
          if (d < 1e-7) {
            // Axes cross exactly: separate along the line between the roots.
            nx = -rx; ny = -ry; nz = -rz;
            d = Math.hypot(nx, ny, nz) || 1;
            nx /= d; ny /= d; nz /= d;
            d = 0;
          } else {
            nx /= d; ny /= d; nz /= d;
          }
          const pen = minD - d;
          if (last && pen > worst) {
            worst = pen;
            this.worst = { i, j, s, u, minD, kind: 'cap' };
          }
          const ci = (pen * s) / w, cj = (pen * u) / w;
          tip[oi] -= nx * ci;
          tip[oi + 1] -= ny * ci;
          tip[oi + 2] -= nz * ci;
          tip[oj] += nx * cj;
          tip[oj + 1] += ny * cj;
          tip[oj + 2] += nz * cj;
        }
        // Capsule ↔ rigid sphere.
        for (let q = this.snStart[i]; q < this.snStart[i + 1]; q++) {
          const r = this.snList[q] * 3;
          const d1x = tip[oi] - ax, d1y = tip[oi + 1] - ay, d1z = tip[oi + 2] - az;
          const A = d1x * d1x + d1y * d1y + d1z * d1z;
          const cx = sNow[r] - ax, cy = sNow[r + 1] - ay, cz = sNow[r + 2] - az;
          const s = Math.min(1, Math.max(0, (cx * d1x + cy * d1y + cz * d1z) / A));
          if (s < 0.2) continue;
          const dx = ax + d1x * s - sNow[r], dy = ay + d1y * s - sNow[r + 1], dz = az + d1z * s - sNow[r + 2];
          const minD = this.radiusAt(i, s) + sRad[r / 3];
          const dd = dx * dx + dy * dy + dz * dz;
          if (dd >= minD * minD || dd < 1e-14) continue;
          const d = Math.sqrt(dd);
          const pen = minD - d;
          if (last && pen > worst) worst = pen;
          const c = pen / (d * s);
          tip[oi] += dx * c;
          tip[oi + 1] += dy * c;
          tip[oi + 2] += dz * c;
        }
      }
      if (last) this.maxPenetration = worst;
      // Inextensible, and leaning at most ~60° so the base never sinks into the body.
      for (let i = 0; i < n; i++) {
        const o = i * 3;
        let dx = tip[o] - anchorNow[o], dy = tip[o + 1] - anchorNow[o + 1], dz = tip[o + 2] - anchorNow[o + 2];
        const nx = normal[o], ny = normal[o + 1], nz = normal[o + 2];
        const along = dx * nx + dy * ny + dz * nz;
        // …or no lower than it already lies at rest (stems fanned out flat on the body).
        const minAlong = Math.min(len[i] * 0.5, (rest[o] * nx + rest[o + 1] * ny + rest[o + 2] * nz) * 0.85);
        if (along < minAlong) {
          dx += nx * (minAlong - along);
          dy += ny * (minAlong - along);
          dz += nz * (minAlong - along);
        }
        const d = Math.hypot(dx, dy, dz) || 1;
        const s = len[i] / d;
        tip[o] = anchorNow[o] + dx * s;
        tip[o + 1] = anchorNow[o + 1] + dy * s;
        tip[o + 2] = anchorNow[o + 2] + dz * s;
      }
    }
  }

  /** Offset of each tip from its carried rest position, read by the vertex shader. */
  private writeOffsets() {
    const { rest, tip, anchorNow } = this;
    const touched = new Set<THREE.InstancedBufferAttribute>();
    for (let i = 0; i < this.count; i++) {
      const o = i * 3;
      const { attr, index } = this.targets[i];
      const arr = attr.array as Float32Array;
      arr[index * 3] = tip[o] - anchorNow[o] - rest[o];
      arr[index * 3 + 1] = tip[o + 1] - anchorNow[o + 1] - rest[o + 1];
      arr[index * 3 + 2] = tip[o + 2] - anchorNow[o + 2] - rest[o + 2];
      touched.add(attr);
    }
    touched.forEach((a) => (a.needsUpdate = true));
  }
}
