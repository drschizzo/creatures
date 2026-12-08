import * as THREE from 'three';
import type { StaticSphere } from '../../physics';
import { SHINGLES, shingleHalf } from '../../primitives';
import { lerpColor, type Builder } from '../builder';
import { capsuleRadius } from '../fit';
import { RIGID } from '../kinds';
import { clash, eachPosedSample, LIFT_MAX, ShingleField, SHINGLE_SAMPLES, type Laid } from '../shingles';
import type { Site, Tones } from './coats';
import type { Form } from './forms';

/**
 * The scale coat of the hybrids (Écailles' scales on any body). Unlike the other coats it is laid
 * after them all, in one go: each scale is held by its root and points the way the body flows
 * (Form.flow), lifted off the skin, and is laid only where it clears the skin, every scale already
 * laid (shingles.ts: in every pose of its nod) and every element of the other coats (their
 * capsules with room to lean, their rigid balls); failing at full size, smaller sizes are tried,
 * then it is left out. Laid upstream first, so each covers the roots of the ones after it.
 */
export type ScaleKind = 'scale' | 'scaleP' | 'scaleK';

/** Scale length over the spacing of the roots. */
const OVERLAP = 1.7;
/**
 * Room left for a stem of another coat to lean towards a scale, as a share of its height there.
 * (Only a little: the physics keeps the stems off the scales, by the balls each one is covered
 * with, which must clear the stems at rest.)
 */
const LEAN = 0.15;
/**
 * The balls a scale is covered with, for the physics: [along, across] in shares of its length and
 * of its half width there, posed half lifted (so they hold it at rest and fully lifted alike).
 */
const COVER: [number, number][] = [[0.2, 0], [0.5, -0.5], [0.5, 0.5], [0.8, -0.45], [0.8, 0.45]];

const white = new THREE.Color(1, 1, 1);

export interface ScaleCoat {
  /** Most a scale stands off the skin (for the coat depth). */
  depth: number;
  /** Balls over the scales, for the understory to keep clear of. */
  avoid: { c: THREE.Vector3; r: number }[];
  /** The same balls for the physics: the stems of the other coats are kept off them. */
  statics: StaticSphere[];
  laid: number;
  dropped: number;
  /** Why the last size tried failed, for the dropped ones: the skin, another coat, another scale. */
  why: { skin: number; other: number; scale: number };
}

export function layScales(b: Builder, form: Form, sites: Site[], spacing: number, size: number, tones: Tones): ScaleCoat {
  const { rng } = b;
  const kind = rng.pick(['scale', 'scale', 'scaleP', 'scaleK'] as const satisfies readonly ScaleKind[]);
  const shape = SHINGLES[kind];
  const lift0 = rng.range(0.34, 0.46);
  const pattern = rng.pick(['patches', 'patches', 'rims', 'flecks'] as const);
  const full0 = OVERLAP * spacing * Math.min(size, 1.15);

  // The other coats' elements: capsules at rest (with room to lean) and rigid balls, hashed.
  type Ob = { cap: true; root: THREE.Vector3; rest: THREE.Vector3; e: Parameters<typeof capsuleRadius>[0] } | { cap: false; c: THREE.Vector3; r: number };
  const obs: Ob[] = [];
  const cell = Math.max(full0 * 1.5, 1e-3);
  const grid = new Map<string, number[]>();
  const keyOf = (x: number, y: number, z: number) => `${x},${y},${z}`;
  const lo = new THREE.Vector3(), hi = new THREE.Vector3(), tip = new THREE.Vector3();
  const put = (o: Ob) => {
    obs.push(o);
    if (o.cap) {
      const pad = Math.max(o.e.shaft, o.e.head) + LEAN * o.rest.length();
      tip.addVectors(o.root, o.rest);
      lo.copy(o.root).min(tip).subScalar(pad);
      hi.copy(o.root).max(tip).addScalar(pad);
    } else (lo.copy(o.c).subScalar(o.r), hi.copy(o.c).addScalar(o.r));
    for (let x = Math.floor(lo.x / cell); x <= Math.floor(hi.x / cell); x++)
      for (let y = Math.floor(lo.y / cell); y <= Math.floor(hi.y / cell); y++)
        for (let z = Math.floor(lo.z / cell); z <= Math.floor(hi.z / cell); z++) {
          const k = keyOf(x, y, z);
          const l = grid.get(k);
          if (l) l.push(obs.length - 1);
          else grid.set(k, [obs.length - 1]);
        }
  };
  for (const [k, batch] of b.batches) {
    for (const e of batch.elements) put({ cap: true, root: e.root, rest: e.rest, e });
    const def = RIGID[k];
    if (def) for (const r of batch.rigid) put({ cap: false, c: r.root.clone().addScaledVector(r.axis, def.centre * r.height), r: def.radius * r.width });
  }
  const seg = new THREE.Vector3(), rel = new THREE.Vector3();
  const margin = 0.01 * full0;
  /** Is a ball (a point: r = 0) clear of every other element, those that bend leaning by `lean`? */
  const clear = (q: THREE.Vector3, r = 0, lean = LEAN) => {
    const ids = new Set<number>();
    for (let x = Math.floor((q.x - r) / cell); x <= Math.floor((q.x + r) / cell); x++)
      for (let y = Math.floor((q.y - r) / cell); y <= Math.floor((q.y + r) / cell); y++)
        for (let z = Math.floor((q.z - r) / cell); z <= Math.floor((q.z + r) / cell); z++) grid.get(keyOf(x, y, z))?.forEach((i) => ids.add(i));
    for (const id of ids) {
      const o = obs[id];
      if (o.cap) {
        const L2 = o.rest.lengthSq();
        rel.subVectors(q, o.root);
        const t = THREE.MathUtils.clamp(rel.dot(o.rest) / L2, 0, 1);
        seg.copy(o.root).addScaledVector(o.rest, t);
        if (q.distanceTo(seg) < r + capsuleRadius(o.e, t) + lean * t * Math.sqrt(L2) + margin) return false;
      } else if (q.distanceTo(o.c) < r + o.r + margin) return false;
    }
    return true;
  };

  /** The balls covering a scale: as wide as half of it there (at most 0.22 of its length). */
  const half = LIFT_MAX / 2;
  const cover = (k: Laid) => {
    const x = k.x.clone().multiplyScalar(Math.cos(half)).addScaledVector(k.y, Math.sin(half));
    return COVER.map(([a, s]) => {
      const hw = shingleHalf(shape, a);
      return { c: k.root.clone().addScaledVector(x, a * k.len).addScaledVector(k.z, s * hw * k.len), r: Math.min(0.55 * hw, 0.22) * k.len };
    });
  };

  // Laid upstream first.
  const order = sites.map((s) => ({ s, f: form.flow(s.p, s.n) })).sort((a, c) => a.f.rank - c.f.rank);
  const field = new ShingleField(full0 * 1.2);
  const out: ScaleCoat = { depth: 0, avoid: [], statics: [], laid: 0, dropped: 0, why: { skin: 0, other: 0, scale: 0 } };
  const w = new THREE.Vector3();
  for (const { s: site, f } of order) {
    const { p, n } = site;
    // The flow flattened onto the skin.
    const flow = f.dir.clone().addScaledVector(n, -f.dir.dot(n));
    if (flow.lengthSq() < 1e-6) continue;
    flow.normalize();
    const lift = lift0 * (1 + 0.3 * (1 - site.inside)) + rng.range(-0.03, 0.03);
    const x = flow.clone().multiplyScalar(Math.cos(lift)).addScaledVector(n, Math.sin(lift));
    const y = n.clone().multiplyScalar(Math.cos(lift)).addScaledVector(flow, -Math.sin(lift));
    const z = new THREE.Vector3().crossVectors(x, y);
    const full = full0 * (0.75 + 0.25 * site.open(full0)) * rng.range(0.94, 1.04);
    const root = p.clone().addScaledVector(n, -0.03 * full);
    // (Heights over the skin are read against the skin's own height at the root: the body's
    // lumps are not in Form.skin, but change little over one scale.)
    const skin0 = form.skin(p);
    const around = field.near(root, 2.2 * full + 0.1);
    let made: Laid | null = null;
    let why: keyof ScaleCoat['why'] = 'skin';
    for (const k of [1, 0.88, 0.76, 0.64, 0.52]) {
      const cand: Laid = { root, x, y, z, len: full * k, sh: shape };
      let ok = true;
      for (const v of SHINGLE_SAMPLES.get(shape)!.under) {
        w.copy(root).addScaledVector(x, v.x * cand.len).addScaledVector(y, v.y * cand.len).addScaledVector(z, v.z * cand.len);
        if (form.skin(w) - skin0 < 0.012 * cand.len) {
          ok = false;
          break;
        }
      }
      if (!ok) {
        why = 'skin';
        continue;
      }
      eachPosedSample(cand, (q) => (ok = clear(q)));
      if (ok) ok = cover(cand).every((c) => clear(c.c, c.r, 0));
      if (!ok) why = 'other';
      else if (around.some((o) => clash(cand, o))) why = 'scale';
      else {
        made = cand;
        break;
      }
    }
    if (!made) {
      out.dropped++;
      out.why[why]++;
      continue;
    }
    field.add(made);
    out.laid++;
    out.depth = Math.max(out.depth, made.len * (Math.sin(lift) + 0.15));
    for (const c of cover(made)) {
      out.avoid.push(c);
      out.statics.push({ root: root.clone(), offset: c.c.clone().sub(root), radius: c.r });
    }

    // Colour: the coat's tones in patches, a deep root and a pale free edge.
    let tone = b.vary(lerpColor(tones.main, tones.second, THREE.MathUtils.smoothstep(b.fbm(p, 0.6, 21), -0.05, 0.25)), 0.03);
    let edge = lerpColor(tone, white, 0.25);
    if (pattern === 'rims') {
      edge = lerpColor(tone, white, 0.4);
      tone = lerpColor(tone, tones.deep, 0.6);
    } else if (pattern === 'flecks' && rng.chance(0.14)) {
      tone = b.vary(tones.accent, 0.04);
      edge = lerpColor(tone, white, 0.2);
    }
    b.addUniform(kind, root, y, x, made.len, lerpColor(tone, tones.deep, 0.5), edge, 0.6);
  }
  return out;
}
