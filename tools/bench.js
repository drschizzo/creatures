// Repeatable stills and frame timings, for checking that a change of code leaves the image as it
// was (or what it changes) and what it costs. Load it in the page (dev server):
//
//   await import('/tools/bench.js')
//   await creatureBench.snap('before-helix')                       // → captures/before-helix.png
//   await creatureBench.snap('before-pompom', { archetype: 'pompom', palette: 'auto' })
//   await creatureBench.time()                                     // ms per frame, drawn back to back
//   await creatureBench.breakdown()                                // what each pass / the shadows cost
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

window.creatureBench = { snap, time, breakdown, timeAll };
