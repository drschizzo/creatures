import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { buildStudio } from './studio';
import { SHADOW_RANGE, sss } from './flesh';
import type { RenderSettings } from './settings';

/**
 * The stage: renderer, scene, camera, the studio's lights and the painted backdrop.
 */
export const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
export const BASE_RATIO = Math.min(window.devicePixelRatio, 1.5);
renderer.setPixelRatio(BASE_RATIO);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
document.body.appendChild(renderer.domElement);

export const scene = new THREE.Scene();
scene.environment = buildStudio(renderer, { softbox: 5.0, strip: 2.0, walls: new THREE.Color(0.85, 0.86, 0.88) });
scene.environmentIntensity = 0.55;

// Long lens, close: the reference is shot like macro photography, the subject filling the frame.
export const camera = new THREE.PerspectiveCamera(20, window.innerWidth / window.innerHeight, 0.1, 80);
camera.position.set(-4.23, -1.55, -10.6);

export const controls = new OrbitControls(camera, renderer.domElement);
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
export const keys: THREE.SpotLight[] = [];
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
/** Stands for a shadow map not drawn yet: everything at the far plane. */
const NO_DEPTH = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
NO_DEPTH.needsUpdate = true;
/** Centre of the soft box, world space. */
export const keyCentre = new THREE.Vector3();
const keyU = new THREE.Vector3(), keyV = new THREE.Vector3();

// (Only lights that shine are in the scene: every light is a turn of the loop in every fragment,
// whatever its intensity. A camera-side fill and an under light stood here at intensity 0.)
export const back = new THREE.DirectionalLight(0xffffff, 2.6);
back.position.set(2.5, 3, -6);
scene.add(back);
// Floor bounce (dark studio): the key's light thrown back up by the studio floor, a dim warm grey
// from below and nothing from above. Without it a creature seen from below was black under a
// blown crown (owner, 2026-12-08). A hemisphere light is one term of the ambient light, not a
// turn of the light loop: it stays in the scene, at 0 in the light studio (no recompile on a
// change of palette).
export const floor = new THREE.HemisphereLight(0x000000, 0xd8d0c4, 0);
scene.add(floor);

/** Dark studio (dark palettes): share of the ambient scattering kept, gain of the key and of its shadows. */
// (side / front: the key swings round towards the camera — coats of spines only light up when lit
// along their length — and back: the back light, whose glow through thin parts flattens the forms
// and turns every colour orange when nothing else competes with it.)
// (key 1.3 → 2 on 2026-12-07 with the physical subsurface model: the hand-made glow no longer
// lifts the lit faces; set against the film's jade arch.)
// (floor: the floor bounce's intensity, 2026-12-08: under the anemone 36 → 50 of 255 on average,
// its crown 102 → 105; at 2 the forms went flat.)
export const DARK_STUDIO = { ambient: 0.25, key: 2, shadow: 2.4, side: 0.6, front: 2, back: 0.15, floor: 1 };

/** Sets the lights from the render settings. `dark`: a dark studio (palette), with less bounce light. */
export function applyLighting(render: RenderSettings, dark: boolean) {
  renderer.toneMappingExposure = render.exposure;
  // Dark studio: less bounce light, so the key models the forms more (as in the black-backdrop shots).
  scene.environmentIntensity = render.environment * (dark ? 0.55 : 1);
  // The film's black-backdrop shots are lit by the key almost alone: forms turn from pale, fully
  // lit crowns to deep saturated shade, the key and its shadows up.
  const keyGain = dark ? DARK_STUDIO.key : 1;
  // Same illuminance at the subject as a directional light of intensity keyLight.
  keyCentre.set(render.keyX * (dark ? DARK_STUDIO.side : 1), render.keyY, render.keyZ * (dark ? DARK_STUDIO.front : 1)).setLength(render.keyDistance);
  keyU.set(0, 1, 0).cross(keyCentre).normalize();
  keyV.crossVectors(keyCentre, keyU).normalize();
  // Shadow maps only need to cover the creature (radius ≈ 2.8), not the whole light cone.
  const focus = Math.min(1, Math.atan(2.9 / render.keyDistance) / render.keyAngle);
  keys.forEach((l, i) => {
    const su = i % 2 ? 1 : -1, sv = i < 2 ? 1 : -1;
    l.position.copy(keyCentre).addScaledVector(keyU, su * render.keySize * 0.6).addScaledVector(keyV, sv * render.keySize * 0.6);
    l.intensity = (keyGain * render.keyLight * render.keyDistance * render.keyDistance) / KEY_SAMPLES;
    l.shadow.intensity = dark ? Math.min(1, render.shadow * DARK_STUDIO.shadow) : render.shadow;
    l.shadow.focus = focus;
    l.angle = render.keyAngle;
    l.target.position.set(0, render.keyTargetY, 0);
  });
  // Soft shadows (flesh.ts SOFT_SHADOW): each sample stands for a square of the soft box as wide
  // as their spacing; the map spans 2·tan(angle·focus) per unit of distance.
  sss.uKeySpan.value = 1.2 * render.keySize * render.shadowSoftness;
  sss.uKeyScale.value = keys[0].shadow.mapSize.x / (2 * Math.tan(render.keyAngle * focus));
  back.intensity = render.backLight * (dark ? DARK_STUDIO.back : 1);
  floor.intensity = dark ? DARK_STUDIO.floor : 0;
  controls.autoRotate = render.autoRotate;
  // The shadow pass draws with each material's depth material, which packs the depth into the
  // colour of the map: that is where the flesh shader reads how thick the lit element is.
  keys.forEach((l, i) => (sss.uSssDepth.value[i] = l.shadow.map?.texture ?? NO_DEPTH));
}

// ----- backdrop ----------------------------------------------------------------------

const bgCanvas = document.createElement('canvas');
bgCanvas.width = bgCanvas.height = 512;
const bgTexture = new THREE.CanvasTexture(bgCanvas);
bgTexture.colorSpace = THREE.SRGBColorSpace;
scene.background = bgTexture;

/**
 * Lit from above: the backdrop is brightest at the top, as under the studio's soft box.
 * `x` moves the bright spot across the frame (0 = left edge, 1 = right edge).
 */
export function paintBackdrop(centre: THREE.Color, edge: THREE.Color, x: number) {
  const ctx = bgCanvas.getContext('2d')!;
  const bx = 512 * x;
  const g = ctx.createRadialGradient(bx, 30, 10, bx, 120, 560);
  g.addColorStop(0, `#${centre.getHexString(THREE.SRGBColorSpace)}`);
  g.addColorStop(1, `#${edge.getHexString(THREE.SRGBColorSpace)}`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 512, 512);
  bgTexture.needsUpdate = true;
  document.body.style.background = `#${centre.getHexString(THREE.SRGBColorSpace)}`;
}
