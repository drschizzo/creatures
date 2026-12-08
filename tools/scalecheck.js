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
