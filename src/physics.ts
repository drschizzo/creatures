import * as THREE from 'three';
import { waves, ribbonAt, WHIP_RANGE } from './waves';

/**
 * Physical motion of the coat, in two levels.
 *
 * **Guides.** About one element in eight is a guide: its deflection (how far its tip leans from
 * its rest pose, in element lengths) is a damped spring driven by the travelling water current,
 * the flow of the water over a creature that swims, and the drag of its own root moving through
 * the water as the body undulates. Guides are simulated at a fixed step (60 Hz) whatever the frame
 * rate, and the frame shows the state between the last two steps, so the motion is as even as
 * the display.
 *
 * **Everything else follows.** Every element takes the deflection of the guides around it
 * (fixed weights, set once), so neighbours move together by construction: a field, not
 * thousands of independent particles. The lean saturates softly at what the packing of the
 * coat leaves room for.
 *
 * **Contacts** are one sweep per frame over the neighbour pairs, whose result is carried from
 * frame to frame (a correction per element that builds up and is released slowly), instead of
 * many passes from scratch: the field already keeps neighbours apart, the sweep only catches
 * what is left. Elements are capsules following their drawn profile; they also clear the rigid
 * spheres (beads, coins) and stay above the body.
 *
 * Everything runs in the creature's own (unscaled) space, like the shaders. The renderer turns
 * and bends each element so that its tip lands on the position computed here.
 */

export interface PhysicsElement {
  /** Batch the element belongs to and its index there, to write its offset. */
  batch: number;
  index: number;
  root: THREE.Vector3;
  /** Root → rest tip vector (includes the static curl). */
  rest: THREE.Vector3;
  /** Surface normal at the root. */
  normal: THREE.Vector3;
  /**
   * Collision shape: a capsule along root → tip whose radius goes from `shaft` to `head`
   * between `headStart` and `headEnd` (fractions of the length). It follows the drawn profile:
   * a thin stalk with a ball, a stem flaring into a bell, a plain straw.
   */
  shaft: number;
  head: number;
  headStart: number;
  headEnd: number;
  /**
   * Placed and pruned like the others but not simulated: it stands still on the body (out of
   * sight deep in a fold, where simulating it is pure cost). Optional.
   */
  still?: boolean;
  /**
   * Choreography of the retired crest (rows opening and closing in a wave); no longer simulated.
   */
  swing?: THREE.Vector3;
  phase?: number;
  /** Multiplier of the random water current for this element (default 1). */
  current?: number;
}

/** Rigid element (bead, coin): a sphere carried by the body. */
export interface StaticSphere {
  /** Root on the body, which the wave field moves. */
  root: THREE.Vector3;
  /** Centre relative to the root. */
  offset: THREE.Vector3;
  radius: number;
}

export const physicsSettings = {
  /** Natural frequency of the elements, Hz. */
  stiffness: 0.46,
  /** Strength of the water current, in element lengths. */
  current: 0.45,
  /** Fraction of velocity kept per 1/120 s. */
  damping: 0.968,
  /** One element in about this many is a guide (set before the creature is generated). */
  guideEvery: 8,
  /**
   * How far the coat may lean, as a multiple of what its packing leaves room for (elements that
   * lean together close up by the cosine of their lean). The lean saturates softly towards it.
   */
  lean: 1,
  /** How much the elements trail behind their root as the body moves it through the water. */
  trail: 3.2,
  /**
   * How much each element also sways on its own, as a share of the current: small eddies that
   * neighbours don't share, slower and wider on the long elements. Without it the followers move
   * exactly as their guides do and the coat sways as one sheet.
   */
  individuality: 0.6,
  /**
   * Soft contacts: `skin` is the cushion of water between two elements, as a fraction of their
   * radii, in which they are already pushed apart gently (by `soft` of the way per frame).
   */
  skin: 0.25,
  soft: 0.25,
  /**
   * Fraction of a contact correction kept from one frame to the next (elements that were pushed
   * aside come back slowly once they have room; most corrections hold apart heads that overlap at
   * rest and must stay).
   */
  release: 0.997,
  /** sin² of the angle between two axes under which their contact is drawn towards the tips. */
  parallel: 0.005,
  /** Most contact sweeps per frame, and the overlap (world units) under which no more are made. */
  sweeps: 4,
  converged: 1.5e-3,
  /** Most a contact may move a tip in one frame, in element lengths (no pops). */
  maxStep: 0.03,
  /** Width (in s² + u²) over which a contact near the roots comes in, instead of switching on. */
  rootFade: 0.02,
  /**
   * Apparent flow of water over the coat, in creature space and in units of the cruising speed
   * (set by the locomotion): the elements trail behind a creature that travels.
   */
  flow: new THREE.Vector3(),
  /** How much the elements lean with that flow, in element lengths at cruising speed. */
  drag: 0.53,
  /**
   * Suppleness: an element bent by the water does not turn as one rod. The bend starts at the
   * root and runs out to the tip, so while the lean changes the middle goes ahead of the tip and
   * the element arcs. `whipLag` is how long the bend takes to run its length (seconds); the
   * shader's uWhip how much of it is drawn.
   */
  whipLag: 0.22,
  /** Fore-aft rocking of the elements as the gait wave passes under them, in element lengths. */
  gaitCoat: 0.12,
  /**
   * Spin of a creature that screws itself through the water (set by the locomotion): the water
   * sweeps round it, against the turn. xyz = axis (creature space, through uGaitCentre), w = rate
   * in units of the flow above per unit of distance from the axis.
   */
  spin: new THREE.Vector4(),
  /**
   * Ciliary beat (set by the locomotion): the coat rows the creature along, every element sweeping
   * back fast (power stroke) and coming forward slowly, low over the skin (recovery), in
   * metachronal waves that run forwards over the body. x = clock (radians), y = wave number along
   * the heading (uGaitAxis, radians per unit), z = sweep in element lengths (0 = off).
   */
  beat: new THREE.Vector4(),
};

/**
 * The visitor's hand in the water (set by main.ts from the pointer), in creature space.
 *
 * **Brush**: the pointer is a ray; the coat facing it parts around it, as around a finger, and is
 * combed the way the pointer moves. Only the coat: the body keeps its shape (the owner's wish). **Tap**: a ring of pressure spreads over the coat from the
 * point that was touched. Both are pushes on the guides, like the water current: the lean they
 * cause saturates like any other, and the contacts are solved as usual.
 */
export const touch = {
  active: false,
  origin: new THREE.Vector3(),
  dir: new THREE.Vector3(0, 0, -1),
  /** Velocity of the pointer across the creature, in creature sizes per second. */
  velocity: new THREE.Vector3(),
  /** Radius of the brush, as a fraction of the creature's size. */
  radius: 0.16,
  /** Pushes at the centre of the brush and at full combing speed, in element lengths. */
  part: 1.6,
  comb: 1.6,
  /**
   * How much further than its usual limit the coat may lean under the hand (a multiple of the
   * limit, added at the centre of the brush): what leans there leans together, the same way.
   */
  give: 4,
  tapAt: new THREE.Vector3(),
  /** Seconds since the tap (the ring is spent after TAP_LIFE). */
  tapAge: Infinity,
  tap: 1.6,
};
const TAP_LIFE = 1.6;

// CPU mirror of the GLSL wave field in flesh.ts: roots must move exactly like the rendered body.
// The field is a sum of sines of (a point's own phase − a rate × time): with the sine and cosine
// of each point's phases kept, a frame costs a few products per point and no trigonometry.
/** Direction, spatial frequency and phase offset of the six ambient waves (two per axis), and their rates. */
const WAVES = [
  [0.9, 0.35, 0.2, 0.55, 0], [-0.2, 0.8, 0.55, 1.3, 1.7],
  [0.25, 0.9, -0.3, 0.5, 2.1], [0.7, -0.2, 0.6, 1.2, 0.3],
  [-0.4, 0.25, 0.9, 0.6, 4.2], [0.5, 0.6, -0.45, 1.4, 2.9],
];
/** Weight of the second wave of each axis. */
const SECOND = 0.3;
const RATES = [1.1, 1.7, 0.9, 1.55, 1.0, 1.85];
/**
 * Floats kept per point: sin and cos of the six phases, flex, gait envelope, sin and cos of the
 * gait phase, slope of the envelope along the spine, offsets from the spine along side and up.
 */
const CARRY = 19;
const SIN13 = Math.sin(1.3), COS13 = Math.cos(1.3);

class WaveTable {
  private readonly data: Float32Array;
  private readonly sig = new Float64Array(27).fill(NaN);
  private readonly rot = new Float64Array(12);

  /** @param points xyz of the points at rest (creature space) */
  constructor(private readonly points: Float32Array, private readonly count: number) {
    this.data = new Float32Array(count * CARRY);
  }

  /** Rebuilds the per-point terms when the creature's wave set-up changed (it rarely does). */
  private refresh() {
    const a = waves.uAnchor.value, w = waves.uGaitWave.value, env = waves.uGaitEnv.value;
    const C = waves.uGaitCentre.value, S = waves.uGaitSide.value, U = waves.uGaitUp.value, A = waves.uGaitAxis.value;
    const fin = waves.uGaitFin.value, finOn = fin.w > 0;
    const now = [a.x, a.y, a.z, waves.uReach.value, waves.uSize.value, w.x, w.y, w.z, env.x, env.y, env.z, env.w,
      C.x, C.y, C.z, S.x, S.y, S.z, U.x, U.y, U.z, A.x, A.y, A.z, fin.x, fin.y, fin.z];
    if (now.every((v, i) => v === this.sig[i])) return;
    this.sig.set(now);
    const { points, data } = this;
    const k = (Math.PI * 2) / waves.uSize.value;
    for (let i = 0; i < this.count; i++) {
      const px = points[i * 3], py = points[i * 3 + 1], pz = points[i * 3 + 2], o = i * CARRY;
      for (let m = 0; m < 6; m++) {
        const W = WAVES[m];
        const ph = (px * W[0] + py * W[1] + pz * W[2]) * k * W[3] + W[4];
        data[o + m * 2] = Math.sin(ph);
        data[o + m * 2 + 1] = Math.cos(ph);
      }
      const rx = px - a.x, ry = py - a.y, rz = pz - a.z;
      const d = Math.min(1, Math.sqrt(rx * rx + ry * ry + rz * rz) / waves.uReach.value);
      const flex = d * d * (3 - 2 * d) * 0.7 + d * 0.3;
      // Envelope of a swimmer (gaitEnvelope in waves.ts).
      const qx = px - C.x, qy = py - C.y, qz = pz - C.z;
      const u = 0.5 - 0.5 * (qx * env.x + qy * env.y + qz * env.z);
      const uc = Math.min(1, Math.max(0, u));
      const tail = 0.2 + uc * (-0.3 + 1.1 * uc);
      const dTail = u > 0 && u < 1 ? (-0.3 + 2.2 * uc) * (-0.5 * (env.x * A.x + env.y * A.y + env.z * A.z)) : 0;
      const th = rx * w.x + ry * w.y + rz * w.z;
      data[o + 12] = flex;
      // (A fin: the square of the distance from the midline, gaitField in waves.ts.)
      const across = qx * fin.x + qy * fin.y + qz * fin.z;
      data[o + 13] = finOn ? Math.min(across * across, 1.5) : tail + (flex - tail) * env.w;
      data[o + 14] = Math.sin(th);
      data[o + 15] = Math.cos(th);
      data[o + 16] = finOn ? 0 : dTail * (1 - env.w);
      data[o + 17] = qx * S.x + qy * S.y + qz * S.z;
      data[o + 18] = qx * U.x + qy * U.y + qz * U.z;
    }
  }

  /**
   * Where the body's waves and gait carry the points now: out = point + displacement (+ offset).
   * @param tilt per point, what the gait turns surface normals by (amplitudes along side / up /
   *   heading, see compose) and the cosine of its phase (4 floats); optional
   */
  carry(out: Float32Array, offset: Float32Array | null, tilt: Float32Array | null) {
    this.refresh();
    const { points, data, rot } = this;
    const t = waves.uTime.value * waves.uWaveSpeed.value;
    for (let m = 0; m < 6; m++) {
      rot[m * 2] = Math.cos(RATES[m] * t);
      rot[m * 2 + 1] = Math.sin(RATES[m] * t);
    }
    const scale = waves.uSize.value * 0.022;
    const amp = waves.uWaveAmp.value * waves.uWaveCalm.value * scale;
    const kb = waves.uGaitBend.value.x, on = waves.uGaitBend.value.y;
    const ga = waves.uGaitAmp.value, A = waves.uGaitAxis.value, S = waves.uGaitSide.value, U = waves.uGaitUp.value;
    const cp = Math.cos(waves.uGaitPhase.value), sp = Math.sin(waves.uGaitPhase.value);
    for (let i = 0; i < this.count; i++) {
      const o = i * CARRY, p = i * 3;
      // sin( phase − rate·t ) for the six waves.
      const s0 = data[o] * rot[0] - data[o + 1] * rot[1], s1 = data[o + 2] * rot[2] - data[o + 3] * rot[3];
      const s2 = data[o + 4] * rot[4] - data[o + 5] * rot[5], s3 = data[o + 6] * rot[6] - data[o + 7] * rot[7];
      const s4 = data[o + 8] * rot[8] - data[o + 9] * rot[9], s5 = data[o + 10] * rot[10] - data[o + 11] * rot[11];
      const f = amp * data[o + 12];
      // Gait: one coherent wave running from head to tail (see flesh.ts).
      const g = data[o + 13] * scale;
      const sn = data[o + 14] * cp + data[o + 15] * sp, cs = data[o + 15] * cp - data[o + 14] * sp;
      const sn2 = sn * COS13 + cs * SIN13, cs2 = cs * COS13 - sn * SIN13;
      const g1 = sn * ga.x * g, g2 = sn2 * ga.y * g;
      // The spine bends: the cross-sections turn with its slope (gaitField).
      const dg = data[o + 16] * scale, oS = data[o + 17], oU = data[o + 18];
      const slopeS = ga.x * (g * kb * cs + dg * sn), slopeU = ga.y * (g * kb * cs2 + dg * sn2);
      const g3 = cs * ga.z * g - (oS * slopeS + oU * slopeU) * on;
      let x = points[p] + S.x * g1 + U.x * g2 + A.x * g3 + (s0 + SECOND * s1) * f;
      let y = points[p + 1] + S.y * g1 + U.y * g2 + A.y * g3 + (s2 + SECOND * s3) * f;
      let z = points[p + 2] + S.z * g1 + U.z * g2 + A.z * g3 + (s4 + SECOND * s5) * f;
      if (offset) {
        x += offset[p]; y += offset[p + 1]; z += offset[p + 2];
      }
      out[p] = x; out[p + 1] = y; out[p + 2] = z;
      if (tilt) {
        tilt[i * 4] = g * ga.x * cs;
        tilt[i * 4 + 1] = g * ga.y * cs2;
        tilt[i * 4 + 2] = g * (ga.z * sn - kb * on * (oS * ga.x * sn + oU * ga.y * sn2));
        tilt[i * 4 + 3] = cs;
      }
    }
  }
}

const FOLD = { x: 0, z: 0, turn: 0, scale: 1 };
const MAX_NB = 12;
/** Guides an element follows. */
const FOLLOW = 3;
/** Fixed step of the guides' simulation, seconds. */
const STEP = 1 / 60;
const MAX_STATIC = 8;

/** CSR neighbour lists from a candidate function, nearest first. */
function csr(n: number, gather: (i: number, out: { j: number; d: number }[]) => void, max: number) {
  const start = new Uint32Array(n + 1);
  const list: number[] = [];
  const cand: { j: number; d: number }[] = [];
  for (let i = 0; i < n; i++) {
    start[i] = list.length;
    cand.length = 0;
    gather(i, cand);
    cand.sort((a, b) => a.d - b.d);
    for (let k = 0; k < Math.min(max, cand.length); k++) list.push(cand[k].j);
  }
  start[n] = list.length;
  return { start, list: Uint32Array.from(list) };
}

function spatialHash(n: number, cell: number, pos: (i: number, out: number[]) => void) {
  const grid = new Map<string, number[]>();
  const p = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    pos(i, p);
    const k = `${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)},${Math.floor(p[2] / cell)}`;
    const l = grid.get(k);
    if (l) l.push(i);
    else grid.set(k, [i]);
  }
  return (x: number, y: number, z: number, visit: (j: number) => void) => {
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          const l = grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (l) for (const j of l) visit(j);
        }
  };
}

/** Key of a cell of a spatial hash (integer coordinates within ±32768). */
const cellKey = (x: number, y: number, z: number) => ((x + 32768) * 65536 + (y + 32768)) * 65536 + (z + 32768);

export class CoatPhysics {
  readonly count: number;
  /** Number of guides (the simulated elements); the others follow them. */
  readonly guides: number;
  private readonly root: Float32Array;
  private readonly rest: Float32Array;
  private readonly normal: Float32Array;
  private readonly len: Float32Array;
  private readonly shaft: Float32Array;
  private readonly head: Float32Array;
  private readonly h0: Float32Array;
  private readonly h1: Float32Array;
  /**
   * Where the head of an element begins (fraction of its length), 0 for elements of even girth.
   * Two elements with heads are also tested head against head: where their axes pass closest
   * (down by the thin stalks, if the roots are close) is not where they touch.
   */
  private readonly headAt: Float32Array;
  /** Tips, and roots as the body carries them (creature space). */
  private readonly tip: Float32Array;
  private readonly anchorNow: Float32Array;
  /** Root → tip as the field of the guides gives it, before contacts. */
  private readonly base: Float32Array;
  /** What the contacts add to it; carried from frame to frame, released slowly. */
  private readonly corr: Float32Array;
  /** Surface normal at each root as the gait tilts it (the floor the element stays above). */
  private readonly floor: Float32Array;
  /** How far each tip is from its (tilted) rest position: by the field alone, and contacts included. */
  private readonly lean: Float32Array;
  private readonly disp: Float32Array;
  /**
   * The guides' deflection as it was about `whipLag` ago (a low-pass of gNow), and what each
   * element takes of the difference: the bend running along it. From the guides' field alone
   * (not the elements' own eddies or contacts), so that neighbours arc alike and stay clear.
   */
  private readonly gLag: Float32Array;
  private readonly whip: Float32Array;
  /** Seconds of the last step (for the low-pass). */
  private lastDt = 0;
  /** Lean each element saturates towards, and its own response to the field. */
  private readonly lim: Float32Array;
  private readonly gain: Float32Array;
  private readonly hit: Uint8Array;
  /** The element's own sway: three phases, two rates, and its width (see `individuality`). */
  private readonly own: Float32Array;
  /** Guides each element follows and their weights (FOLLOW per element). */
  private readonly follow: Uint32Array;
  private readonly followW: Float32Array;
  // Guides: element index, deflection (element lengths) at the last two steps and its velocity,
  // deflection shown this frame, where the body carried the root last frame and the root's
  // velocity, multiplier of the current.
  private readonly gElem: Uint32Array;
  private readonly gE: Float32Array;
  private readonly gEPrev: Float32Array;
  private readonly gV: Float32Array;
  private readonly gNow: Float32Array;
  private readonly gPrev: Float32Array;
  private readonly gVel: Float32Array;
  private readonly gCur: Float32Array;
  /** How much each guide is under the visitor's hand (0..1, see `touch.give`). */
  private readonly gTouch: Float32Array;
  /** The body's waves at the roots, and what the gait tilts each element by (4 floats, see WaveTable). */
  private readonly carried: WaveTable;
  private readonly tilt: Float32Array;
  private readonly nbStart: Uint32Array;
  private readonly nbList: Uint32Array;
  /** Clearance of each neighbour pair at rest; a pair can only touch once the tips moved that much. */
  private readonly nbGap: Float32Array;
  // Static spheres (only those near a flexible element are kept), carried by the guides' wave too.
  private readonly sCount: number;
  private readonly sRoot: Float32Array;
  private readonly sOffset: Float32Array;
  private readonly sRad: Float32Array;
  private readonly sNow: Float32Array;
  private readonly sCarried: WaveTable;
  private readonly snStart: Uint32Array;
  private readonly snList: Uint32Array;
  private readonly targets: { attr: THREE.InstancedBufferAttribute; index: number }[];
  /** Seconds simulated since the creature was made (relax not counted). */
  private age = 0;
  /** Time owed to the fixed-step simulation of the guides. */
  private owed = 0;
  private started = false;
  private restRad = 0;
  /** The pair behind the last value read from maxPenetration (debugging). */
  worst: unknown = null;
  /** Deepest overlap in the band next to the roots where contacts only fade in (set by maxPenetration). */
  maxRootPenetration = 0;

  /**
   * @param elements flexible elements
   * @param offsets one dynamic attribute per batch (vec3 tip offset per instance)
   * @param statics rigid elements the flexible ones must not go through
   */
  constructor(elements: PhysicsElement[], offsets: THREE.InstancedBufferAttribute[], statics: StaticSphere[] = []) {
    const n = elements.length;
    this.count = n;
    this.root = new Float32Array(n * 3);
    this.rest = new Float32Array(n * 3);
    this.normal = new Float32Array(n * 3);
    this.len = new Float32Array(n);
    this.shaft = new Float32Array(n);
    this.head = new Float32Array(n);
    this.h0 = new Float32Array(n);
    this.h1 = new Float32Array(n);
    this.headAt = new Float32Array(n);
    this.tip = new Float32Array(n * 3);
    this.anchorNow = new Float32Array(n * 3);
    this.base = new Float32Array(n * 3);
    this.corr = new Float32Array(n * 3);
    this.floor = new Float32Array(n * 3);
    this.disp = new Float32Array(n);
    this.whip = new Float32Array(n * 3);
    this.lean = new Float32Array(n);
    this.lim = new Float32Array(n);
    this.gain = new Float32Array(n);
    this.hit = new Uint8Array(n);
    this.targets = elements.map((e) => ({ attr: offsets[e.batch], index: e.index }));
    let maxLen = 0, maxRad = 0;
    elements.forEach((e, i) => {
      this.root.set([e.root.x, e.root.y, e.root.z], i * 3);
      this.rest.set([e.rest.x, e.rest.y, e.rest.z], i * 3);
      this.normal.set([e.normal.x, e.normal.y, e.normal.z], i * 3);
      this.anchorNow.set([e.root.x, e.root.y, e.root.z], i * 3);
      this.base.set([e.rest.x, e.rest.y, e.rest.z], i * 3);
      this.len[i] = e.rest.length();
      this.shaft[i] = e.shaft;
      this.head[i] = e.head;
      this.h0[i] = e.headStart;
      this.h1[i] = Math.max(e.headEnd, e.headStart + 1e-3);
      this.headAt[i] = e.head > 1.2 * e.shaft ? Math.min(0.9, (e.headStart + this.h1[i]) / 2) : 0;
      this.tip.set([e.root.x + e.rest.x, e.root.y + e.rest.y, e.root.z + e.rest.z], i * 3);
      maxLen = Math.max(maxLen, this.len[i]);
      maxRad = Math.max(maxRad, e.head, e.shaft);
    });

    // Flexible ↔ flexible: capsules that can reach each other.
    const mid = (i: number, out: number[]) => {
      out[0] = this.root[i * 3] + this.rest[i * 3] * 0.5;
      out[1] = this.root[i * 3 + 1] + this.rest[i * 3 + 1] * 0.5;
      out[2] = this.root[i * 3 + 2] + this.rest[i * 3 + 2] * 0.5;
    };
    const cell = Math.max(1e-3, maxLen + 2 * maxRad);
    const query = spatialHash(n, cell, mid);
    const a = [0, 0, 0], b = [0, 0, 0];
    const nb = csr(n, (i, out) => {
      mid(i, a);
      query(a[0], a[1], a[2], (j) => {
        if (j <= i) return;
        mid(j, b);
        const d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        const reach = (this.len[i] + this.len[j]) * 0.5 + Math.max(this.shaft[i], this.head[i]) + Math.max(this.shaft[j], this.head[j]);
        if (d < reach) out.push({ j, d });
      });
    }, MAX_NB);
    this.nbStart = nb.start;
    this.nbList = nb.list;
    this.nbGap = new Float32Array(nb.list.length);
    // Per element: distance to the nearest root, and how far the pack can lean before neighbours
    // touch (two parallel elements d apart that lean towards each other by θ are d·cos θ apart).
    const spacing = new Float32Array(n).fill(Infinity);
    // (The three tightest neighbours of each element decide: those are the ones it would press on.)
    const tight = new Float32Array(n * 3).fill(0.7);
    const note = (i: number, angle: number) => {
      const o = i * 3;
      if (angle < tight[o]) (tight[o + 2] = tight[o + 1]), (tight[o + 1] = tight[o]), (tight[o] = angle);
      else if (angle < tight[o + 1]) (tight[o + 2] = tight[o + 1]), (tight[o + 1] = angle);
      else if (angle < tight[o + 2]) tight[o + 2] = angle;
    };
    for (let i = 0; i < n; i++)
      for (let q = nb.start[i]; q < nb.start[i + 1]; q++) {
        const j = nb.list[q];
        const gap = (this.nbGap[q] = this.restGap(i, j));
        const rad = this.restRad;
        const r = Math.hypot(this.root[i * 3] - this.root[j * 3], this.root[i * 3 + 1] - this.root[j * 3 + 1], this.root[i * 3 + 2] - this.root[j * 3 + 2]);
        if (r > 1e-6) {
          spacing[i] = Math.min(spacing[i], r);
          spacing[j] = Math.min(spacing[j], r);
        }
        if (gap < rad) {
          const angle = Math.acos(Math.min(1, rad / (rad + Math.max(gap, 0))));
          note(i, angle);
          note(j, angle);
        }
      }
    const slack = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      if (!(spacing[i] < Infinity)) spacing[i] = Math.max(maxLen, 1e-3);
      slack[i] = (tight[i * 3] + tight[i * 3 + 1] + tight[i * 3 + 2]) / 3;
    }

    // Guides: a subset spread evenly over the coat (dart throwing in a random order, each guide
    // keeping the others a few spacings away).
    const every = Math.max(1, physicsSettings.guideEvery);
    const rho = new Float32Array(n);
    const sorted = Array.from(spacing).sort((x, y) => x - y);
    const gCell = Math.max(1e-3, 0.9 * Math.sqrt(every) * (sorted[n >> 1] ?? 1) * 1.5);
    const grid = new Map<number, number[]>();
    const order = new Uint32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    let seed = 0x2545f491;
    for (let i = n - 1; i > 0; i--) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const j = seed % (i + 1);
      const t = order[i]; order[i] = order[j]; order[j] = t;
    }
    const gElem: number[] = [];
    const guideOf = new Int32Array(n).fill(-1);
    const { root, normal } = this;
    /** Calls visit(guide, squared distance) for the guides within r of a point. */
    const near = (px: number, py: number, pz: number, r: number, visit: (g: number, d2: number) => void) => {
      const span = Math.ceil(r / gCell);
      const cx = Math.floor(px / gCell), cy = Math.floor(py / gCell), cz = Math.floor(pz / gCell);
      for (let x = cx - span; x <= cx + span; x++)
        for (let y = cy - span; y <= cy + span; y++)
          for (let z = cz - span; z <= cz + span; z++) {
            const l = grid.get(cellKey(x, y, z));
            if (!l) continue;
            for (let k = 0; k < l.length; k++) {
              const o = gElem[l[k]] * 3;
              const dx = root[o] - px, dy = root[o + 1] - py, dz = root[o + 2] - pz;
              const d2 = dx * dx + dy * dy + dz * dz;
              if (d2 < r * r) visit(l[k], d2);
            }
          }
    };
    for (let k = 0; k < n; k++) {
      const i = order[k], o = i * 3;
      rho[i] = Math.min(0.9 * Math.sqrt(every) * spacing[i], gCell * 3);
      let taken = every <= 1 || n <= 48 ? false : undefined;
      if (taken === undefined) {
        taken = false;
        // (A guide across a thin wall or on the facing side of a fold does not count.)
        near(root[o], root[o + 1], root[o + 2], rho[i], (g) => {
          const p = gElem[g] * 3;
          if (normal[o] * normal[p] + normal[o + 1] * normal[p + 1] + normal[o + 2] * normal[p + 2] > 0.2) taken = true;
        });
      }
      if (taken) continue;
      guideOf[i] = gElem.length;
      const key = cellKey(Math.floor(root[o] / gCell), Math.floor(root[o + 1] / gCell), Math.floor(root[o + 2] / gCell));
      const l = grid.get(key);
      if (l) l.push(gElem.length);
      else grid.set(key, [gElem.length]);
      gElem.push(i);
    }
    const G = (this.guides = gElem.length);
    this.gElem = Uint32Array.from(gElem);
    this.gE = new Float32Array(G * 3);
    this.gEPrev = new Float32Array(G * 3);
    this.gV = new Float32Array(G * 3);
    this.gNow = new Float32Array(G * 3);
    this.gLag = new Float32Array(G * 3);
    this.gPrev = new Float32Array(G * 3);
    this.gVel = new Float32Array(G * 3);
    this.carried = new WaveTable(this.root, n);
    this.tilt = new Float32Array(n * 4);
    this.gCur = new Float32Array(G);
    this.gTouch = new Float32Array(G);
    for (let g = 0; g < G; g++) this.gCur[g] = elements[gElem[g]].current ?? 1;

    // Each element follows the nearest guides standing the same way up, by inverse distance.
    const cand: { g: number; d2: number; same: boolean }[] = [];
    const assign = (px: number, py: number, pz: number, nx: number, ny: number, nz: number, r: number, idx: Uint32Array, w: Float32Array, at: number) => {
      cand.length = 0;
      for (let grow = 1; grow <= 4 && cand.length < FOLLOW; grow *= 2) {
        cand.length = 0;
        near(px, py, pz, r * grow, (g, d2) => {
          const p = gElem[g] * 3;
          cand.push({ g, d2, same: nx * normal[p] + ny * normal[p + 1] + nz * normal[p + 2] > 0.2 });
        });
      }
      if (!cand.length) {
        // Far from every guide (an element on its own): the nearest one, wherever it is.
        let best = 0, bd = Infinity;
        for (let g = 0; g < G; g++) {
          const p = gElem[g] * 3;
          const d2 = (root[p] - px) ** 2 + (root[p + 1] - py) ** 2 + (root[p + 2] - pz) ** 2;
          if (d2 < bd) (bd = d2), (best = g);
        }
        cand.push({ g: best, d2: bd, same: true });
      }
      if (cand.some((c) => c.same)) for (let k = cand.length - 1; k >= 0; k--) if (!cand[k].same) cand.splice(k, 1);
      cand.sort((x, y) => x.d2 - y.d2);
      const soft = (0.35 * r) ** 2 + 1e-12;
      let sum = 0;
      for (let k = 0; k < FOLLOW; k++) {
        const c = cand[Math.min(k, cand.length - 1)];
        idx[at + k] = c.g;
        w[at + k] = k < cand.length ? 1 / (c.d2 + soft) : 0;
        sum += w[at + k];
      }
      for (let k = 0; k < FOLLOW; k++) w[at + k] /= sum;
    };
    this.follow = new Uint32Array(n * FOLLOW);
    this.followW = new Float32Array(n * FOLLOW);
    for (let i = 0; i < n; i++) {
      const o = i * 3, at = i * FOLLOW;
      if (guideOf[i] >= 0) {
        this.follow.fill(guideOf[i], at, at + FOLLOW);
        this.followW[at] = 1;
      } else assign(root[o], root[o + 1], root[o + 2], normal[o], normal[o + 1], normal[o + 2], rho[i] * 1.6, this.follow, this.followW, at);
    }
    // Room to lean: that of the pack around each guide, spread like the motion itself.
    const gSlack = new Float32Array(G), gSlackN = new Float32Array(G);
    for (let i = 0; i < n; i++) {
      const g = this.follow[i * FOLLOW];
      gSlack[g] += slack[i];
      gSlackN[g]++;
    }
    this.own = new Float32Array(n * 6);
    {
      let mean = 0;
      for (let i = 0; i < n; i++) mean += this.len[i] / Math.max(1, n);
      let r = 0x2545f491;
      const next = () => ((r = (Math.imul(r, 1664525) + 1013904223) >>> 0) / 4294967296);
      const kk = (Math.PI * 2) / waves.uSize.value;
      for (let i = 0; i < n; i++) {
        const o = i * 6, q = i * 3;
        const rel = Math.min(2.5, Math.max(0.4, this.len[i] / (mean || 1)));
        // Eddies a few elements across, and each element a little off its neighbours in them.
        const px = this.root[q] * kk * 6.1, py = this.root[q + 1] * kk * 5.3, pz = this.root[q + 2] * kk * 6.7;
        this.own[o] = px + 0.6 * pz + next() * 3.2;
        this.own[o + 1] = py + 0.5 * px + next() * 3.2;
        this.own[o + 2] = pz + 0.7 * py + next() * 3.2;
        // Long elements swing slower and further.
        this.own[o + 3] = (1.5 + 1.3 * next()) / Math.sqrt(rel);
        this.own[o + 4] = (2.3 + 1.6 * next()) / Math.sqrt(rel);
        this.own[o + 5] = Math.pow(rel, 1.2) * (0.6 + 0.8 * next()) * (elements[i].current ?? 1);
      }
    }
    let rnd = 0x9e3779b9;
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let k = 0; k < FOLLOW; k++) {
        const g = this.follow[i * FOLLOW + k];
        s += (this.followW[i * FOLLOW + k] * gSlack[g]) / Math.max(1, gSlackN[g]);
      }
      this.lim[i] = Math.min(0.5, 0.14 + 0.6 * s);
      rnd = (Math.imul(rnd, 1664525) + 1013904223) >>> 0;
      this.gain[i] = guideOf[i] >= 0 ? 1 : 1 + (rnd / 4294967296 - 0.5) * 0.08;
    }

    // Flexible ↔ static: spheres around the upper part of each element (the root region is
    // placed without overlap by construction and cannot move anyway).
    let maxS = 0;
    for (const s of statics) maxS = Math.max(maxS, s.radius);
    const sCell = Math.max(1e-3, maxLen * 0.5 + maxRad + maxS);
    const sPos = (k: number, out: number[]) => {
      const s = statics[k];
      out[0] = s.root.x + s.offset.x;
      out[1] = s.root.y + s.offset.y;
      out[2] = s.root.z + s.offset.z;
    };
    const sQuery = spatialHash(statics.length, sCell, sPos);
    const used = new Map<number, number>();
    const raw = csr(n, (i, out) => {
      // Point at 70% of the length: the part that swings.
      const o = i * 3;
      const px = this.root[o] + this.rest[o] * 0.7, py = this.root[o + 1] + this.rest[o + 1] * 0.7, pz = this.root[o + 2] + this.rest[o + 2] * 0.7;
      sQuery(px, py, pz, (k) => {
        sPos(k, b);
        const d = Math.hypot(px - b[0], py - b[1], pz - b[2]);
        if (d < this.len[i] * 0.5 + Math.max(this.shaft[i], this.head[i]) + statics[k].radius) out.push({ j: k, d });
      });
    }, MAX_STATIC);
    // Compact: keep only the statics actually referenced.
    const remapped = new Uint32Array(raw.list.length);
    raw.list.forEach((k, q) => {
      let r = used.get(k);
      if (r === undefined) {
        r = used.size;
        used.set(k, r);
      }
      remapped[q] = r;
    });
    this.sCount = used.size;
    this.sRoot = new Float32Array(this.sCount * 3);
    this.sOffset = new Float32Array(this.sCount * 3);
    this.sRad = new Float32Array(this.sCount);
    this.sNow = new Float32Array(this.sCount * 3);
    for (const [k, r] of used) {
      const s = statics[k];
      this.sRoot.set([s.root.x, s.root.y, s.root.z], r * 3);
      this.sOffset.set([s.offset.x, s.offset.y, s.offset.z], r * 3);
      this.sRad[r] = s.radius;
      this.sNow.set([s.root.x + s.offset.x, s.root.y + s.offset.y, s.root.z + s.offset.z], r * 3);
    }
    this.snStart = raw.start;
    this.snList = remapped;
    this.sCarried = new WaveTable(this.sRoot, this.sCount);
  }

  /** Settles the coat at rest before the first frame: what overlaps is parted, nothing is animated. */
  relax(seconds: number) {
    if (this.count === 0) return;
    const sweeps = Math.round(seconds * 40);
    this.fields(0);
    for (let s = 0; s < sweeps; s++) {
      this.compose(1, 1);
      if (this.contacts(false) < 5e-4 && s >= 2) break;
    }
    this.gLag.set(this.gNow);
    this.whip.fill(0);
    this.lastDt = 0;
    this.writeOffsets();
  }

  step(dt: number) {
    if (this.count === 0) return;
    this.age += dt;
    this.lastDt = Math.min(dt, 0.1);
    this.fields(dt);
    // The guides advance by whole steps of fixed length; the frame shows the state in between.
    this.owed += Math.min(dt, 0.1);
    for (let k = 0; k < 4 && this.owed >= STEP; k++) {
      this.simulate();
      this.owed -= STEP;
    }
    if (this.owed >= STEP) this.owed = 0;
    this.compose(this.owed / STEP, physicsSettings.release);
    // One sweep is enough for a coat whose elements have room; where they press on each other
    // (heads that overlap at rest and are held apart) a few more, for as long as they get
    // somewhere. Large coats get fewer: theirs are thin elements with little to part.
    const most = this.count > 3000 ? Math.min(2, physicsSettings.sweeps) : physicsSettings.sweeps;
    let left = this.contacts(true);
    for (let k = 1; k < most && left > physicsSettings.converged; k++) {
      const now = this.contacts(true);
      const stuck = now > 0.9 * left;
      left = now;
      if (stuck) break;
    }
    this.writeOffsets();
  }

  /** Deepest overlap between elements as they stand now, in creature units (all pairs: for debugging). */
  get maxPenetration(): number {
    const n = this.count;
    const { tip, anchorNow, sNow, sRad } = this;
    const rootFade = physicsSettings.rootFade;
    let worst = 0, worstRoot = 0;
    this.worst = null;
    for (let i = 0; i < n; i++) {
      const oi = i * 3;
      for (let q = this.nbStart[i]; q < this.nbStart[i + 1]; q++) {
        const j = this.nbList[q];
        const pen = this.deepest(i, j, 0);
        const s = this.cs, u = this.cu;
        const w = s * s + u * u;
        if (w < 0.04 || pen <= 0) continue;
        let fade = rootFade > 0 ? (w - 0.04) / rootFade : 1;
        fade = fade > 1 ? 1 : fade * fade * (3 - 2 * fade);
        if (pen * fade > worst) {
          worst = pen * fade;
          this.worst = { i, j, s, u, kind: 'cap' };
        }
        if (pen > worstRoot) worstRoot = pen;
      }
      const ax = anchorNow[oi], ay = anchorNow[oi + 1], az = anchorNow[oi + 2];
      const d1x = tip[oi] - ax, d1y = tip[oi + 1] - ay, d1z = tip[oi + 2] - az;
      const A = d1x * d1x + d1y * d1y + d1z * d1z;
      for (let q = this.snStart[i]; q < this.snStart[i + 1]; q++) {
        const r = this.snList[q] * 3;
        const cx = sNow[r] - ax, cy = sNow[r + 1] - ay, cz = sNow[r + 2] - az;
        const s = Math.min(1, Math.max(0, (cx * d1x + cy * d1y + cz * d1z) / A));
        if (s < 0.2) continue;
        const pen = this.radiusAt(i, s) + sRad[r / 3] - Math.hypot(d1x * s - cx, d1y * s - cy, d1z * s - cz);
        if (pen <= 0) continue;
        let fade = rootFade > 0 ? (s - 0.2) / (rootFade * 2) : 1;
        fade = fade > 1 ? 1 : fade * fade * (3 - 2 * fade);
        if (pen * fade > worst) {
          worst = pen * fade;
          this.worst = { i, sphere: r / 3, s, kind: 'sphere' };
        }
        if (pen > worstRoot) worstRoot = pen;
      }
    }
    this.maxRootPenetration = worstRoot;
    return worst;
  }

  /** Least room between two capsules at rest (negative if they may overlap). */
  private restGap(i: number, j: number): number {
    const { root, rest } = this;
    const oi = i * 3, oj = j * 3;
    const d1x = rest[oi], d1y = rest[oi + 1], d1z = rest[oi + 2];
    const d2x = rest[oj], d2y = rest[oj + 1], d2z = rest[oj + 2];
    const rx = root[oi] - root[oj], ry = root[oi + 1] - root[oj + 1], rz = root[oi + 2] - root[oj + 2];
    const A = d1x * d1x + d1y * d1y + d1z * d1z, E = d2x * d2x + d2y * d2y + d2z * d2z;
    const F = d2x * rx + d2y * ry + d2z * rz, C = d1x * rx + d1y * ry + d1z * rz, B = d1x * d2x + d1y * d2y + d1z * d2z;
    const den = A * E - B * B;
    let s = den > 1e-9 * A * E ? Math.min(1, Math.max(0, (B * F - C * E) / den)) : 1;
    let u = (B * s + F) / E;
    if (u < 0) (u = 0), (s = Math.min(1, Math.max(0, -C / A)));
    else if (u > 1) (u = 1), (s = Math.min(1, Math.max(0, (B - C) / A)));
    const dx = rx + d1x * s - d2x * u, dy = ry + d1y * s - d2y * u, dz = rz + d1z * s - d2z * u;
    // With the widest radius of each, wherever along them the axes are closest: the head of a club
    // is not where its thin stalk passes nearest to a neighbour, and it is the head that will touch.
    this.restRad = Math.max(this.shaft[i], this.head[i]) + Math.max(this.shaft[j], this.head[j]);
    return Math.hypot(dx, dy, dz) - this.restRad;
  }

  /**
   * Closest points of the axes of capsules at offsets oi and oj in their current pose (Ericson,
   * Real-Time Collision Detection 5.1.9), looking only above fractions ki and kj of their lengths.
   * Returns the squared distance; leaves the fractions in cs / cu and the vector from i to j in cn*.
   * @param bias sin² of the angle under which nearly parallel axes take their contact at the tips
   */
  private cs = 0;
  private cu = 0;
  private cnx = 0;
  private cny = 0;
  private cnz = 0;
  /**
   * How far the bend running along element i (whip, drawn by the shader: uWhip in waves.ts) moves
   * the point at fraction g of its length off the straight axis, per unit of whip.
   */
  private bow(i: number, g: number): number {
    return 4 * g * (1 - g) * this.len[i] * this.whipK;
  }
  /** uWhip, read once per frame (compose). */
  private whipK = 0;
  private closest(oi: number, oj: number, ki: number, kj: number, bias: number): number {
    const { tip, anchorNow } = this;
    const li = 1 - ki, lj = 1 - kj;
    const d1x = (tip[oi] - anchorNow[oi]) * li, d1y = (tip[oi + 1] - anchorNow[oi + 1]) * li, d1z = (tip[oi + 2] - anchorNow[oi + 2]) * li;
    const d2x = (tip[oj] - anchorNow[oj]) * lj, d2y = (tip[oj + 1] - anchorNow[oj + 1]) * lj, d2z = (tip[oj + 2] - anchorNow[oj + 2]) * lj;
    const rx = tip[oi] - d1x - tip[oj] + d2x, ry = tip[oi + 1] - d1y - tip[oj + 1] + d2y, rz = tip[oi + 2] - d1z - tip[oj + 2] + d2z;
    const A = d1x * d1x + d1y * d1y + d1z * d1z;
    const E = d2x * d2x + d2y * d2y + d2z * d2z;
    const F = d2x * rx + d2y * ry + d2z * rz;
    const C = d1x * rx + d1y * ry + d1z * rz;
    const B = d1x * d2x + d1y * d2y + d1z * d2z;
    const b = bias * A * E;
    const den = A * E - B * B + b;
    let s = den > 1e-9 * A * E ? Math.min(1, Math.max(0, (B * F - C * E + b) / den)) : 1;
    let u = (B * s + F) / E;
    if (u < 0) {
      u = 0;
      s = Math.min(1, Math.max(0, -C / A));
    } else if (u > 1) {
      u = 1;
      s = Math.min(1, Math.max(0, (B - C) / A));
    }
    let nx = d2x * u - rx - d1x * s, ny = d2y * u - ry - d1y * s, nz = d2z * u - rz - d1z * s;
    this.cs = ki + li * s; this.cu = kj + lj * u;
    // (The elements are drawn arcing: see bow.)
    const bi = this.bow(oi / 3, this.cs), bj = this.bow(oj / 3, this.cu), { whip } = this;
    nx += whip[oj] * bj - whip[oi] * bi;
    ny += whip[oj + 1] * bj - whip[oi + 1] * bi;
    nz += whip[oj + 2] * bj - whip[oi + 2] * bi;
    this.cnx = nx; this.cny = ny; this.cnz = nz;
    return nx * nx + ny * ny + nz * nz;
  }

  /**
   * Where elements i and j are deepest into each other: at the closest points of their axes or,
   * if they have heads, of their heads. Returns the overlap (negative: clearance); cs / cu / cn*
   * as closest().
   */
  private deepest(i: number, j: number, bias: number): number {
    const dd = this.closest(i * 3, j * 3, 0, 0, bias);
    let pen = this.radiusAt(i, this.cs) + this.radiusAt(j, this.cu) - Math.sqrt(dd);
    const ki = this.headAt[i], kj = this.headAt[j];
    if (ki > 0 || kj > 0) {
      const s = this.cs, u = this.cu, nx = this.cnx, ny = this.cny, nz = this.cnz;
      const dd2 = this.closest(i * 3, j * 3, ki, kj, bias);
      const pen2 = this.radiusAt(i, this.cs) + this.radiusAt(j, this.cu) - Math.sqrt(dd2);
      if (pen2 > pen) pen = pen2;
      else (this.cs = s), (this.cu = u), (this.cnx = nx), (this.cny = ny), (this.cnz = nz);
    }
    return pen;
  }

  /**
   * For each ball (x, y, z, radius, at rest, in the coat's frame), how deep the deepest stem goes
   * into it in the pose the coat is in now, with `sway` (a share of the stem's length, growing up
   * the stem) added for the motion still to come; ≤ 0 means clear. For the understory
   * (Builder.understory), which is placed against the stems' rest pose and is not simulated.
   */
  overlapBalls(balls: Float32Array, sway: number): Float32Array {
    const n = this.count, out = new Float32Array(balls.length / 4).fill(-Infinity);
    const { root, tip, anchorNow } = this;
    let maxL = 0;
    for (let i = 0; i < n; i++) maxL = Math.max(maxL, this.len[i]);
    const cell = Math.max(maxL * 1.5 + 0.02, 1e-3);
    const key = (x: number, y: number, z: number) => ((Math.floor(x / cell) + 1024) * 2048 + (Math.floor(y / cell) + 1024)) * 2048 + (Math.floor(z / cell) + 1024);
    const grid = new Map<number, number[]>();
    for (let i = 0; i < n; i++) {
      const k = key(root[i * 3], root[i * 3 + 1], root[i * 3 + 2]);
      const l = grid.get(k);
      if (l) l.push(i);
      else grid.set(k, [i]);
    }
    for (let b = 0; b < out.length; b++) {
      const bx = balls[b * 4], by = balls[b * 4 + 1], bz = balls[b * 4 + 2], br = balls[b * 4 + 3];
      for (let a = -1; a <= 1; a++)
        for (let q = -1; q <= 1; q++)
          for (let w = -1; w <= 1; w++) {
            const l = grid.get(key(bx + a * cell, by + q * cell, bz + w * cell));
            if (l) for (const i of l) {
              const o = i * 3;
              const gx = bx - root[o], gy = by - root[o + 1], gz = bz - root[o + 2];
              const dx = tip[o] - anchorNow[o], dy = tip[o + 1] - anchorNow[o + 1], dz = tip[o + 2] - anchorNow[o + 2];
              const s = Math.min(1, Math.max(0, (gx * dx + gy * dy + gz * dz) / (dx * dx + dy * dy + dz * dz + 1e-12)));
              const pen = this.radiusAt(i, s) + br + sway * s * this.len[i] - Math.hypot(dx * s - gx, dy * s - gy, dz * s - gz);
              if (pen > out[b]) out[b] = pen;
            }
          }
    }
    return out;
  }

  /** Collision radius of element i at fraction t of its length. */
  private radiusAt(i: number, t: number): number {
    const h0 = this.h0[i], h1 = this.h1[i];
    let k = (t - h0) / (h1 - h0);
    k = k < 0 ? 0 : k > 1 ? 1 : k;
    return this.shaft[i] + (this.head[i] - this.shaft[i]) * k * k * (3 - 2 * k);
  }

  /**
   * What the body does to the coat this frame: where its waves carry the roots and the rigid
   * elements (exactly as the shader moves the body), how the gait tilts the surface under each
   * element, and how fast the guides' roots go through the water.
   */
  private fields(dt: number) {
    const { root, anchorNow, gElem, gPrev, gVel } = this;
    this.carried.carry(anchorNow, null, this.tilt);
    this.sCarried.carry(this.sNow, this.sOffset, null);
    // The roots' velocity is what the coat trails behind; smoothed over a few frames (frame
    // times are not even).
    const blend = dt > 0 && this.started ? 1 - Math.exp(-dt / 0.07) : 0;
    for (let g = 0; g < this.guides; g++) {
      const o = gElem[g] * 3, p = g * 3;
      for (let c = 0; c < 3; c++) {
        const moved = anchorNow[o + c] - root[o + c];
        if (blend > 0) gVel[p + c] += ((moved - gPrev[p + c]) / dt - gVel[p + c]) * blend;
        gPrev[p + c] = moved;
      }
    }
    this.started = true;
  }

  /** One fixed step of the guides: a damped spring on the deflection, driven by the water. */
  private simulate() {
    const { root, gElem, gE, gEPrev, gV, gVel, tilt, gCur } = this;
    const omega = Math.PI * 2 * physicsSettings.stiffness;
    const kSpring = omega * omega * STEP;
    const damp = Math.pow(physicsSettings.damping, STEP * 120);
    const t = waves.uTime.value * waves.uWaveSpeed.value;
    // The water's push comes in over the first seconds of a creature's life: it was settled in
    // still water (relax).
    const ease = Math.min(1, this.age / 2.5), onset = ease * ease * (3 - 2 * ease);
    const current = physicsSettings.current * waves.uSway.value * onset;
    const k = (Math.PI * 2) / waves.uSize.value;
    const flow = physicsSettings.flow, drag = physicsSettings.drag * onset;
    const fx = flow.x * drag, fy = flow.y * drag, fz = flow.z * drag;
    const gAxis = waves.uGaitAxis.value;
    const spin = physicsSettings.spin, swirl = -spin.w * drag, C = waves.uGaitCentre.value;
    const rock = physicsSettings.gaitCoat * Math.min(1, waves.uGaitAmp.value.length()) * onset;
    const trail = (-physicsSettings.trail * onset) / waves.uSize.value;
    // The visitor's hand (see `touch`).
    const size = waves.uSize.value;
    if (touch.tapAge < TAP_LIFE) touch.tapAge += STEP;
    const tapping = touch.tapAge < TAP_LIFE, brushing = touch.active;
    const ribbon = waves.uRibbon.value.z > 0.5;
    const { anchorNow, normal } = this;
    const T = touch, O = T.origin, D = T.dir, V = T.velocity, P = T.tapAt;
    const rad = T.radius * size;
    const speed = Math.min(1, V.length() / 1.5), combK = speed > 0 ? (T.comb * speed) / V.length() : 0;
    const ringAt = 0.9 * size * T.tapAge, ringWidth = 0.09 * size;
    const ringK = T.tap * Math.exp(-T.tapAge / 0.5) * Math.min(1, T.tapAge / 0.08);
    for (let g = 0; g < this.guides; g++) {
      const o = gElem[g] * 3, p = g * 3;
      let tx = 0, ty = 0, tz = 0, under = 0;
      if (brushing || tapping) {
        // Where the root is drawn, and which way its element stands there (a ribbon is simulated
        // flat and drawn folded: flesh.ts, setRibbon).
        let qx = anchorNow[o], qz = anchorNow[o + 2], nx = normal[o], nz = normal[o + 2], rc = 1, rs = 0;
        const qy = anchorNow[o + 1], ny = normal[o + 1];
        if (ribbon) {
          ribbonAt(root[o], root[o + 2], FOLD);
          rc = Math.cos(FOLD.turn); rs = Math.sin(FOLD.turn);
          qx += FOLD.x - root[o]; qz += FOLD.z - root[o + 2];
          const mx = nx * rc - nz * rs;
          nz = nx * rs + nz * rc; nx = mx;
        }
        if (brushing) {
          const vx = qx - O.x, vy = qy - O.y, vz = qz - O.z;
          const along = vx * D.x + vy * D.y + vz * D.z;
          const ax = vx - D.x * along, ay = vy - D.y * along, az = vz - D.z * along;
          const d2 = ax * ax + ay * ay + az * az;
          // Only the coat that faces the hand: not the far side of the body, through it.
          const facing = 0.35 - (nx * D.x + ny * D.y + nz * D.z);
          if (d2 < rad * rad && facing > 0) {
            const d = Math.sqrt(d2);
            let w = 1 - d2 / (rad * rad);
            w *= w * Math.min(1, facing / 0.5);
            under = w;
            // Parts around the ray (nothing to part from on the ray itself) and sinks a little.
            const away = (T.part * w * Math.min(1, d / (0.3 * rad))) / (d || 1);
            tx += ax * away + D.x * 0.35 * T.part * w + V.x * combK * w;
            ty += ay * away + D.y * 0.35 * T.part * w + V.y * combK * w;
            tz += az * away + D.z * 0.35 * T.part * w + V.z * combK * w;
          }
        }
        if (tapping) {
          const vx = qx - P.x, vy = qy - P.y, vz = qz - P.z;
          const d = Math.sqrt(vx * vx + vy * vy + vz * vz);
          const e = (d - ringAt) / ringWidth;
          if (e > -3 && e < 3) {
            const w = (ringK * Math.exp(-e * e)) / (d || 1);
            tx += vx * w; ty += vy * w; tz += vz * w;
            under = Math.max(under, Math.min(1, w * d));
          }
        }
        if (ribbon) {
          // Back to the flat sheet the guides live on.
          const mx = tx * rc + tz * rs;
          tz = -tx * rs + tz * rc; tx = mx;
        }
      }
      // (Eased: the room to lean comes and goes over a few steps, not at once.)
      this.gTouch[g] += (under - this.gTouch[g]) * 0.12;
      const px = root[o] * k, py = root[o + 1] * k, pz = root[o + 2] * k;
      // The current is a sum of waves travelling across the creature: neighbours move together, with a phase lag.
      const c = current * gCur[g];
      const cx = Math.sin(px * 1.3 + py * 0.4 - t * 1.6) + 0.5 * Math.sin(pz * 1.7 - py * 0.6 - t * 2.3 + 1.1);
      const cy = 0.35 * Math.sin(py * 1.1 + pz * 0.5 - t * 1.25 + 0.7);
      const cz = Math.cos(pz * 1.2 + px * 0.5 - t * 1.4 + 2.0) + 0.5 * Math.sin(px * 1.9 + py * 0.3 - t * 2.1);
      // …plus the water streaming over a creature that travels, the fore-aft rocking as the gait
      // wave passes under the element, and the drag of the root's own motion through the water.
      const r = rock * tilt[gElem[g] * 4 + 3];
      if (swirl !== 0) {
        // (The water a spinning body turns through: −ω × (root − axis), the axis through the centre.)
        const qx = root[o] - C.x, qy = root[o + 1] - C.y, qz = root[o + 2] - C.z;
        tx += swirl * (spin.y * qz - spin.z * qy);
        ty += swirl * (spin.z * qx - spin.x * qz);
        tz += swirl * (spin.x * qy - spin.y * qx);
      }
      const Fx = c * cx + fx + r * gAxis.x + trail * gVel[p] + tx;
      const Fy = c * cy + fy + r * gAxis.y + trail * gVel[p + 1] + ty;
      const Fz = c * cz + fz + r * gAxis.z + trail * gVel[p + 2] + tz;
      gEPrev[p] = gE[p];
      gEPrev[p + 1] = gE[p + 1];
      gEPrev[p + 2] = gE[p + 2];
      gV[p] = (gV[p] + kSpring * (Fx - gE[p])) * damp;
      gV[p + 1] = (gV[p + 1] + kSpring * (Fy - gE[p + 1])) * damp;
      gV[p + 2] = (gV[p + 2] + kSpring * (Fz - gE[p + 2])) * damp;
      gE[p] += gV[p] * STEP;
      gE[p + 1] += gV[p + 1] * STEP;
      gE[p + 2] += gV[p + 2] * STEP;
    }
  }

  /**
   * Every element from its guides: rest pose tilted with the surface
   * the gait bends, lean taken from the guides (saturating), plus what is kept of the contacts.
   * @param alpha where the frame stands between the guides' last two steps
   * @param keep fraction of the contact corrections carried over
   */
  private compose(alpha: number, keep: number) {
    const n = this.count;
    const { rest, normal, len, tip, anchorNow, base, corr, floor, lean: leant, lim, gain, follow, followW, gE, gEPrev, gNow, tilt: tilts, gTouch } = this;
    const give = touch.give;
    for (let p = 0; p < this.guides * 3; p++) gNow[p] = gEPrev[p] + (gE[p] - gEPrev[p]) * alpha;
    // (The bend running along the elements: how far the guides have moved on from their lagged copy.)
    const dt = this.lastDt, gLag = this.gLag, whip = this.whip;
    this.whipK = waves.uWhip.value;
    const lagBlend = dt > 0 ? 1 - Math.exp(-dt / physicsSettings.whipLag) : 0;
    if (lagBlend > 0) for (let p = 0; p < this.guides * 3; p++) gLag[p] += (gNow[p] - gLag[p]) * lagBlend;
    this.lastDt = 0;
    const S = waves.uGaitSide.value, U = waves.uGaitUp.value, A = waves.uGaitAxis.value, W = waves.uGaitWave.value;
    const gaitOn = waves.uGaitAmp.value.lengthSq() > 0;
    const bendK = waves.uGaitBend.value.x * waves.uGaitBend.value.y;
    const lean = physicsSettings.lean;
    const { own } = this;
    const t = waves.uTime.value * waves.uWaveSpeed.value;
    const ease = Math.min(1, this.age / 2.5);
    const eddy = physicsSettings.individuality * physicsSettings.current * waves.uSway.value * ease * ease * (3 - 2 * ease);
    const beat = physicsSettings.beat, beatAmp = beat.z * ease * ease * (3 - 2 * ease), C = waves.uGaitCentre.value;
    const { root } = this;
    for (let i = 0; i < n; i++) {
      const o = i * 3, f = i * FOLLOW;
      const g0 = follow[f], g1 = follow[f + 1], g2 = follow[f + 2];
      const w0 = followW[f], w1 = followW[f + 1], w2 = followW[f + 2];
      const a0 = g0 * 3, a1 = g1 * 3, a2 = g2 * 3;
      let ex = w0 * gNow[a0] + w1 * gNow[a1] + w2 * gNow[a2];
      let ey = w0 * gNow[a0 + 1] + w1 * gNow[a1 + 1] + w2 * gNow[a2 + 1];
      let ez = w0 * gNow[a0 + 2] + w1 * gNow[a1 + 2] + w2 * gNow[a2 + 2];
      const hx = ex - (w0 * gLag[a0] + w1 * gLag[a1] + w2 * gLag[a2]);
      const hy = ey - (w0 * gLag[a0 + 1] + w1 * gLag[a1 + 1] + w2 * gLag[a2 + 1]);
      const hz = ez - (w0 * gLag[a0 + 2] + w1 * gLag[a1 + 2] + w2 * gLag[a2 + 2]);
      if (eddy > 0) {
        const w = i * 6, a = eddy * own[w + 5], t1 = t * own[w + 3], t2 = t * own[w + 4];
        ex += a * (Math.sin(own[w] + t1) + 0.5 * Math.sin(own[w + 2] * 1.7 - t2));
        ey += a * 0.4 * Math.sin(own[w + 1] + t2);
        ez += a * (Math.cos(own[w + 2] + t1 * 0.87) + 0.5 * Math.sin(own[w] * 1.6 - t2 * 1.13));
      }
      if (beatAmp > 0) {
        // Ciliary beat: the element sweeps along the skin, backwards (against the heading), by
        // how much the skin faces sideways to the heading (nothing at the poles, where the
        // elements stand along it). The phase falls behind towards the tail: the waves run forwards.
        const nx = normal[o], ny = normal[o + 1], nz = normal[o + 2];
        const na = nx * A.x + ny * A.y + nz * A.z;
        const bx = nx * na - A.x, by = ny * na - A.y, bz = nz * na - A.z;
        const ph = beat.x - beat.y * ((root[o] - C.x) * A.x + (root[o + 1] - C.y) * A.y + (root[o + 2] - C.z) * A.z);
        const u = ph / (Math.PI * 2) - Math.floor(ph / (Math.PI * 2));
        let sweep: number, low = 0;
        // (A power stroke of 0.4 of the beat: shorter, it reads as a twitch at this size.)
        if (u < 0.4) {
          const v = u / 0.4;
          sweep = -1 + 2 * v * v * (3 - 2 * v);
        } else {
          const v = (u - 0.4) / 0.6;
          sweep = 1 - 2 * v * v * (3 - 2 * v);
          low = Math.sin(Math.PI * v);
        }
        const a = beatAmp * sweep, l = -0.35 * beatAmp * low;
        ex += bx * a + nx * l;
        ey += by * a + ny * l;
        ez += bz * a + nz * l;
      }
      // Soft saturation: the lean tends to what the pack leaves room for and never beyond.
      const m = Math.sqrt(ex * ex + ey * ey + ez * ez) * gain[i];
      const room = 1 + give * (w0 * gTouch[g0] + w1 * gTouch[g1] + w2 * gTouch[g2]);
      const sat = gain[i] / (1 + m / (lim[i] * lean * room + 1e-6));
      ex *= sat; ey *= sat; ez *= sat;
      {
        // (As far as the shader can be told: packWhip.)
        const m = Math.max(Math.abs(hx), Math.abs(hy), Math.abs(hz)) * sat;
        const k = m > WHIP_RANGE ? (sat * WHIP_RANGE) / m : sat;
        whip[o] = hx * k; whip[o + 1] = hy * k; whip[o + 2] = hz * k;
      }
      let ux = rest[o], uy = rest[o + 1], uz = rest[o + 2];
      let nx = normal[o], ny = normal[o + 1], nz = normal[o + 2];
      if (gaitOn) {
        // The gait bends the body under the element: it keeps standing on the surface, so it tilts
        // with it. The wave shears the body (displacement e·a·f(θ), θ = w·r), which turns surface
        // normals by −w (e·n) a f′(θ).
        const G0 = tilts[i * 4], G1 = tilts[i * 4 + 1], G2 = tilts[i * 4 + 2];
        // (Plus the turn of the cross-sections as the spine bends: what points along the spine
        // is turned towards the side the body bends to, gaitNormal in waves.ts.)
        const ua = (A.x * ux + A.y * uy + A.z * uz) * bendK;
        const tilt = (S.x * ux + S.y * uy + S.z * uz) * G0 + (U.x * ux + U.y * uy + U.z * uz) * G1 - (A.x * ux + A.y * uy + A.z * uz) * G2;
        ux += -W.x * tilt + (S.x * G0 + U.x * G1) * ua;
        uy += -W.y * tilt + (S.y * G0 + U.y * G1) * ua;
        uz += -W.z * tilt + (S.z * G0 + U.z * G1) * ua;
        // The surface the element must stay above tilts the same way.
        const na = (A.x * nx + A.y * ny + A.z * nz) * bendK;
        const nt = (S.x * nx + S.y * ny + S.z * nz) * G0 + (U.x * nx + U.y * ny + U.z * nz) * G1 - (A.x * nx + A.y * ny + A.z * nz) * G2;
        nx += -W.x * nt + (S.x * G0 + U.x * G1) * na;
        ny += -W.y * nt + (S.y * G0 + U.y * G1) * na;
        nz += -W.z * nt + (S.z * G0 + U.z * G1) * na;
        const nl = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
        nx *= nl; ny *= nl; nz *= nl;
      }
      floor[o] = nx; floor[o + 1] = ny; floor[o + 2] = nz;
      const L = len[i];
      const ul = L / (Math.sqrt(ux * ux + uy * uy + uz * uz) || 1);
      ux *= ul; uy *= ul; uz *= ul;
      let dx = ux + L * ex, dy = uy + L * ey, dz = uz + L * ez;
      const dl = L / (Math.sqrt(dx * dx + dy * dy + dz * dz) || 1);
      dx *= dl; dy *= dl; dz *= dl;
      base[o] = dx; base[o + 1] = dy; base[o + 2] = dz;
      // (From the rest pose itself: neighbours that stand at different angles on a body the gait
      // bends are not tilted alike.)
      const kx = dx - rest[o], ky = dy - rest[o + 1], kz = dz - rest[o + 2];
      leant[i] = Math.sqrt(kx * kx + ky * ky + kz * kz) * 1.1 + 1e-4 + Math.hypot(whip[o], whip[o + 1], whip[o + 2]) * this.bow(i, 0.5);
      tip[o] = anchorNow[o] + dx + corr[o] * keep;
      tip[o + 1] = anchorNow[o + 1] + dy + corr[o + 1] * keep;
      tip[o + 2] = anchorNow[o + 2] + dz + corr[o + 2] * keep;
      this.constrain(i, 1e9);
    }
  }

  /**
   * Puts the tip of element i back at its length from the root and above the body, then notes
   * what the contacts changed (corr), which may grow by at most `most` per call.
   */
  private constrain(i: number, most: number) {
    const { tip, anchorNow, base, corr, floor, rest, normal, len } = this;
    const o = i * 3;
    let cx = tip[o] - anchorNow[o] - base[o], cy = tip[o + 1] - anchorNow[o + 1] - base[o + 1], cz = tip[o + 2] - anchorNow[o + 2] - base[o + 2];
    // No pops: a contact moves a tip by a bounded amount per frame.
    const jx = cx - corr[o], jy = cy - corr[o + 1], jz = cz - corr[o + 2];
    const j2 = jx * jx + jy * jy + jz * jz;
    if (j2 > most * most) {
      const k = most / Math.sqrt(j2);
      cx = corr[o] + jx * k; cy = corr[o + 1] + jy * k; cz = corr[o + 2] + jz * k;
    }
    let dx = base[o] + cx, dy = base[o + 1] + cy, dz = base[o + 2] + cz;
    // Leaning at most ~60° so the base never sinks into the body, or no lower than it already
    // lies at rest (stems fanned out flat on the body).
    const nx = floor[o], ny = floor[o + 1], nz = floor[o + 2];
    const along = dx * nx + dy * ny + dz * nz;
    const minAlong = Math.min(len[i] * 0.5, (rest[o] * normal[o] + rest[o + 1] * normal[o + 1] + rest[o + 2] * normal[o + 2]) * 0.85);
    if (along < minAlong) {
      dx += nx * (minAlong - along);
      dy += ny * (minAlong - along);
      dz += nz * (minAlong - along);
    }
    const s = len[i] / (Math.sqrt(dx * dx + dy * dy + dz * dz) || 1);
    dx *= s; dy *= s; dz *= s;
    cx = corr[o] = dx - base[o];
    cy = corr[o + 1] = dy - base[o + 1];
    cz = corr[o + 2] = dz - base[o + 2];
    // (What a contact moved may meet a third element: the clearance tests count it.)
    this.disp[i] = this.lean[i] + Math.sqrt(cx * cx + cy * cy + cz * cz) * 1.1;
    tip[o] = anchorNow[o] + dx;
    tip[o + 1] = anchorNow[o + 1] + dy;
    tip[o + 2] = anchorNow[o + 2] + dz;
  }

  /**
   * One sweep of the contacts (capsule ↔ capsule, capsule ↔ rigid sphere). Returns the deepest
   * overlap it found before parting it.
   * @param gentle bound what a contact moves a tip by this frame (off while settling at rest)
   */
  private contacts(gentle: boolean): number {
    const n = this.count;
    const { root, tip, anchorNow, disp, nbGap, sNow, sRad, hit, len, headAt, whip } = this;
    const parallel = physicsSettings.parallel;
    const rootFade = physicsSettings.rootFade;
    const skin = physicsSettings.skin, soft = physicsSettings.soft;
    let worst = 0;
    for (let i = 0; i < n; i++) {
      const oi = i * 3;
      const ax = anchorNow[oi], ay = anchorNow[oi + 1], az = anchorNow[oi + 2];
      for (let q = this.nbStart[i]; q < this.nbStart[i + 1]; q++) {
        const j = this.nbList[q];
        const gap = nbGap[q];
        const oj = j * 3;
        // Too far apart to touch yet? The room they have at rest, against how far the two tips
        // have moved and how far the body's waves have moved one root against the other.
        const room = gap - disp[i] - disp[j];
        if (room > 0) {
          const wx = ax - root[oi] - anchorNow[oj] + root[oj], wy = ay - root[oi + 1] - anchorNow[oj + 1] + root[oj + 1], wz = az - root[oi + 2] - anchorNow[oj + 2] + root[oj + 2];
          if (room * room > wx * wx + wy * wy + wz * wz) continue;
        }
        // Closest points of the two axes (Ericson 5.1.9), written out: this is the hot loop.
        // Nearly parallel axes are equally close all along, and the closest pair of points jumps
        // from one end to the other at the slightest turn: the solution is drawn towards the tips
        // (where parallel elements first meet, and the only place they can part).
        const d1x = tip[oi] - ax, d1y = tip[oi + 1] - ay, d1z = tip[oi + 2] - az;
        const bx = anchorNow[oj], by = anchorNow[oj + 1], bz = anchorNow[oj + 2];
        const d2x = tip[oj] - bx, d2y = tip[oj + 1] - by, d2z = tip[oj + 2] - bz;
        const rx = ax - bx, ry = ay - by, rz = az - bz;
        const A = d1x * d1x + d1y * d1y + d1z * d1z;
        const E = d2x * d2x + d2y * d2y + d2z * d2z;
        const F = d2x * rx + d2y * ry + d2z * rz;
        const C = d1x * rx + d1y * ry + d1z * rz;
        const B = d1x * d2x + d1y * d2y + d1z * d2z;
        const bias = parallel * A * E;
        let s = Math.min(1, Math.max(0, (B * F - C * E + bias) / (A * E - B * B + bias)));
        let u = (B * s + F) / E;
        if (u < 0) {
          u = 0;
          s = Math.min(1, Math.max(0, -C / A));
        } else if (u > 1) {
          u = 1;
          s = Math.min(1, Math.max(0, (B - C) / A));
        }
        let nx = d2x * u - rx - d1x * s, ny = d2y * u - ry - d1y * s, nz = d2z * u - rz - d1z * s;
        {
          const bi = this.bow(i, s), bj = this.bow(j, u);
          nx += whip[oj] * bj - whip[oi] * bi;
          ny += whip[oj + 1] * bj - whip[oi + 1] * bi;
          nz += whip[oj + 2] * bj - whip[oi + 2] * bi;
        }
        let minD = this.radiusAt(i, s) + this.radiusAt(j, u);
        let dd = nx * nx + ny * ny + nz * nz;
        if (headAt[i] > 0 || headAt[j] > 0) {
          // Heads: where they are closest to each other, if that is where the two are deepest.
          const dd2 = this.closest(oi, oj, headAt[i], headAt[j], parallel);
          const minD2 = this.radiusAt(i, this.cs) + this.radiusAt(j, this.cu);
          if (minD2 - Math.sqrt(dd2) > minD - Math.sqrt(dd)) {
            s = this.cs; u = this.cu;
            nx = this.cnx; ny = this.cny; nz = this.cnz;
            dd = dd2; minD = minD2;
          }
        }
        // The cushion of water between them, no thicker than the room they have at rest.
        const cushion = Math.min(skin * minD, gap > 0 ? gap : 0);
        const reach = minD + cushion;
        if (dd >= reach * reach) continue;
        const w = s * s + u * u;
        if (w < 0.04) continue; // both contacts at the roots: placement already keeps them apart
        let d = Math.sqrt(dd);
        if (d < 1e-7) {
          // Axes cross exactly: separate along the line between the roots.
          nx = -rx; ny = -ry; nz = -rz;
          d = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
          nx /= d; ny /= d; nz /= d;
          d = 0;
        } else {
          nx /= d; ny /= d; nz /= d;
        }
        // Contacts next to the roots come in gradually: a contact there moves the tips five times
        // as far as it is deep.
        let fade = rootFade > 0 ? (w - 0.04) / rootFade : 1;
        fade = fade > 1 ? 1 : fade * fade * (3 - 2 * fade);
        const pen = minD - d;
        if (pen * fade > worst) worst = pen * fade;
        // Overlap is parted in full; inside the cushion the push is a share of the way out.
        const push = ((pen > 0 ? pen + soft * cushion : soft * (reach - d)) * fade) / w;
        const ci = push * s, cj = push * u;
        tip[oi] -= nx * ci;
        tip[oi + 1] -= ny * ci;
        tip[oi + 2] -= nz * ci;
        tip[oj] += nx * cj;
        tip[oj + 1] += ny * cj;
        tip[oj + 2] += nz * cj;
        hit[i] = 1;
        hit[j] = 1;
      }
      // Capsule ↔ rigid sphere.
      for (let q = this.snStart[i]; q < this.snStart[i + 1]; q++) {
        const r = this.snList[q] * 3;
        const d1x = tip[oi] - ax, d1y = tip[oi + 1] - ay, d1z = tip[oi + 2] - az;
        const A = d1x * d1x + d1y * d1y + d1z * d1z;
        const cx = sNow[r] - ax, cy = sNow[r + 1] - ay, cz = sNow[r + 2] - az;
        const s = Math.min(1, Math.max(0, (cx * d1x + cy * d1y + cz * d1z) / A));
        if (s < 0.2) continue;
        const b = this.bow(i, s);
        const dx = d1x * s + whip[oi] * b - cx, dy = d1y * s + whip[oi + 1] * b - cy, dz = d1z * s + whip[oi + 2] * b - cz;
        const minD = this.radiusAt(i, s) + sRad[r / 3];
        const dd = dx * dx + dy * dy + dz * dz;
        if (dd >= minD * minD || dd < 1e-14) continue;
        const d = Math.sqrt(dd);
        const pen = minD - d;
        // Same fade-in near the root as between capsules.
        let fade = rootFade > 0 ? (s - 0.2) / (rootFade * 2) : 1;
        fade = fade > 1 ? 1 : fade * fade * (3 - 2 * fade);
        if (pen * fade > worst) worst = pen * fade;
        const c = (pen * fade) / (d * s);
        tip[oi] += dx * c;
        tip[oi + 1] += dy * c;
        tip[oi + 2] += dz * c;
        hit[i] = 1;
      }
    }
    const maxStep = gentle ? physicsSettings.maxStep : 1e9;
    for (let i = 0; i < n; i++) {
      if (!hit[i]) continue;
      hit[i] = 0;
      this.constrain(i, maxStep * len[i]);
    }
    return worst;
  }

  /**
   * Deepest overlap between the elements as they are drawn on a ribbon (flesh.ts, setRibbon):
   * the simulation runs on the flat sheet, and each element is then turned and scaled about its
   * root onto the folded one, where elements that are far apart on the sheet face each other.
   * All pairs are tested, so this is for checking (creatureDebug), not for every frame.
   */
  foldedPenetration(): number {
    const n = this.count;
    const { root, tip, anchorNow } = this;
    const A = new Float32Array(n * 3), D = new Float32Array(n * 3), K = new Float32Array(n);
    const at = { x: 0, z: 0, turn: 0, scale: 1 };
    let cellSize = 1e-3;
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      ribbonAt(root[o], root[o + 2], at);
      const c = Math.cos(at.turn), s = Math.sin(at.turn);
      const dx = tip[o] - anchorNow[o], dy = tip[o + 1] - anchorNow[o + 1], dz = tip[o + 2] - anchorNow[o + 2];
      A[o] = at.x + anchorNow[o] - root[o];
      A[o + 1] = anchorNow[o + 1];
      A[o + 2] = at.z + anchorNow[o + 2] - root[o + 2];
      D[o] = (dx * c - dz * s) * at.scale;
      D[o + 1] = dy * at.scale;
      D[o + 2] = (dx * s + dz * c) * at.scale;
      K[i] = at.scale;
      cellSize = Math.max(cellSize, this.len[i] + 2 * Math.max(this.shaft[i], this.head[i]));
    }
    const mid = (i: number, out: number[]) => {
      out[0] = A[i * 3] + D[i * 3] * 0.5;
      out[1] = A[i * 3 + 1] + D[i * 3 + 1] * 0.5;
      out[2] = A[i * 3 + 2] + D[i * 3 + 2] * 0.5;
    };
    const query = spatialHash(n, cellSize, mid);
    const a = [0, 0, 0];
    let worst = 0;
    for (let i = 0; i < n; i++) {
      const oi = i * 3;
      mid(i, a);
      query(a[0], a[1], a[2], (j) => {
        if (j <= i) return;
        const oj = j * 3;
        const d1x = D[oi], d1y = D[oi + 1], d1z = D[oi + 2], d2x = D[oj], d2y = D[oj + 1], d2z = D[oj + 2];
        const rx = A[oi] - A[oj], ry = A[oi + 1] - A[oj + 1], rz = A[oi + 2] - A[oj + 2];
        const AA = d1x * d1x + d1y * d1y + d1z * d1z, E = d2x * d2x + d2y * d2y + d2z * d2z;
        const F = d2x * rx + d2y * ry + d2z * rz, C = d1x * rx + d1y * ry + d1z * rz, B = d1x * d2x + d1y * d2y + d1z * d2z;
        const den = AA * E - B * B;
        let s = den > 1e-9 * AA * E ? Math.min(1, Math.max(0, (B * F - C * E) / den)) : 1;
        let u = (B * s + F) / E;
        if (u < 0) (u = 0), (s = Math.min(1, Math.max(0, -C / AA)));
        else if (u > 1) (u = 1), (s = Math.min(1, Math.max(0, (B - C) / AA)));
        // (Contacts at both roots are left out, as in solve: placement keeps those apart.)
        if (s * s + u * u < 0.04) return;
        const dx = rx + d1x * s - d2x * u, dy = ry + d1y * s - d2y * u, dz = rz + d1z * s - d2z * u;
        const pen = this.radiusAt(i, s) * K[i] + this.radiusAt(j, u) * K[j] - Math.hypot(dx, dy, dz);
        if (pen > worst) worst = pen;
      });
    }
    return worst;
  }

  /**
   * Offset of each tip from its carried rest position (xyz), read by the vertex shader, and the
   * bend running along the element (w, packed: see packWhip), in element lengths.
   */
  private writeOffsets() {
    const { rest, tip, anchorNow, whip } = this;
    const touched = new Set<THREE.InstancedBufferAttribute>();
    for (let i = 0; i < this.count; i++) {
      const o = i * 3;
      const { attr, index } = this.targets[i];
      const arr = attr.array as Float32Array;
      arr[index * 4] = tip[o] - anchorNow[o] - rest[o];
      arr[index * 4 + 1] = tip[o + 1] - anchorNow[o + 1] - rest[o + 1];
      arr[index * 4 + 2] = tip[o + 2] - anchorNow[o + 2] - rest[o + 2];
      arr[index * 4 + 3] = packWhip(whip[o], whip[o + 1], whip[o + 2]);
      touched.add(attr);
    }
    touched.forEach((a) => (a.needsUpdate = true));
  }
}

/** Three signed values in one float, 8 bits each (exact in a float's mantissa; unpacked in waves.ts). */
function packWhip(x: number, y: number, z: number): number {
  const m = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
  const k = m > WHIP_RANGE ? WHIP_RANGE / m : 1;
  const q = (v: number) => Math.round((v * k / WHIP_RANGE) * 127.5 + 127.5);
  return q(x) + q(y) * 256 + q(z) * 65536;
}
