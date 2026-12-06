import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { buildStudio } from './studio';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import GUI from 'lil-gui';
import { ARCHETYPES, DEFAULT_PARAMS, generateCreature, type Creature, type CreatureParams } from './creature';
import { PALETTE_NAMES } from './palettes';
import { randomSeed } from './rng';
import { SHADOW_RANGE, sss, waves } from './flesh';
import { BitmaskGIPass, DepthProbe, DofPass, FinishShader, GBufferPass, ScenePass, SubsurfacePass } from './post';
import { physicsSettings, touch } from './physics';
import { Locomotion, motion } from './motion';
import { MotesPass } from './motes';
import { SHOTS, type Shot } from './shots';
import type { PathTraceView } from './pathtrace';

// ----- renderer, scene, camera -------------------------------------------------------

const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
const BASE_RATIO = Math.min(window.devicePixelRatio, 1.5);
renderer.setPixelRatio(BASE_RATIO);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.environment = buildStudio(renderer, { softbox: 5.0, strip: 2.0, walls: new THREE.Color(0.85, 0.86, 0.88) });
scene.environmentIntensity = 0.55;

// Long lens, close: the reference is shot like macro photography, the subject filling the frame.
const camera = new THREE.PerspectiveCamera(20, window.innerWidth / window.innerHeight, 0.1, 80);
camera.position.set(-4.23, -1.55, -10.6);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.minDistance = 3;
controls.maxDistance = 30;
controls.autoRotate = false;
controls.autoRotateSpeed = 0.35;

// Studio lighting: a soft key that casts shadows, and a strong back light that drives the translucency.
// The key is a near soft box above the subject: its light falls off from top to bottom, as in
// the film where the tops of the creatures are bright and their lower parts sink into shadow.
// The soft box is an area light: it is sampled by four spot lights spread over its surface, each
// with its own shadow map (after the area-light idea of three-advanced-techniques: a few points
// on the rectangle instead of one). Their shadows overlap into penumbrae that widen with the
// distance to the occluder, which a single blurred shadow map cannot do.
const KEY_SAMPLES = 4;
const keys: THREE.SpotLight[] = [];
for (let i = 0; i < KEY_SAMPLES; i++) {
  const l = new THREE.SpotLight(0xfff4ea, 1, 0, 0.75, 1, 2);
  l.castShadow = true;
  // (1024 with this blur radius is indistinguishable from 2048 on these soft, overlapping
  // shadows, and four maps of 2048 were a fifth of the frame.)
  l.shadow.mapSize.set(1024, 1024);
  l.shadow.radius = 3;
  l.shadow.bias = -0.0005;
  l.shadow.normalBias = 0.03;
  l.shadow.camera.near = SHADOW_RANGE.near;
  l.shadow.camera.far = SHADOW_RANGE.far;
  scene.add(l, l.target);
  keys.push(l);
}
const key = keys[0];
const keyCentre = new THREE.Vector3(), keyU = new THREE.Vector3(), keyV = new THREE.Vector3();

const back = new THREE.DirectionalLight(0xffffff, 2.6);
back.position.set(2.5, 3, -6);
scene.add(back);

// Soft fill from the camera side so shadowed areas stay readable, as with a reflector in a macro studio.
const fill = new THREE.DirectionalLight(0xf2f5ff, 0.0);
fill.position.set(3, 1, 8);
scene.add(fill);

const under = new THREE.DirectionalLight(0xdfe8ff, 0.0);
under.position.set(0, -6, 3);
scene.add(under);

// The creature rides a rig that carries its travel (attitude, lead on the camera); see motion.ts.

// ----- backdrop ----------------------------------------------------------------------

const bgCanvas = document.createElement('canvas');
bgCanvas.width = bgCanvas.height = 512;
const bgTexture = new THREE.CanvasTexture(bgCanvas);
bgTexture.colorSpace = THREE.SRGBColorSpace;
scene.background = bgTexture;

function paintBackdrop(centre: THREE.Color, edge: THREE.Color) {
  const ctx = bgCanvas.getContext('2d')!;
  // Lit from above: the backdrop is brightest at the top centre, as under the studio's soft box.
  // (render.backdropX moves the bright spot sideways: the film's crest shot has it top left.)
  const bx = 512 * render.backdropX;
  const g = ctx.createRadialGradient(bx, 30, 10, bx, 120, 560);
  g.addColorStop(0, `#${centre.getHexString(THREE.SRGBColorSpace)}`);
  g.addColorStop(1, `#${edge.getHexString(THREE.SRGBColorSpace)}`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 512, 512);
  bgTexture.needsUpdate = true;
  document.body.style.background = `#${centre.getHexString(THREE.SRGBColorSpace)}`;
}

// ----- post-processing ---------------------------------------------------------------

const composerTarget = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
const composer = new EffectComposer(renderer, composerTarget);
const gbuffer = new GBufferPass(scene, camera);
composer.addPass(gbuffer);
const scenePass = new ScenePass(scene, camera);
composer.addPass(scenePass);
// Ambient occlusion and one bounce of indirect light from everything on screen.
const gi = new BitmaskGIPass(camera, gbuffer.target.depthTexture!, gbuffer.target.texture);
composer.addPass(gi);
const subsurface = new SubsurfacePass(camera, gbuffer.target.depthTexture!, gbuffer.target.texture);
composer.addPass(subsurface);
const dof = new DofPass(camera, gbuffer.target.depthTexture!, 96);
composer.addPass(dof);
// Suspended particles, over the blurred image: each draws its own out-of-focus disc.
const motes = new MotesPass(camera, gbuffer.target.depthTexture!, dof);
composer.addPass(motes);
const locomotion = new Locomotion(scene, motes);
composer.addPass(new OutputPass());
// The depth-aware passes above work from one depth sample per pixel, so they leave stair-steps and
// stray bright pixels on silhouettes that the multisampled colour had smoothed, and these crawl
// when things move. A morphological pass on the final image puts the edges back together.
const smaa = new SMAAPass();
composer.addPass(smaa);
const finish = new ShaderPass(FinishShader);
composer.addPass(finish);

// ----- settings ------------------------------------------------------------------------

// Opens on the creature the owner settled on (space draws another seed).
const params: CreatureParams = { ...DEFAULT_PARAMS };
const render = {
  // Exposure stays at 1 so the backdrop comes out exactly as painted; the lights carry the level.
  exposure: 0.83,
  environment: 0.24,
  keyLight: 5.54,
  // Key soft box: direction from the subject and distance (closer = stronger top-to-bottom falloff).
  keyX: -4.5,
  keyY: 6.2,
  keyZ: 3.2,
  keyDistance: 8,
  // Cone half-angle and aim height: a narrow cone aimed high lets the lower parts fall into shadow.
  keyAngle: 0.75,
  keyTargetY: 0,
  // Half-size of the soft box, in world units: larger = softer, wider penumbrae.
  keySize: 1.55,
  shadow: 0.38,
  // How much the baked visibility (folds, crevices) also dims the direct light.
  directOcc: 0.47,
  backLight: 2.5,
  // (Above 1 on purpose: the value the owner's look was tuned with.)
  ao: 1.3,
  // Screen-space indirect light: strength, reach (world units), assumed thickness of surfaces.
  gi: 1.78,
  giRadius: 0.89,
  giThickness: 0.255,
  // Translucency against the backdrop (parts sticking out in front of it glow with its light).
  backlit: 1.18,
  // Screen-space subsurface scattering: radius in world units and amount.
  sssRadius: 0.03,
  sssAmount: 0.53,
  // Element-scale separation (post.ts): contact shadows towards the key, crease lines, and how
  // much the baked visibility holds back the screen-space bounce.
  contact: 0.29,
  contactLength: 0.12,
  crease: 0.3,
  creaseRadius: 0.012,
  giOcc: 0.35,
  aperture: 0.9,
  maxBlur: 16,
  grain: 0.041,
  vignette: 0.04,
  aberration: 0.002,
  // Where the backdrop is brightest, across the frame (0 = left edge, 1 = right edge).
  backdropX: 0.1,
  // Grade (post.ts FinishShader): slope / offset / power per channel and saturation, identity
  // here; each shot carries the values fitted on its film frame (tools/fitgrade.py).
  // (The owner's defaults keep the grade they were tuned under, 2026-12-06.)
  gradeSlopeR: 0.976, gradeSlopeG: 0.965, gradeSlopeB: 0.998,
  gradeOffsetR: -0.013, gradeOffsetG: -0.002, gradeOffsetB: 0.007,
  gradePowerR: 0.931, gradePowerG: 0.935, gradePowerB: 1.039,
  gradeSat: 1,
  autoRotate: false,
  animate: true,
};

// Restore a creature from the URL hash (#seed=123&type=frill&palette=violet).
{
  const h = new URLSearchParams(location.hash.slice(1));
  const seed = Number(h.get('seed'));
  if (Number.isFinite(seed) && h.has('seed')) params.seed = seed;
  const type = h.get('type');
  if (type && (ARCHETYPES as readonly string[]).includes(type)) params.archetype = type as CreatureParams['archetype'];
  const palette = h.get('palette');
  if (palette && PALETTE_NAMES.includes(palette)) params.palette = palette;
}

// Comparison with a frame of the film (#ref=straws): fixed creature and camera, 16:9 viewport,
// the reference revealed by a vertical wipe (C toggles reference / render / wipe).
const shot: Shot | null = SHOTS[new URLSearchParams(location.hash.slice(1)).get('ref') ?? ''] ?? null;
const compare = { split: 0.5 };
/** Frame pacing state (see the loop). */
const pacing = { adaptive: !shot, scale: 1, missRate: 0, vsync: 1000 / 60, cadence: 1, fps: 0 };
const refImage = document.createElement('img');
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
  refImage.src = shot.image;
  refImage.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;z-index:5;object-fit:fill';
  document.body.appendChild(refImage);
  camera.fov = shot.camera.fov;
  camera.position.set(...shot.camera.position);
  controls.target.set(...shot.camera.target);
  camera.updateProjectionMatrix();
}
function layoutCompare(w: number, h: number) {
  refImage.style.width = `${w}px`;
  refImage.style.height = `${h}px`;
  refImage.style.clipPath = `inset(0 ${(1 - compare.split) * 100}% 0 0)`;
}

// ----- creature --------------------------------------------------------------------------

let creature: Creature | null = null;
const raycaster = new THREE.Raycaster();
const focusPoint = new THREE.Vector3();
let manualFocus = false;
let focusFrame = 0;

const probe = new DepthProbe(gbuffer.target.depthTexture!);
const camForward = new THREE.Vector3();

/** World point of the visible surface under a screen point (uv 0..1), read from the G-buffer depth. */
function surfaceAt(uv: THREE.Vector2, out: THREE.Vector3): boolean {
  const z = probe.read(renderer, camera, uv, camera.aspect);
  if (z === null) return false;
  raycaster.setFromCamera(new THREE.Vector2(uv.x * 2 - 1, uv.y * 2 - 1), camera);
  camera.getWorldDirection(camForward);
  out.copy(raycaster.ray.origin).addScaledVector(raycaster.ray.direction, z / raycaster.ray.direction.dot(camForward));
  return true;
}

/** Autofocus on whatever is drawn at the centre of the frame, like a camera's AF point. */
function autoFocus() {
  if (!creature || manualFocus) return;
  if (!surfaceAt(new THREE.Vector2(0.5, 0.5), focusPoint)) focusPoint.set(0, 0, 0);
}
let focusDistance = camera.position.length();
const hud = document.getElementById('hud')!;

function regenerate() {
  const previous = creature;
  // A new creature is a new load: forget what the last one could not hold, and don't take the
  // hitch of building it (shaders compiling, buffers uploading) for a GPU that can't keep up.
  tally.retryAfter = 2;
  tally.graceUntil = performance.now() + 1500;
  const t0 = performance.now();
  creature = generateCreature(params);
  locomotion.setCreature(creature, previous);
  previous?.dispose();
  waves.uAnchor.value.copy(creature.anchor);
  waves.uReach.value = creature.reach;
  waves.uSize.value = creature.size;
  paintBackdrop(creature.palette.bg, creature.palette.bgEdge);
  focusPoint.set(0, 0, 0);
  manualFocus = false;

  const ms = Math.round(performance.now() - t0);
  let instances = 0;
  creature.group.traverse((o) => {
    if ((o as THREE.InstancedMesh).isInstancedMesh) instances += (o as THREE.InstancedMesh).count;
  });
  hud.textContent = `seed ${params.seed} · ${creature.archetype} · ${creature.paletteName} · ${instances.toLocaleString('fr-FR')} instances · ${ms} ms   —   espace : nouvelle créature · survol : caresser le pelage · clic : mise au point et onde · h : masquer l’interface`;
  const hash = new URLSearchParams({ seed: String(params.seed) });
  if (params.archetype !== 'auto') hash.set('type', params.archetype);
  if (params.palette !== 'auto') hash.set('palette', params.palette);
  // In comparison mode the URL keeps naming the shot, so a reload brings the same comparison back.
  if (!shot) history.replaceState(null, '', `#${hash}`);
}

function newCreature() {
  params.seed = randomSeed();
  regenerate();
  gui.controllersRecursive().forEach((c) => c.updateDisplay());
}

// ----- GUI ---------------------------------------------------------------------------------

const gui = new GUI({ title: 'Creature Machine' });
// Folded at first: the creature has the frame to itself (a click on the title opens the panel).
gui.close();
if (shot) gui.add(compare, 'split', 0, 1, 0.01).name('référence ◀▶ rendu').onChange(() => resize());
const fC = gui.addFolder('Créature');
fC.add({ nouvelle: newCreature }, 'nouvelle').name('Nouvelle créature (espace)');
fC.add(params, 'seed', 0, 1e9, 1).onFinishChange(regenerate);
fC.add(params, 'archetype', ['auto', ...ARCHETYPES]).name('type').onChange(regenerate);
fC.add(params, 'palette', ['auto', ...PALETTE_NAMES]).name('palette').onChange(regenerate);
fC.add(params, 'density', 0.5, 1.8, 0.05).name('densité').onFinishChange(regenerate);
fC.add(params, 'elementSize', 0.5, 1.8, 0.05).name('longueur éléments').onFinishChange(regenerate);
fC.add(params, 'lumpiness', 0, 2.5, 0.05).name('relief').onFinishChange(regenerate);

const fW = gui.addFolder('Vagues');
fW.add(render, 'animate').name('animer');
fW.add(waves.uWaveAmp, 'value', 0, 3, 0.01).name('amplitude');
fW.add(waves.uWaveSpeed, 'value', 0, 3, 0.01).name('vitesse');
fW.add(physicsSettings, 'current', 0, 1.5, 0.01).name('courant');
fW.add(physicsSettings, 'stiffness', 0.3, 3, 0.01).name('raideur (Hz)');
fW.add(physicsSettings, 'damping', 0.8, 0.995, 0.001).name('amortissement');

const fM = gui.addFolder('Déplacement');
fM.add(motion, 'gait', 0, 2.5, 0.01).name('démarche (ondulation)');
fM.add(motion, 'cadence', 0, 1, 0.01).name('cadence (battements/s)');
fM.add(motion, 'travel', 0, 2, 0.01).name('vitesse de nage');
fM.add(motion, 'wander', 0, 2.5, 0.01).name('errance (cap, roulis)');
fM.add(motion, 'lag', 0.1, 3, 0.01).name('retard caméra (s)');
fM.add(motion, 'motes', 0, 2, 0.01).name('particules en suspension');
fM.add(physicsSettings, 'drag', 0, 1, 0.01).name('traînée du pelage');
fM.add(physicsSettings, 'lean', 0.3, 2.5, 0.01).name('souplesse du pelage');
fM.add(physicsSettings, 'trail', 0, 8, 0.05).name('traîne (inertie des tiges)');
fM.add(waves.uSoft, 'value', 0, 1, 0.01).name('courbure des tiges');
fM.add(physicsSettings, 'individuality', 0, 2, 0.01).name('indépendance des tiges');
fM.add(physicsSettings, 'skin', 0, 1, 0.01).name('coussin de contact');

const fR = gui.addFolder('Rendu');
fR.add(pacing, 'adaptive').name('résolution adaptative').onChange((on: boolean) => { if (!on) setScale(1); });
fR.add(render, 'exposure', 0.3, 2, 0.01).name('exposition');
fR.add(render, 'environment', 0, 2, 0.01).name('environnement');
fR.add(render, 'keyLight', 0, 6, 0.01).name('lumière principale');
fR.add(render, 'backLight', 0, 8, 0.01).name('contre-jour');
fR.add(waves.uOrganic, 'value', 0, 2, 0.01).name('irrégularité organique');
fR.add(sss.uMottle, 'value', 0, 2, 0.01).name('marbrure de la peau');
fR.add(sss.uSpeck, 'value', 0, 2, 0.01).name('grains sombres');
fR.add(sss.uSssScale, 'value', 0, 5, 0.01).name('translucidité');
fR.add(sss.uSssAmbient, 'value', 0, 1.5, 0.01).name('diffusion ambiante');
fR.add(sss.uSssThrough, 'value', 0, 4, 0.01).name('lumière traversante');
fR.add(sss.uSssRadius, 'value', 0, 0.3, 0.005).name('distance de diffusion');
fR.add(sss.uSssDeep, 'value', 0, 3, 0.05).name('ombres saturées');
fR.add(sss.uSssPale, 'value', 0, 1, 0.01).name('faces éclairées pâles');
fR.add(sss.uInnerTint, 'value', 0, 2, 0.01).name('teinte interne (anémone)');
fR.add(sss.uInnerRim, 'value', 0, 3, 0.01).name('liseré (anémone)');
fR.add(sss.uSssDensity, 'value', 1, 60, 0.5).name('densité de la matière');
fR.add(render, 'ao', 0, 1.5, 0.01).name('occlusion');
fR.add(render, 'keySize', 0, 4, 0.01).name('taille boîte à lumière');
fR.add(render, 'shadow', 0, 1, 0.01).name('ombres');
fR.add(render, 'directOcc', 0, 1, 0.01).name('ombres des replis');
fR.add(sss.uBounce, 'value', 0, 3, 0.01).name('rebond précalculé');
fR.add(render, 'gi', 0, 3, 0.01).name('GI écran');
fR.add(render, 'giRadius', 0.05, 1.5, 0.01).name('GI portée');
fR.add(render, 'giThickness', 0.005, 0.4, 0.005).name('GI épaisseur');
fR.add(render, 'backlit', 0, 2, 0.01).name('transparence sur fond');
fR.add(render, 'sssRadius', 0, 0.15, 0.001).name('SSS rayon');
fR.add(render, 'sssAmount', 0, 1, 0.01).name('SSS quantité');
fR.add(subsurface.uniforms.uCross, 'value', 0, 1, 0.01).name('SSS entre éléments (laiteux)');
fR.add(subsurface.uniforms.uMaxSpread, 'value', 0.004, 0.06, 0.001).name('SSS étalement max (écran)');
fR.add(render, 'contact', 0, 1, 0.01).name('ombres de contact');
fR.add(render, 'contactLength', 0.02, 0.4, 0.005).name('ombres de contact portée');
fR.add(render, 'crease', 0, 1, 0.01).name('traits de contact');
fR.add(render, 'creaseRadius', 0.003, 0.05, 0.001).name('traits de contact rayon');
fR.add(render, 'giOcc', 0, 1, 0.01).name('GI retenue des replis');
fR.add(render, 'autoRotate').name('rotation auto');
const fL = gui.addFolder('Optique');
fL.add(render, 'aperture', 0, 4, 0.01).name('ouverture (flou)');
fL.add(render, 'maxBlur', 2, 32, 1).name('flou max (px)');
fL.add(render, 'grain', 0, 0.12, 0.001);
fL.add(render, 'vignette', 0, 1, 0.01);
fL.add(render, 'aberration', 0, 0.006, 0.0001).name('aberration');
fL.add(render, 'gradeSat', 0, 1.5, 0.01).name('étalonnage saturation');
gui.add({ png: () => exportPNG(2) }, 'png').name('Exporter PNG (x2)');
// Switches for telling which part of the pipeline an artefact comes from.
const fD = gui.addFolder('Diagnostic');
fD.add(scenePass, 'prepass').name('pré-passe de profondeur');
fD.add(gi, 'enabled').name('éclairage indirect (GI)');
fD.add(subsurface, 'enabled').name('flou sous la peau');
fD.add(dof, 'enabled').name('profondeur de champ');
fD.add(smaa, 'enabled').name('anticrénelage (SMAA)');
fD.add(finish, 'enabled').name('grain, vignette, étalonnage');
fD.add({ shadows: true }, 'shadows').name('ombres portées').onChange((on: boolean) => keys.forEach((l) => (l.castShadow = on)));
fD.close();
const fP = gui.addFolder('Path tracing (hors temps réel)');
const pt = { sss: false, bounces: 8, toggle: () => void togglePathTrace() };
fP.add(pt, 'toggle').name('Lancer / arrêter (P)');
fP.add(pt, 'sss').name('diffusion volumique (expérimental)');
fP.add(pt, 'bounces', 2, 16, 1).name('rebonds');
fR.close();
fL.close();

// ----- interaction -------------------------------------------------------------------------

window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyH' && !(e.target instanceof HTMLInputElement)) {
    gui.show(gui._hidden);
    hud.style.display = gui._hidden ? 'none' : '';
  }
  if (e.code === 'KeyC' && shot && !(e.target instanceof HTMLInputElement)) {
    compare.split = compare.split > 0.99 ? 0 : compare.split < 0.01 ? 0.5 : 1;
    resize();
  }
  if (e.code === 'KeyP' && !(e.target instanceof HTMLInputElement)) void togglePathTrace();
  if (e.code === 'Space' && !(e.target instanceof HTMLInputElement)) {
    e.preventDefault();
    newCreature();
  }
});

// Click (without dragging) to focus on the point under the cursor.
let downAt: [number, number] | null = null;
renderer.domElement.addEventListener('pointerdown', (e) => (downAt = [e.clientX, e.clientY]));
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4 || !creature) return;
  const uv = new THREE.Vector2(e.clientX / window.innerWidth, 1 - e.clientY / window.innerHeight);
  if (!surfaceAt(uv, focusPoint)) return;
  manualFocus = true;
  // …and a tap on the creature: a ring of pressure spreads over the coat from there.
  if (shot) return;
  creature.group.worldToLocal(touch.tapAt.copy(focusPoint));
  touch.tapAge = 0;
});

// The pointer is a hand in the water: the coat parts around it and is combed the way it moves
// (physics.ts, `touch`). Not in the comparison shots, which must stay repeatable.
const pointer = { on: false, moved: false, x: 0, y: 0 };
const handNow = new THREE.Vector3(), handPrev = new THREE.Vector3(), handVel = new THREE.Vector3();
const toLocal = new THREE.Matrix4();
if (!shot) {
  const el = renderer.domElement;
  const track = (e: PointerEvent) => {
    pointer.on = true;
    pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
    pointer.y = 1 - (e.clientY / window.innerHeight) * 2;
  };
  el.addEventListener('pointermove', track);
  el.addEventListener('pointerdown', track);
  const leave = (e: PointerEvent) => {
    // A finger is only there while it touches the screen; a mouse, until it leaves the view.
    if (e.type === 'pointerleave' || e.pointerType !== 'mouse') pointer.on = false;
  };
  el.addEventListener('pointerleave', leave);
  el.addEventListener('pointerup', leave);
  el.addEventListener('pointercancel', leave);
}

/** Puts the pointer's ray and its velocity across the creature in creature space, for the physics. */
function updateTouch(dt: number) {
  const was = touch.active;
  touch.active = pointer.on && !!creature && dt > 0;
  if (!touch.active || !creature) {
    touch.velocity.multiplyScalar(Math.exp(-dt / 0.1));
    return;
  }
  raycaster.setFromCamera(new THREE.Vector2(pointer.x, pointer.y), camera);
  toLocal.copy(creature.group.matrixWorld).invert();
  touch.origin.copy(raycaster.ray.origin).applyMatrix4(toLocal);
  touch.dir.copy(raycaster.ray.direction).transformDirection(toLocal);
  // The hand is where the ray passes nearest to the middle of the creature.
  handNow.copy(touch.origin).addScaledVector(touch.dir, -touch.origin.dot(touch.dir));
  if (was) {
    handVel.subVectors(handNow, handPrev).multiplyScalar(1 / (dt * creature.size));
    touch.velocity.lerp(handVel, 1 - Math.exp(-dt / 0.08));
  } else touch.velocity.set(0, 0, 0);
  handPrev.copy(handNow);
}

function resize() {
  const w = window.innerWidth;
  const h = shot ? Math.round((w * 9) / 16) : window.innerHeight;
  if (shot) layoutCompare(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  composer.setPixelRatio(renderer.getPixelRatio());
  composer.setSize(w, h);
  finish.uniforms.uAspect.value = w / h;
}
window.addEventListener('resize', resize);

function applySettings() {
  renderer.toneMappingExposure = render.exposure;
  // Dark studio: less bounce light, so the key models the forms more (as in the black-backdrop shots).
  scene.environmentIntensity = render.environment * (creature?.palette.dark ? 0.55 : 1);
  // Same illuminance at the subject as a directional light of intensity keyLight.
  keyCentre.set(render.keyX, render.keyY, render.keyZ).setLength(render.keyDistance);
  keyU.set(0, 1, 0).cross(keyCentre).normalize();
  keyV.crossVectors(keyCentre, keyU).normalize();
  // Shadow maps only need to cover the creature (radius ≈ 2.8), not the whole light cone.
  const focus = Math.min(1, Math.atan(2.9 / render.keyDistance) / render.keyAngle);
  keys.forEach((l, i) => {
    const su = i % 2 ? 1 : -1, sv = i < 2 ? 1 : -1;
    l.position.copy(keyCentre).addScaledVector(keyU, su * render.keySize * 0.6).addScaledVector(keyV, sv * render.keySize * 0.6);
    l.intensity = (render.keyLight * render.keyDistance * render.keyDistance) / KEY_SAMPLES;
    l.shadow.intensity = render.shadow;
    l.shadow.focus = focus;
    l.angle = render.keyAngle;
    l.target.position.set(0, render.keyTargetY, 0);
  });
  back.intensity = render.backLight;
  gi.uniforms.uAo.value = render.ao;
  gi.uniforms.uGi.value = render.gi;
  gi.uniforms.uRadius.value = render.giRadius;
  gi.uniforms.uThickness.value = render.giThickness;
  gi.uniforms.uBacklit.value = render.backlit;
  sss.uDirectOcc.value = render.directOcc;
  subsurface.uniforms.uRadius.value = render.sssRadius;
  subsurface.uniforms.uAmount.value = render.sssAmount;
  gi.uniforms.uContact.value = render.contact;
  gi.uniforms.uContactLength.value = render.contactLength;
  gi.uniforms.uCrease.value = render.crease;
  gi.uniforms.uCreaseRadius.value = render.creaseRadius;
  gi.uniforms.uGiOcc.value = render.giOcc;
  gi.keyWorld.copy(keyCentre);
  controls.autoRotate = render.autoRotate;
  dof.uniforms.uAperture.value = render.aperture * 0.35;
  dof.uniforms.uMaxBlur.value = render.maxBlur * renderer.getPixelRatio();
  const fu = finish.uniforms;
  fu.uGrain.value = render.grain;
  fu.uVignette.value = render.vignette;
  fu.uAberration.value = render.aberration;
  fu.uSlope.value.set(render.gradeSlopeR, render.gradeSlopeG, render.gradeSlopeB);
  fu.uOffset.value.set(render.gradeOffsetR, render.gradeOffsetG, render.gradeOffsetB);
  fu.uPower.value.set(render.gradePowerR, render.gradePowerG, render.gradePowerB);
  fu.uSaturation.value = render.gradeSat;
}

// ----- path-traced reference (not real time) ---------------------------------------------

let pathView: PathTraceView | null = null;
let hudBase = '';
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
      focusDistance,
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

// ----- loop ------------------------------------------------------------------------------

let physicsMs = 0;
let lastFrame = -1;

/**
 * Frame pacing. Handing the GPU more frames than it can draw doesn't show as a lower frame rate
 * but as a stutter: the queue fills for a few frames, then the browser stalls until it drains
 * (measured: eleven frames at 8 to 17 ms, then one of 95). So:
 *  - a frame is only submitted once the one before the previous has left the GPU (fences);
 *  - frames are drawn every `cadence` display refreshes, so that they are evenly spaced
 *    (60 per second at most);
 *  - a frame not ready for its slot is a miss; the rate of misses, not a GPU time, drives the
 *    resolution (outside the comparison shots) and then the cadence. GPU times mislead: the
 *    GPU slows its clock when it has spare time (the same frame took 13 ms back to back and
 *    25 ms with pauses), so a time budget with a margin chases it all the way down.
 */
const gl = renderer.getContext() as WebGL2RenderingContext;
const fences: WebGLSync[] = [];
let lastRaf = -1;
let missed = false;
const refreshes: number[] = [];
const tally = { frames: 0, misses: 0, clean: 0, retryAfter: 2, tried: false, graceUntil: 0 };

/**
 * True unless two frames are still on the GPU. One in flight is normal (the GPU draws a frame
 * while the next is being prepared); two means it isn't keeping up.
 */
function gpuReady(): boolean {
  while (fences.length && gl.clientWaitSync(fences[0], 0, 0) !== gl.TIMEOUT_EXPIRED) gl.deleteSync(fences.shift()!);
  return fences.length < 2;
}

function setScale(scale: number) {
  pacing.scale = scale;
  renderer.setPixelRatio(BASE_RATIO * scale);
  resize();
}

/** One notch lighter (dir -1) or heavier (+1): resolution first, then cadence. False at the end stop. */
function notch(dir: number): boolean {
  const base = Math.max(1, Math.round(1000 / 60 / pacing.vsync));
  const floor = Math.max(0.6, Math.min(1, 1 / BASE_RATIO));
  if (dir < 0) {
    if (pacing.adaptive && pacing.scale > floor + 1e-3) setScale(Math.max(floor, pacing.scale - 0.05));
    else if (pacing.cadence < base * 4) pacing.cadence++;
    else return false;
  } else {
    if (pacing.cadence > base) pacing.cadence--;
    else if (pacing.adaptive && pacing.scale < 1 - 1e-3) setScale(Math.min(1, pacing.scale + 0.05));
    else return false;
  }
  return true;
}

/** Every half second or so: lighter if frames miss their slot, a careful try at heavier if none does. */
function pace() {
  const base = Math.max(1, Math.round(1000 / 60 / pacing.vsync));
  if (pacing.cadence < base) pacing.cadence = base;
  if (++tally.frames < 30) return;
  const rate = tally.misses / tally.frames;
  pacing.missRate = rate;
  const seconds = (tally.frames * pacing.cadence * pacing.vsync) / 1000;
  tally.frames = tally.misses = 0;
  if (rate > 0.1) {
    // A try that failed: back off, and wait twice as long before the next one.
    if (tally.tried) tally.retryAfter = Math.min(60, tally.retryAfter * 2);
    tally.tried = false;
    tally.clean = 0;
    notch(-1);
    if (rate > 0.5) notch(-1);
    return;
  }
  tally.tried = false;
  tally.clean = rate === 0 ? tally.clean + seconds : 0;
  if (tally.clean >= tally.retryAfter) {
    tally.clean = 0;
    tally.tried = notch(1);
  }
}

function frame(now: number) {
  requestAnimationFrame(frame);
  if (lastRaf >= 0) {
    refreshes.push(now - lastRaf);
    if (refreshes.length > 90) refreshes.shift();
    // The display's period: the shortest gap between callbacks that isn't a glitch.
    const sorted = [...refreshes].sort((a, b) => a - b);
    pacing.vsync = Math.max(4, sorted[Math.floor(sorted.length * 0.1)]);
  }
  lastRaf = now;
  if (lastFrame >= 0 && now - lastFrame < (pacing.cadence - 0.5) * pacing.vsync) return;
  if (!gpuReady()) {
    if (!missed && performance.now() > tally.graceUntil) tally.misses++;
    missed = true;
    return;
  }
  missed = false;
  // Time comes from the display's own frame timestamps: they are even, where the moment the
  // callback happens to run is not, and an uneven clock shows as a hitch in every wave at once.
  const dt = lastFrame < 0 ? 1 / 60 : Math.min(Math.max((now - lastFrame) / 1000, 0), 0.05);
  lastFrame = now;
  if (dt > 0) pacing.fps += (1 / dt - pacing.fps) * 0.05;
  pace();
  if (render.animate && !pathView?.active) {
    waves.uTime.value += dt;
    const t0 = performance.now();
    updateTouch(dt);
    creature?.physics.step(dt);
    physicsMs = physicsMs * 0.95 + (performance.now() - t0) * 0.05;
  }
  locomotion.update(render.animate && !pathView?.active ? dt : 0);
  finish.uniforms.uTime.value += dt;
  controls.update(dt);
  // Ease the focus towards the chosen point, like a lens racking focus.
  const target = camera.position.distanceTo(focusPoint);
  focusDistance += (target - focusDistance) * Math.min(1, dt * 5);
  dof.uniforms.uFocus.value = focusDistance;
  applySettings();
  if (pathView?.active) {
    hud.textContent = `path tracing : ${pathView.status} · ${Math.round(pathView.samples)} échantillons   —   P : revenir au temps réel`;
    return;
  }
  composer.render(dt);
  // Read the depth of the frame just drawn (the G-buffer is complete at this point).
  if (focusFrame++ % 12 === 0) autoFocus();
  // The loading screen (index.html) lifts once a few frames are out: shaders compiled, coat moving.
  if (focusFrame === 4) {
    const loader = document.getElementById('loader');
    loader?.classList.add('done');
    setTimeout(() => loader?.remove(), 1400);
  }
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (fence) fences.push(fence);
  gl.flush();
}

resize();
regenerate();
requestAnimationFrame(frame);

// Handy from the devtools console.
Object.assign(window as unknown as Record<string, unknown>, { creatureDebug: { params, regenerate, render, scene, scenePass, key, keys, subsurface, back, fill, gi, dof, smaa, composer, waves, sss, physicsSettings, touch, motion, locomotion, physicsMs: () => physicsMs, pacing, creature: () => creature, focusPoint, surfaceAt, camera, capture, pathTrace: togglePathTrace, pathView: () => pathView, pt } });
