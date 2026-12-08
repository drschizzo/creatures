import * as THREE from 'three';
import { buildFrill, buildLobes, buildRevolve, frames, lobeField, type Lobe } from '../../geometry';
import { anyPerpendicular, jitterDir, lerpColor, type Builder } from '../builder';

/**
 * A lumpy body packed with short open tubes, a ribbed neck that flares into a wide bell (ripples
 * inside, a fringe of rods round the rim, small clubs on its back), a thick ruffled collar behind
 * the body and a tail of long thin filaments ending in a bead (film 0:14).
 */
export function buildTrompe(b: Builder) {
  const { rng, pal } = b;
  const white = new THREE.Color(1, 1, 1);
  const size = 0.55 + 0.45 * b.p.elementSize;
  // The axis runs from the tail to the bell, which opens to the left and towards the viewer.
  const A = new THREE.Vector3(-1, rng.range(0, 0.2), rng.range(0.75, 1.05));
  // Traits (Builder.trait): how the bell is raised, how long the neck, how wide and deep the bell,
  // how many buds, collars and rows of rods, how long the tubes, rods and tail, which colour the
  // fringe takes. Neutral values build the creature of the film.
  A.y += b.trait(0, -0.15, 0.45);
  A.normalize();
  const tBuds = b.traitInt(0, -2, 3), tBud = b.trait(1, 0.8, 1.25);
  const tNeck = b.trait(1, 0.8, 1.9), tBell = b.trait(1, 0.7, 1.4), tRim = b.trait(1, 0.75, 1.3), tThroat = b.trait(1, 0.85, 1.15);
  const tCollars = b.traitInt(2, 0, 3), tCollarW = b.trait(1, 0.7, 1.4);
  const tTube = b.trait(1, 0.8, 1.25), tTail = b.trait(0.25, 0.04, 0.45), tTailLen = b.trait(1, 0.7, 1.3);
  const tRows = b.traitInt(2, 1, 3), tRod = b.trait(1, 0.6, 1.7), tClubs = b.trait(1, 0.3, 1);
  const tRibs = b.trait(1, 0.6, 1.4), tTwist = b.trait(1, 0, 2.5);
  const O = new THREE.Vector3();
  const ref = new THREE.Vector3(0, 1, 0);
  const U = new THREE.Vector3().crossVectors(A, ref).normalize();
  const V = new THREE.Vector3().crossVectors(A, U);
  const along = (p: THREE.Vector3) => p.dot(A);
  const away = (p: THREE.Vector3) => Math.sqrt(Math.max(0, p.lengthSq() - along(p) * along(p)));

  // The body: a heap of blended balls, cauliflower-like.
  const R = rng.range(1.0, 1.12);
  const lobes: Lobe[] = [{ c: new THREE.Vector3(), r: R * 0.7 }];
  const drawn = rng.int(4, 6), buds = Math.max(2, drawn + tBuds);
  // (Extra buds draw from the traits, so the creature's other draws keep their values.)
  for (let k = 0; k < buds; k++) {
    const r = k < drawn ? rng : b.traits;
    const a = ((k + r.range(-0.3, 0.3)) / buds) * Math.PI * 2;
    const x = r.range(-0.25, 0.5);
    // (The film's heap stands high over the neck: the buds spread a little wider and rise, 2026-12-07;
    // 0.55 R round the axis and no lift before.)
    lobes.push({ c: new THREE.Vector3().addScaledVector(A, x * R).addScaledVector(U, Math.cos(a) * R * 0.72).addScaledVector(V, Math.sin(a) * R * 0.72).addScaledVector(ref, R * 0.12), r: R * r.range(0.52, 0.66) * tBud * 1.05 });
  }
  const shade = lerpColor(pal.p1, pal.p2, 0.35).multiplyScalar(0.72);
  // The neck and the bell (below) are hollow down into the body: the heap is dented under the
  // neck to make room for the throat, or its top would show at the bottom of the well.
  const x0 = R * 0.45, xNeck = x0 + R * 0.75 * tNeck, xRim = xNeck + R * rng.range(0.8, 1.0) * tBell;
  const rNeck = R * rng.range(0.56, 0.64) * tThroat, rRim = R * rng.range(1.25, 1.42) * tRim, wall = R * 0.07;
  const xFloor = xNeck - (xNeck - x0) * 0.3, depth = R * 0.4;
  b.bell = { origin: new THREE.Vector3(), axis: A.clone(), from: xNeck, to: xRim, radius: rRim, own: true };
  // The contraction starts at the mouth: the bell closes a little, then the neck and the body
  // draw in, and last the tail (and what grows there).
  {
    const line: THREE.Vector3[] = [];
    const xTail = -R * 1.6;
    for (let k = 0; k <= 40; k++) line.push(A.clone().multiplyScalar(xRim + ((xTail - xRim) * k) / 40));
    const tBell = (xRim - xNeck) / (xRim - xTail);
    b.addSpine(line, (t) => THREE.MathUtils.lerp(0.55, 1, THREE.MathUtils.smoothstep(t, tBell * 0.3, tBell * 1.2)));
  }
  const xDent = xFloor - depth - R * 0.08;
  const lumps = b.lumps(1.3, 0.035);
  const dented = (q: THREE.Vector3) => {
    const k = 1 + lumps(q);
    const x = along(q) * k;
    if (x <= xDent) return k - 1;
    const under = 1 - THREE.MathUtils.smoothstep(away(q) * k, rNeck - wall * 0.5, rNeck + R * 0.1);
    return k * THREE.MathUtils.lerp(1, xDent / x, under) - 1;
  };
  const heap = buildLobes(lobes, dented, (_p, out) => out.copy(shade));
  b.pushBody(heap);
  // Where the heap's surface lies along a direction from the centre (as buildLobes finds it).
  let far = 0, small = Infinity;
  for (const l of lobes) (far = Math.max(far, l.c.length() + l.r)), (small = Math.min(small, l.r));
  far *= 1.25;
  const _h = new THREE.Vector3();
  const heapAt = (dir: THREE.Vector3) => {
    let t = far;
    while (t > small * 0.2 && lobeField(lobes, dir.x * t, dir.y * t, dir.z * t) < 1) t -= small * 0.2;
    let lo = t, hi = t + small * 0.2;
    for (let k = 0; k < 8; k++) {
      const mid = (lo + hi) / 2;
      if (lobeField(lobes, dir.x * mid, dir.y * mid, dir.z * mid) >= 1) lo = mid;
      else hi = mid;
    }
    return lo * (1 + dented(_h.copy(dir).multiplyScalar(lo)));
  };
  // The foot of the neck stays under the heap's skin, and only rises out of it along the neck: on
  // a sparse or low heap its swollen foot stood proud of the body, a ring with an edge, instead of
  // growing out of it (owner, 2026-12-08). Nothing changes where the heap covers it.
  const _n = new THREE.Vector3();
  const footR = (x: number, a: number, r: number) => {
    if (x >= xNeck) return r;
    _n.copy(A).multiplyScalar(x).addScaledVector(U, r * Math.cos(a)).addScaledVector(V, r * Math.sin(a));
    const H = heapAt(_n.normalize()) - R * 0.03;
    const inside = H > Math.abs(x) ? Math.sqrt(H * H - x * x) : 0;
    // (Never inside the throat, which runs down the neck: it would break through.)
    const keep = Math.min(r, Math.max(inside, rNeck + wall * 0.5));
    return THREE.MathUtils.lerp(keep, r, THREE.MathUtils.smoothstep(x, x0 + (xNeck - x0) * 0.25, xNeck));
  };

  // The neck and the bell, one profile: out along the neck, round the flare, over the lip, back
  // down the inside to the bottom of the throat.
  const flare = (x: number) => rNeck + (rRim - rNeck) * Math.pow(THREE.MathUtils.clamp((x - xNeck) / (xRim - xNeck), 0, 1), 2.1);
  const outer = (x: number) => flare(x) + R * 0.32 * Math.pow(1 - THREE.MathUtils.smoothstep(x, x0, xNeck), 1.5);
  // The throat runs down the inside of the neck, into the body: seen from the front the bell is
  // a deep well, not a dish (it stopped halfway down the flare, 0.75 R from the rim; now 1.5 R).
  // (How much longer the inside wall is than the dish's was: its ripples and colours keep their scale.)
  const stretch = (xRim - xFloor) / ((xRim - xNeck) * 0.5);
  const nOut = 110, nLip = 8, nIn = 160, nFloor = 26;
  const rows = nOut + nLip + nIn + nFloor;
  const ribs = Math.round(rng.int(38, 46) * tRibs), twist = rng.range(0.7, 1.3) * (rng.chance(0.9) ? 1 : -1) * tTwist, rph = rng() * 6.28;
  const ripples = rng.range(44, 54);
  // (Rose-red: the light bouncing round the throat (flesh.ts, uCavityBounce) and crossing its
  // walls deepens it to red-orange towards the back by itself. Painted orange until 2026-12-07,
  // it came out brown under the physical model.)
  const deepC = lerpColor(pal.p4, pal.p2, 0.3);
  const pinkC = lerpColor(pal.p2, white, 0.25);
  const milk = lerpColor(pal.p1, white, 0.55);
  const profile = (i: number, a: number, c: THREE.Color) => {
    if (i < nOut) {
      // Outside: ribs that swirl round the neck, white on their crests, dying out on the flare.
      const x = x0 + ((xRim - x0) * i) / (nOut - 1);
      const f = THREE.MathUtils.smoothstep(x, xNeck * 0.95, xRim);
      const wave = a * ribs + twist * 5 * (x / R) + 1.3 * Math.sin(x * 2.3 + rph) + 0.6 * Math.sin(a * 3 + x * 1.7);
      const ridge = Math.pow(0.5 + 0.5 * Math.cos(wave), 1.6);
      c.copy(pinkC).lerp(milk, ridge * (1 - 0.6 * f) * 0.9 + 0.45 * (1 - f)).lerp(pal.p2, 0.35 * f * (1 - ridge));
      c.multiplyScalar(0.62 + 0.38 * ridge * (1 - 0.5 * f) + 0.2 * f);
      return { x, r: footR(x, a, outer(x) + R * (0.085 - 0.065 * f) * (ridge - 0.5)), thin: 0.55 + 0.35 * f };
    }
    if (i < nOut + nLip) {
      const th = ((i - nOut + 1) / (nLip + 1)) * Math.PI;
      c.copy(pinkC).lerp(pal.p3, 0.35);
      return { x: xRim + Math.sin(th) * wall * 0.5, r: rRim - wall * 0.5 + Math.cos(th) * wall * 0.5, thin: 0.7 };
    }
    // Inside: ripples round the throat, wavering, orange deep down and pink towards the lip.
    let x: number, r: number, s: number;
    if (i < nOut + nLip + nIn) {
      const t = (i - nOut - nLip) / (nIn - 1);
      x = xRim + (xFloor - xRim) * t;
      r = flare(x) - wall;
      s = t * 0.75;
    } else {
      const th = ((i - nOut - nLip - nIn + 1) / nFloor) * (Math.PI / 2);
      x = xFloor - depth * Math.sin(th);
      r = (flare(xFloor) - wall) * Math.cos(th);
      s = 0.75 + 0.25 * (th / (Math.PI / 2));
    }
    const wave = s * ripples * stretch + 1.6 * Math.sin(a * 2 + rph) + 0.9 * Math.sin(a * 5 - s * 6 + rph * 2) + 0.5 * Math.sin(a * 9 + s * 11);
    const ridge = 0.5 + 0.5 * Math.sin(wave);
    const lipward = 1 - THREE.MathUtils.smoothstep(s * stretch, 0.02, 0.5);
    c.copy(deepC).lerp(lerpColor(pal.p4, pal.p1, 0.55), 0.55 * ridge * (1 - 0.5 * lipward)).lerp(pinkC, lipward * 0.85);
    c.multiplyScalar(0.8 + 0.25 * ridge);
    // How much of the sky the wall does not see, h radii down the well (the closed form of a bore,
    // 1 − h / √(h² + 4), as in flesh.ts; the flare opens it, hence the 0.6): the throat sinks into
    // shade and its colour comes from the light through the walls, not from the key shining in.
    const h = (0.6 * (xRim - x)) / Math.max(flare(x) - wall, R * 0.2);
    return { x, r: Math.max(0, r - R * 0.06 * (ridge - 0.5) * Math.min(1, r / (R * 0.3))) , thin: 0.95, occ: h / Math.sqrt(h * h + 4) };
  };
  b.pushBody(buildRevolve({ rows, radial: 360, origin: O, axis: A, vertex: profile }));
  /** Radius of the neck and bell at x along the axis (0 where there is none). */
  const neckAt = (x: number) => (x < x0 || x > xRim ? 0 : outer(x));

  // The collar: thick cream frills round the back of the body, leaning backwards.
  const collars = [
    { x: -R * rng.range(0.42, 0.5), w: R * rng.range(0.7, 0.85) * tCollarW, lean: 0.35, pleat: 0.62 },
    { x: -R * rng.range(0.66, 0.74), w: R * rng.range(0.5, 0.62) * tCollarW, lean: 0.75, pleat: 0.7 },
    // A third, narrower one in front of the others.
    { x: -R * b.traits.range(0.2, 0.28), w: R * b.traits.range(0.36, 0.46) * tCollarW, lean: 0.15, pleat: 0.78 },
  ];
  // Where the coat of tubes stops and the tail begins: behind the front collar and the back one,
  // and with no collar, one straight into the other.
  const xBack = collars[1].x - R * 0.12;
  const tailFrom = tCollars === 1 ? collars[0].x - R * 0.1 : xBack;
  const coatTo = tCollars === 3 ? collars[2].x + R * 0.06 : tCollars >= 1 ? collars[0].x + R * 0.06 : tailFrom;
  const surfaceAt = (x: number) => {
    // Mean radius of the heap round the axis at x.
    let sum = 0;
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      const d = new THREE.Vector3().addScaledVector(U, Math.cos(a)).addScaledVector(V, Math.sin(a));
      let lo = 0, hi = R * 3;
      for (let it = 0; it < 22; it++) {
        const m = (lo + hi) / 2;
        if (lobeField(lobes, A.x * x + d.x * m, A.y * x + d.y * m, A.z * x + d.z * m) >= 1) lo = m;
        else hi = m;
      }
      sum += lo;
    }
    return sum / 24;
  };
  const cream = lerpColor(pal.p1, white, 0.35);
  for (const [ci, col] of collars.entries()) {
    // (The film's two collars' draws are made whether they are built or not.)
    const ph = ci < 2 ? rng() * 6.28 : b.traits() * 6.28;
    if (ci >= tCollars) continue;
    const rc = surfaceAt(col.x) * 0.82, M = 420;
    const pts: THREE.Vector3[] = [];
    // (The seam is underneath.)
    for (let i = 0; i <= M; i++) {
      const a = Math.atan2(-V.y, -U.y) + (i / M) * Math.PI * 2;
      pts.push(new THREE.Vector3().addScaledVector(A, col.x).addScaledVector(U, Math.cos(a) * rc).addScaledVector(V, Math.sin(a) * rc));
    }
    const fr = frames(pts);
    const rad0 = pts[0].clone().addScaledVector(A, -col.x).normalize();
    const want = rad0.multiplyScalar(Math.cos(col.lean)).addScaledVector(A, -Math.sin(col.lean));
    const angle = Math.atan2(want.dot(fr.B[0]), want.dot(fr.N[0]));
    b.pushBody(
      buildFrill({
        points: pts,
        radii: pts.map(() => 0),
        angle: () => angle,
        width: () => col.w,
        folds: Math.round((2 * Math.PI * (rc + col.w * 0.5)) / (col.w * col.pleat)),
        swing: 0.3,
        curl: 1.0,
        phase: ph,
        thickness: R * 0.075,
        color: (t, v, out) => out.copy(cream).lerp(pal.p2, 0.3 * (1 - THREE.MathUtils.smoothstep(v, 0, 0.6))).multiplyScalar(0.72 + 0.28 * v + 0.04 * Math.sin(t * 70 + ph)),
        thin: 0.9,
      }),
    );
  }

  // The coat of the heap: short cups flaring to their mouths, of mixed widths, the wide ones on
  // the bumps; behind the collars, the tail.
  // (Sown at 0.05 for 0.07, twice as many tubes, each nearly as long as
  // before: the heap showed between them. Then 0.042, straight straws turned into flared cups, a
  // little longer, 2026-12-07: in the film the heap is a packed field of little trumpets.)
  // (0.042 for a few hours: the owner found the cups far too fine; the film's stand about 25 across
  // the heap.) (0.075 → 0.092 with distinct lobes, 2026-12-07 late: still finer than the film's.)
  const s = (0.092 * R) / Math.sqrt(b.p.density);
  b.coatDepth = s * 1.9 * size;
  // (Light inside: a wide, short cup lets the light down to its floor. 0.5 of a darker tone before the cups.)
  const bore = lerpColor(pal.p1, pal.p4, 0.22).multiplyScalar(0.8);
  for (const { p, n, gap, nearest } of b.scatter(heap, (p) => s * (1 + 0.42 * b.fbm(p, 1.5, 21)), s * 0.58)) {
    const x = along(p), d = away(p);
    if (x > coatTo) {
      // Not under the neck, nor against its foot.
      if (x > x0 - s && d < footR(Math.max(x, x0), Math.atan2(p.dot(V), p.dot(U)), outer(Math.max(x, x0))) + s * 0.7) continue;
      // (The mouth is the cup's full width, its root under half: mouths nearly touch. Wider, they
      // overlapped and the pruning of crossed elements left holes in the heap.)
      const w = Math.min(nearest * 0.97, gap * 0.95);
      // (Warm cream with a blush of the flesh colour, as in the film; white-cream before.)
      const tone = b.vary(lerpColor(lerpColor(pal.p1, pal.p2, 0.38), white, 0.1 + 0.2 * b.fbm(p, 0.8, 4)), 0.015);
      b.add('cup', p.clone().addScaledVector(n, -w * 0.3), jitterDir(n, 0.07, rng), anyPerpendicular(n, rng), w, w * rng.range(1.25, 1.7) * size * tTube, tone.clone().multiplyScalar(0.92), lerpColor(tone, white, 0.35), 0.9, rng.range(-0.06, 0.06), undefined, bore);
    } else if (x < tailFrom && rng.chance(tTail)) {
      // Filaments trailing behind, drooping.
      const dir = n.clone().addScaledVector(A, -1.4).addScaledVector(ref, -0.35).normalize();
      const tone = b.vary(lerpColor(pal.p1, pal.p2, 0.25), 0.02);
      b.addUniform('hair', p.clone().addScaledVector(n, -s * 0.2), jitterDir(dir, 0.1, rng), anyPerpendicular(dir, rng), R * rng.range(0.1, 0.17) * size * tTailLen, tone.clone().multiplyScalar(0.85), lerpColor(tone, white, 0.4), 1, rng.range(-0.22, 0.22));
    }
  }

  // The fringe: rods all round the rim, in two staggered rows, following the flare.
  const slope = ((rRim - rNeck) * 2.1) / (xRim - xNeck);
  const violet = b.traitPick(pal.p3, [pal.p3, pal.p3, pal.p4, pal.p2, pal.p1]);
  const rodW = (R * 0.052) / Math.sqrt(b.p.density);
  const count = Math.floor((2 * Math.PI * rRim) / (rodW * 1.08));
  for (let row = 0; row < tRows; row++)
    for (let k = 0; k < count; k++) {
      const a = ((k + (row % 2) * 0.5) / count) * Math.PI * 2;
      const rad = new THREE.Vector3().addScaledVector(U, Math.cos(a)).addScaledVector(V, Math.sin(a));
      const root = new THREE.Vector3().addScaledVector(A, xRim - wall * (0.2 + row * 0.9)).addScaledVector(rad, rRim - wall * 0.15 - row * wall * 0.9 / slope);
      const dir = rad.clone().multiplyScalar(slope).add(A).normalize().lerp(rad, 0.25 + 0.2 * row).normalize();
      const tone = b.vary(violet, 0.03);
      b.add('rod', root, jitterDir(dir, 0.05, rng), A, rodW, R * rng.range(0.26, 0.36) * (1 - 0.25 * Math.min(row, 1.6)) * size * tRod, lerpColor(tone, pal.p4, 0.15).multiplyScalar(0.7), lerpColor(tone, white, 0.35), 1, rng.range(-0.03, 0.03));
    }
  // Small clubs on the back of the flare, thick near the rim and thinning out towards the neck.
  const band = buildRevolve({
    rows: 40,
    radial: 96,
    origin: O,
    axis: A,
    vertex: (i) => {
      const x = xRim - wall - (xRim - xNeck) * 0.5 * (1 - i / 39);
      return { x, r: flare(x), thin: 0 };
    },
  });
  // (Sown closer, 0.052 for 0.07, and thinning out later: the flare showed bare between them.)
  const cs = (R * 0.052) / Math.sqrt(b.p.density);
  for (const { p, n } of b.scatter(band, () => cs, cs)) {
    const t = (xRim - along(p)) / ((xRim - xNeck) * 0.5);
    if (!rng.chance((1 - t * t * t) * tClubs)) continue;
    const tone = b.vary(lerpColor(violet, pal.p2, 0.5 * t), 0.03);
    b.addUniform('clubShort', p.clone().addScaledVector(n, -cs * 0.1), jitterDir(n.clone().addScaledVector(A, 0.5).normalize(), 0.2, rng), anyPerpendicular(n, rng), cs * rng.range(0.6, 0.85) * size, tone.clone().multiplyScalar(0.7), lerpColor(tone, white, 0.3), 1, rng.range(-0.1, 0.1));
  }
  band.dispose();
}
