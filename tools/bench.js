// Repeatable stills and frame timings, for checking that a change of code leaves the image as it
// was (or what it changes) and what it costs. Load it in the page (dev server):
//
//   await import('/tools/bench.js')
//   await creatureBench.snap('before-helix')                       // → captures/before-helix.png
//   await creatureBench.snap('before-pompom', { archetype: 'pompom', palette: 'auto' })
//   await creatureBench.time()                                     // ms per frame, drawn back to back
//   await creatureBench.breakdown()                                // what each pass / the shadows cost
//   creatureBench.grains()                                         // stems in the understory's grains, now
//   await creatureBench.cpuGpu()                                   // does the CPU or the GPU limit the frame
//
// snap() rebuilds the creature, advances the simulation by a fixed number of fixed steps with
// every clock at zero, turns off what is random from one run to the next (grain, motes) and
// waits for the focus to settle: two runs of the same code give the same file, bit for bit.
// Compare two stills with tools/imgdiff.py. Timings need the page in view (a hidden pane is
// throttled), and are medians of frames drawn back to back, each ended by a read-back: the
// GPU's own timer queries are not usable on tile-based GPUs.

const d = () => window.creatureDebug;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function snap(name, params = {}, steps = 120) {
  const c = d();
  c.render.animate = false;
  c.pacing.adaptive = false;
  c.motion.motes = 0;
  c.waves.uTime.value = 0;
  c.waves.uGaitPhase.value = 0;
  c.locomotion.clock = 0;
  c.locomotion.stride = 0;
  Object.assign(c.params, params);
  c.regenerate();
  for (let i = 0; i < steps; i++) {
    c.waves.uTime.value += 1 / 60;
    c.creature().physics.step(1 / 60);
    c.locomotion.update(1 / 60);
  }
  c.render.grain = 0;
  c.focusPoint.set(0, 0, 0);
  let last = -1;
  for (let k = 0; k < 60; k++) {
    await wait(400);
    const f = c.dof.uniforms.uFocus.value;
    if (Math.abs(f - last) < 1e-5) break;
    last = f;
  }
  const p = c.creature().physics;
  return { file: await c.capture(name), size: [innerWidth, innerHeight], elements: p.count, penetration: +p.maxPenetration.toFixed(5), hidden: document.hidden };
}

/** Median time of a whole frame (ms), animation frozen. */
async function time(frames = 40) {
  const c = d(), r = c.composer.renderer, gl = r.getContext();
  const px = new Uint8Array(4);
  const sync = () => {
    r.setRenderTarget(null);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  };
  const animate = c.render.animate;
  c.render.animate = false;
  for (let i = 0; i < 8; i++) c.composer.render(0);
  sync();
  const ts = [];
  for (let f = 0; f < frames; f++) {
    const t = performance.now();
    c.composer.render(0);
    sync();
    ts.push(performance.now() - t);
  }
  c.render.animate = animate;
  ts.sort((a, b) => a - b);
  return +ts[Math.floor(ts.length / 2)].toFixed(2);
}

/** What the frame costs, and how much less without each part (ms). */
async function breakdown() {
  const c = d(), r = c.composer.renderer, o = {};
  o.all = await time();
  const less = async () => +(o.all - (await time())).toFixed(2);
  for (const k of ['gi', 'subsurface', 'dof', 'smaa']) {
    c[k].enabled = false;
    o[k] = await less();
    c[k].enabled = true;
  }
  r.shadowMap.autoUpdate = false;
  o.shadowMaps = await less();
  r.shadowMap.autoUpdate = true;
  c.keys.forEach((l) => (l.castShadow = false));
  o.shadowsAndLightThrough = await less();
  c.keys.forEach((l) => (l.castShadow = true));
  o.again = await time();
  return o;
}

/** time() for several archetypes at the current settings. */
async function timeAll(list = ['helix', 'pompom', 'anemone', 'straws']) {
  const c = d(), o = {};
  for (const archetype of list) {
    Object.assign(c.params, { archetype, palette: 'auto' });
    c.pacing.adaptive = false;
    c.regenerate();
    c.render.animate = true;
    await wait(1500);
    o[archetype] = await time();
  }
  return o;
}

/**
 * The understory's grains (Builder.understory) are not in the physics: this measures how deep
 * any stem goes into one in the pose drawn now (stems as the physics has them, grains at rest
 * relative to the stems' roots: both ride the same waves). Returns the deepest overlap (world units of the creature, like
 * physics.maxPenetration), how many pairs overlap by more than 0.001, and the worst (stem i, s along it).
 */
function grains() {
  const c = d().creature(), p = c.physics;
  const balls = [];
  for (const kind of ['grain']) {
    const gm = c.group.children.find((m) => m.isInstancedMesh && m.count === (c.counts[kind]?.kept ?? -1) + (c.counts[kind]?.culled ?? 0) && m.count > 0);
    if (!gm) continue;
    const M = gm.matrix.clone(), e = M.elements;
    for (let k = 0; k < gm.count; k++) {
      gm.getMatrixAt(k, M);
      const w = Math.hypot(e[0], e[1], e[2]);
      if (w === 0) continue; // culled after the coat settled
      balls.push(e[12] + e[4] * 0.32, e[13] + e[5] * 0.32, e[14] + e[6] * 0.32, 0.5 * w);
    }
  }
  if (!balls.length) return null;
  // Stems by root, in cells as large as the longest stem.
  let maxL = 0;
  for (let i = 0; i < p.count; i++) maxL = Math.max(maxL, Math.hypot(p.tip[i * 3] - p.anchorNow[i * 3], p.tip[i * 3 + 1] - p.anchorNow[i * 3 + 1], p.tip[i * 3 + 2] - p.anchorNow[i * 3 + 2]));
  const cell = maxL + 0.02, grid = new Map();
  const key = (x, y, z) => ((Math.floor(x / cell) + 1024) * 2048 + (Math.floor(y / cell) + 1024)) * 2048 + (Math.floor(z / cell) + 1024);
  for (let i = 0; i < p.count; i++) {
    const k = key(p.root[i * 3], p.root[i * 3 + 1], p.root[i * 3 + 2]);
    (grid.get(k) ?? grid.set(k, []).get(k)).push(i);
  }
  let worst = 0, where = null, over = 0;
  for (let b = 0; b < balls.length; b += 4) {
    const bx = balls[b], by = balls[b + 1], bz = balls[b + 2], br = balls[b + 3];
    for (let a = -1; a <= 1; a++)
      for (let q = -1; q <= 1; q++)
        for (let w = -1; w <= 1; w++) {
          const l = grid.get(key(bx + a * cell, by + q * cell, bz + w * cell));
          if (l) for (const i of l) {
            const o = i * 3;
            const gx = bx - p.root[o], gy = by - p.root[o + 1], gz = bz - p.root[o + 2];
            const dx = p.tip[o] - p.anchorNow[o], dy = p.tip[o + 1] - p.anchorNow[o + 1], dz = p.tip[o + 2] - p.anchorNow[o + 2];
            const s = Math.min(1, Math.max(0, (gx * dx + gy * dy + gz * dz) / (dx * dx + dy * dy + dz * dz)));
            const pen = p.radiusAt(i, s) + br - Math.hypot(dx * s - gx, dy * s - gy, dz * s - gz);
            if (pen > 0.001) over++;
            if (pen > worst) (worst = pen), (where = { i, s: +s.toFixed(2) });
          }
        }
  }
  return { worst: +worst.toFixed(4), over, where };
}

/**
 * Which side limits the frame, the CPU or the GPU. Frozen: each frame's draw calls are timed on
 * the CPU as they are issued (`submit`), then the GPU is waited for (`total`): `gpu` ≈ total −
 * submit is what the GPU still had to do after the CPU was done. Live (the page's own loop, fixed
 * resolution): the period between frames, the physics step and the draw calls per frame on the
 * main thread. If `period` ≈ `physics + submit` + a little, the CPU limits; if `period` ≈ `total`
 * with the main thread idle part of the time, the GPU does. Needs the page in view.
 */
async function cpuGpu(seconds = 3) {
  const c = d(), r = c.composer.renderer, gl = r.getContext(), px = new Uint8Array(4);
  const sync = () => {
    r.setRenderTarget(null);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  };
  const adaptive = c.pacing.adaptive;
  c.pacing.adaptive = false;
  // Frozen, serialised.
  const animate = c.render.animate;
  c.render.animate = false;
  for (let i = 0; i < 8; i++) c.composer.render(0);
  sync();
  const sub = [], tot = [];
  for (let f = 0; f < 30; f++) {
    const t = performance.now();
    c.composer.render(0);
    const t1 = performance.now();
    sync();
    sub.push(t1 - t);
    tot.push(performance.now() - t);
  }
  c.render.animate = animate;
  // Live: the page's loop, with the physics step and the draw calls timed.
  const phys = c.creature().physics, step = phys.step, render = c.composer.render;
  const ps = [], rs = [], periods = [];
  phys.step = function (dt) {
    const t = performance.now();
    step.call(this, dt);
    ps.push(performance.now() - t);
  };
  c.composer.render = function (dt) {
    const t = performance.now();
    render.call(this, dt);
    rs.push(performance.now() - t);
  };
  let last = 0;
  await new Promise((done) => {
    const end = performance.now() + seconds * 1000;
    const tick = (now) => {
      if (last) periods.push(now - last);
      last = now;
      if (now < end) requestAnimationFrame(tick);
      else done();
    };
    requestAnimationFrame(tick);
  });
  delete phys.step;
  delete c.composer.render;
  c.pacing.adaptive = adaptive;
  const med = (a) => +a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)].toFixed(2);
  const sm = med(sub), tm = med(tot);
  return { frozen: { submit: sm, total: tm, gpu: +(tm - sm).toFixed(2) }, live: { refresh: med(periods), drawn: +((seconds * 1000) / rs.length).toFixed(2), physics: med(ps), submit: med(rs), fps: +(rs.length / seconds).toFixed(1), cadence: c.pacing.cadence, scale: c.pacing.scale }, pixels: [r.domElement.width, r.domElement.height] };
}

window.creatureBench = { snap, time, breakdown, timeAll, grains, cpuGpu };
