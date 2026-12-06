import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { SimplexNoise } from 'three/addons/math/SimplexNoise.js';
import { MeshSurfaceSampler } from 'three/addons/math/MeshSurfaceSampler.js';
import { createRng, type Rng } from './rng';
import { getPalette, PALETTE_NAMES, type Palette } from './palettes';
import { buildBlob, buildLobes, lobeField, type Lobe, buildSheet, buildTube } from './geometry';
import { makeFlesh, waves, setRibbon, ribbonSpan, type FleshSet, type Ribbon } from './flesh';
import { bead, bristle, club, coin, finger, paddle, straw, trumpet, type Primitive } from './primitives';
import { CoatPhysics, type PhysicsElement, type StaticSphere } from './physics';
import { bakeLighting, type BakeItem } from './bake';

/**
 * A creature is a hidden body coated with thousands of identical, tightly packed elements
 * (straws, trumpets, clubs, beads, bristles, coins), placed by Poisson-disk sampling of the body
 * surface. Colour comes from smooth fields (zones, waving bands) plus a base→tip gradient per
 * element, which is what gives the reference film its organised, "grown" look.
 */
export const ARCHETYPES = ['anemone', 'straws', 'helix', 'pompom', 'dendrite', 'medusa'] as const;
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
  // The owner's choice (2026-12-06).
  seed: 838877425,
  archetype: 'helix',
  palette: 'orange',
  density: 1.45,
  elementSize: 1.5,
  lumpiness: 1.75,
};

const PREFERRED_PALETTES: Record<Archetype, string[]> = {
  anemone: ['cobalt', 'cobalt', 'lavande'],
  straws: ['orange', 'orange', 'peche', 'cobalt'],
  helix: ['pastel', 'pastel', 'lavande'],
  pompom: ['cobalt', 'cobalt', 'peche'],
  dendrite: ['corail', 'corail', 'pastel'],
  medusa: ['lavande', 'pastel', 'peche', 'corail'],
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
  /** Milliseconds spent in each stage of the generation (profiling). */
  timings: Record<string, number>;
  dispose(): void;
}

// ----- primitives and their materials ---------------------------------------------------

type Kind = 'straw' | 'pearl' | 'trumpet' | 'clubLong' | 'clubShort' | 'bead' | 'coin' | 'bristle' | 'fingerS' | 'finger' | 'fingerL' | 'paddle';

/** Fingers come in three proportions (height in widths), so their tips stay round at any length. */
const FINGER = { fingerS: 2.3, finger: 3.3, fingerL: 4.6 } as const;
const fingerFlesh = (height: number) =>
  // Fat milky tentacles: matte, light bleeding through, roots in the shade of the pack.
  makeFlesh({ instanced: true, roughness: 0.68, clearcoat: 0.05, clearcoatRoughness: 0.6, sheen: 0.12, glow: 1.8, inner: 0.7, speck: 0.22, organic: 1.5, sway: 1, height, baseOcclusion: 0.55, gradRange: [0.1, 0.85] });
const fingerShape = (h: number): Shape => ({ height: h, shaft: 0.29, head: 0.5, headStart: 0, headEnd: 0.9 * (1 - 0.5 / h) });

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
  fingerS: () => finger(FINGER.fingerS),
  finger: () => finger(FINGER.finger),
  fingerL: () => finger(FINGER.fingerL),
  paddle: () => paddle(),
};

const MATERIALS: Record<Kind | 'body', FleshSet> = {
  // Soft silicone look of the reference: broad, low highlights, almost no sheen (sheen washes the
  // colours out), and roots sunk in shadow between packed elements.
  body: makeFlesh({ instanced: false, roughness: 0.66, clearcoat: 0.06, sheen: 0.05, speck: 0.15 }),
  straw: makeFlesh({ instanced: true, roughness: 0.6, clearcoat: 0.1, clearcoatRoughness: 0.45, organic: 0.7, sheen: 0.08, sway: 0.5, baseOcclusion: 0.3, gradRange: [0.15, 1], cavity: 1, deepInside: 0.85, lip: 0.6 }),
  pearl: makeFlesh({ instanced: true, mottle: 0, roughness: 0.22, clearcoat: 0.9, clearcoatRoughness: 0.08, sheen: 0.05, sway: 0, baseOcclusion: 0.5, gradRange: [0, 1], glow: 2.2, bubble: true, heap: 0.8 }),
  trumpet: makeFlesh({ instanced: true, roughness: 0.55, clearcoat: 0.15, clearcoatRoughness: 0.4, sheen: 0.12, sway: 1, baseOcclusion: 0.8, gradRange: [0.3, 0.8], glow: 5, cavity: 0.9, deepInside: 0.9, deepTip: 0.8, lip: 0.35 }),
  clubLong: makeFlesh({ instanced: true, roughness: 0.52, clearcoat: 0.18, clearcoatRoughness: 0.4, sheen: 0.1, sway: 1, height: 6.5, baseOcclusion: 0.2, gradRange: [0.45, 0.95] }),
  clubShort: makeFlesh({ instanced: true, roughness: 0.52, clearcoat: 0.18, clearcoatRoughness: 0.4, sheen: 0.1, sway: 0.7, height: 2.6, baseOcclusion: 0.5, gradRange: [0.4, 0.95] }),
  bead: makeFlesh({ instanced: true, roughness: 0.4, clearcoat: 0.45, clearcoatRoughness: 0.25, sheen: 0.05, sway: 0, baseOcclusion: 0.3, gradRange: [0, 1] }),
  coin: makeFlesh({ instanced: true, roughness: 0.34, clearcoat: 0.45, clearcoatRoughness: 0.2, sheen: 0, sway: 0, baseOcclusion: 1, gradRange: [0.2, 1] }),
  bristle: makeFlesh({ instanced: true, roughness: 0.55, clearcoat: 0.12, clearcoatRoughness: 0.4, sheen: 0.1, glow: 1.5, sway: 1, baseOcclusion: 0.15, gradRange: [0.25, 1] }),
  // Glossy discs on stalks, swaying with the fur they stand in.
  paddle: makeFlesh({ instanced: true, roughness: 0.34, clearcoat: 0.45, clearcoatRoughness: 0.2, organic: 0.6, sheen: 0, sway: 1, height: 2.2, baseOcclusion: 0.6, gradRange: [0.3, 0.85] }),
  fingerS: fingerFlesh(FINGER.fingerS),
  finger: fingerFlesh(FINGER.finger),
  fingerL: fingerFlesh(FINGER.fingerL),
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
  // (The disc is thin, but as a ball the fur parts around it whichever way it faces.)
  paddle: { height: 2.2, shaft: 0.1, head: 0.5, headStart: 0.5, headEnd: 0.75 },
  fingerS: fingerShape(FINGER.fingerS),
  finger: fingerShape(FINGER.finger),
  fingerL: fingerShape(FINGER.fingerL),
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
  batch.deep = idx.flatMap((i) => batch.deep.slice(i * 3, i * 3 + 3));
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
/** Lean (as a share of the length) beyond which two elements that cross at rest are not left to the physics to part. */
const JAM = 0.2;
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
      // (Kinds of the same girth mixed in one coat — hollow tubes among fingers — count as one kind.)
      const ra = a.e.head, rb = b.e.head;
      const unequal = a.batch !== b.batch && Math.max(ra, rb) > 2.2 * Math.min(ra, rb);
      const margin = (Math.max(s, u) > 0.6 ? 1.4 : unequal ? 1.6 : 0.06) * (capsuleRadius(a.e, s) + capsuleRadius(b.e, u));
      // Crossing deep higher up (two sides of a crease leaning into each other): fanning them out
      // would take more lean than the coat has, and they would stay jammed, shuddering.
      const jammed = -gap / Math.max(s, u, 0.3) > JAM * Math.min(a.e.rest.length(), b.e.rest.length());
      if ((gap < margin && Math.min(s, u) < 0.3) || jammed) {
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
/** Clearance kept between a rigid bead and a stem at rest, as a share of the stem's length at its tip. */
const SWAY_ROOM = 0.07;

/** Key of a cell of a spatial hash (integer coordinates within ±32768). */
const cellKey = (x: number, y: number, z: number) => ((x + 32768) * 65536 + (y + 32768)) * 65536 + (z + 32768);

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
  let maxR = 0;
  for (const r of rigid) maxR = Math.max(maxR, r.radius);
  const cell = Math.max(2 * maxR, 1e-3);
  const grid = new Map<number, R[]>();
  for (const r of rigid) {
    const key = cellKey(Math.floor(r.centre.x / cell), Math.floor(r.centre.y / cell), Math.floor(r.centre.z / cell));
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
          const l = grid.get(cellKey(cx + dx, cy + dy, cz + dz));
          if (l) for (let i = 0; i < l.length; i++) visit(l[i]);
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
    const L2 = c.rest.lengthSq();
    // Only the cells the capsule's own box reaches (not a cube sized for the longest capsule).
    const pad = Math.max(c.shaft, c.head) + maxR + SWAY_ROOM * Math.sqrt(L2);
    const x0 = Math.floor((Math.min(c.root.x, c.root.x + c.rest.x) - pad) / cell), x1 = Math.floor((Math.max(c.root.x, c.root.x + c.rest.x) + pad) / cell);
    const y0 = Math.floor((Math.min(c.root.y, c.root.y + c.rest.y) - pad) / cell), y1 = Math.floor((Math.max(c.root.y, c.root.y + c.rest.y) + pad) / cell);
    const z0 = Math.floor((Math.min(c.root.z, c.root.z + c.rest.z) - pad) / cell), z1 = Math.floor((Math.max(c.root.z, c.root.z + c.rest.z) + pad) / cell);
    for (let gx = x0; gx <= x1; gx++)
      for (let gy = y0; gy <= y1; gy++)
        for (let gz = z0; gz <= z1; gz++) {
          const l = grid.get(cellKey(gx, gy, gz));
          if (!l) continue;
          for (let i = 0; i < l.length; i++) {
            const r = l[i];
            if (RIGID[r.kind]!.dominant) continue;
            rel.subVectors(r.centre, c.root);
            const t = THREE.MathUtils.clamp(rel.dot(c.rest) / L2, 0, 1);
            seg.copy(c.root).addScaledVector(c.rest, t);
            // Room to sway: the further up the stem, the wider it swings.
            const free = r.centre.distanceTo(seg) - capsuleRadius(c, t) - SWAY_ROOM * t * Math.sqrt(L2);
            if (free < r.radius * r.scale) r.scale = Math.max(0, free) / r.radius;
          }
        }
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
  /** Colour inside cavities (bore of a straw, bell of a cup), see deepInside in flesh.ts. */
  deep: number[];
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
  /** Size on screen relative to the other creatures (all are scaled to the same largest dimension). */
  fit = 1;
  /** While true, flexible elements are added as `still` (not simulated). */
  still = false;
  /** Set by a creature that is a flat sheet folded by the shader (flesh.ts, setRibbon). */
  ribbon: Ribbon | null = null;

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
  scatter(geo: THREE.BufferGeometry, spacing: (p: THREE.Vector3, n: THREE.Vector3) => number, minSpacing: number, maxCount = 40000): SurfacePoint[] {
    const sampler = new MeshSurfaceSampler(new THREE.Mesh(geo));
    // setRandomGenerator exists at runtime but is missing from @types/three.
    (sampler as unknown as { setRandomGenerator(f: () => number): void }).setRandomGenerator(this.rng);
    sampler.build();
    const area = surfaceArea(geo);
    const candidates = Math.min(maxCount * 14, Math.round((area / (minSpacing * minSpacing)) * 12));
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
  const R = 0.58;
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
    // The axis runs along x (x is linear in the index): the nearest sample lies within a few
    // radii of the one at the same x. Even indices only, as the full search this replaces.
    const guess = 2 * Math.round(((p.x / L + 0.5) * NA) / 2);
    let bi = 0, bd = Infinity;
    for (let i = Math.max(0, guess - 28); i <= Math.min(NA, guess + 28); i += 2) {
      const d = pts[i].distanceToSquared(p);
      if (d < bd) (bd = d), (bi = i);
    }
    q.subVectors(p, pts[bi]);
    const a = THREE.MathUtils.clamp(arc[bi] + q.dot(Ts[bi]), 0, total);
    return { a, th: Math.atan2(q.dot(Bs[bi]), q.dot(Ns[bi])) };
  };

  // Cells: five cushions around, each ring of them shifted by 2/5 of a cell like courses of bricks.
  const AROUND = 3, SHEAR = 1;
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
  const HUMP = 0.6;
  // Mounds: a cap of pearls on top (e < CAP), a skirt of stems down the flank, valleys between.
  const CAP = 0.68, FOOT = 1.3;
  // The collared stems only go part of the way down the flank (they used to reach the foot):
  // the rest of the slope and the valleys belong to the small white ball-tipped stalks.
  const SKIRT = 1.08;
  // Puffy cushion: flat-topped, dropping steeply at its edge.
  const dome = (e: number) => (e >= FOOT ? 0 : e <= 0.3 ? 1 : 0.5 + 0.5 * Math.cos((Math.PI * (e - 0.3)) / (FOOT - 0.3)));
  const lump = b.lumps(1.1, 0.02);
  const swell = (p: THREE.Vector3) => {
    const c = coords(p);
    return HUMP * dome(cellAt(c.a, c.th).e) + lump(p);
  };
  const white = new THREE.Color(1, 1, 1);
  // Nearly as pale as the beads: what shows between them reads as more of the same milky mass.
  const bodyTone = lerpColor(pal.p2, white, 0.78).multiplyScalar(0.95);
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
        // Point of the unit contour (e = 1); the root is at CAP of the way, the cup at SKIRT.
        const u = Au * sq(Math.cos(phi)), v = Av * sq(Math.sin(phi));
        const tier = i % 2;
        // One ring of roots; the stems widen as the fan opens (see trumpet()), so they stay in
        // contact like pleats all the way down. Every other one stops short and rides higher.
        const from = CAP;
        const reach = (tier ? 0.93 : 1.0) * SKIRT * rng.range(0.97, 1.03);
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
        // (Cups a little smaller than when the stems ran to the foot: the fan has less room to open.)
        const w = 0.22 * (tier ? 0.94 : 1) * rng.range(0.96, 1.04) * size;
        const base = b.vary(lerpColor(pal.p2, white, 0.55), 0.012);
        // Lavender outside (the plum is inside the bell, see `inside` below).
        const tip = b.vary(lerpColor(pal.p3, pal.p4, 0.4 * rng.range(0, 0.3)), 0.03);
        // The choreography lifts the stem about its root, away from the body.
        swing.copy(nrm).multiplyScalar(Math.cos(el)).addScaledVector(outDir, -Math.sin(el)).multiplyScalar(len * 0.36);
        const ridge = coords(s3.copy(s0).addScaledVector(outDir, len));
        const phase = (ridge.a / WAVELENGTH) * Math.PI * 2 + 2 * ridge.th;
        // Inside the bell: dark aubergine (the film's cups are near black inside).
        // (No random draw here: the layout must stay the one the physics was tuned on.)
        const inside = new THREE.Color(pal.p4.r * 0.45, pal.p4.g * 0.65, pal.p4.b * 0.6);
        b.add('trumpet', s0.clone().addScaledVector(nrm, 0.02), jitterDir(dir, 0.012, rng), outDir, w, len * size, base, tip, 1, 0, { swing, phase, current: 0.2 }, inside);
      }
    }
  }

  // --- small white ball-tipped stalks wherever the body would still show: down the flanks below
  // the cups, between the facing rows, at the corners where three cushions meet ---
  const fs = 0.062 / Math.sqrt(b.p.density);
  const filler = b.scatter(body, (p) => {
    const c = coords(p);
    if (c.a < END * 0.6 || c.a > total - END * 0.6) return 0;
    // Only where no cup hangs: a cup lowered onto a stalk would show it through its floor.
    return cellAt(c.a, c.th).e < SKIRT + 0.25 ? 0 : fs;
  }, fs);
  for (const { p, n, gap, nearest } of filler) {
    const tone = b.vary(lerpColor(pal.p2, white, 0.5), 0.012);
    // Ball as wide as the gap allows (they touch like a heap of pins), stalk 2.6 balls tall.
    // (Smaller than the distance to the nearest root: the heads must clear each other even leaning.)
    const w = Math.min(gap * 0.9, nearest * 0.84, fs * 1.2) * rng.range(0.92, 1);
    b.addUniform('clubShort', p.clone().addScaledVector(n, -0.012), jitterDir(n, 0.07, rng), anyPerpendicular(n, rng), w, tone.clone().multiplyScalar(0.82), lerpColor(pal.p1, white, 0.6), 1, 0);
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
  // The same beads, in a single looser layer, carpet the foot of the flanks and the valleys
  // under the cups: the ball-tipped stalks stand out of them and the body never shows.
  const low = b.scatter(body, (p) => {
    const c = coords(p);
    if (c.a < END * 0.6 || c.a > total - END * 0.6) return 0;
    // (Not under the cups themselves: those dip as they sway, and beads don't give way.)
    return cellAt(c.a, c.th).e < SKIRT + 0.13 ? 0 : sp * (1.0 + 0.5 * grain(p));
  }, sp);
  for (const { p, n, gap } of low) {
    const tone = b.vary(lerpColor(lerpColor(pal.p1, white, 0.3), pal.p2, 0.25 * grain(p)), 0.01);
    const w = gap * rng.range(1.15, 1.3);
    b.addUniform('pearl', p.clone().addScaledVector(n, -w * 0.25), n, anyPerpendicular(n, rng), w, tone, tone.clone().lerp(white, 0.5), 1);
  }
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

const PALE_TEAL = new THREE.Color(0.8, 0.93, 0.9);

/** Columns or a blob bristling with open straws in waving colour bands (orange/teal shot). */
function buildStraws(b: Builder) {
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
    const bandPeriod = rng.range(0.58, 0.66);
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
    const FOLDS = 4;
    const angle = rng.range(1.4, 1.48);
    // Two folds to a wave, 1.1 apart once folded.
    const kappa = (Math.PI * 2 * ribbonSpan(angle)) / 2.2;
    const S = (FOLDS * Math.PI) / kappa;
    const M = 260;
    const line: [number, number][] = [];
    for (let j = 0; j <= M; j++) line.push([(j / M - 0.5) * S, 0]);
    // Rim: uneven, sagging towards the free edges, with one deep notch.
    const ph = rng() * 6.28, ph2 = rng() * 6.28;
    const topY = rng.range(0.62, 0.74);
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

/**
 * Lobes for buildLobes: a core ball with buds growing out of it, each a short chain of shrinking
 * balls that wanders off its first direction — knobs, arms and shoulders instead of a sphere.
 * `reach` stretches the chains (the creature's "relief" slider feeds it).
 */
function growLobes(b: Builder, core: number, buds: number, o: { size?: [number, number]; chain?: [number, number]; reach?: number; flat?: number } = {}): Lobe[] {
  const { rng } = b;
  const reach = (o.reach ?? 1) * (0.55 + 0.26 * b.p.lumpiness);
  const lobes: Lobe[] = [{ c: new THREE.Vector3(), r: core }];
  const dirs: THREE.Vector3[] = [];
  for (let i = 0; i < buds; i++) {
    let d = new THREE.Vector3();
    for (let tries = 0; tries < 30; tries++) {
      d = new THREE.Vector3(rng.range(-1, 1), rng.range(-1, 1) * (1 - (o.flat ?? 0)), rng.range(-1, 1)).normalize();
      if (dirs.every((e) => e.dot(d) < 0.55)) break;
    }
    dirs.push(d.clone());
    let r = core * rng.range(...(o.size ?? [0.45, 0.7]));
    const c = d.clone().multiplyScalar(core * 0.8);
    const n = rng.int(...(o.chain ?? [1, 3]));
    for (let k = 0; k < n; k++) {
      lobes.push({ c: c.clone(), r });
      d = jitterDir(d, 0.45, rng);
      c.addScaledVector(d, r * 0.95 * reach);
      r *= rng.range(0.7, 0.85);
    }
  }
  return lobes;
}

/**
 * Cobalt body of budding lobes, every bud a rosette of fat milky fingers with round tips — white,
 * some washed with lavender or pale green — and here and there a patch of open yellow-green
 * tubes; the blue shows where the fingers part (the anemone at 0:28 in the film).
 */
const _open = new THREE.Vector3();
/**
 * 1 on the open, convex parts of a lobed body, down to 0.4 in the valleys between lobes, where
 * elements `h` long from both sides would converge: there they must stand shorter and thinner.
 */
function openness(lobes: Lobe[], p: THREE.Vector3, n: THREE.Vector3, h: number): number {
  const q = _open.copy(p).addScaledVector(n, h);
  return 1 - THREE.MathUtils.clamp((lobeField(lobes, q.x, q.y, q.z) - 0.24) * 1.8, 0, 0.6);
}

function buildAnemone(b: Builder) {
  const { rng, pal } = b;
  const lobes = growLobes(b, rng.range(0.6, 0.68), rng.int(6, 8), { size: [0.58, 0.78], chain: [1, 2], reach: 1.45 });
  const blue = pal.p3;
  b.pushBody(buildLobes(lobes, b.lumps(1.3, 0.05), (_p, out) => out.copy(blue).multiplyScalar(0.55)));
  const body = mergeGeometries(b.body);
  const s = 0.108 / Math.sqrt(b.p.density);
  // (Fat fingers: their length follows the slider at half strength, or they turn into bristles.)
  const size = 0.7 + 0.2 * b.p.elementSize;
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
    const tipAt = _open.copy(p).addScaledVector(n, reach);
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
    b.add(kind, root, dir, anyPerpendicular(n, rng), girth2, (girth2 * want) / FINGER[kind], milk, milk, 1, rng.range(-0.09, 0.09) * open, undefined, lerpColor(lerpColor(flesh, lilac, tintL * 1.3), leaf, tintG * 1.2));
  }
}

/** Spiralling tube paved with pastel beads, its outer edge lined with ball-tipped tentacles. */
function buildHelix(b: Builder) {
  const { rng, pal } = b;
  const turns = rng.range(1.1, 1.7);
  const R = rng.range(1.0, 1.35);
  const pitch = rng.range(1.9, 2.6);
  const wob = rng.range(0.06, 0.14), wobPhase = rng() * 6.28, lean = rng.range(-0.6, 0.6);
  // Three ways for the tube to run: coiled like a conch, snaking flat with humps, or bent into a
  // horseshoe. (Read off the seed rather than drawn: the other draws stay what they were, and
  // with them the creatures already known by their seed.)
  const form = (['conch', 'conch', 'conch', 'conch', 'snake', 'snake', 'horseshoe'] as const)[b.p.seed % 7];
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 140; i++) {
    const t = i / 140;
    if (form === 'snake') {
      const x = (t - 0.5) * 3.4 * R * turns;
      const sway = 0.75 * R * Math.sin(t * Math.PI * 2 * (0.9 + 0.5 * turns) + wobPhase);
      pts.push(new THREE.Vector3(x, 0.38 * pitch * Math.sin(t * Math.PI * 2 * 1.3 + wobPhase * 1.7) * (0.4 + t), sway + lean * (t - 0.5)));
    } else if (form === 'horseshoe') {
      const a = (t - 0.5) * Math.PI * (1.35 + 0.25 * turns);
      const Rt = R * 1.45 * (1 + wob * Math.sin(t * 9 + wobPhase));
      pts.push(new THREE.Vector3(Math.sin(a) * Rt, 0.3 * pitch * Math.cos(a * 2 + wobPhase) + lean * (t - 0.5), Math.cos(a) * Rt - R * 0.4));
    } else {
      const a = t * turns * Math.PI * 2;
      // A conch rather than a spring: the coil tightens towards the top and its axis wanders.
      const Rt = R * (1.2 - 0.55 * t) * (1 + wob * Math.sin(t * 9 + wobPhase));
      pts.push(new THREE.Vector3(Math.cos(a) * Rt + lean * (t - 0.5), (t - 0.5) * turns * pitch, Math.sin(a) * Rt));
    }
  }
  // The tube swells in the middle, pinches now and then, and tapers to both ends.
  const girth = (t: number) => 0.5 * (0.8 + 0.28 * Math.sin(t * 17) + 0.12 * Math.sin(t * 41 + wobPhase)) * (0.45 + 0.75 * Math.sin(Math.PI * Math.pow(t, 0.8)) ** 0.6);
  tubeAlong(b, pts, girth, lerpColor(pal.p2, pal.p4, 0.3), 0.08);
  const body = mergeGeometries(b.body);
  const s = 0.06 / Math.sqrt(b.p.density);
  const size = b.p.elementSize;
  const outward = (p: THREE.Vector3) => new THREE.Vector3(p.x, 0, p.z).normalize();
  // The tentacles line the outside of the coil; on a body that lies flat, its back.
  const edge = form === 'conch' ? (p: THREE.Vector3, n: THREE.Vector3) => n.dot(outward(p)) : (_p: THREE.Vector3, n: THREE.Vector3) => n.y;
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
      // Tentacles of mixed sizes, a third of them short.
      b.addUniform(rng.chance(0.3) ? 'clubShort' : 'clubLong', p, dir, UP, s * rng.range(0.95, 1.5) * size, b.vary(lerpColor(pal.p4, pal.p1, 0.5), 0.03), tip, 1, rng.range(-0.25, 0.25));
    } else if (e < -0.8 && rng.chance(0.7)) {
      b.addUniform('clubShort', p, jitterDir(n, 0.2, rng), UP, s * rng.range(1.0, 1.25) * size, b.vary(zc, 0.03), b.vary(lerpColor(zc, pal.p1, 0.4), 0.03), 1);
    } else {
      const base = b.vary(zc, 0.035);
      b.addUniform('bead', p.clone().addScaledVector(n, -s * 0.12), n, anyPerpendicular(n, rng), gap * rng.range(1.12, 1.25), base, base.clone().lerp(pal.p1, 0.35), 0.9);
    }
  }
}

/**
 * A round head crowned with ruffled cups, and a ring of tapering arms that curl away from it:
 * their backs paved with beads in bands, a fringe of fat fingers along both flanks, short open
 * tubes underneath.
 */
function buildMedusa(b: Builder) {
  const { rng, pal } = b;
  const core = rng.range(0.75, 0.95);
  const count = rng.int(5, 8);
  // Arms that rise into a cup or hang like an umbrella, and spiral one way round.
  const droop = rng.range(-0.55, 0.4);
  const curl = rng.range(0.5, 1.5) * (rng.chance(0.5) ? 1 : -1);
  const reach = rng.range(2.1, 3.0);
  const N = 40;
  const arms: { pts: THREE.Vector3[]; r: (t: number) => number }[] = [];
  const flesh = lerpColor(pal.p2, pal.p4, 0.3);
  for (let k = 0; k < count; k++) {
    const a0 = ((k + rng.range(-0.2, 0.2)) / count) * Math.PI * 2;
    const d = new THREE.Vector3(Math.cos(a0), rng.range(-0.15, 0.15), Math.sin(a0)).normalize();
    const p = d.clone().multiplyScalar(core * 0.55);
    const L = reach * rng.range(0.75, 1.1);
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      pts.push(p.clone());
      d.applyAxisAngle(UP, (curl * (0.5 + t)) / N);
      d.y += ((droop * 1.6) / N) * (0.3 + t);
      d.normalize();
      p.addScaledVector(d, L / N);
    }
    const r0 = core * rng.range(0.34, 0.42), ph = rng() * 6.28;
    const r = (t: number) => r0 * (1 - 0.7 * t) * (1 + 0.07 * Math.sin(t * 14 + ph));
    tubeAlong(b, pts, r, flesh, 0.04);
    arms.push({ pts, r });
  }
  b.pushBody(buildLobes([{ c: new THREE.Vector3(), r: core }], b.lumps(1.2, 0.05), (_p, out) => out.copy(flesh).multiplyScalar(0.5)));
  const body = mergeGeometries(b.body);
  const s = 0.06 / Math.sqrt(b.p.density);
  const size = b.p.elementSize;
  b.coatDepth = s * 4 * size;
  // Which part a point of the surface belongs to (-1: the head) and how far along it; null where
  // it lies inside another part (the arms start inside the head).
  const where = (p: THREE.Vector3): { arm: number; t: number } | null => {
    let own = -1, t = 0, best = p.length() / core, least = best;
    for (let k = 0; k < arms.length; k++) {
      const A = arms[k];
      let q = Infinity, at = 0;
      for (let i = 0; i <= N; i++) {
        const v = p.distanceTo(A.pts[i]) / A.r(i / N);
        if (v < q) (q = v), (at = i / N);
      }
      least = Math.min(least, q);
      if (Math.abs(q - 1) < Math.abs(best - 1)) (best = q), (own = k), (t = at);
    }
    return least < 0.86 ? null : { arm: own, t };
  };
  const crown = (n: THREE.Vector3) => n.y > 0.05;
  const pts = b.scatter(body, (p, n) => (p.length() < core * 1.2 && crown(n) ? s * 2.3 : s), s);
  const white = new THREE.Color(1, 1, 1);
  const bands = [pal.p2, pal.p3, pal.p1, pal.p4];
  for (const { p, n, gap, nearest } of pts) {
    const at = where(p);
    if (!at) continue;
    if (at.arm < 0) {
      if (crown(n)) {
        // Ruffled cups of mixed heights, pale outside and dark inside.
        const w = Math.min(nearest, s * 2.6) * rng.range(1.15, 1.4);
        const tip = b.vary(lerpColor(pal.p3, pal.p4, rng.range(0, 0.35)), 0.03);
        const inside = new THREE.Color(pal.p4.r * 0.45, pal.p4.g * 0.6, pal.p4.b * 0.6);
        b.add('trumpet', p.clone().addScaledVector(n, -s * 0.1), jitterDir(n, 0.14, rng), anyPerpendicular(n, rng), w, w * rng.range(1.9, 3.1) * (0.6 + 0.4 * size), b.vary(lerpColor(pal.p2, white, 0.5), 0.02), tip, 1, rng.range(-0.08, 0.08), undefined, inside);
      } else {
        const base = b.vary(lerpColor(pal.p2, pal.p1, 0.3), 0.03);
        b.addUniform('bead', p.clone().addScaledVector(n, -s * 0.12), n, anyPerpendicular(n, rng), gap * rng.range(1.12, 1.25), base, base.clone().lerp(pal.p1, 0.35), 0.9);
      }
      continue;
    }
    // Thinner towards the end of an arm: everything on it shrinks with it.
    const taper = 1 - 0.45 * at.t;
    if (Math.abs(n.y) < 0.38 && rng.chance(0.55)) {
      // The fringe: fat milky fingers standing out sideways, drooping a little.
      const girth = Math.min(nearest, s * 1.5) * rng.range(1.25, 1.5) * taper;
      const want = rng.range(2.4, 4.4) * (0.6 + 0.4 * size);
      const kind = want < 2.8 ? 'fingerS' : want < 3.95 ? 'finger' : 'fingerL';
      const milk = b.vary(lerpColor(pal.p1, white, 0.3), 0.015).multiplyScalar(0.86);
      const dir = jitterDir(n.clone().addScaledVector(UP, -0.25).normalize(), 0.12, rng);
      b.add(kind, p.clone().addScaledVector(n, -s * 0.15), dir, anyPerpendicular(n, rng), girth, (girth * want) / FINGER[kind], milk, milk, 1, rng.range(-0.1, 0.1), undefined, b.vary(lerpColor(pal.p3, pal.p2, 0.4), 0.04));
    } else if (n.y < -0.38) {
      if (!rng.chance(0.6)) continue;
      // Open tubes underneath.
      const base = b.vary(lerpColor(pal.p2, pal.p3, 0.5), 0.04);
      b.add('straw', p.clone().addScaledVector(n, -s * 0.2), jitterDir(n, 0.1, rng), anyPerpendicular(n, rng), Math.min(nearest * 0.95, gap) * taper, s * rng.range(1.6, 3) * taper * (0.5 + 0.5 * size), base.clone().multiplyScalar(0.8), lerpColor(base, white, 0.3), 0.8, 0, undefined, base.clone().multiplyScalar(0.3));
    } else {
      // The back: beads in bands that run across the arm, each band its own colour.
      const band = bands[Math.floor(at.t * 9 + at.arm * 0.37 + 0.6 * b.fbm(p, 0.9, 5) + 8) % bands.length];
      const base = b.vary(band, 0.035);
      b.addUniform('bead', p.clone().addScaledVector(n, -s * 0.12), n, anyPerpendicular(n, rng), gap * rng.range(1.12, 1.25), base, base.clone().lerp(pal.p1, 0.35), 0.9);
    }
  }
}

/** Furry spheres of white bristles with glossy blue coins stuck in, and green straw patches. */
function buildPompom(b: Builder) {
  const { rng, pal } = b;
  // A core with buds and short arms rather than a ball (the film's furry lobes).
  const lobes = growLobes(b, rng.range(0.85, 1.05), rng.int(3, 5), { size: [0.5, 0.8], chain: [1, 3], reach: 1.2 });
  b.pushBody(buildLobes(lobes, b.lumps(1.2, 0.08), (_p, out) => out.copy(pal.p1).multiplyScalar(0.6)));
  const body = mergeGeometries(b.body);
  const s = 0.058 / Math.sqrt(b.p.density);
  const size = b.p.elementSize;
  const patch = (p: THREE.Vector3) => b.fbm(p, 0.95, 6);
  const pts = b.scatter(body, (p) => (patch(p) > 0.3 ? s * 1.3 : s), s);
  b.coatDepth = s * 8 * size;
  const white = pal.p1;
  for (const { p, n: nn } of pts) {
    const open = openness(lobes, p, nn, s * 8 * size);
    if (patch(p) > 0.3) {
      const base = b.vary(pal.p2, 0.04);
      b.add('straw', p, jitterDir(nn, 0.08, rng), anyPerpendicular(nn, rng), s * 1.08, s * rng.range(1.6, 3.2) * open * (0.5 + 0.5 * size), base.clone().multiplyScalar(0.8), lerpColor(base, white, 0.3), 0.8);
    } else {
      // Fur of mixed lengths: an undercoat of short bristles, the bulk, and long guard hairs.
      const pick = rng();
      const len = s * (pick < 0.2 ? rng.range(3.5, 5.5) : pick < 0.9 ? rng.range(5.5, 8.5) : rng.range(9, 10.5)) * (0.8 + 0.25 * b.n3(p, 1.4, 3)) * open * (0.4 + 0.6 * size);
      const base = b.vary(white, 0.02);
      b.add('bristle', p, jitterDir(nn, 0.07 * open, rng), anyPerpendicular(nn, rng), s * rng.range(0.55, 0.7) * (0.6 + 0.4 * open), len, base.clone().multiplyScalar(0.92), base, 0.9, rng.range(-0.05, 0.05));
    }
  }
  // Blue discs standing on stalks in the fur (the film's blue-disc shot): rooted on the body, they
  // sway with the coat and part it instead of floating in it.
  const discs = b.scatter(body, () => s * 7, s * 7, 120);
  for (const { p, n: nn } of discs) {
    if (!rng.chance(0.75)) continue;
    const open = openness(lobes, p, nn, s * 8 * size);
    const d = s * rng.range(3.2, 5.2) * (0.5 + 0.5 * open);
    b.addUniform('paddle', p, jitterDir(nn, 0.25 * open, rng), anyPerpendicular(nn, rng), d * (0.7 + 0.3 * size), b.vary(lerpColor(pal.p3, pal.p4, 0.4), 0.04), b.vary(pal.p3, 0.04), 0.5, rng.range(-0.1, 0.1));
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

// Retired (too many open problems: see docs/PIXEL-PERFECT.md); the builder is kept for reference.
void buildCrest;

const BUILDERS: Record<Archetype, (b: Builder) => void> = {
  anemone: buildAnemone,
  straws: buildStraws,
  helix: buildHelix,
  pompom: buildPompom,
  dendrite: buildDendrite,
  medusa: buildMedusa,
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
  const timings: Record<string, number> = {};
  let mark = performance.now();
  const lap = (name: string) => {
    const now = performance.now();
    timings[name] = Math.round(now - mark);
    mark = now;
  };
  const b = new Builder(p, pal, createRng(p.seed));
  BUILDERS[archetype](b);
  lap('build');

  const group = new THREE.Group();
  const disposables: THREE.BufferGeometry[] = [];
  const addMesh = (mesh: THREE.Mesh, set: FleshSet) => {
    mesh.customDepthMaterial = set.depth;
    mesh.userData.normalMaterial = set.normal;
    mesh.userData.prepassMaterial = set.prepass;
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
  lap('body');
  pruneFlexible(b.batches);
  lap('prune');
  const statics = fitRigid(b.batches);
  lap('fit');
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
  lap('bake');

  const physicsElements: PhysicsElement[] = [];
  const offsetAttrs: THREE.InstancedBufferAttribute[] = [];
  for (const [kind, batch] of b.batches) {
    const geo = PRIMS[kind]().geometry;
    const offsets = new THREE.InstancedBufferAttribute(new Float32Array(batch.matrices.length * 3), 3);
    offsets.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iOffset', offsets);
    const batchIndex = offsetAttrs.length;
    offsetAttrs.push(offsets);
    for (const e of batch.elements) if (!e.still) physicsElements.push({ ...e, batch: batchIndex });
    const baseBend = new Float32Array(batch.matrices.length * 4);
    for (let i = 0; i < batch.matrices.length; i++) baseBend.set([batch.base[i * 3], batch.base[i * 3 + 1], batch.base[i * 3 + 2], batch.bend[i]], i * 4);
    geo.setAttribute('iBase', new THREE.InstancedBufferAttribute(baseBend, 4));
    geo.setAttribute('iTip', new THREE.InstancedBufferAttribute(new Float32Array(batch.tip), 3));
    geo.setAttribute('iDeep', new THREE.InstancedBufferAttribute(new Float32Array(batch.deep), 3));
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
    // Glass beads let the light through: four hard little shadows per bead (one per key sample)
    // only dappled the stems below. Their mutual occlusion is closed-form in the shader (heap).
    if (kind === 'pearl') mesh.castShadow = false;
  }

  const box = new THREE.Box3().setFromObject(group);
  const centre = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  // (A ribbon is measured folded: it is built flat, and far longer than it will ever be.)
  const maxDim = Math.max(size.x, size.y, size.z) * (b.ribbon ? ribbonSpan(b.ribbon.angle) + 0.08 : 1);
  const s = (4.4 * b.fit) / maxDim;
  group.scale.setScalar(s);
  group.position.copy(centre).multiplyScalar(-s);
  let reach = 0;
  for (let i = 0; i < 8; i++) {
    const corner = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
    reach = Math.max(reach, corner.distanceTo(b.anchor));
  }

  lap('meshes');
  // The coat is settled in the wave field it will live in (anchor, reach and size are this
  // creature's, not the previous one's), with the gait still: motion.ts brings it in gently.
  waves.uAnchor.value.copy(b.anchor);
  waves.uReach.value = reach * 0.8;
  waves.uSize.value = maxDim;
  waves.uGaitAmp.value.set(0, 0, 0);
  setRibbon(b.ribbon);
  const physics = new CoatPhysics(physicsElements, offsetAttrs, statics);
  lap('physics');
  physics.relax(1.5);
  lap('relax');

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
    timings,
    dispose: () => disposables.forEach((g) => g.dispose()),
  };
}
