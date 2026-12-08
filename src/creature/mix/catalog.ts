import type { CoatKind } from './coats';
import type { FormKind } from './forms';

/**
 * What a composed creature (archetypes/hybride.ts) is made of, under the names the interface
 * gives them: a body, which sets its overall shape, and one or more kinds of element grown on it.
 * Each comes from one of the film's specimens (`source`): its palettes are the creature's
 * favourites, and `buildForm` / `COATS` rebuild it apart from the rest of that specimen.
 */
export type BodyKind = 'cluster' | 'lobed' | 'globes' | 'pebble' | 'chain' | 'serpent' | 'spiral' | 'arch' | 'star' | 'coral' | 'club' | 'trunk' | 'sheet';

/** What a body counts, if anything (its buds, arms…), and how many it may have: `one`/`many` name them. */
export interface BodyCount {
  one: string;
  many: string;
  min: number;
  max: number;
}

export const BODIES: Record<BodyKind, { label: string; hint: string; form: FormKind; source: string; count?: BodyCount }> = {
  cluster: { label: 'Cluster', hint: 'many small buds', form: 'buds', source: 'anemone', count: { one: 'bud', many: 'buds', min: 3, max: 10 } },
  lobed: { label: 'Lobes', hint: 'a core with short arms', form: 'buds', source: 'pompom', count: { one: 'arm', many: 'arms', min: 1, max: 7 } },
  globes: { label: 'Globes', hint: 'a few big balls', form: 'buds', source: 'urchin', count: { one: 'ball', many: 'balls', min: 1, max: 6 } },
  pebble: { label: 'Pebble', hint: 'one smooth mass', form: 'blob', source: 'straws', count: { one: 'swelling', many: 'swellings', min: 1, max: 5 } },
  chain: { label: 'Chain', hint: 'balls in a row', form: 'string', source: 'chenille', count: { one: 'ball', many: 'balls', min: 2, max: 7 } },
  serpent: { label: 'Serpent', hint: 'a long winding tube', form: 'coil', source: 'volants', count: { one: 'bend', many: 'bends', min: 1, max: 5 } },
  spiral: { label: 'Spiral', hint: 'a tube coiled like a shell', form: 'coil', source: 'helix', count: { one: 'turn', many: 'turns', min: 1, max: 3 } },
  arch: { label: 'Arch', hint: 'a tube bent over', form: 'coil', source: 'arche' },
  star: { label: 'Star', hint: 'a head with drooping arms', form: 'star', source: 'medusa', count: { one: 'arm', many: 'arms', min: 3, max: 10 } },
  coral: { label: 'Coral', hint: 'forked branches', form: 'star', source: 'dendrite', count: { one: 'branch', many: 'branches', min: 2, max: 7 } },
  club: { label: 'Club', hint: 'a head on a stalk', form: 'stalk', source: 'ecailles' },
  trunk: { label: 'Trunk', hint: 'a body with a neck and a bell', form: 'stalk', source: 'trompe' },
  sheet: { label: 'Sheet', hint: 'a wide wavy sheet', form: 'sheet', source: 'volants', count: { one: 'lobe', many: 'lobes', min: 3, max: 8 } },
};
export const BODY_KINDS = Object.keys(BODIES) as BodyKind[];

export const ELEMENTS: Record<CoatKind, { label: string; source: string }> = {
  straws: { label: 'Tubes', source: 'straws' },
  cups: { label: 'Cups', source: 'medusa' },
  heap: { label: 'Cup heap', source: 'trompe' },
  knobs: { label: 'Ball stalks', source: 'dendrite' },
  drums: { label: 'Stacked discs', source: 'arche' },
  frills: { label: 'Frills', source: 'volants' },
  fingers: { label: 'Fingers', source: 'anemone' },
  beads: { label: 'Beads', source: 'helix' },
  spines: { label: 'Spines', source: 'urchin' },
  fur: { label: 'Fur', source: 'pompom' },
  rods: { label: 'Rods', source: 'chenille' },
  scales: { label: 'Scales', source: 'ecailles' },
};
export const ELEMENT_KINDS = Object.keys(ELEMENTS) as CoatKind[];

/** How many kinds of element a creature may carry. */
export const MAX_ELEMENTS = 3;

/** How the elements share the body: each kind its zone. */
export type Layout = 'crowns' | 'patches' | 'bands' | 'sides' | 'ends' | 'parts';
export const LAYOUTS: Record<Layout, { label: string; hint: string }> = {
  crowns: { label: 'Crowns', hint: 'the tallest on the top of each ball, the back of each turn' },
  patches: { label: 'Patches', hint: 'in spots' },
  bands: { label: 'Bands', hint: 'in rings along the body' },
  sides: { label: 'Sides', hint: 'one on top, one underneath' },
  ends: { label: 'Ends', hint: 'one end to the other (the head to the tips)' },
  parts: { label: 'Parts', hint: 'each ball, arm or lobe its own' },
};
export const LAYOUT_KINDS = Object.keys(LAYOUTS) as Layout[];
export const isLayout = (v: unknown): v is Layout => typeof v === 'string' && v in LAYOUTS;

/** The layouts drawn for each family of bodies when none is asked for (the ones that suit it best). */
export const AUTO_LAYOUTS: Record<FormKind, Layout[]> = {
  buds: ['crowns', 'crowns', 'patches', 'parts'],
  blob: ['crowns', 'patches', 'bands'],
  string: ['sides', 'parts', 'bands'],
  coil: ['bands', 'sides', 'patches'],
  star: ['ends', 'sides', 'patches'],
  stalk: ['ends', 'bands', 'patches'],
  sheet: ['sides', 'ends', 'parts'],
};

/**
 * Whether a layout works for this body and these elements: a single tube has no parts to share
 * out, the sheet's crowns would be its back face, the club only two (a head and a stalk), and frills cut into patches, or into bands on the
 * short forked branches of the coral, are scraps.
 */
export function layoutFits(layout: Layout, body: BodyKind, elements: readonly CoatKind[]): boolean {
  if (layout === 'parts' && BODIES[body].form === 'coil') return false;
  // (The sheet's crowns would be one face: the other, behind, never shows.)
  if (layout === 'crowns' && body === 'sheet') return false;
  if (layout === 'parts' && body === 'club' && elements.length > 2) return false;
  if (layout === 'patches' && elements.includes('frills')) return false;
  if (layout === 'bands' && body === 'coral' && elements.includes('frills')) return false;
  // (The sheet's frills run round its rim, which bands put in one ring only; the club's sides
  // leave its upright stalk no belly to put them on.)
  if (layout === 'bands' && body === 'sheet' && elements.includes('frills')) return false;
  if (layout === 'sides' && body === 'club' && elements.includes('frills')) return false;
  return true;
}

/** Whether a trunk may rise from this body (the trunk has its own; the club's head is on one already). */
export const trunkFits = (body: BodyKind) => body !== 'trunk' && body !== 'club';

export const isBody = (v: unknown): v is BodyKind => typeof v === 'string' && v in BODIES;
export const isElement = (v: unknown): v is CoatKind => typeof v === 'string' && v in ELEMENTS;
