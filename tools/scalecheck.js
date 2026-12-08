// Crossing test for the scales of `ecailles` (they are not simulated, archetypes/ecailles.ts):
// reads every scale's matrix back from the page, lifts it about its root by the flap of waves.ts
// at time t (the shader's own formula, each scale its own phase), and looks for any point of one
// scale's two faces or rim inside the slab of another (between its faces, within its outline),
// or lying on both sides of it within its outline. Pearls (the shoots' tips) are tested too.
// Independent of the placement's own test, which works with bounds on the lift instead.
// In the page: await import('/tools/scalecheck.js'); scaleCheck([0, 0.8, 1.6, 2.4, 3.2])
import * as THREE from 'three';
import { SHINGLES, shingleHalf, shingleTop, shingleBottom } from '/src/primitives.ts';
import { SHINGLE_FLAP } from '/src/creature/kinds.ts';

window.scaleCheck = (times = [0, 0.8, 1.6, 2.4, 3.2], tolerance = 0) => {
  const d = window.creatureDebug;
  const scales = [], pearls = [];
  const m = new THREE.Matrix4(), X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3(), P = new THREE.Vector3();
  d.creature().group.traverse((o) => {
    if (!o.isInstancedMesh) return;
    const kind = o.userData.kind;
    for (let i = 0; i < o.count; i++) {
      o.getMatrixAt(i, m);
      m.extractBasis(X, Y, Z);
      P.setFromMatrixPosition(m);
      if (SHINGLES[kind]) scales.push({ sh: SHINGLES[kind], root: P.clone(), x: X.clone().normalize(), y: Y.clone().normalize(), z: Z.clone().normalize(), len: X.length() });
      else if (kind === 'pearl') pearls.push({ c: P.clone().addScaledVector(Y, 0.32), r: X.length() * 0.5 });
    }
  });
  if (!scales.length) return 'no scales';
  // Points of a scale's faces and rim, in its own frame (unit length).
  const pts = (sh) => {
    const out = [];
    for (let x = 0.06; x < 1; x += 0.07) {
      const hw = shingleHalf(sh, x);
      for (let s = -1; s <= 1.001; s += 0.25) {
        out.push([x, shingleTop(sh, x, s), s * hw]);
        out.push([x, shingleBottom(sh, x, s), s * hw]);
      }
    }
    return out;
  };
  const local = new Map(Object.values(SHINGLES).map((sh) => [sh, pts(sh)]));
  const amp = (d.waves.uWaveAmp.value / 0.37) * SHINGLE_FLAP, speed = d.waves.uWaveSpeed.value;
  const cell = Math.max(...scales.map((s) => s.len)) * 1.1;
  const out = [];
  for (const t of times) {
    const ft = t * speed;
    const posed = scales.map((s) => {
      const fp = s.root.x * 0.7 + s.root.y * 2.6 + s.root.z * 0.5;
      const a = amp * (1 + 0.75 * Math.sin(fp - ft * 1.3) + 0.25 * Math.sin(fp * 0.43 + s.root.x * 1.1 + ft * 0.6));
      const x = s.x.clone().multiplyScalar(Math.cos(a)).addScaledVector(s.y, Math.sin(a));
      const y = s.y.clone().multiplyScalar(Math.cos(a)).addScaledVector(s.x, -Math.sin(a));
      const world = local.get(s.sh).map(([px, py, pz]) => s.root.clone().addScaledVector(x, px * s.len).addScaledVector(y, py * s.len).addScaledVector(s.z, pz * s.len));
      return { ...s, x, y, world, mid: s.root.clone().addScaledVector(x, 0.5 * s.len) };
    });
    const grid = new Map();
    const key = (v) => `${Math.floor(v.x / cell)},${Math.floor(v.y / cell)},${Math.floor(v.z / cell)}`;
    posed.forEach((s, i) => {
      const k = key(s.mid);
      grid.has(k) ? grid.get(k).push(i) : grid.set(k, [i]);
    });
    let pairs = 0, worst = 0, hitPearls = 0;
    const w = new THREE.Vector3();
    for (let i = 0; i < posed.length; i++) {
      const A = posed[i];
      const cx = Math.floor(A.mid.x / cell), cy = Math.floor(A.mid.y / cell), cz = Math.floor(A.mid.z / cell);
      for (let gx = cx - 1; gx <= cx + 1; gx++)
        for (let gy = cy - 1; gy <= cy + 1; gy++)
          for (let gz = cz - 1; gz <= cz + 1; gz++)
            for (const j of grid.get(`${gx},${gy},${gz}`) ?? []) {
              if (j === i) continue;
              const B = posed[j];
              if (A.mid.distanceTo(B.mid) > 0.6 * (A.len + B.len)) continue;
              // B's points against A's slab: depth inside it, in A's lengths; or both sides.
              let side = 0, deep = 0, both = false;
              for (const q of B.world) {
                w.subVectors(q, A.root);
                const lx = w.dot(A.x) / A.len;
                if (lx <= 0.02 || lx >= 1) continue;
                const lz = w.dot(A.z) / A.len, hw = shingleHalf(A.sh, lx);
                if (Math.abs(lz) >= hw) continue;
                const ly = w.dot(A.y) / A.len, s = lz / hw;
                const top = shingleTop(A.sh, lx, s) + tolerance, bot = shingleBottom(A.sh, lx, s) - tolerance;
                if (ly < top && ly > bot) deep = Math.max(deep, Math.min(top - ly, ly - bot));
                const here = ly >= top ? 1 : ly <= bot ? -1 : 0;
                if (here && side && here !== side) both = true;
                if (here) side = here;
              }
              if (deep > 0 || both) pairs++, (worst = Math.max(worst, deep));
            }
      for (const p of pearls) if (A.world.some((q) => q.distanceTo(p.c) < p.r - tolerance * A.len)) hitPearls++;
    }
    out.push({ t, scales: posed.length, crossings: pairs, worstDepth: +worst.toFixed(4), pearls: hitPearls });
  }
  return out;
};

// Scales against the simulated elements of the other coats (the hybrids' scale coat,
// mix/scales.ts): every few frames, each live capsule (root to its current tip, the shaft's
// radius, the head's from h0 on) against the points of every scale at rest and fully lifted
// (the lift only raises a scale, so those bound its sweep), and the rigid balls likewise
// (but for the balls covering the scales themselves, mix/scales.ts: those within a scale's length of its root).
// In the page: await import('/tools/scalecheck.js'); await scaleContact(10, 300)
window.scaleContact = async (frames = 10, every = 300, detail = false) => {
  const d = window.creatureDebug;
  const ph = d.creature().physics;
  const lift = (2 * SHINGLE_FLAP * d.waves.uWaveAmp.value) / 0.37;
  const m = new THREE.Matrix4(), X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3(), P = new THREE.Vector3();
  const pts = [], roots = [];
  d.creature().group.traverse((o) => {
    if (!o.isInstancedMesh || !SHINGLES[o.userData.kind]) return;
    const sh = SHINGLES[o.userData.kind];
    for (let i = 0; i < o.count; i++) {
      o.getMatrixAt(i, m);
      m.extractBasis(X, Y, Z);
      P.setFromMatrixPosition(m);
      const len = X.length(), x0 = X.clone().normalize(), y0 = Y.clone().normalize(), z = Z.clone().normalize();
      roots.push({ p: P.clone(), len });
      for (const a of [0, lift]) {
        const x = x0.clone().multiplyScalar(Math.cos(a)).addScaledVector(y0, Math.sin(a));
        const y = y0.clone().multiplyScalar(Math.cos(a)).addScaledVector(x0, -Math.sin(a));
        for (let u = 0.08; u < 1; u += 0.12)
          for (const s of [-0.8, 0, 0.8]) {
            const hw = shingleHalf(sh, u) * s;
            pts.push(P.clone().addScaledVector(x, u * len).addScaledVector(y, shingleTop(sh, u, s) * len).addScaledVector(z, hw * len));
            pts.push(P.clone().addScaledVector(x, u * len).addScaledVector(y, shingleBottom(sh, u, s) * len).addScaledVector(z, hw * len));
          }
      }
    }
  });
  if (!pts.length) return 'no scales';
  const cell = 0.15, grid = new Map();
  const key = (x, y, z) => `${x},${y},${z}`;
  pts.forEach((q, i) => {
    const k = key(Math.floor(q.x / cell), Math.floor(q.y / cell), Math.floor(q.z / cell));
    grid.has(k) ? grid.get(k).push(i) : grid.set(k, [i]);
  });
  const near = (lo, hi, f) => {
    for (let x = Math.floor(lo.x / cell); x <= Math.floor(hi.x / cell); x++)
      for (let y = Math.floor(lo.y / cell); y <= Math.floor(hi.y / cell); y++)
        for (let z = Math.floor(lo.z / cell); z <= Math.floor(hi.z / cell); z++) for (const i of grid.get(key(x, y, z)) ?? []) f(pts[i]);
  };
  const out = [], hitList = [];
  const R = new THREE.Vector3(), T = new THREE.Vector3(), D = new THREE.Vector3(), lo = new THREE.Vector3(), hi = new THREE.Vector3(), S = new THREE.Vector3();
  for (let f = 0; f < frames; f++) {
    await new Promise((r) => setTimeout(r, every));
    let hits = 0, worst = 0;
    for (let i = 0; i < ph.count; i++) {
      R.fromArray(ph.root, i * 3);
      T.fromArray(ph.tip, i * 3);
      D.subVectors(T, R);
      const L2 = Math.max(D.lengthSq(), 1e-12), pad = Math.max(ph.shaft[i], ph.head[i]);
      lo.copy(R).min(T).subScalar(pad);
      hi.copy(R).max(T).addScalar(pad);
      let deep = 0, at = 0;
      near(lo, hi, (q) => {
        const t = THREE.MathUtils.clamp(S.subVectors(q, R).dot(D) / L2, 0, 1);
        const r = t < ph.h0[i] ? ph.shaft[i] : ph.head[i];
        const e = r - q.distanceTo(S.copy(R).addScaledVector(D, t));
        if (e > deep) (deep = e), (at = t);
      });
      if (deep > 0) {
        hits++, (worst = Math.max(worst, deep));
        if (detail && f === frames - 1) {
          const rest = new THREE.Vector3().fromArray(ph.rest, i * 3);
          hitList.push({ i, deep: +deep.toFixed(3), t: +at.toFixed(2), len: +Math.sqrt(L2).toFixed(2), lean: +D.angleTo(rest).toFixed(2), statics: ph.snStart[i + 1] - ph.snStart[i] });
        }
      }
    }
    let ballHits = 0;
    for (let i = 0; i < ph.sCount; i++) {
      const c = new THREE.Vector3().fromArray(ph.sNow ?? ph.sRoot, i * 3), r = ph.sRad[i];
      if (roots.some((q) => q.p.distanceTo(c) < 0.9 * q.len)) continue;
      let deep = 0;
      near(c.clone().subScalar(r), c.clone().addScalar(r), (q) => (deep = Math.max(deep, r - q.distanceTo(c))));
      if (deep > 0) ballHits++, (worst = Math.max(worst, deep));
    }
    out.push(`${hits}+${ballHits}/${worst.toFixed(4)}`);
  }
  return { elements: ph.count, balls: ph.sCount, scalePoints: pts.length, hitsWorst: out, ...(detail ? { hits: hitList } : {}) };
};
