import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildTube, frames } from '../../geometry';
import { anyPerpendicular, lerpColor, type Builder } from '../builder';

/**
 * A head on a stalk, shingled with nacre scales (film 0:58): overlapping discs held by one edge,
 * all lying the same way like the scales of a cone, a patch of them dark; the stalk below is
 * paved with beads of two colours.
 *
 * Looked at closely the film's scales are the heads of small pins: a disc at the end of a stem,
 * sown without order and standing at different heights, which is what lets them overlap. They
 * are not simulated: each is placed only where it clears the others (see below), and nothing
 * flexible is planted among them.
 */
export function buildEcailles(b: Builder) {
  const { rng, pal } = b;
  const H = rng.range(4.2, 5) * b.trait(1, 0.7, 1.2);
  const lean = rng.range(-0.9, 0.9), sway = rng.range(0.25, 0.6), ph = rng() * 6.28;
  const head = rng.range(0.9, 1.05) * b.trait(1, 0.8, 1.25), stalk = head * rng.range(0.34, 0.42) * b.trait(1, 0.8, 1.3);
  const neck = rng.range(0.5, 0.6);
  const N = 240;
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    pts.push(new THREE.Vector3(lean * t * t + sway * Math.sin(t * 4 + ph), (t - 0.5) * H, 0.6 * sway * Math.cos(t * 3 + ph)));
  }
  // Stalk, then the head: an egg that closes to a small crown.
  const radius = (t: number) => {
    if (t < neck) return stalk * (1.15 - 0.15 * Math.sin((t / neck) * Math.PI));
    const u = (t - neck) / (1 - neck);
    return stalk * (1 - 0.7 * u * u * u) + (head - stalk) * Math.pow(Math.sin(Math.PI * Math.pow(u, 0.72)), 0.75) * (1 - 0.1 * u) + 0.1 * head * u * 0;
  };
  const radii = pts.map((_, i) => Math.max(radius(i / N), stalk * 0.35));
  // The wave starts at the crown of the head and runs down the stalk.
  b.addSpine([...pts].reverse());
  const dark = pal.p4;
  b.pushBody(buildTube(pts, radii, { radial: 48, // (Under the scales the body shows in the gaps between neighbours, cut straight by the
      // discs entering it: near black there it drew hard dark trapezia, so it takes a shadowed
      // nacre tone on the head.)
      color: (t, out) => out.copy(dark).lerp(pal.p1, 0.55 * THREE.MathUtils.smoothstep(t, neck, neck + 0.08)).multiplyScalar(0.6), thin: () => 0.03, capStart: true, capEnd: true }));
  const body = mergeGeometries(b.body);
  const { T } = frames(pts);

  // ----- the scales: discs on stems, sown at random and stood at different heights -----
  // Every stem leans the same way from the surface (up and out), its disc square to it, so the
  // discs lie in near-parallel planes and can overlap like shingles. Each new one tries a few
  // sizes and stem lengths and keeps the first that touches nothing already standing (disc
  // against disc, disc against stem), in the three poses of the nod (flap, waves.ts); failing
  // all, it is left out.
  const D0 = (0.245 / Math.sqrt(b.p.density)) * (0.75 + 0.25 * b.p.elementSize);
  const LEAN = 0.62, NOD = 0.2, OFFSET = 0.3;
  const white = new THREE.Color(1, 1, 1);
  interface Tack { root: THREE.Vector3; x: THREE.Vector3; y: THREE.Vector3; z: THREE.Vector3; d: number; len: number }
  const laid: Tack[] = [];
  const POSES = [0, NOD * 0.5, NOD];
  const ax = new THREE.Vector3(), c1 = new THREE.Vector3(), c2 = new THREE.Vector3(), n1 = new THREE.Vector3(), n2 = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), q = new THREE.Vector3(), rel = new THREE.Vector3();
  /**
   * A tack in a pose of the nod (the stem turned about z): the end of its stem, the centre of its
   * disc (set off down the slope from the stem, primitives.ts) and the disc's normal.
   */
  const pose = (k: Tack, lift: number, centre: THREE.Vector3, normal: THREE.Vector3, end: THREE.Vector3) => {
    normal.copy(k.y).multiplyScalar(Math.cos(lift)).addScaledVector(k.x, -Math.sin(lift));
    end.copy(k.root).addScaledVector(normal, k.len);
    centre.copy(end).addScaledVector(k.x, OFFSET * k.d * Math.cos(lift)).addScaledVector(k.y, OFFSET * k.d * Math.sin(lift));
  };
  /** Distance from a point to a disc (centre c, normal n, radius r). */
  const toDisc = (pt: THREE.Vector3, c: THREE.Vector3, n: THREE.Vector3, r: number) => {
    const off = rel.subVectors(pt, c).dot(n);
    return Math.hypot(Math.max(0, Math.sqrt(Math.max(0, rel.lengthSq() - off * off)) - r), off);
  };
  const RIM = 14;
  const apart = (u: Tack, v: Tack) => {
    const ru = 0.5 * u.d, rv = 0.5 * v.d;
    // (A disc is 0.07 of its stem thick; the room kept between two faces is a tenth of a scale.)
    const room = 0.035 * (u.len + v.len) + 0.06 * D0;
    // (Too far for anything of one to reach anything of the other, whatever the pose.)
    if (u.root.distanceTo(v.root) > u.len + 1.6 * ru + v.len + 1.6 * rv + room) return true;
    for (const lift of POSES) {
      pose(u, lift, c1, n1, e1);
      pose(v, lift, c2, n2, e2);
      if (c1.distanceTo(c2) > ru + rv + room && c1.distanceTo(v.root) > ru + v.len + room && c2.distanceTo(u.root) > rv + u.len + room) continue;
      // Rim of each against the face of the other, and against its stem.
      for (let side = 0; side < 2; side++) {
        const [a2, cA, nA, rA, bT, cB, nB, rB, eB] = side ? ([v, c2, n2, rv, u, c1, n1, ru, e1] as const) : ([u, c1, n1, ru, v, c2, n2, rv, e2] as const);
        ax.crossVectors(nA, a2.z).normalize();
        for (let k = 0; k <= RIM; k++) {
          const ang = (k / RIM) * Math.PI * 2;
          q.copy(cA);
          if (k < RIM) q.addScaledVector(ax, Math.cos(ang) * rA).addScaledVector(a2.z, Math.sin(ang) * rA);
          if (toDisc(q, cB, nB, rB) < room) return false;
        }
        // The stem of B, from its root to its disc, against the disc of A.
        for (let k = 0; k <= 6; k++) {
          q.copy(bT.root).lerp(eB, k / 6);
          if (toDisc(q, cA, nA, rA) < 0.06 * bT.d + 0.05 * D0) return false;
        }
      }
    }
    return true;
  };
  /** Height of a point over the body (the tube taken as the balls strung along its path). */
  const overBody = (pt: THREE.Vector3) => {
    const i0 = Math.round(THREE.MathUtils.clamp(pt.y / H + 0.5, 0, 1) * N);
    let h = Infinity;
    for (let j = Math.max(0, i0 - 12); j <= Math.min(N, i0 + 12); j += 2) h = Math.min(h, pt.distanceTo(pts[j]) - radii[j]);
    return h;
  };
  /** The rim of a tack's disc stays out of the body in every pose. */
  const offBody = (k: Tack) => {
    for (const lift of POSES) {
      pose(k, lift, c1, n1, e1);
      ax.crossVectors(n1, k.z).normalize();
      for (let j = 0; j < RIM; j++) {
        const ang = (j / RIM) * Math.PI * 2;
        q.copy(c1).addScaledVector(ax, Math.cos(ang) * 0.5 * k.d).addScaledVector(k.z, Math.sin(ang) * 0.5 * k.d);
        if (overBody(q) < 0.04 * k.len + 0.006) return false;
      }
    }
    return true;
  };
  const headFrom = pts[Math.round((neck + 0.04) * N)].y;
  let lowest = Infinity;
  const down = new THREE.Vector3(), flow = new THREE.Vector3(), yy = new THREE.Vector3(), xx = new THREE.Vector3();
  const sown = b.scatter(body, (pt) => (pt.y > headFrom ? D0 * 0.36 : 0), D0 * 0.36);
  for (const { p, n } of sown) {
    const t = THREE.MathUtils.clamp(p.y / H + 0.5, 0, 1), i = Math.round(t * N);
    // The way down the surface, then the stem: leaning up from the normal.
    down.copy(T[i]).negate();
    flow.copy(down).addScaledVector(n, -down.dot(n));
    // (On the very crown there is no way down: any will do, the discs lie flat there.)
    if (flow.lengthSq() < 1e-4) flow.copy(anyPerpendicular(n, rng));
    flow.normalize();
    // Leaning on the flanks, lying flatter and flatter towards the crown, where the surface
    // faces up: stems leaning up there all made for the same point, and the crown stayed bald.
    const lean = LEAN * THREE.MathUtils.clamp(1.15 + 1.1 * down.dot(n), 0.12, 1) + rng.range(-0.07, 0.07);
    yy.copy(n).multiplyScalar(Math.cos(lean)).addScaledVector(flow, -Math.sin(lean));
    xx.copy(flow).multiplyScalar(Math.cos(lean)).addScaledVector(n, Math.sin(lean));
    const root = p.clone().addScaledVector(n, -D0 * 0.04);
    let made: Tack | null = null;
    const near = laid.filter((k) => k.root.distanceToSquared(root) < (D0 * 3.6) ** 2);
    // Largest first, and for each size the stem lengths in a shuffled spread of eight.
    const first = rng() * 8;
    for (const size of [rng.range(1, 1.25), rng.range(0.78, 0.95), 0.62, 0.46, 0.34]) {
      for (let attempt = 0; attempt < 5 && !made; attempt++) {
        const len = D0 * (0.16 + 0.55 * (((first + attempt * 3) % 8) + rng()) / 8);
        const tack: Tack = { root, x: xx.clone(), y: yy.clone(), z: new THREE.Vector3().crossVectors(xx, yy), d: D0 * size, len };
        if (offBody(tack) && near.every((k) => apart(tack, k))) made = tack;
      }
      if (made) break;
    }
    if (!made) continue;
    laid.push(made);
    lowest = Math.min(lowest, p.y);
    // A dark patch low on one side of the head, as if the nacre had been dipped.
    const dip = THREE.MathUtils.smoothstep(0.7 * b.fbm(p, 0.4, 3) + 0.9 * (0.4 - (t - neck) / (1 - neck)), 0.05, 0.2);
    const pearl = b.vary(lerpColor(pal.p1, pal.p3, rng.range(0, 0.7)), 0.02);
    const base = lerpColor(lerpColor(pearl, pal.p4, 0.25), dark, dip);
    const tip = lerpColor(lerpColor(pearl, white, 0.5), lerpColor(dark, pal.p3, 0.12), dip);
    b.add('tack', root, made.y, made.x, made.d, made.len, base, tip, 0.7);
  }

  // ----- the stalk: beads of two colours in patches, clear of the lowest ring of scales -----
  const s = 0.115 / Math.sqrt(b.p.density);
  b.coatDepth = s;
  // Beads come up under the lowest scales, each kept only if it clears every disc and stem in
  // the three poses (tools/scalecheck.js counted scales through beads when a height alone decided).
  const limit = lowest - D0 * 0.35, under = lowest + D0 * 0.3;
  const clears = (c: THREE.Vector3, radius: number) => {
    for (const k of laid) {
      if (k.root.distanceToSquared(c) > (1.3 * k.d + k.len + radius) ** 2) continue;
      for (const lift of POSES) {
        pose(k, lift, c1, n1, e1);
        if (toDisc(c, c1, n1, 0.5 * k.d) < radius + 0.05 * k.len + 0.012) return false;
        for (let j = 0; j <= 5; j++) if (q.copy(k.root).lerp(e1, j / 5).distanceTo(c) < radius + 0.06 * k.d + 0.008) return false;
      }
    }
    return true;
  };
  const moss = pal.p2;
  for (const { p: q, n, gap } of b.scatter(body, (q) => (q.y < limit ? s * (1 + 0.45 * b.n3(q, 0.9, 14)) : q.y < under ? s * 0.5 : 0), s * 0.5)) {
    const size = gap * rng.range(1.1, 1.22);
    const root = q.clone().addScaledVector(n, -s * 0.12);
    if (!clears(root.clone().addScaledVector(n, 0.32 * size), 0.5 * size)) continue;
    const zone = b.fbm(q, 0.8, 6) + 0.4 * (q.y - limit + 1);
    const c = b.vary(zone > 0.1 ? dark : moss, 0.03);
    b.addUniform('bead', root, n, anyPerpendicular(n, rng), size, c.clone().multiplyScalar(0.8), lerpColor(c, zone > 0.1 ? pal.p3 : pal.p1, 0.18), 0.8);
  }
}
