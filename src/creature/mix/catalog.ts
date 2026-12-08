import type { CoatKind } from './coats';
import type { FormKind } from './forms';

/**
 * What a composed creature (archetypes/hybride.ts) is made of, under the names the interface
 * gives them: a body, which sets its overall shape, and one or more kinds of element grown on it.
 * Each comes from one of the film's specimens (`source`): its palettes are the creature's
 * favourites, and `buildForm` / `COATS` rebuild it apart from the rest of that specimen.
 */
export type BodyKind = 'cluster' | 'lobed' | 'globes' | 'pebble' | 'chain' | 'serpent' | 'spiral' | 'arch' | 'star' | 'coral' | 'club' | 'trunk';

export const BODIES: Record<BodyKind, { label: string; hint: string; form: FormKind; source: string }> = {
  cluster: { label: 'Cluster', hint: 'many small buds', form: 'buds', source: 'anemone' },
  lobed: { label: 'Lobes', hint: 'a core with short arms', form: 'buds', source: 'pompom' },
  globes: { label: 'Globes', hint: 'a few big balls', form: 'buds', source: 'urchin' },
  pebble: { label: 'Pebble', hint: 'one smooth mass', form: 'blob', source: 'straws' },
  chain: { label: 'Chain', hint: 'balls in a row', form: 'string', source: 'chenille' },
  serpent: { label: 'Serpent', hint: 'a long winding tube', form: 'coil', source: 'volants' },
  spiral: { label: 'Spiral', hint: 'a tube coiled like a shell', form: 'coil', source: 'helix' },
  arch: { label: 'Arch', hint: 'a tube bent over', form: 'coil', source: 'arche' },
  star: { label: 'Star', hint: 'a head with drooping arms', form: 'star', source: 'medusa' },
  coral: { label: 'Coral', hint: 'forked branches', form: 'star', source: 'dendrite' },
  club: { label: 'Club', hint: 'a head on a stalk', form: 'stalk', source: 'ecailles' },
  trunk: { label: 'Trunk', hint: 'a body with a neck and a bell', form: 'stalk', source: 'trompe' },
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
export const MAX_ELEMENTS = 2;

export const isBody = (v: unknown): v is BodyKind => typeof v === 'string' && v in BODIES;
export const isElement = (v: unknown): v is CoatKind => typeof v === 'string' && v in ELEMENTS;
