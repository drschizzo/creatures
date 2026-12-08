// Close views for judging the shadows (trunk, seed 838877425): load in the page (dev server),
//
//   await import('/tools/shadowshots.js')
//   await shadowShots.shoot('after')        // → captures/after-wide.png, after-neck.png, afternb-neck.png, …
//   await shadowShots.burst('burst', 'heap') // six stills a tenth of a second apart, animation running
//
// The "nb" stills are without the screen-space subsurface blur and the softening of the finish
// pass, which hide the grain and the texels of the shadows. Set the pane to 1280 × 720 first and
// reload, or the stills of two runs are not the same size.

const d = () => window.creatureDebug;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export const VIEWS = {
  neck: [[-6.5, 0.2, -6.0], [-0.9, 0.0, 0.2], 9],
  heap: [[-2, -1, -10.5], [0.3, -0.2, 0], 9],
  frills: [[2.5, -0.5, -10], [1.7, 0, 0], 11],
  throat: [[7, -1.5, -8], [1.4, -0.2, 0], 11],
};

export async function view(k, views = VIEWS) {
  const c = d(), [p, t, f] = views[k];
  for (let i = 0; i < 2; i++) {
    c.camera.position.set(...p);
    c.controls.target.set(...t);
    c.camera.fov = f;
    c.camera.updateProjectionMatrix();
    c.controls.update();
    await wait(200);
  }
}

export async function shoot(prefix, params = {}, views = VIEWS, raw = true) {
  await import('/tools/bench.js');
  // (The same resolution from one run to the next, whatever the pacer had settled on.)
  d().pacing.adaptive = false;
  d().pacer.setScale(0.95);
  await wait(300);
  const c = d(), r = await window.creatureBench.snap(`${prefix}-wide`, params);
  c.render.aperture = 0;
  c.render.grain = 0;
  const saved = [c.render.sssAmount, c.render.soften];
  for (const k of Object.keys(views)) {
    await view(k, views);
    await c.capture(`${prefix}-${k}`);
    if (!raw) continue;
    c.render.sssAmount = 0;
    c.render.soften = 0;
    await c.capture(`${prefix}nb-${k}`);
    [c.render.sssAmount, c.render.soften] = saved;
  }
  const el = c.composer.renderer.domElement;
  return { penetration: r.penetration, hidden: r.hidden, pixels: [el.width, el.height] };
}

/** Stills of a moving creature, `gap` ms apart: do the shadows hold still where nothing moves? */
export async function burst(prefix, k, n = 6, gap = 100) {
  const c = d();
  c.render.animate = true;
  c.render.aperture = 0;
  c.render.grain = 0;
  c.motion.motes = 0;
  await view(k);
  await wait(1500);
  for (let i = 0; i < n; i++) {
    await c.capture(`${prefix}-${i}`);
    await wait(gap);
  }
}

/** The shadow terms alone (flesh.ts uDebug): key, key at the pole, back, back at the pole, light crossed. */
export async function terms(prefix, k) {
  const c = d();
  const saved = { gi: c.gi.enabled, subsurface: c.subsurface.enabled, dof: c.dof.enabled };
  c.gi.enabled = c.subsurface.enabled = c.dof.enabled = false;
  await view(k);
  for (const [i, n] of ['key', 'keypole', 'back', 'backpole', 'cross'].entries()) {
    c.sss.uDebug.value = i + 1;
    await c.capture(`${prefix}-${n}`);
  }
  c.sss.uDebug.value = 0;
  Object.assign(c.gi, { enabled: saved.gi });
  c.subsurface.enabled = saved.subsurface;
  c.dof.enabled = saved.dof;
}

window.shadowShots = { VIEWS, view, shoot, burst, terms };
