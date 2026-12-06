import * as THREE from 'three';
import { waves } from './flesh';
import { physicsSettings } from './physics';
import type { Creature } from './creature';

/**
 * Locomotion: what makes a creature read as an animal going somewhere, filmed by an operator who
 * follows it, instead of a specimen turning on a stand.
 *
 *  - **Gait**: one coherent wave runs down the body from head to tail (flesh.ts / physics.ts move
 *    the body and the roots of the coat with it). Elongated bodies undulate like a swimming
 *    worm, compact ones squeeze and stretch, creatures standing on a foot lean and whip.
 *  - **Travel**: the creature advances along its heading, in surges timed with the gait, and
 *    wanders: it yaws slowly, banks into its turns, pitches, and its head recoils against the
 *    tail's stroke. The water streaming over it combs the coat backwards (physicsSettings.flow).
 *    It swims in bursts: a few strong strokes, then it coasts, and the operator, who follows
 *    the speed it had, lets it run ahead in the frame and catches up.
 *  - **Camera**: the operator follows with a delay. Rather than sending the creature away from
 *    the lights and the shadow maps, the world is a treadmill: the creature stays near the
 *    origin, offset by how far it got ahead of the camera, and the water moves the other way.
 *  - **Motes**: particles suspended in the water, out of focus, are what the eye reads the
 *    travel against, the backdrop being a plain sweep.
 */
export const motion = {
  /** Amplitude of the body's gait wave (0 = ambient waves only). */
  gait: 0.88,
  /** Strides per second. Its own clock: slowing the ambient waves does not stop the animal. */
  cadence: 0.48,
  /** Cruising speed, world units per second (0 = swims on the spot). */
  travel: 0.82,
  /** Wandering of the heading and attitude (yaw, bank, pitch). */
  wander: 0.68,
  /** Delay of the camera operator, seconds. */
  lag: 0.9,
  /** Amount of suspended particles (0 = none). */
  motes: 0.81,
};

const MOTES = 520;
/** The first few are large flakes far from the lens: soft discs that give the travel its parallax. */
const FLAKES = 40;
const BOX = new THREE.Vector3(8, 5, 8);
const UP = new THREE.Vector3(0, 1, 0);
const CRUISE = 0.45;

export class Locomotion {
  /** Carries the creature: attitude and offset from the centre of the frame. */
  readonly rig = new THREE.Group();
  private readonly motes: THREE.InstancedMesh;
  private readonly motePos = new Float32Array(MOTES * 3);
  private readonly moteSize = new Float32Array(MOTES);
  private readonly drift = new THREE.Vector3();

  // Gait of the current creature, in creature space (which is world space but for the rig).
  private readonly heading = new THREE.Vector3(1, 0, 0);
  private readonly side = new THREE.Vector3(0, 0, 1);
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly amp = new THREE.Vector3();
  private upright = false;
  private fresh = true;

  private clock = 0;
  private stride = 0;
  /** Seconds since the current creature was put on the rig: its gait comes in gently. */
  private life = 0;
  /** Where the creature is ahead of (or behind) the camera's aim. */
  private readonly ahead = new THREE.Vector3();
  /** Velocity the operator has settled on. */
  private readonly steady = new THREE.Vector3();
  private readonly velocity = new THREE.Vector3();
  private readonly camVelocity = new THREE.Vector3();
  private readonly headingWorld = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly m = new THREE.Matrix4();
  private readonly s = new THREE.Vector3();
  private readonly p = new THREE.Vector3();
  private readonly fwd = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    scene.add(this.rig);
    // Plain bright specks: the depth of field turns those away from the focal plane into soft discs.
    const material = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.motes = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), material, MOTES);
    this.motes.frustumCulled = false;
    // In the G-buffer they are flat towards the camera, like the backdrop's clear colour.
    const flat = new THREE.MeshBasicMaterial({ color: 0x7777ff, toneMapped: false });
    // …and, in its alpha, no element and open to the sky (see GBUFFER_IDS in flesh.ts): left at 1
    // they read as buried, and the screen-space lighting turned them into black blots.
    flat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.a = 0.9;');
    };
    this.motes.userData.normalMaterial = flat;
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    for (let i = 0; i < MOTES; i++) {
      this.motePos[i * 3] = (rnd() * 2 - 1) * BOX.x;
      this.motePos[i * 3 + 1] = (rnd() * 2 - 1) * BOX.y;
      this.motePos[i * 3 + 2] = (rnd() * 2 - 1) * BOX.z;
      // Mostly dust, a few larger flakes.
      const r = rnd();
      this.moteSize[i] = i < FLAKES ? 0.045 + 0.06 * r : 0.011 + 0.026 * r * r * r;
    }
    this.tint(new THREE.Color(0.02, 0.02, 0.02));
    scene.add(this.motes);
  }

  /** Specks read against the backdrop: bright on a dark one; on a pale one, mostly a shade darker. */
  private tint(bg: THREE.Color) {
    const dark = bg.r + bg.g + bg.b < 0.6;
    const c = new THREE.Color();
    for (let i = 0; i < MOTES; i++) {
      if (dark) c.setRGB(1.2, 1.2, 1.15).multiplyScalar(i < FLAKES ? 0.35 : 1);
      else if (i % 3 === 0) c.setRGB(1.5, 1.5, 1.45);
      else c.copy(bg).multiplyScalar(i < FLAKES ? 0.9 : 0.8);
      this.motes.setColorAt(i, c);
    }
    this.motes.instanceColor!.needsUpdate = true;
  }

  /** Puts a creature on the rig and works out how it moves from the shape of its body. */
  setCreature(creature: Creature | null, previous: Creature | null = null) {
    if (previous) this.rig.remove(previous.group);
    if (!creature) return;
    this.rig.add(creature.group);
    this.tint(creature.palette.bg);
    const geo = creature.body.geometry;
    geo.computeBoundingBox();
    const size = geo.boundingBox!.getSize(new THREE.Vector3());
    const centre = geo.boundingBox!.getCenter(new THREE.Vector3());
    // Standing on a foot (the wave anchor is at the bottom): it glides on it, upright.
    this.upright = creature.anchor.y - geo.boundingBox!.min.y < 0.35 * size.y && centre.y - creature.anchor.y > 0.15 * size.y;
    const wave = waves.uGaitWave.value, env = waves.uGaitEnv.value;
    if (this.upright) {
      this.heading.set(size.x >= size.z ? 1 : 0, 0, size.x >= size.z ? 0 : 1);
      this.up.copy(UP);
      this.side.crossVectors(this.heading, this.up);
      // A wave of compression crosses it from end to end and climbs from the foot: the folds
      // of a sheet close up and open out one after the other, and the whole leans and whips.
      // (More than this and the facing walls of straws are squeezed into each other.)
      this.amp.set(0.4, 0, 1.45);
      // A ribbon has its own gait: its folds travel along it (flesh.ts, setRibbon), backwards as it
      // goes forwards, one fold every three seconds or so at the usual cadence.
      if (waves.uRibbon.value.z > 0.5) this.amp.set(0, 0, 0);
      waves.uRibbonL.value.z = 0.55;
      const across = Math.max(size.x, size.z) || 1;
      wave.copy(this.heading).multiplyScalar((Math.PI * 2 * 0.7) / across).addScaledVector(UP, (-Math.PI * 2 * 0.5) / (size.y || 1));
      env.set(0, 0, 0, 1);
    } else {
      // Heading: the long axis of the body (principal axis of its vertices), whichever way it lies.
      const axis = principalAxis(geo.getAttribute('position') as THREE.BufferAttribute, centre);
      this.heading.copy(axis.direction);
      this.side.crossVectors(this.heading, Math.abs(this.heading.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : UP).normalize();
      this.up.crossVectors(this.side, this.heading);
      const half = axis.half || 1;
      const elongated = axis.half / (axis.across || 1) > 1.35;
      // A long body swims with a sideways wave that grows towards the tail; a compact one
      // squeezes and stretches along its heading.
      if (elongated) this.amp.set(3.0, 1.2, 0.6);
      else this.amp.set(1.3, 1.1, 2.2);
      wave.copy(this.heading).multiplyScalar((Math.PI * (elongated ? 1.15 : 0.8)) / half);
      env.set(this.heading.x / half, this.heading.y / half, this.heading.z / half, 0);
    }
    waves.uGaitAxis.value.copy(this.heading);
    waves.uGaitSide.value.copy(this.side);
    waves.uGaitUp.value.copy(this.up);
    this.ahead.set(0, 0, 0);
    this.fresh = true;
    this.life = 0;
  }

  /** Advances the travel by dt (0 when the animation is paused) and places the rig and the motes. */
  update(dt: number, camera: THREE.Camera) {
    this.clock += dt;
    const t = this.clock;
    const go = Math.min(2, motion.travel / CRUISE);
    const moving = Math.min(1, go * 2);
    // Effort: a few strong strokes, then it coasts (burst and coast, like most small swimmers).
    const effort = 1 + moving * (0.42 * Math.sin(0.83 * t) + 0.2 * Math.sin(1.9 * t + 1.1));
    this.stride += dt * Math.PI * 2 * motion.cadence * (0.6 + 0.4 * effort);
    const phase = (waves.uGaitPhase.value = this.stride);
    this.life += dt;
    const born = Math.min(1, this.life / 2.5);
    waves.uGaitAmp.value.copy(this.amp).multiplyScalar(motion.gait * (this.upright ? 0.85 + 0.15 * effort : 0.65 + 0.35 * effort) * born * born * (3 - 2 * born));
    const sway = motion.wander * (this.upright ? 0.5 : 1) * moving;

    // Attitude: wandering of the heading, banking into the turn, nodding, and the recoil of the
    // head against each stroke of the tail.
    const yaw = sway * (0.2 * Math.sin(0.29 * t) + 0.11 * Math.sin(0.67 * t + 1.3));
    const yawRate = sway * (0.2 * 0.29 * Math.cos(0.29 * t) + 0.11 * 0.67 * Math.cos(0.67 * t + 1.3));
    const recoil = motion.gait * moving * (0.65 + 0.35 * effort);
    const pitch = sway * (0.08 * Math.sin(0.41 * t + 0.5) + 0.03 * Math.sin(0.97 * t)) - (this.upright ? 0.04 * go : 0) + recoil * 0.012 * this.amp.y * Math.sin(phase + 2.6);
    const roll = -1.3 * yawRate + recoil * 0.05 * Math.sin(phase + 1.9);
    this.rig.quaternion.setFromAxisAngle(UP, yaw - recoil * 0.026 * this.amp.x * Math.sin(phase + 0.4));
    this.rig.quaternion.multiply(this.q.setFromAxisAngle(this.side, pitch));
    this.rig.quaternion.multiply(this.q.setFromAxisAngle(this.heading, roll));

    // Speed: an undulating swimmer is pushed twice per stride, a squeezing or whipping one once.
    const surge = effort * (this.amp.x >= this.amp.z ? 1 + 0.25 * Math.sin(2 * phase + 0.8) : 1 + 0.45 * Math.sin(phase + 0.8));
    this.headingWorld.copy(this.heading).applyQuaternion(this.rig.quaternion);
    this.velocity.copy(this.headingWorld).multiplyScalar(motion.travel * surge);
    // It also rises and sinks a little as it goes.
    this.velocity.y += sway * motion.travel * 0.22 * Math.sin(0.37 * t + 2.0);
    // The coat feels the water go by (creature space, in units of the cruising speed).
    // (What stands on a foot glides slowly: dense walls of straws combed hard cross each other.)
    physicsSettings.flow.copy(this.heading).multiplyScalar(-Math.min(go, 1.3) * surge * (this.upright ? 0.4 : 1));

    if (this.fresh) {
      // No catching up at the start: the operator is already moving with the creature.
      this.steady.copy(this.velocity);
      this.fresh = false;
    }
    if (dt > 0) {
      // Operator: follows the speed the creature has kept lately, and closes the gap that every
      // surge and turn opens with a delay. ahead = creature − aim of the camera.
      this.steady.lerp(this.velocity, 1 - Math.exp(-dt / 3));
      this.camVelocity.copy(this.steady).addScaledVector(this.ahead, 1 / Math.max(0.05, motion.lag));
      this.ahead.addScaledVector(this.velocity, dt).addScaledVector(this.camVelocity, -dt);
    }
    const hand = motion.wander * moving * 0.05;
    this.rig.position.copy(this.ahead);
    this.rig.position.x += hand * Math.sin(0.53 * t + 0.4);
    this.rig.position.y += hand * Math.sin(0.41 * t + 2.2) + recoil * 0.045 * Math.sin(2 * phase);
    this.rig.position.z += hand * Math.sin(0.33 * t + 4.1);

    // The water (and what floats in it) goes by the other way, sinking slowly.
    this.motes.visible = motion.motes > 0;
    if (!this.motes.visible) return;
    this.drift.addScaledVector(this.camVelocity, -dt);
    this.drift.y -= 0.012 * dt;
    const shown = Math.min(MOTES, Math.round(MOTES * Math.min(1, motion.motes)));
    this.motes.count = shown;
    const { m, s, p, q } = this;
    q.identity();
    const eye = camera.position;
    const range = eye.length() || 1;
    const fwd = this.fwd.copy(eye).multiplyScalar(-1 / range);
    for (let i = 0; i < shown; i++) {
      const o = i * 3;
      const wob = 0.05 * Math.sin(t * 0.4 + i);
      p.set(wrap(this.motePos[o] + this.drift.x + wob, BOX.x), wrap(this.motePos[o + 1] + this.drift.y, BOX.y), wrap(this.motePos[o + 2] + this.drift.z - wob, BOX.z));
      // None among the coat nor between the lens and the creature, where they would read as
      // dirt on the subject; and they fade at the faces of the box instead of popping when they wrap.
      const d = p.length();
      const edge = Math.min(1, (BOX.x - Math.abs(p.x)) / 0.6, (BOX.y - Math.abs(p.y)) / 0.6, (BOX.z - Math.abs(p.z)) / 0.6);
      let k = Math.min(1, Math.max(0, (d - 2.9) / 0.8)) * Math.max(0, edge) * Math.max(1, motion.motes);
      const z = (p.x - eye.x) * fwd.x + (p.y - eye.y) * fwd.y + (p.z - eye.z) * fwd.z;
      if (z < range) {
        const lateral = Math.sqrt(Math.max(0, p.distanceToSquared(eye) - z * z));
        k *= Math.min(1, Math.max(0, (lateral - (2.7 * Math.max(z, 0)) / range) / 0.6));
      }
      s.setScalar(this.moteSize[i] * k);
      this.motes.setMatrixAt(i, m.compose(p, q, s));
    }
    this.motes.instanceMatrix.needsUpdate = true;
  }
}

/**
 * Longest axis of a cloud of points (first principal component, by power iteration), with the
 * half-extent of the cloud along it and its mean radius across it.
 */
function principalAxis(pos: THREE.BufferAttribute, centre: THREE.Vector3) {
  const step = Math.max(1, Math.floor(pos.count / 4000));
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  for (let i = 0; i < pos.count; i += step) {
    const x = pos.getX(i) - centre.x, y = pos.getY(i) - centre.y, z = pos.getZ(i) - centre.z;
    xx += x * x; xy += x * y; xz += x * z; yy += y * y; yz += y * z; zz += z * z;
  }
  const d = new THREE.Vector3(1, 0.3, 0.2).normalize();
  for (let k = 0; k < 40; k++) d.set(xx * d.x + xy * d.y + xz * d.z, xy * d.x + yy * d.y + yz * d.z, xz * d.x + yz * d.y + zz * d.z).normalize();
  // Head towards +x (or up) by convention, so a given creature always swims the same way.
  if (d.x < -0.3 || (Math.abs(d.x) <= 0.3 && d.y < 0)) d.negate();
  let half = 0, across = 0, n = 0;
  for (let i = 0; i < pos.count; i += step) {
    const x = pos.getX(i) - centre.x, y = pos.getY(i) - centre.y, z = pos.getZ(i) - centre.z;
    const a = x * d.x + y * d.y + z * d.z;
    half = Math.max(half, Math.abs(a));
    across += Math.sqrt(Math.max(0, x * x + y * y + z * z - a * a));
    n++;
  }
  return { direction: d, half, across: across / Math.max(1, n) };
}

function wrap(x: number, half: number): number {
  const w = 2 * half;
  return ((((x + half) % w) + w) % w) - half;
}
