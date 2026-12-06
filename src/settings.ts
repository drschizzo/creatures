/**
 * Render settings: lighting, screen-space passes, lens and grade. One plain object, edited by the
 * GUI and by `creatureDebug.render`, overridden per shot (shots.ts) and applied every frame
 * (stage.ts for the lights, pipeline.ts for the passes).
 */
export const render = {
  // Exposure stays at 1 so the backdrop comes out exactly as painted; the lights carry the level.
  exposure: 0.83,
  environment: 0.24,
  keyLight: 5.54,
  // Key soft box: direction from the subject and distance (closer = stronger top-to-bottom falloff).
  keyX: -4.5,
  keyY: 6.2,
  keyZ: 3.2,
  keyDistance: 8,
  // Cone half-angle and aim height: a narrow cone aimed high lets the lower parts fall into shadow.
  keyAngle: 0.75,
  keyTargetY: 0,
  // Half-size of the soft box, in world units: larger = softer, wider penumbrae.
  keySize: 1.55,
  shadow: 0.38,
  // How much the baked visibility (folds, crevices) also dims the direct light.
  directOcc: 0.47,
  backLight: 2.5,
  // (Above 1 on purpose: the value the owner's look was tuned with.)
  ao: 1.3,
  // Screen-space indirect light: strength, reach (world units), assumed thickness of surfaces.
  gi: 1.78,
  giRadius: 0.89,
  giThickness: 0.255,
  // Translucency against the backdrop (parts sticking out in front of it glow with its light).
  backlit: 1.18,
  // Screen-space subsurface scattering: radius in world units and amount.
  sssRadius: 0.03,
  sssAmount: 0.53,
  // Element-scale separation (post.ts): contact shadows towards the key, crease lines, and how
  // much the baked visibility holds back the screen-space bounce.
  contact: 0.29,
  contactLength: 0.12,
  crease: 0.3,
  creaseRadius: 0.012,
  giOcc: 0.35,
  aperture: 0.9,
  maxBlur: 16,
  grain: 0.041,
  vignette: 0.04,
  aberration: 0.002,
  // Where the backdrop is brightest, across the frame (0 = left edge, 1 = right edge).
  backdropX: 0.1,
  // Grade (post.ts FinishShader): slope / offset / power per channel and saturation, identity
  // here; each shot carries the values fitted on its film frame (tools/fitgrade.py).
  // (The owner's defaults keep the grade they were tuned under, 2026-12-06.)
  gradeSlopeR: 0.976, gradeSlopeG: 0.965, gradeSlopeB: 0.998,
  gradeOffsetR: -0.013, gradeOffsetG: -0.002, gradeOffsetB: 0.007,
  gradePowerR: 0.931, gradePowerG: 0.935, gradePowerB: 1.039,
  gradeSat: 1,
  autoRotate: false,
  animate: true,
};

export type RenderSettings = typeof render;
