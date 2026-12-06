import * as THREE from 'three';
import { compare, cycleCompare, layoutCompare, shot } from './compare';
import { ARCHETYPES, DEFAULT_PARAMS, detailMode, generateCreature, updateDetail, type Creature, type CreatureParams } from './creature';
import { sss } from './flesh';
import { autoFocus, focusPoint, rackFocus, resetFocus, surfaceAt } from './focus';
import { buildGui } from './gui';
import { Locomotion, motion } from './motion';
import { FramePacer } from './pacing';
import { PALETTE_NAMES } from './palettes';
import type { PathTraceView } from './pathtrace';
import { physicsSettings, touch } from './physics';
import { applyPost, composer, dof, finish, gi, motes, resizePipeline, scenePass, smaa, subsurface } from './pipeline';
import { installPointer, updateTouch } from './pointer';
import { randomSeed } from './rng';
import { render } from './settings';
import { applyLighting, DARK_STUDIO, back, BASE_RATIO, camera, controls, keyCentre, keys, paintBackdrop, renderer, scene } from './stage';
import { buildUi } from './ui';
import { waves } from './waves';

/**
 * Entry point: the current creature, the frame loop and the wiring between the parts
 * (stage.ts: scene and lights · pipeline.ts: passes · pacing.ts: frame pacing · gui.ts: panel ·
 * pointer.ts, focus.ts: interaction · compare.ts: film-frame comparison).
 */

// ----- settings ------------------------------------------------------------------------

// Opens on the creature the owner settled on (space draws another seed).
const params: CreatureParams = { ...DEFAULT_PARAMS };

// Whether the type and the palette were asked for (in the interface or the link) and are kept
// for the next creatures, or are only the opening creature's and new ones draw their own.
let typeChosen = false;
let paletteChosen = false;

// Restore a creature from the URL hash (#seed=123&type=frill&palette=violet&v=1).
{
  const h = new URLSearchParams(location.hash.slice(1));
  const seed = Number(h.get('seed'));
  if (Number.isFinite(seed) && h.has('seed')) params.seed = seed;
  const type = h.get('type');
  if (type && (ARCHETYPES as readonly string[]).includes(type)) {
    params.archetype = type as CreatureParams['archetype'];
    typeChosen = true;
  } else if (h.has('seed')) params.archetype = 'auto';
  const palette = h.get('palette');
  if (palette && PALETTE_NAMES.includes(palette)) {
    params.palette = palette;
    paletteChosen = true;
  } else if (h.has('seed')) params.palette = 'auto';
  // (Links from before traits existed have no v: their creatures are built as they were.)
  if (h.has('seed')) params.variety = Math.min(1, Math.max(0, Number(h.get('v')) || 0));
}

if (shot) {
  Object.assign(params, shot.params);
  if (shot.render) Object.assign(render, shot.render);
  render.autoRotate = false;
  // The shot is a fixed frame to compare: the body keeps its gait but stays put.
  // (At the amplitude the cameras of the shots were fitted with.)
  motion.gait = 0.67;
  motion.travel = 0;
  motion.wander = 0;
  motion.motes = 0;
  camera.fov = shot.camera.fov;
  camera.position.set(...shot.camera.position);
  controls.target.set(...shot.camera.target);
  camera.updateProjectionMatrix();
}

const pacer = new FramePacer(renderer.getContext() as WebGL2RenderingContext, BASE_RATIO, (scale) => {
  renderer.setPixelRatio(BASE_RATIO * scale);
  resize();
});
// (The comparison shots are drawn at full resolution, whatever the frame rate.)
pacer.state.adaptive = !shot;

// ----- creature --------------------------------------------------------------------------

let creature: Creature | null = null;
// The creature rides a rig that carries its travel (attitude, lead on the camera); see motion.ts.
const locomotion = new Locomotion(scene, motes);
const hud = document.getElementById('hud')!;

function regenerate() {
  const previous = creature;
  pacer.newLoad();
  const t0 = performance.now();
  creature = generateCreature(params);
  locomotion.setCreature(creature, previous);
  previous?.dispose();
  waves.uAnchor.value.copy(creature.anchor);
  waves.uReach.value = creature.reach;
  waves.uSize.value = creature.size;
  paintBackdrop(creature.palette.bg, creature.palette.bgEdge, render.backdropX);
  resetFocus();

  const ms = Math.round(performance.now() - t0);
  let instances = 0;
  creature.group.traverse((o) => {
    if ((o as THREE.InstancedMesh).isInstancedMesh) instances += (o as THREE.InstancedMesh).count;
  });
  // (The figures are for the comparison mode; the interface names the creature, ui.ts.)
  hud.textContent = shot ? `seed ${params.seed} · ${creature.archetype} · ${creature.paletteName} · ${instances.toLocaleString('fr-FR')} instances · ${ms} ms` : '';
  ui?.update({ seed: params.seed, archetype: creature.archetype, paletteName: creature.paletteName, askedType: params.archetype, askedPalette: params.palette, dark: creature.palette.dark });
  const hash = new URLSearchParams({ seed: String(params.seed) });
  if (params.archetype !== 'auto') hash.set('type', params.archetype);
  if (params.palette !== 'auto') hash.set('palette', params.palette);
  if (params.variety > 0) hash.set('v', String(params.variety));
  // In comparison mode the URL keeps naming the shot, so a reload brings the same comparison back.
  if (!shot) history.replaceState(null, '', `#${hash}`);
}

/** Builds the creature the params now name, behind the interface's veil (one at a time). */
let building = false;
let pending = false;
async function rebuild() {
  if (shot || !ui) {
    regenerate();
    gui.controllersRecursive().forEach((c) => c.updateDisplay());
    return;
  }
  if (building) {
    pending = true;
    return;
  }
  building = true;
  do {
    pending = false;
    await ui.veiled(regenerate);
  } while (pending);
  building = false;
  gui.controllersRecursive().forEach((c) => c.updateDisplay());
}

/** A new seed, with the full variety of traits it brings (Builder.trait). */
function newCreature() {
  params.seed = randomSeed();
  if (!typeChosen) params.archetype = 'auto';
  if (!paletteChosen) params.palette = 'auto';
  params.variety = 1;
  void rebuild();
}

function resize() {
  const w = window.innerWidth;
  const h = shot ? Math.round((w * 9) / 16) : window.innerHeight;
  if (shot) layoutCompare(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  resizePipeline(w, h);
}
window.addEventListener('resize', resize);

function applySettings() {
  applyLighting(render, !!creature?.palette.dark);
  applyPost(render, !!creature?.palette.dark);
  // Mesh detail follows the size of the elements on screen, taken at the nearest part of the
  // creature (about 1.5 in front of what the camera looks at).
  if (creature) {
    const near = Math.max(1, camera.position.distanceTo(controls.target) - 1.5);
    // (At the full resolution, whatever the adaptive one is: or a lighter mesh buys a higher
    // resolution, which calls the full mesh back, and so on.)
    updateDetail(creature, (renderer.domElement.clientHeight * BASE_RATIO) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * near));
  }
}

// ----- path-traced reference (not real time) ---------------------------------------------

let pathView: PathTraceView | null = null;
let hudBase = '';
const pt = { sss: false, bounces: 8, toggle: () => void togglePathTrace() };

/** Freezes the creature in its pose of the moment and path traces it over the real-time view. */
async function togglePathTrace(on?: boolean): Promise<string> {
  if (pathView?.active && on !== true) {
    pathView.stop();
    hud.textContent = hudBase;
    return 'stopped';
  }
  if (on === false || !creature) return 'stopped';
  hudBase = hud.textContent ?? '';
  hud.textContent = 'path tracing : préparation…';
  try {
    pathView ??= new (await import('./pathtrace')).PathTraceView();
    applySettings();
    const size = renderer.getSize(new THREE.Vector2());
    // The lens: the real-time aperture setting mapped to an f-number (wide open ≈ f/1.4).
    await pathView.start(creature, camera, size.x, size.y, renderer.getPixelRatio(), {
      keyPosition: keyCentre.clone(),
      keyTargetY: render.keyTargetY,
      keyIntensity: render.keyLight * render.keyDistance * render.keyDistance,
      keyAngle: render.keyAngle,
      keyRadius: render.keySize * 0.8,
      backPosition: back.position.clone(),
      backIntensity: render.backLight,
      environment: scene.environmentIntensity,
      bg: creature.palette.bg,
      bgEdge: creature.palette.bgEdge,
      focusDistance: dof.uniforms.uFocus.value,
      fStop: render.aperture > 0 ? 5.6 / render.aperture : 0,
      sss: pt.sss,
      bounces: pt.bounces,
    });
    return 'started';
  } catch (err) {
    hud.textContent = `path tracing indisponible : ${(err as Error).message}`;
    pathView?.stop();
    return `failed: ${(err as Error).message}`;
  }
}

// ----- stills ------------------------------------------------------------------------------

function exportPNG(scale: number) {
  const pr = renderer.getPixelRatio();
  renderer.setPixelRatio(BASE_RATIO * scale);
  resize();
  applySettings();
  composer.render(0);
  renderer.domElement.toBlob((blob) => {
    if (!blob) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `creature-${params.seed}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }, 'image/png');
  renderer.setPixelRatio(pr);
  resize();
}

/**
 * Dev helper for the comparison workflow: renders one frame at the comparison size (800×450 CSS
 * pixels in shot mode) and saves it to captures/<name>.png through the dev server. Returns the
 * file path. Use from the console or a browser tool: await creatureDebug.capture('crest').
 */
async function capture(name: string): Promise<string> {
  applySettings();
  composer.render(0);
  // With the path-traced reference on, that is what gets saved.
  const url = pathView?.active ? pathView.snapshot() : renderer.domElement.toDataURL('image/png');
  const r = await fetch(`/__capture?name=${encodeURIComponent(name)}`, { method: 'POST', body: url });
  return r.text();
}

// ----- interface ---------------------------------------------------------------------------

const gui = buildGui({ params, shot: !!shot, pacer, regenerate, resize, exportPNG, pathTrace: pt });

// (Not in comparison mode, where the panel is the interface.)
const ui = shot
  ? null
  : buildUi({
      setType(type) {
        // A type asked for comes with a creature of its own, not the same seed rebuilt.
        params.archetype = type;
        typeChosen = type !== 'auto';
        newCreature();
      },
      setPalette(name) {
        params.palette = name;
        paletteChosen = name !== 'auto';
        void rebuild();
      },
      newCreature,
      exportPNG: () => exportPNG(2),
      toggleSettings() {
        return !gui.domElement.classList.toggle('cm-hidden');
      },
    });

window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.code === 'KeyH') {
    const on = !(ui ? ui.visible : !gui._hidden);
    ui?.setVisible(on);
    gui.show(on);
    hud.style.display = on ? '' : 'none';
  }
  if (ui && (e.code === 'ArrowLeft' || e.code === 'ArrowRight')) ui.stepType(e.code === 'ArrowLeft' ? -1 : 1);
  if (ui && (e.code === 'ArrowUp' || e.code === 'ArrowDown')) {
    e.preventDefault();
    ui.stepPalette(e.code === 'ArrowUp' ? -1 : 1);
  }
  if (e.code === 'KeyC' && shot) {
    cycleCompare();
    resize();
  }
  if (e.code === 'KeyP') void togglePathTrace();
  if (e.code === 'Space') {
    e.preventDefault();
    newCreature();
  }
});

installPointer(() => creature, !shot);

// ----- loop ------------------------------------------------------------------------------

let physicsMs = 0;
let frames = 0;

/**
 * Offline recording (tools/film.js): while `film.active` the real-time loop stands aside and the
 * recorder advances the world by fixed steps and draws each frame at a fixed size.
 */
const film = {
  active: false,
  /** Fixed render size in pixels (pixel ratio 1), whatever the window. */
  size(w: number, h: number) {
    renderer.setPixelRatio(1);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    resizePipeline(w, h);
  },
  /** Advances the simulation by dt in `sub` equal steps, then draws one frame. */
  step(dt: number, sub = 2) {
    const h = dt / sub;
    for (let i = 0; i < sub; i++) {
      waves.uTime.value += h;
      creature?.physics.step(h);
      locomotion.update(h);
    }
    finish.uniforms.uTime.value += dt;
    dof.uniforms.uFocus.value = rackFocus(dt);
    applySettings();
    composer.render(dt);
    if (frames++ % 3 === 0 && creature) autoFocus();
  },
};

function frame(now: number) {
  requestAnimationFrame(frame);
  if (film.active) return;
  const dt = pacer.begin(now);
  if (dt < 0) return;
  const animate = render.animate && !pathView?.active;
  if (animate) {
    waves.uTime.value += dt;
    const t0 = performance.now();
    updateTouch(dt, creature);
    creature?.physics.step(dt);
    physicsMs = physicsMs * 0.95 + (performance.now() - t0) * 0.05;
  }
  locomotion.update(animate ? dt : 0);
  finish.uniforms.uTime.value += dt;
  controls.update(dt);
  dof.uniforms.uFocus.value = rackFocus(dt);
  applySettings();
  if (pathView?.active) {
    hud.textContent = `path tracing : ${pathView.status} · ${Math.round(pathView.samples)} échantillons   —   P : revenir au temps réel`;
    return;
  }
  composer.render(dt);
  // Read the depth of the frame just drawn (the G-buffer is complete at this point).
  if (frames++ % 12 === 0 && creature) autoFocus();
  // The loading screen (index.html) lifts once a few frames are out: shaders compiled, coat moving.
  if (frames === 4) {
    const loader = document.getElementById('loader');
    loader?.classList.add('done');
    setTimeout(() => loader?.remove(), 1400);
    ui?.reveal();
  }
  pacer.submitted();
}

// Two frames for the loading screen to be painted before the page stalls on the first creature.
requestAnimationFrame(() =>
  requestAnimationFrame(() => {
    resize();
    regenerate();
    requestAnimationFrame(frame);
  }),
);

// Handy from the devtools console.
Object.assign(window as unknown as Record<string, unknown>, {
  creatureDebug: {
    params, regenerate, render, scene, scenePass, key: keys[0], keys, subsurface, back, gi, dof, smaa, composer, waves, sss, physicsSettings, touch, motion, locomotion, compare, darkStudio: DARK_STUDIO,
    detail: detailMode, physicsMs: () => physicsMs, pacing: pacer.state, creature: () => creature, focusPoint, surfaceAt, camera, capture, film, pathTrace: togglePathTrace, pathView: () => pathView, pt,
  },
});
