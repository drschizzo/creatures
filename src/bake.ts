/**
 * Precomputed lighting per element (after the "precomputed lighting" techniques of
 * three-advanced-techniques: baked ambient occlusion / visibility and one bounce of radiosity,
 * here per instance instead of per vertex).
 *
 * Every element is a capsule (a sphere is a capsule of no length). From two points of each — near
 * its root and at its tip — a fan of rays is cast over the hemisphere around the element's own
 * axis against the neighbouring capsules. What escapes is the share of the studio's soft light
 * that reaches the point (sky visibility: crevices between packed elements go dark, tips stay
 * bright); what is blocked brings back the colour of the element it hit, weighted by how much
 * light that one receives (one bounce: orange glows between orange straws, purple cups tint the
 * white stems next to them).
 *
 * That near field only sees an element's closest neighbours. A second, far field handles the
 * large forms: the same rays are marched on through a coarse occupancy grid of all the elements,
 * each occupied cell absorbing part of the light and returning its mean colour. This is what
 * makes whole folds sink into soft, coloured shadow where two walls face each other, while the
 * crests of the folds stay bright.
 *
 * The elements barely move (they sway about their root), so the bake stays valid while animated.
 */
export interface BakeItem {
  /** Root (or centre of a sphere). */
  ax: number; ay: number; az: number;
  /** Root → tip. */
  dx: number; dy: number; dz: number;
  /** Radius at the root and at the tip. */
  r0: number; r1: number;
  /** Linear colour near the root and at the tip. */
  base: [number, number, number];
  tip: [number, number, number];
}

export interface BakeResult {
  /** Sky visibility at the root and at the tip of each element, 0..1. */
  visibility: Float32Array;
  /** Bounced light (linear RGB) at the root and at the tip of each element. */
  bounce: Float32Array;
}

const MAX_CANDIDATES = 40;

/** Cosine-weighted directions around +Y (Fibonacci spiral). */
function hemisphere(count: number): Float32Array {
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const u = (i + 0.5) / count;
    const phi = i * 2.39996323;
    const r = Math.sqrt(u);
    out[i * 3] = r * Math.cos(phi);
    out[i * 3 + 1] = Math.sqrt(1 - u);
    out[i * 3 + 2] = r * Math.sin(phi);
  }
  return out;
}

export function bakeLighting(items: BakeItem[], rays = 20): BakeResult {
  const n = items.length;
  const visibility = new Float32Array(n * 2).fill(1);
  const bounce = new Float32Array(n * 6);
  if (n === 0) return { visibility, bounce };

  // Size of each element and a grid on their midpoints.
  const mid = new Float32Array(n * 3);
  const reach = new Float32Array(n);
  let maxReach = 0;
  for (let i = 0; i < n; i++) {
    const e = items[i];
    mid[i * 3] = e.ax + e.dx * 0.5;
    mid[i * 3 + 1] = e.ay + e.dy * 0.5;
    mid[i * 3 + 2] = e.az + e.dz * 0.5;
    reach[i] = Math.sqrt(e.dx * e.dx + e.dy * e.dy + e.dz * e.dz) * 0.5 + Math.max(e.r0, e.r1);
    maxReach = Math.max(maxReach, reach[i]);
  }
  // Two grids: a creature is typically a few hundred long stems and thousands of small beads.
  // One grid sized for the longest stem puts hundreds of beads in every cell, and each bead then
  // looks through thousands of others to find its neighbours. The small elements get a grid of
  // their own, sized for them.
  const SMALL = Math.min(0.08, maxReach);
  const cells = [Math.max(maxReach * 1.2, 1e-3), Math.max(SMALL * 2, 1e-3)];
  const reaches = [maxReach, SMALL];
  const grids = [new Map<number, number[]>(), new Map<number, number[]>()];
  const key = (x: number, y: number, z: number) => ((x + 32768) * 65536 + (y + 32768)) * 65536 + (z + 32768);
  for (let i = 0; i < n; i++) {
    const g = reach[i] <= SMALL ? 1 : 0;
    const k = key(Math.floor(mid[i * 3] / cells[g]), Math.floor(mid[i * 3 + 1] / cells[g]), Math.floor(mid[i * 3 + 2] / cells[g]));
    const l = grids[g].get(k);
    if (l) l.push(i);
    else grids[g].set(k, [i]);
  }

  // Far field: coarse occupancy grid (count and summed colour per cell).
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    minX = Math.min(minX, mid[i * 3]); maxX = Math.max(maxX, mid[i * 3]);
    minY = Math.min(minY, mid[i * 3 + 1]); maxY = Math.max(maxY, mid[i * 3 + 1]);
    minZ = Math.min(minZ, mid[i * 3 + 2]); maxZ = Math.max(maxZ, mid[i * 3 + 2]);
  }
  const far = Math.min(4, Math.max(1, 0.4 * Math.max(maxX - minX, maxY - minY, maxZ - minZ)));
  const FAR_STEPS = 16;
  const fCell = far / FAR_STEPS;
  const occ = new Map<number, [number, number, number, number]>();
  const fKey = (x: number, y: number, z: number) => key(Math.floor(x / fCell), Math.floor(y / fCell), Math.floor(z / fCell));
  for (const e of items)
    for (const t of [0.15, 0.5, 0.85]) {
      const k = fKey(e.ax + e.dx * t, e.ay + e.dy * t, e.az + e.dz * t);
      let c = occ.get(k);
      if (!c) occ.set(k, (c = [0, 0, 0, 0]));
      c[0]++;
      c[1] += e.base[0] * (1 - t) + e.tip[0] * t;
      c[2] += e.base[1] * (1 - t) + e.tip[1] * t;
      c[3] += e.base[2] * (1 - t) + e.tip[2] * t;
    }
  const farBounce = new Float32Array(n * 6);

  const dirs = hemisphere(rays);
  const hit = new Int32Array(n * 2 * rays).fill(-1);
  const hitW = new Float32Array(n * 2 * rays);
  // The MAX_CANDIDATES nearest, kept sorted as they are found.
  const cand = new Int32Array(MAX_CANDIDATES);
  const candD = new Float64Array(MAX_CANDIDATES);

  for (let i = 0; i < n; i++) {
    const e = items[i];
    const len = Math.sqrt(e.dx * e.dx + e.dy * e.dy + e.dz * e.dz);
    const size = Math.max(len, 2 * Math.max(e.r0, e.r1));
    // How far a blocker matters: a few times the element's own size.
    const maxD = Math.min(Math.max(size * 2.5, 0.25), 1.6);
    // Frame around the axis.
    let yx = e.dx, yy = e.dy, yz = e.dz;
    const yl = Math.hypot(yx, yy, yz) || 1;
    yx /= yl; yy /= yl; yz /= yl;
    let xx = Math.abs(yy) < 0.9 ? 0 : 1, xy = Math.abs(yy) < 0.9 ? 1 : 0, xz = 0;
    const d0 = xx * yx + xy * yy + xz * yz;
    xx -= yx * d0; xy -= yy * d0; xz -= yz * d0;
    const xl = Math.hypot(xx, xy, xz) || 1;
    xx /= xl; xy /= xl; xz /= xl;
    const zx = xy * yz - xz * yy, zy = xz * yx - xx * yz, zz = xx * yy - xy * yx;
    // Turn the ray fan by a per-element angle so neighbours don't share the same sampling pattern.
    const spin = (i * 0.61803398875) % 1 * Math.PI * 2;
    const cs = Math.cos(spin), sn = Math.sin(spin);

    // Candidates: the nearest elements within reach.
    let nc = 0;
    const mx = mid[i * 3], my = mid[i * 3 + 1], mz = mid[i * 3 + 2];
    for (let g = 0; g < 2; g++) {
      const grid = grids[g], cell = cells[g];
      if (!grid.size) continue;
      const cx = Math.floor(mx / cell), cy = Math.floor(my / cell), cz = Math.floor(mz / cell);
      // Midpoints further than this cannot be within maxD, surface to surface.
      const span = Math.ceil((maxD + reach[i] + reaches[g]) / cell);
      for (let gx = -span; gx <= span; gx++)
        for (let gy = -span; gy <= span; gy++)
          for (let gz = -span; gz <= span; gz++) {
            const l = grid.get(key(cx + gx, cy + gy, cz + gz));
            if (!l) continue;
            for (let q = 0; q < l.length; q++) {
              const j = l[q];
              if (j === i) continue;
              const ex = mid[j * 3] - mx, ey = mid[j * 3 + 1] - my, ez = mid[j * 3 + 2] - mz;
              const lim = (nc === MAX_CANDIDATES ? candD[nc - 1] : maxD) + reach[j] + reach[i];
              const d2 = ex * ex + ey * ey + ez * ez;
              if (lim <= 0 || d2 >= lim * lim) continue;
              const d = Math.sqrt(d2) - reach[j] - reach[i];
              let at = nc < MAX_CANDIDATES ? nc++ : nc - 1;
              while (at > 0 && candD[at - 1] > d) {
                cand[at] = cand[at - 1];
                candD[at] = candD[at - 1];
                at--;
              }
              cand[at] = j;
              candD[at] = d;
            }
          }
    }

    for (let sIdx = 0; sIdx < 2; sIdx++) {
      const s = sIdx === 0 ? 0.2 : 0.95;
      const rOwn = e.r0 + (e.r1 - e.r0) * s;
      const px = e.ax + e.dx * s, py = e.ay + e.dy * s, pz = e.az + e.dz * s;
      let sky = 0, open = 0, farOpen = 0, fr = 0, fg = 0, fb = 0;
      const ownCell = fKey(px, py, pz);
      for (let k = 0; k < rays; k++) {
        const lx = dirs[k * 3] * cs - dirs[k * 3 + 2] * sn, ly = dirs[k * 3 + 1], lz = dirs[k * 3] * sn + dirs[k * 3 + 2] * cs;
        const rx = xx * lx + yx * ly + zx * lz, ry = xy * lx + yy * ly + zy * lz, rz = xz * lx + yz * ly + zz * lz;
        // The studio's light comes mostly from above (soft box), less from the sides and below.
        const w = 0.3 + 0.7 * Math.max(0, ry);
        sky += w;
        // Ray segment, starting on the element's own surface.
        const ox = px + rx * rOwn, oy = py + ry * rOwn, oz = pz + rz * rOwn;
        let best = 0, bestJ = -1, bestU = 0;
        for (let c = 0; c < nc; c++) {
          const j = cand[c];
          const o = items[j];
          // Closest points between the ray segment (o + t·r·maxD) and the blocker's axis.
          const d1x = rx * maxD, d1y = ry * maxD, d1z = rz * maxD;
          const wx = ox - o.ax, wy = oy - o.ay, wz = oz - o.az;
          const A = maxD * maxD;
          const E = o.dx * o.dx + o.dy * o.dy + o.dz * o.dz + 1e-12;
          const F = o.dx * wx + o.dy * wy + o.dz * wz;
          const C = d1x * wx + d1y * wy + d1z * wz;
          const Bq = d1x * o.dx + d1y * o.dy + d1z * o.dz;
          const den = A * E - Bq * Bq;
          let t = den > 1e-9 * A * E ? Math.min(1, Math.max(0, (Bq * F - C * E) / den)) : 0;
          let u = (Bq * t + F) / E;
          if (u < 0) {
            u = 0;
            t = Math.min(1, Math.max(0, -C / A));
          } else if (u > 1) {
            u = 1;
            t = Math.min(1, Math.max(0, (Bq - C) / A));
          }
          const qx = wx + d1x * t - o.dx * u, qy = wy + d1y * t - o.dy * u, qz = wz + d1z * t - o.dz * u;
          const rr = o.r0 + (o.r1 - o.r0) * u;
          if (qx * qx + qy * qy + qz * qz >= rr * rr) continue;
          // Near blockers shut the light out; far ones only dim it.
          const block = 1 - t * t;
          if (block > best) {
            best = block;
            bestJ = j;
            bestU = u;
          }
        }
        open += w * (1 - best);
        // Far field: march on through the occupancy grid.
        let trans = 1, last = ownCell;
        for (let q = 2; q <= FAR_STEPS && trans > 0.04; q++) {
          const t = q * fCell;
          const kc = fKey(px + rx * t, py + ry * t, pz + rz * t);
          if (kc === last) continue;
          last = kc;
          const c = occ.get(kc);
          if (!c) continue;
          // A cell with a few elements is mostly gaps; a full one is nearly opaque. Distance softens it.
          const a = Math.min(0.75, 0.25 * c[0]) * (1 - (0.5 * q) / FAR_STEPS);
          const got = trans * a * w;
          fr += (c[1] / c[0]) * got;
          fg += (c[2] / c[0]) * got;
          fb += (c[3] / c[0]) * got;
          trans *= 1 - a;
        }
        farOpen += w * trans;
        if (bestJ >= 0) {
          const h = (i * 2 + sIdx) * rays + k;
          hit[h] = bestJ * 2 + (bestU > 0.5 ? 1 : 0);
          hitW[h] = best * w;
        }
      }
      const farVis = farOpen / sky;
      visibility[i * 2 + sIdx] = Math.max(0.03, (open / sky) * farVis);
      // What the far walls send back: their colour, lit about as much as this point is.
      const o6 = (i * 2 + sIdx) * 3;
      const lit = 0.55 * farVis / sky;
      farBounce[o6] = fr * lit;
      farBounce[o6 + 1] = fg * lit;
      farBounce[o6 + 2] = fb * lit;
      // Normalisation for the bounce pass.
      for (let k = 0; k < rays; k++) hitW[(i * 2 + sIdx) * rays + k] /= sky;
    }
  }

  // One bounce: what a blocked ray sees is the blocker, lit by its own share of the sky.
  for (let i = 0; i < n * 2; i++) {
    let r = 0, g = 0, b = 0;
    for (let k = 0; k < rays; k++) {
      const h = hit[i * rays + k];
      if (h < 0) continue;
      const item = items[h >> 1];
      const col = h & 1 ? item.tip : item.base;
      const lit = visibility[h] * hitW[i * rays + k];
      r += col[0] * lit;
      g += col[1] * lit;
      b += col[2] * lit;
    }
    bounce[i * 3] = r + farBounce[i * 3];
    bounce[i * 3 + 1] = g + farBounce[i * 3 + 1];
    bounce[i * 3 + 2] = b + farBounce[i * 3 + 2];
  }
  return { visibility, bounce };
}

/**
 * Sky visibility of the body under its coat, per vertex: the same cosine-weighted fan of rays,
 * around the surface normal, against the elements standing on it (capsules, as above). The body
 * had none: between packed elements it caught the studio's whole ambient light and showed as a
 * bright skin in the gaps (the trunk's heap). Returns 1 − visibility, to multiply into aOcc.
 */
export function bakeSurface(position: ArrayLike<number>, normal: ArrayLike<number>, count: number, items: BakeItem[], rays = 8): Float32Array {
  const occl = new Float32Array(count);
  const n = items.length;
  if (!n) return occl;
  const mid = new Float32Array(n * 3);
  const reach = new Float32Array(n);
  let maxReach = 0;
  for (let i = 0; i < n; i++) {
    const e = items[i];
    mid[i * 3] = e.ax + e.dx * 0.5;
    mid[i * 3 + 1] = e.ay + e.dy * 0.5;
    mid[i * 3 + 2] = e.az + e.dz * 0.5;
    reach[i] = Math.sqrt(e.dx * e.dx + e.dy * e.dy + e.dz * e.dz) * 0.5 + Math.max(e.r0, e.r1);
    maxReach = Math.max(maxReach, reach[i]);
  }
  // Rays reach as far as a typical element is long: the coat, not the creature's large forms
  // (those are the body's own business, which the screen-space passes see). Sized on the 90th
  // percentile, so a few long hairs do not make every cell huge; longer elements are checked
  // from a list of their own.
  const sorted = Array.from(reach).sort((a, b) => a - b);
  const typical = sorted[Math.floor(sorted.length * 0.9)];
  const maxD = Math.min(typical * 2, 0.5);
  // (One cell spans everything that can matter: 27 cells to look in per vertex, not hundreds.)
  const cell = Math.max(maxD + 2 * typical, 1e-3);
  const long: number[] = [];
  const key = (x: number, y: number, z: number) => ((x + 32768) * 65536 + (y + 32768)) * 65536 + (z + 32768);
  const grid = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    if (reach[i] > typical) {
      long.push(i);
      continue;
    }
    const k = key(Math.floor(mid[i * 3] / cell), Math.floor(mid[i * 3 + 1] / cell), Math.floor(mid[i * 3 + 2] / cell));
    const l = grid.get(k);
    if (l) l.push(i);
    else grid.set(k, [i]);
  }
  const dirs = hemisphere(rays);
  const cand: number[] = [];
  const span = 1;
  const take = (j: number, px: number, py: number, pz: number, yx: number, yy: number, yz: number) => {
    const ex = mid[j * 3] - px, ey = mid[j * 3 + 1] - py, ez = mid[j * 3 + 2] - pz;
    const lim = maxD + reach[j];
    // Only what stands on the open side of the surface.
    if (ex * ex + ey * ey + ez * ez < lim * lim && ex * yx + ey * yy + ez * yz > -reach[j]) cand.push(j);
  };
  // Vertices closer together than a fifth of an element and facing the same way share one
  // answer (the body is far denser than the coat: 157 000 vertices on the trunk).
  const memo = new Map<string, number>();
  const fine = typical * 0.2;
  for (let v = 0; v < count; v++) {
    const px = position[v * 3], py = position[v * 3 + 1], pz = position[v * 3 + 2];
    let yx = normal[v * 3], yy = normal[v * 3 + 1], yz = normal[v * 3 + 2];
    const yl = Math.hypot(yx, yy, yz) || 1;
    yx /= yl; yy /= yl; yz /= yl;
    const mk = `${Math.floor(px / fine)},${Math.floor(py / fine)},${Math.floor(pz / fine)},${Math.round(yx * 3)},${Math.round(yy * 3)},${Math.round(yz * 3)}`;
    const known = memo.get(mk);
    if (known !== undefined) {
      occl[v] = known;
      continue;
    }
    cand.length = 0;
    const cx = Math.floor(px / cell), cy = Math.floor(py / cell), cz = Math.floor(pz / cell);
    for (let gx = -span; gx <= span; gx++)
      for (let gy = -span; gy <= span; gy++)
        for (let gz = -span; gz <= span; gz++) {
          const l = grid.get(key(cx + gx, cy + gy, cz + gz));
          if (!l) continue;
          for (const j of l) take(j, px, py, pz, yx, yy, yz);
        }
    for (const j of long) take(j, px, py, pz, yx, yy, yz);
    if (!cand.length) {
      memo.set(mk, 0);
      continue;
    }
    let xx = Math.abs(yy) < 0.9 ? 0 : 1, xy = Math.abs(yy) < 0.9 ? 1 : 0, xz = 0;
    const d0 = xx * yx + xy * yy + xz * yz;
    xx -= yx * d0; xy -= yy * d0; xz -= yz * d0;
    const xl = Math.hypot(xx, xy, xz) || 1;
    xx /= xl; xy /= xl; xz /= xl;
    const zx = xy * yz - xz * yy, zy = xz * yx - xx * yz, zz = xx * yy - xy * yx;
    const spin = ((v * 0.61803398875) % 1) * Math.PI * 2;
    const cs = Math.cos(spin), sn = Math.sin(spin);
    let open = 0;
    for (let k = 0; k < rays; k++) {
      const lx = dirs[k * 3] * cs - dirs[k * 3 + 2] * sn, ly = dirs[k * 3 + 1], lz = dirs[k * 3] * sn + dirs[k * 3 + 2] * cs;
      const rx = xx * lx + yx * ly + zx * lz, ry = xy * lx + yy * ly + zy * lz, rz = xz * lx + yz * ly + zz * lz;
      let best = 0;
      for (const j of cand) {
        const o = items[j];
        const d1x = rx * maxD, d1y = ry * maxD, d1z = rz * maxD;
        const wx = px - o.ax, wy = py - o.ay, wz = pz - o.az;
        const A = maxD * maxD;
        const E = o.dx * o.dx + o.dy * o.dy + o.dz * o.dz + 1e-12;
        const F = o.dx * wx + o.dy * wy + o.dz * wz;
        const C = d1x * wx + d1y * wy + d1z * wz;
        const Bq = d1x * o.dx + d1y * o.dy + d1z * o.dz;
        const den = A * E - Bq * Bq;
        let t = den > 1e-9 * A * E ? Math.min(1, Math.max(0, (Bq * F - C * E) / den)) : 0;
        let u = (Bq * t + F) / E;
        if (u < 0) {
          u = 0;
          t = Math.min(1, Math.max(0, -C / A));
        } else if (u > 1) {
          u = 1;
          t = Math.min(1, Math.max(0, (Bq - C) / A));
        }
        const qx = wx + d1x * t - o.dx * u, qy = wy + d1y * t - o.dy * u, qz = wz + d1z * t - o.dz * u;
        const rr = o.r0 + (o.r1 - o.r0) * u;
        if (qx * qx + qy * qy + qz * qz >= rr * rr) continue;
        // (A ray leaving from under the element's own root starts inside it: ignored.)
        if (t < 0.02) continue;
        best = 1;
        break;
      }
      open += 1 - best;
    }
    occl[v] = 1 - open / rays;
    memo.set(mk, occl[v]);
  }
  return occl;
}
