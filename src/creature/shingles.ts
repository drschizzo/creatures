import * as THREE from 'three';
import { SHINGLES, shingleBottom, shingleHalf, shingleTop, type ShingleShape } from '../primitives';
import { SHINGLE_FLAP } from './kinds';

/**
 * Laying scales (shingles) clear of each other: the test the scales of `ecailles` and the scale
 * coat of the hybrids (mix/scales.ts) are placed by. Scales are not simulated; each one nods
 * about its root by the flap of waves.ts, its neighbours a little out of step, and must keep
 * clear of every scale already laid in all those poses.
 */

/** Largest lift of a scale about its root (flap, waves.ts: amplitude × (1 + 0.75 + 0.25)). */
export const LIFT_MAX = 2 * SHINGLE_FLAP;
/** How fast the lift changes from one place to the next (per world unit, its steepest). */
export const LIFT_GRADIENT = 2.5 * SHINGLE_FLAP;

/** A scale as laid: its root, its frame at rest (x along it, y off its face) and its length. */
export interface Laid {
  root: THREE.Vector3;
  x: THREE.Vector3;
  y: THREE.Vector3;
  z: THREE.Vector3;
  len: number;
  sh: ShingleShape;
}

/** Points over each shape's two faces and its rim, in its own frame (unit length); `under`: its underside past the root. */
export const SHINGLE_SAMPLES = new Map<ShingleShape, { all: THREE.Vector3[]; under: THREE.Vector3[] }>();
for (const sh of Object.values(SHINGLES)) {
  const all: THREE.Vector3[] = [], under: THREE.Vector3[] = [];
  for (const x of [0.1, 0.24, 0.38, 0.52, 0.66, 0.8, 0.92]) {
    const hw = shingleHalf(sh, x);
    for (const s of [-0.92, -0.5, 0, 0.5, 0.92]) {
      all.push(new THREE.Vector3(x, shingleTop(sh, x, s), s * hw));
      const v = new THREE.Vector3(x, shingleBottom(sh, x, s), s * hw);
      all.push(v);
      if (x > 0.2) under.push(v);
    }
    for (const s of [-1, 1]) all.push(new THREE.Vector3(x, shingleBottom(sh, x, s), s * hw));
  }
  all.push(new THREE.Vector3(0.985, shingleTop(sh, 0.985, 0), 0));
  SHINGLE_SAMPLES.set(sh, { all, under });
}

const cs = [0, 0], sn = [0, 0];
const px = [new THREE.Vector3(), new THREE.Vector3()], py = [new THREE.Vector3(), new THREE.Vector3()];
const w = new THREE.Vector3();
/** Sets the posed axes of scale k (slot i) lifted by angle a. */
const pose = (k: Laid, a: number, i: number) => {
  cs[i] = Math.cos(a);
  sn[i] = Math.sin(a);
  px[i].copy(k.x).multiplyScalar(cs[i]).addScaledVector(k.y, sn[i]);
  py[i].copy(k.y).multiplyScalar(cs[i]).addScaledVector(k.x, -sn[i]);
};
/** Does any sample of B (slot 1) enter A's (slot 0) slab, or lie on both sides of it within its outline? */
const enters = (A: Laid, B: Laid, ia: number, ib: number) => {
  const m = 0.012, room = 0.003 / A.len;
  let side = 0;
  for (const v of SHINGLE_SAMPLES.get(B.sh)!.all) {
    w.copy(B.root).addScaledVector(px[ib], v.x * B.len).addScaledVector(py[ib], v.y * B.len).addScaledVector(B.z, v.z * B.len).sub(A.root);
    const lx = w.dot(px[ia]) / A.len;
    if (lx <= 0.02 || lx >= 1.01) continue;
    const lz = w.dot(A.z) / A.len, hw = shingleHalf(A.sh, Math.min(lx, 0.999));
    if (Math.abs(lz) > hw + m) continue;
    const ly = w.dot(py[ia]) / A.len, s = THREE.MathUtils.clamp(lz / Math.max(hw, 1e-4), -1, 1);
    const top = shingleTop(A.sh, Math.min(lx, 0.999), s) + m + room, bot = shingleBottom(A.sh, Math.min(lx, 0.999), s) - m - room;
    const here = ly > top ? 1 : ly < bot ? -1 : 0;
    if (here === 0 || (side && here !== side)) return true;
    side = here;
  }
  return false;
};

/** Do two scales meet in any pose of their lifts? */
export function clash(A: Laid, B: Laid): boolean {
  const gap = A.root.distanceTo(B.root);
  // (Each scale lies within 0.52 of its length of its middle at rest, which the lift moves by
  // at most half a length times LIFT_MAX.)
  if (gap > A.len + B.len + 0.05 || w.copy(A.root).addScaledVector(A.x, 0.5 * A.len).sub(B.root).addScaledVector(B.x, -0.5 * B.len).length() > (0.52 + 0.5 * LIFT_MAX + 0.02) * (A.len + B.len) + 0.01) return false;
  // Neighbours lift a little out of step (the lift is a slow wave): the poses at both ends
  // of its range, in step and out of step by what the distance between their roots allows.
  const d = Math.min(LIFT_MAX, LIFT_GRADIENT * gap);
  for (const [a1, a2] of [[0, 0], [0, d], [d, 0], [LIFT_MAX, LIFT_MAX], [LIFT_MAX - d, LIFT_MAX], [LIFT_MAX, LIFT_MAX - d], [0.5 * LIFT_MAX, 0.5 * LIFT_MAX]]) {
    pose(A, a1, 0);
    pose(B, a2, 1);
    if (enters(A, B, 0, 1) || enters(B, A, 1, 0)) return true;
  }
  return false;
}

/** Calls `visit` with every sample of the scale (world space), at rest and fully lifted. */
export function eachPosedSample(k: Laid, visit: (p: THREE.Vector3) => boolean | void) {
  for (const lift of [0, LIFT_MAX]) {
    pose(k, lift, 0);
    for (const v of SHINGLE_SAMPLES.get(k.sh)!.all) {
      w.copy(k.root).addScaledVector(px[0], v.x * k.len).addScaledVector(py[0], v.y * k.len).addScaledVector(k.z, v.z * k.len);
      if (visit(w) === false) return;
    }
  }
}

/** The scales laid so far, hashed by their roots. */
export class ShingleField {
  readonly laid: Laid[] = [];
  private readonly grid = new Map<string, number[]>();
  constructor(private readonly cell: number) {}
  near(v: THREE.Vector3, reach: number): Laid[] {
    const { cell } = this, out: Laid[] = [];
    const r = Math.ceil(reach / cell);
    const cx = Math.floor(v.x / cell), cy = Math.floor(v.y / cell), cz = Math.floor(v.z / cell);
    for (let x = cx - r; x <= cx + r; x++) for (let y = cy - r; y <= cy + r; y++) for (let z = cz - r; z <= cz + r; z++) this.grid.get(`${x},${y},${z}`)?.forEach((i) => out.push(this.laid[i]));
    return out;
  }
  add(k: Laid) {
    const { cell } = this;
    const key = `${Math.floor(k.root.x / cell)},${Math.floor(k.root.y / cell)},${Math.floor(k.root.z / cell)}`;
    const list = this.grid.get(key);
    if (list) list.push(this.laid.length);
    else this.grid.set(key, [this.laid.length]);
    this.laid.push(k);
  }
}
