import { Color } from 'three';

/**
 * Colour schemes picked by eye from the reference film. Roles are generic so any archetype can
 * use any scheme: p1 main light colour, p2 secondary (bands, zones), p3 saturated accent / tips,
 * p4 deep colour. Authored in sRGB, converted to linear by three.
 */
export interface Palette {
  p1: Color;
  p2: Color;
  p3: Color;
  p4: Color;
  bg: Color;
  bgEdge: Color;
  dark: boolean;
}

type Hex = { p1: string; p2: string; p3: string; p4: string; bg: string; bgEdge: string };

const DEFS: Record<string, Hex> = {
  lavande: { p1: '#ebe9e6', p2: '#dde8d8', p3: '#b0add3', p4: '#4a3352', bg: '#dcdee0', bgEdge: '#b3b7bc' },
  corail: { p1: '#ff9e66', p2: '#f2674f', p3: '#ffd6a6', p4: '#2c3242', bg: '#16181c', bgEdge: '#040507' },
  orange: { p1: '#f18d36', p2: '#5f9482', p3: '#ffd49c', p4: '#2a2622', bg: '#c9cfd2', bgEdge: '#9ea6a8' },
  pastel: { p1: '#efeaf2', p2: '#78c9a2', p3: '#a487dd', p4: '#e3d76e', bg: '#141618', bgEdge: '#030405' },
  cobalt: { p1: '#f3efe9', p2: '#b4d487', p3: '#1d3fd8', p4: '#0c1a5e', bg: '#e3e5e7', bgEdge: '#bec2c7' },
  // Film 0:54 (yellow and mint spines), 1:18 (teal balls, cream crowns, yellow skirts), 0:41 (jade arch).
  citron: { p1: '#f2de6e', p2: '#c4ecd0', p3: '#f6f0cf', p4: '#c98a2b', bg: '#2c2b32', bgEdge: '#1a1a20' },
  lagon: { p1: '#f1e8d2', p2: '#6fcfc0', p3: '#e7b955', p4: '#b85a43', bg: '#2c2c33', bgEdge: '#1a1b21' },
  jade: { p1: '#b9dba6', p2: '#9ccf95', p3: '#dcefcd', p4: '#5e9468', bg: '#444b4e', bgEdge: '#2b2f32' },
  // Film 0:12 (coral fur, cream and violet frills), 0:58 (nacre scales, charcoal and moss beads).
  corolle: { p1: '#f6dea4', p2: '#f2837a', p3: '#a878cf', p4: '#c4303c', bg: '#d9dcde', bgEdge: '#aeb3b8' },
  nacre: { p1: '#f1e7d6', p2: '#6f8c2c', p3: '#f0d9de', p4: '#2a2632', bg: '#d6dbdc', bgEdge: '#aab1b3' },
  // Film 0:14 (cream tubes and collar, pink ribbed neck, violet fringe, orange throat).
  calice: { p1: '#f1e6d3', p2: '#f3b4a8', p3: '#8f68cc', p4: '#e2452a', bg: '#d2d6d7', bgEdge: '#a9afb1' },
  peche: { p1: '#f5ece2', p2: '#f2b199', p3: '#7458c6', p4: '#c4523f', bg: '#dfe0e2', bgEdge: '#b8bcc0' },
};

const DARK = new Set(['corail', 'pastel', 'citron', 'lagon', 'jade']);

export const PALETTE_NAMES = Object.keys(DEFS);

/** The palette's colours as authored (sRGB hex), for the interface's swatches. */
export function paletteSwatch(name: string): Hex & { dark: boolean } {
  return { ...(DEFS[name] ?? DEFS.lavande), dark: DARK.has(name) };
}

export function getPalette(name: string): Palette {
  const def = DEFS[name] ?? DEFS.lavande;
  return {
    p1: new Color(def.p1),
    p2: new Color(def.p2),
    p3: new Color(def.p3),
    p4: new Color(def.p4),
    bg: new Color(def.bg),
    bgEdge: new Color(def.bgEdge),
    dark: DARK.has(name),
  };
}
