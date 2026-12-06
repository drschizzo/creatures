import * as THREE from 'three';
import { waves } from './waves';
import { physicsSettings } from './physics';
import type { Creature } from './creature';
import type { MotesPass } from './post/motes';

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
 *    travel against, the backdrop being a plain sweep (drawn by motes.ts; moved from here).
 */
export const motion = {
  /**
   * Amplitude of the body's gait wave, its sideways undulation (0 = ambient waves only).
   * (0.88 until the contraction wave came in: the owner wants the body to move along its own
   * axis, as a trunk draws in from its mouth to its tail, rather than to wave from side to side.)
   */
  gait: 0.35,
  /**
   * Contraction wave (spine.ts): starting at a mouth, a core or one end, the body draws in towards
   * its axes and lets go, part after part out to the tips, and the elements shrink about their
   * roots as it passes. Amount (1 = the usual), and cycles per second.
   */
  pulse: 1,
  pulseRate: 0.3,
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

const UP = new THREE.Vector3(0, 1, 0);
const CRUISE = 0.45;

export class Locomotion {
  /** Carries the creature: attitude and offset from the centre of the frame. */
  readonly rig = new THREE.Group();

  // Gait of the current creature, in creature space (which is world space but for the rig).
  private readonly heading = new THREE.Vector3(1, 0, 0);
  private readonly side = new THREE.Vector3(0, 0, 1);
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly amp = new THREE.Vector3();
  private upright = false;
  /** Farthest the body reaches from its spine, and the wave number along it (for the bend's limit). */
  private girth = 0;
  private kappa = 0;
  private fresh = true;

  private clock = 0;
  private pulseClock = 0;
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

  constructor(scene: THREE.Scene, private readonly motes: MotesPass) {
    scene.add(this.rig);
  }

  /** Puts a creature on the rig and works out how it moves from the shape of its body. */
  setCreature(creature: Creature | null, previous: Creature | null = null) {
    if (previous) this.rig.remove(previous.group);
    if (!creature) return;
    this.rig.add(creature.group);
    this.motes.tint(creature.palette.bg);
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
    waves.uGaitCentre.value.copy(centre);
    // A swimmer bends about its spine (its cross-sections turn with the wave); a sheet or a stalk
    // on its foot keeps the shear, its folds closing and opening.
    this.kappa = this.upright ? 0 : wave.dot(this.heading);
    this.girth = this.upright ? 0 : principalAxis(geo.getAttribute('position') as THREE.BufferAttribute, centre).reach;
    waves.uGaitBend.value.set(this.kappa, 0);
    waves.uGaitAxis.value.copy(this.heading);
    waves.uGaitSide.value.copy(this.side);
    waves.uGaitUp.value.copy(this.up);
    this.ahead.set(0, 0, 0);
    this.fresh = true;
    this.life = 0;
  }

  /** Advances the travel by dt (0 when the animation is paused) and places the rig and the motes. */
  update(dt: number) {
    this.clock += dt;
    const t = this.clock;
    const go = Math.min(2, motion.travel / CRUISE);
    const moving = Math.min(1, go * 2);
    // The contraction wave: a cycle every few seconds; the farthest tips draw in 0.6 of a cycle
    // after the source. It comes in with the creature, like the gait.
    this.pulseClock += dt * motion.pulseRate;
    const ribbon = waves.uRibbon.value.z > 0.5;
    const pulseOn = ribbon ? 0 : motion.pulse * Math.min(1, this.life / 2.5);
    waves.uPulse.value.set(this.pulseClock, 0.6, 0.13 * pulseOn, 0.2 * pulseOn);
    // Each contraction pushes the creature on, as a jet would (squeezed most near the source).
    const squeeze = pulseOn * (pulseAt(this.pulseClock - 0.1) - 0.3);
    // Effort: a few strong strokes, then it coasts (burst and coast, like most small swimmers).
    const effort = 1 + moving * (0.42 * Math.sin(0.83 * t) + 0.2 * Math.sin(1.9 * t + 1.1) + 0.5 * squeeze);
    this.stride += dt * Math.PI * 2 * motion.cadence * (0.6 + 0.4 * effort);
    const phase = (waves.uGaitPhase.value = this.stride);
    this.life += dt;
    const born = Math.min(1, this.life / 2.5);
    // A swimmer's own gait drives its body: the water's ambient sway is mostly left to the coat.
    waves.uWaveCalm.value = this.upright ? 1 : 1 - 0.6 * born * born * (3 - 2 * born);
    waves.uGaitAmp.value.copy(this.amp).multiplyScalar(motion.gait * (this.upright ? 0.85 + 0.15 * effort : 0.65 + 0.35 * effort) * born * born * (3 - 2 * born));
    // How far the cross-sections turn with the bend. Turning them fully squeezes the flank on the
    // inside by girth · amplitude · κ² of its length: a wide body (a coil, a cushion) would fold
    // over itself, so its sections turn only part of the way (between a bend and a shear).
    if (this.kappa > 0) {
      const a = Math.max(waves.uGaitAmp.value.x, waves.uGaitAmp.value.y) * waves.uSize.value * 0.022;
      const strain = this.girth * a * this.kappa * this.kappa;
      waves.uGaitBend.value.y = Math.min(1, 0.3 / (strain + 1e-6));
    }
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
    this.motes.amount = motion.motes;
    this.motes.advance(this.camVelocity, dt);
  }
}

/** The contraction wave at skeleton distance 0, a phase `x` in cycles (pulseAt in waves.ts). */
function pulseAt(x: number): number {
  const u = (x - Math.floor(x)) / 0.55;
  if (u >= 1) return 0;
  const s = Math.sin(Math.PI * Math.pow(u, 0.6));
  return s * s;
}

/**
 * Longest axis of a cloud of points (first principal component, by power iteration), with the
 * half-extent of the cloud along it, its mean radius across it and its farthest reach across it.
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
  let half = 0, across = 0, reach = 0, n = 0;
  for (let i = 0; i < pos.count; i += step) {
    const x = pos.getX(i) - centre.x, y = pos.getY(i) - centre.y, z = pos.getZ(i) - centre.z;
    const a = x * d.x + y * d.y + z * d.z;
    half = Math.max(half, Math.abs(a));
    const r = Math.sqrt(Math.max(0, x * x + y * y + z * z - a * a));
    across += r;
    reach = Math.max(reach, r);
    n++;
  }
  return { direction: d, half, across: across / Math.max(1, n), reach };
}
