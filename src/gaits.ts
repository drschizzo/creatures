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
 *  - **fin** (a wide sheet): its midline stays still and waves run back along both margins, as
 *    a ray's or a swimming flatworm's. Polyclad flatworms, rays, cuttlefish fins.
 *  - **rings** (balls in a row): the contraction runs from the head down the chain, ball after
 *    ball, each one driving water back as it draws in. Salp chains, peristalsis.
 *
 *
 * In open water, the bodies built to stand on a foot let go of it:
 *  - **tadpole** (a head on a stalk): head first, the stalk its tail, undulating.
 *  - **flex** (a column on a foot; offered in the panel, no body calls for it yet): foot first,
 *    the whole column bending from side to side, the crown trailing and sweeping. Swimming sea
 *    anemones (Stomphia).
 *  - **clap** (a tube bent over): its legs close together and part, driving water out between
 *    them; it goes top first. Scallops, swimming sea cucumbers.
 *  - a coral's branches row as a medusa's arms do (jet), core first. Feather stars.
 *
 * On top of its body's gait, what a composed creature carries may help (`assist`): a furred or
 * rod-covered coat beats like cilia, a hollow trunk's bell jets with each contraction. And a
 * jet with arms rows with them, each arm sweeping back from its root to its tip as it draws in.
 */
export type GaitKind = 'auto' | 'jet' | 'screw' | 'cilia' | 'fin' | 'rings' | 'tadpole' | 'flex' | 'clap';
export const GAIT_KINDS: GaitKind[] = ['auto', 'jet', 'screw', 'cilia', 'fin', 'rings', 'tadpole', 'flex', 'clap'];

/** Elements that beat like cilia when they cover a body (mix/catalog.ts). */
const HAIRS = ['fur', 'rods', 'fingers'];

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
  /** Cycles of the contraction between its source and the farthest tip (how far behind the tips draw in). */
  pulseLag: number;
  /** For a fin: the normal of the sheet (creature space); its heading lies in the sheet, level. */
  fin: THREE.Vector3 | null;
  /** Rowing arms: how far their tips are swept back on each stroke, as a share of their reach (0 = none). */
  flap: number;
  /** For a clap: the arch's top, the way down its legs and how far down they reach. */
  clap: { origin: THREE.Vector3; axis: THREE.Vector3; length: number } | null;
  /** Help from what it carries: thrust of a hollow trunk's jet added (share of a jet's), and of a beating coat. */
  assist: { jet: number; beat: number };
}

const AUTO: GaitPlan = {
  kind: 'auto', heading: null, elevation: null, speed: 0.8, tau: 1.8, pulse: 1, pulseRate: 1, spin: 0, beat: null,
  pulseLag: 0.6, fin: null, flap: 0, clap: null, assist: { jet: 0, beat: 0 },
};
/** A fresh plan from the defaults (its assist is its own). */
const base = (o: Partial<GaitPlan>): GaitPlan => ({ ...AUTO, assist: { jet: 0, beat: 0 }, ...o });

/** The gait the body calls for (`asked`: the one forced from the panel, 'auto' = the body's own). */
export function planGait(creature: Creature, ribbon: boolean, asked: GaitKind | 'body' = 'body'): GaitPlan {
  const body: BodyKind | undefined = creature.composition?.body as BodyKind | undefined ?? (GENES as Record<string, { body: BodyKind }>)[creature.archetype]?.body;
  let kind: GaitKind = 'auto';
  // (A ribbon has its own gait, its folds running along it: flesh.ts, setRibbon.)
  if (asked !== 'body') kind = asked;
  else if (!ribbon) kind = bodyGait(body, !!creature.bell);
  const plan = planFor(kind, creature, body);
  // A hollow trunk was set at the rear of the way the body swims (mix/forms.ts, swimHeading),
  // its mouth backwards: it keeps that heading (the trunk's own geometry would tilt the body's
  // long axis), so that it jets the right way and turns about its own axis.
  if (asked === 'body' && !ribbon && creature.bell?.swim) plan.heading = creature.bell.swim.clone();
  // What it carries helps (only on a composed creature: the film's specimens keep their own gait).
  const c = creature.composition;
  if (c && asked === 'body' && !ribbon) {
    if (c.trunk === 'hollow' && plan.kind !== 'jet') {
      plan.assist.jet = 0.25;
      plan.pulse = Math.max(plan.pulse, 1.3);
    }
    const hairs = c.elements.filter((e) => HAIRS.includes(e)).length / Math.max(1, c.elements.length);
    if (hairs > 0 && plan.kind !== 'cilia' && plan.kind !== 'fin') {
      plan.beat = { rate: 1.1, waves: 2.2, sweep: 0.3 * hairs };
      plan.assist.beat = 0.2 * hairs;
    }
  }
  return plan;
}

/** The gait a body calls for by itself (`bell`: it carries a trunk's bell). */
function bodyGait(body: BodyKind | undefined, bell: boolean): GaitKind {
  if (body === 'star' || body === 'trunk') return 'jet';
  if (body === 'spiral') return 'screw';
  // (A cluster floats round its middle, its fingers all about it: they row it.)
  if (body === 'cluster' || body === 'lobed' || body === 'globes' || body === 'pebble') return 'cilia';
  if (body === 'sheet') return 'fin';
  if (body === 'chain') return 'rings';
  if (body === 'club') return 'tadpole';
  if (body === 'coral') return 'jet';
  // (An arch with a trunk's bell on it keeps to undulating: one bell to a creature.)
  if (body === 'arch' && !bell) return 'clap';
  return 'auto';
}

/**
 * The way a body will swim (creature space), worked out while it is being built, before a hollow
 * trunk is grown on it (mix/forms.ts sets the trunk at its rear): its gait's heading, or its long
 * axis for the gaits that take the body's own; `spins` when it turns about that heading as it goes.
 */
export function swimHeading(body: BodyKind, skeleton: Creature['skeleton'], geo: THREE.BufferGeometry, anchor: THREE.Vector3): { heading: THREE.Vector3; spins: boolean } {
  const proto = { skeleton, body: { geometry: geo }, anchor, composition: null, archetype: 'hybride', bell: null } as unknown as Creature;
  const plan = planFor(bodyGait(body, true), proto, body);
  return { heading: plan.heading?.clone() ?? longest(geo.getAttribute('position') as THREE.BufferAttribute), spins: plan.spin !== 0 };
}

/** Longest axis of a cloud of points, towards +x (or up) by convention, as motion.ts takes it. */
function longest(pos: THREE.BufferAttribute): THREE.Vector3 {
  const step = Math.max(1, Math.floor(pos.count / 4000));
  const c = new THREE.Vector3();
  let n = 0;
  for (let i = 0; i < pos.count; i += step, n++) c.set(c.x + pos.getX(i), c.y + pos.getY(i), c.z + pos.getZ(i));
  c.divideScalar(Math.max(1, n));
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  for (let i = 0; i < pos.count; i += step) {
    const x = pos.getX(i) - c.x, y = pos.getY(i) - c.y, z = pos.getZ(i) - c.z;
    xx += x * x; xy += x * y; xz += x * z; yy += y * y; yz += y * z; zz += z * z;
  }
  const d = new THREE.Vector3(1, 0.3, 0.2).normalize();
  for (let k = 0; k < 40; k++) d.set(xx * d.x + xy * d.y + xz * d.z, xy * d.x + yy * d.y + yz * d.z, xz * d.x + yz * d.y + zz * d.z).normalize();
  if (d.x < -0.3 || (Math.abs(d.x) <= 0.3 && d.y < 0)) d.negate();
  return d;
}

function planFor(kind: GaitKind, creature: Creature, body: BodyKind | undefined): GaitPlan {
  if (kind === 'screw') {
    const coil = coilOf(creature.skeleton.branches);
    // A tube that does not go round (the snake and the horseshoe the helix may be) cannot screw.
    if (!coil) return base({});
    return base({
      kind, heading: coil.axis, elevation: 0.35, speed: 0.25, tau: 1.4, pulse: 0.35, pulseRate: 1,
      // Advance per turn: its whole pitch (a fat coil grips the water as a screw grips wood; a
      // turn every twelve seconds or so at cruising speed, slower as it coasts). Slow and stately:
      // the owner found it turning too fast at 0.8 of the pitch and 0.35 of the speed (2026-12-08).
      spin: (coil.sense * Math.PI * 2) / Math.max(0.3, coil.pitch),
    });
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
    // A head with arms rows with them as it draws in (medusa); a bell only jets. A coral rows with
    // its branches, core first and nearly level, its branches trailing.
    if (body === 'coral') return base({ kind, heading: heading.normalize(), elevation: 0.15, speed: 0.55, tau: 1.8, pulse: 1.2, pulseRate: 1.4, flap: 0.25 });
    return base({ kind, heading: heading.normalize(), elevation: 0.85, speed: 0.7, tau: 1.6, pulse: 1.5, pulseRate: 1.7, flap: body === 'star' ? 0.22 : 0 });
  }
  if (kind === 'cilia') {
    return base({ kind, speed: 0.4, tau: 2.2, pulse: 0.3, spin: 0.22, beat: { rate: 1.1, waves: 2.2, sweep: 0.55 } });
  }
  if (kind === 'fin') {
    // Level in the sheet, across the way it faces (a sheet is stood up to face the camera).
    const n = thinnest(creature.body.geometry.getAttribute('position') as THREE.BufferAttribute);
    const heading = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), n);
    if (heading.lengthSq() < 1e-4) heading.set(1, 0, 0).sub(n.clone().multiplyScalar(n.x));
    return base({ kind, heading: heading.normalize(), speed: 0.5, tau: 2.0, pulse: 0.3, fin: n });
  }
  if (kind === 'rings') {
    // Head first (the contraction starts there), ball after ball down the chain: a whole cycle
    // from the first to the last, so that one ring is drawn in while the next lets go.
    const sk = creature.skeleton;
    let far = sk.source.clone(), most = 0;
    for (const b of sk.branches) for (const q of b) if (q.distanceTo(sk.source) > most) { most = q.distanceTo(sk.source); far = q; }
    const heading = sk.source.clone().sub(far);
    if (heading.lengthSq() < 1e-6) heading.set(1, 0, 0);
    return base({ kind, heading: heading.normalize(), elevation: 0.1, speed: 0.5, tau: 1.6, pulse: 1.4, pulseRate: 1.5, pulseLag: 1.0 });
  }
  if (kind === 'tadpole' || kind === 'flex') {
    // From its foot to the middle of the body: a tadpole goes head first, a flexing column foot first.
    const geo = creature.body.geometry;
    geo.computeBoundingBox();
    const centre = geo.boundingBox!.getCenter(new THREE.Vector3());
    const up = centre.sub(creature.anchor);
    if (up.lengthSq() < 1e-6) up.set(0, 1, 0);
    up.normalize();
    if (kind === 'tadpole') return base({ kind, heading: up, elevation: 0.2, speed: 0.65, tau: 1.8, pulse: 0.6 });
    return base({ kind, heading: up.negate(), elevation: 0.35, speed: 0.45, tau: 2.0, pulse: 0.6 });
  }
  if (kind === 'clap') {
    // Top first: from between its feet up to the top of the arch.
    let pts: THREE.Vector3[] = [];
    for (const b of creature.skeleton.branches) if (b.length > pts.length) pts = b;
    if (pts.length < 3) return base({});
    const feet = pts[0].clone().add(pts[pts.length - 1]).multiplyScalar(0.5);
    let top = pts[0], most = 0;
    for (const q of pts) if (q.distanceTo(feet) > most) { most = q.distanceTo(feet); top = q; }
    const heading = top.clone().sub(feet);
    if (heading.lengthSq() < 1e-6) return base({});
    heading.normalize();
    return base({ kind, heading, elevation: 0.6, speed: 0.5, tau: 1.8, pulse: 0.4, pulseRate: 1.4, clap: { origin: top.clone(), axis: heading.clone().negate(), length: most } });
  }
  return base({});
}

/** The direction a cloud of points is thinnest along (least principal axis): a sheet's normal. */
function thinnest(pos: THREE.BufferAttribute): THREE.Vector3 {
  const step = Math.max(1, Math.floor(pos.count / 4000));
  const c = new THREE.Vector3();
  let n = 0;
  for (let i = 0; i < pos.count; i += step, n++) c.set(c.x + pos.getX(i), c.y + pos.getY(i), c.z + pos.getZ(i));
  c.divideScalar(Math.max(1, n));
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  for (let i = 0; i < pos.count; i += step) {
    const x = pos.getX(i) - c.x, y = pos.getY(i) - c.y, z = pos.getZ(i) - c.z;
    xx += x * x; xy += x * y; xz += x * z; yy += y * y; yz += y * z; zz += z * z;
  }
  // Power iteration on (trace − M), whose largest eigenvector is M's smallest.
  const tr = xx + yy + zz;
  const d = new THREE.Vector3(0.3, 1, 0.2).normalize();
  for (let k = 0; k < 60; k++) {
    d.set(tr * d.x - (xx * d.x + xy * d.y + xz * d.z), tr * d.y - (xy * d.x + yy * d.y + yz * d.z), tr * d.z - (xz * d.x + yz * d.y + zz * d.z)).normalize();
  }
  return d;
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
