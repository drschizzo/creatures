import * as THREE from 'three';
import type { Creature } from './creature';
import { focusAt, focusPoint } from './focus';
import { touch } from './physics';
import { camera, renderer } from './stage';

/**
 * The pointer. A click (without dragging) focuses on the point under the cursor and taps the
 * creature there: a ring of pressure spreads over the coat. Hovering is a hand in the water: the
 * coat parts around it and is combed the way it moves (physics.ts, `touch`). Taps and the hand
 * are off in the comparison shots, which must stay repeatable.
 */
const pointer = { on: false, x: 0, y: 0 };
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const handNow = new THREE.Vector3(), handPrev = new THREE.Vector3(), handVel = new THREE.Vector3();
const toLocal = new THREE.Matrix4();

export function installPointer(creature: () => Creature | null, hand: boolean) {
  const el = renderer.domElement;
  let downAt: [number, number] | null = null;
  el.addEventListener('pointerdown', (e) => (downAt = [e.clientX, e.clientY]));
  el.addEventListener('pointerup', (e) => {
    const c = creature();
    if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4 || !c) return;
    if (!focusAt(new THREE.Vector2(e.clientX / window.innerWidth, 1 - e.clientY / window.innerHeight))) return;
    if (!hand) return;
    c.group.worldToLocal(touch.tapAt.copy(focusPoint));
    touch.tapAge = 0;
  });
  if (!hand) return;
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
export function updateTouch(dt: number, creature: Creature | null) {
  const was = touch.active;
  touch.active = pointer.on && !!creature && dt > 0;
  if (!touch.active || !creature) {
    touch.velocity.multiplyScalar(Math.exp(-dt / 0.1));
    return;
  }
  raycaster.setFromCamera(ndc.set(pointer.x, pointer.y), camera);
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
