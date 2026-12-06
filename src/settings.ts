/**
 * Render settings: lighting, screen-space passes, lens and grade. One plain object, edited by the
 * GUI and by `creatureDebug.render`, overridden per shot (shots.ts) and applied every frame
 * (stage.ts for the lights, pipeline.ts for the passes).
 */
export const render = {
  // Exposure stays at 1 so the backdrop comes out exactly as painted; the lights carry the level.
  // (The owner's settings in the panel, 2026-12-06 evening: exposure 0.72, keyLight 6, keySize
  // 2.31, sssAmbient 0.2, backLight 0.77, ao 1.16, and translucency 0.48 / light through 0.87 in
  // flesh.ts. Before: 0.83, 14, 1.1, 0, 0.15, 1.5, and 0.45 / 0.7 — a softer, wider key at less
  // than half the level, with some fill and rim back.)
  exposure: 0.72,
  // (2026-12-06, the owner: "trop plat, rendu démo 3D". With the key off the picture hardly
  // changed: ambient light, bounce and the shadowless back light each lit it nearly as much. The
  // key is now the light of the picture — close, so that it falls off across the creature, with
  // nearly full shadows — and the rest is fill. Before: environment 0.24, keyLight 5.54,
  // keyDistance 8, shadow 0.38, directOcc 0.47, backLight 2.5 then 3.2, ao 1.3, gi 1.78,
  // vignette 0.04, and uSssAmbient 0.66 in flesh.ts.)
  // (Second cut the same day, the owner finding the ambient still too strong: environment 0.07,
  // sssAmbient 0.18, gi 0.8, backLight 1.8 before it.)
  // (Third cut, same request again: environment 0.03, sssAmbient 0.05, gi 0.6, backLight 0.6,
  // shadow and directOcc 0.9, keyLight 12, keySize 1.55 before it.)
  environment: 0.008,
  keyLight: 6,
  // Key soft box: direction from the subject and distance (closer = stronger top-to-bottom falloff).
  // (Was (-4.5, 6.2, 3.2) at 8, then (-3.5, 6.5, 2.5): from the side now, at the owner's request,
  // so that forms turn from a lit flank to a dark one.)
  keyX: -6,
  keyY: 4,
  keyZ: 2.5,
  keyDistance: 4.5,
  // Cone half-angle and aim height: a narrow cone aimed high lets the lower parts fall into shadow.
  keyAngle: 0.75,
  keyTargetY: 0,
  // Half-size of the soft box, in world units: larger = softer, wider penumbrae.
  keySize: 2.31,
  shadow: 1,
  // Ambient light scattered by the flesh itself (flesh.ts, uSssAmbient): an even glow, the
  // milkiness of a white studio. (0.66 until the lighting was rebuilt round the key.)
  sssAmbient: 0.2,
  // How much the baked visibility (folds, crevices) also dims the direct light.
  directOcc: 1,
  // (A rim: the flesh shader only lets it light outlines and what looks towards it.)
  backLight: 0.77,
  ao: 1.16,
  // Screen-space indirect light: strength, reach (world units), assumed thickness of surfaces.
  gi: 0.25,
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
  vignette: 0.22,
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
