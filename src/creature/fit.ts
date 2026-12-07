import * as THREE from 'three';
import type { PhysicsElement, StaticSphere } from '../physics';
import type { Batch } from './builder';
import { RIGID, type Kind } from './kinds';

/**
 * Construction-time fitting: what the simulation could never separate (capsules crossing near
 * their fixed roots, beads overlapping stems) is removed or shrunk before the coat is built.
 */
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

/** Lean (as a share of the length) beyond which two elements that cross at rest are not left to the physics to part. */
const JAM = 0.2;
/** Shortest share of its length a crossing element may be cut back to (fit.ts pruneFlexible); shorter, it is removed. */
const TRIM_KEEP = 0.25;
/** Leans tried before cutting back (radians). */
const LEAN_STEPS = [0.15, 0.3, 0.45, 0.6];
const _dir = new THREE.Vector3(), _away = new THREE.Vector3(), _axis = new THREE.Vector3(), _saved = new THREE.Vector3();
const _q = new THREE.Quaternion(), _rot = new THREE.Matrix4();
/**
 * Flexible elements whose capsules already cross near the root at rest can never be separated
 * by the simulation (roots are fixed): typically elements of two facing surfaces. The second
 * of each such pair is removed, as are those running through a dominant rigid element (coins).
 */
export function pruneFlexible(batches: Map<Kind, Batch>) {
  type C = { batch: Batch; e: Omit<PhysicsElement, 'batch'>; mid: THREE.Vector3; dead: boolean; scale: number; full: number; turn: THREE.Quaternion };
  const caps: C[] = [];
  let reach = 0;
  for (const batch of batches.values())
    for (const e of batch.elements) {
      caps.push({ batch, e, mid: e.root.clone().addScaledVector(e.rest, 0.5), dead: false, scale: 1, full: e.rest.length(), turn: new THREE.Quaternion() });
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
  // Whether a and b, as they stand, cross where the physics cannot part them.
  const clash = (a: C, b: C) => {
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
    // (Compared where they come closest: by the thin stalk of a coin, a bristle is not by a big one.)
    const ra = capsuleRadius(a.e, s), rb = capsuleRadius(b.e, u);
    const unequal = a.batch !== b.batch && Math.max(ra, rb) > 2.2 * Math.min(ra, rb);
    const margin = (Math.max(s, u) > 0.6 ? 1.4 : unequal ? 1.6 : 0.06) * (ra + rb);
    // Crossing deep higher up (two sides of a crease leaning into each other): fanning them out
    // would take more lean than the coat has, and they would stay jammed, shuddering.
    const jammed = -gap / Math.max(s, u, 0.3) > JAM * Math.min(a.e.rest.length(), b.e.rest.length());
    const hit = (gap < margin && Math.min(s, u) < 0.3) || jammed;
    return hit ? s : -1;
  };
  // Shortens v until it clears o, down to TRIM_KEEP of its length (and three widths); false if
  // it cannot. Where two sides of a crease lean into each other, cutting the stems back leaves
  // a short undercoat in the crease; removing them left the skin bare there (pompom's crowns).
  // Leans v away from o (about its root), up to LEAN_MAX: a bristle by a coin's stalk or across
  // a crease is combed aside rather than taken out. Tried before cutting back.
  const lean = (v: C, o: C) => {
    const L2 = o.e.rest.lengthSq();
    const t = THREE.MathUtils.clamp(_seg.subVectors(v.mid, o.e.root).dot(o.e.rest) / L2, 0, 1);
    const dir = _dir.copy(v.e.rest).normalize();
    const away = _away.copy(v.mid).sub(P.copy(o.e.root).addScaledVector(o.e.rest, t));
    away.addScaledVector(dir, -away.dot(dir));
    if (away.lengthSq() < 1e-12) return false;
    _axis.crossVectors(dir, away.normalize());
    if (_axis.lengthSq() < 1e-12) return false;
    _axis.normalize();
    _saved.copy(v.e.rest);
    for (const angle of LEAN_STEPS) {
      _q.setFromAxisAngle(_axis, angle);
      v.e.rest.copy(_saved).applyQuaternion(_q);
      if (clash(v, o) < 0) {
        v.turn.premultiply(_q);
        v.mid.copy(v.e.root).addScaledVector(v.e.rest, 0.5);
        return true;
      }
    }
    v.e.rest.copy(_saved);
    return false;
  };
  const trim = (v: C, o: C, at: number) => {
    if (pruneDebug.lean && lean(v, o)) return true;
    if (!pruneDebug.trim) return false;
    const L0 = v.e.rest.length(), keepMin = Math.max(TRIM_KEEP * v.full, 3 * v.e.head);
    let f = at * 0.9;
    for (let k = 0; k < 6 && f * L0 >= keepMin; k++, f *= 0.85) {
      v.e.rest.multiplyScalar(f);
      if (clash(v, o) < 0) {
        v.scale *= f;
        v.mid.copy(v.e.root).addScaledVector(v.e.rest, 0.5);
        return true;
      }
      v.e.rest.multiplyScalar(1 / f);
    }
    return false;
  };
  for (const a of caps) {
    if (a.dead) continue;
    visit(a.mid, 2 * reach, (b) => {
      if (b === a || b.dead || a.dead) return;
      const sa = clash(a, b);
      if (sa < 0) return;
      const sb = clash(b, a);
      // The smaller of the two gives way (a tiny tube to a big stem): leant aside, else cut back
      // if enough of it is left, else removed.
      const bSmaller = b.e.head * b.e.rest.length() <= a.e.head * a.e.rest.length();
      const [v, o, at] = bSmaller ? [b, a, sb] : [a, b, sa];
      if (!trim(v, o, at)) v.dead = true;
    });
  }
  // A leant or cut-back element may now meet one checked before it moved: then it goes.
  for (const a of caps) {
    if (a.dead || (a.scale === 1 && a.turn.w >= 1 - 1e-9)) continue;
    visit(a.mid, 2 * reach, (b) => {
      if (b !== a && !b.dead && !a.dead && clash(a, b) >= 0) a.dead = true;
    });
  }
  // Cut-back elements: their instance is shortened with them.
  for (const c of caps) {
    if (c.dead) continue;
    if (c.turn.w < 1 - 1e-9) {
      const M = c.batch.matrices[c.e.index];
      M.premultiply(_rot.makeRotationFromQuaternion(c.turn)).setPosition(c.e.root);
      c.e.normal.applyQuaternion(c.turn);
      if (pruneDebug.show) for (let k = 0; k < 3; k++) c.batch.base[c.e.index * 3 + k] = c.batch.tip[c.e.index * 3 + k] = k === 2 ? 0.9 : 0.1;
    }
    if (c.scale < 1) {
      const m = c.batch.matrices[c.e.index].elements;
      m[4] *= c.scale; m[5] *= c.scale; m[6] *= c.scale;
      if (pruneDebug.show) for (let k = 0; k < 3; k++) c.batch.base[c.e.index * 3 + k] = c.batch.tip[c.e.index * 3 + k] = k === 1 ? 0.8 : 0.1;
    }
  }
  const dead = new Map<Batch, Set<number>>();
  for (const c of caps) if (c.dead) {
    let set = dead.get(c.batch);
    if (!set) dead.set(c.batch, (set = new Set()));
    set.add(c.e.index);
  }
  if (pruneDebug.show) {
    // (Diagnostic: keep them, painted red, to see where the coat is thinned.)
    for (const [batch, set] of dead) for (const i of set) for (let c = 0; c < 3; c++) batch.base[i * 3 + c] = batch.tip[i * 3 + c] = c === 0 ? 1 : 0;
    return;
  }
  for (const [batch, set] of dead) keepInstances(batch, (i) => !set.has(i));
}
/**
 * Dev switches (creatureDebug.pruneDebug): `show` paints the pruned elements red (kept, not
 * removed), the leant ones blue, the cut-back ones green; `lean`, `trim` turn those rescues off.
 */
export const pruneDebug = { show: false, lean: true, trim: true };

export function capsuleRadius(e: Omit<PhysicsElement, 'batch'>, t: number): number {
  const k = THREE.MathUtils.clamp((t - e.headStart) / Math.max(1e-3, e.headEnd - e.headStart), 0, 1);
  return e.shaft + (e.head - e.shaft) * k * k * (3 - 2 * k);
}

/** Clearance kept between a rigid bead and a stem at rest, as a share of the stem's length at its tip. */
export const SWAY_ROOM = 0.07;

/** Key of a cell of a spatial hash (integer coordinates within ±32768). */
const cellKey = (x: number, y: number, z: number) => ((x + 32768) * 65536 + (y + 32768)) * 65536 + (z + 32768);

/**
 * No rigid element may overlap another or a flexible element at rest: each sphere shrinks to
 * fit its free space (half the distance to another sphere, the distance to a capsule's surface),
 * and is removed if too little is left. Returns the spheres for the physics.
 */
export function fitRigid(batches: Map<Kind, Batch>): StaticSphere[] {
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
      // Half the gap each — unless one is much larger (a stack of discs among beads): then the
      // gap is shared in proportion, or every small neighbour would shrink the large one.
      const ratio = r.radius / o.radius;
      const share = ratio > 1.6 || ratio < 0.625 ? r.radius / (r.radius + o.radius) : 0.5;
      const room = r.centre.distanceTo(o.centre) * share;
      if (room < r.radius * r.scale) r.scale = room / r.radius;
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
    // (The understory's grains stay out of the physics: they sit by the roots, clear of each stem's
    // sway by construction, below the swinging part the physics tests against spheres.)
    if (r.kind === 'grain') continue;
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
