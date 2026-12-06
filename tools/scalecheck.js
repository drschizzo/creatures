// Crossing test for the scales of `ecailles` (they are not simulated): each is a disc of radius
// 0.5 d at the end of a stem (the instance's Y, of length |Y|), nodding about its root by the flap
// of waves.ts at time t. Counted: discs through discs, stems through discs, discs through beads.
// In the page: await import('/tools/scalecheck.js'); scaleCheck([0, 1, 2, 3])
import * as THREE from 'three';

window.scaleCheck = (times = [0, 0.8, 1.6, 2.4, 3.2], flap = 0.09) => {
  const d = window.creatureDebug;
  let mesh = null, beads = null;
  d.scene.traverse((o) => {
    if (!o.isInstancedMesh) return;
    o.geometry.computeBoundingBox();
    if (o.geometry.boundingBox.max.y > 0.95) mesh = o;
    else beads = o;
  });
  if (!mesh) return 'no scales';
  const amp = (d.waves.uWaveAmp.value / 0.37) * flap, speed = d.waves.uWaveSpeed.value;
  const m = new THREE.Matrix4(), X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3(), root = new THREE.Vector3();
  const rest = [];
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, m);
    m.extractBasis(X, Y, Z);
    root.setFromMatrixPosition(m);
    rest.push({ root: root.clone(), x: X.clone().normalize(), y: Y.clone().normalize(), z: Z.clone().normalize(), d: X.length(), len: Y.length() });
  }
  const ball = [];
  if (beads)
    for (let i = 0; i < beads.count; i++) {
      beads.getMatrixAt(i, m);
      m.extractBasis(X, Y, Z);
      root.setFromMatrixPosition(m);
      ball.push({ c: root.clone().addScaledVector(Y, 0.32), r: X.length() * 0.5 });
    }
  const out = [];
  for (const t of times) {
    const ft = t * speed;
    const s = rest.map((r) => {
      const fp = r.root.x * 0.7 + r.root.y * 2.6 + r.root.z * 0.5;
      const a = amp * (1 + 0.75 * Math.sin(fp - ft * 1.3) + 0.25 * Math.sin(fp * 0.43 + r.root.x * 1.1 + ft * 0.6));
      const x = r.x.clone().applyAxisAngle(r.z, a), n = r.y.clone().applyAxisAngle(r.z, a);
      const end = r.root.clone().addScaledVector(n, r.len);
      // (The disc is set off from the stem by 0.3 d along the instance's X: TACK_OFFSET.)
      const c = end.clone().addScaledVector(x, 0.3 * r.d);
      const pts = [c.clone()];
      for (const k of [0.4, 0.75, 1])
        for (let j = 0; j < 16; j++) {
          const q = (j / 16) * Math.PI * 2;
          pts.push(c.clone().addScaledVector(x, Math.cos(q) * 0.5 * r.d * k).addScaledVector(r.z, Math.sin(q) * 0.5 * r.d * k));
        }
      return { c, n, rad: 0.5 * r.d, h: 0.035 * r.len, pts, d: r.d, root: r.root, end };
    });
    let pairs = 0, stems = 0, worst = 0, hitBeads = 0, worstBead = 0;
    const v = new THREE.Vector3(), w = new THREE.Vector3();
    for (let i = 0; i < s.length; i++) {
      for (let j = 0; j < s.length; j++) {
        if (i === j || s[i].c.distanceTo(s[j].c) > s[i].rad + s[j].rad) continue;
        // A crossing: a chord of one disc goes through the other's plane inside the other disc.
        // Its depth: how far inside the other's rim that happens, in diameters.
        let deep = 0;
        const rim = s[i].pts.slice(-16);
        for (let k = 0; k < 16; k++)
          for (const q of [rim[(k + 8) % 16], rim[(k + 5) % 16], rim[(k + 2) % 16]]) {
            const a = v.subVectors(rim[k], s[j].c).dot(s[j].n), b2 = w.subVectors(q, s[j].c).dot(s[j].n);
            if (a * b2 >= 0) continue;
            w.lerpVectors(rim[k], q, a / (a - b2)).sub(s[j].c);
            deep = Math.max(deep, s[j].rad - w.length());
          }
        // The stem of i through the disc of j.
        {
          const a = v.subVectors(s[i].root, s[j].c).dot(s[j].n), b2 = w.subVectors(s[i].end, s[j].c).dot(s[j].n);
          if (a * b2 < 0) {
            w.lerpVectors(s[i].root, s[i].end, a / (a - b2)).sub(s[j].c);
            if (w.length() < s[j].rad) stems++;
          }
        }
        if (deep > 0) pairs++, (worst = Math.max(worst, deep / s[i].d));
      }
      for (const b of ball) {
        if (s[i].c.distanceTo(b.c) > s[i].rad + b.r) continue;
        let deep = 0;
        for (const p of s[i].pts) deep = Math.max(deep, b.r - p.distanceTo(b.c));
        if (deep > 0) hitBeads++, (worstBead = Math.max(worstBead, deep / b.r));
      }
    }
    out.push({ t, scales: s.length, pairs: pairs / 2, stems, worst: +worst.toFixed(3), beads: hitBeads, worstBead: +worstBead.toFixed(2) });
  }
  return out;
};
