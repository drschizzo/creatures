import * as THREE from 'three';
import { createRng } from '../../rng';
import { lerpColor, type Builder } from '../builder';
import { COATS, type CoatKind, type Site, type Tones } from '../mix/coats';
import { buildForm, type FormKind, type Probe } from '../mix/forms';
import { layFrills, type Frills } from '../mix/frills';
import { AUTO_LAYOUTS, BODIES, trunkFits, isBody, isElement, isLayout, layoutFits, MAX_ELEMENTS, type BodyKind, type Layout } from '../mix/catalog';
import { layScales, type ScaleCoat } from '../mix/scales';
import type { Archetype } from '../types';

/**
 * A cross of two archetypes: the body of the first (its "mother"), coated with the elements of
 * both in zones — crowns, patches, bands, sides, ends or whole parts. Bodies and coats come from
 * mix/forms.ts and mix/coats.ts, which rebuild each archetype's shape and elements apart from one
 * another; the archetypes themselves are untouched (their seeds build what they always built).
 */
export type Parent = Exclude<Archetype, 'hybride'>;

/**
 * What each archetype hands down: its body (mix/forms.ts builds each one's own; `form` is the
 * family, for the layouts) and the coat it is known by, its own: no two archetypes share one, so
 * a cross always shows both parents and never what a third would give. (Secondary coats, like the
 * anemone's straws or the medusa's fingers, were shared with the archetypes they come from: a
 * cross with those collapsed into its mother, or two crosses into one.)
 */
export const GENES: Record<Parent, { body: BodyKind; coat: CoatKind }> = {
  anemone: { body: 'cluster', coat: 'fingers' },
  straws: { body: 'pebble', coat: 'straws' },
  helix: { body: 'spiral', coat: 'beads' },
  pompom: { body: 'lobed', coat: 'fur' },
  dendrite: { body: 'coral', coat: 'knobs' },
  medusa: { body: 'star', coat: 'cups' },
  urchin: { body: 'globes', coat: 'spines' },
  chenille: { body: 'chain', coat: 'rods' },
  arche: { body: 'arch', coat: 'drums' },
  volants: { body: 'serpent', coat: 'frills' },
  ecailles: { body: 'club', coat: 'scales' },
  trompe: { body: 'trunk', coat: 'heap' },
};

/** A composed creature: its body and the kinds of element on it, first the leading one. */
export interface Composition {
  body: BodyKind;
  elements: CoatKind[];
  /** The layout asked for, or the one drawn (once built). */
  layout?: Layout;
  /** How many of what the body counts (once built: what it has), and a trunk rising from it. */
  count?: number;
  trunk?: 'solid' | 'hollow';
}

/**
 * What a hybrid seed is made of: the body and elements asked for (#body=…&el=…), or, for the
 * links of the crosses that came first (#mix=a,b, or none), the mother's body with both parents'
 * signature coats.
 */
export function composition(p: { seed: number; body?: string | null; elements?: readonly string[] | null; parents?: readonly string[] | null }): Composition {
  const els = [...new Set(p.elements ?? [])].filter(isElement).slice(0, MAX_ELEMENTS);
  if (isBody(p.body) && els.length) return { body: p.body, elements: els };
  const [mother, father] = hybridParents(p.seed, p.parents);
  return { body: GENES[mother].body, elements: [GENES[mother].coat, GENES[father].coat] };
}
export const PARENTS = Object.keys(GENES) as Parent[];

/** The two parents of a hybrid seed (or the ones asked for). */
export function hybridParents(seed: number, asked?: readonly string[] | null): [Parent, Parent] {
  if (asked && asked.length === 2 && asked.every((a) => (PARENTS as string[]).includes(a)) && asked[0] !== asked[1]) return asked as [Parent, Parent];
  const r = createRng(seed ^ 0x6a09e667);
  const a = r.pick(PARENTS);
  let c = r.pick(PARENTS);
  while (c === a) c = r.pick(PARENTS);
  return [a, c];
}


export function buildHybride(b: Builder) {
  const { rng, pal } = b;
  const { body, elements } = composition(b.p);
  const formKind = BODIES[body].form;
  // The coats, in zones.
  const coats: CoatKind[] = [...elements];
  // The layout asked for, if it fits; else one drawn among those that suit the body. (Frills are
  // ribbons: they need zones that run along the body or take whole parts; cut into patches or
  // halves they were scraps, or nothing. Drawn in any case, so the seed's other draws keep.)
  const ribbons = AUTO_LAYOUTS[formKind].filter((l) => l !== 'patches' && l !== 'sides');
  const drawn = rng.pick(coats.includes('frills') && ribbons.length ? ribbons : AUTO_LAYOUTS[formKind]);
  const layout: Layout = isLayout(b.p.layout) && layoutFits(b.p.layout, body, coats) ? b.p.layout : layoutFits(drawn, body, coats) ? drawn : 'bands';
  b.composition = { body, elements: [...elements], layout };
  // Tall coats where the eye goes (crowns, tops, the far ends), paving coats elsewhere.
  if (layout === 'crowns' || layout === 'sides' || layout === 'ends') coats.sort((x, y) => COATS[y].height - COATS[x].height);

  // Colours: each coat its own share of the palette, the body a deep shade under them.
  const roles = [pal.p1, pal.p2, pal.p3];
  const tones: Tones[] = coats.map((_, k) => ({ main: roles[k % 3], second: roles[(k + 1) % 3], accent: roles[(k + 2) % 3], deep: pal.p4 }));
  // (Debugging the layouts: `globalThis.zoneTint = true` paints each coat one flat colour.)
  if ((globalThis as { zoneTint?: boolean }).zoneTint) {
    const flat = [0xe8402a, 0x2a8fe8, 0xf0d020].map((c) => new THREE.Color(c));
    tones.forEach((t, k) => (t.main = t.second = t.accent = t.deep = flat[k % 3]));
  }
  const flesh = lerpColor(pal.p4, pal.p2, 0.3).multiplyScalar(0.55);
  const trunk = b.p.trunk && trunkFits(body) ? b.p.trunk : undefined;
  const form = buildForm(b, body, flesh, { count: b.p.count, trunk });
  b.composition = { ...b.composition, count: form.count, trunk };

  // The unit spacing: about 3 800 elements whatever the size of the body.
  const area = surfaceArea(form.geo);
  const meanInv = coats.reduce((sum, c) => sum + 1 / COATS[c].spacing ** 2, 0) / coats.length;
  const u = THREE.MathUtils.clamp(Math.sqrt((area * meanInv) / 3800), 0.04, 0.1) * Math.sqrt(1.45 / b.p.density);
  const size = (0.55 + 0.45 * b.p.elementSize) * b.trait(1, 0.75, 1.3);
  // Each kind's size range asked for (#sz=…): across the coat, a smooth field with a little grain
  // picks where in the range each element falls, so neighbours stay close in size. No range, no
  // draw: the seed builds what it always built.
  const ranges = coats.map((c) => sizeRange(b.p.sizes?.[c]));
  const sizeAt = (k: number, p: THREE.Vector3) => {
    const [lo, hi] = ranges[k];
    if (lo === 1 && hi === 1) return size;
    const t = THREE.MathUtils.clamp(0.5 + 0.85 * b.fbm(p, 0.9, 41 + 5 * k) + 0.45 * (grain(p) - 0.5), 0, 1);
    return size * THREE.MathUtils.lerp(lo, hi, t);
  };

  // The zones: a field over the body, cut into one zone per coat; `inside` falls to 0 at a cut.
  const freq = rng.range(2.2, 3.6), cut = rng.range(-0.15, 0.25), cut2 = rng.range(-0.6, -0.35), endAt = rng.range(0.3, 0.55);
  const order = coats.map((_, k) => k);
  for (let k = order.length - 1; k > 0; k--) {
    const j = Math.floor(rng() * (k + 1));
    [order[k], order[j]] = [order[j], order[k]];
  }
  const bendy = body === 'chain' || body === 'serpent' || body === 'arch' || body === 'star' || body === 'coral' || body === 'trunk';
  const k = coats.length;
  // Most layouts cut a field over the body (zoneField) at a few levels, highest first: coat 0
  // above the first cut, and so on. The bands repeat the coats along a field, one band each per
  // round of k; the parts go to the coats in turn. (The cuts, band edges and parts' coats are
  // set below, then moved for the shares asked for.)
  const zoneField = (p: THREE.Vector3, n: THREE.Vector3, q: Probe): number => {
    const wob = 0.12 * b.n3(p, 1.3, 31);
    switch (layout) {
      case 'crowns':
        // (On the winding tubes, the back of each turn; their tops are the sides' already.)
        return (bendy ? q.bend ?? q.crown : q.crown) + wob;
      case 'patches':
        return b.fbm(p, 0.55, 7);
      case 'ends': {
        const a = lengthwise(p, q);
        return k > 2 ? 1 - spanOf(a) + wob * 0.5 : 1 - a + wob * 0.5;
      }
      case 'sides':
        // (The sheet stands up like a fan, a face to the camera: its back and belly are its upper
        // and lower halves, not the faces, of which one only shows.)
        return (formKind === 'sheet' ? (p.y - midY) / halfY : n.y) + wob;
      case 'bands': {
        const a = lengthwise(p, q);
        return (k > 2 ? spanOf(a) * Math.max(k + 0.6, freq * (alongMax - alongMin)) : a * freq) + 0.6 * b.fbm(p, 0.5, 13) + 10;
      }
      default:
        return 0;
    }
  };
  let cuts: number[] = [];
  const cutWidth = layout === 'crowns' ? (k > 2 ? 0.2 : 0.25) : layout === 'patches' ? 0.15 : layout === 'ends' ? (k > 2 ? 0.1 : 0.12) : 0.2;
  /** Where each coat's band starts in a round of k (the last entry: k). */
  let bandEdges = Array.from({ length: k + 1 }, (_, j) => j);
  let partCoat = (part: number) => order[part % k];
  const coatOf = (f: number) => {
    const c = cuts.findIndex((x) => f > x);
    return c < 0 ? cuts.length : c;
  };
  const zone = (p: THREE.Vector3, n: THREE.Vector3, q: Probe): { coat: number; inside: number } => {
    if (k === 1) return { coat: 0, inside: 1 };
    if (layout === 'parts') return { coat: partCoat(q.part), inside: 1 };
    const f = zoneField(p, n, q);
    if (layout === 'bands') {
      const t = f - k * Math.floor(f / k);
      let c = 0;
      while (c < k - 1 && t >= bandEdges[c + 1]) c++;
      return { coat: c, inside: THREE.MathUtils.clamp(Math.min(t - bandEdges[c], bandEdges[c + 1] - t) / 0.18, 0, 1) };
    }
    return { coat: coatOf(f), inside: THREE.MathUtils.clamp(Math.min(...cuts.map((x) => Math.abs(f - x))) / cutWidth, 0, 1) };
  };

  // Lengthwise, for the bands and the ends: along the tube (or the arms, or out from the middle
  // of the sheet, for its bands) on the bodies that have one; across the whole body, along its
  // longest level way, on the balls (their own `along` runs out from the middle, which the eye
  // cannot see: the ends were a core under one coat only, the bands shells one inside the other)
  // and for the sheet's ends (from one side of the fan to the other, not its middle and rim).
  // (Level: up and down is the sides' way, the ends and bands must not repeat it.)
  const ballish = formKind === 'buds' || formKind === 'blob' || (formKind === 'sheet' && layout === 'ends');
  const box = new THREE.Box3().setFromBufferAttribute(form.geo.getAttribute('position') as THREE.BufferAttribute);
  const midY = (box.min.y + box.max.y) / 2, halfY = Math.max(1e-3, (box.max.y - box.min.y) / 2);
  const axis = new THREE.Vector3(1, 0, 0), centre = new THREE.Vector3();
  let axMin = 0, axMax = 1;
  if (ballish) {
    const pos = form.geo.getAttribute('position'), v = new THREE.Vector3(), samples: THREE.Vector3[] = [];
    for (let i = 0; i < pos.count; i += 5) samples.push(v.fromBufferAttribute(pos, i).clone());
    for (const s of samples) centre.add(s);
    centre.divideScalar(samples.length);
    // (The longest level way: the main axis of the spread in x and z, by power iteration.)
    let xx = 0, xz = 0, zz = 0;
    for (const s of samples) {
      const x = s.x - centre.x, z = s.z - centre.z;
      (xx += x * x), (xz += x * z), (zz += z * z);
    }
    axis.set(xx >= zz ? 1 : 0.3, 0, xx >= zz ? 0.3 : 1).normalize();
    for (let it = 0; it < 24; it++) axis.set(xx * axis.x + xz * axis.z, 0, xz * axis.x + zz * axis.z).normalize();
    const d = samples.map((s) => v.subVectors(s, centre).dot(axis)).sort((x, y) => x - y);
    (axMin = d[Math.floor(d.length * 0.02)]), (axMax = d[Math.floor(d.length * 0.98)]);
  }
  const _l = new THREE.Vector3();
  const lengthwise = (p: THREE.Vector3, q: Probe) => (ballish ? THREE.MathUtils.clamp((_l.subVectors(p, centre).dot(axis) - axMin) / Math.max(1e-3, axMax - axMin), 0, 1) : q.along);

  // (Three kinds in patches: cut where the noise splits the body in thirds, whatever its spread.
  // In bands and ends: along the span `along` has on this body.)
  const patchCuts = [0.08];
  let alongMin = 0, alongMax = 1;
  if (coats.length > 2) {
    const pos = form.geo.getAttribute('position'), v = new THREE.Vector3(), nv = new THREE.Vector3(), f: number[] = [], al: number[] = [];
    const normal = form.geo.getAttribute('normal');
    for (let i = 0; i < pos.count; i += 7) {
      v.fromBufferAttribute(pos, i);
      if (layout === 'patches') f.push(b.fbm(v, 0.55, 7));
      else al.push(lengthwise(v, form.probe(v, nv.fromBufferAttribute(normal, i))));
    }
    if (f.length) {
      f.sort((x, y) => y - x);
      patchCuts.splice(0, 1, f[Math.floor(f.length / 3)], f[Math.floor((2 * f.length) / 3)]);
    }
    if (al.length) {
      al.sort((x, y) => x - y);
      (alongMin = al[Math.floor(al.length * 0.02)]), (alongMax = al[Math.floor(al.length * 0.98)]);
    }
  }
  const spanOf = (a: number) => THREE.MathUtils.clamp((a - alongMin) / Math.max(1e-3, alongMax - alongMin), 0, 1);
  cuts = layout === 'crowns' ? (k > 2 ? [0.55, 0.0] : [0.35]) : layout === 'patches' ? patchCuts : layout === 'ends' ? (k > 2 ? [0.68, 0.36] : [1 - endAt]) : layout === 'sides' ? (k > 2 ? [0.3, cut2] : [cut]) : [];

  // The shares asked for (#sh=…): each coat's part of the skin, as the layout gives it, times its
  // factor. No share asked, nothing moves: the seed builds what it always built.
  const shares = coats.map((c) => shareOf(b.p.shares?.[c]));
  if (k > 1 && shares.some((w) => w !== 1)) {
    // The skin, in bits of known area: the triangles' centres.
    const pos = form.geo.getAttribute('position'), index = form.geo.getIndex();
    const tri = index ? index.count / 3 : pos.count / 3, stride = Math.max(1, Math.floor(tri / 6000));
    const va = new THREE.Vector3(), vb = new THREE.Vector3(), vc = new THREE.Vector3(), nn = new THREE.Vector3();
    const bits: { f: number; area: number; part: number }[] = [];
    for (let t = 0; t < tri; t += stride) {
      const at = (i: number) => (index ? index.getX(3 * t + i) : 3 * t + i);
      va.fromBufferAttribute(pos, at(0)), vb.fromBufferAttribute(pos, at(1)), vc.fromBufferAttribute(pos, at(2));
      nn.subVectors(vb, va).cross(vc.clone().sub(va));
      const area = nn.length() * 0.5;
      if (area < 1e-9) continue;
      const c = va.add(vb).add(vc).divideScalar(3);
      if (form.buried(c)) continue;
      nn.normalize();
      const q = form.probe(c, nn);
      bits.push({ f: layout === 'parts' ? 0 : zoneField(c, nn, q), area, part: q.part });
    }
    const total = bits.reduce((sum, x) => sum + x.area, 0);
    if (layout === 'parts') {
      // Biggest parts first, each to the coat furthest short of its share (at least a part each).
      const parts = new Map<number, number>();
      for (const x of bits) parts.set(x.part, (parts.get(x.part) ?? 0) + x.area);
      const was = coats.map(() => 0);
      for (const [part, area] of parts) was[order[part % k]] += area;
      const want = sharesOf(was, shares).map((w) => w * total), got = coats.map(() => 0), given = new Map<number, number>();
      for (const [part, area] of [...parts].sort((x, y) => y[1] - x[1])) {
        let best = 0;
        for (let c = 1; c < k; c++) if (want[c] - got[c] > want[best] - got[best]) best = c;
        given.set(part, best);
        got[best] += area;
      }
      partCoat = (part) => given.get(part) ?? order[part % k];
    } else if (layout === 'bands') {
      // Each coat's band as wide as its share of the round (the bands are about as wide as one
      // another along the body).
      const want = sharesOf(coats.map(() => 1), shares);
      bandEdges = [0];
      for (let c = 0; c < k; c++) bandEdges.push(bandEdges[c] + k * want[c]);
      bandEdges[k] = k;
    } else {
      // The cuts moved to where the skin above them, highest first, makes up each share.
      const was = coats.map(() => 0);
      for (const x of bits) was[coatOf(x.f)] += x.area;
      const want = sharesOf(was, shares);
      bits.sort((x, y) => y.f - x.f);
      const moved: number[] = [];
      let sum = 0, i = 0, goal = 0;
      for (let c = 0; c < k - 1; c++) {
        goal += want[c] * total;
        while (i < bits.length - 1 && sum + bits[i].area < goal) sum += bits[i++].area;
        moved.push(bits[i].f);
      }
      cuts = moved;
    }
  }
  // Sown once, each root at the spacing of the coat whose zone it falls in.
  const pts = b.scatter(form.geo, (p, n) => {
    const q = form.probe(p, n);
    const z = zone(p, n, q);
    return COATS[coats[z.coat]].spacing * u;
  }, u * Math.min(...coats.map((c) => COATS[c].spacing)));
  let depth = 0;
  // The frills, standing on the body in their coat's zone: nothing else grows in their swing.
  const frillAt = coats.indexOf('frills');
  let frills: Frills | null = null;
  if (frillAt >= 0) {
    frills = layFrills(b, form, (p, n) => {
      const z = zone(p, n, form.probe(p, n));
      return z.coat === frillAt ? z.inside : 0;
    }, tones[frillAt]);
    depth = Math.max(depth, Math.max(0, ...frills.roots.map((r) => r.w)) * 0.5);
    b.statics.push(...frills.statics);
  }
  // (The scales' sites are kept for last: they are laid clear of everything else.)
  const scaleSites: Site[] = [];
  const scaleAt = coats.indexOf('scales');
  for (const pt of pts) {
    if (form.buried(pt.p)) continue;
    const probe = form.probe(pt.p, pt.n);
    const z = zone(pt.p, pt.n, probe);
    const coat = COATS[coats[z.coat]];
    const sz = sizeAt(z.coat, pt.p);
    if (frills && !frills.clear(pt.p, coat.height * u * sz, coat.spacing * u, pt.n)) continue;
    const site: Site = { ...pt, probe, inside: z.inside, open: (h) => form.open(pt.p, pt.n, h) };
    if (z.coat === scaleAt) {
      scaleSites.push(site);
      continue;
    }
    coat.place(b, site, u, sz, tones[z.coat]);
    depth = Math.max(depth, coat.height * u * sz * 0.6);
  }
  let scales: ScaleCoat | null = null;
  if (scaleSites.length) {
    // (Laid as one tiling: the middle of their range.)
    const [lo, hi] = ranges[scaleAt];
    scales = layScales(b, form, scaleSites, COATS.scales.spacing * u, size * 0.5 * (lo + hi), tones[scaleAt]);
    depth = Math.max(depth, scales.depth);
    b.statics.push(...scales.statics);
  }
  b.coatDepth = depth;
  (globalThis as unknown as { hybridInfo: object }).hybridInfo = { body, elements, form: formKind, layout, count: form.count, trunk, coats, u: +u.toFixed(4), roots: pts.length, frills: frills?.roots.length ?? 0, scales: scales && { laid: scales.laid, dropped: scales.dropped, ...scales.why } };
  // Understory: small grains of the body's colour between the roots of everything above.
  b.understory(form.geo, u * 0.55, { avoid: scales?.avoid, where: frills ? (p) => frills.clear(p, u * 0.5, u * 0.5) : undefined, color: () => b.vary(lerpColor(flesh, pal.p1, 0.3).multiplyScalar(1.4), 0.04) });
}

/** A share factor as asked for, made safe: in [0.25, 4]; 1 if none. */
export function shareOf(w: number | null | undefined): number {
  return w != null && Number.isFinite(w) ? THREE.MathUtils.clamp(w, 0.25, 4) : 1;
}

/** Parts of the whole (summing to 1) from the parts a layout gives and the factors on them. */
function sharesOf(was: number[], factors: number[]): number[] {
  const sum0 = was.reduce((a, x) => a + x, 0) || 1;
  // (A coat the layout leaves almost nothing still gets a little to grow from.)
  const w = was.map((x, c) => Math.max(0.03, x / sum0) * factors[c]);
  const sum = w.reduce((a, x) => a + x, 0);
  return w.map((x) => x / sum);
}

/** A size range as asked for, made safe: two factors in [0.3, 2], the lower first. */
export function sizeRange(r: readonly number[] | null | undefined): [number, number] {
  if (!r || r.length !== 2 || !r.every(Number.isFinite)) return [1, 1];
  const [a, b] = r.map((x) => THREE.MathUtils.clamp(x, 0.3, 2));
  return [Math.min(a, b), Math.max(a, b)];
}

/** A fixed pseudo-random number in [0, 1) for a point (the grain of the size field). */
function grain(p: THREE.Vector3): number {
  const x = Math.sin(p.x * 127.1 + p.y * 311.7 + p.z * 74.7) * 43758.5453;
  return x - Math.floor(x);
}

function surfaceArea(geo: THREE.BufferGeometry): number {
  const pos = geo.getAttribute('position'), index = geo.getIndex();
  const a = new THREE.Vector3(), c = new THREE.Vector3(), d = new THREE.Vector3();
  const count = index ? index.count : pos.count;
  let area = 0;
  for (let i = 0; i < count; i += 3) {
    a.fromBufferAttribute(pos, index ? index.getX(i) : i);
    c.fromBufferAttribute(pos, index ? index.getX(i + 1) : i + 1);
    d.fromBufferAttribute(pos, index ? index.getX(i + 2) : i + 2);
    area += c.sub(a).cross(d.sub(a)).length() * 0.5;
  }
  return area;
}
