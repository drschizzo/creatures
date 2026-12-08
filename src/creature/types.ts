import * as THREE from 'three';
import type { Palette } from '../palettes';
import type { CoatPhysics } from '../physics';

/**
 * A creature is a hidden body coated with thousands of identical, tightly packed elements
 * (straws, trumpets, clubs, beads, bristles, coins), placed by Poisson-disk sampling of the body
 * surface. Colour comes from smooth fields (zones, waving bands) plus a base→tip gradient per
 * element, which is what gives the reference film its organised, "grown" look.
 */
export const ARCHETYPES = ['anemone', 'straws', 'helix', 'pompom', 'dendrite', 'medusa', 'urchin', 'chenille', 'arche', 'volants', 'ecailles', 'trompe', 'hybride'] as const;
export type Archetype = (typeof ARCHETYPES)[number];

export interface CreatureParams {
  seed: number;
  archetype: Archetype | 'auto';
  palette: string; // name or 'auto'
  density: number; // 0.5 .. 1.6, elements per area
  elementSize: number; // 0.6 .. 1.6, length of the elements
  lumpiness: number; // 0 .. 2, relief of the body
  /**
   * 0 .. 1, how far the seed reshapes the creature beyond its type's usual build (proportions,
   * counts, which parts it has, the sliders above): see Builder.trait. 0 builds a seed exactly as
   * it was before traits existed (the film shots, old links).
   */
  variety: number;
  /** For a composed creature (archetype 'hybride'): its body and kinds of element (mix/catalog.ts). */
  body?: string | null;
  elements?: string[] | null;
  /** How the elements share the body (null or absent: drawn from the seed). */
  layout?: string | null;
  /** How many of what the body counts (its buds, arms…; null or absent: drawn), and whether a trunk rises from it. */
  count?: number | null;
  trunk?: 'solid' | 'hollow' | null;
  /**
   * Per kind of element (mix/catalog.ts): the range of sizes its elements are drawn in, as
   * factors on the creature's own size ([1, 1] or absent: as the seed builds it).
   */
  sizes?: Partial<Record<string, [number, number]>> | null;
  /** Per kind of element: a factor on its share of the body (1 or absent: as the layout gives it). */
  shares?: Partial<Record<string, number>> | null;
  /** For the first crosses' links: the two archetypes crossed, body first (null or absent: drawn from the seed). */
  parents?: string[] | null;
}

export const DEFAULT_PARAMS: CreatureParams = {
  // The owner's choice (2026-12-08, taken from the page as they had it): a composed spiral, furred,
  // with drums and straws. (Before, 2026-12-06: the film's helix, seed 838877425, orange, variety 0.)
  seed: 972549910,
  archetype: 'hybride',
  body: 'spiral',
  elements: ['fur', 'drums', 'straws'],
  palette: 'corail',
  density: 1.45,
  elementSize: 1.5,
  lumpiness: 1.75,
  variety: 1,
};

export interface Creature {
  group: THREE.Group;
  physics: CoatPhysics;
  archetype: Archetype;
  /** For a composed creature: its body and kinds of element. */
  composition: { body: string; elements: string[]; layout?: string; count?: number; trunk?: 'solid' | 'hollow' } | null;
  paletteName: string;
  palette: Palette;
  /** The body mesh alone, cheap to raycast for autofocus. */
  body: THREE.Mesh;
  /** Elements per kind as placed by the builder and as kept after pruning / fitting (debugging). */
  counts: Record<string, { placed: number; kept: number; culled?: number }>;
  /** Kinds that have a lighter mesh for when they are small on screen (updateDetail): both meshes' geometry, and the median width of the elements in world units. */
  detail: { mesh: THREE.InstancedMesh; full: THREE.BufferGeometry; light: THREE.BufferGeometry; width: number }[];
  /** Typical coat thickness in world units, to put the focus on the visible surface. */
  coatDepth: number;
  anchor: THREE.Vector3;
  /** The skeleton the contraction wave runs along (spine.ts) and its source, in creature space (motion.ts reads its gait from it). */
  skeleton: { source: THREE.Vector3; branches: THREE.Vector3[][] };
  /** A trunk's bell (Builder.bell), creature space. */
  bell: { origin: THREE.Vector3; axis: THREE.Vector3; from: number; to: number; radius: number; own: boolean; swim?: THREE.Vector3 } | null;
  reach: number;
  size: number;
  /** Milliseconds spent in each stage of the generation (profiling). */
  timings: Record<string, number>;
  dispose(): void;
}
