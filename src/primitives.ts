import * as THREE from 'three';

/**
 * Axially symmetric primitives built by revolving a profile (LatheGeometry), the vocabulary of
 * the reference film: open straws, flared trumpets, ball-tipped clubs, beads, coins, bristles.
 *
 * Each profile point carries:
 *  - aGrad: 0 at the root, 1 at the tip (drives the base→tip colour and the sway);
 *  - aShade: 1 on the outside, down to ~0.1 deep inside cavities (open straws look hollow).
 *
 * Unless noted, geometry is 1 tall along +Y and 1 wide (radius 0.5), scaled per instance.
 */
interface ProfilePoint { r: number; y: number; grad: number; shade: number }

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
  const shade = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const j = i % n;
    grad[i] = profile[j].grad;
    shade[i] = profile[j].shade;
  }
  g.setAttribute('aGrad', new THREE.BufferAttribute(grad, 1));
  g.setAttribute('aShade', new THREE.BufferAttribute(shade, 1));
  return g;
}

/** Adds a rounded lip from (rOut, y) to (rIn, y) going over the top. */
function lip(out: ProfilePoint[], rOut: number, rIn: number, y: number, grad: number, steps = 5, height = 1) {
  const c = (rOut + rIn) / 2;
  const rad = (rOut - rIn) / 2;
  for (let k = 1; k < steps; k++) {
    const a = (k / steps) * Math.PI;
    out.push({ r: c + Math.cos(a) * rad, y: y + Math.sin(a) * rad * height, grad, shade: 1 });
  }
}

/** Open hollow tube, the "straw" seen in most shots. */
export function straw(wall = 0.2, depth = 0.55, segments = 14, floor = 0.08): Primitive {
  const p: ProfilePoint[] = [];
  const top = 0.97;
  const rIn = 0.5 - wall;
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    p.push({ r: 0.5, y: t * top, grad: t, shade: 1 });
  }
  lip(p, 0.5, rIn, top, 1, 7, 0.8);
  for (let i = 0; i <= 5; i++) {
    const t = i / 5;
    p.push({ r: rIn, y: top - t * depth, grad: 1, shade: THREE.MathUtils.lerp(0.75, floor, Math.pow(t, 0.6)) });
  }
  p.push({ r: 0, y: top - depth, grad: 1, shade: floor * 0.6 });
  return { geometry: lathe(p, segments), height: 1, uniform: false };
}

/**
 * Milky bubble with a small mouth: short wall, domed shoulder curling into a narrow opening and a
 * shallow, still luminous inside (the crest's "pearls").
 */
export function pearl(segments = 14): Primitive {
  const p: ProfilePoint[] = [];
  const shoulder = 0.42;
  for (let i = 0; i <= 3; i++) {
    const y = (i / 3) * shoulder;
    p.push({ r: 0.5, y, grad: y, shade: 1 });
  }
  // Dome: quarter ellipse from the wall to the mouth.
  const mouth = 0.17;
  for (let k = 1; k <= 7; k++) {
    const a = (k / 7) * (Math.PI / 2);
    p.push({ r: mouth + (0.5 - mouth) * Math.cos(a), y: shoulder + 0.5 * Math.sin(a), grad: 0.5 + 0.5 * (k / 7), shade: 1 });
  }
  lip(p, mouth, mouth - 0.06, shoulder + 0.5, 1, 4, 0.8);
  p.push({ r: mouth - 0.06, y: shoulder + 0.38, grad: 1, shade: 0.65 });
  p.push({ r: 0, y: shoulder + 0.3, grad: 1, shade: 0.45 });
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
  const wall = 0.1;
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
  const rings: { t: number; r: number; grad: number; shade: number; lift: number }[] = [];
  for (let i = 0; i <= 7; i++) {
    const t = (i / 7) * neck;
    rings.push({ t, r: radius(t), grad: (t / neck) * 0.5, shade: 1, lift: 0 });
  }
  for (let i = 1; i <= 10; i++) {
    const t = neck + (i / 10) * (1 - neck);
    rings.push({ t, r: radius(t), grad: 0.5 + 0.5 * (i / 10), shade: 1, lift: 0 });
  }
  rings.push({ t: 1, r: radius(1) - wall * 0.5, grad: 1, shade: 0.9, lift: wall * 0.6 });
  for (let i = 0; i <= 7; i++) {
    const t = 1 - (i / 7) * 0.36;
    rings.push({ t, r: Math.max(0.012, radius(t) - wall), grad: 1, shade: THREE.MathUtils.lerp(0.62, 0.16, Math.pow(i / 7, 0.6)), lift: 0 });
  }
  rings.push({ t: 0.62, r: 0.001, grad: 1, shade: 0.14, lift: 0 });

  const n = rings.length;
  const pos = new Float32Array(n * segments * 3), grad = new Float32Array(n * segments), shade = new Float32Array(n * segments);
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
      shade[j * segments + sgm] = ring.shade;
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
  g.setAttribute('aShade', new THREE.BufferAttribute(shade, 1));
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
