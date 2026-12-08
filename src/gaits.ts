import * as THREE from 'three';
import type { Creature } from './creature';
import { GENES } from './creature/archetypes/hybride';
import type { BodyKind } from './creature/mix/catalog';

/**
 * How each kind of body gets about (motion.ts integrates it). Every gait says what the body does
 * (the gait wave, the contraction, a spin, the coat's beat) and what thrust that gives along the
 * heading; the travel itself comes out of a small rigid-body integration, thrust against drag,
 * so the speed always follows what the body is seen to do:
 *
 *  - **auto**: the gaits the creatures had before (motion.ts works them out from the shape: on a
 *    foot it leans and whips; a long body undulates, a compact one squeezes and stretches).
 *  - **jet** (a bell, a head with drooping arms: medusa, trompe): the contraction wave is a
 *    stroke; drawing in drives water out and kicks the body forwards, then it coasts while it
 *    refills, the arms trailing. Medusae, salps.
 *  - **screw** (a coiled tube: the conch): the coil turns about its axis and, like a corkscrew,
 *    that turn carries it along: the helical wave runs backwards as it spins. Spirochaetes,
 *    helical larvae.
 *  - **cilia** (buds, balls, a smooth mass: pompom, urchin): the body hardly moves; its coat rows
 *    it, every element beating, in metachronal waves that run over it, and it glides slowly,
 *    turning about its heading. Ctenophores, Volvox, ciliated larvae.
 */
export type GaitKind = 'auto' | 'jet' | 'screw' | 'cilia';
export const GAIT_KINDS: GaitKind[] = ['auto', 'jet', 'screw', 'cilia'];

export interface GaitPlan {
  kind: GaitKind;
  /** Creature-space heading for the gaits that set their own (null: motion.ts works it out). */
  heading: THREE.Vector3 | null;
  /** Elevation the heading is turned to once on the rig, radians (null: as built). */
  elevation: number | null;
  /** Cruising speed as a share of motion.travel. */
  speed: number;
  /** Seconds over which the speed answers the thrust (coasting time). */
  tau: number;
  /** Contraction: amount and rate, as factors of motion.pulse / pulseRate. */
  pulse: number;
  pulseRate: number;
  /**
   * Turn about the heading at cruising speed, radians per unit of travel (signed, right hand). For
   * a screw the turn drives the thrust; for the rest it is a slow roll that goes with the speed.
   */
  spin: number;
  /** Ciliary beat: strokes per second at the usual cadence, waves along the body, sweep (element lengths). */
  beat: { rate: number; waves: number; sweep: number } | null;
}

const AUTO: GaitPlan = { kind: 'auto', heading: null, elevation: null, speed: 1, tau: 0.9, pulse: 1, pulseRate: 1, spin: 0, beat: null };

/** The gait the body calls for (`asked`: the one forced from the panel, 'auto' = the body's own). */
export function planGait(creature: Creature, ribbon: boolean, asked: GaitKind | 'body' = 'body'): GaitPlan {
  const body: BodyKind | undefined = creature.composition?.body as BodyKind | undefined ?? (GENES as Record<string, { body: BodyKind }>)[creature.archetype]?.body;
  let kind: GaitKind = 'auto';
  // (A ribbon has its own gait, its folds running along it: flesh.ts, setRibbon.)
  if (asked !== 'body') kind = asked;
  else if (!ribbon) {
    if (body === 'star' || body === 'trunk') kind = 'jet';
    else if (body === 'spiral') kind = 'screw';
    else if (body === 'lobed' || body === 'globes' || body === 'pebble') kind = 'cilia';
  }
  if (kind === 'screw') {
    const coil = coilOf(creature.skeleton.branches);
    // A tube that does not go round (the snake and the horseshoe the helix may be) cannot screw.
    if (!coil) return { ...AUTO };
    return {
      kind, heading: coil.axis, elevation: 0.35, speed: 0.25, tau: 0.8, pulse: 0.35, pulseRate: 1,
      // Advance per turn: its whole pitch (a fat coil grips the water as a screw grips wood; a
      // turn every twelve seconds or so at cruising speed, slower as it coasts). Slow and stately:
      // the owner found it turning too fast at 0.8 of the pitch and 0.35 of the speed (2026-12-08).
      spin: (coil.sense * Math.PI * 2) / Math.max(0.3, coil.pitch),
      beat: null,
    };
  }
  if (kind === 'jet') {
    const sk = creature.skeleton;
    // It goes source first, away from the ends of its skeleton (the arms' tips, the bell's mouth):
    // the water is driven out past them.
    const ends = new THREE.Vector3();
    let n = 0;
    for (const b of sk.branches) if (b.length > 1) { ends.add(b[b.length - 1]); n++; }
    const heading = n ? sk.source.clone().sub(ends.divideScalar(n)) : new THREE.Vector3(0, 1, 0);
    if (heading.lengthSq() < 1e-6) heading.set(0, 1, 0);
    return { kind, heading: heading.normalize(), elevation: 0.85, speed: 0.75, tau: 1.1, pulse: 1.5, pulseRate: 1.7, spin: 0, beat: null };
  }
  if (kind === 'cilia') {
    return { kind, heading: null, elevation: null, speed: 0.45, tau: 1.6, pulse: 0.3, pulseRate: 1, spin: 0.22, beat: { rate: 2.4, waves: 2.2, sweep: 0.55 } };
  }
  return { ...AUTO };
}

/**
 * A skeleton that coils: the axis it winds round (pointing from its first point to its last, which
 * leads: the narrow end of a conch), its pitch (advance per turn along the axis) and the sense of
 * the turn that screws it forwards (+1 right-handed about the axis); null if it winds less than
 * three quarters of a turn.
 */
function coilOf(branches: THREE.Vector3[][]): { axis: THREE.Vector3; pitch: number; sense: number } | null {
  let pts: THREE.Vector3[] = [];
  for (const b of branches) if (b.length > pts.length) pts = b;
  if (pts.length < 8) return null;
  const axis = pts[pts.length - 1].clone().sub(pts[0]);
  const height = axis.length();
  if (height < 1e-4) return null;
  axis.normalize();
  const c = new THREE.Vector3();
  pts.forEach((p) => c.add(p));
  c.divideScalar(pts.length);
  const e1 = Math.abs(axis.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  e1.sub(axis.clone().multiplyScalar(e1.dot(axis))).normalize();
  const e2 = new THREE.Vector3().crossVectors(axis, e1);
  let total = 0, prev = NaN;
  const d = new THREE.Vector3();
  for (const p of pts) {
    d.copy(p).sub(c);
    const a = Math.atan2(d.dot(e2), d.dot(e1));
    if (!Number.isNaN(prev)) {
      let da = a - prev;
      if (da > Math.PI) da -= Math.PI * 2;
      if (da < -Math.PI) da += Math.PI * 2;
      total += da;
    }
    prev = a;
  }
  const turns = Math.abs(total) / (Math.PI * 2);
  if (turns < 0.75) return null;
  // Turning it by φ about the axis moves the helix (height = c·angle) back along the axis by c·φ:
  // it must turn the way its coil climbs for its wave to run backwards and push it on.
  return { axis, pitch: height / turns, sense: Math.sign(total) };
}
