import * as THREE from 'three';

/**
 * Pre-integrated multiple scattering (docs/SSS-PLAN.md, revised order): the diffusion profile of
 * Burley / Christensen with the single-scattering part taken out, R_n(r) = R(r) − α R_1(r)
 * (Zhang & d'Eon 2025: single scattering is worked out exactly elsewhere, counting it twice
 * oversaturates and brightens), integrated round a ring of radius ρ mean free paths under a light
 * at cos θ to the normal (Penner 2011, pre-integrated skin shading).
 *
 * Texel (u, v), channel k: A_n(α_k) · ∫ max(cos(θ + x), 0) K(2ρ sin|x/2|) dx / ∫ K(2ρ sin|x/2|) dx,
 * K being R_n integrated along the axis (cylinderKernel),
 * u = (cos θ + 1) / 2, v = log(ρ / RHO_MIN) / log(RHO_MAX / RHO_MIN) within block k >> 2,
 * channel k & 3, α_k = 1 − SS_ALPHA_T[k]².
 * A_n is the albedo of the multiple-scattering part alone. Shaded radiance is E · texel / π.
 * Far from the light's edge on a broad part (ρ large) it is Lambert with albedo A_n; on a part
 * thin against the mean free path it tends to the same value whatever the angle.
 */
export const RHO_MIN = 0.05;
export const RHO_MAX = 40;
/**
 * The eight single-scattering albedos the table holds, as √(1 − α), in two blocks of four rows
 * stacked vertically (the shader interpolates between them). (Four, from 0.316, until the arch:
 * a saturated colour's dark channels need α well under 0.9.)
 */
export const SS_ALPHA_T = [0.85, 0.6, 0.42, 0.3, 0.2, 0.12, 0.06, 0.02];
export const SS_ROWS = 48;

const SIZE_U = 64, SIZE_V = SS_ROWS;

/** Fitted multiple-scattering albedo of a slab (diffuse transmission, IOR 1.4), slide 29. */
function burleyA(alpha: number): number {
  const t = Math.sqrt(1 - alpha);
  return (1 - t) / (1.554 * t + 1);
}

function profileN(alpha: number) {
  const A = burleyA(alpha);
  const s = 1.85 - A + 7 * Math.abs(A - 0.8) ** 3;
  // ℓ = 1: distances are in mean free paths.
  return (r: number) => {
    const R = (A * s * (Math.exp(-s * r) + Math.exp(-s * r / 3))) / (8 * Math.PI * r);
    const R1 = (alpha * 0.0423281 * (Math.exp(-5.434 * r) + Math.exp(-1.8113 * r))) / r;
    // (Near r = 0 the two fits do not quite agree and the difference dips below zero: within
    // about a fifth of a mean free path R_1 is taken as at most 85 % of R. Clamped to zero
    // instead, a part thinner than that had no profile left and lit its far side.)
    return Math.max(R - R1, 0.15 * R);
  };
}

/** ∫ 2π r R_n(r) dr: the albedo left to multiple scattering. */
function albedoN(R: (r: number) => number): number {
  let sum = 0;
  const n = 4000, lo = Math.log(1e-4), hi = Math.log(60);
  for (let i = 0; i < n; i++) {
    const r = Math.exp(lo + ((i + 0.5) / n) * (hi - lo));
    sum += 2 * Math.PI * r * R(r) * r * ((hi - lo) / n);
  }
  return sum;
}

/**
 * The profile seen round a cylinder: what a line of the surface parallel to the axis, at chord
 * distance d, sends to the ring, K(d) = ∫ R(√(d² + z²)) dz. Integrated along the axis the 1/r of
 * the surface profile turns into a logarithm: round a thin part the light evens out, where the
 * ring alone kept a terminator at any size.
 */
function cylinderKernel(R: (r: number) => number): (d: number) => number {
  const n = 160, lo = Math.log(1e-4), hi = Math.log(100);
  const table = new Float64Array(n);
  const zs = 500, zlo = Math.log(1e-6), zhi = Math.log(80);
  for (let i = 0; i < n; i++) {
    const d = Math.exp(lo + (i / (n - 1)) * (hi - lo));
    let sum = 0;
    for (let k = 0; k < zs; k++) {
      const z = Math.exp(zlo + ((k + 0.5) / zs) * (zhi - zlo));
      sum += R(Math.sqrt(d * d + z * z)) * z * ((zhi - zlo) / zs);
    }
    table[i] = 2 * sum;
  }
  return (d: number) => {
    const f = Math.min(Math.max((Math.log(Math.max(d, 1e-4)) - lo) / (hi - lo), 0), 1) * (n - 1);
    const i = Math.min(Math.floor(f), n - 2);
    return table[i] + (table[i + 1] - table[i]) * (f - i);
  };
}

let lut: THREE.DataTexture | null = null;

export function multiScatterLut(): THREE.DataTexture {
  if (lut) return lut;
  const data = new Uint16Array(SIZE_U * SIZE_V * 2 * 4);
  const N = 720;
  SS_ALPHA_T.forEach((t, kk) => {
    const k = kk & 3, block = kk >> 2;
    const alpha = 1 - t * t;
    const R = profileN(alpha);
    const An = albedoN(R);
    const K = cylinderKernel(R);
    for (let j = 0; j < SIZE_V; j++) {
      const rho = RHO_MIN * Math.pow(RHO_MAX / RHO_MIN, j / (SIZE_V - 1));
      // Weights round the ring for this radius (shared by every angle).
      const w = new Float64Array(N), xs = new Float64Array(N);
      let tot = 0;
      for (let q = 0; q < N; q++) {
        const x = -Math.PI + ((q + 0.5) / N) * 2 * Math.PI;
        xs[q] = x;
        w[q] = K(2 * rho * Math.abs(Math.sin(x / 2)));
        tot += w[q];
      }
      for (let i = 0; i < SIZE_U; i++) {
        const theta = Math.acos(Math.min(1, Math.max(-1, (i / (SIZE_U - 1)) * 2 - 1)));
        let acc = 0;
        for (let q = 0; q < N; q++) acc += Math.max(Math.cos(theta + xs[q]), 0) * w[q];
        data[((block * SIZE_V + j) * SIZE_U + i) * 4 + k] = THREE.DataUtils.toHalfFloat((An * acc) / tot);
      }
    }
  });
  lut = new THREE.DataTexture(data, SIZE_U, SIZE_V * 2, THREE.RGBAFormat, THREE.HalfFloatType);
  lut.magFilter = lut.minFilter = THREE.LinearFilter;
  lut.wrapS = lut.wrapT = THREE.ClampToEdgeWrapping;
  lut.needsUpdate = true;
  return lut;
}
