// Offline recorder for the presentation film. Load it in the page (dev server):
//
//   await import('/tools/film.js')
//   await creatureFilm.clip({ name: 'helix-a', params: { seed: 7, archetype: 'helix' }, seconds: 3 })
//
// Each clip rebuilds the creature, lets it settle for `warm` seconds of fixed steps, then draws
// `seconds × fps` frames at `size`, the camera gliding from `cam.from` to `cam.to` (orbit around
// `cam.target`: r = distance, az / el = azimuth / elevation in degrees, eased). Frames land in
// captures/film/<name>/00000.png …; tools/film.sh assembles them. Steps are fixed, so a clip is
// the same whatever the machine's speed; the page may even be hidden.
//
// Lighting per clip: `render`, `sss` and `studio` (the dark studio's gains, stage.ts DARK_STUDIO)
// override the settings for the clip; `light: { yaw }` turns the studio to face the camera (its
// middle azimuth) plus `yaw` degrees, so that a key and back light placed in the studio's frame
// (camera on +Z: keyZ < 0 is behind the subject) light every clip alike, e.g. against the light;
// `backdrop: [centre, edge, x?]` repaints the backdrop (sRGB hex) after the creature is built.

const d = () => window.creatureDebug;

function orbit(target, { r, az, el }) {
  const a = (az * Math.PI) / 180, e = (el * Math.PI) / 180;
  return [target[0] + r * Math.cos(e) * Math.sin(a), target[1] + r * Math.sin(e), target[2] + r * Math.cos(e) * Math.cos(a)];
}

const ease = (t) => t * t * (3 - 2 * t);
const lerp = (a, b, t) => a + (b - a) * t;

async function post(canvas, name, n) {
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  const res = await fetch(`/__frame?clip=${name}&n=${n}`, { method: 'POST', body: blob });
  if (!res.ok) throw new Error(`frame ${name}/${n}: ${res.status}`);
}

/** Records one clip. Returns { name, frames, penetration }. */
async function clip(spec) {
  const c = d();
  const { name, params = {}, seconds = 3, fps = 24, size = [1920, 1080], warm = 4, motion = {}, sss = {}, studio = {}, light = null, backdrop = null } = spec;
  const render = { ...spec.render };
  const cam = { target: [0, 0, 0], from: { r: 9, az: 20, el: 12 }, fov: 20, ...spec.cam };
  cam.to ??= cam.from;
  const saved = { render: { ...c.render }, motion: { ...c.motion }, params: { ...c.params } };
  const savedSss = Object.fromEntries(Object.keys(sss).map((k) => [k, c.sss[k].value]));
  const savedStudio = { ...c.darkStudio };
  if (light) render.studioYaw = ((lerp(cam.from.az, cam.to.az, 0.5) + (light.yaw ?? 0)) * Math.PI) / 180;
  try {
    c.film.active = true;
    c.film.size(size[0], size[1]);
    Object.assign(c.render, render);
    Object.assign(c.motion, motion);
    for (const [k, v] of Object.entries(sss)) c.sss[k].value = v;
    Object.assign(c.darkStudio, studio);
    Object.assign(c.params, params);
    c.regenerate();
    if (backdrop) c.backdrop(...backdrop);
    // cam.relative: distances are in units of the creature's size (its bounding extent).
    const unit = cam.relative ? c.creature().size : 1;
    c.camera.fov = cam.fov;
    c.camera.updateProjectionMatrix();
    const place = (t) => {
      const k = ease(Math.min(1, Math.max(0, t)));
      const o = {
        r: unit * lerp(cam.from.r, cam.to.r, k),
        az: lerp(cam.from.az, cam.to.az, k),
        el: lerp(cam.from.el, cam.to.el, k),
      };
      const tgt = cam.target.map((v, i) => unit * lerp(v, (cam.targetTo ?? cam.target)[i], k));
      c.camera.position.set(...orbit(tgt, o));
      c.camera.lookAt(...tgt);
      c.camera.updateMatrixWorld();
    };
    place(0);
    const dt = 1 / fps;
    for (let i = 0, n = Math.round(warm * fps); i < n; i++) c.film.step(dt);
    const frames = Math.round(seconds * fps);
    for (let i = 0; i < frames; i++) {
      place(i / Math.max(1, frames - 1));
      c.film.step(dt);
      await post(c.composer.renderer.domElement, name, i);
    }
    return { name, frames, penetration: +c.creature().physics.maxPenetration.toFixed(4) };
  } finally {
    Object.assign(c.render, saved.render);
    Object.assign(c.motion, saved.motion);
    for (const [k, v] of Object.entries(savedSss)) c.sss[k].value = v;
    Object.assign(c.darkStudio, savedStudio);
    Object.assign(c.params, saved.params);
    c.film.active = false;
    window.dispatchEvent(new Event('resize'));
  }
}

/** One still of a clip's set-up (frame 0 only, after the warm-up): for framing. */
async function still(spec) {
  return clip({ ...spec, name: `${spec.name}-still`, seconds: 1 / (spec.fps ?? 24) });
}

window.creatureFilm = { clip, still };

/**
 * Records the clips listed in a JSON file (tools/film_cast.json), optionally only those whose
 * name matches `only` (a RegExp). Runs in the background: progress in creatureFilm.log.
 */
function batch(url = '/tools/film_cast.json', only = null, still = false) {
  const log = (window.creatureFilm.log = []);
  window.creatureFilm.done = (async () => {
    const specs = await (await fetch(url, { cache: 'no-store' })).json();
    for (const s of specs) {
      if (only && !only.test(s.name)) continue;
      const t = performance.now();
      try {
        const r = still ? await window.creatureFilm.still(s) : await clip(s);
        log.push(`${r.name} ${r.frames}f pen ${r.penetration} ${Math.round(performance.now() - t)} ms`);
      } catch (e) {
        log.push(`${s.name} ERR ${e.message}`);
      }
    }
    log.push('done');
  })();
  return 'started';
}
window.creatureFilm.batch = batch;
