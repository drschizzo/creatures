import * as THREE from 'three';
import type { RenderSettings } from './settings';
import { DARK_STUDIO, keyCentre, renderer, rig, scene } from './stage';

/**
 * The key light in hand, to play with the subsurface scattering: Shift + drag swings the soft box
 * round the creature (left–right: around it, up–down: higher or lower), Shift + wheel brings it
 * nearer or further. Swung behind the creature, its light crosses the thin parts and the walls
 * (the translucent shadow maps of flesh.ts), which the fixed back light cannot show.
 *
 * Only the key's direction and distance change (render.keyX/Y/Z, keyDistance), so the panel's
 * sliders follow. The baked bounce light, the studio environment and the painted backdrop stay
 * as they are. A frame of the soft box shows where it stands while it moves. Off in the
 * comparison shots, which must stay repeatable.
 */
const MAX_ELEVATION = THREE.MathUtils.degToRad(88);
const MIN_ELEVATION = THREE.MathUtils.degToRad(-35);
/** Radians of swing per pixel of drag. */
const SPEED = 0.008;
/** How long the frame of the soft box lingers after the last move, seconds. */
const LINGER = 0.8;

export function installLightGrip(render: RenderSettings, dark: () => boolean, changed: () => void) {
  const el = renderer.domElement;

  // Frame of the soft box (outline + faint face), drawn unlit, casting no shadow.
  const marker = new THREE.Group();
  const face = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({ color: 0xfff4ea, transparent: true, opacity: 0.07, side: THREE.DoubleSide, toneMapped: false, depthWrite: false }),
  );
  const edge = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.PlaneGeometry(1, 1)),
    new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, toneMapped: false }),
  );
  marker.add(face, edge);
  marker.visible = false;
  scene.add(marker);
  let shownUntil = 0;
  const show = () => (shownUntil = performance.now() / 1000 + LINGER);

  const dir = new THREE.Vector3();
  /** Writes a direction of the key into the settings, undoing the dark studio's scaling (stage.ts). */
  const UP = new THREE.Vector3(0, 1, 0);
  const setDirection = (world: THREE.Vector3) => {
    // Settings are in the studio's frame (stage.ts, rig).
    const d = world.clone().applyAxisAngle(UP, -rig.yaw);
    const sx = dark() ? DARK_STUDIO.side : 1, sz = dark() ? DARK_STUDIO.front : 1;
    // Only the direction counts (applyLighting sets the length to keyDistance): keep the values
    // inside the sliders' range.
    const x = d.x / sx, z = d.z / sz;
    const k = 7.9 / Math.max(Math.abs(x), Math.abs(d.y), Math.abs(z), 1e-6);
    render.keyX = x * k;
    render.keyY = d.y * k;
    render.keyZ = z * k;
  };

  let drag: { id: number; x: number; y: number } | null = null;
  // Window, capture phase: the grip takes the event before the orbit controls and the hand do.
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (!e.shiftKey || e.target !== el || e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
      // (Keeps the drag when the pointer leaves the canvas; synthetic events have no pointer.)
      try {
        el.setPointerCapture(e.pointerId);
      } catch {}
      show();
    },
    { capture: true },
  );
  window.addEventListener(
    'pointermove',
    (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      e.stopPropagation();
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.x = e.clientX;
      drag.y = e.clientY;
      // From where the key stands now (keyCentre: after the dark studio's scaling).
      dir.copy(keyCentre).normalize();
      let azimuth = Math.atan2(dir.x, dir.z);
      let elevation = Math.asin(THREE.MathUtils.clamp(dir.y, -1, 1));
      azimuth -= dx * SPEED;
      elevation = THREE.MathUtils.clamp(elevation - dy * SPEED, MIN_ELEVATION, MAX_ELEVATION);
      dir.set(Math.cos(elevation) * Math.sin(azimuth), Math.sin(elevation), Math.cos(elevation) * Math.cos(azimuth));
      setDirection(dir);
      show();
    },
    { capture: true },
  );
  const end = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    e.stopPropagation();
    drag = null;
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    changed();
  };
  window.addEventListener('pointerup', end, { capture: true });
  window.addEventListener('pointercancel', end, { capture: true });
  window.addEventListener(
    'wheel',
    (e) => {
      if (!e.shiftKey || e.target !== el) return;
      e.stopPropagation();
      e.preventDefault();
      // (Shift turns a vertical wheel into a horizontal one on some systems.)
      const d = e.deltaY || e.deltaX;
      render.keyDistance = THREE.MathUtils.clamp(render.keyDistance * Math.exp(d * 0.0015), 3, 12);
      show();
      changed();
    },
    { capture: true, passive: false },
  );

  /** Places the frame of the soft box on the key (after applyLighting). */
  return function updateLightGrip() {
    marker.visible = !!drag || performance.now() / 1000 < shownUntil;
    if (!marker.visible) return;
    marker.position.copy(keyCentre);
    marker.lookAt(0, render.keyTargetY, 0);
    // The four samples stand ±0.6·keySize from the centre (stage.ts).
    const s = Math.max(0.15, 1.2 * render.keySize);
    marker.scale.set(s, s, 1);
  };
}
