import * as THREE from 'three';

/**
 * The skeleton a contraction wave runs along (waves.ts, pulseAt): the centre lines the body was
 * built round (a tube's axis, the chain of a lobe from the core out to its tip, the axis of a
 * bell), joined where they meet, and the point the wave starts from (a mouth, a core, one end).
 *
 * Every point of the body, and every element's root, is given once, at build time:
 *  - the vector to its own part's axis (xyz): contracting by c moves it c of the way there, so a
 *    tube narrows, a bell closes, a lobe draws in, whatever its shape;
 *  - how far the wave has to travel to reach it (w), 0 at the source and 1 at the farthest tip,
 *    measured along the skeleton (round a coil, not across it).
 */
export interface SpineBranch {
  points: THREE.Vector3[];
  /** How strongly each part contracts (multiplies the vector to the axis), by position along the branch (0..1). */
  amp: (t: number) => number;
}

/** Samples of the skeleton: position, distance from the source along it, amplitude. */
interface Samples {
  pos: Float32Array;
  sigma: Float32Array;
  amp: Float32Array;
  count: number;
  /** Spacing of the samples. */
  step: number;
}

const MAX_SAMPLES = 240;

function sample(branches: SpineBranch[], source: THREE.Vector3): Samples {
  let total = 0;
  for (const b of branches) for (let i = 1; i < b.points.length; i++) total += b.points[i].distanceTo(b.points[i - 1]);
  const step = Math.max(total / MAX_SAMPLES, 1e-3);
  const pos: number[] = [], amp: number[] = [], branch: number[] = [], order: number[] = [];
  branches.forEach((b, bi) => {
    const pts = b.points;
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += pts[i].distanceTo(pts[i - 1]);
    const n = Math.max(1, Math.round(len / step));
    let seg = 0, segStart = 0, run = 0;
    for (let k = 0; k <= n; k++) {
      const at = (len * k) / n;
      while (seg < pts.length - 2 && segStart + pts[seg + 1].distanceTo(pts[seg]) < at) {
        segStart += pts[seg + 1].distanceTo(pts[seg]);
        seg++;
      }
      const a = pts[seg], c = pts[Math.min(seg + 1, pts.length - 1)];
      const l = a.distanceTo(c);
      const f = l > 0 ? THREE.MathUtils.clamp((at - segStart) / l, 0, 1) : 0;
      pos.push(a.x + (c.x - a.x) * f, a.y + (c.y - a.y) * f, a.z + (c.z - a.z) * f);
      amp.push(b.amp(n > 0 ? k / n : 0));
      branch.push(bi);
      order.push(run++);
      if (len === 0) break;
    }
  });
  const count = amp.length;
  const P = Float32Array.from(pos);
  // Distance from the source along the skeleton (Dijkstra on the complete graph of the samples):
  // neighbours along a branch, or on different branches where they meet, are joined at their
  // distance; any other jump costs ten times as much (a coil's turns are not short cuts).
  let extent = 0;
  for (let i = 0; i < count; i++) extent = Math.max(extent, Math.abs(P[i * 3]), Math.abs(P[i * 3 + 1]), Math.abs(P[i * 3 + 2]));
  const junction = Math.max(step * 2.5, extent * 0.12);
  const dist = new Float64Array(count).fill(Infinity);
  const done = new Uint8Array(count);
  let start = 0, best = Infinity;
  for (let i = 0; i < count; i++) {
    const d = Math.hypot(P[i * 3] - source.x, P[i * 3 + 1] - source.y, P[i * 3 + 2] - source.z);
    if (d < best) (best = d), (start = i);
  }
  dist[start] = 0;
  for (let it = 0; it < count; it++) {
    let u = -1, du = Infinity;
    for (let i = 0; i < count; i++) if (!done[i] && dist[i] < du) (du = dist[i]), (u = i);
    if (u < 0) break;
    done[u] = 1;
    const ux = P[u * 3], uy = P[u * 3 + 1], uz = P[u * 3 + 2];
    for (let v = 0; v < count; v++) {
      if (done[v]) continue;
      const d = Math.hypot(P[v * 3] - ux, P[v * 3 + 1] - uy, P[v * 3 + 2] - uz);
      const along = branch[u] === branch[v] ? Math.abs(order[u] - order[v]) === 1 : d < junction;
      const w = du + (along ? d : d * 10);
      if (w < dist[v]) dist[v] = w;
    }
  }
  let far = 0;
  for (let i = 0; i < count; i++) far = Math.max(far, dist[i]);
  const sigma = new Float32Array(count);
  for (let i = 0; i < count; i++) sigma[i] = dist[i] / (far || 1);
  return { pos: P, sigma, amp: Float32Array.from(amp), count, step };
}

/**
 * The contraction field at `count` points (xyz each in `points`, read with `stride`): writes
 * (vector to the axis × amplitude, distance along the skeleton) into `out`, 4 floats per point.
 * The axis point is a soft nearest over the samples, so the field is continuous where branches
 * meet; its width grows with the distance, but stays well under a coil's spacing.
 */
export function pulseField(branches: SpineBranch[], source: THREE.Vector3, points: ArrayLike<number>, count: number, out: Float32Array, stride = 3) {
  const s = sample(branches, source);
  const { pos, sigma, amp } = s;
  const n = s.count;
  // Runs of consecutive samples (close together: they follow a branch), each with its centre and
  // radius: a run that cannot hold a near enough sample is skipped whole.
  const G = 8, groups = Math.ceil(n / G);
  // (Bounds in doubles: lb rounded to a float could exceed ub for a run of one sample, every run
  // was skipped, and the point got NaN — holes through the body where its vertices went.)
  const gc = new Float32Array(groups * 3), gr = new Float32Array(groups), lb = new Float64Array(groups);
  for (let g = 0; g < groups; g++) {
    const a = g * G, b = Math.min(n, a + G);
    let x = 0, y = 0, z = 0;
    for (let k = a; k < b; k++) (x += pos[k * 3]), (y += pos[k * 3 + 1]), (z += pos[k * 3 + 2]);
    x /= b - a; y /= b - a; z /= b - a;
    let r = 0;
    for (let k = a; k < b; k++) r = Math.max(r, Math.hypot(pos[k * 3] - x, pos[k * 3 + 1] - y, pos[k * 3 + 2] - z));
    gc[g * 3] = x; gc[g * 3 + 1] = y; gc[g * 3 + 2] = z; gr[g] = r;
  }
  for (let i = 0; i < count; i++) {
    const px = points[i * stride], py = points[i * stride + 1], pz = points[i * stride + 2];
    let ub = Infinity;
    for (let g = 0; g < groups; g++) {
      const d = Math.hypot(gc[g * 3] - px, gc[g * 3 + 1] - py, gc[g * 3 + 2] - pz);
      lb[g] = d - gr[g];
      ub = Math.min(ub, d + gr[g]);
    }
    let d2 = Infinity;
    for (let g = 0; g < groups; g++) {
      if (lb[g] > ub) continue;
      for (let k = g * G, e = Math.min(n, k + G); k < e; k++) {
        const dx = pos[k * 3] - px, dy = pos[k * 3 + 1] - py, dz = pos[k * 3 + 2] - pz;
        const q = dx * dx + dy * dy + dz * dz;
        if (q < d2) d2 = q;
      }
    }
    const dmin = Math.sqrt(d2);
    const tau = Math.max(s.step * 0.75, dmin * 0.2);
    const reach = dmin + 2 * tau, reach2 = reach * reach;
    let W = 0, mx = 0, my = 0, mz = 0, sg = 0, am = 0;
    for (let g = 0; g < groups; g++) {
      if (lb[g] > reach) continue;
      for (let k = g * G, e = Math.min(n, k + G); k < e; k++) {
        const dx = pos[k * 3] - px, dy = pos[k * 3 + 1] - py, dz = pos[k * 3 + 2] - pz;
        const q = dx * dx + dy * dy + dz * dz;
        if (q > reach2) continue;
        // (A bell of compact support: nil from 2 tau on.)
        const t = (Math.sqrt(q) - dmin) / tau, v = 1 - 0.25 * t * t;
        const w = v * v;
        W += w;
        mx += w * pos[k * 3]; my += w * pos[k * 3 + 1]; mz += w * pos[k * 3 + 2];
        sg += w * sigma[k];
        am += w * amp[k];
      }
    }
    const a = am / W;
    out[i * 4] = (mx / W - px) * a;
    out[i * 4 + 1] = (my / W - py) * a;
    out[i * 4 + 2] = (mz / W - pz) * a;
    out[i * 4 + 3] = sg / W;
  }
}

/** A skeleton for a body that declared none: its longest extent, through its centre, from the far end. */
export function fallbackSpine(geo: THREE.BufferGeometry): { branches: SpineBranch[]; source: THREE.Vector3 } {
  geo.computeBoundingBox();
  const box = geo.boundingBox!;
  const c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
  const axis = size.x >= size.y && size.x >= size.z ? new THREE.Vector3(1, 0, 0) : size.y >= size.z ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
  const half = Math.max(size.x, size.y, size.z) * 0.4;
  const a = c.clone().addScaledVector(axis, half), b = c.clone().addScaledVector(axis, -half);
  return { branches: [{ points: [a, b], amp: () => 1 }], source: a };
}
