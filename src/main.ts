import * as THREE from 'three';
import { compare, cycleCompare, layoutCompare, shot } from './compare';
import { ARCHETYPES, DEFAULT_PARAMS, detailMode, pruneDebug, understorySettings, generateCreature, updateDetail, type Creature, type CreatureParams } from './creature';
import { sss } from './flesh';
import { backShadow, keyShadow, SHADOW } from './shadows';
import { autoFocus, focusPoint, rackFocus, resetFocus, surfaceAt } from './focus';
import { buildGui } from './gui';
import { Locomotion, motion } from './motion';
import { FramePacer } from './pacing';
import { PALETTE_NAMES } from './palettes';
import { physicsSettings, touch } from './physics';
import { applyPost, composer, dof, finish, gi, motes, resizePipeline, scenePass, smaa, subsurface } from './pipeline';
import { installPointer, updateTouch } from './pointer';
import { installLightGrip } from './lightGrip';
import { createRng, randomSeed } from './rng';
import { render } from './settings';
import { applyLighting, setShadowSubject, DARK_STUDIO, back, BASE_RATIO, camera, controls, keyCentre, keys, paintBackdrop, renderer, scene } from './stage';
import { buildUi, type Slot } from './ui';
import { GENES, shareOf, sizeRange, type Composition, type Parent } from './creature/archetypes/hybride';
import { BODY_KINDS, ELEMENT_KINDS, isBody, isElement, isLayout, MAX_ELEMENTS, trunkFits, type BodyKind } from './creature/mix/catalog';
import type { CoatKind } from './creature/mix/coats';
import type { Layout } from './creature/mix/catalog';
import { waves } from './waves';

type Sizes = Partial<Record<CoatKind, [number, number]>>;
type Shares = Partial<Record<CoatKind, number>>;

/**
 * Entry point: the current creature, the frame loop and the wiring between the parts
 * (stage.ts: scene and lights · pipeline.ts: passes · pacing.ts: frame pacing · gui.ts: panel ·
 * pointer.ts, focus.ts: interaction · compare.ts: film-frame comparison).
 */

// ----- settings ------------------------------------------------------------------------

// Opens on the creature the owner settled on (space draws another seed).
const params: CreatureParams = { ...DEFAULT_PARAMS };

// A creature is composed: a body and the kinds of element on it (mix/catalog.ts); or it is one of
// the film's specimens, shown apart. A locked part keeps its value for the next creatures; the
// others are drawn again. Whether the palette was asked for, likewise.
const locks: { body: BodyKind | null; elements: CoatKind[] | null } = { body: null, elements: null };
let paletteChosen = false;

// Restore a creature from the URL hash (#seed=123&type=frill&palette=violet&v=1).
{
  const h = new URLSearchParams(location.hash.slice(1));
  const seed = Number(h.get('seed'));
  if (Number.isFinite(seed) && h.has('seed')) params.seed = seed;
  const type = h.get('type');
  if (type && (ARCHETYPES as readonly string[]).includes(type)) params.archetype = type as CreatureParams['archetype'];
  else if (h.has('seed')) params.archetype = 'auto';
  const palette = h.get('palette');
  if (palette && PALETTE_NAMES.includes(palette)) {
    params.palette = palette;
    paletteChosen = true;
  } else if (h.has('seed')) params.palette = 'auto';
  // (Links from before traits existed have no v: their creatures are built as they were.)
  if (h.has('seed')) params.variety = Math.min(1, Math.max(0, Number(h.get('v')) || 0));
  // A composed creature (#body=cluster&el=straws,frills), or one of the first crosses (#mix=a,b).
  const body = h.get('body'), els = (h.get('el') ?? '').split(',').filter(isElement).slice(0, MAX_ELEMENTS);
  if (isBody(body) && els.length) Object.assign(params, { archetype: 'hybride', body, elements: els });
  // The layout asked for (#layout=bands), kept for the next creatures.
  const layout = h.get('layout');
  params.layout = isLayout(layout) ? layout : null;
  // The body's shape (#n=5&trunk=hollow; trunk=1 is the solid one).
  params.count = h.has('n') && Number.isFinite(Number(h.get('n'))) ? Number(h.get('n')) : null;
  const trunk = h.get('trunk');
  params.trunk = trunk === 'hollow' ? 'hollow' : trunk === '1' || trunk === 'solid' ? 'solid' : null;
  // The size range of each kind of element (#sz=straws:0.6-1.4,fur:1-1.8).
  params.sizes = parseSizes(h.get('sz'));
  // The share of the body each kind of element takes, as a factor (#sh=fur:2,straws:0.5).
  params.shares = parseShares(h.get('sh'));
  const mix = h.get('mix');
  params.parents = mix ? mix.split(',') : null;
  // The parts kept (#lock=body,elements), on what the link names.
  const lock = (h.get('lock') ?? '').split(',');
  if (lock.includes('body') && isBody(body)) locks.body = body;
  if (lock.includes('elements') && els.length) locks.elements = els;
}

/** "straws:0.6-1.4,fur:1-1.8" → the ranges it names. */
function parseSizes(text: string | null): Sizes | null {
  const out: Sizes = {};
  for (const part of (text ?? '').split(',')) {
    const [k, range] = part.split(':');
    const [lo, hi] = (range ?? '').split('-').map(Number);
    if (isElement(k) && Number.isFinite(lo) && Number.isFinite(hi)) out[k] = sizeRange([lo, hi]);
  }
  return Object.keys(out).length ? out : null;
}
/** "fur:2,straws:0.5" → the share factors it names. */
function parseShares(text: string | null): Shares | null {
  const out: Shares = {};
  for (const part of (text ?? '').split(',')) {
    const [k, w] = part.split(':');
    if (isElement(k) && w && Number.isFinite(Number(w))) out[k] = shareOf(Number(w));
  }
  return Object.keys(out).length ? out : null;
}
/** The share factors that change something, for the link. */
function formatShares(shares: Shares | null | undefined): string {
  return Object.entries(shares ?? {})
    .filter(([, w]) => w != null && w !== 1)
    .map(([k, w]) => `${k}:${+w!.toFixed(2)}`)
    .join(',');
}
/** The ranges that change something, for the link. */
function formatSizes(sizes: Sizes | null | undefined): string {
  return Object.entries(sizes ?? {})
    .filter(([, r]) => r && (r[0] !== 1 || r[1] !== 1))
    .map(([k, r]) => `${k}:${+r![0].toFixed(2)}-${+r![1].toFixed(2)}`)
    .join(',');
}

if (shot) {
  // (The film's shots are built as before traits existed, whatever the opening creature's variety.)
  Object.assign(params, { variety: 0, body: null, elements: null }, shot.params);
  if (shot.render) Object.assign(render, shot.render);
  render.autoRotate = false;
  // The shot is a fixed frame to compare: the body keeps its gait but stays put.
  // (At the amplitude the cameras of the shots were fitted with.)
  motion.gait = 0.67;
  motion.travel = 0;
  // (And the gait it was fitted with: on its foot, not swimming.)
  motion.gaitKind = 'auto';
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
  setShadowSubject(creature.group);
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
  hud.textContent = shot ? `seed ${params.seed} · ${creature.archetype} · ${creature.paletteName} · ${instances.toLocaleString('en-US')} instances · ${ms} ms` : '';
  syncUi();
}

/**
 * What the current creature is made of: its own composition, or for a film specimen the body and
 * the element it hands down (the start of a composition when one is asked for from there).
 */
function current(): Composition {
  if (creature?.composition) return creature.composition as Composition;
  const g = GENES[(creature?.archetype ?? 'helix') as Parent];
  return { body: g.body, elements: [g.coat] };
}

/** The interface and the link, after a new creature, a lock or a change waiting to be applied. */
function syncUi() {
  if (!creature) return;
  const specimen = creature.archetype === 'hybride' ? null : creature.archetype;
  const c = creature.composition as Composition | null;
  if (ui) {
    // While changes wait to be applied, the dock shows them (the creature is still the old one).
    const d = draft;
    const same = !!c && !!d && d.body === c.body && d.elements.join() === c.elements.join() && d.trunk === (c.trunk ?? null);
    ui.update({
      seed: params.seed,
      specimen: d?.touched.has('composition') ? null : specimen,
      body: d ? d.body : (c?.body ?? null),
      elements: d ? d.elements : (c?.elements ?? []),
      count: d ? (d.count ?? (same ? (c?.count ?? null) : null)) : (c?.count ?? null),
      countAsked: d ? d.count != null : params.count != null,
      trunk: d ? d.trunk : (c?.trunk ?? null),
      layout: d ? (d.layout ?? (same ? ((c?.layout as Layout | undefined) ?? null) : null)) : ((c?.layout as Layout | undefined) ?? null),
      askedLayout: d ? (d.layout ?? 'auto') : isLayout(params.layout) ? params.layout : 'auto',
      locked: d ? { body: !!d.locks.body, elements: !!d.locks.elements } : { body: !!locks.body, elements: !!locks.elements },
      paletteName: d && d.palette !== 'auto' ? d.palette : creature.paletteName,
      askedPalette: d ? d.palette : params.palette,
      sizes: (d ? d.sizes : params.sizes) ?? {},
      shares: (d ? d.shares : params.shares) ?? {},
      pending: !!d,
      dark: creature.palette.dark,
    });
  }
  const hash = new URLSearchParams({ seed: String(params.seed) });
  // (A creature asked for by name is named in the link; 'auto' stays so, or its palette would
  // change on reload: the type is drawn before it.)
  if (params.archetype === 'hybride' && c) {
    hash.set('body', c.body);
    hash.set('el', c.elements.join(','));
    if (params.layout) hash.set('layout', params.layout);
    if (params.count != null && c.count != null) hash.set('n', String(c.count));
    if (c.trunk) hash.set('trunk', c.trunk);
    const sz = formatSizes(params.sizes);
    if (sz) hash.set('sz', sz);
    const sh = formatShares(params.shares);
    if (sh) hash.set('sh', sh);
  } else if (params.archetype !== 'auto') hash.set('type', params.archetype);
  if (params.palette !== 'auto') hash.set('palette', params.palette);
  if (params.variety > 0) hash.set('v', String(params.variety));
  const locked = (['body', 'elements'] as const).filter((s) => locks[s]);
  if (locked.length && c) hash.set('lock', locked.join(','));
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

/** Composes the creature of this body and these elements. */
function compose(body: BodyKind, elements: CoatKind[]) {
  Object.assign(params, { archetype: 'hybride', body, elements: [...elements], parents: null });
}

/**
 * Changes asked for in the dock and not yet applied: a creature takes a few seconds to build, so
 * the changes are gathered here, shown in the dock, and built all at once (Apply, or Enter).
 * `touched` says what was changed: the composition (body, elements, count, trunk, layout), the
 * palette, the sizes.
 */
interface Draft {
  body: BodyKind;
  elements: CoatKind[];
  count: number | null;
  trunk: 'solid' | 'hollow' | null;
  layout: Layout | null;
  palette: string;
  sizes: Sizes;
  shares: Shares;
  locks: { body: BodyKind | null; elements: CoatKind[] | null };
  touched: Set<'composition' | 'palette' | 'sizes'>;
}
let draft: Draft | null = null;
/** What the draft started from, to drop it when it comes back there. */
let draftBase = '';

const draftKey = (d: Draft) => JSON.stringify([d.body, d.elements, d.count, d.trunk, d.layout, d.palette, formatSizes(d.sizes), formatShares(d.shares), d.locks.body, d.locks.elements]);

/** The draft, begun from what is built now if there is none. */
function getDraft(): Draft {
  if (draft) return draft;
  const c = current();
  draft = {
    body: locks.body ?? c.body,
    elements: [...(locks.elements ?? c.elements)],
    count: params.count ?? null,
    trunk: creature?.archetype === 'hybride' ? (c.trunk ?? null) : null,
    layout: isLayout(params.layout) ? params.layout : null,
    palette: params.palette,
    sizes: { ...(params.sizes ?? {}) },
    shares: { ...(params.shares ?? {}) },
    locks: { body: locks.body, elements: locks.elements && [...locks.elements] },
    touched: new Set(),
  };
  draftBase = draftKey(draft);
  return draft;
}

/** After a change to the draft: shown, or dropped if it is back to what is built. */
function drafted() {
  if (draft && draftKey(draft) === draftBase) draft = null;
  syncUi();
}

/** Builds what the draft asks for (or only takes its locks and settings in, with `build` false). */
function applyDraft(build = true) {
  const d = draft;
  if (!d) return;
  draft = null;
  locks.body = d.locks.body;
  locks.elements = d.locks.elements;
  params.sizes = Object.keys(d.sizes).length ? d.sizes : null;
  params.shares = Object.keys(d.shares).length ? d.shares : null;
  if (d.touched.has('palette')) {
    params.palette = d.palette;
    paletteChosen = d.palette !== 'auto';
  }
  if (d.touched.has('composition') || creature?.archetype === 'hybride') {
    // (The same seed rebuilt, in the same colours, so the change is what shows.)
    if (!d.touched.has('palette') && !paletteChosen && creature) params.palette = creature.paletteName;
    Object.assign(params, { count: d.count, trunk: d.trunk && trunkFits(d.body) ? d.trunk : null, layout: d.layout });
    compose(d.body, d.elements);
  }
  if (build) void rebuild();
}

/** Drops the changes waiting to be applied. */
function discardDraft() {
  draft = null;
  syncUi();
}

/** How often a composition drawn at random has one kind of element, two, three. */
const HOW_MANY = [0.15, 0.6, 0.25];

/**
 * A new seed, with the full variety of traits it brings (Builder.trait), and a new composition:
 * the locked parts kept, the others drawn (from the seed, so the link names the same creature).
 */
function newCreature() {
  // (What was asked for and not applied yet is kept: the new creature is drawn with it.)
  applyDraft(false);
  params.seed = randomSeed();
  const r = createRng(params.seed ^ 0x2545f491);
  const body = locks.body ?? r.pick(BODY_KINDS);
  let elements = locks.elements;
  if (!elements) {
    const x = r();
    const count = Math.min(MAX_ELEMENTS, x < HOW_MANY[0] ? 1 : x < HOW_MANY[0] + HOW_MANY[1] ? 2 : 3);
    elements = [];
    while (elements.length < count) elements.push(r.pick(ELEMENT_KINDS.filter((e) => !elements!.includes(e))));
  }
  // (The body's shape kept with it when it is locked; else drawn: a trunk now and then, hollow
  // more often than not.)
  const x = r(), trunk = x < 0.12 ? 'hollow' : x < 0.2 ? 'solid' : null;
  if (!locks.body) Object.assign(params, { count: null, trunk });
  compose(body, elements);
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
  const url = renderer.domElement.toDataURL('image/png');
  const r = await fetch(`/__capture?name=${encodeURIComponent(name)}`, { method: 'POST', body: url });
  return r.text();
}

/**
 * Dev measure of how well the coat hides the body: the creature alone is drawn with its
 * G-buffer materials (alpha 0.9 on the body, ≥ 1 on an element, 0 where nothing is) and the
 * share of its pixels where the body is the nearest surface is returned. The film hides the
 * body almost everywhere. `views`: azimuths (degrees) to turn the camera by about its target;
 * `mask`: also saves captures/<mask>-<azimuth>.png (body red, elements grey).
 */
async function coverage(views: number[] = [0], mask?: string): Promise<{ views: { az: number; pixels: number; body: number }[]; body: number }> {
  if (!creature) return { views: [], body: 0 };
  const w = renderer.domElement.width, h = renderer.domElement.height;
  const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.FloatType });
  const buf = new Float32Array(w * h * 4);
  const swapped: [THREE.Mesh, THREE.Material | THREE.Material[]][] = [];
  creature.group.traverse((o) => {
    const m = o as THREE.Mesh;
    const nm = m.userData?.normalMaterial as THREE.Material | undefined;
    if (m.isMesh && nm) (swapped.push([m, m.material]), (m.material = nm));
  });
  const clear = renderer.getClearColor(new THREE.Color()), clearA = renderer.getClearAlpha();
  const pos = camera.position.clone(), out: { az: number; pixels: number; body: number }[] = [];
  const shots: [number, Float32Array][] = [];
  for (const az of views) {
    camera.position.copy(pos).sub(controls.target).applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(az)).add(controls.target);
    camera.lookAt(controls.target);
    camera.updateMatrixWorld();
    renderer.setRenderTarget(rt);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(creature.group, camera);
    renderer.readRenderTargetPixels(rt, 0, 0, w, h, buf);
    let pixels = 0, body = 0;
    for (let i = 3; i < buf.length; i += 4) {
      const a = buf[i];
      if (a > 0.5) pixels++;
      if (a > 0.5 && a < 0.95) body++;
    }
    out.push({ az, pixels, body: pixels ? +(body / pixels).toFixed(4) : 0 });
    if (mask) shots.push([az, buf.slice()]);
  }
  camera.position.copy(pos);
  camera.lookAt(controls.target);
  renderer.setRenderTarget(null);
  renderer.setClearColor(clear, clearA);
  for (const [m, mat] of swapped) m.material = mat;
  rt.dispose();
  // Masks written once everything is put back (the frame loop runs while they are sent): body
  // red, elements grey, nothing black (rows flipped: GL reads bottom up).
  for (const [az, px] of shots) {
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext('2d')!, img = ctx.createImageData(w, h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const a = px[((h - 1 - y) * w + x) * 4 + 3];
        img.data.set(a > 0.5 && a < 0.95 ? [230, 40, 40, 255] : a > 0.5 ? [120, 120, 120, 255] : [0, 0, 0, 255], (y * w + x) * 4);
      }
    ctx.putImageData(img, 0, 0);
    await fetch(`/__capture?name=${encodeURIComponent(`${mask}-${az}`)}`, { method: 'POST', body: cv.toDataURL('image/png') });
  }
  return { views: out, body: +(out.reduce((s, v) => s + v.body, 0) / Math.max(1, out.length)).toFixed(4) };
}

// ----- interface ---------------------------------------------------------------------------

const gui = buildGui({ params, shot: !!shot, pacer, regenerate, resize, exportPNG });

// (Not in comparison mode, where the panel is the interface.)
const ui = shot
  ? null
  : buildUi({
      setBody(value) {
        const d = getDraft();
        if (value === 'auto') {
          d.locks.body = null;
          return newCreature();
        }
        d.locks.body = d.body = value;
        d.count = null;
        if (!trunkFits(value)) d.trunk = null;
        d.touched.add('composition');
        drafted();
      },
      setCount(value) {
        const d = getDraft();
        d.count = value === 'auto' ? null : value;
        d.touched.add('composition');
        drafted();
      },
      setTrunk(kind) {
        const d = getDraft();
        d.trunk = kind;
        d.touched.add('composition');
        drafted();
      },
      setLayout(value) {
        const d = getDraft();
        d.layout = value === 'auto' ? null : value;
        d.touched.add('composition');
        drafted();
      },
      setElements(list) {
        const d = getDraft();
        d.locks.elements = [...list];
        d.elements = [...list];
        d.touched.add('composition');
        drafted();
      },
      setSize(kind, range) {
        const d = getDraft();
        if (range[0] === 1 && range[1] === 1) delete d.sizes[kind];
        else d.sizes[kind] = sizeRange(range);
        d.touched.add('sizes');
        drafted();
      },
      setShare(kind, factor) {
        const d = getDraft();
        if (factor === 1) delete d.shares[kind];
        else d.shares[kind] = shareOf(factor);
        d.touched.add('sizes');
        drafted();
      },
      toggleLock(slot) {
        // (A lock rebuilds nothing: on the draft if there is one, else at once.)
        const l = draft ? draft.locks : locks;
        const body = draft ? draft.body : current().body;
        const elements = draft ? draft.elements : current().elements;
        if (slot === 'body') l.body = l.body ? null : body;
        else l.elements = l.elements ? null : [...elements];
        syncUi();
      },
      setSpecimen(a) {
        draft = null;
        if (!a) return newCreature();
        Object.assign(params, { archetype: a, body: null, elements: null, parents: null, count: null, trunk: null, seed: randomSeed(), variety: 1 });
        if (!paletteChosen) params.palette = 'auto';
        void rebuild();
      },
      setPalette(name) {
        const d = getDraft();
        d.palette = name;
        d.touched.add('palette');
        drafted();
      },
      apply: () => applyDraft(),
      discard: discardDraft,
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
  if (ui && (e.code === 'ArrowLeft' || e.code === 'ArrowRight')) ui.stepBody(e.code === 'ArrowLeft' ? -1 : 1);
  if (ui && (e.code === 'ArrowUp' || e.code === 'ArrowDown')) {
    e.preventDefault();
    ui.stepPalette(e.code === 'ArrowUp' ? -1 : 1);
  }
  if (e.code === 'KeyC' && shot) {
    cycleCompare();
    resize();
  }
  if (e.code === 'Space') {
    e.preventDefault();
    newCreature();
  }
  if ((e.code === 'Enter' || e.code === 'NumpadEnter') && draft) {
    e.preventDefault();
    applyDraft();
  }
});

installPointer(() => creature, !shot);
// Shift + drag / Shift + wheel: the key light in hand, to play with the subsurface scattering.
const updateLightGrip = shot
  ? () => {}
  : installLightGrip(render, () => !!creature?.palette.dark, () => gui.controllersRecursive().forEach((c) => c.updateDisplay()));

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
  const animate = render.animate;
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
  updateLightGrip();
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
    params, regenerate, render, scene, scenePass, key: keys[0], keys, subsurface, back, gi, dof, smaa, composer, waves, sss, shadows: SHADOW, keyShadow, backShadow, physicsSettings, touch, motion, locomotion, compare, darkStudio: DARK_STUDIO,
    detail: detailMode,
    /** Repaints the backdrop (tools/film.js): sRGB hex centre and edge, bright spot across the frame. */
    backdrop: (centre: string, edge: string, x = render.backdropX) => paintBackdrop(new THREE.Color(centre), new THREE.Color(edge), x),
    physicsMs: () => physicsMs, pacing: pacer.state, pacer, creature: () => creature, focusPoint, surfaceAt, camera, controls, capture, film, coverage, understory: understorySettings, pruneDebug,
  },
});
