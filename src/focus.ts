import * as THREE from 'three';
import { probe } from './pipeline';
import { camera, renderer } from './stage';

/**
 * Focus: the lens is focused on a point of the visible surface, read from the G-buffer depth —
 * by default whatever is drawn at the centre of the frame, like a camera's AF point, or the
 * point the user clicked.
 */
export const focusPoint = new THREE.Vector3();
const raycaster = new THREE.Raycaster();
const camForward = new THREE.Vector3();
const ndc = new THREE.Vector2();
const CENTRE = new THREE.Vector2(0.5, 0.5);
let manual = false;
let distance = camera.position.length();

/** World point of the visible surface under a screen point (uv 0..1), read from the G-buffer depth. */
export function surfaceAt(uv: THREE.Vector2, out: THREE.Vector3): boolean {
  const z = probe.read(renderer, camera, uv, camera.aspect);
  if (z === null) return false;
  raycaster.setFromCamera(ndc.set(uv.x * 2 - 1, uv.y * 2 - 1), camera);
  camera.getWorldDirection(camForward);
  out.copy(raycaster.ray.origin).addScaledVector(raycaster.ray.direction, z / raycaster.ray.direction.dot(camForward));
  return true;
}

/** Focuses on the surface under a screen point; false if only the backdrop is there. */
export function focusAt(uv: THREE.Vector2): boolean {
  if (!surfaceAt(uv, focusPoint)) return false;
  manual = true;
  return true;
}

/** Back to autofocus (a new creature). */
export function resetFocus() {
  focusPoint.set(0, 0, 0);
  manual = false;
}

/** Autofocus on whatever is drawn at the centre of the frame. Call after the frame is drawn. */
export function autoFocus() {
  if (manual) return;
  if (!surfaceAt(CENTRE, focusPoint)) focusPoint.set(0, 0, 0);
}

/** Eases the focus distance towards the chosen point, like a lens racking focus. */
export function rackFocus(dt: number): number {
  const target = camera.position.distanceTo(focusPoint);
  distance += (target - distance) * Math.min(1, dt * 5);
  return distance;
}
