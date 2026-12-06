import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildTube } from '../../geometry';
import { anyPerpendicular, jitterDir, lerpColor, UP, type Builder } from '../builder';

// Retired (too many open problems: see docs/PIXEL-PERFECT.md): not in the list of archetypes, kept for reference.

/**
 * Thick tube quilted with oblong cushions of milky pearls, laid like bricks. From under the edge
 * of every cushion a fan of conical stems lies along the body and curls up into ruffled purple
 * cups: long ones on one side, short ones on the other, so that between two cushions two rows of
 * cups face each other and mesh into a ruffled ridge — a purple net around white cells (opening
 * shot of the film). The rows lift and settle in a wave that travels along the tube, parting and
 * closing the ridges.
 */
export function buildCrest(b: Builder) {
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
  b.addSpine(pts);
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
