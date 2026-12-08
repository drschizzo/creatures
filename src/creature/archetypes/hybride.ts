import * as THREE from 'three';
import { createRng } from '../../rng';
import { lerpColor, type Builder } from '../builder';
import { COATS, type CoatKind, type Site, type Tones } from '../mix/coats';
import { buildForm, type FormKind, type Probe } from '../mix/forms';
import { layFrills, type Frills } from '../mix/frills';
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
export const GENES: Record<Parent, { form: FormKind; coat: CoatKind }> = {
  anemone: { form: 'buds', coat: 'fingers' },
  straws: { form: 'blob', coat: 'straws' },
  helix: { form: 'coil', coat: 'beads' },
  pompom: { form: 'buds', coat: 'fur' },
  dendrite: { form: 'star', coat: 'knobs' },
  medusa: { form: 'star', coat: 'cups' },
  urchin: { form: 'buds', coat: 'spines' },
  chenille: { form: 'string', coat: 'rods' },
  arche: { form: 'coil', coat: 'drums' },
  volants: { form: 'coil', coat: 'frills' },
  ecailles: { form: 'stalk', coat: 'scales' },
  trompe: { form: 'stalk', coat: 'heap' },
};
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

type Layout = 'crowns' | 'patches' | 'parts' | 'bands' | 'sides' | 'ends';
const LAYOUTS: Record<FormKind, Layout[]> = {
  buds: ['crowns', 'crowns', 'patches', 'parts'],
  blob: ['crowns', 'patches', 'bands'],
  string: ['sides', 'parts', 'bands'],
  coil: ['bands', 'sides', 'patches'],
  star: ['ends', 'sides', 'patches'],
  stalk: ['ends', 'bands', 'patches'],
};

export function buildHybride(b: Builder) {
  const { rng, pal } = b;
  const [mother, father] = hybridParents(b.p.seed, b.p.parents);
  b.parents = [mother, father];
  const formKind = GENES[mother].form;
  // The coats: the mother's and the father's, in zones.
  const coats: CoatKind[] = [GENES[mother].coat, GENES[father].coat];
  // (Frills are ribbons: they need zones that run along the body or take whole parts; cut into
  // patches or halves they were scraps, or nothing.)
  const ribbons = LAYOUTS[formKind].filter((l) => l !== 'patches' && l !== 'sides');
  const layout = rng.pick(coats.includes('frills') && ribbons.length ? ribbons : LAYOUTS[formKind]);
  // Tall coats where the eye goes (crowns, tops, the far ends), paving coats elsewhere.
  if (layout === 'crowns' || layout === 'sides' || layout === 'ends') coats.sort((x, y) => COATS[y].height - COATS[x].height);

  // Colours: each coat its own share of the palette, the body a deep shade under them.
  const roles = [pal.p1, pal.p2, pal.p3];
  const tones: Tones[] = coats.map((_, k) => ({ main: roles[k % 3], second: roles[(k + 1) % 3], accent: roles[(k + 2) % 3], deep: pal.p4 }));
  const flesh = lerpColor(pal.p4, pal.p2, 0.3).multiplyScalar(0.55);
  const form = buildForm(b, mother, flesh);

  // The unit spacing: about 3 800 elements whatever the size of the body.
  const area = surfaceArea(form.geo);
  const meanInv = coats.reduce((sum, c) => sum + 1 / COATS[c].spacing ** 2, 0) / coats.length;
  const u = THREE.MathUtils.clamp(Math.sqrt((area * meanInv) / 3800), 0.04, 0.1) * Math.sqrt(1.45 / b.p.density);
  const size = (0.55 + 0.45 * b.p.elementSize) * b.trait(1, 0.75, 1.3);

  // The zones: a field over the body, cut into one zone per coat; `inside` falls to 0 at a cut.
  const freq = rng.range(2.2, 3.6), cut = rng.range(-0.15, 0.25), cut2 = rng.range(-0.6, -0.35), endAt = rng.range(0.3, 0.55);
  const order = coats.map((_, k) => k);
  for (let k = order.length - 1; k > 0; k--) {
    const j = Math.floor(rng() * (k + 1));
    [order[k], order[j]] = [order[j], order[k]];
  }
  const zone = (p: THREE.Vector3, n: THREE.Vector3, q: Probe): { coat: number; inside: number } => {
    const k = coats.length;
    const wob = 0.12 * b.n3(p, 1.3, 31);
    const split = (f: number, cuts: number[], width: number) => {
      let c = cuts.findIndex((x) => f > x);
      if (c < 0) c = cuts.length;
      return { coat: c, inside: THREE.MathUtils.clamp(Math.min(...cuts.map((x) => Math.abs(f - x))) / width, 0, 1) };
    };
    switch (layout) {
      case 'crowns':
        return split(q.crown + wob, [0.35], 0.25);
      case 'patches':
        return split(b.fbm(p, 0.55, 7), [0.08], 0.15);
      case 'ends':
        return split(1 - q.along + wob * 0.5, [1 - endAt], 0.12);
      case 'sides':
        return split(n.y + wob, k > 2 ? [0.3, cut2] : [cut], 0.2);
      case 'parts':
        return { coat: order[q.part % k], inside: 1 };
      case 'bands': {
        const f = q.along * freq + 0.6 * b.fbm(p, 0.5, 13) + 10;
        const fr = f - Math.floor(f);
        return { coat: Math.floor(f) % k, inside: THREE.MathUtils.clamp(Math.min(fr, 1 - fr) / 0.18, 0, 1) };
      }
    }
  };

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
  }
  // (The scales' sites are kept for last: they are laid clear of everything else.)
  const scaleSites: Site[] = [];
  const scaleAt = coats.indexOf('scales');
  for (const pt of pts) {
    if (form.buried(pt.p)) continue;
    const probe = form.probe(pt.p, pt.n);
    const z = zone(pt.p, pt.n, probe);
    const coat = COATS[coats[z.coat]];
    if (frills && !frills.clear(pt.p, coat.height * u * size, coat.spacing * u)) continue;
    const site: Site = { ...pt, probe, inside: z.inside, open: (h) => form.open(pt.p, pt.n, h) };
    if (z.coat === scaleAt) {
      scaleSites.push(site);
      continue;
    }
    coat.place(b, site, u, size, tones[z.coat]);
    depth = Math.max(depth, coat.height * u * size * 0.6);
  }
  let scales: ScaleCoat | null = null;
  if (scaleSites.length) {
    scales = layScales(b, form, scaleSites, COATS.scales.spacing * u, size, tones[scaleAt]);
    depth = Math.max(depth, scales.depth);
    b.statics.push(...scales.statics);
  }
  b.coatDepth = depth;
  (globalThis as unknown as { hybridInfo: object }).hybridInfo = { mother, father, form: formKind, layout, coats, u: +u.toFixed(4), roots: pts.length, frills: frills?.roots.length ?? 0, scales: scales && { laid: scales.laid, dropped: scales.dropped, ...scales.why } };
  // Understory: small grains of the body's colour between the roots of everything above.
  b.understory(form.geo, u * 0.55, { avoid: scales?.avoid, where: frills ? (p) => frills.clear(p, u * 0.5, u * 0.5) : undefined, color: () => b.vary(lerpColor(flesh, pal.p1, 0.3).multiplyScalar(1.4), 0.04) });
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
