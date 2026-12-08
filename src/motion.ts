import * as THREE from 'three';
import { waves } from './waves';
import { physicsSettings } from './physics';
import type { Creature } from './creature';
import type { MotesPass } from './post/motes';
import { planGait, type GaitKind, type GaitPlan } from './gaits';

/**
 * Locomotion: what makes a creature read as an animal going somewhere, filmed by an operator who
 * follows it, instead of a specimen turning on a stand.
 *
 *  - **Gait**: one coherent wave runs down the body from head to tail (flesh.ts / physics.ts move
 *    the body and the roots of the coat with it). Elongated bodies undulate like a swimming
 *    worm, compact ones squeeze and stretch, creatures standing on a foot lean and whip.
 *    Each kind of body has its own way of getting about (gaits.ts: undulation, jet, screw,
 *    ciliary beat), and its thrust, not a set speed, drives it.
 *  - **Travel**: a small rigid-body integration, thrust along the heading against drag (low
 *    along the body, high across it: turns make it skid a little, every stroke surges and then
 *    it coasts), so the speed always follows what the body is seen to do. It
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
  /** The gait: 'body' = the one its body calls for (gaits.ts), or one forced to compare them. */
  gaitKind: 'body' as GaitKind | 'body',
};

/** Set by the rig: puts a changed motion.gaitKind into effect (the panel calls it). */
export const gaitHooks = { replan: () => {} };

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
  /** The gait of the current creature (gaits.ts). */
  plan: GaitPlan | null = null;
  private creature: Creature | null = null;
  /** Turns the heading to the elevation the gait swims at; the heading and side once turned. */
  private readonly base = new THREE.Quaternion();
  private readonly headingB = new THREE.Vector3(1, 0, 0);
  private readonly sideB = new THREE.Vector3(0, 0, 1);
  /** World units per creature unit (the creature's group scale). */
  private scale = 1;
  /** Half the body's length along its heading (creature units). */
  private half = 1;
  /** Velocity of the body through the water (world), integrated from thrust and drag. */
  private readonly vel = new THREE.Vector3();
  private spinAngle = 0;
  /** Turn rate about the heading (rad/s): a screw's comes from its writhing and has inertia. */
  private omega = 0;
  /** Reach of rowing arms from the axis (creature units; 0 = it does not row). */
  private flapReach = 0;
  /** The bell is closed by the creature's own contraction (each point when the wave reaches it). */
  private bellOwn = false;
  private beatClock = 0;
  /** Thrust as the body delivers it, smoothed. */
  private fSmooth = 1;
  /** Thrust and speed along the heading last frame (debugging: creatureDebug.locomotion). */
  thrust = 0;
  speed = 0;

  constructor(scene: THREE.Scene, private readonly motes: MotesPass) {
    scene.add(this.rig);
    gaitHooks.replan = () => this.replan();
  }

  /** Puts a creature on the rig and works out how it moves from the shape of its body. */
  setCreature(creature: Creature | null, previous: Creature | null = null) {
    if (previous) this.rig.remove(previous.group);
    this.creature = creature;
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
    this.scale = creature.group.scale.x || 1;
    this.half = this.upright ? Math.max(size.x, size.z) / 2 || 1 : principalAxis(geo.getAttribute('position') as THREE.BufferAttribute, centre).half || 1;
    this.applyPlan(creature, centre);
    waves.uGaitCentre.value.copy(centre);
    // A swimmer bends about its spine (its cross-sections turn with the wave); a sheet or a stalk
    // on its foot keeps the shear, its folds closing and opening.
    this.kappa = this.upright || this.plan?.fin ? 0 : wave.dot(this.heading);
    this.girth = this.upright ? 0 : extentAlong(geo.getAttribute('position') as THREE.BufferAttribute, centre, this.heading).reach;
    waves.uGaitBend.value.set(this.kappa, 0);
    waves.uGaitAxis.value.copy(this.heading);
    waves.uGaitSide.value.copy(this.side);
    waves.uGaitUp.value.copy(this.up);
    this.ahead.set(0, 0, 0);
    this.fresh = true;
    this.life = 0;
    this.spinAngle = 0;
    this.omega = 0;
    // It comes in already swimming (the operator too: see `fresh`).
    this.vel.copy(this.headingB).multiplyScalar(motion.travel * (this.plan?.speed ?? 1) * 0.8);
  }

  /** Changes the gait of the creature on the rig (motion.gaitKind), keeping where it is. */
  replan() {
    if (!this.creature) return;
    const ahead = this.ahead.clone(), vel = this.vel.clone(), life = this.life;
    this.setCreature(this.creature);
    this.ahead.copy(ahead);
    this.vel.copy(vel);
    this.life = life;
    this.fresh = false;
  }

  /**
   * The gait the body calls for (gaits.ts): the gaits that set their own heading (a jet, a screw)
   * get its frame and their gait wave; then the elevation they swim at, and the coat's part.
   */
  private applyPlan(creature: Creature, centre: THREE.Vector3) {
    const plan = (this.plan = planGait(creature, waves.uRibbon.value.z > 0.5, motion.gaitKind));
    const wave = waves.uGaitWave.value, env = waves.uGaitEnv.value;
    const pos = creature.body.geometry.getAttribute('position') as THREE.BufferAttribute;
    waves.uGaitFin.value.set(0, 0, 0, 0);
    waves.uFlap.value.set(0, 0, 0, 0);
    this.flapReach = 0;
    // The bell its stroke closes: an arch's legs, or a trunk's bell (with its fringe).
    const bell = waves.uBellX.value;
    waves.uBellO.value.set(0, 0, 0, 0);
    waves.uBellA.value.set(0, 1, 0, 0);
    bell.set(0, 0, 0, 0);
    this.bellOwn = false;
    if (plan.clap) {
      const c = plan.clap;
      waves.uBellO.value.set(c.origin.x, c.origin.y, c.origin.z, 0.14);
      waves.uBellA.value.set(c.axis.x, c.axis.y, c.axis.z, 0.3);
      bell.set(0.15 * c.length, c.length, c.length * 4, 0);
    } else if (creature.bell) {
      const c = creature.bell;
      // (The trompe's contraction already closes its bell: only its fringe needs turning.)
      this.bellOwn = c.own;
      waves.uBellO.value.set(c.origin.x, c.origin.y, c.origin.z, c.own ? 0 : 0.12);
      waves.uBellA.value.set(c.axis.x, c.axis.y, c.axis.z, 0.5);
      bell.set(c.from, c.to, c.radius, 0);
    }
    if (plan.heading) {
      this.upright = false;
      this.heading.copy(plan.heading);
      if (plan.fin) {
        // A fin's waves lift the margins out of the sheet: "up" is its normal.
        this.up.copy(plan.fin).addScaledVector(this.heading, -plan.fin.dot(this.heading)).normalize();
        this.side.crossVectors(this.heading, this.up).normalize();
      } else {
        this.side.crossVectors(this.heading, Math.abs(this.heading.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : UP).normalize();
        this.up.crossVectors(this.side, this.heading);
      }
      const ext = extentAlong(pos, centre, this.heading);
      this.half = ext.half || 1;
      const half = this.half;
      if (plan.flap > 0) this.flapReach = ext.reach;
      // A jet hardly undulates (its bell does the work, the arms trailing). A screw writhes: a
      // helical wave runs down the coil from its leading end, turning one way about the axis, and
      // the body turns the other way in reaction (as a spirochaete does): the wave's sense is
      // set against the turn that screws the coil forwards. (Side and up are a quarter turn
      // apart in the gait field, near enough: up → side is a turn about +heading.)
      // A fin lifts its margins out of the sheet, a wave and a bit to a side; a chain of rings
      // hardly undulates, its contraction does the work.
      if (plan.kind === 'jet') this.amp.set(0.45, 0.45, 0.9);
      else if (plan.kind === 'fin') this.amp.set(0, 6, 0);
      else if (plan.kind === 'rings') this.amp.set(0.9, 0.4, 0.3);
      // A tadpole's stalk is its tail; a flexing column bends from its foot as one, the crown
      // sweeping widest (pinned at the foot: the envelope of what stands on one); an arch's legs
      // clap (the bell below), its body hardly waves.
      else if (plan.kind === 'tadpole') this.amp.set(2.6, 1.0, 0.5);
      else if (plan.kind === 'flex') this.amp.set(2.2, 0.8, 0.3);
      else if (plan.kind === 'clap') this.amp.set(0.3, 0.3, 0.3);
      else if (plan.kind === 'screw') this.amp.set(-Math.sign(plan.spin || 1) * 1.6, 1.6, 0.15);
      // (The gaits that take the body's long axis, given a heading by a hollow trunk: as they
      // would along their own, a long body undulating, a compact one squeezing; a rowed one
      // hardly moving.)
      else {
        const elongated = half / (ext.reach || 1) > 1.35;
        if (elongated) this.amp.set(3.0, 1.2, 0.6);
        else this.amp.set(1.3, 1.1, 2.2);
        if (plan.kind === 'cilia') this.amp.multiplyScalar(0.35);
      }
      const lengths = plan.kind === 'screw' ? 1.1 : plan.kind === 'fin' ? 1.3 : plan.kind === 'tadpole' ? 1.15 : plan.kind === 'flex' ? 0.5 : 0.8;
      wave.copy(this.heading).multiplyScalar((Math.PI * lengths) / half);
      env.set(this.heading.x / half, this.heading.y / half, this.heading.z / half, plan.kind === 'flex' ? 1 : 0);
      if (plan.fin) {
        const across = extentAlong(pos, centre, this.side).half || 1;
        waves.uGaitFin.value.set(this.side.x / across, this.side.y / across, this.side.z / across, 1);
      }
    } else if (plan.kind === 'cilia') {
      // Rowed by its coat: the body itself barely moves.
      this.amp.multiplyScalar(0.35);
    }
    // The elevation it swims at: a medusa rises at a slant, a conch screws along nearly level.
    this.base.identity();
    if (plan.elevation != null) {
      // (Straight up or down, it leans over towards its own up.)
      const flat = new THREE.Vector3(this.heading.x, 0, this.heading.z);
      if (flat.lengthSq() < 1e-4) flat.set(this.up.x, 0, this.up.z);
      if (flat.lengthSq() < 1e-4) flat.set(1, 0, 0);
      flat.normalize();
      const target = flat.multiplyScalar(Math.cos(plan.elevation)).addScaledVector(UP, Math.sin(plan.elevation)).normalize();
      this.base.setFromUnitVectors(this.heading, target);
    }
    this.headingB.copy(this.heading).applyQuaternion(this.base);
    this.sideB.copy(this.side).applyQuaternion(this.base);
    if (!plan.beat) physicsSettings.beat.set(0, 0, 0, 0);
    physicsSettings.spin.set(this.heading.x, this.heading.y, this.heading.z, 0);
  }

  /** Advances the travel by dt (0 when the animation is paused) and places the rig and the motes. */
  update(dt: number) {
    this.clock += dt;
    const t = this.clock;
    const plan = this.plan;
    const kind = plan?.kind ?? 'auto';
    const go = Math.min(2, motion.travel / CRUISE);
    const moving = Math.min(1, go * 2);
    // The contraction wave: a cycle every few seconds; the farthest tips draw in 0.6 of a cycle
    // after the source. It comes in with the creature, like the gait. (A jet beats it harder and
    // faster: it is its stroke.)
    const pulseRate = motion.pulseRate * (plan?.pulseRate ?? 1);
    const before = this.pulseClock;
    this.pulseClock += dt * pulseRate;
    const ribbon = waves.uRibbon.value.z > 0.5;
    const pulseOn = ribbon ? 0 : motion.pulse * (plan?.pulse ?? 1) * Math.min(1, this.life / 2.5);
    const lag = plan?.pulseLag ?? 0.6;
    waves.uPulse.value.set(this.pulseClock, lag, 0.13 * Math.min(pulseOn, 1.6), 0.2 * Math.min(pulseOn, 1.6));
    // The arms row with each contraction, from their roots out (flapDisp in waves.ts).
    if (this.flapReach > 0) {
      const sweep = plan!.flap * this.flapReach * Math.min(1, pulseOn) * Math.min(1, this.life / 2.5);
      waves.uFlap.value.set(this.heading.x * sweep, this.heading.y * sweep, this.heading.z * sweep, 1 / this.flapReach);
    }
    // What a contraction drives out: the rate at which the body draws in where the wave stands
    // (the closing counts, the refilling draws a little back), per cycle; its mean is about 1.
    const jetAt = (sigma: number) => {
      const dc = this.pulseClock - before;
      if (dc <= 0) return 0;
      const rise = (pulseAt(this.pulseClock - sigma * lag) - pulseAt(before - sigma * lag)) / dc;
      return rise > 0 ? 1.8 * rise : 0.25 * rise;
    };
    // The bell's stroke: an arch's legs clap on the contraction clock whatever the contraction's
    // amount; a trunk's bell closes with the contraction (at its own place in the wave, if the
    // wave runs through it).
    const B = waves.uBellX.value;
    if (B.y > B.x) {
      const on = Math.min(1, this.life / 2.5);
      if (kind === 'clap') B.w = on * pulseAt(this.pulseClock);
      else B.w = this.bellOwn ? -Math.min(1, pulseOn) : Math.min(1, pulseOn) * pulseAt(this.pulseClock - 0.1);
    }
    // Each contraction pushes the creature on, as a jet would (squeezed most near the source).
    // (Less its mean over a cycle, 0.375.)
    const squeeze = pulseOn * (pulseAt(this.pulseClock - 0.1) - 0.375);
    // Effort: a few strong strokes, then it coasts (burst and coast, like most small swimmers).
    // (A jet's strokes are its bursts already.)
    // (Gentle: strong swings of effort read as jerks; the owner found it fast and jerky, 2026-12-08.)
    const effort = 1 + moving * (kind === 'jet' ? 0 : 0.26 * Math.sin(0.61 * t) + 0.1 * Math.sin(1.37 * t + 1.1) + 0.2 * squeeze);
    this.stride += dt * Math.PI * 2 * motion.cadence * (0.6 + 0.4 * effort);
    const phase = (waves.uGaitPhase.value = this.stride);
    this.life += dt;
    const born = Math.min(1, this.life / 2.5);
    const bornS = born * born * (3 - 2 * born);
    // A swimmer's own gait drives its body: the water's ambient sway is mostly left to the coat.
    waves.uWaveCalm.value = this.upright ? 1 : 1 - 0.6 * bornS;
    // A screw writhes in bouts: a few strong waves, then it coasts on its turn and barely moves.
    const drive = kind === 'screw' ? Math.max(0.1, 1 + moving * (0.75 * Math.sin(0.55 * t) + 0.3 * Math.sin(1.3 * t + 0.7))) : 1;
    const effortAmp = kind === 'screw' ? 0.25 + 0.75 * Math.min(1.4, drive) : this.upright ? 0.85 + 0.15 * effort : 0.65 + 0.35 * effort;
    waves.uGaitAmp.value.copy(this.amp).multiplyScalar(motion.gait * effortAmp * bornS);
    // How far the cross-sections turn with the bend. Turning them fully squeezes the flank on the
    // inside by girth · amplitude · κ² of its length: a wide body (a coil, a cushion) would fold
    // over itself, so its sections turn only part of the way (between a bend and a shear).
    if (this.kappa > 0) {
      const a = Math.max(Math.abs(waves.uGaitAmp.value.x), Math.abs(waves.uGaitAmp.value.y)) * waves.uSize.value * 0.022;
      const strain = this.girth * a * this.kappa * this.kappa;
      waves.uGaitBend.value.y = Math.min(1, 0.3 / (strain + 1e-6));
    }
    const sway = motion.wander * (this.upright ? 0.5 : 1) * moving;
    const S = motion.travel * (plan?.speed ?? 1);

    // Thrust along the heading, in units of what holds the cruising speed against drag (1 holds
    // it, 4 would double it): what the body is doing now.
    let f: number;
    let spinRate = 0;
    if (kind === 'jet') {
      // The bell drives water out as it closes (the contraction rising at its source) and draws
      // a little back in as it opens. Per cycle the closing adds up to 1: the mean thrust is 1.
      f = Math.min(6, jetAt(0)) * bornS * Math.min(1, pulseOn);
    } else if (kind === 'clap') {
      // Its legs drive water out from between them as they close; it coasts as they part.
      f = Math.min(6, jetAt(0)) * bornS;
    } else if (kind === 'rings') {
      // Each ring drives water back as it draws in, one after the other down the chain: the
      // pushes overlap into a pulsing, steadier thrust.
      let sum = 0;
      for (let k = 0; k < 5; k++) sum += jetAt(k / 4);
      f = Math.min(4, (sum / 5) * (0.8 + 0.2 * effort)) * bornS * Math.min(1, pulseOn);
    } else if (kind === 'screw') {
      // The writhing drives the turn: a torque that grows with the wave's amplitude, against the
      // water's drag on a spinning body; the turn follows with its inertia (it keeps turning a
      // while after a bout, and takes a while to wind up). The turn drives the thrust in its
      // turn: the coil's own helix runs back as it spins and the water takes most of that.
      const cruise = (plan!.spin / this.scale) * S;
      const wind = cruise * Math.min(1.5, drive) * bornS * moving;
      this.omega += (dt * (wind - this.omega)) / 1.6;
      spinRate = this.omega;
      const turn = cruise !== 0 ? this.omega / cruise : 0;
      f = turn * Math.abs(turn);
    } else if (kind === 'cilia') {
      // Thousands of strokes out of step: a steady push, a ripple at the beat.
      const row = (0.75 + 0.25 * effort) * bornS;
      f = row * row * (1 + 0.12 * Math.sin(this.beatClock * plan!.beat!.waves));
      spinRate = (plan!.spin / this.scale) * this.speed;
    } else {
      // Undulating, squeezing or whipping: an undulating swimmer is pushed twice per stride, a
      // squeezing or whipping one once.
      const surge = effort * (this.amp.x >= this.amp.z ? 1 + 0.25 * Math.sin(2 * phase + 0.8) : 1 + 0.45 * Math.sin(phase + 0.8));
      f = surge * Math.abs(surge);
    }
    // Help from what it carries: a hollow trunk's bell jets with each contraction, a hairy coat
    // rows a little.
    if (plan && plan.assist.jet > 0) f += plan.assist.jet * Math.min(6, jetAt(0)) * bornS * Math.min(1, pulseOn);
    if (plan && plan.assist.beat > 0) f += plan.assist.beat * bornS * (0.75 + 0.25 * effort) ** 2;
    // Muscles and water do not kick: the thrust swells and ebbs (a jet's stroke stays crisper).
    // (0.25 s for a jet before 2026-12-08: each stroke jolted the body forwards.)
    this.fSmooth += (f - this.fSmooth) * (1 - Math.exp(-dt / (kind === 'jet' ? 0.4 : 0.6)));
    f = this.fSmooth;
    this.thrust = f;
    this.spinAngle += dt * spinRate;
    if (plan?.beat) {
      // Its coat rows it: every element beats, the waves running forwards over the body.
      this.beatClock += dt * Math.PI * 2 * plan.beat.rate * (motion.cadence / 0.48) * (0.7 + 0.3 * effort);
      physicsSettings.beat.set(this.beatClock, (Math.PI * 2 * plan.beat.waves) / (2 * this.half), plan.beat.sweep * moving * bornS, 0);
    }
    // The water turns round a spinning body (the coat trails against the turn).
    physicsSettings.spin.w = (0.08 * spinRate) / CRUISE;

    // Attitude: wandering of the heading, banking into the turn, nodding, and the recoil of the
    // head against each stroke of the tail; then the turn of a screw, and the elevation the gait
    // swims at (`base`).
    const yaw = sway * (0.2 * Math.sin(0.29 * t) + 0.11 * Math.sin(0.67 * t + 1.3));
    const yawRate = sway * (0.2 * 0.29 * Math.cos(0.29 * t) + 0.11 * 0.67 * Math.cos(0.67 * t + 1.3));
    const recoil = motion.gait * moving * (0.65 + 0.35 * effort);
    const pitch = sway * (0.08 * Math.sin(0.41 * t + 0.5) + 0.03 * Math.sin(0.97 * t)) - (this.upright ? 0.04 * go : 0) + recoil * 0.012 * this.amp.y * Math.sin(phase + 2.6);
    const roll = -1.3 * yawRate + recoil * 0.05 * Math.sin(phase + 1.9);
    this.rig.quaternion.setFromAxisAngle(UP, yaw - recoil * 0.026 * this.amp.x * Math.sin(phase + 0.4));
    this.rig.quaternion.multiply(this.q.setFromAxisAngle(this.sideB, pitch));
    this.rig.quaternion.multiply(this.q.setFromAxisAngle(this.headingB, roll + this.spinAngle));
    this.rig.quaternion.multiply(this.base);

    // Travel: thrust along the heading against drag that grows with the square of the speed (low
    // along the body), and a much stronger drag across it, so that it skids a little in its turns
    // and the heading leads the way it goes.
    this.headingWorld.copy(this.heading).applyQuaternion(this.rig.quaternion);
    const tau = plan?.tau ?? 0.9;
    const H = this.headingWorld, v = this.vel;
    const n = Math.max(1, Math.ceil(dt / 0.02)), h = dt / n;
    for (let k = 0; k < n; k++) {
      let va = v.dot(H);
      const cx = v.x - H.x * va, cy = v.y - H.y * va, cz = v.z - H.z * va;
      if (S > 1e-4) va += (h * (S * S * f - va * Math.abs(va))) / (S * tau);
      else va *= Math.exp(-h / tau);
      const across = Math.exp((-4 * h) / tau);
      v.set(H.x * va + cx * across, H.y * va + cy * across, H.z * va + cz * across);
    }
    this.speed = v.dot(H);
    this.velocity.copy(v);
    // It also rises and sinks a little as it goes.
    this.velocity.y += sway * motion.travel * 0.22 * Math.sin(0.37 * t + 2.0);
    // The coat feels the water go by: its velocity through the water, in creature space and in
    // units of the cruising speed. (What stands on a foot glides slowly: dense walls of straws
    // combed hard cross each other.)
    const flow = physicsSettings.flow.copy(v).applyQuaternion(this.q.copy(this.rig.quaternion).invert()).multiplyScalar(-1 / CRUISE);
    const most = Math.min(go, 1.3) * 1.45;
    if (flow.length() > most) flow.setLength(most);
    if (this.upright) flow.multiplyScalar(0.4);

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
  const u = (x - Math.floor(x)) / 0.75;
  if (u >= 1) return 0;
  return u < 0.32 ? 0.5 - 0.5 * Math.cos((Math.PI * u) / 0.32) : 0.5 + 0.5 * Math.cos((Math.PI * (u - 0.32)) / 0.68);
}

/** Half-extent of a cloud of points along a direction through `centre`, and its farthest reach across it. */
function extentAlong(pos: THREE.BufferAttribute, centre: THREE.Vector3, d: THREE.Vector3) {
  const step = Math.max(1, Math.floor(pos.count / 4000));
  let half = 0, reach = 0;
  for (let i = 0; i < pos.count; i += step) {
    const x = pos.getX(i) - centre.x, y = pos.getY(i) - centre.y, z = pos.getZ(i) - centre.z;
    const a = x * d.x + y * d.y + z * d.z;
    half = Math.max(half, Math.abs(a));
    reach = Math.max(reach, Math.sqrt(Math.max(0, x * x + y * y + z * z - a * a)));
  }
  return { half, reach };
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
