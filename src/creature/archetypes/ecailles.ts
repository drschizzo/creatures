import * as THREE from 'three';
import { buildTube, frames } from '../../geometry';
import { SHINGLES, shingleBottom, shingleHalf, shingleTop, type ShingleShape } from '../../primitives';
import { UP, type Builder } from '../builder';
import { SHINGLE_FLAP } from '../kinds';

/**
 * Scaled creatures: one or more shoots (tubes of varying girth round a curved axis) clad in
 * overlapping scales, laid like the tiles of a pine cone, an artichoke or a pangolin's tail.
 *
 * - Forms (by the seed): a cone on a short stem, a club on a long swaying stalk, a fern crozier
 *   curling on itself, or a bunch of cones springing from one knot.
 * - Scales sit on a Fibonacci lattice of each shoot (the golden angle round it, equal shares of
 *   area along it), so they run in the crossing spirals of grown things. The shares are weighted
 *   by a size that follows the girth: small scales on stems and tips, large ones on the bellies.
 * - Each scale is held by its root and points towards the free end of its shoot, lifted off the
 *   skin by a few degrees: it covers the roots of the ones ahead of it, which lie under it.
 * - Nothing is simulated. Every scale is placed only where it clears the skin and every scale
 *   already standing, in the poses of the lift it nods by (flap, waves.ts) with its neighbours a
 *   little out of step; failing at full size, smaller sizes are tried, then it is left out.
 */
type ScaleKind = 'scale' | 'scaleP' | 'scaleK';
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
/** Scale length over the lattice's spacing (the square root of the share of area of a scale). */
const OVERLAP = 1.85;
/** Largest lift of a scale about its root (flap, waves.ts: amplitude × (1 + 0.75 + 0.25)). */
const LIFT_MAX = 2 * SHINGLE_FLAP;
/** How fast the lift changes from one place to the next (per world unit, its steepest). */
const LIFT_GRADIENT = 2.5 * SHINGLE_FLAP;

interface Shoot {
  pts: THREE.Vector3[];
  r: number[];
  /** Arc length at each point, and dr/ds. */
  s: number[];
  dr: number[];
  T: THREE.Vector3[];
  N: THREE.Vector3[];
  B: THREE.Vector3[];
  /** Scale length at t (world units, before the slider). */
  size: (t: number) => number;
  /** Lift of the scales off the skin at t (radians). */
  lift: (t: number) => number;
  kind: (t: number) => ScaleKind;
  /** Colour of the scales along the shoot, before the pattern. */
  tone: (t: number) => THREE.Color;
  /** Bounding sphere (for the skin test of other shoots). */
  centre: THREE.Vector3;
  reach: number;
}

interface Laid {
  root: THREE.Vector3;
  x: THREE.Vector3;
  y: THREE.Vector3;
  z: THREE.Vector3;
  len: number;
  sh: ShingleShape;
}

/**
 * Colours mixed as they look (in sRGB), not in linear light: there a half-way mix of cream and
 * charcoal still reads as cream, and the patterns washed out.
 */
const lerpColor = (a: THREE.Color, b: THREE.Color, t: number) =>
  a.clone().convertLinearToSRGB().lerp(b.clone().convertLinearToSRGB(), THREE.MathUtils.clamp(t, 0, 1)).convertSRGBToLinear();

const smax = (a: number, b: number, k: number) => 0.5 * (a + b + Math.sqrt((a - b) * (a - b) + k * k));
/** An egg / cone profile: 0 at both ends, widest at u = 0.5^(1/a), pointed at u = 1. */
const egg = (u: number, a: number, full: number) => (u <= 0 || u >= 1 ? 0 : Math.pow(Math.sin(Math.PI * Math.pow(u, a)), full));

function makeShoot(pts: THREE.Vector3[], r: number[], o: Pick<Shoot, 'size' | 'lift' | 'kind' | 'tone'>): Shoot {
  const { T, N, B } = frames(pts);
  const s = [0];
  for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + pts[i].distanceTo(pts[i - 1]));
  const dr = r.map((_, i) => {
    const a = Math.max(0, i - 1), b = Math.min(r.length - 1, i + 1);
    return THREE.MathUtils.clamp((r[b] - r[a]) / Math.max(s[b] - s[a], 1e-6), -25, 25);
  });
  const box = new THREE.Box3().setFromPoints(pts);
  const centre = box.getCenter(new THREE.Vector3());
  const reach = box.getSize(new THREE.Vector3()).length() / 2 + Math.max(...r);
  return { pts, r, s, dr, T, N, B, centre, reach, ...o };
}

export function buildEcailles(b: Builder) {
  const { rng, pal } = b;
  const form = (['cone', 'cone', 'club', 'club', 'crozier', 'crozier', 'bunch'] as const)[b.p.seed % 7];
  const white = new THREE.Color(1, 1, 1);
  // Scale size for the slider and density (the coat's scale, as for the other creatures).
  const L0 = (0.36 / Math.sqrt(b.p.density)) * (0.7 + 0.3 * b.p.elementSize) * b.trait(1, 0.75, 1.3);
  const lift0 = rng.range(0.34, 0.46) * b.trait(1, 0.8, 1.35);
  // (Relief: slow swellings only — a fast ripple makes hollows where no scale can lie.)
  const wob = 0.035 * b.p.lumpiness;
  // Colours: a deep tone at the foot, the main one on the bellies, the accent at the tips.
  const deep = lerpColor(pal.p2, pal.p4, rng.range(0.2, 0.55));
  const main = lerpColor(pal.p1, pal.p3, rng.range(0, 0.35));
  const accent = lerpColor(pal.p3, pal.p1, rng.range(0, 0.3));
  const toneAlong = (from: number, to: number) => (t: number) =>
    lerpColor(lerpColor(deep, main, THREE.MathUtils.smoothstep(t, from, to)), accent, 0.55 * THREE.MathUtils.smoothstep(t, 0.82, 1));
  const shapes: ScaleKind[] = ['scale', 'scaleP', 'scaleK'];
  const shoots: Shoot[] = [];
  const M = 260;

  if (form === 'cone' || form === 'club') {
    // A stem rising into an egg that closes to a point, the axis leaning and swaying a little.
    const club = form === 'club';
    const H = (club ? rng.range(5, 5.8) : rng.range(4.2, 4.8)) * b.trait(1, 0.8, 1.2);
    const R = (club ? rng.range(0.85, 1) : rng.range(1.05, 1.25)) * b.trait(1, 0.8, 1.25);
    const t1 = club ? rng.range(0.4, 0.5) : rng.range(0.08, 0.16);
    const rs = R * (club ? rng.range(0.28, 0.34) : rng.range(0.2, 0.26));
    const a = rng.range(0.52, 0.8), full = rng.range(0.6, 0.85);
    const lean = rng.range(-0.5, 0.5), sway = club ? rng.range(0.3, 0.6) : rng.range(0.1, 0.25), ph = rng() * 6.28;
    const pts: THREE.Vector3[] = [], r: number[] = [];
    for (let i = 0; i <= M; i++) {
      const t = i / M;
      pts.push(new THREE.Vector3(lean * t * t + sway * Math.sin(t * 3.4 + ph) * (1 - 0.6 * t), (t - 0.5) * H, 0.6 * sway * Math.cos(t * 2.7 + ph)));
      const stem = rs * Math.sqrt(Math.min(1, t / 0.025)) * (1 - 0.15 * t);
      const head = R * egg((t - t1) / (1 - t1), a, full) * (1 + wob * Math.sin(t * 6 + ph));
      r.push(smax(stem, head, R * 0.12));
    }
    const headKind = club ? rng.pick(['scale', 'scale', 'scaleK'] as const) : rng.pick(shapes);
    shoots.push(
      makeShoot(pts, r, {
        // The stem's own scales are slender bracts; the head's are its chosen kind.
        kind: (t) => (t < t1 + 0.04 ? 'scaleP' : headKind),
        size: (t) => 0.28 + 0.72 * Math.pow(Math.min(1, r[Math.round(t * M)] / R), 0.8),
        // Flared at the foot like a skirt, lying flatter on the belly, gathered at the tip.
        lift: (t) => lift0 * (1 + 0.5 * (1 - THREE.MathUtils.smoothstep(t, 0, 0.08)) + 0.7 * THREE.MathUtils.smoothstep(t, 0.9, 1)),
        tone: toneAlong(t1 - 0.1, t1 + 0.25),
      }),
    );
  } else if (form === 'crozier') {
    // A stem that curls over into a fiddlehead: its curvature follows its girth (r κ = q), which
    // thins at a steady rate, so the coil is a logarithmic spiral whose turns stay clear of
    // each other with their scales.
    const R1 = rng.range(0.5, 0.6) * b.trait(1, 0.85, 1.2), stem = rng.range(1.6, 2.6) * b.trait(1, 0.6, 1.4);
    const q = rng.range(0.24, 0.29), taper = rng.range(0.05, 0.065), drift = rng.range(0.1, 0.22) * (rng.chance(0.5) ? 1 : -1);
    const lean = rng.range(-0.35, 0.35), tipR = 0.09;
    const raw: THREE.Vector3[] = [], rr: number[] = [];
    const p = new THREE.Vector3();
    let h = lean, s = 0, turned = 0;
    const ds = 0.01;
    for (;;) {
      const coil = Math.max(0, s - stem);
      const girth = Math.max(tipR, R1 * (1 - 0.06 * Math.min(s, stem) / stem) - taper * coil);
      const foot = Math.sqrt(Math.min(1, s / 0.3));
      raw.push(p.clone());
      rr.push(girth * foot);
      if (girth <= tipR) break;
      const k = (q * THREE.MathUtils.smoothstep(s, stem - 0.5, stem + 0.9)) / girth;
      h += k * ds;
      turned += k * ds;
      p.x += Math.sin(h) * ds;
      p.y += Math.cos(h) * ds;
      p.z += drift * k * ds * R1;
      s += ds;
      if (turned > 4.2 * Math.PI) break;
    }
    // Round off the tip over its last stretch.
    const close = Math.min(raw.length - 1, Math.round(0.35 / ds));
    for (let i = 0; i < close; i++) rr[rr.length - 1 - i] *= Math.sqrt((i + 0.5) / close);
    // Resampled to M + 1 points, centred.
    const pts: THREE.Vector3[] = [], r: number[] = [];
    for (let i = 0; i <= M; i++) {
      const f = (i / M) * (raw.length - 1), j = Math.min(raw.length - 2, Math.floor(f)), w = f - j;
      pts.push(raw[j].clone().lerp(raw[j + 1], w));
      r.push(rr[j] + (rr[j + 1] - rr[j]) * w);
    }
    const mid = new THREE.Box3().setFromPoints(pts).getCenter(new THREE.Vector3());
    pts.forEach((v) => v.sub(mid));
    const kind = rng.pick(['scaleK', 'scaleK', 'scaleP', 'scale'] as const);
    shoots.push(
      makeShoot(pts, r, {
        kind: () => kind,
        size: (t) => 0.25 + 0.75 * Math.pow(Math.min(1, r[Math.round(t * M)] / R1), 0.85),
        lift: (t) => lift0 * (0.85 + 0.5 * (1 - THREE.MathUtils.smoothstep(t, 0, 0.06))),
        tone: (t) => lerpColor(lerpColor(deep, main, THREE.MathUtils.smoothstep(t, 0.05, 0.4)), accent, 0.6 * THREE.MathUtils.smoothstep(t, 0.6, 1)),
      }),
    );
  } else {
    // A bunch: cones springing from one knot, the first upright, the others round it.
    const count = rng.int(3, 5) + b.traitInt(0, -1, 1);
    const O = new THREE.Vector3(0, -1.3, 0);
    const dirs: THREE.Vector3[] = [];
    const az0 = rng() * 6.28;
    for (let k = 0; k < count; k++) {
      const polar = k === 0 ? rng.range(0, 0.2) : rng.range(1.0, 1.35);
      const az = az0 + (k / Math.max(1, count - 1)) * Math.PI * 2 + rng.range(-0.3, 0.3);
      dirs.push(new THREE.Vector3(Math.sin(polar) * Math.cos(az), Math.cos(polar), Math.sin(polar) * Math.sin(az)));
    }
    dirs.forEach((d, k) => {
      const H = (k === 0 ? rng.range(3.2, 3.8) : rng.range(2.2, 3.1)) * b.trait(1, 0.8, 1.2);
      const R = H * rng.range(0.21, 0.26);
      const a = rng.range(0.55, 0.8), full = rng.range(0.6, 0.85), ph = rng() * 6.28;
      // The shoot bends upwards as it grows, like a bunch held in a hand.
      const pts: THREE.Vector3[] = [], r: number[] = [];
      for (let i = 0; i <= M; i++) {
        const t = i / M;
        // (Each springs from a little way out of the knot, so that their feet do not all meet in one point.)
        pts.push(O.clone().addScaledVector(d, 0.25 + H * t).addScaledVector(UP, 0.22 * H * t * t * (1 - d.y)));
        r.push(R * egg(t * 0.94 + 0.06, a, full) * (1 + wob * Math.sin(t * 5 + ph)));
      }
      const kind = rng.pick(shapes);
      shoots.push(
        makeShoot(pts, r, {
          kind: () => kind,
          size: (t) => 0.3 + 0.7 * Math.pow(Math.min(1, r[Math.round(t * M)] / R), 0.8),
          lift: (t) => lift0 * (1 + 0.6 * THREE.MathUtils.smoothstep(t, 0.88, 1)),
          tone: toneAlong(0.05, 0.4),
        }),
      );
    });
  }

  // ----- the bodies -----
  for (const sh of shoots) {
    b.addSpine(sh.pts);
    b.pushBody(
      buildTube(sh.pts, sh.r.map((x) => Math.max(x, 0.004)), {
        radial: 48,
        // Seen only in the gaps between scales, as shadow: the deep tone, darkened.
        color: (t, out) => out.copy(lerpColor(deep, pal.p4, 0.6)).multiplyScalar(0.35),
        thin: () => 0.03,
        capStart: true,
        capEnd: true,
      }),
    );
  }

  // ----- the skin test: height of a point over the skin of the shoots -----
  const rel = new THREE.Vector3();
  /** Height over one shoot: in the plane of the ring through the point, its distance from the ring's circle, slope corrected. */
  const overShoot = (sh: Shoot, p: THREE.Vector3, from = 0, to = M) => {
    let best = Infinity;
    let prev = rel.subVectors(p, sh.pts[from]).dot(sh.T[from]);
    for (let j = from; j < to; j++) {
      const next = rel.subVectors(p, sh.pts[j + 1]).dot(sh.T[j + 1]);
      if (prev >= 0 && next < 0) {
        const w = prev / (prev - next);
        const c = sh.pts[j].clone().lerp(sh.pts[j + 1], w);
        const rad = Math.sqrt(Math.max(0, p.distanceToSquared(c) - 0));
        const r = sh.r[j] + (sh.r[j + 1] - sh.r[j]) * w, d = sh.dr[j] + (sh.dr[j + 1] - sh.dr[j]) * w;
        const h = (rad - r) / Math.sqrt(1 + d * d);
        if (Math.abs(h) < Math.abs(best)) best = h;
      }
      prev = next;
    }
    // Beyond the ends: from the end points.
    if (from === 0) best = Math.min(best, p.distanceTo(sh.pts[0]) - sh.r[0]);
    if (to === M) best = Math.min(best, p.distanceTo(sh.pts[M]) - sh.r[M]);
    return best;
  };
  const overSkin = (p: THREE.Vector3, own: Shoot, j: number) => {
    let h = overShoot(own, p, Math.max(0, j - 40), Math.min(M, j + 40));
    for (const sh of shoots) if (sh !== own && p.distanceTo(sh.centre) < sh.reach + 0.5) h = Math.min(h, overShoot(sh, p));
    return h;
  };

  // ----- the clearance test between scales -----
  // Points over each shape's two faces and its rim, in its own frame (unit length).
  const samples = new Map<ShingleShape, { all: THREE.Vector3[]; under: THREE.Vector3[] }>();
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
    samples.set(sh, { all, under });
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
    for (const v of samples.get(B.sh)!.all) {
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
  const clash = (A: Laid, B: Laid) => {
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
  };

  // ----- the lattice, and the scales laid on it -----
  const laid: Laid[] = [];
  const cell = L0 * 1.2;
  const grid = new Map<string, number[]>();
  const keyOf = (v: THREE.Vector3) => `${Math.floor(v.x / cell)},${Math.floor(v.y / cell)},${Math.floor(v.z / cell)}`;
  const near = (v: THREE.Vector3, reach: number) => {
    const out: Laid[] = [];
    const r = Math.ceil(reach / cell);
    const cx = Math.floor(v.x / cell), cy = Math.floor(v.y / cell), cz = Math.floor(v.z / cell);
    for (let x = cx - r; x <= cx + r; x++) for (let y = cy - r; y <= cy + r; y++) for (let z = cz - r; z <= cz + r; z++) grid.get(`${x},${y},${z}`)?.forEach((i) => out.push(laid[i]));
    return out;
  };
  // A pattern over the scales: along the spirals of the lattice, dipped (dark below a ragged
  // line), in rings, in patches, or dark scales with bright edges. Its colour is whichever of the
  // palette's stands out most from the main tone (or the next one).
  const pattern = rng.pick(['spiral', 'spiral', 'dipped', 'rings', 'patches', 'rims'] as const);
  const lum = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const contrast = [pal.p4, pal.p2, pal.p3, accent].sort((u, v) => Math.abs(lum(v) - lum(main)) - Math.abs(lum(u) - lum(main)));
  const stripe = rng.chance(0.7) ? contrast[0] : contrast[1];
  const dipAt = rng.range(0.3, 0.55), ringFreq = rng.range(3, 5.5);
  const radial = new THREE.Vector3(), Tt = new THREE.Vector3();
  let tried = 0, shrunk = 0, dropped = 0;
  stats.skin = stats.clash = 0;
  let coat = 0;
  // Pearls at the tips of the shoots, where the lattice closes on a point and no scale fits:
  // set first, the scales keep clear of them.
  const pearls: { c: THREE.Vector3; r: number }[] = [];
  for (const sh of shoots) {
    // (As large as the tip it closes, at least.)
    let rad = 0.4 * L0 * Math.max(sh.size(1), 0.4), at = 0, j = M - 1;
    for (let it = 0; it < 3; it++) {
      at = sh.s[M] - 0.55 * rad;
      j = M - 1;
      while (j > 0 && sh.s[j] > at) j--;
      rad = Math.min(Math.max(rad, 1.15 * sh.r[j]), 0.6 * L0);
    }
    const c = sh.pts[j].clone().addScaledVector(sh.T[j], at - sh.s[j]);
    pearls.push({ c, r: rad });
    const d = sh.T[M].clone();
    b.addUniform('pearl', c.clone().addScaledVector(d, -0.32 * 2 * rad), d, sh.N[M], 2 * rad, lerpColor(accent, main, 0.4), lerpColor(accent, white, 0.3), 0.7);
  }
  for (const sh of shoots) {
    // Cumulative share of the lattice along the shoot: area over the square of the scale's spacing.
    const W = [0];
    for (let j = 0; j < M; j++) {
      const ds = sh.s[j + 1] - sh.s[j], rm = 0.5 * (sh.r[j] + sh.r[j + 1]), d = 0.5 * (sh.dr[j] + sh.dr[j + 1]);
      const space = (L0 * sh.size((j + 0.5) / M)) / OVERLAP;
      W.push(W[j] + (ds * 2 * Math.PI * rm * Math.sqrt(1 + d * d)) / (space * space));
    }
    const count = Math.floor(W[M]);
    const theta0 = rng() * 6.28;
    // First the lattice: the point, its normal and the way down the meridian for every index.
    const nodes: { j: number; t: number; r: number; p: THREE.Vector3; n: THREE.Vector3; flow: THREE.Vector3 }[] = [];
    let j = 0;
    for (let i = 0; i < count; i++) {
      const target = i + 0.5;
      while (j < M - 1 && W[j + 1] < target) j++;
      const f = THREE.MathUtils.clamp((target - W[j]) / Math.max(W[j + 1] - W[j], 1e-9), 0, 1);
      const theta = theta0 + i * GOLDEN;
      Tt.copy(sh.T[j]).lerp(sh.T[j + 1], f).normalize();
      radial.copy(sh.N[j]).lerp(sh.N[j + 1], f).multiplyScalar(Math.cos(theta)).addScaledVector(rel.copy(sh.B[j]).lerp(sh.B[j + 1], f), Math.sin(theta));
      radial.addScaledVector(Tt, -radial.dot(Tt)).normalize();
      const r = sh.r[j] + (sh.r[j + 1] - sh.r[j]) * f, d = sh.dr[j] + (sh.dr[j + 1] - sh.dr[j]) * f;
      nodes.push({
        j,
        t: (j + f) / M,
        r,
        p: sh.pts[j].clone().lerp(sh.pts[j + 1], f).addScaledVector(radial, r),
        n: radial.clone().addScaledVector(Tt, -d).normalize(),
        // Down the meridian towards the free end: along the axis, opening or closing with the girth.
        flow: Tt.clone().addScaledVector(radial, d).normalize(),
      });
    }
    // The spirals: the family of parastichies whose neighbours are nearest on the belly (index i
    // and i + F stand side by side along one of the spirals the eye follows).
    let fam = 8, best = Infinity;
    const belly = nodes.reduce((m, nd, i) => (nd.r > nodes[m].r ? i : m), 0);
    for (const F of [3, 5, 8, 13, 21, 34]) {
      let sum = 0, n = 0;
      for (let i = Math.max(0, belly - 30); i < Math.min(nodes.length - F, belly + 30); i++, n++) sum += nodes[i].p.distanceTo(nodes[i + F].p);
      if (n && sum / n < best) (best = sum / n), (fam = F);
    }
    const bands = rng.pick([2, 3, 3, 4]);
    for (let i = 0; i < count; i++) {
      const { j, t, r, p, n: nrm, flow } = nodes[i];
      if (r < 0.01) continue;
      const lift = sh.lift(t) + rng.range(-0.03, 0.03);
      const x = flow.clone().multiplyScalar(Math.cos(lift)).addScaledVector(nrm, Math.sin(lift));
      const y = nrm.clone().multiplyScalar(Math.cos(lift)).addScaledVector(flow, -Math.sin(lift));
      const z = new THREE.Vector3().crossVectors(x, y);
      const kind = sh.kind(t), shape = SHINGLES[kind];
      const full = L0 * sh.size(t);
      const root = p.clone().addScaledVector(nrm, -0.04 * full);
      const around = near(root, 2.2 * full + 0.1);
      const balls = pearls.filter((q) => q.c.distanceTo(root) < q.r + 1.2 * full);
      let made: Laid | null = null;
      for (const k of [1, 0.88, 0.76, 0.64, 0.52]) {
        tried++;
        const cand: Laid = { root, x, y, z, len: full * k, sh: shape };
        // Clear of the skin at rest (the lift only raises it), of the pearls, then of every neighbour.
        let ok = true;
        for (const v of samples.get(shape)!.under) {
          w.copy(root).addScaledVector(x, v.x * cand.len).addScaledVector(y, v.y * cand.len).addScaledVector(z, v.z * cand.len);
          if (overSkin(w, sh, j) < 0.002 + 0.012 * cand.len) {
            ok = false;
            break;
          }
        }
        if (ok && balls.length) {
          for (const lift2 of [0, LIFT_MAX]) {
            pose(cand, lift2, 0);
            for (const v of samples.get(shape)!.all) {
              w.copy(root).addScaledVector(px[0], v.x * cand.len).addScaledVector(py[0], v.y * cand.len).addScaledVector(z, v.z * cand.len);
              if (balls.some((q) => w.distanceTo(q.c) < q.r + 0.008)) ok = false;
            }
          }
        }
        if (!ok) stats.skin++;
        else if (around.some((o) => clash(cand, o))) stats.clash++;
        else {
          made = cand;
          if (k < 1) shrunk++;
          break;
        }
      }
      if (!made) {
        dropped++;
        continue;
      }
      const key = keyOf(root);
      const list = grid.get(key);
      if (list) list.push(laid.length);
      else grid.set(key, [laid.length]);
      laid.push(made);
      coat = Math.max(coat, made.len * (Math.sin(lift) + 0.15));

      // Colour: the tone along the shoot, the pattern, then per scale a darker root and a pale edge.
      let tone = b.vary(sh.tone(t), 0.03);
      let edge = lerpColor(tone, white, 0.25);
      if (pattern === 'spiral') {
        // (Faded out where the scales are small: on the stems and tips the spirals change family.)
        if (i % fam % bands === 0) tone = lerpColor(tone, stripe, 0.85 * THREE.MathUtils.smoothstep(full / L0, 0.45, 0.75));
        edge = lerpColor(tone, white, 0.2);
      } else if (pattern === 'dipped') {
        const k = THREE.MathUtils.smoothstep(dipAt - t + 0.12 * b.fbm(p, 0.7, 5), -0.03, 0.05);
        tone = lerpColor(tone, stripe, 0.9 * k);
        edge = lerpColor(tone, white, 0.2);
      } else if (pattern === 'rings') {
        tone = lerpColor(tone, stripe, 0.85 * THREE.MathUtils.smoothstep(Math.sin(sh.s[j] * ringFreq + theta0), 0.2, 0.7));
        edge = lerpColor(tone, white, 0.2);
      } else if (pattern === 'patches') {
        tone = lerpColor(tone, stripe, 0.9 * THREE.MathUtils.smoothstep(b.fbm(p, 0.55, 5), 0.05, 0.3));
        edge = lerpColor(tone, white, 0.2);
      } else {
        // Dark scales, their free edges bright: each one drawn by its rim.
        edge = lerpColor(tone, white, 0.4);
        tone = lerpColor(tone, stripe, 0.85);
      }
      b.addUniform(kind, root, y, x, made.len, lerpColor(tone, pal.p4, 0.5), edge, 0.6);
    }
  }
  b.coatDepth = Math.max(coat, L0 * 0.2);
  stats.tried = tried;
  stats.laid = laid.length;
  stats.shrunk = shrunk;
  stats.dropped = dropped;
  stats.form = form;
  stats.pattern = pattern;
}

/** What the last build did (debugging: creatureDebug can read it). */
export const stats = { form: '', pattern: '', skin: 0, clash: 0, tried: 0, laid: 0, shrunk: 0, dropped: 0 };
(globalThis as unknown as { ecaillesStats: typeof stats }).ecaillesStats = stats;
