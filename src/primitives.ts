import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Axially symmetric primitives built by revolving a profile (LatheGeometry), the vocabulary of
 * the reference film: open straws, flared trumpets, ball-tipped clubs, beads, coins, bristles.
 *
 * Each profile point carries:
 *  - aGrad: 0 at the root, 1 at the tip (drives the base→tip colour and the sway);
 *  - aShade (vec3): x = painted shade, 1 on the outside, lower inside cavities; y = depth inside
 *    the cavity, which the shader turns into closed-form occlusion (flesh.ts, cavityLight);
 *    z = 1 on the rounded lip.
 *
 * Unless noted, geometry is 1 tall along +Y and 1 wide (radius 0.5), scaled per instance.
 */
/** cav: depth below the rim of the cavity, in inner radii of a square instance (0 outside); lip: 1 on the rounded rim. */
interface ProfilePoint { r: number; y: number; grad: number; shade: number; cav?: number; lip?: number }

export interface Primitive {
  geometry: THREE.BufferGeometry;
  /** Height of the geometry in units of its width, for primitives that must keep their proportions. */
  height: number;
  /** True when instances must be scaled uniformly (balls must stay round). */
  uniform: boolean;
}

function lathe(profile: ProfilePoint[], segments: number): THREE.BufferGeometry {
  const pts = profile.map((p) => new THREE.Vector2(Math.max(p.r, 1e-4), p.y));
  const g = new THREE.LatheGeometry(pts, segments);
  g.deleteAttribute('uv');
  const n = profile.length;
  const count = g.getAttribute('position').count;
  const grad = new Float32Array(count);
  const shade = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const j = i % n;
    grad[i] = profile[j].grad;
    shade.set([profile[j].shade, profile[j].cav ?? 0, profile[j].lip ?? 0], i * 3);
  }
  g.setAttribute('aGrad', new THREE.BufferAttribute(grad, 1));
  g.setAttribute('aShade', new THREE.BufferAttribute(shade, 3));
  return g;
}

/** Adds a rounded lip from (rOut, y) to (rIn, y) going over the top. */
function lip(out: ProfilePoint[], rOut: number, rIn: number, y: number, grad: number, steps = 5, height = 1) {
  const c = (rOut + rIn) / 2;
  const rad = (rOut - rIn) / 2;
  for (let k = 1; k < steps; k++) {
    const a = (k / steps) * Math.PI;
    out.push({ r: c + Math.cos(a) * rad, y: y + Math.sin(a) * rad * height, grad, shade: 1, lip: 1 });
  }
}

/**
 * Open hollow tube, the "straw" seen in most shots. `rings`: how many steps the profile takes up
 * the wall, over the lip and down the bore (fewer for the mesh drawn when the straw is small).
 */
export function straw(wall = 0.2, depth = 0.55, segments = 14, floor = 0.08, rings: [number, number, number] = [6, 7, 5]): Primitive {
  const [nWall, nLip, nBore] = rings;
  const p: ProfilePoint[] = [];
  const top = 0.97;
  const rIn = 0.5 - wall;
  for (let i = 0; i <= nWall; i++) {
    const t = i / nWall;
    p.push({ r: 0.5, y: t * top, grad: t, shade: 1, lip: t === 1 ? 0.7 : 0 });
    // One more ring just under the rim, so the pale lip stays a ring and does not run down the wall.
    if (i === nWall - 1) p.push({ r: 0.5, y: 0.93 * top, grad: 0.93, shade: 1 });
  }
  lip(p, 0.5, rIn, top, 1, nLip, 0.8);
  for (let i = 0; i <= nBore; i++) {
    const t = i / nBore;
    p.push({ r: rIn, y: top - t * depth, grad: 1, shade: THREE.MathUtils.lerp(0.85, floor, Math.pow(t, 0.6)), cav: (t * depth) / rIn, lip: i === 0 ? 0.6 : 0 });
  }
  p.push({ r: 0, y: top - depth, grad: 1, shade: floor * 0.6, cav: depth / rIn });
  return { geometry: lathe(p, segments), height: 1, uniform: false };
}

/**
 * Short tube that flares towards its mouth, the cups of the trunk's heap (film 0:14): narrower at
 * the root (`root` of the mouth's width), the wall opening out at the top like a little trumpet, a
 * thin rounded lip and a shallow bore whose floor stays light (the light gets down a wide, short
 * cup). The cavity depth (`cav`) is measured against the bore's width where it is.
 */
export function cup(root = 0.34, wall = 0.13, depth = 0.3, segments = 14, floor = 0.55, rings: [number, number, number] = [8, 6, 5], flare = 2.1): Primitive {
  const [nWall, nLip, nBore] = rings;
  const top = 0.97;
  const rOut = (y: number) => 0.5 * (root + (1 - root) * Math.pow(Math.max(y, 0) / top, flare));
  const p: ProfilePoint[] = [];
  for (let i = 0; i <= nWall; i++) {
    const t = i / nWall;
    p.push({ r: rOut(t * top), y: t * top, grad: t, shade: 1, lip: t === 1 ? 0.7 : 0 });
    if (i === nWall - 1) p.push({ r: rOut(0.93 * top), y: 0.93 * top, grad: 0.93, shade: 1 });
  }
  lip(p, 0.5, 0.5 - wall, top, 1, nLip, 0.8);
  for (let i = 0; i <= nBore; i++) {
    const t = i / nBore;
    const y = top - t * depth;
    const rIn = Math.max(rOut(y) - wall, 0.05);
    p.push({ r: rIn, y, grad: 1, shade: THREE.MathUtils.lerp(0.9, floor, Math.pow(t, 0.8)), cav: (t * depth) / (0.5 - wall), lip: i === 0 ? 0.6 : 0 });
  }
  p.push({ r: 0, y: top - depth, grad: 1, shade: floor * 0.85, cav: depth / (0.5 - wall) });
  return { geometry: lathe(p, segments), height: 1, uniform: false };
}

/**
 * Conical stem curving up into a deeply ruffled cup, like the purple-rimmed collars of the opening
 * shot. Swept along a bent spine rather than revolved about a straight axis: the stem leaves the
 * root leaning slightly towards +X (the side of the body when the element lies along it), then
 * curls towards −X so the cup opens away from the body. The centre of the cup sits back on the Y
 * axis, so the straight collision capsule root → tip still runs through stem and cup.
 * The bell is gathered into five uneven lobes that wave up and down, petunia-like; its widest
 * point stays near radius 0.5.
 *
 * `aspect` is the length / width the shape is designed for (the bend is only exact at that ratio).
 */
export function trumpet(segments = 30, aspect = 2.8): Primitive {
  const neck = 0.6;
  // Thick enough for the rounded lip to read at the size of a cup on screen.
  const wall = 0.14;
  const radius = (t: number) =>
    t < neck ? 0.17 + 0.1 * (t / neck) : 0.27 + 0.23 * Math.pow((t - neck) / (1 - neck), 1.7);
  // Spine: tangent angle from +Y towards −X, in true proportions (x in widths, y in widths).
  const BEND = 0.8; // rad, how far the cup tips up
  const angle = (t: number, lean: number) => -lean + (BEND + lean) * THREE.MathUtils.smoothstep(t, 0.45, 0.9);
  const STEPS = 200;
  const spine = (lean: number) => {
    const xs = [0], ys = [0];
    for (let i = 1; i <= STEPS; i++) {
      const th = angle((i - 0.5) / STEPS, lean);
      xs.push(xs[i - 1] - Math.sin(th) / STEPS);
      ys.push(ys[i - 1] + Math.cos(th) / STEPS);
    }
    return { xs, ys };
  };
  // Lean that brings the end of the spine back onto the axis (bisection).
  let lo = 0, hi = 0.8;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (spine(mid).xs[STEPS] < 0) lo = mid;
    else hi = mid;
  }
  const lean = (lo + hi) / 2;
  const { xs, ys } = spine(lean);
  const top = 0.93; // height of the rim's centre, in lengths
  const scale = (top * aspect) / ys[STEPS];
  const at = (t: number) => {
    const f = THREE.MathUtils.clamp(t, 0, 1) * STEPS;
    const i = Math.min(STEPS - 1, Math.floor(f)), k = f - i;
    return { x: (xs[i] + (xs[i + 1] - xs[i]) * k) * scale, y: (ys[i] + (ys[i + 1] - ys[i]) * k) * scale, th: angle(t, lean) };
  };

  // Rings: outside from root to rim, over the lip, then down the throat.
  const rings: { t: number; r: number; grad: number; shade: number; lift: number; cav: number; lip: number }[] = [];
  for (let i = 0; i <= 7; i++) {
    const t = (i / 7) * neck;
    rings.push({ t, r: radius(t), grad: (t / neck) * 0.5, shade: 1, lift: 0, cav: 0, lip: 0 });
  }
  for (let i = 1; i <= 10; i++) {
    const t = neck + (i / 10) * (1 - neck);
    rings.push({ t, r: radius(t), grad: 0.5 + 0.5 * (i / 10), shade: 1, lift: 0, cav: 0, lip: i === 10 ? 0.6 : 0 });
  }
  // Thick rounded lip: a half-circle of the wall's thickness from the outer face to the throat
  // (the film's cups have fleshy rims that catch a satin highlight, not paper edges).
  for (let k = 1; k <= 3; k++) {
    const a = (k / 4) * Math.PI;
    rings.push({ t: 1, r: radius(1) - wall * 0.5 + Math.cos(a) * wall * 0.5, grad: 1, shade: 1, lift: Math.sin(a) * wall * 0.7, cav: 0, lip: 1 });
  }
  // Depth down the throat in lengths (the spine is `scale` widths long), over the inner radius in widths.
  const throat = 0.36;
  for (let i = 0; i <= 7; i++) {
    const t = 1 - (i / 7) * throat;
    const rIn = Math.max(0.012, radius(t) - wall);
    rings.push({ t, r: rIn, grad: 1, shade: THREE.MathUtils.lerp(0.9, 0.45, Math.pow(i / 7, 0.6)), lift: 0, cav: ((i / 7) * throat * scale) / aspect / Math.max(rIn, 0.12), lip: i === 0 ? 0.5 : 0 });
  }
  rings.push({ t: 1 - throat - 0.02, r: 0.001, grad: 1, shade: 0.4, lift: 0, cav: (throat * scale) / aspect / 0.12, lip: 0 });

  const n = rings.length;
  const pos = new Float32Array(n * segments * 3), grad = new Float32Array(n * segments), shade = new Float32Array(n * segments * 3);
  for (let j = 0; j < n; j++) {
    const ring = rings[j];
    const c = at(ring.t);
    const f = Math.pow(THREE.MathUtils.smoothstep(ring.t, neck + 0.03, 1), 1.3);
    for (let sgm = 0; sgm < segments; sgm++) {
      const phi = (sgm / segments) * Math.PI * 2;
      // Five uneven lobes with a finer crimp riding on them.
      const w = phi * 5 + 1.1 * Math.sin(phi * 2 + 1.3);
      const r = ring.r * (1 + f * (0.11 * Math.sin(w) + 0.025 * Math.sin(phi * 11 + 0.6)));
      const along = ring.lift + f * (0.07 * Math.cos(w) - 0.03 * Math.sin(w));
      const cs = Math.cos(c.th), sn = Math.sin(c.th);
      // Cross-section frame: e1 = (cos, sin, 0) in the bend plane, e3 = Z; tangent = (−sin, cos, 0).
      const x = c.x + r * Math.cos(phi) * cs - along * sn;
      const y = c.y + r * Math.cos(phi) * sn + along * cs;
      const o = (j * segments + sgm) * 3;
      pos[o] = x;
      pos[o + 1] = y / aspect;
      pos[o + 2] = r * Math.sin(phi);
      grad[j * segments + sgm] = ring.grad;
      shade.set([ring.shade, ring.cav, ring.lip], (j * segments + sgm) * 3);
    }
  }
  const index: number[] = [];
  for (let j = 0; j < n - 1; j++)
    for (let sgm = 0; sgm < segments; sgm++) {
      const a = j * segments + sgm, b = j * segments + ((sgm + 1) % segments), c = a + segments, d = b + segments;
      index.push(a, c, b, b, c, d);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aGrad', new THREE.BufferAttribute(grad, 1));
  g.setAttribute('aShade', new THREE.BufferAttribute(shade, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return { geometry: g, height: 1, uniform: false };
}

/** Thin stalk ending in a ball. Height is in ball diameters; scale uniformly. */
export function club(height: number, stalk = 0.13, segments = 12): Primitive {
  const p: ProfilePoint[] = [];
  const ballY = height - 0.5;
  const a0 = -Math.acos(Math.min(0.99, stalk / 0.5));
  const neckY = ballY + Math.sin(a0) * 0.5;
  const N = Math.max(4, Math.round(height * 2));
  for (let i = 0; i < N; i++) {
    const y = (i / N) * neckY;
    // Slight taper towards the ball.
    p.push({ r: stalk * (1.2 - 0.2 * (y / neckY)), y, grad: (y / height) * 0.8, shade: 1 });
  }
  for (let k = 0; k <= 10; k++) {
    const a = a0 + (k / 10) * (Math.PI / 2 - a0);
    p.push({ r: Math.cos(a) * 0.5, y: ballY + Math.sin(a) * 0.5, grad: 0.85 + 0.15 * (k / 10), shade: 1 });
  }
  return { geometry: lathe(p, segments), height, uniform: true };
}

/** Bead, a sphere sitting slightly sunk into the surface. Scale uniformly. */
export function bead(segments = 14, N = 10): Primitive {
  const p: ProfilePoint[] = [];
  for (let k = 0; k <= N; k++) {
    const a = -Math.PI / 2 + (k / N) * Math.PI;
    const y = 0.32 + Math.sin(a) * 0.5;
    p.push({ r: Math.cos(a) * 0.5, y, grad: THREE.MathUtils.clamp((y + 0.18) / 1.0, 0, 1), shade: 1 });
  }
  return { geometry: lathe(p, segments), height: 1, uniform: true };
}

/** Coin with rounded edge and a slightly dished top, stuck edge-on in the surface. Scale uniformly. */
export function coin(segments = 28): Primitive {
  const p: ProfilePoint[] = [];
  const th = 0.16;
  p.push({ r: 0, y: 0, grad: 0.2, shade: 1 });
  p.push({ r: 0.44, y: 0, grad: 0.4, shade: 1 });
  for (let k = 1; k < 8; k++) {
    const a = -Math.PI / 2 + (k / 8) * Math.PI;
    p.push({ r: 0.44 + Math.cos(a) * 0.06, y: th / 2 + Math.sin(a) * (th / 2), grad: 0.7, shade: 1 });
  }
  p.push({ r: 0.44, y: th, grad: 0.9, shade: 1 });
  p.push({ r: 0.2, y: th * 0.82, grad: 1, shade: 1 });
  p.push({ r: 0, y: th * 0.78, grad: 1, shade: 1 });
  const g = lathe(p, segments);
  // Centre the coin on its own middle so it can be stuck halfway into the body.
  g.translate(0, -th / 2, 0);
  return { geometry: g, height: th, uniform: true };
}

/** Thin bristle with a rounded tip. */
export function bristle(segments = 8): Primitive {
  const p: ProfilePoint[] = [];
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    p.push({ r: 0.5 * (1 - 0.15 * t), y: t * 0.96, grad: t, shade: 1 });
  }
  for (let k = 1; k <= 4; k++) {
    const a = (k / 4) * (Math.PI / 2);
    p.push({ r: 0.425 * Math.cos(a), y: 0.96 + 0.04 * Math.sin(a), grad: 1, shade: 1 });
  }
  return { geometry: lathe(p, segments), height: 1, uniform: false };
}

/**
 * Fat finger (the anemone's tentacles): narrower at the root, swelling to its full width
 * three quarters up, with a hemispherical tip. Height is in widths; scale uniformly, or nearly
 * (the tip stays round only then).
 */
export function finger(height = 3.4, segments = 22): Primitive {
  const p: ProfilePoint[] = [];
  const top = height - 0.5;
  for (let i = 0; i <= 9; i++) {
    const t = i / 9;
    p.push({ r: 0.5 * (0.55 + 0.45 * THREE.MathUtils.smoothstep(t, 0, 0.9)), y: t * top, grad: (t * top) / height, shade: 1 });
  }
  for (let k = 1; k <= 10; k++) {
    const a = (k / 10) * (Math.PI / 2);
    p.push({ r: 0.5 * Math.cos(a), y: top + 0.5 * Math.sin(a), grad: (top + 0.5 * Math.sin(a)) / height, shade: 1 });
  }
  return { geometry: lathe(p, segments), height, uniform: true };
}

/**
 * A coin standing on a thin stalk, like a paddle: the disc faces sideways (its axis is +Z) and
 * its top edge is the tip. Height is in coin diameters; scale uniformly.
 */
export function paddle(height = 2.2, stalk = 0.07, segments = 28): Primitive {
  const disc = coin(segments).geometry;
  disc.rotateX(Math.PI / 2);
  disc.translate(0, height - 0.5, 0);
  const dg = disc.getAttribute('aGrad') as THREE.BufferAttribute;
  // The whole disc takes the tip colour, slightly deeper towards its lower edge.
  const dp = disc.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < dg.count; i++) dg.setX(i, 0.8 + 0.2 * THREE.MathUtils.clamp(dp.getY(i) - (height - 1), 0, 1));
  const p: ProfilePoint[] = [];
  const top = height - 0.85;
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    p.push({ r: stalk * (1.3 - 0.4 * t), y: t * top, grad: (t * top) / height * 0.8, shade: 1 });
  }
  const g = mergeGeometries([lathe(p, 8), disc])!;
  return { geometry: g, height, uniform: true };
}

/** Tapering spine with a round tip: half as wide at the tip as at the root (the film's urchin balls). */
export function spine(segments = 10): Primitive {
  const p: ProfilePoint[] = [];
  const tipR = 0.25;
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    p.push({ r: 0.5 - (0.5 - tipR) * Math.pow(t, 0.8), y: t * 0.96, grad: t, shade: 1 });
  }
  for (let k = 1; k <= 5; k++) {
    const a = (k / 5) * (Math.PI / 2);
    p.push({ r: tipR * Math.cos(a), y: 0.96 + 0.04 * Math.sin(a), grad: 1, shade: 1 });
  }
  return { geometry: lathe(p, segments), height: 1, uniform: false };
}

/** Rod that thickens a little towards a flat end with a soft edge, like a cut length of silicone cord. */
export function rod(segments = 12): Primitive {
  const p: ProfilePoint[] = [];
  const r = (t: number) => 0.5 * (0.74 + 0.26 * THREE.MathUtils.smoothstep(t, 0.35, 0.95));
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    p.push({ r: r(t), y: t * 0.965, grad: t, shade: 1 });
  }
  for (let k = 1; k <= 4; k++) {
    const a = (k / 4) * (Math.PI / 2);
    p.push({ r: 0.38 + 0.12 * Math.cos(a), y: 0.965 + 0.035 * Math.sin(a), grad: 1, shade: 1, lip: 0.5 });
  }
  p.push({ r: 0.2, y: 0.997, grad: 1, shade: 1 });
  p.push({ r: 0, y: 0.994, grad: 1, shade: 1 });
  return { geometry: lathe(p, segments), height: 1, uniform: false };
}

/** A stack of thin discs with rounded edges, standing on the surface (0.6 tall, 0.92 wide). Scale uniformly. */
export function drum(discs = 4, segments = 24): Primitive {
  const p: ProfilePoint[] = [];
  const H = 0.6, th = H / discs, R = 0.46;
  p.push({ r: 0, y: -0.08, grad: 0, shade: 1 });
  p.push({ r: R - 0.07, y: -0.08, grad: 0, shade: 1 });
  for (let d = 0; d < discs; d++) {
    const y0 = d * th;
    // Each disc: a groove, then a half-round edge.
    p.push({ r: R - 0.07, y: y0, grad: (y0 / H) * 0.8, shade: 0.55 });
    for (let k = 1; k < 6; k++) {
      const a = -Math.PI / 2 + (k / 6) * Math.PI;
      p.push({ r: R - 0.035 + Math.cos(a) * 0.035, y: y0 + th * (0.5 + 0.42 * Math.sin(a)), grad: ((y0 + th * 0.5) / H) * 0.8 + 0.1, shade: 1 });
    }
  }
  p.push({ r: R - 0.06, y: H, grad: 1, shade: 1 });
  p.push({ r: R * 0.4, y: H - 0.012, grad: 1, shade: 1 });
  p.push({ r: 0, y: H - 0.015, grad: 1, shade: 1 });
  return { geometry: lathe(p, segments), height: H, uniform: true };
}

/**
 * A scale held by its root, like a tile of a pine cone or a pangolin (archetypes/ecailles.ts):
 * a thick little plate along +X (root at the origin, free end at x = 1), its outer face +Y,
 * arched across, thicker at the root, its free end turned up a little. Width scales it
 * uniformly; the shape (outline, arch, keel) comes from a ShingleShape, which the placement
 * reads back through shingleHalf / shingleTop / shingleBottom to keep neighbours clear.
 */
export interface ShingleShape {
  /** Full width, in lengths. */
  width: number;
  /** 0: a round free end; 1: a pointed one. */
  point: number;
  /** Where along the scale it is widest. */
  waist: number;
  /** Thickness at the root, in lengths. */
  thick: number;
  /** Rise of the middle over the side edges (the arch across). */
  dome: number;
  /** Rise of the free end over the root (the turned-up tip). */
  curl: number;
  /** Height of the ridge down the middle of the outer face. */
  keel: number;
}

export const SHINGLES = {
  // Round, nacre: the fish scale.
  scale: { width: 0.74, point: 0, waist: 0.56, thick: 0.06, dome: 0.05, curl: 0.05, keel: 0 },
  // Pointed, narrow and keeled lightly: the bract of an artichoke or a cone.
  scaleP: { width: 0.58, point: 1, waist: 0.42, thick: 0.065, dome: 0.06, curl: 0.09, keel: 0.018 },
  // Broad, a blunt point and a strong keel: the pangolin's.
  scaleK: { width: 0.8, point: 0.45, waist: 0.5, thick: 0.07, dome: 0.07, curl: 0.04, keel: 0.035 },
} satisfies Record<string, ShingleShape>;

/** Half width of the outline at x (0 at the root and at the tip). */
export function shingleHalf(sh: ShingleShape, x: number): number {
  if (x <= 0 || x >= 1) return 0;
  const rise = Math.pow(Math.sin((Math.PI / 2) * Math.min(1, x / sh.waist)), 0.55);
  let end = 1;
  if (x > sh.waist) {
    const v = (x - sh.waist) / (1 - sh.waist);
    end = Math.sqrt(Math.max(0, 1 - v * v)) * Math.pow(1 - v, 0.5 * sh.point);
  }
  return 0.5 * sh.width * rise * end;
}

/** Middle surface and half thickness at (x, s), s = z / half width in [-1, 1]. */
function shingleMid(sh: ShingleShape, x: number, s: number, hw: number): [number, number] {
  const rel = hw / (0.5 * sh.width);
  const th = sh.thick * (1 - 0.55 * x) * Math.min(1, Math.sqrt(rel * 2.2));
  return [sh.dome * (1 - s * s) * rel + sh.curl * x * x, 0.5 * th * Math.pow(Math.max(0, 1 - s * s), 0.25)];
}

export function shingleTop(sh: ShingleShape, x: number, s: number): number {
  const hw = shingleHalf(sh, x);
  const [mid, half] = shingleMid(sh, x, s, hw);
  return mid + half + sh.keel * Math.exp(-((s / 0.3) ** 2)) * Math.sin(Math.PI * x);
}

export function shingleBottom(sh: ShingleShape, x: number, s: number): number {
  const hw = shingleHalf(sh, x);
  const [mid, half] = shingleMid(sh, x, s, hw);
  return mid - half;
}

export function shingle(sh: ShingleShape, along = 16, around = 18): Primitive {
  const pos: number[] = [], grad: number[] = [], shade: number[] = [], idx: number[] = [];
  const push = (x: number, y: number, z: number, top: number, rim: number) => {
    pos.push(x, y, z);
    grad.push(x);
    shade.push(top ? 1 : 0.72, 0, rim);
  };
  // The root pole, rings across the scale (closer near both ends), the tip pole.
  push(0, 0, 0, 1, 0);
  for (let i = 1; i < along; i++) {
    const x = 0.5 - 0.5 * Math.cos((Math.PI * i) / along);
    const hw = shingleHalf(sh, x);
    for (let k = 0; k < around; k++) {
      const phi = (2 * Math.PI * k) / around;
      const s = Math.cos(phi), up = Math.sin(phi);
      const [mid, half] = shingleMid(sh, x, s, hw);
      const keel = up > 0 ? sh.keel * Math.exp(-((s / 0.3) ** 2)) * Math.sin(Math.PI * x) * Math.sqrt(up) : 0;
      // (The rounded edge, palest where the light crosses least flesh: towards the free end.)
      const rim = (1 - Math.abs(up)) ** 2 * THREE.MathUtils.smoothstep(x, 0.35, 0.8);
      push(x, mid + Math.sign(up) * half * Math.sqrt(Math.abs(up)) + keel, s * hw, up >= 0 ? 1 : 0, rim);
    }
  }
  push(1, sh.curl, 0, 1, 1);
  const ring = (i: number, k: number) => 1 + (i - 1) * around + (k % around);
  for (let k = 0; k < around; k++) idx.push(0, ring(1, k), ring(1, k + 1));
  for (let i = 1; i < along - 1; i++)
    for (let k = 0; k < around; k++) {
      const a = ring(i, k), b = ring(i, k + 1), c = ring(i + 1, k), d = ring(i + 1, k + 1);
      idx.push(a, c, b, b, c, d);
    }
  const tip = pos.length / 3 - 1;
  for (let k = 0; k < around; k++) idx.push(ring(along - 1, k), tip, ring(along - 1, k + 1));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aGrad', new THREE.Float32BufferAttribute(grad, 1));
  g.setAttribute('aShade', new THREE.Float32BufferAttribute(shade, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return { geometry: g, height: 1, uniform: true };
}

