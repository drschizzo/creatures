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
  // (0.72 until the physical subsurface model, 2026-12-07; see environment. Then 0.85; 1 puts the
  // light backdrop at the film's level, (175, 179, 184) against (178, 187, 192) on the trunk.)
  exposure: 1,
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
  // (2026-12-07, physical subsurface model, the hand-made terms gone: the studio has to light the
  // flesh itself. At 0.008 the trunk's heap of tubes, lit before by the flesh's own "ambient
  // glow", came out a dull grey; 0.4 with AO 0.7 brings it back to a pale cream.)
  // (2026-12-08: 0.5 and key 8 for a few hours, with a frontal key: the trunk's frills came out
  // washed out, median 179 where 143 before (owner: "zones complètement cramées"). Back to 0.4,
  // key 5.5 from higher and more in front, so the frills are lit across rather than through.)
  environment: 0.4,
  keyLight: 5.5,
  // Key soft box: direction from the subject and distance (closer = stronger top-to-bottom falloff).
  // (Was (-4.5, 6.2, 3.2) at 8, then (-3.5, 6.5, 2.5): from the side now, at the owner's request,
  // so that forms turn from a lit flank to a dark one.)
  // (2026-12-07: above and a little behind the subject, (-6, 4, 2.5) before. From the side and
  // in front the key shone straight down the trunk's throat; from above and behind it lights the
  // crowns and the throat glows by the light crossing its walls, as in the film.)
  // (2026-12-08: in the studio's frame now (studioYaw), the camera on +Z: high and on the left
  // side of the subject, a little in front, so that forms turn from a lit flank to a dark one.
  // (-2.5, 7, 3.5), three-quarter front, lit everything facing the lens flat. (-1, 7, -2) at 4.5
  // before, in the world frame, where the opening view's camera is on −Z: in front.)
  // (-6, 6, 1.5) for an hour: from the side, the trunk's bell throat fell into a hard dark wedge.
  keyX: -4.5,
  keyY: 6.2,
  keyZ: 3.2,
  keyDistance: 6,
  // Cone half-angle and aim height: a narrow cone aimed high lets the lower parts fall into shadow.
  keyAngle: 0.75,
  keyTargetY: 0,
  // Turn of the whole studio about the subject, radians (stage.ts, rig): it faces the opening view,
  // whose camera is on −Z (atan2(−4.23, −10.6)); 0 in the comparison shots. The key's X / Y / Z are
  // in the studio's frame, the camera on +Z.
  studioYaw: -2.76,
  // Half-size of the soft box, in world units: larger = softer, wider penumbrae.
  keySize: 2.31,
  shadow: 1,
  // Width of the penumbrae against the soft box's own (1 = physical, shadows.ts).
  shadowSoftness: 1,
  // Rim from behind and above right (stage.ts), with its own shadow: it outlines the silhouettes
  // and glows through thin parts. (0.77 while it had no shadow and lit the front as a fill; 5 for
  // an hour, 2026-12-08: from views facing it, it became a second, flat front light.)
  backLight: 2.5,
  ao: 0.7,
  // Screen-space indirect light: strength, reach (world units), assumed thickness of surfaces.
  gi: 0.25,
  giRadius: 0.89,
  giThickness: 0.255,
  // Screen-space subsurface scattering: radius in world units and amount.
  sssRadius: 0.03,
  sssAmount: 0.53,
  // Element-scale separation (post.ts): contact shadows towards the key, and how much the baked
  // visibility holds back the screen-space bounce. (Removed 2026-12-07 with the hand-made
  // translucency terms: sssAmbient, directOcc, backlit, crease, creaseRadius.)
  contact: 0.29,
  contactLength: 0.12,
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
  gradeSat: 0.97,
  // Film look (post/finish.ts), after the CDL; fitted on the film frames (2026-12-07). look 0 = off.
  look: 1,
  lookDensity: 1,
  lookContrast: 1.4,
  lookPivot: 0.57,
  lookKnee: 0.6,
  lookRolloff: 0.45,
  lookBlack: -0.045,
  lookShadowSat: 0.6,
  lookHighlightSat: 1.2,
  lookShadowHue: 155,
  lookShadowTint: 0.035,
  lookHighlightHue: 0,
  lookHighlightTint: 0.013,
  lookBalance: 0,
  soften: 0.4,
  autoRotate: false,
  animate: true,
};

export type RenderSettings = typeof render;
