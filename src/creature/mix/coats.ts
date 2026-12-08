import * as THREE from 'three';
import { anyPerpendicular, jitterDir, lerpColor, UP, type Builder, type SurfacePoint } from '../builder';
import { FINGER } from '../kinds';
import type { Probe } from './forms';

/**
 * Coats for the hybrids (archetypes/hybride.ts): the elements of the archetypes, each grown the
 * way its archetype grows it but on any body. A coat places one element (or none) at a root of
 * the scatter; the scatter is sown at each coat's own spacing, in units of the hybrid's `u`.
 */
export type CoatKind = 'fingers' | 'spines' | 'fur' | 'straws' | 'beads' | 'rods' | 'cups' | 'heap' | 'knobs' | 'drums' | 'scales' | 'frills';

/** A coat's colours: its main tone, a second one, a light accent, and the deep one of the roots. */
export interface Tones {
  main: THREE.Color;
  second: THREE.Color;
  accent: THREE.Color;
  deep: THREE.Color;
}

export interface Site extends SurfacePoint {
  probe: Probe;
  /** 1 well inside the coat's zone, falling to 0 on its border with another coat. */
  inside: number;
  /** Room for an element h long (Form.open). */
  open(h: number): number;
}

export interface Coat {
  /** Spacing of the roots, in u. */
  spacing: number;
  /** Rough height of the coat, in u (for the coat depth and the room asked for). */
  height: number;
  /** Simulated (flexible) elements, or only rigid ones. */
  flexible: boolean;
  place(b: Builder, site: Site, u: number, size: number, tones: Tones): void;
}

const white = new THREE.Color(1, 1, 1);
/** Shorter near a border: tall elements of one coat must not reach over the next. */
const edge = (site: Site) => 0.55 + 0.45 * site.inside;

export const COATS: Record<CoatKind, Coat> = {
  // Overlapping scales (ecailles): laid apart, after the other coats (mix/scales.ts).
  scales: {
    spacing: 2.3,
    height: 0.8,
    flexible: false,
    place() {},
  },
  // The volants' coat: ruffled frills standing on the body (mix/frills.ts, laid apart), and
  // between them a short fuzz of fine spines, pale at the tips.
  frills: {
    spacing: 0.8,
    height: 1.6,
    flexible: true,
    place(b, site, u, size, t) {
      const { rng } = b, { p, n, nearest } = site;
      const s = 0.8 * u;
      const tone = b.vary(lerpColor(t.second, t.deep, 0.02 + 0.2 * (0.5 + 0.5 * b.fbm(p, 0.45, 9))), 0.02);
      const w = Math.min(s * 0.82, nearest * 0.9);
      b.add('spine', p.clone().addScaledVector(n, -s * 0.15), jitterDir(n, 0.08, rng), anyPerpendicular(n, rng), w, s * 1.9 * rng.range(0.8, 1.1) * (0.55 + 0.45 * size) * edge(site), lerpColor(tone, t.deep, 0.12), lerpColor(tone, white, 0.6), 1, rng.range(-0.04, 0.04), undefined, lerpColor(t.deep, tone, 0.6));
    },
  },
  // Fat milky fingers with round tips (anemone): one tone root to tip, the colour from within.
  fingers: {
    spacing: 1.75,
    height: 5,
    flexible: true,
    place(b, site, u, size, t) {
      const { rng } = b, { p, n, nearest } = site;
      const s = 1.75 * u;
      const open = site.open(s * 3.5 * size);
      const w = Math.min(s * (0.55 + 0.45 * open) * 1.1, nearest) * 0.95;
      const pick = rng();
      const rel = pick < 0.18 ? rng.range(1.7, 2.3) : pick < 0.88 ? rng.range(2.8, 3.8) : rng.range(4.2, 5);
      const reach = w * rel * (0.6 + 0.4 * open) * Math.min(size, 1.1) * edge(site);
      const want = THREE.MathUtils.clamp(reach / w, 1.6, 4.6);
      const kind = want < 2.8 ? 'fingerS' : want < 3.95 ? 'finger' : 'fingerL';
      const girth = w * rng.range(0.9, 0.98);
      const milk = b.vary(lerpColor(t.main, white, 0.3), 0.015).multiplyScalar(0.86);
      b.add(kind, p.clone().addScaledVector(n, -s * 0.15), jitterDir(n, 0.1 * open, rng), anyPerpendicular(n, rng), girth, (girth * want) / FINGER[kind], milk, milk, 1, rng.range(-0.09, 0.09) * open, undefined, lerpColor(t.accent, white, 0.6));
    },
  },
  // Fat tapering spines (urchin): long round each crown, short in its eye.
  spines: {
    spacing: 1.05,
    height: 5,
    flexible: true,
    place(b, site, u, size, t) {
      const { rng } = b, { p, n, nearest } = site;
      const s = 1.05 * u;
      const reach = s * 6 * size;
      const open = site.open(reach);
      const eye = THREE.MathUtils.smoothstep(site.probe.crown, 0.72, 0.95), ring = THREE.MathUtils.smoothstep(site.probe.crown, 0.25, 0.6) * (1 - eye);
      const len = s * (3.5 + 2.2 * ring - 1.2 * eye) * rng.range(0.88, 1.08) * (0.3 + 0.7 * open) * size * edge(site);
      const zone = THREE.MathUtils.smoothstep(0.5 + 0.7 * b.fbm(p, 0.5, 11) + 0.35 * eye, 0.35, 0.7);
      const tone = b.vary(lerpColor(t.main, t.second, zone), 0.02);
      const w = Math.min(s * 0.86, nearest * 0.9) * (0.62 + 0.38 * open);
      b.add('spine', p.clone().addScaledVector(n, -s * 0.15), jitterDir(n, 0.07 * open, rng), anyPerpendicular(n, rng), w, len, lerpColor(tone, t.deep, 0.22), lerpColor(tone, white, 0.34), 1, rng.range(-0.03, 0.03) * open, undefined, lerpColor(t.deep, tone, 0.4));
    },
  },
  // Fur of mixed lengths (pompom), a few discs on stalks standing in it.
  fur: {
    spacing: 1,
    height: 8,
    flexible: true,
    place(b, site, u, size, t) {
      const { rng } = b, { p, n } = site;
      const s = u;
      const open = site.open(s * 8 * size);
      if (rng.chance(0.022) && open > 0.7 && site.inside > 0.6) {
        const d = s * rng.range(3.2, 5) * (0.5 + 0.5 * open);
        b.addUniform('paddle', p, jitterDir(n, 0.25 * open, rng), anyPerpendicular(n, rng), d * (0.7 + 0.3 * size), b.vary(lerpColor(t.accent, t.second, 0.4), 0.04), b.vary(t.accent, 0.04), 0.5, rng.range(-0.1, 0.1));
        return;
      }
      const pick = rng();
      const len = s * (pick < 0.2 ? rng.range(3.5, 5.5) : pick < 0.9 ? rng.range(5.5, 8.5) : rng.range(9, 10.5)) * (0.8 + 0.25 * b.n3(p, 1.4, 3)) * open * (0.4 + 0.6 * size) * edge(site);
      const base = b.vary(t.main, 0.02);
      b.add('bristle', p, jitterDir(n, 0.07 * open, rng), anyPerpendicular(n, rng), s * rng.range(0.55, 0.7) * (0.6 + 0.4 * open), len, base.clone().multiplyScalar(0.92), base, 0.9, rng.range(-0.05, 0.05));
    },
  },
  // Open straws (straws), a band of colour running over them.
  straws: {
    spacing: 1.35,
    height: 4,
    flexible: true,
    place(b, site, u, size, t) {
      const { rng } = b, { p, n, gap, nearest } = site;
      const s = 1.35 * u;
      const open = site.open(s * 3 * size);
      const band = THREE.MathUtils.smoothstep(Math.sin(p.y * 2.1 + 2.4 * b.fbm(p, 0.45, 2)), -0.1, 0.1);
      const zone = b.vary(lerpColor(t.main, t.second, band), 0.05);
      const len = s * rng.range(2.4, 3.4) * (0.5 + 0.5 * open) * size * edge(site);
      const bend = rng.range(-0.05, 0.05);
      const w = Math.min(nearest * 0.88, gap * 0.86) * rng.range(0.96, 1) - Math.abs(bend) * len * 0.5;
      b.add('straw', p.clone().addScaledVector(n, -s * 0.3), jitterDir(n, 0.06, rng), anyPerpendicular(n, rng), w, len, zone.clone().multiplyScalar(0.6), lerpColor(zone, t.accent, 0.15), 0.8, bend, undefined, zone.clone().multiplyScalar(0.25));
    },
  },
  // Pastel beads paving the skin, ball-tipped tentacles rising from it here and there (helix).
  beads: {
    spacing: 1,
    height: 1.5,
    flexible: true,
    place(b, site, u, size, t) {
      const { rng } = b, { p, n, gap } = site;
      const s = u;
      const z = THREE.MathUtils.clamp(0.5 + 0.6 * b.fbm(p, 0.7, 4), 0, 1);
      const zc = lerpColor(t.main, t.second, THREE.MathUtils.smoothstep(z, 0.45, 0.6));
      // Ball-tipped tentacles all over the coat, thickest on the crowns, as the helix has them
      // along its edge (about one point in five): they are what tells the coat among taller ones,
      // whose zone the paving alone hides under their lean. (Only on the crowns, well inside the
      // zone, they were a few dozen, and none in a zone the crowns missed.)
      const rise = (0.1 + 0.25 * THREE.MathUtils.smoothstep(site.probe.crown, -0.2, 0.7)) * THREE.MathUtils.smoothstep(site.inside, 0.15, 0.5);
      if (rng.chance(rise)) {
        const dir = jitterDir(n.clone().addScaledVector(UP, rng.range(-0.3, 0.3)).normalize(), 0.15, rng);
        b.addUniform(rng.chance(0.3) ? 'clubShort' : 'clubLong', p, dir, UP, s * rng.range(0.8, 1.2) * size * edge(site) * site.open(s * 6), b.vary(lerpColor(t.deep, t.main, 0.5), 0.03), b.vary(t.accent, 0.03), 1, rng.range(-0.25, 0.25));
        return;
      }
      const base = b.vary(zc, 0.035);
      b.addUniform('bead', p.clone().addScaledVector(n, -s * 0.12), n, anyPerpendicular(n, rng), gap * rng.range(1.12, 1.25), base, base.clone().lerp(t.accent, 0.35), 0.9);
    },
  },
  // Thick pale rods, cut square at the end (chenille).
  rods: {
    spacing: 1.1,
    height: 4.5,
    flexible: true,
    place(b, site, u, size, t) {
      const { rng } = b, { p, n, nearest } = site;
      const s = 1.1 * u;
      const open = site.open(s * 4 * size);
      const tone = b.vary(t.main, 0.015);
      const w = Math.min(s * 1.05, nearest * 0.95);
      b.add('rod', p.clone().addScaledVector(n, -s * 0.15), jitterDir(n, 0.06, rng), anyPerpendicular(n, rng), w, s * rng.range(3.2, 4.4) * (0.45 + 0.55 * open) * size * edge(site), lerpColor(tone, t.second, 0.4), lerpColor(tone, white, 0.3), 1, rng.range(-0.04, 0.04), undefined, lerpColor(t.second, t.deep, 0.3));
    },
  },
  // Ruffled trumpets, pale outside and dark inside (medusa's crown, chenille's belly).
  cups: {
    spacing: 2.3,
    height: 5,
    flexible: true,
    place(b, site, u, size, t) {
      const { rng } = b, { p, n, nearest } = site;
      const s = u;
      const w = Math.min(nearest, s * 2.6) * rng.range(1.15, 1.35);
      const open = site.open(w * 2.5);
      const inside = new THREE.Color(t.deep.r * 0.45, t.deep.g * 0.55, t.deep.b * 0.6);
      b.add('trumpet', p.clone().addScaledVector(n, -s * 0.1), jitterDir(n, 0.14, rng), anyPerpendicular(n, rng), w, w * rng.range(1.9, 3) * (0.6 + 0.4 * size) * (0.5 + 0.5 * open) * edge(site), b.vary(lerpColor(t.main, white, 0.4), 0.02), b.vary(lerpColor(t.accent, t.deep, rng.range(0, 0.35)), 0.03), 1, rng.range(-0.08, 0.08), undefined, inside);
    },
  },
  // A heap of little flared cups (trompe).
  heap: {
    spacing: 1.5,
    height: 2.5,
    flexible: true,
    place(b, site, u, size, t) {
      const { rng } = b, { p, n, nearest, gap } = site;
      const s = 1.5 * u;
      const w = Math.min(nearest * 0.95, gap) * rng.range(0.95, 1.05);
      const open = site.open(w * 2);
      const tone = b.vary(lerpColor(t.main, t.second, rng.range(0, 0.4)), 0.03);
      b.add('cup', p.clone().addScaledVector(n, -s * 0.15), jitterDir(n, 0.12, rng), anyPerpendicular(n, rng), w, w * rng.range(1.1, 1.7) * (0.6 + 0.4 * open) * (0.7 + 0.3 * size), lerpColor(tone, t.deep, 0.3), lerpColor(tone, white, 0.25), 0.8, 0, undefined, lerpColor(t.deep, tone, 0.25));
    },
  },
  // Little knobbed twigs (dendrite), sparse, over a crust of polyps (the understory).
  knobs: {
    spacing: 1.8,
    height: 2,
    flexible: true,
    place(b, site, u, size, t) {
      const { rng } = b, { p, n } = site;
      const s = 1.8 * u;
      const c = lerpColor(t.main, t.second, THREE.MathUtils.smoothstep(site.probe.along, 0.2, 0.9));
      b.addUniform('clubShort', p, jitterDir(n.clone().addScaledVector(UP, 0.3).normalize(), 0.3, rng), UP, s * rng.range(0.5, 0.75) * size * (0.6 + 0.4 * edge(site)) * site.open(s * 1.5), b.vary(c, 0.03), b.vary(lerpColor(c, t.accent, 0.3), 0.03), 0.9, rng.range(-0.3, 0.3));
    },
  },
  // Stacks of discs of all sizes among beads (arche).
  drums: {
    spacing: 1.3,
    height: 1.2,
    flexible: false,
    place(b, site, u, _size, t) {
      const { rng } = b, { p, n, gap } = site;
      const s = 1.3 * u;
      const tone = b.vary(lerpColor(t.main, t.second, rng.range(0, 0.5)), 0.03);
      if (rng.chance(0.45)) b.addUniform('drum', p.clone().addScaledVector(n, -s * 0.05), jitterDir(n, 0.08, rng), anyPerpendicular(n, rng), gap * rng.range(1.05, 1.6), lerpColor(tone, t.deep, 0.25), lerpColor(tone, white, 0.25), 0.8);
      else b.addUniform('bead', p.clone().addScaledVector(n, -s * 0.12), n, anyPerpendicular(n, rng), gap * rng.range(1.05, 1.2), tone, lerpColor(tone, t.accent, 0.3), 0.9);
    },
  },
};
