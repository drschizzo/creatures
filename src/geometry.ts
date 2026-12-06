import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

const _v = new THREE.Vector3();

export type ColorFn = (t: number, out: THREE.Color) => void;

export interface TubeOptions {
  radial: number;
  /** Colour along the tube, t in [0, 1]. Omit for instanced unit geometry. */
  color?: ColorFn;
  /** Translucency along the tube, t in [0, 1]. */
  thin?: (t: number) => number;
  /** Writes aGrad = t (used by the instanced flesh material). */
  grad?: boolean;
  capStart?: boolean;
  capEnd?: boolean;
  /** Radial displacement factor at a surface point (lumps). */
  bump?: (p: THREE.Vector3) => number;
}

/** Tangent/normal/binormal frames along a polyline, by projecting the previous normal (parallel transport). */
function frames(points: THREE.Vector3[]) {
  const n = points.length;
  const T: THREE.Vector3[] = [];
  const N: THREE.Vector3[] = [];
  const B: THREE.Vector3[] = [];
  for (let i = 0; i < n; i++) {
    const a = points[Math.max(0, i - 1)];
    const b = points[Math.min(n - 1, i + 1)];
    T.push(new THREE.Vector3().subVectors(b, a).normalize());
  }
  const t0 = T[0];
  const ref = Math.abs(t0.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  let prev = new THREE.Vector3().crossVectors(t0, ref).normalize();
  for (let i = 0; i < n; i++) {
    const t = T[i];
    const nn = prev.clone().addScaledVector(t, -prev.dot(t));
    if (nn.lengthSq() < 1e-10) nn.copy(prev);
    nn.normalize();
    N.push(nn);
    B.push(new THREE.Vector3().crossVectors(t, nn).normalize());
    prev = nn;
  }
  return { T, N, B };
}

/**
 * Sweeps a variable-radius tube along points. Rings are welded around the seam so normals are smooth,
 * and the ends are closed with rounded caps.
 */
export function buildTube(points: THREE.Vector3[], radii: number[], opts: TubeOptions): THREE.BufferGeometry {
  const { T, N, B } = frames(points);
  const radial = opts.radial;
  const pos: number[] = [];
  const col: number[] = [];
  const thin: number[] = [];
  const grad: number[] = [];
  const idx: number[] = [];
  const c = new THREE.Color();

  const pushVertex = (p: THREE.Vector3, t: number) => {
    pos.push(p.x, p.y, p.z);
    if (opts.color) {
      opts.color(t, c);
      col.push(c.r, c.g, c.b);
    }
    if (opts.thin) thin.push(opts.thin(t));
    if (opts.grad) grad.push(t);
  };

  // Ring list: (centre, radius, frame index, t). Caps add shrinking rings.
  interface Ring { centre: THREE.Vector3; r: number; f: number; t: number }
  const rings: Ring[] = [];
  const n = points.length;
  const CAP = 5;
  if (opts.capStart) {
    for (let k = CAP; k >= 1; k--) {
      const th = (k / (CAP + 1)) * (Math.PI / 2);
      rings.push({ centre: points[0].clone().addScaledVector(T[0], -radii[0] * Math.sin(th)), r: radii[0] * Math.cos(th), f: 0, t: 0 });
    }
  }
  for (let i = 0; i < n; i++) rings.push({ centre: points[i], r: radii[i], f: i, t: i / (n - 1) });
  if (opts.capEnd) {
    for (let k = 1; k <= CAP; k++) {
      const th = (k / (CAP + 1)) * (Math.PI / 2);
      rings.push({ centre: points[n - 1].clone().addScaledVector(T[n - 1], radii[n - 1] * Math.sin(th)), r: radii[n - 1] * Math.cos(th), f: n - 1, t: 1 });
    }
  }

  const p = new THREE.Vector3();
  for (const ring of rings) {
    const nn = N[ring.f];
    const bb = B[ring.f];
    for (let j = 0; j < radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      _v.copy(nn).multiplyScalar(Math.cos(a)).addScaledVector(bb, Math.sin(a));
      p.copy(ring.centre).addScaledVector(_v, ring.r);
      const k = opts.bump ? 1 + opts.bump(p) : 1;
      p.copy(ring.centre).addScaledVector(_v, ring.r * k);
      pushVertex(p, ring.t);
    }
  }
  for (let r = 0; r < rings.length - 1; r++) {
    for (let j = 0; j < radial; j++) {
      const a = r * radial + j;
      const b = r * radial + ((j + 1) % radial);
      const c2 = (r + 1) * radial + j;
      const d = (r + 1) * radial + ((j + 1) % radial);
      // Counter-clockwise seen from outside, so computed normals point outwards.
      idx.push(a, b, c2, b, d, c2);
    }
  }
  // Pole vertices close the caps.
  if (opts.capEnd) {
    const last = rings[rings.length - 1];
    const tip = points[n - 1].clone().addScaledVector(T[n - 1], radii[n - 1]);
    const pole = pos.length / 3;
    pushVertex(tip, 1);
    const base = (rings.length - 1) * radial;
    for (let j = 0; j < radial; j++) idx.push(base + j, base + ((j + 1) % radial), pole);
  }
  if (opts.capStart) {
    const tip = points[0].clone().addScaledVector(T[0], -radii[0]);
    const pole = pos.length / 3;
    pushVertex(tip, 0);
    for (let j = 0; j < radial; j++) idx.push(j, pole, (j + 1) % radial);
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  if (opts.color) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  if (opts.thin) g.setAttribute('aThin', new THREE.Float32BufferAttribute(thin, 1));
  if (opts.grad) g.setAttribute('aGrad', new THREE.Float32BufferAttribute(grad, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** A lumpy sphere for central bodies, with the same attributes as the tubes. */
export function buildBlob(radius: number, bump: (p: THREE.Vector3) => number, color: (p: THREE.Vector3, out: THREE.Color) => void): THREE.BufferGeometry {
  let g: THREE.BufferGeometry = new THREE.SphereGeometry(radius, 128, 96);
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  g = mergeVertices(g);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  const col = new Float32Array(p.count * 3);
  const thin = new Float32Array(p.count);
  const c = new THREE.Color();
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    v.multiplyScalar(1 + bump(v));
    p.setXYZ(i, v.x, v.y, v.z);
    color(v, c);
    col.set([c.r, c.g, c.b], i * 3);
    thin[i] = 0.15;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aThin', new THREE.BufferAttribute(thin, 1));
  g.computeVertexNormals();
  return g;
}

export interface Lobe { c: THREE.Vector3; r: number }

/** Metaball field of a set of lobes: 1 on the surface, more inside, falling off outside. */
export function lobeField(lobes: Lobe[], x: number, y: number, z: number): number {
  let f = 0;
  for (const l of lobes) {
    const dx = x - l.c.x, dy = y - l.c.y, dz = z - l.c.z;
    const q = (l.r * l.r) / (dx * dx + dy * dy + dz * dz + 1e-9);
    f += q * q;
  }
  return f;
}

/**
 * A body made of blended balls (metaballs), for shapes with lobes, buds and arms instead of one
 * lumpy sphere. The surface is the outermost crossing of each ray from the origin, so one ball
 * must contain the origin and whatever hides behind another lobe is simply left out — nothing
 * to scatter elements on inside the body.
 */
export function buildLobes(lobes: Lobe[], bump: (p: THREE.Vector3) => number, color: (p: THREE.Vector3, out: THREE.Color) => void): THREE.BufferGeometry {
  let g: THREE.BufferGeometry = new THREE.SphereGeometry(1, 176, 128);
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  g = mergeVertices(g);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  const col = new Float32Array(p.count * 3);
  const thin = new Float32Array(p.count);
  const c = new THREE.Color();
  const v = new THREE.Vector3();
  let far = 0, small = Infinity;
  for (const l of lobes) {
    far = Math.max(far, l.c.length() + l.r);
    small = Math.min(small, l.r);
  }
  far *= 1.25;
  const step = small * 0.2;
  const field = (x: number, y: number, z: number) => lobeField(lobes, x, y, z);
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    let t = far;
    while (t > step && field(v.x * t, v.y * t, v.z * t) < 1) t -= step;
    let lo = t, hi = t + step;
    for (let k = 0; k < 10; k++) {
      const mid = (lo + hi) / 2;
      if (field(v.x * mid, v.y * mid, v.z * mid) >= 1) lo = mid;
      else hi = mid;
    }
    v.multiplyScalar(lo);
    v.multiplyScalar(1 + bump(v));
    p.setXYZ(i, v.x, v.y, v.z);
    color(v, c);
    col.set([c.r, c.g, c.b], i * 3);
    thin[i] = 0.15;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aThin', new THREE.BufferAttribute(thin, 1));
  g.computeVertexNormals();
  return g;
}

export interface SheetOptions {
  /** Centreline of the sheet in plan (x, z), from one free edge to the other. */
  line: [number, number][];
  /** Height of the rim along the centreline (0..1). */
  top: (u: number) => number;
  bottom: number;
  /** Thickness of the sheet. */
  wall: number;
  /** Plan position at height y of the centreline point (x, z): flare, lean. */
  place: (x: number, z: number, y: number, out: THREE.Vector3) => THREE.Vector3;
  color: THREE.Color;
  rows?: number;
}

/**
 * One thin sheet standing on its edge and folded in plan (a meander, a curl): both faces, a
 * rounded rim along the top and rounded free edges at both ends, as a single closed skin. The
 * horizontal section is the outline of the centreline thickened by the wall (a very long, bent
 * stadium); over the rim the outline shrinks onto the centreline as it rises, which rounds the
 * top everywhere, ends included.
 */
export function buildSheet(o: SheetOptions): THREE.BufferGeometry {
  const M = o.line.length - 1;
  const rows = o.rows ?? 44;
  const LIP = 5, END = 6;
  // Unit normals of the centreline (in plan).
  const nx: number[] = [], nz: number[] = [];
  for (let j = 0; j <= M; j++) {
    const a = o.line[Math.max(0, j - 1)], b = o.line[Math.min(M, j + 1)];
    const tx = b[0] - a[0], tz = b[1] - a[1];
    const l = Math.hypot(tx, tz) || 1;
    nx.push(-tz / l);
    nz.push(tx / l);
  }
  // Outline: front face, round the far edge, back face, round the near edge.
  const outline: { j: number; dx: number; dz: number }[] = [];
  for (let j = 0; j <= M; j++) outline.push({ j, dx: nx[j], dz: nz[j] });
  for (let e = 1; e < END; e++) {
    const a = (e / END) * Math.PI, c = Math.cos(a), s = Math.sin(a);
    // Turning from +n to −n through the tangent (pointing away from the sheet).
    outline.push({ j: M, dx: nx[M] * c + nz[M] * s, dz: nz[M] * c - nx[M] * s });
  }
  for (let j = M; j >= 0; j--) outline.push({ j, dx: -nx[j], dz: -nz[j] });
  for (let e = 1; e < END; e++) {
    const a = (e / END) * Math.PI, c = Math.cos(a), s = Math.sin(a);
    outline.push({ j: 0, dx: -nx[0] * c - nz[0] * s, dz: -nz[0] * c + nx[0] * s });
  }
  const K = outline.length;
  const pos: number[] = [], col: number[] = [], idx: number[] = [];
  const v = new THREE.Vector3();
  // Both edges are rounded: a lip below the bottom as over the top.
  const R = LIP + rows + LIP;
  for (let rr = 0; rr <= R; rr++)
    for (let k = 0; k < K; k++) {
      const q = outline[k];
      const top = o.top(q.j / M);
      const r = rr - LIP;
      let y: number, off: number;
      if (r < 0) {
        const a = (-r / LIP) * (Math.PI / 2);
        y = o.bottom - (o.wall / 2) * Math.sin(a);
        off = (o.wall / 2) * Math.cos(a);
      } else if (r <= rows) {
        y = o.bottom + ((top - o.bottom) * r) / rows;
        off = o.wall / 2;
      } else {
        const a = ((r - rows) / LIP) * (Math.PI / 2);
        y = top + (o.wall / 2) * Math.sin(a);
        off = (o.wall / 2) * Math.cos(a);
      }
      o.place(o.line[q.j][0], o.line[q.j][1], y, v);
      pos.push(v.x + q.dx * off, y, v.z + q.dz * off);
      col.push(o.color.r, o.color.g, o.color.b);
    }
  for (let r = 0; r < R; r++)
    for (let k = 0; k < K; k++) {
      const a = r * K + k, b = r * K + ((k + 1) % K), c = a + K, d = b + K;
      idx.push(a, c, b, b, c, d);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aThin', new THREE.Float32BufferAttribute(new Array(pos.length / 3).fill(0.03), 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  // Outwards: on the front face the normal follows the centreline's normal.
  const probe = (LIP + Math.floor(rows / 2)) * K + Math.floor(M / 2);
  const na = g.getAttribute('normal');
  const mid = outline[Math.floor(M / 2)];
  if (na.getX(probe) * mid.dx + na.getZ(probe) * mid.dz < 0) {
    const ix = g.getIndex()!.array as Uint32Array | Uint16Array;
    for (let t = 0; t < ix.length; t += 3) [ix[t + 1], ix[t + 2]] = [ix[t + 2], ix[t + 1]];
    g.computeVertexNormals();
  }
  return g;
}
