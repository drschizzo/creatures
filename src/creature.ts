import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { SimplexNoise } from 'three/addons/math/SimplexNoise.js';
import { MeshSurfaceSampler } from 'three/addons/math/MeshSurfaceSampler.js';
import { createRng, type Rng } from './rng';
import { getPalette, PALETTE_NAMES, type Palette } from './palettes';
import { buildBlob, buildColumn, buildTube } from './geometry';
import { makeFlesh, type FleshSet } from './flesh';
import { bead, bristle, club, coin, straw, trumpet, type Primitive } from './primitives';
import { CoatPhysics, type PhysicsElement, type StaticSphere } from './physics';
import { bakeLighting, type BakeItem } from './bake';

/**
 * A creature is a hidden body coated with thousands of identical, tightly packed elements
 * (straws, trumpets, clubs, beads, bristles, coins), placed by Poisson-disk sampling of the body
 * surface. Colour comes from smooth fields (zones, waving bands) plus a base→tip gradient per
 * element, which is what gives the reference film its organised, "grown" look.
 */
export const ARCHETYPES = ['crest', 'straws', 'helix', 'pompom', 'dendrite'] as const;
export type Archetype = (typeof ARCHETYPES)[number];

export interface CreatureParams {
  seed: number;
  archetype: Archetype | 'auto';
  palette: string; // name or 'auto'
  density: number; // 0.5 .. 1.6, elements per area
  elementSize: number; // 0.6 .. 1.6, length of the elements
  lumpiness: number; // 0 .. 2, relief of the body
}

export const DEFAULT_PARAMS: CreatureParams = {
  seed: 1,
  archetype: 'auto',
  palette: 'auto',
  density: 1,
  elementSize: 1,
  lumpiness: 1,
};

const PREFERRED_PALETTES: Record<Archetype, string[]> = {
  crest: ['lavande', 'lavande', 'peche'],
  straws: ['orange', 'orange', 'peche', 'cobalt'],
  helix: ['pastel', 'pastel', 'lavande'],
  pompom: ['cobalt', 'cobalt', 'peche'],
  dendrite: ['corail', 'corail', 'pastel'],
};

export interface Creature {
  group: THREE.Group;
  physics: CoatPhysics;
  archetype: Archetype;
  paletteName: string;
  palette: Palette;
  /** The body mesh alone, cheap to raycast for autofocus. */
  body: THREE.Mesh;
  /** Elements per kind as placed by the builder and as kept after pruning / fitting (debugging). */
  counts: Record<string, { placed: number; kept: number }>;
  /** Typical coat thickness in world units, to put the focus on the visible surface. */
  coatDepth: number;
  anchor: THREE.Vector3;
  reach: number;
  size: number;
  dispose(): void;
}

// ----- primitives and their materials ---------------------------------------------------

type Kind = 'straw' | 'pearl' | 'trumpet' | 'clubLong' | 'clubShort' | 'bead' | 'coin' | 'bristle';

const PRIMS: Record<Kind, () => Primitive> = {
  straw: () => straw(0.2, 0.6, 14, 0.22),
  // Milky glass beads, the crest's "pearls".
  pearl: () => bead(12, 8),
  trumpet: () => trumpet(),
  clubLong: () => club(6.5, 0.12),
  clubShort: () => club(2.6, 0.16),
  bead: () => bead(),
  coin: () => coin(),
  bristle: () => bristle(),
};

const MATERIALS: Record<Kind | 'body', FleshSet> = {
  // Soft silicone look of the reference: broad, low highlights, almost no sheen (sheen washes the
  // colours out), and roots sunk in shadow between packed elements.
  body: makeFlesh({ instanced: false, roughness: 0.6, clearcoat: 0.1, sheen: 0.05 }),
  straw: makeFlesh({ instanced: true, roughness: 0.5, clearcoat: 0.22, clearcoatRoughness: 0.3, sheen: 0.08, sway: 0.5, baseOcclusion: 0.3, gradRange: [0.15, 1] }),
  pearl: makeFlesh({ instanced: true, roughness: 0.22, clearcoat: 0.9, clearcoatRoughness: 0.08, sheen: 0.05, sway: 0, baseOcclusion: 0.5, gradRange: [0, 1], glow: 2.2, bubble: true }),
  trumpet: makeFlesh({ instanced: true, roughness: 0.55, clearcoat: 0.15, clearcoatRoughness: 0.4, sheen: 0.12, sway: 1, baseOcclusion: 0.8, gradRange: [0.45, 0.9], glow: 5 }),
  clubLong: makeFlesh({ instanced: true, roughness: 0.38, clearcoat: 0.45, clearcoatRoughness: 0.18, sheen: 0.1, sway: 1, height: 6.5, baseOcclusion: 0.2, gradRange: [0.45, 0.95] }),
  clubShort: makeFlesh({ instanced: true, roughness: 0.38, clearcoat: 0.45, clearcoatRoughness: 0.18, sheen: 0.1, sway: 0.7, height: 2.6, baseOcclusion: 0.5, gradRange: [0.4, 0.95] }),
  bead: makeFlesh({ instanced: true, roughness: 0.3, clearcoat: 0.8, clearcoatRoughness: 0.12, sheen: 0.05, sway: 0, baseOcclusion: 0.3, gradRange: [0, 1] }),
  coin: makeFlesh({ instanced: true, roughness: 0.25, clearcoat: 0.7, clearcoatRoughness: 0.1, sheen: 0, sway: 0, baseOcclusion: 1, gradRange: [0.2, 1] }),
  bristle: makeFlesh({ instanced: true, roughness: 0.55, clearcoat: 0.12, clearcoatRoughness: 0.4, sheen: 0.1, glow: 1.5, sway: 1, baseOcclusion: 0.15, gradRange: [0.25, 1] }),
};

export const allFleshMaterials = Object.values(MATERIALS);

/**
 * Flexible kinds are simulated. height: geometry height in instance-scale units. Collision
 * capsule radii in widths, matching the drawn profiles of primitives.ts: shaft radius, head
 * radius, and the stretch of the length (0..1) over which the head swells.
 */
interface Shape { height: number; shaft: number; head: number; headStart: number; headEnd: number }
const clubShape = (h: number): Shape => ({ height: h, shaft: 0.15, head: 0.5, headStart: 1 - 1 / h, headEnd: 1 - 0.5 / h });
const DYNAMIC: Partial<Record<Kind, Shape>> = {
  straw: { height: 1, shaft: 0.5, head: 0.5, headStart: 0, headEnd: 1 },
  // The shaft is drawn 0.15 wide at the root and 0.25 at the neck; stems stand at least half a
  // width apart, so a 0.19 capsule keeps the drawn shapes clear of each other.
  trumpet: { height: 1, shaft: 0.14, head: 0.4, headStart: 0.62, headEnd: 0.98 },
  clubLong: clubShape(6.5),
  clubShort: clubShape(2.6),
  bristle: { height: 1, shaft: 0.5, head: 0.45, headStart: 0, headEnd: 1 },
};

/** Closest points between segments p1 + s·d1 and p2 + u·d2 (Ericson 5.1.9); parallel → tips. */
function closestSegSeg(p1: THREE.Vector3, d1: THREE.Vector3, p2: THREE.Vector3, d2: THREE.Vector3): [number, number] {
  const r = _seg.subVectors(p1, p2);
  const A = d1.dot(d1), E = d2.dot(d2), F = d2.dot(r), C = d1.dot(r), B = d1.dot(d2);
  const den = A * E - B * B;
  let s = den > 1e-9 * A * E ? THREE.MathUtils.clamp((B * F - C * E) / den, 0, 1) : 1;
  let u = (B * s + F) / E;
  if (u < 0) {
    u = 0;
    s = THREE.MathUtils.clamp(-C / A, 0, 1);
  } else if (u > 1) {
    u = 1;
    s = THREE.MathUtils.clamp((B - C) / A, 0, 1);
  }
  return [s, u];
}
const _seg = new THREE.Vector3();

/** Keeps only the listed instances of a batch, re-indexing its flexible elements. */
function keepInstances(batch: Batch, keep: (i: number) => boolean) {
  const idx = batch.matrices.map((_, i) => i).filter(keep);
  if (idx.length === batch.matrices.length) return;
  const remap = new Map(idx.map((old, i) => [old, i]));
  batch.matrices = idx.map((i) => batch.matrices[i]);
  batch.base = idx.flatMap((i) => batch.base.slice(i * 3, i * 3 + 3));
  batch.tip = idx.flatMap((i) => batch.tip.slice(i * 3, i * 3 + 3));
  batch.thin = idx.map((i) => batch.thin[i]);
  batch.bend = idx.map((i) => batch.bend[i]);
  batch.elements = batch.elements.filter((e) => remap.has(e.index)).map((e) => ({ ...e, index: remap.get(e.index)! }));
  batch.rigid = batch.rigid.filter((r) => remap.has(r.index)).map((r) => ({ ...r, index: remap.get(r.index)! }));
}

/**
 * Flexible elements whose capsules already cross near the root at rest can never be separated
 * by the simulation (roots are fixed): typically elements of two facing surfaces. The second
 * of each such pair is removed, as are those running through a dominant rigid element (coins).
 */
function pruneFlexible(batches: Map<Kind, Batch>) {
  type C = { batch: Batch; e: Omit<PhysicsElement, 'batch'>; mid: THREE.Vector3; dead: boolean };
  const caps: C[] = [];
  let reach = 0;
  for (const batch of batches.values())
    for (const e of batch.elements) {
      caps.push({ batch, e, mid: e.root.clone().addScaledVector(e.rest, 0.5), dead: false });
      reach = Math.max(reach, e.rest.length() / 2 + Math.max(e.shaft, e.head));
    }
  if (!caps.length) return;
  const cell = Math.max(reach, 1e-3);
  const grid = new Map<string, C[]>();
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  for (const c of caps) {
    const k = key(Math.floor(c.mid.x / cell), Math.floor(c.mid.y / cell), Math.floor(c.mid.z / cell));
    const l = grid.get(k);
    if (l) l.push(c);
    else grid.set(k, [c]);
  }
  const visit = (p: THREE.Vector3, r: number, f: (c: C) => void) => {
    const n = Math.ceil(r / cell);
    const cx = Math.floor(p.x / cell), cy = Math.floor(p.y / cell), cz = Math.floor(p.z / cell);
    for (let dx = -n; dx <= n; dx++)
      for (let dy = -n; dy <= n; dy++)
        for (let dz = -n; dz <= n; dz++) grid.get(key(cx + dx, cy + dy, cz + dz))?.forEach(f);
  };
  const P = new THREE.Vector3(), Q = new THREE.Vector3();
  // Dominant rigid spheres first: they win over anything flexible.
  for (const [kind, batch] of batches) {
    const def = RIGID[kind];
    if (!def?.dominant) continue;
    for (const r of batch.rigid) {
      const centre = r.root.clone().addScaledVector(r.axis, def.centre * r.height);
      const R = def.radius * r.width;
      visit(centre, reach + R, (c) => {
        if (c.dead) return;
        const L2 = c.e.rest.lengthSq();
        const t = THREE.MathUtils.clamp(_seg.subVectors(centre, c.e.root).dot(c.e.rest) / L2, 0, 1);
        P.copy(c.e.root).addScaledVector(c.e.rest, t);
        if (P.distanceTo(centre) < R + capsuleRadius(c.e, t)) c.dead = true;
      });
    }
  }
  for (const a of caps) {
    if (a.dead) continue;
    visit(a.mid, 2 * reach, (b) => {
      if (b === a || b.dead || a.dead) return;
      const [s, u] = closestSegSeg(a.e.root, a.e.rest, b.e.root, b.e.rest);
      P.copy(a.e.root).addScaledVector(a.e.rest, s);
      Q.copy(b.e.root).addScaledVector(b.e.rest, u);
      const gap = P.distanceTo(Q) - capsuleRadius(a.e, s) - capsuleRadius(b.e, u);
      // Crossing (or nearly touching) low down: leaning cannot separate them, and the slightest
      // sway would make them cross. Crossing near the tips: the physics fans them out.
      // A tip resting near another's root (across a crevice) sways into it: keep a wider berth.
      // A small element standing by the root of a big one of another kind has nowhere to go when it
      // is pushed that way (the root does not move): same wider berth.
      const margin = (Math.max(s, u) > 0.6 ? 1.4 : a.batch !== b.batch ? 1.6 : 0.06) * (capsuleRadius(a.e, s) + capsuleRadius(b.e, u));
      if (gap < margin && Math.min(s, u) < 0.3) {
        // Remove the smaller of the two: a tiny tube gives way to a big stem.
        if (b.e.head * Math.hypot(b.e.rest.x, b.e.rest.y, b.e.rest.z) <= a.e.head * Math.hypot(a.e.rest.x, a.e.rest.y, a.e.rest.z)) b.dead = true;
        else a.dead = true;
      }
    });
  }
  const dead = new Map<Batch, Set<number>>();
  for (const c of caps) if (c.dead) {
    let set = dead.get(c.batch);
    if (!set) dead.set(c.batch, (set = new Set()));
    set.add(c.e.index);
  }
  for (const [batch, set] of dead) keepInstances(batch, (i) => !set.has(i));
}

function capsuleRadius(e: Omit<PhysicsElement, 'batch'>, t: number): number {
  const k = THREE.MathUtils.clamp((t - e.headStart) / Math.max(1e-3, e.headEnd - e.headStart), 0, 1);
  return e.shaft + (e.head - e.shaft) * k * k * (3 - 2 * k);
}

/**
 * No rigid element may overlap another or a flexible element at rest: each sphere shrinks to
 * fit its free space (half the distance to another sphere, the distance to a capsule's surface),
 * and is removed if too little is left. Returns the spheres for the physics.
 */
function fitRigid(batches: Map<Kind, Batch>): StaticSphere[] {
  type R = { kind: Kind; batch: Batch; k: number; centre: THREE.Vector3; radius: number; scale: number };
  const rigid: R[] = [];
  const caps: Omit<PhysicsElement, 'batch'>[] = [];
  for (const [kind, batch] of batches) {
    caps.push(...batch.elements);
    const def = RIGID[kind];
    if (!def) continue;
    batch.rigid.forEach((r, k) => {
      rigid.push({ kind, batch, k, centre: r.root.clone().addScaledVector(r.axis, def.centre * r.height), radius: def.radius * r.width, scale: 1 });
    });
  }
  if (!rigid.length) return [];
  let maxR = 0, maxCap = 0;
  for (const r of rigid) maxR = Math.max(maxR, r.radius);
  for (const c of caps) maxCap = Math.max(maxCap, c.rest.length() + 2 * Math.max(c.shaft, c.head));
  const cell = Math.max(2 * maxR, 1e-3);
  const grid = new Map<string, R[]>();
  for (const r of rigid) {
    const key = `${Math.floor(r.centre.x / cell)},${Math.floor(r.centre.y / cell)},${Math.floor(r.centre.z / cell)}`;
    const l = grid.get(key);
    if (l) l.push(r);
    else grid.set(key, [r]);
  }
  const near = (p: THREE.Vector3, reach: number, visit: (r: R) => void) => {
    const n = Math.ceil(reach / cell);
    const cx = Math.floor(p.x / cell), cy = Math.floor(p.y / cell), cz = Math.floor(p.z / cell);
    for (let dx = -n; dx <= n; dx++)
      for (let dy = -n; dy <= n; dy++)
        for (let dz = -n; dz <= n; dz++) {
          const l = grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (l) l.forEach(visit);
        }
  };
  // Sphere ↔ sphere: each gets at most half the gap between centres.
  for (const r of rigid) {
    near(r.centre, 2 * maxR, (o) => {
      if (o === r) return;
      const half = r.centre.distanceTo(o.centre) / 2;
      if (half < r.radius * r.scale) r.scale = half / r.radius;
    });
  }
  // Sphere ↔ capsule at rest.
  const seg = new THREE.Vector3();
  const rel = new THREE.Vector3();
  for (const c of caps) {
    const mid = c.root.clone().addScaledVector(c.rest, 0.5);
    const L2 = c.rest.lengthSq();
    near(mid, maxCap / 2 + maxR, (r) => {
      rel.subVectors(r.centre, c.root);
      const t = THREE.MathUtils.clamp(rel.dot(c.rest) / L2, 0, 1);
      seg.copy(c.root).addScaledVector(c.rest, t);
      if (RIGID[r.kind]!.dominant) return;
      const free = r.centre.distanceTo(seg) - capsuleRadius(c, t);
      if (free < r.radius * r.scale) r.scale = Math.max(0, free) / r.radius;
    });
  }
  // Apply: shrink in place (about the root), drop what became too small to read.
  const out: StaticSphere[] = [];
  const keep = new Map<Batch, Set<number>>();
  const sc = new THREE.Vector3();
  for (const r of rigid) {
    const rec = r.batch.rigid[r.k];
    if (r.scale < 0.45) continue;
    let set = keep.get(r.batch);
    if (!set) keep.set(r.batch, (set = new Set()));
    set.add(rec.index);
    const f = Math.min(1, r.scale * 0.985);
    r.batch.matrices[rec.index].scale(sc.setScalar(f));
    const def = RIGID[r.kind]!;
    out.push({ root: rec.root.clone(), offset: rec.axis.clone().multiplyScalar(def.centre * rec.height * f), radius: def.radius * rec.width * f });
  }
  for (const [kind, batch] of batches) {
    if (!RIGID[kind]) continue;
    const set = keep.get(batch) ?? new Set<number>();
    keepInstances(batch, (i) => set.has(i));
    batch.rigid = [];
    if (!batch.matrices.length) batches.delete(kind);
  }
  return out;
}

/** Rigid kinds as spheres: centre along the instance axis (in heights) and radius (in widths). */
const RIGID: Partial<Record<Kind, { centre: number; radius: number; dominant?: boolean }>> = {
  bead: { centre: 0.32, radius: 0.5 },
  pearl: { centre: 0.32, radius: 0.5 },
  coin: { centre: 0, radius: 0.47, dominant: true },
};

interface Batch {
  elements: Omit<PhysicsElement, 'batch'>[];
  /** Rigid instances: index, root, axis, width, height. */
  rigid: { index: number; root: THREE.Vector3; axis: THREE.Vector3; width: number; height: number }[];
  matrices: THREE.Matrix4[];
  base: number[];
  tip: number[];
  thin: number[];
  bend: number[];
}

const _m = new THREE.Matrix4();
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

function anyPerpendicular(d: THREE.Vector3, rng: Rng): THREE.Vector3 {
  const r = new THREE.Vector3(rng.gauss(), rng.gauss(), rng.gauss());
  r.addScaledVector(d, -r.dot(d));
  if (r.lengthSq() < 1e-8) r.set(1, 0, 0).addScaledVector(d, -d.x);
  return r.normalize();
}

/** Tilts a direction by up to `amount` radians in a random direction. */
function jitterDir(d: THREE.Vector3, amount: number, rng: Rng): THREE.Vector3 {
  return d.clone().addScaledVector(anyPerpendicular(d, rng), Math.tan(rng() * amount)).normalize();
}

/** gap: typical distance to the nearest neighbours once the scatter is done. */
interface SurfacePoint { p: THREE.Vector3; n: THREE.Vector3; gap: number; nearest: number }

class Builder {
  readonly rng: Rng;
  readonly noise: SimplexNoise;
  readonly pal: Palette;
  readonly p: CreatureParams;
  readonly body: THREE.BufferGeometry[] = [];
  readonly batches = new Map<Kind, Batch>();
  anchor = new THREE.Vector3();
  coatDepth = 0.3;

  constructor(p: CreatureParams, pal: Palette, rng: Rng) {
    this.p = p;
    this.pal = pal;
    this.rng = rng;
    this.noise = new SimplexNoise({ random: rng });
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

  add(kind: Kind, pos: THREE.Vector3, dir: THREE.Vector3, xHint: THREE.Vector3, width: number, length: number, base: THREE.Color, tip: THREE.Color, thin = 0.8, bend = 0, motion?: { swing: THREE.Vector3; phase: number; current: number }) {
    let b = this.batches.get(kind);
    if (!b) {
      b = { elements: [], rigid: [], matrices: [], base: [], tip: [], thin: [], bend: [] };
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
      });
    } else {
      b.rigid.push({ index: b.matrices.length, root: pos.clone(), axis: _y.clone(), width, height: length });
    }
    _m.makeBasis(_x.multiplyScalar(width), _y.multiplyScalar(length), _z.multiplyScalar(width));
    _m.setPosition(pos);
    b.matrices.push(_m.clone());
    b.base.push(base.r, base.g, base.b);
    b.tip.push(tip.r, tip.g, tip.b);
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
  scatter(geo: THREE.BufferGeometry, spacing: (p: THREE.Vector3, n: THREE.Vector3) => number, minSpacing: number, maxCount = 40000): SurfacePoint[] {
    const sampler = new MeshSurfaceSampler(new THREE.Mesh(geo));
    // setRandomGenerator exists at runtime but is missing from @types/three.
    (sampler as unknown as { setRandomGenerator(f: () => number): void }).setRandomGenerator(this.rng);
    sampler.build();
    const area = surfaceArea(geo);
    const candidates = Math.min(maxCount * 14, Math.round((area / (minSpacing * minSpacing)) * 12));
    const cell = minSpacing;
    const grid = new Map<string, SurfacePoint[]>();
    const keyOf = (x: number, y: number, z: number) => `${x},${y},${z}`;
    const out: SurfacePoint[] = [];
    const p = new THREE.Vector3();
    const n = new THREE.Vector3();
    for (let i = 0; i < candidates && out.length < maxCount; i++) {
      sampler.sample(p, n);
      const s = spacing(p, n);
      if (s <= 0) continue;
      const cx = Math.floor(p.x / cell), cy = Math.floor(p.y / cell), cz = Math.floor(p.z / cell);
      const r = Math.ceil(s / cell);
      let ok = true;
      for (let dx = -r; dx <= r && ok; dx++)
        for (let dy = -r; dy <= r && ok; dy++)
          for (let dz = -r; dz <= r && ok; dz++) {
            const list = grid.get(keyOf(cx + dx, cy + dy, cz + dz));
            if (!list) continue;
            for (const q of list) {
              if (q.p.distanceToSquared(p) < s * s) {
                ok = false;
                break;
              }
            }
          }
      if (!ok) continue;
      const sp: SurfacePoint = { p: p.clone(), n: n.clone().normalize(), gap: s, nearest: s };
      out.push(sp);
      const k = keyOf(cx, cy, cz);
      const list = grid.get(k);
      if (list) list.push(sp);
      else grid.set(k, [sp]);
    }
    // Relaxation: dart throwing leaves holes the size of an element; a few rounds of short-range
    // repulsion in the tangent plane even the packing out, like cells pressed against each other.
    const want = out.map((sp) => sp.gap);
    const index = new Map<SurfacePoint, number>(out.map((sp, i) => [sp, i]));
    const move = out.map(() => new THREE.Vector3());
    const tmp = new THREE.Vector3();
    for (let it = 0; it < 6; it++) {
      for (let i = 0; i < out.length; i++) {
        const sp = out[i];
        const m = move[i].set(0, 0, 0);
        const cx = Math.floor(sp.p.x / cell), cy = Math.floor(sp.p.y / cell), cz = Math.floor(sp.p.z / cell);
        const r = Math.ceil((want[i] * 1.8) / cell);
        for (let dx = -r; dx <= r; dx++)
          for (let dy = -r; dy <= r; dy++)
            for (let dz = -r; dz <= r; dz++) {
              const list = grid.get(keyOf(cx + dx, cy + dy, cz + dz));
              if (!list) continue;
              for (const q of list) {
                if (q === sp) continue;
                const R = 0.75 * (want[i] + want[index.get(q)!]);
                tmp.subVectors(sp.p, q.p);
                const dist = tmp.length();
                if (dist >= R || dist < 1e-6) continue;
                m.addScaledVector(tmp, ((R - dist) / dist) * 0.22);
              }
            }
        m.addScaledVector(sp.n, -m.dot(sp.n));
        const lim = want[i] * 0.3;
        if (m.length() > lim) m.setLength(lim);
      }
      for (let i = 0; i < out.length; i++) out[i].p.add(move[i]);
    }
    // Local gap: mean distance to the 3 nearest neighbours, so round things can be sized to touch.
    const d: number[] = [];
    for (const sp of out) {
      const cx = Math.floor(sp.p.x / cell), cy = Math.floor(sp.p.y / cell), cz = Math.floor(sp.p.z / cell);
      const r = Math.ceil((sp.gap * 2.2) / cell);
      d.length = 0;
      for (let dx = -r; dx <= r; dx++)
        for (let dy = -r; dy <= r; dy++)
          for (let dz = -r; dz <= r; dz++) {
            const list = grid.get(keyOf(cx + dx, cy + dy, cz + dz));
            if (list) for (const q of list) if (q !== sp) d.push(q.p.distanceTo(sp.p));
          }
      d.sort((a, b) => a - b);
      if (d.length >= 3) sp.gap = Math.min((d[0] + d[1] + d[2]) / 3, sp.gap * 2);
      if (d.length) sp.nearest = Math.min(d[0], sp.gap * 2);
    }
    return out;
  }

  pushBody(geo: THREE.BufferGeometry) {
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

const lerpColor = (a: THREE.Color, b: THREE.Color, t: number) => a.clone().lerp(b, THREE.MathUtils.clamp(t, 0, 1));

function tubeAlong(b: Builder, pts: THREE.Vector3[], radius: (t: number) => number, color: THREE.Color, lump: number) {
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

// ----- archetypes -----------------------------------------------------------------------

/**
 * Thick tube quilted with oblong cushions of milky pearls, laid like bricks. From under the edge
 * of every cushion a fan of conical stems lies along the body and curls up into ruffled purple
 * cups: long ones on one side, short ones on the other, so that between two cushions two rows of
 * cups face each other and mesh into a ruffled ridge — a purple net around white cells (opening
 * shot of the film). The rows lift and settle in a wave that travels along the tube, parting and
 * closing the ridges.
 */
function buildCrest(b: Builder) {
  const { rng, pal } = b;
  const L = 7;
  const R = 1.0;
  const NA = 220;
  const ph = rng() * 6.28, ph2 = rng() * 6.28;
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= NA; i++) {
    const x = (i / NA - 0.5) * L;
    pts.push(new THREE.Vector3(x, 0.3 * x + 0.2 * Math.sin(x * 0.45 + ph), -0.35 * x + 0.2 * Math.sin(x * 0.35 + ph2)));
  }
  const arc = [0];
  for (let i = 1; i < pts.length; i++) arc.push(arc[i - 1] + pts[i].distanceTo(pts[i - 1]));
  const total = arc[NA];
  // Own frames along the axis (fixed reference, the axis never gets near vertical), so an angle
  // around the tube means the same thing for the body mesh and for everything placed on it.
  const Ts: THREE.Vector3[] = [], Ns: THREE.Vector3[] = [], Bs: THREE.Vector3[] = [];
  for (let i = 0; i <= NA; i++) {
    const t = pts[Math.min(NA, i + 1)].clone().sub(pts[Math.max(0, i - 1)]).normalize();
    const n = UP.clone().addScaledVector(t, -UP.dot(t)).normalize();
    Ts.push(t);
    Ns.push(n);
    Bs.push(new THREE.Vector3().crossVectors(t, n));
  }
  /** Axis frame at arclength a (interpolated). */
  const P = new THREE.Vector3(), T = new THREE.Vector3(), N = new THREE.Vector3(), B = new THREE.Vector3();
  const frameAt = (a: number) => {
    const f = THREE.MathUtils.clamp((a / total) * NA, 0, NA - 1e-6);
    let i = Math.floor(f);
    // Arclength is almost uniform in the index; one correction step is plenty.
    while (i > 0 && arc[i] > a) i--;
    while (i < NA - 1 && arc[i + 1] < a) i++;
    const k = THREE.MathUtils.clamp((a - arc[i]) / (arc[i + 1] - arc[i]), 0, 1);
    P.lerpVectors(pts[i], pts[i + 1], k);
    T.lerpVectors(Ts[i], Ts[i + 1], k).normalize();
    N.lerpVectors(Ns[i], Ns[i + 1], k).normalize();
    B.crossVectors(T, N);
  };
  /** Arclength and angle around the tube of a point in space. */
  const q = new THREE.Vector3();
  const coords = (p: THREE.Vector3) => {
    let bi = 0, bd = Infinity;
    for (let i = 0; i <= NA; i += 2) {
      const d = pts[i].distanceToSquared(p);
      if (d < bd) (bd = d), (bi = i);
    }
    q.subVectors(p, pts[bi]);
    const a = THREE.MathUtils.clamp(arc[bi] + q.dot(Ts[bi]), 0, total);
    return { a, th: Math.atan2(q.dot(Bs[bi]), q.dot(Ns[bi])) };
  };

  // Cells: five cushions around, each ring of them shifted by 2/5 of a cell like courses of bricks.
  const AROUND = 5, SHEAR = 2;
  const D = rng.range(2.0, 2.15);
  const off = rng() * D;
  const dTh = (Math.PI * 2) / AROUND;
  const th0 = rng() * 6.28 + dTh / 2;
  const Au = D * 0.41, Av = 0.46;
  // Cushions are rounded rectangles (superellipses), so the bands between them keep an even width.
  const SQ = 3.4;
  const sq = (c: number) => Math.sign(c) * Math.pow(Math.abs(c), 2 / SQ);
  const END = 0.9;
  const cellAt = (a: number, th: number) => {
    const j = Math.round((th - th0) / dTh);
    const thj = th0 + j * dTh;
    const oj = off + (j * D * SHEAR) / AROUND;
    const k = Math.round((a - oj) / D);
    const ak = oj + k * D;
    const u = a - ak, v = R * (th - thj);
    const live = ak > END && ak < total - END;
    return { ak, thj, u, v, e: live ? Math.pow(Math.pow(Math.abs(u / Au), SQ) + Math.pow(Math.abs(v / Av), SQ), 1 / SQ) : 9, live };
  };
  const taper = (a: number) => Math.min(1, Math.sin((Math.PI * a) / total) * 6);
  const HUMP = 0.34;
  // Mounds: a cap of pearls on top (e < CAP), a skirt of stems down the flank, valleys between.
  const CAP = 0.68, FOOT = 1.3;
  // Puffy cushion: flat-topped, dropping steeply at its edge.
  const dome = (e: number) => (e >= FOOT ? 0 : e <= 0.3 ? 1 : 0.5 + 0.5 * Math.cos((Math.PI * (e - 0.3)) / (FOOT - 0.3)));
  const lump = b.lumps(1.1, 0.02);
  const swell = (p: THREE.Vector3) => {
    const c = coords(p);
    return HUMP * dome(cellAt(c.a, c.th).e) + lump(p);
  };
  const white = new THREE.Color(1, 1, 1);
  const bodyTone = lerpColor(pal.p2, white, 0.3).multiplyScalar(0.62);
  b.pushBody(
    buildTube(pts, pts.map((_, i) => R * taper(arc[i])), {
      radial: 112,
      color: (_t, out) => out.copy(bodyTone),
      thin: () => 0.2,
      capStart: true,
      capEnd: true,
      bump: swell,
    }),
  );
  const body = mergeGeometries(b.body);
  /** Point of the body surface at (arclength, angle), same construction as the mesh. */
  const dirTh = new THREE.Vector3(), p0 = new THREE.Vector3();
  const surface = (a: number, th: number, out: THREE.Vector3) => {
    frameAt(a);
    dirTh.copy(N).multiplyScalar(Math.cos(th)).addScaledVector(B, Math.sin(th));
    const r = R * taper(a);
    p0.copy(P).addScaledVector(dirTh, r);
    return out.copy(P).addScaledVector(dirTh, r * (1 + swell(p0)));
  };

  const size = b.p.elementSize;
  b.coatDepth = 0.3 * size;

  // --- fans of stems from under the edge of every cushion ---
  const s0 = new THREE.Vector3(), s1 = new THREE.Vector3(), s2 = new THREE.Vector3(), s3 = new THREE.Vector3();
  const nrm = new THREE.Vector3(), outDir = new THREE.Vector3(), dir = new THREE.Vector3(), swing = new THREE.Vector3();
  // Stems stand shoulder to shoulder at the root; the cups, twice as wide, shingle in two tiers.
  const pitch = 0.092 / Math.sqrt(b.p.density);
  const WAVELENGTH = D * 1.7;
  const M = 240;
  const cum = [0];
  for (let m = 1; m <= M; m++) {
    const f0 = ((m - 1) / M) * Math.PI * 2, f1 = (m / M) * Math.PI * 2;
    cum.push(cum[m - 1] + Math.hypot(Au * (sq(Math.cos(f1)) - sq(Math.cos(f0))), Av * (sq(Math.sin(f1)) - sq(Math.sin(f0)))));
  }
  // Roots stand shoulder to shoulder on the rim of the cap; the skirt fans out down the flank.
  const count = 2 * Math.round((cum[M] * CAP) / pitch / 2);
  for (let j = 0; j < AROUND; j++) {
    const thj = th0 + j * dTh;
    const oj = off + (j * D * SHEAR) / AROUND;
    for (let k = Math.ceil((END - oj) / D); oj + k * D < total - END; k++) {
      const ak = oj + k * D;
      if (ak <= END) continue;
      const start = rng();
      let m = 0;
      for (let i = 0; i < count; i++) {
        const want = (((i + start) / count) % 1) * cum[M];
        if (cum[m] > want) m = 0;
        while (m < M - 1 && cum[m + 1] < want) m++;
        const phi = ((m + (want - cum[m]) / (cum[m + 1] - cum[m])) / M) * Math.PI * 2;
        // Point of the unit contour (e = 1); the root is at CAP of the way, the cup at FOOT.
        const u = Au * sq(Math.cos(phi)), v = Av * sq(Math.sin(phi));
        const tier = i % 2;
        // One ring of roots; the stems widen as the fan opens (see trumpet()), so they stay in
        // contact like pleats all the way down. Every other one stops short and rides higher.
        const from = CAP;
        const reach = (tier ? 0.9 : 1.0) * FOOT * rng.range(0.97, 1.03);
        surface(ak + u * from, thj + (v * from) / R, s0);
        surface(ak + u * reach, thj + (v * reach) / R, s1);
        outDir.subVectors(s1, s0);
        const len = outDir.length();
        outDir.multiplyScalar(1 / len);
        const mid = (from + reach) / 2;
        frameAt(ak + u * mid);
        dirTh.copy(N).multiplyScalar(Math.cos(thj + (v * mid) / R)).addScaledVector(B, Math.sin(thj + (v * mid) / R));
        nrm.copy(dirTh).addScaledVector(outDir, -dirTh.dot(outDir)).normalize();
        // The chord from the rim of the cap to the valley skims the flank; the second tier rides
        // above the first so its cups clear their shafts.
        const el = 0.16 + (tier ? 0.22 : 0);
        dir.copy(outDir).multiplyScalar(Math.cos(el)).addScaledVector(nrm, Math.sin(el));
        const w = 0.25 * (tier ? 0.94 : 1) * rng.range(0.96, 1.04) * size;
        const base = b.vary(lerpColor(pal.p2, white, 0.55), 0.012);
        const tip = b.vary(lerpColor(pal.p3, pal.p4, rng.range(0, 0.3)), 0.03);
        // The choreography lifts the stem about its root, away from the body.
        swing.copy(nrm).multiplyScalar(Math.cos(el)).addScaledVector(outDir, -Math.sin(el)).multiplyScalar(len * 0.36);
        const ridge = coords(s3.copy(s0).addScaledVector(outDir, len));
        const phase = (ridge.a / WAVELENGTH) * Math.PI * 2 + 2 * ridge.th;
        b.add('trumpet', s0.clone().addScaledVector(nrm, 0.02), jitterDir(dir, 0.012, rng), outDir, w, len * size, base, tip, 1, 0, { swing, phase, current: 0.2 });
      }
    }
  }

  // --- short white stems wherever the body would still show: between the facing rows of cups,
  // under the fans, at the corners where three cushions meet ---
  const fs = 0.058 / Math.sqrt(b.p.density);
  const filler = b.scatter(body, (p) => {
    const c = coords(p);
    if (c.a < END * 0.6 || c.a > total - END * 0.6) return 0;
    // Only where no cup hangs: a cup lowered onto a bristle would show it through its floor.
    return cellAt(c.a, c.th).e < FOOT + 0.16 ? 0 : fs;
  }, fs);
  for (const { p, n, gap } of filler) {
    const tone = b.vary(lerpColor(pal.p2, white, 0.35), 0.012);
    const len = rng.range(0.07, 0.12) * size;
    b.add('bristle', p.clone().addScaledVector(n, -0.01), jitterDir(n, 0.18, rng), anyPerpendicular(n, rng), Math.min(gap, fs * 1.2) * 0.86, len, tone.clone().multiplyScalar(0.8), tone.clone().lerp(white, 0.5), 1, 0, { swing: new THREE.Vector3(), phase: 0, current: 0.5 });
  }

  // --- pearls: glassy beads heaped on the cushions ---
  const sp = 0.036 / Math.sqrt(b.p.density);
  const grain = (p: THREE.Vector3) => 0.5 + 0.5 * b.fbm(p, 3.1, 9);
  const found = b.scatter(body, (p) => {
    const c = coords(p);
    const cell = cellAt(c.a, c.th);
    if (cell.e > CAP + 0.04) return 0;
    return sp * (0.78 + 0.75 * grain(p));
  }, sp * 0.78);
  const tan = new THREE.Vector3();
  for (const { p, n, gap } of found) {
    const tone = b.vary(lerpColor(lerpColor(pal.p1, white, 0.4), pal.p2, 0.15 * grain(p)), 0.01);
    const w = gap * rng.range(1.22, 1.34);
    b.addUniform('pearl', p.clone().addScaledVector(n, -w * 0.12), n, anyPerpendicular(n, rng), w, tone, tone.clone().lerp(white, 0.6), 1);
    // A second, looser layer sits in the hollows of the first: the heaped look of the film.
    if (rng.chance(0.45)) {
      tan.copy(anyPerpendicular(n, rng)).multiplyScalar(w * 0.5);
      const w2 = w * rng.range(0.6, 0.95);
      b.addUniform('pearl', p.clone().add(tan).addScaledVector(n, w * 0.5), n, anyPerpendicular(n, rng), w2, tone, tone.clone().lerp(white, 0.7), 1);
      if (rng.chance(0.3)) b.addUniform('pearl', p.clone().addScaledVector(tan, -0.6).addScaledVector(n, w * 0.95), n, anyPerpendicular(n, rng), w2 * 0.8, tone, tone.clone().lerp(white, 0.8), 1);
    }
  }
}

/** Columns or a blob bristling with open straws in waving colour bands (orange/teal shot). */
function buildStraws(b: Builder) {
  const { rng, pal } = b;
  // Variant drawn from its own stream so it does not shift the rest of the creature.
  const columns = createRng(b.p.seed ^ 0x2c1b3c6d)() < 0.7;
  const size = b.p.elementSize;
  if (columns) {
    // Folded sheets standing side by side, open at the top (film 0:55): hollow, flaring, leaning
    // columns of uneven section and height. Straws grow straight out of the outer wall, splay over
    // the thick rounded lip (the fringe) and line a band of the inner wall below the rim.
    const flip = b.p.seed % 2 === 0 ? -1 : 1;
    const defs = [
      { x: -1.75, z: -0.1, ax: 1.0, az: 0.62, top: 0.55, notch: 0 },
      { x: -0.3, z: 0.55, ax: 0.45, az: 0.5, top: 0.5, notch: 0.75 },
      { x: 0.35, z: -0.95, ax: 0.5, az: 0.5, top: 1.1, notch: 0.9 },
      { x: 1.0, z: 0.3, ax: 0.6, az: 0.55, top: 0.55, notch: 0 },
      { x: 2.25, z: -0.3, ax: 0.52, az: 0.55, top: 0.85, notch: 0 },
    ];
    const bottom = -2.3;
    const wall = 0.22;
    const s = 0.078 / Math.sqrt(b.p.density);
    const bandPeriod = rng.range(0.58, 0.66);
    const bandPhase = rng() * 6.28;
    b.anchor.set(0, bottom, 0);
    b.coatDepth = s * 3 * size;
    // What shows between the straws is the sheet itself: deep red-orange, never black.
    const deep = new THREE.Color(pal.p1.r * 0.22, pal.p1.g * 0.1, pal.p1.b * 0.04);
    for (const def of defs) {
      const centre = new THREE.Vector3(def.x * 0.9 * flip + rng.range(-0.04, 0.04), 0, def.z * 0.85 + rng.range(-0.04, 0.04));
      const ax = def.ax * rng.range(0.96, 1.04), az = def.az * rng.range(0.96, 1.04);
      const ph = rng() * 6.28, ph2 = rng() * 6.28;
      const topY = def.top + rng.range(-0.05, 0.05);
      // Rim: higher at the back and on the flanks, sagging at the front; some sheets are slit.
      const notchAt = Math.PI / 2 + rng.range(-0.25, 0.25);
      const top = (th: number) => {
        const dth = Math.atan2(Math.sin(th - notchAt), Math.cos(th - notchAt));
        return topY - 0.16 * Math.sin(th) + 0.13 * Math.sin(2 * th + ph) + 0.07 * Math.sin(5 * th + ph2) - def.notch * Math.exp(-((dth / 0.55) ** 2));
      };
      const radius = (th: number, y: number) => {
        const c = Math.cos(th) / ax, sn = Math.sin(th) / az;
        const flare = 1 + 0.06 * (y - topY);
        return (1 / Math.hypot(c, sn)) * (1 + 0.07 * Math.sin(3 * th + ph) + 0.04 * Math.sin(5 * th + ph2)) * Math.max(0.6, flare);
      };
      // Sheets fan out: the further from the middle, the more they lean outwards.
      const lean = centre.x * 0.05;
      const shift = (y: number): [number, number] => [lean * (y - bottom), 0];
      const col = buildColumn({ centre, radius, top, bottom, wall, shift, outer: deep, inner: deep });
      b.pushBody(col.full);
      const growGeo = mergeGeometries([col.outer, col.inner]);
      const pts = b.scatter(growGeo, () => s, s);
      growGeo.dispose();
      for (const { p, n, gap, nearest } of pts) {
        const [sx] = shift(p.y);
        const rx = p.x - centre.x - sx, rz = p.z - centre.z;
        const th = Math.atan2(rz, rx);
        const rimY = top(th);
        const out = n.x * rx + n.z * rz;
        const inside = out < 0 && n.y < 0.5;
        if (inside && p.y < rimY - 1.7) continue;
        // 0 on the wall, 1 on the lip.
        const rim = THREE.MathUtils.smoothstep(p.y, rimY - 0.12, rimY + 0.04);
        // Straight out of the wall (open ends towards the viewer); over the lip the surface normal
        // turns from outwards to upwards to inwards, which splays the fringe in every direction.
        // They tilt upwards, so a camera looking down sees their open ends as rings.
        const dir = n.clone().addScaledVector(UP, inside ? 1.0 : 0.3 + 0.45 * rim).normalize();
        // Narrow teal rings, zigzagging around the column, on orange; the rim stays orange.
        const zig = Math.abs((((th * 3) / Math.PI + ph) % 2 + 2) % 2 - 1);
        const v = ((p.y - topY) / bandPeriod) * 6.2832 + bandPhase + 2.2 * zig + 0.5 * b.fbm(p, 0.8, 2);
        const k = THREE.MathUtils.smoothstep(Math.sin(v), 0.4, 0.6);
        const below = rimY - p.y;
        const teal = k > 0.5 && below > 0.3 && !inside;
        const zone = b.vary(teal ? pal.p2 : pal.p1, 0.05);
        // Lit ends go creamy yellow, like dried pasta; most of all along the rim and inside it.
        const cream = 1 - THREE.MathUtils.smoothstep(below, 0.0, inside ? 0.9 : 0.55);
        const base = lerpColor(zone, pal.p3, 0.6 * cream);
        const tip = teal ? lerpColor(zone, pal.p3, 0.25) : lerpColor(zone, pal.p3, 0.45 + 0.5 * cream);
        // The soft box is close above: its light falls off towards the foot (the shadows of the
        // folds themselves come from the bake's far field).
        const sky = 1 - 0.5 * THREE.MathUtils.smoothstep(below, 0.2, 2.2);
        base.multiplyScalar(sky);
        tip.multiplyScalar(sky);
        // Inside the fold there is only so much room before the facing wall's straws.
        const room = inside ? Math.max(s, (Math.hypot(rx, rz) - s * 0.5) * 1.25) : 1;
        const len = Math.min(room, s * (rng.range(1.5, 2.0) + 0.9 * rim) * size);
        // Tilted straws stand closer than their roots (by the cosine of the tilt): thin them to fit.
        const fit = Math.max(0.6, dir.dot(n));
        b.add('straw', p.clone().addScaledVector(n, -s * 0.25), jitterDir(dir, 0.1, rng), anyPerpendicular(dir, rng), Math.min(nearest * 0.93, gap * 0.9) * fit * rng.range(0.95, 1), len, base, tip, 1.0, rng.range(-0.05, 0.05));
      }
    }
    return;
  }
  const g = buildBlob(1.6, b.lumps(0.6, 0.25), (_p, out) => out.copy(pal.p4));
  g.scale(1, rng.range(0.8, 1.2), rng.range(0.8, 1.1));
  b.pushBody(g);
  const body = mergeGeometries(b.body);
  const s = 0.085 / Math.sqrt(b.p.density);
  const bandFreq = rng.range(1.6, 2.6);
  const bandPhase = rng() * 6.28;
  const pts = b.scatter(body, () => s, s);
  b.coatDepth = s * 3.5 * size;
  for (const { p, n } of pts) {
    // Waving bands: a sine of height, warped by noise.
    const band = 0.5 + 0.5 * Math.sin(p.y * bandFreq + bandPhase + 2.4 * b.fbm(p, 0.45, 2));
    const k = THREE.MathUtils.smoothstep(band, 0.42, 0.58);
    // Each straw has the colour of its band; only the lip lightens slightly.
    const zone = b.vary(lerpColor(pal.p2, pal.p1, k), 0.05);
    const base = zone.clone().multiplyScalar(0.7);
    const tip = lerpColor(zone, pal.p3, 0.12);
    const len = s * rng.range(2.6, 3.6) * (0.85 + 0.3 * b.n3(p, 1.1, 9)) * size;
    b.add('straw', p.clone().addScaledVector(n, -s * 0.3), jitterDir(n, 0.1, rng), anyPerpendicular(n, rng), s * rng.range(0.9, 1.0), len, base.multiplyScalar(0.85), tip, 0.8, rng.range(-0.15, 0.15));
  }
}

/** Spiralling tube paved with pastel beads, its outer edge lined with ball-tipped tentacles. */
function buildHelix(b: Builder) {
  const { rng, pal } = b;
  const turns = rng.range(1.1, 1.7);
  const R = rng.range(1.0, 1.35);
  const pitch = rng.range(1.9, 2.6);
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 140; i++) {
    const t = i / 140;
    const a = t * turns * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a) * R, (t - 0.5) * turns * pitch, Math.sin(a) * R));
  }
  tubeAlong(b, pts, (t) => 0.5 * (0.85 + 0.2 * Math.sin(t * 17)), lerpColor(pal.p2, pal.p4, 0.3), 0.08);
  const body = mergeGeometries(b.body);
  const s = 0.06 / Math.sqrt(b.p.density);
  const size = b.p.elementSize;
  const outward = (p: THREE.Vector3) => new THREE.Vector3(p.x, 0, p.z).normalize();
  const edge = (p: THREE.Vector3, n: THREE.Vector3) => n.dot(outward(p));
  const pts2 = b.scatter(body, (p, n) => (edge(p, n) > 0.78 ? s * 1.6 : s), s);
  b.coatDepth = s * 4 * size;
  const zones = [pal.p2, pal.p3, pal.p4, pal.p1];
  for (const { p, n, gap } of pts2) {
    const e = edge(p, n);
    const z = THREE.MathUtils.clamp(0.5 + 0.6 * b.fbm(p, 0.7, 4), 0, 0.999);
    const zi = z * (zones.length - 1);
    const i0 = Math.floor(zi);
    const zc = lerpColor(zones[i0], zones[Math.min(zones.length - 1, i0 + 1)], THREE.MathUtils.smoothstep(zi - i0, 0.55, 1));
    if (e > 0.78) {
      const tip = b.vary(lerpColor(pal.p1, pal.p3, 0.35), 0.03);
      const dir = jitterDir(n.clone().addScaledVector(UP, rng.range(-0.3, 0.3)).normalize(), 0.15, rng);
      b.addUniform('clubLong', p, dir, UP, s * rng.range(1.1, 1.35) * size, b.vary(lerpColor(pal.p4, pal.p1, 0.5), 0.03), tip, 1, rng.range(-0.25, 0.25));
    } else if (e < -0.8 && rng.chance(0.7)) {
      b.addUniform('clubShort', p, jitterDir(n, 0.2, rng), UP, s * rng.range(1.0, 1.25) * size, b.vary(zc, 0.03), b.vary(lerpColor(zc, pal.p1, 0.4), 0.03), 1);
    } else {
      const base = b.vary(zc, 0.035);
      b.addUniform('bead', p.clone().addScaledVector(n, -s * 0.12), n, anyPerpendicular(n, rng), gap * rng.range(1.12, 1.25), base, base.clone().lerp(pal.p1, 0.35), 0.9);
    }
  }
}

/** Furry spheres of white bristles with glossy blue coins stuck in, and green straw patches. */
function buildPompom(b: Builder) {
  const { rng, pal } = b;
  const n = rng.int(1, 3);
  const centres: { c: THREE.Vector3; r: number }[] = [];
  for (let i = 0; i < n; i++) {
    const r = i === 0 ? rng.range(1.0, 1.25) : rng.range(0.55, 0.85);
    const c = i === 0 ? new THREE.Vector3() : new THREE.Vector3(rng.range(-1, 1), rng.range(-1, 1), rng.range(-0.6, 0.6)).normalize().multiplyScalar(centres[0].r + r * 0.9);
    centres.push({ c, r });
    const g = buildBlob(r, b.lumps(1.2, 0.08), (_p, out) => out.copy(pal.p1).multiplyScalar(0.6));
    g.translate(c.x, c.y, c.z);
    b.pushBody(g);
  }
  const body = mergeGeometries(b.body);
  const s = 0.05 / Math.sqrt(b.p.density);
  const size = b.p.elementSize;
  const patch = (p: THREE.Vector3) => b.fbm(p, 0.95, 6);
  const pts = b.scatter(body, (p) => (patch(p) > 0.3 ? s * 1.3 : s), s);
  b.coatDepth = s * 8 * size;
  const white = pal.p1;
  for (const { p, n: nn } of pts) {
    if (patch(p) > 0.3) {
      const base = b.vary(pal.p2, 0.04);
      b.add('straw', p, jitterDir(nn, 0.2, rng), anyPerpendicular(nn, rng), s * 1.2, s * rng.range(2, 3.2) * size, base.clone().multiplyScalar(0.8), lerpColor(base, white, 0.3), 0.8);
    } else {
      const len = s * rng.range(6.5, 10) * (0.8 + 0.25 * b.n3(p, 1.4, 3)) * size;
      const base = b.vary(white, 0.02);
      b.add('bristle', p, jitterDir(nn, 0.1, rng), anyPerpendicular(nn, rng), s * rng.range(0.55, 0.7), len, base.clone().multiplyScalar(0.92), base, 0.9, rng.range(-0.08, 0.08));
    }
  }
  // Coins stuck edge-on into the fur, as in the blue-disc shot.
  const coins = b.scatter(body, () => s * 7, s * 7, 120);
  for (const { p, n: nn } of coins) {
    if (!rng.chance(0.75)) continue;
    const size2 = s * rng.range(4.5, 7.5);
    const face = anyPerpendicular(nn, rng);
    const pos = p.clone().addScaledVector(nn, s * rng.range(3, 6) * size);
    b.addUniform('coin', pos, jitterDir(face, 0.5, rng), nn, size2, b.vary(pal.p3, 0.04), b.vary(lerpColor(pal.p3, pal.p4, 0.4), 0.04), 0.5);
  }
}

/** Radial dendritic fan with ball-tipped twigs, glowing core fading to slate (dark shot). */
function buildDendrite(b: Builder) {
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
  const arms = rng.int(7, 11);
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
  b.coatDepth = 0.15;
}

const BUILDERS: Record<Archetype, (b: Builder) => void> = {
  crest: buildCrest,
  straws: buildStraws,
  helix: buildHelix,
  pompom: buildPompom,
  dendrite: buildDendrite,
};

// ----- assembly -------------------------------------------------------------------------

export function resolveArchetype(p: CreatureParams): { archetype: Archetype; paletteName: string } {
  const rng = createRng(p.seed ^ 0x5bd1e995);
  const archetype = p.archetype === 'auto' ? rng.pick(ARCHETYPES) : p.archetype;
  const paletteName = p.palette === 'auto' || !PALETTE_NAMES.includes(p.palette) ? rng.pick(PREFERRED_PALETTES[archetype]) : p.palette;
  return { archetype, paletteName };
}

export function generateCreature(p: CreatureParams): Creature {
  const { archetype, paletteName } = resolveArchetype(p);
  const pal = getPalette(paletteName);
  const b = new Builder(p, pal, createRng(p.seed));
  BUILDERS[archetype](b);

  const group = new THREE.Group();
  const disposables: THREE.BufferGeometry[] = [];
  const addMesh = (mesh: THREE.Mesh, set: FleshSet) => {
    mesh.customDepthMaterial = set.depth;
    mesh.userData.normalMaterial = set.normal;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    disposables.push(mesh.geometry);
  };

  const bodyGeo = mergeGeometries(b.body);
  b.body.forEach((g) => g.dispose());
  const bodyMesh = new THREE.Mesh(bodyGeo, MATERIALS.body.color);
  addMesh(bodyMesh, MATERIALS.body);

  const counts: Creature['counts'] = {};
  for (const [kind, batch] of b.batches) counts[kind] = { placed: batch.matrices.length, kept: 0 };
  pruneFlexible(b.batches);
  const statics = fitRigid(b.batches);
  for (const [kind, batch] of b.batches) counts[kind].kept = batch.matrices.length;
  // Precomputed lighting: sky visibility and one bounce of colour for every element (bake.ts).
  const bakeItems: BakeItem[] = [];
  const bakeStart = new Map<Kind, number>();
  for (const [kind, batch] of b.batches) {
    bakeStart.set(kind, bakeItems.length);
    const dyn = DYNAMIC[kind];
    const rig = RIGID[kind];
    batch.matrices.forEach((m, i) => {
      const e = m.elements;
      const width = Math.hypot(e[0], e[1], e[2]);
      const base: [number, number, number] = [batch.base[i * 3], batch.base[i * 3 + 1], batch.base[i * 3 + 2]];
      const tip: [number, number, number] = [batch.tip[i * 3], batch.tip[i * 3 + 1], batch.tip[i * 3 + 2]];
      if (dyn) bakeItems.push({ ax: e[12], ay: e[13], az: e[14], dx: e[4] * dyn.height, dy: e[5] * dyn.height, dz: e[6] * dyn.height, r0: width * dyn.shaft, r1: width * dyn.head, base, tip });
      else {
        const c = rig?.centre ?? 0, r = (rig?.radius ?? 0.5) * width;
        // A sphere: a capsule of (almost) no length, pointing along the instance's axis.
        const len = Math.hypot(e[4], e[5], e[6]) || 1;
        const k = (r * 0.02) / len;
        bakeItems.push({ ax: e[12] + e[4] * c, ay: e[13] + e[5] * c, az: e[14] + e[6] * c, dx: e[4] * k, dy: e[5] * k, dz: e[6] * k, r0: r, r1: r, base, tip });
      }
    });
  }
  const baked = bakeLighting(bakeItems);

  const physicsElements: PhysicsElement[] = [];
  const offsetAttrs: THREE.InstancedBufferAttribute[] = [];
  for (const [kind, batch] of b.batches) {
    const geo = PRIMS[kind]().geometry;
    const offsets = new THREE.InstancedBufferAttribute(new Float32Array(batch.matrices.length * 3), 3);
    offsets.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iOffset', offsets);
    const batchIndex = offsetAttrs.length;
    offsetAttrs.push(offsets);
    for (const e of batch.elements) physicsElements.push({ ...e, batch: batchIndex });
    const baseBend = new Float32Array(batch.matrices.length * 4);
    for (let i = 0; i < batch.matrices.length; i++) baseBend.set([batch.base[i * 3], batch.base[i * 3 + 1], batch.base[i * 3 + 2], batch.bend[i]], i * 4);
    geo.setAttribute('iBase', new THREE.InstancedBufferAttribute(baseBend, 4));
    geo.setAttribute('iTip', new THREE.InstancedBufferAttribute(new Float32Array(batch.tip), 3));
    const b0 = bakeStart.get(kind)!, bn = batch.matrices.length;
    // Sky visibility (root, tip) and translucency share one attribute: WebGL allows 16 in all.
    const vis = new Float32Array(bn * 3), bounce = new Float32Array(bn * 3);
    for (let i = 0; i < bn; i++) {
      vis[i * 3] = baked.visibility[(b0 + i) * 2];
      vis[i * 3 + 1] = baked.visibility[(b0 + i) * 2 + 1];
      vis[i * 3 + 2] = batch.thin[i];
      for (let c = 0; c < 3; c++) bounce[i * 3 + c] = 0.5 * (baked.bounce[(b0 + i) * 6 + c] + baked.bounce[(b0 + i) * 6 + 3 + c]);
    }
    geo.setAttribute('iVisThin', new THREE.InstancedBufferAttribute(vis, 3));
    geo.setAttribute('iBounce', new THREE.InstancedBufferAttribute(bounce, 3));
    const set = MATERIALS[kind];
    const mesh = new THREE.InstancedMesh(geo, set.color, batch.matrices.length);
    batch.matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
    mesh.frustumCulled = false;
    addMesh(mesh, set);
  }

  const box = new THREE.Box3().setFromObject(group);
  const centre = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z);
  const s = 4.4 / maxDim;
  group.scale.setScalar(s);
  group.position.copy(centre).multiplyScalar(-s);
  let reach = 0;
  for (let i = 0; i < 8; i++) {
    const corner = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
    reach = Math.max(reach, corner.distanceTo(b.anchor));
  }

  const physics = new CoatPhysics(physicsElements, offsetAttrs, statics);
  physics.relax(1.5);

  return {
    group,
    physics,
    archetype,
    paletteName,
    palette: pal,
    counts,
    body: bodyMesh,
    coatDepth: b.coatDepth * s,
    anchor: b.anchor.clone(),
    reach: reach * 0.8,
    size: maxDim,
    dispose: () => disposables.forEach((g) => g.dispose()),
  };
}
