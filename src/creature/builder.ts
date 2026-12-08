import * as THREE from 'three';
import { SimplexNoise } from 'three/addons/math/SimplexNoise.js';
import { MeshSurfaceSampler } from 'three/addons/math/MeshSurfaceSampler.js';
import { createRng, type Rng } from '../rng';
import type { Palette } from '../palettes';
import { buildTube } from '../geometry';
import type { Ribbon } from '../waves';
import type { PhysicsElement, StaticSphere } from '../physics';
import type { SpineBranch } from './spine';
import { DYNAMIC, RIGID, type Kind } from './kinds';
import { capsuleRadius, pruneFlexible } from './fit';

/** How far (as a share of its length) a stem may lean over the understory at its height. */
const LEAN = 0.45;
import type { Archetype, CreatureParams } from './types';

/**
 * What an archetype builds a creature with: the body's geometry, Poisson-disk scatter of its
 * surface, and batches of elements (one per kind) with their colours and collision capsules.
 */
export interface Batch {
  elements: Omit<PhysicsElement, 'batch'>[];
  /** Rigid instances: index, root, axis, width, height. */
  rigid: { index: number; root: THREE.Vector3; axis: THREE.Vector3; width: number; height: number }[];
  matrices: THREE.Matrix4[];
  base: number[];
  tip: number[];
  /** Colour inside cavities (bore of a straw, bell of a cup), see deepInside in flesh.ts. */
  deep: number[];
  thin: number[];
  bend: number[];
}

const _m = new THREE.Matrix4();
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();
export const UP = new THREE.Vector3(0, 1, 0);

export function anyPerpendicular(d: THREE.Vector3, rng: Rng): THREE.Vector3 {
  const r = new THREE.Vector3(rng.gauss(), rng.gauss(), rng.gauss());
  r.addScaledVector(d, -r.dot(d));
  if (r.lengthSq() < 1e-8) r.set(1, 0, 0).addScaledVector(d, -d.x);
  return r.normalize();
}

/** Tilts a direction by up to `amount` radians in a random direction. */
export function jitterDir(d: THREE.Vector3, amount: number, rng: Rng): THREE.Vector3 {
  return d.clone().addScaledVector(anyPerpendicular(d, rng), Math.tan(rng() * amount)).normalize();
}

/** gap: typical distance to the nearest neighbours once the scatter is done. */
export interface SurfacePoint { p: THREE.Vector3; n: THREE.Vector3; gap: number; nearest: number }

/** Dev switch (creatureDebug.understory): off builds every coat without its understory, for A/B checks. */
export const understorySettings = { on: true, scale: 1 };

export class Builder {
  readonly rng: Rng;
  /** The traits' own stream (see trait). */
  readonly traits: Rng;
  readonly noise: SimplexNoise;
  readonly pal: Palette;
  readonly p: CreatureParams;
  readonly body: THREE.BufferGeometry[] = [];
  readonly batches = new Map<Kind, Batch>();
  anchor = new THREE.Vector3();
  coatDepth = 0.3;
  /** Size on screen relative to the other creatures (all are scaled to the same largest dimension). */
  fit = 1;
  /** While true, flexible elements are added as `still` (not simulated). */
  still = false;
  /** Set by a creature that is a flat sheet folded by the shader (flesh.ts, setRibbon). */
  ribbon: Ribbon | null = null;
  /** The skeleton the contraction wave runs along (spine.ts), and where it starts (the first point given, unless set). */
  spine: SpineBranch[] = [];
  spineSource: THREE.Vector3 | null = null;
  /**
   * A trunk's bell, for its stroke (motion.ts, the uBell uniforms in waves.ts): origin and axis of
   * the trunk, where the flare starts and where its rim is along it, and the rim's radius; `own`
   * when the contraction wave already closes it (the trompe's); `swim`, the heading a hollow trunk
   * was set at the rear of (gaits.ts, swimHeading).
   */
  bell: { origin: THREE.Vector3; axis: THREE.Vector3; from: number; to: number; radius: number; own: boolean; swim?: THREE.Vector3 } | null = null;
  /** For a hybrid: the archetypes it crosses (archetypes/hybride.ts). */
  /** For a composed creature: its body and elements (archetypes/hybride.ts). */
  composition: { body: string; elements: string[]; layout?: string; count?: number; trunk?: 'solid' | 'hollow' } | null = null;
  /** More balls for the physics to keep the flexible elements off (what is neither flexible nor rigid: the hybrids' scales). */
  statics: StaticSphere[] = [];
  /** Set once the flexible elements have been pruned (the understory does it before sowing). */
  pruned = false;

  constructor(p: CreatureParams, pal: Palette, rng: Rng) {
    this.p = p;
    this.pal = pal;
    this.rng = rng;
    this.traits = createRng(p.seed ^ 0x2f6b9d31);
    this.noise = new SimplexNoise({ random: rng });
  }

  /**
   * A trait of this creature's build (a proportion, a count, a part it has or not), drawn from
   * [min, max] and pulled towards `neutral` as `variety` goes to 0. Traits come from a stream of
   * their own, always drawn whatever the variety: the archetype's other draws stay what they were,
   * and with variety 0 the creature is exactly the one its seed always gave.
   */
  trait(neutral: number, min: number, max: number): number {
    const r = this.traits();
    return THREE.MathUtils.lerp(neutral, min + (max - min) * r, THREE.MathUtils.clamp(this.p.variety, 0, 1));
  }

  traitInt(neutral: number, min: number, max: number): number {
    return Math.round(this.trait(neutral, min - 0.49, max + 0.49));
  }

  /** One of `options` (the neutral one with variety 0); repeat an option to weight it. */
  traitPick<T>(neutral: T, options: readonly T[]): T {
    const r = this.traits();
    return r < THREE.MathUtils.clamp(this.p.variety, 0, 1) ? options[Math.floor(this.traits() * options.length)] : (this.traits(), neutral);
  }

  /** True with probability p (never with variety 0). */
  traitChance(p: number): boolean {
    return this.traits() < p * THREE.MathUtils.clamp(this.p.variety, 0, 1);
  }

  n3(p: THREE.Vector3, f: number, o = 0): number {
    return this.noise.noise3d(p.x * f + o, p.y * f + o * 1.7, p.z * f - o * 0.6);
  }

  /** Fractal noise, roughly in [-1, 1]. */
  fbm(p: THREE.Vector3, f: number, o = 0): number {
    return this.n3(p, f, o) * 0.6 + this.n3(p, f * 2.1, o + 7) * 0.28 + this.n3(p, f * 4.3, o + 13) * 0.12;
  }

  lumps(freq: number, amp: number) {
    const a = amp * this.p.lumpiness;
    return (q: THREE.Vector3) => a * this.fbm(q, freq, 3);
  }

  add(kind: Kind, pos: THREE.Vector3, dir: THREE.Vector3, xHint: THREE.Vector3, width: number, length: number, base: THREE.Color, tip: THREE.Color, thin = 0.8, bend = 0, motion?: { swing: THREE.Vector3; phase: number; current: number }, deep?: THREE.Color) {
    let b = this.batches.get(kind);
    if (!b) {
      b = { elements: [], rigid: [], matrices: [], base: [], tip: [], deep: [], thin: [], bend: [] };
      this.batches.set(kind, b);
    }
    _y.copy(dir).normalize();
    _x.copy(xHint).addScaledVector(_y, -xHint.dot(_y));
    if (_x.lengthSq() < 1e-8) _x.copy(anyPerpendicular(_y, this.rng));
    _x.normalize();
    _z.crossVectors(_x, _y);
    const dyn = DYNAMIC[kind];
    if (dyn) {
      const len = length * dyn.height;
      b.elements.push({
        index: b.matrices.length,
        root: pos.clone(),
        rest: _y.clone().multiplyScalar(len).addScaledVector(_x, bend * len),
        normal: _y.clone(),
        // A curved element bulges off its straight axis by about a quarter of its curl.
        shaft: width * dyn.shaft + Math.abs(bend) * len * 0.25,
        head: width * dyn.head + Math.abs(bend) * len * 0.25,
        headStart: dyn.headStart,
        headEnd: dyn.headEnd,
        swing: motion?.swing.clone(),
        phase: motion?.phase,
        current: motion?.current,
        still: this.still || undefined,
      });
    } else {
      b.rigid.push({ index: b.matrices.length, root: pos.clone(), axis: _y.clone(), width, height: length });
    }
    _m.makeBasis(_x.multiplyScalar(width), _y.multiplyScalar(length), _z.multiplyScalar(width));
    _m.setPosition(pos);
    b.matrices.push(_m.clone());
    b.base.push(base.r, base.g, base.b);
    b.tip.push(tip.r, tip.g, tip.b);
    // Without a deep colour of its own, the inside of an element is a darker shade of its root.
    if (deep) b.deep.push(deep.r, deep.g, deep.b);
    else b.deep.push(base.r * 0.35, base.g * 0.35, base.b * 0.35);
    b.thin.push(thin);
    b.bend.push(bend);
  }

  /** Uniformly scaled element (balls must stay round). */
  addUniform(kind: Kind, pos: THREE.Vector3, dir: THREE.Vector3, xHint: THREE.Vector3, size: number, base: THREE.Color, tip: THREE.Color, thin = 0.8, bend = 0) {
    this.add(kind, pos, dir, xHint, size, size, base, tip, thin, bend);
  }

  /**
   * Poisson-disk sampling of a surface: dart throwing from many random candidates, rejected
   * when closer than the local spacing to an accepted point (spatial hash). Gives the evenly
   * packed, cellular arrangement of the reference instead of random clumps.
   */
  scatter(geo: THREE.BufferGeometry, spacing: (p: THREE.Vector3, n: THREE.Vector3) => number, minSpacing: number, maxCount = 40000, tries = 12): SurfacePoint[] {
    const sampler = new MeshSurfaceSampler(new THREE.Mesh(geo));
    // setRandomGenerator exists at runtime but is missing from @types/three.
    (sampler as unknown as { setRandomGenerator(f: () => number): void }).setRandomGenerator(this.rng);
    sampler.build();
    const area = surfaceArea(geo);
    const candidates = Math.min(maxCount * 14, Math.round((area / (minSpacing * minSpacing)) * tries));
    // Points are chained per cell of a dense grid over the mesh's box (head / next indices):
    // hundreds of thousands of candidates each look at their 27 cells, and a hash map per lookup
    // was most of the time spent building a creature. Coarser cells if the box is too large.
    geo.computeBoundingBox();
    const box = geo.boundingBox!;
    let cell = minSpacing;
    const dims = [0, 0, 0];
    for (;;) {
      dims[0] = Math.floor((box.max.x - box.min.x) / cell) + 3;
      dims[1] = Math.floor((box.max.y - box.min.y) / cell) + 3;
      dims[2] = Math.floor((box.max.z - box.min.z) / cell) + 3;
      if (dims[0] * dims[1] * dims[2] <= 12e6) break;
      cell *= 1.26;
    }
    const [nx, ny, nz] = dims;
    const ox = box.min.x - cell, oy = box.min.y - cell, oz = box.min.z - cell;
    const head = new Int32Array(nx * ny * nz).fill(-1);
    const next: number[] = [];
    const out: SurfacePoint[] = [];
    const cellOf = (v: number, o: number, n: number) => Math.min(n - 1, Math.max(0, Math.floor((v - o) / cell)));
    /** Index of a point of `out` closer than d to q (other than `skip`), or -1. */
    const closer = (q: THREE.Vector3, d: number, skip: number) => {
      const r = Math.ceil(d / cell), d2 = d * d;
      const cx = cellOf(q.x, ox, nx), cy = cellOf(q.y, oy, ny), cz = cellOf(q.z, oz, nz);
      for (let x = Math.max(0, cx - r); x <= Math.min(nx - 1, cx + r); x++)
        for (let y = Math.max(0, cy - r); y <= Math.min(ny - 1, cy + r); y++)
          for (let z = Math.max(0, cz - r); z <= Math.min(nz - 1, cz + r); z++)
            for (let k = head[(x * ny + y) * nz + z]; k >= 0; k = next[k]) if (k !== skip && out[k].p.distanceToSquared(q) < d2) return k;
      return -1;
    };
    /** Calls visit(index) for every point in the cells within d of q. */
    const around = (q: THREE.Vector3, d: number, visit: (k: number) => void) => {
      const r = Math.ceil(d / cell);
      const cx = cellOf(q.x, ox, nx), cy = cellOf(q.y, oy, ny), cz = cellOf(q.z, oz, nz);
      for (let x = Math.max(0, cx - r); x <= Math.min(nx - 1, cx + r); x++)
        for (let y = Math.max(0, cy - r); y <= Math.min(ny - 1, cy + r); y++)
          for (let z = Math.max(0, cz - r); z <= Math.min(nz - 1, cz + r); z++)
            for (let k = head[(x * ny + y) * nz + z]; k >= 0; k = next[k]) visit(k);
    };
    const p = new THREE.Vector3();
    const n = new THREE.Vector3();
    for (let i = 0; i < candidates && out.length < maxCount; i++) {
      sampler.sample(p, n);
      // Most candidates land next to a point already placed: those are turned down before the
      // spacing function (often the costly part) is even asked. Spacings are never below
      // minSpacing, so the outcome is the same.
      if (closer(p, minSpacing, -1) >= 0) continue;
      const s = spacing(p, n);
      if (s <= 0) continue;
      if (s > minSpacing && closer(p, s, -1) >= 0) continue;
      const c = (cellOf(p.x, ox, nx) * ny + cellOf(p.y, oy, ny)) * nz + cellOf(p.z, oz, nz);
      next.push(head[c]);
      head[c] = out.length;
      out.push({ p: p.clone(), n: n.clone().normalize(), gap: s, nearest: s });
    }
    // Relaxation: dart throwing leaves holes the size of an element; a few rounds of short-range
    // repulsion in the tangent plane even the packing out, like cells pressed against each other.
    // (The grid keeps the cells the points were born in: they move by less than a cell.)
    const want = out.map((sp) => sp.gap);
    const home = out.map((sp) => sp.p.clone());
    const move = out.map(() => new THREE.Vector3());
    const tmp = new THREE.Vector3();
    for (let it = 0; it < 6; it++) {
      for (let i = 0; i < out.length; i++) {
        const sp = out[i];
        const m = move[i].set(0, 0, 0);
        around(home[i], want[i] * 1.8, (k) => {
          if (k === i) return;
          const R = 0.75 * (want[i] + want[k]);
          tmp.subVectors(sp.p, out[k].p);
          const dist = tmp.length();
          if (dist >= R || dist < 1e-6) return;
          m.addScaledVector(tmp, ((R - dist) / dist) * 0.22);
        });
        m.addScaledVector(sp.n, -m.dot(sp.n));
        const lim = want[i] * 0.3;
        if (m.length() > lim) m.setLength(lim);
      }
      for (let i = 0; i < out.length; i++) out[i].p.add(move[i]);
    }
    // Local gap: mean distance to the 3 nearest neighbours, so round things can be sized to touch.
    const d: number[] = [];
    for (let i = 0; i < out.length; i++) {
      const sp = out[i];
      d.length = 0;
      around(home[i], sp.gap * 2.2, (k) => {
        if (k !== i) d.push(out[k].p.distanceTo(sp.p));
      });
      d.sort((a, b) => a - b);
      if (d.length >= 3) sp.gap = Math.min((d[0] + d[1] + d[2]) / 3, sp.gap * 2);
      if (d.length) sp.nearest = Math.min(d[0], sp.gap * 2);
    }
    return out;
  }

  /**
   * The understory: once the coat is sown, small rigid grains fill the skin it leaves bare
   * between its roots (the film's coats are layered — a carpet of papillae or beads under the
   * main elements — so the body almost never shows). Crossing elements are pruned first, so the
   * holes they leave are filled too. Each grain is as large as its free space allows: clear of
   * every element's capsule at rest (with the room it sways in) and of every rigid sphere, and at
   * most 0.6 of that sphere's size, so fitRigid never shrinks a main bead for it.
   * `spacing`: between grains; `color(p, n)` their colour; `where` limits them to part of the body;
   * `fine: false` skips the second pass of half-size grains (they shimmer where they are sub-pixel);
   * `avoid`: more spheres to keep clear of.
   * Returns how many were added.
   */
  understory(geo: THREE.BufferGeometry, spacing: number, opts: { color: (p: THREE.Vector3, n: THREE.Vector3) => THREE.Color; tip?: (base: THREE.Color) => THREE.Color; where?: (p: THREE.Vector3, n: THREE.Vector3) => boolean; size?: number; maxCount?: number; fine?: boolean; avoid?: { c: THREE.Vector3; r: number }[] }): number {
    if (!understorySettings.on) return 0;
    spacing *= understorySettings.scale;
    pruneFlexible(this.batches);
    this.pruned = true;
    // Obstacles: capsules (the coat's stems) and spheres (rigid beads; grains placed here).
    type Ob = { cap: true; root: THREE.Vector3; rest: THREE.Vector3; e: Parameters<typeof capsuleRadius>[0]; lean: number } | { cap: false; c: THREE.Vector3; r: number; grain: boolean };
    const obs: Ob[] = [];
    // Hash of the obstacles by the cells their bounding boxes cover (cell ~ a few grains).
    const cell = Math.max(spacing * 4, 1e-3);
    const grid = new Map<number, number[]>();
    const key = (x: number, y: number, z: number) => ((x + 32768) * 65536 + (y + 32768)) * 65536 + (z + 32768);
    const lo = new THREE.Vector3(), hi = new THREE.Vector3(), tip = new THREE.Vector3();
    const put = (o: Ob) => {
      obs.push(o);
      if (o.cap) {
        const pad = Math.max(o.e.shaft, o.e.head) + o.lean * o.rest.length();
        tip.addVectors(o.root, o.rest);
        lo.copy(o.root).min(tip).subScalar(pad);
        hi.copy(o.root).max(tip).addScalar(pad);
      } else (lo.copy(o.c).subScalar(o.r), hi.copy(o.c).addScalar(o.r));
      for (let x = Math.floor(lo.x / cell); x <= Math.floor(hi.x / cell); x++)
        for (let y = Math.floor(lo.y / cell); y <= Math.floor(hi.y / cell); y++)
          for (let z = Math.floor(lo.z / cell); z <= Math.floor(hi.z / cell); z++) {
            const k = key(x, y, z);
            const l = grid.get(k);
            if (l) l.push(obs.length - 1);
            else grid.set(k, [obs.length - 1]);
          }
    };
    for (const [kind, batch] of this.batches) {
      // (Room for a stem to lean: the coat settles with stems leaning by up to ~40 % of their
      // length where it is crowded, then sways — far more than SWAY_ROOM, for rigid beads up the stem.)
      for (const e of batch.elements) put({ cap: true, root: e.root, rest: e.rest, e, lean: LEAN });
      const def = RIGID[kind];
      if (def) for (const r of batch.rigid) put({ cap: false, c: r.root.clone().addScaledVector(r.axis, def.centre * r.height), r: def.radius * r.width, grain: false });
    }
    // (Spheres standing for what is neither simulated nor rigid: the scales of the hybrids.)
    for (const a of opts.avoid ?? []) put({ cap: false, c: a.c, r: a.r, grain: true });
    const size = opts.size ?? 1;
    const centre = new THREE.Vector3(), seg = new THREE.Vector3(), rel = new THREE.Vector3();
    let added = 0, r = 0;
    const test = (id: number) => {
      const o = obs[id];
      if (o.cap) {
        const L2 = o.rest.lengthSq();
        rel.subVectors(centre, o.root);
        const t = THREE.MathUtils.clamp(rel.dot(o.rest) / L2, 0, 1);
        seg.copy(o.root).addScaledVector(o.rest, t);
        r = Math.min(r, centre.distanceTo(seg) - capsuleRadius(o.e, t) - o.lean * t * Math.sqrt(L2));
      } else {
        const d = centre.distanceTo(o.c) - o.r;
        // (A main bead: at most 0.6 of it, so fitRigid never shrinks it for a grain.)
        if (d < o.r * 2) r = Math.min(r, d, o.grain ? d : o.r * 0.6);
      }
    };
    /** Free radius (at most `want`) of a ball at height h over p; sets and returns r. */
    const free = (p: THREE.Vector3, n: THREE.Vector3, want: number, h: number) => {
      centre.copy(p).addScaledVector(n, h);
      r = want;
      // (Every cell the ball could reach into: an obstacle's box may stop just short of the ball's own cell.)
      for (let x = Math.floor((centre.x - want) / cell); x <= Math.floor((centre.x + want) / cell); x++)
        for (let y = Math.floor((centre.y - want) / cell); y <= Math.floor((centre.y + want) / cell); y++)
          for (let z = Math.floor((centre.z - want) / cell); z <= Math.floor((centre.z + want) / cell); z++) grid.get(key(x, y, z))?.forEach(test);
      return r;
    };
    // Two passes: grains at the given spacing, then grains half that size in the holes left
    // between them and the coat — a graded packing like the film's, not one even size.
    for (const pass of opts.fine === false ? [1] : [1, 0.5]) {
      const sp = spacing * pass;
      // Blocked candidates are turned down while sowing: the scatter then spreads its points over
      // the free skin only, instead of the whole surface (most of which is under the coat).
      const pts = this.scatter(geo, (p, n) => ((!opts.where || opts.where(p, n)) && free(p, n, sp * 0.6 * size, sp * 0.12 * size) >= sp * 0.27 * size ? sp : -1), sp, opts.maxCount ?? 30000, 4);
      for (const { p, n, gap } of pts) {
        const base = opts.color(p, n);
        const tipC = opts.tip ? opts.tip(base) : base.clone().multiplyScalar(1.12);
        const want = gap * 0.62 * size * (pass === 1 ? this.rng.range(0.85, 1.2) : 1);
        // A grain is sunk to a dome: its centre about a tenth of its size above the skin.
        free(p, n, want, want * 0.2);
        if (r < want * 0.45) continue;
        // (Kept a little under its free space: fitRigid shares what is left with the other grains.)
        const d = 2 * r * 0.95;
        this.addUniform('grain', p.clone().addScaledVector(n, -d * 0.24), jitterDir(n, 0.15, this.rng), anyPerpendicular(n, this.rng), d, base, tipC, 0.85);
        added++;
        // Later grains keep clear of this one (at the size fitRigid will leave it: half the gap).
        if (pass === 1) put({ cap: false, c: p.clone().addScaledVector(n, d * 0.08), r: Math.min(d / 2, gap / 2), grain: true });
      }
    }
    return added;
  }

  /**
   * Declares a centre line of the body (a tube's axis, a chain of lobes, a bell's axis), in the
   * direction the contraction wave runs; `amp` weights how much each part of it draws in.
   */
  addSpine(points: THREE.Vector3[], amp: number | ((t: number) => number) = 1) {
    this.spine.push({ points: points.map((p) => p.clone()), amp: typeof amp === 'number' ? () => amp : amp });
    if (!this.spineSource) this.spineSource = points[0].clone();
  }

  pushBody(geo: THREE.BufferGeometry) {
    // (Every part of the body carries the frills' attributes, nil where there is none: parts are
    // merged, and the shader reads them.)
    for (const name of ['aFrill', 'aFrill2', 'aFrill3', 'aFrill4']) if (!geo.getAttribute(name)) geo.setAttribute(name, new THREE.BufferAttribute(new Float32Array(geo.getAttribute('position').count * 4), 4));
    // (Same for the sky occlusion of a revolved part, aOcc: nil elsewhere.)
    if (!geo.getAttribute('aOcc')) geo.setAttribute('aOcc', new THREE.BufferAttribute(new Float32Array(geo.getAttribute('position').count), 1));
    this.body.push(geo);
  }

  /** Small per-element variation of a colour, like natural pigment. */
  vary(c: THREE.Color, amount = 0.05): THREE.Color {
    const out = c.clone();
    const hsl = { h: 0, s: 0, l: 0 };
    out.getHSL(hsl);
    out.setHSL(hsl.h + this.rng.gauss() * amount * 0.15, THREE.MathUtils.clamp(hsl.s + this.rng.gauss() * amount, 0, 1), THREE.MathUtils.clamp(hsl.l + this.rng.gauss() * amount * 0.6, 0, 1));
    return out;
  }
}

function surfaceArea(geo: THREE.BufferGeometry): number {
  const pos = geo.getAttribute('position');
  const index = geo.getIndex();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let area = 0;
  const count = index ? index.count : pos.count;
  for (let i = 0; i < count; i += 3) {
    const ia = index ? index.getX(i) : i, ib = index ? index.getX(i + 1) : i + 1, ic = index ? index.getX(i + 2) : i + 2;
    a.fromBufferAttribute(pos, ia);
    b.fromBufferAttribute(pos, ib);
    c.fromBufferAttribute(pos, ic);
    area += b.sub(a).cross(c.sub(a)).length() * 0.5;
  }
  return area;
}

export const lerpColor = (a: THREE.Color, b: THREE.Color, t: number) => a.clone().lerp(b, THREE.MathUtils.clamp(t, 0, 1));

export function tubeAlong(b: Builder, pts: THREE.Vector3[], radius: (t: number) => number, color: THREE.Color, lump: number) {
  b.addSpine(pts);
  b.pushBody(
    buildTube(pts, pts.map((_, i) => radius(i / (pts.length - 1))), {
      radial: 48,
      // The body is mostly hidden under the coat: what shows between elements reads as shadow.
      color: (_t, out) => out.copy(color).multiplyScalar(0.45),
      thin: () => 0.03,
      capStart: true,
      capEnd: true,
      bump: b.lumps(1.1, lump),
    }),
  );
}
