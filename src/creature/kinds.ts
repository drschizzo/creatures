import { makeFlesh, type FleshSet } from '../flesh';
import { bead, bristle, club, coin, cup, drum, finger, paddle, rod, shingle, SHINGLES, spine, straw, trumpet, type Primitive } from '../primitives';

/**
 * The kinds of element a coat is made of: the shape each is drawn with (primitives.ts), its
 * material (flesh.ts), and the capsule or sphere it is collided as.
 */
export type Kind = 'straw' | 'cup' | 'pearl' | 'trumpet' | 'clubLong' | 'clubShort' | 'bead' | 'coin' | 'bristle' | 'fingerS' | 'finger' | 'fingerL' | 'paddle' | 'spine' | 'rod' | 'hair' | 'drum' | 'scale' | 'scaleP' | 'scaleK' | 'grain';

/** The understory's kinds (Builder.understory): baked like the skin, no shadows of their own. */
export const UNDERSTORY: Kind[] = ['grain'];

/** Fingers come in three proportions (height in widths), so their tips stay round at any length. */
export const FINGER = { fingerS: 2.3, finger: 3.3, fingerL: 4.6 } as const;
const fingerFlesh = (height: number) =>
  // Fat milky tentacles: matte, light bleeding through, roots in the shade of the pack.
  makeFlesh({ instanced: true, roughness: 0.68, clearcoat: 0.05, clearcoatRoughness: 0.6, sheen: 0.12, glow: 1.8, inner: 0.7, speck: 0.22, organic: 1.5, sway: 1, height, baseOcclusion: 0.55, gradRange: [0.1, 0.85],
    // Single scattering along the line of sight (docs/SSS-PLAN.md, phase 1 prototype).
    // (Their single term gives back the share the multiple scattering leaves out: no MS_KEEP.)
    single: 1, msKeep: 0 });
const fingerShape = (h: number): Shape => ({ height: h, shaft: 0.29, head: 0.5, headStart: 0, headEnd: 0.9 * (1 - 0.5 / h) });

/** Amplitude of the scales' lift about their root (waves.ts); ecailles.ts keeps neighbours clear of it. */
export const SHINGLE_FLAP = 0.1;
/** The kinds that are scales (ShingleShape in primitives.ts). */
export const SHINGLE_KINDS = ['scale', 'scaleP', 'scaleK'] as const;
const shingleFlesh = (iridescence: number) =>
  makeFlesh({ instanced: true, singleSphere: true, singleHead: 0.06, mottle: 0.45, roughness: 0.46, clearcoat: 0.22, clearcoatRoughness: 0.32, sheen: 0.08, glow: 1.5, sway: 0, flap: SHINGLE_FLAP, iridescence, baseOcclusion: 0.55, gradRange: [0.2, 1], lip: 0.35 });

export const PRIMS: Record<Kind, () => Primitive> = {
  straw: () => straw(0.2, 0.6, 14, 0.22),
  cup: () => cup(),
  // Milky glass beads, the crest's "pearls".
  pearl: () => bead(12, 8),
  trumpet: () => trumpet(),
  clubLong: () => club(6.5, 0.12),
  clubShort: () => club(2.6, 0.16),
  bead: () => bead(),
  coin: () => coin(),
  bristle: () => bristle(),
  fingerS: () => finger(FINGER.fingerS),
  finger: () => finger(FINGER.finger),
  fingerL: () => finger(FINGER.fingerL),
  paddle: () => paddle(),
  spine: () => spine(),
  rod: () => rod(),
  // Long thin pins with a small head (the fringe of the jade arch).
  // (Sixteen sides: a hair's head is small in the coat but large in a close shot of a tail, where
  // ten sides showed as a decagon. Small on screen it falls back on the light mesh.)
  hair: () => club(11, 0.16, 16),
  drum: () => drum(),
  scale: () => shingle(SHINGLES.scale),
  scaleP: () => shingle(SHINGLES.scaleP),
  scaleK: () => shingle(SHINGLES.scaleK),
  // The understory (Builder.understory): small grains filling the skin between the coat's roots.
  grain: () => bead(12, 8),
};

/**
 * The same shapes with fewer sides, for when an element is a few pixels wide on screen (see
 * updateDetail): the camera's passes are bound by the number of triangles — halving those of
 * 4 400 straws took a quarter off the frame — and a ten-sided tube under 40 device pixels across
 * is within one of them of a round one (half a point on a dense display). Profiles are untouched, so the shading is the same.
 * Kinds not listed (few, large or glossy) are always drawn in full.
 */
export const PRIMS_LIGHT: Partial<Record<Kind, () => Primitive>> = {
  // (…and fewer rings over the lip and down the bore, 300 triangles for 560; the wall keeps its rings, which carry the gradient of colour and shade along the straw.)
  straw: () => straw(0.2, 0.6, 10, 0.22, [6, 4, 3]),
  cup: () => cup(0.34, 0.13, 0.3, 12, 0.55, [7, 5, 3]),
  clubLong: () => club(6.5, 0.12, 10),
  clubShort: () => club(2.6, 0.16, 10),
  bead: () => bead(10),
  // (Ten sides: the switch goes by the median grain, and in a close view the nearest grains are
  // many times that size on screen; with six they showed as hexagons.)
  grain: () => bead(10, 6),
  fingerS: () => finger(FINGER.fingerS, 14),
  finger: () => finger(FINGER.finger, 14),
  fingerL: () => finger(FINGER.fingerL, 14),
  spine: () => spine(8),
  rod: () => rod(9),
  hair: () => club(11, 0.16, 8),
  scale: () => shingle(SHINGLES.scale, 9, 10),
  scaleP: () => shingle(SHINGLES.scaleP, 9, 10),
  scaleK: () => shingle(SHINGLES.scaleK, 9, 10),
};

// Every material carries the physical subsurface model (flesh.ts, docs/SSS-PLAN.md): the local
// shape it is read as is a cylinder round the axis ending in a round head of `singleHead` widths,
// a sphere (`singleSphere`), or a thin wall (`singleMax` caps the cylinder's radius).
export const MATERIALS: Record<Kind | 'body', FleshSet> = {
  // Soft silicone look of the reference: broad, low highlights, almost no sheen (sheen washes the
  // colours out), and roots sunk in shadow between packed elements.
  body: makeFlesh({ instanced: false, roughness: 0.66, clearcoat: 0.06, sheen: 0.05, speck: 0.15, iridescence: 1 }),
  // (The trunk's heap: flared cups, thin-walled, a shallow light bore.)
  cup: makeFlesh({ instanced: true, singleMax: 0.09, singleHead: 0.09, roughness: 0.6, clearcoat: 0.1, clearcoatRoughness: 0.45, organic: 0.7, sheen: 0.08, sway: 0.5, baseOcclusion: 0.45, gradRange: [0.1, 1], cavity: 0.8, deepInside: 0.4, lip: 0.5 }),
  straw: makeFlesh({ instanced: true, singleMax: 0.08, singleHead: 0.08, roughness: 0.6, clearcoat: 0.1, clearcoatRoughness: 0.45, organic: 0.7, sheen: 0.08, sway: 0.5, baseOcclusion: 0.3, gradRange: [0.15, 1], cavity: 1, deepInside: 0.85, lip: 0.6 }),
  pearl: makeFlesh({ instanced: true, singleSphere: true, mottle: 0, roughness: 0.35, clearcoat: 0.4, clearcoatRoughness: 0.15, sheen: 0.05, sway: 0, baseOcclusion: 0.5, gradRange: [0, 1], iridescence: 0.3, heap: 0.8 }),
  trumpet: makeFlesh({ instanced: true, singleMax: 0.12, singleHead: 0.1, roughness: 0.55, clearcoat: 0.15, clearcoatRoughness: 0.4, sheen: 0.12, sway: 1, baseOcclusion: 0.8, gradRange: [0.3, 0.8], glow: 5, cavity: 0.9, deepInside: 0.9, deepTip: 0.8, lip: 0.35 }),
  clubLong: makeFlesh({ instanced: true, roughness: 0.52, clearcoat: 0.18, clearcoatRoughness: 0.4, sheen: 0.1, sway: 1, height: 6.5, baseOcclusion: 0.2, gradRange: [0.45, 0.95] }),
  clubShort: makeFlesh({ instanced: true, roughness: 0.52, clearcoat: 0.18, clearcoatRoughness: 0.4, sheen: 0.1, sway: 0.7, height: 2.6, baseOcclusion: 0.5, gradRange: [0.4, 0.95] }),
  // Matte grains in the shade of the coat (the understory).
  grain: makeFlesh({ instanced: true, singleSphere: true, roughness: 0.62, clearcoat: 0.05, clearcoatRoughness: 0.5, sheen: 0.06, sway: 0, baseOcclusion: 0.6, gradRange: [0, 1] }),
  bead: makeFlesh({ instanced: true, singleSphere: true, roughness: 0.5, clearcoat: 0.15, clearcoatRoughness: 0.35, sheen: 0.05, sway: 0, baseOcclusion: 0.3, gradRange: [0, 1] }),
  coin: makeFlesh({ instanced: true, singleSphere: true, singleHead: 0.08, roughness: 0.48, clearcoat: 0.15, clearcoatRoughness: 0.35, sheen: 0, sway: 0, baseOcclusion: 1, gradRange: [0.2, 1] }),
  bristle: makeFlesh({ instanced: true, singleHead: 0.45, roughness: 0.55, clearcoat: 0.12, clearcoatRoughness: 0.4, sheen: 0.1, glow: 1.5, sway: 1, baseOcclusion: 0.15, gradRange: [0.25, 1] }),
  // (2026-12-07: the glossy kinds — pearls, beads, coins, paddles, nacre scales — had clearcoats of
// 0.45 to 0.9 and roughness 0.2 to 0.34: once the hand-made glow was gone their hard glare and
// chrome-like nacre hid the subsurface light and they read as plastic. Satin silicone now,
// clearcoat 0.15 to 0.4, half the iridescence.)
// Discs on stalks, swaying with the fur they stand in.
  paddle: makeFlesh({ instanced: true, singleHead: 0.08, roughness: 0.48, clearcoat: 0.15, clearcoatRoughness: 0.35, organic: 0.6, sheen: 0, sway: 1, height: 2.2, baseOcclusion: 0.6, gradRange: [0.3, 0.85] }),
  // Waxy, matte silicone spines and rods, packed: no gloss to speak of, light held inside, roots
  // sunk in the coloured shade of the pack.
  spine: makeFlesh({ instanced: true, singleHead: 0.27, roughness: 0.72, clearcoat: 0.04, clearcoatRoughness: 0.6, sheen: 0.1, glow: 1.7, inner: 0.55, organic: 1.1, sway: 1, baseOcclusion: 0.38, gradRange: [0.05, 0.9] }),
  rod: makeFlesh({ instanced: true, roughness: 0.7, clearcoat: 0.05, clearcoatRoughness: 0.6, sheen: 0.1, glow: 1.6, inner: 0.5, organic: 0.9, sway: 1, baseOcclusion: 0.4, gradRange: [0.1, 0.92] }),
  hair: makeFlesh({ instanced: true, roughness: 0.6, clearcoat: 0.1, clearcoatRoughness: 0.5, sheen: 0.1, glow: 2, sway: 1, height: 11, baseOcclusion: 0.3, gradRange: [0.2, 0.95] }),
  drum: makeFlesh({ instanced: true, singleSphere: true, singleHead: 0.3, roughness: 0.6, clearcoat: 0.12, clearcoatRoughness: 0.45, sheen: 0.06, glow: 1.6, sway: 0, baseOcclusion: 0.7, gradRange: [0, 1] }),
  // Scales held by their root (archetypes/ecailles.ts): satin, a broad soft highlight, their thin
  // free edge pale where the light crosses it (lip). Placed clear of each other by construction,
  // lifting and settling about their root together (flap): neither simulated nor fitted, so they
  // are in neither table below.
  scale: shingleFlesh(0.5),
  scaleP: shingleFlesh(0.25),
  scaleK: shingleFlesh(0.2),
  fingerS: fingerFlesh(FINGER.fingerS),
  finger: fingerFlesh(FINGER.finger),
  fingerL: fingerFlesh(FINGER.fingerL),
};

/**
 * Flexible kinds are simulated. height: geometry height in instance-scale units. Collision
 * capsule radii in widths, matching the drawn profiles of primitives.ts: shaft radius, head
 * radius, and the stretch of the length (0..1) over which the head swells.
 */
export interface Shape { height: number; shaft: number; head: number; headStart: number; headEnd: number }
const clubShape = (h: number): Shape => ({ height: h, shaft: 0.15, head: 0.5, headStart: 1 - 1 / h, headEnd: 1 - 0.5 / h });
export const DYNAMIC: Partial<Record<Kind, Shape>> = {
  straw: { height: 1, shaft: 0.5, head: 0.5, headStart: 0, headEnd: 1 },
  // (Narrow root, full width at the mouth.)
  cup: { height: 1, shaft: 0.2, head: 0.5, headStart: 0.58, headEnd: 1 },
  // The shaft is drawn 0.15 wide at the root and 0.25 at the neck; stems stand at least half a
  // width apart, so a 0.19 capsule keeps the drawn shapes clear of each other.
  trumpet: { height: 1, shaft: 0.14, head: 0.4, headStart: 0.62, headEnd: 0.98 },
  clubLong: clubShape(6.5),
  clubShort: clubShape(2.6),
  bristle: { height: 1, shaft: 0.5, head: 0.45, headStart: 0, headEnd: 1 },
  // (The disc is thin, but as a ball the fur parts around it whichever way it faces.)
  paddle: { height: 2.2, shaft: 0.1, head: 0.5, headStart: 0.5, headEnd: 0.75 },
  fingerS: fingerShape(FINGER.fingerS),
  finger: fingerShape(FINGER.finger),
  fingerL: fingerShape(FINGER.fingerL),
  spine: { height: 1, shaft: 0.5, head: 0.27, headStart: 0, headEnd: 1 },
  rod: { height: 1, shaft: 0.38, head: 0.5, headStart: 0.35, headEnd: 0.95 },
  hair: { height: 11, shaft: 0.18, head: 0.5, headStart: 1 - 1 / 11, headEnd: 1 - 0.5 / 11 },
};

/** Rigid kinds as spheres: centre along the instance axis (in heights) and radius (in widths). */
export const RIGID: Partial<Record<Kind, { centre: number; radius: number; dominant?: boolean }>> = {
  bead: { centre: 0.32, radius: 0.5 },
  pearl: { centre: 0.32, radius: 0.5 },
  grain: { centre: 0.32, radius: 0.5 },
  coin: { centre: 0, radius: 0.47, dominant: true },
  drum: { centre: 0.3, radius: 0.5, dominant: true },
};
