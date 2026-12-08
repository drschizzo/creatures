import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { buildStudio } from './studio';
import { backShadow, keyShadow, SHADOW } from './shadows';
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
// (The lamps' shadows are drawn and read by our own code, shadows.ts: three's shadow maps stay off.)
renderer.shadowMap.enabled = false;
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
// The soft box is an area light: for the shading (diffuse, highlights) it is sampled by four spot
// lights spread over its surface; its shadow is that of the box as a whole, worked out once per
// fragment from one depth map at its centre (shadows.ts) and shared by the four.
const KEY_SAMPLES = 4;
export const keys: THREE.SpotLight[] = [];
for (let i = 0; i < KEY_SAMPLES; i++) {
  const l = new THREE.SpotLight(0xfff4ea, 1, 0, 0.75, 1, 2);
  scene.add(l, l.target);
  keys.push(l);
}
/** Centre of the soft box, world space. */
export const keyCentre = new THREE.Vector3();
const keyU = new THREE.Vector3(), keyV = new THREE.Vector3();

// (Only lights that shine are in the scene: every light is a turn of the loop in every fragment,
// whatever its intensity. A camera-side fill and an under light stood here at intensity 0.)
export const back = new THREE.DirectionalLight(0xffffff, 2.6);
/** Where the back light comes from, in the studio's own frame (the camera on +Z). */
const BACK_FROM = new THREE.Vector3(2.5, 3, -6);
back.position.copy(BACK_FROM);
// The back light casts a shadow (shadows.ts, backShadow): without one it went through the whole
// creature and lit the faces turned to the camera as much as the key did, a flat grey fill
// instead of a rim (anemone, free view: 88 against the key's 69 at the centre). What stands
// between it and a face hides it; it rims the silhouettes and glows through what stands against it.
scene.add(back);

/**
 * The studio's frame. Everything in it — the key, the back light, the environment's soft box,
 * fill card and rim strips — is laid out for a camera on +Z, as in the film's shots. The free
 * view's camera stands on the far side (−Z): fixed as it was, its "back" light and rim strips
 * shone from the front. render.studioYaw turns the whole studio about the subject, once, to face
 * the opening view; the lights then stay put in the world as the camera goes round, so shadows
 * hold still on the creature. (Turned with the camera on every frame, 2026-12-08 morning, every
 * view was lit from the front, flat and washed out, and the shadows slid over a creature that
 * did not move: owner, "ombres pas du tout réalistes / cohérentes".)
 * `yaw`: the turn now, radians about +Y.
 */
export const rig = { yaw: 0 };
const UP = new THREE.Vector3(0, 1, 0);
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
// (2026-12-08, with the back light's shadow: it now rims the silhouettes against the black instead
// of flattening them, back 0.15 → 0.5; the key from the side as in the light studio, side 0.6 →
// 0.8, front 2 → 1, and its gain 2 → 1.4 with the light studio's key raised from 6 to 8.)
export const DARK_STUDIO = { ambient: 0.25, key: 1.4, shadow: 2.4, side: 0.8, front: 1, back: 0.5, floor: 1 };

/**
 * What the shadow maps must cover: the creature's bounding box in its own group's frame (the
 * group travels and turns, motion.ts), grown by SHADOW.margin for the waves and the coat's sway.
 */
const subject = { group: null as THREE.Object3D | null, box: new THREE.Box3(new THREE.Vector3(-2.9, -2.9, -2.9), new THREE.Vector3(2.9, 2.9, 2.9)), radius: 2.9 };
const CORNERS = Array.from({ length: 8 }, () => new THREE.Vector3());
const SUBJECT_INV = new THREE.Matrix4();

/** Measures a new creature for the shadow maps (after it is built and placed). */
export function setShadowSubject(group: THREE.Object3D) {
  group.updateMatrixWorld(true);
  const world = new THREE.Box3();
  group.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.castShadow) return;
    const inst = o as THREE.InstancedMesh;
    if (inst.isInstancedMesh) {
      inst.computeBoundingBox();
      world.union(inst.boundingBox!.clone().applyMatrix4(o.matrixWorld));
    } else {
      mesh.geometry.computeBoundingBox();
      world.union(mesh.geometry.boundingBox!.clone().applyMatrix4(o.matrixWorld));
    }
  });
  if (world.isEmpty()) return;
  subject.group = group;
  subject.box.copy(world).applyMatrix4(SUBJECT_INV.copy(group.matrixWorld).invert()).expandByScalar(SHADOW.margin);
  subject.radius = subject.box.getSize(new THREE.Vector3()).length() / 2;
}

function subjectCorners() {
  const { min, max } = subject.box;
  CORNERS.forEach((c, i) => {
    c.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z);
    if (subject.group) c.applyMatrix4(subject.group.matrixWorld);
  });
  return CORNERS;
}

/** Sets the lights from the render settings. `dark`: a dark studio (palette), with less bounce light. */
export function applyLighting(render: RenderSettings, dark: boolean) {
  renderer.toneMappingExposure = render.exposure;
  // Dark studio: less bounce light, so the key models the forms more (as in the black-backdrop shots).
  scene.environmentIntensity = render.environment * (dark ? 0.55 : 1);
  // The film's black-backdrop shots are lit by the key almost alone: forms turn from pale, fully
  // lit crowns to deep saturated shade, the key and its shadows up.
  const keyGain = dark ? DARK_STUDIO.key : 1;
  // Same illuminance at the subject as a directional light of intensity keyLight.
  rig.yaw = render.studioYaw;
  keyCentre.set(render.keyX * (dark ? DARK_STUDIO.side : 1), render.keyY, render.keyZ * (dark ? DARK_STUDIO.front : 1)).setLength(render.keyDistance).applyAxisAngle(UP, rig.yaw);
  back.position.copy(BACK_FROM).applyAxisAngle(UP, rig.yaw);
  scene.environmentRotation.y = rig.yaw;
  keyU.set(0, 1, 0).cross(keyCentre).normalize();
  keyV.crossVectors(keyCentre, keyU).normalize();
  const target = new THREE.Vector3(0, render.keyTargetY, 0);
  keys.forEach((l, i) => {
    const su = i % 2 ? 1 : -1, sv = i < 2 ? 1 : -1;
    l.position.copy(keyCentre).addScaledVector(keyU, su * render.keySize * 0.6).addScaledVector(keyV, sv * render.keySize * 0.6);
    l.intensity = (keyGain * render.keyLight * render.keyDistance * render.keyDistance) / KEY_SAMPLES;
    l.angle = render.keyAngle;
    l.target.position.copy(target);
  });
  // The shadow of the box: one map at its centre, covering the creature and no more than the
  // lamp's own cone. Each of the four samples stands for a square of the box as wide as their
  // spacing: the box is 1.2 × keySize from its centre to its rim.
  const corners = subjectCorners();
  keyShadow.aim(keyCentre, corners, 1.2 * render.keySize * render.shadowSoftness, dark ? Math.min(1, render.shadow * DARK_STUDIO.shadow) : render.shadow);
  backShadow.aim(back.position.clone().setLength(8 + subject.radius), corners, SHADOW.backAngle * render.shadowSoftness, 1);
  back.intensity = render.backLight * (dark ? DARK_STUDIO.back : 1);
  floor.intensity = dark ? DARK_STUDIO.floor : 0;
  controls.autoRotate = render.autoRotate;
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
