import type { CreatureParams } from './creature';

/**
 * Reference shots from the film, reproduced with a fixed creature and camera, to compare
 * frame against frame (open with #ref=<name>). Frames are in public/ref.
 */
export interface Shot {
  image: string;
  params: Partial<CreatureParams>;
  camera: { position: [number, number, number]; target: [number, number, number]; fov: number };
  /** Overrides of the render settings (lighting) for this shot. */
  render?: Record<string, number>;
}

export const SHOTS: Record<string, Shot> = {
  straws: {
    image: 'ref/straws.png',
    // (density … lumpiness: the general defaults the shot was fitted with.)
    // Denser since the creature was made smaller and the camera moved in.
    params: { seed: 55, archetype: 'straws', palette: 'orange', density: 1.6, elementSize: 1, lumpiness: 1 },
    // (Closer and lower since the creature was made shorter and smaller, four folds instead of five:
    // its lower edge now sits near the bottom of the frame, where the film's columns run on out of it.)
    camera: { position: [0.13, 2.29, 4.97], target: [0.13, 0.05, 0.2], fov: 20 },
    // (Environment 0.06 and occlusion 1.5 while the flesh had an ambient glow of its own; with the
    // physical subsurface model only, 2026-12-07, 0.3 and 0.8: lit orange value 0.46 → 0.56
    // against the film's 0.66, mean |diff| 61 → 57.)
    // (exposure … backdropX: the general defaults the shot was lit under, before they became the owner's.)
    // (2026-12-08, lighting pass: the key nearer (4.5 → 3.2), aimed higher (0 → 1) in a narrower cone
    // (0.75 → 0.55), level 17 → 21: the crowns stay lit and the walls fall off towards the foot as
    // in the film. Creature luminance by bands of a fifth of the frame, top to bottom: film 171 /
    // 129 / 68 / 45 / 47, before 166 / 135 / 91 / 76 / 69, now 167 / 119 / 79 / 64 / 53; mean
    // |diff| 60 / 64 / 65 → 59 / 57 / 55.)
    render: { studioYaw: 0, exposure: 1.0, sssAmount: 0.75, vignette: 0.14, backdropX: 0.5, aperture: 1.0, keyX: -1, keyY: 8, keyZ: 0.4, keyDistance: 3.2, keyTargetY: 1, keyAngle: 0.55, keyLight: 21, environment: 0.3, backLight: 0.6, shadow: 1.0, keySize: 1.2, ao: 0.8, gi: 1.78,
      // Grade fitted on the film frame (tools/fitgrade.py --colours): blacker reds, a blue floor
      // in the shadows (the film's dark oranges are less saturated than ours), backdrop unchanged.
      gradeSlopeR: 1.046, gradeSlopeG: 1.015, gradeSlopeB: 0.995, gradeOffsetR: -0.027, gradeOffsetG: -0.006, gradeOffsetB: 0.04, gradePowerR: 0.977, gradePowerG: 0.999, gradePowerB: 1.152,
      // Film look fitted on this frame (post/finish.ts).
      lookDensity: 1.03, lookContrast: 1.45, lookPivot: 0.555, lookBlack: -0.06, lookRolloff: 0.5, gradeSat: 1.08 },
  },
  anemone: {
    image: 'ref/anemone.png',
    params: { seed: 7, archetype: 'anemone', palette: 'cobalt', density: 1.45, elementSize: 1.5, lumpiness: 1.75 },
    // Close-up on one bud, the creature running out of frame to the right and below.
    camera: { position: [-0.9, 1.9, 6.4], target: [-0.35, 0.7, 0], fov: 20 },
    // The milky, evenly lit look this shot was fitted under (the general defaults until 2026-12-06,
    // when they were rebuilt round a close key): the film's white fingers have hardly any shade.
    // Refitted 2026-12-07 for the physical subsurface model of the fingers (docs/SSS-PLAN.md): the
    // hand-made glow no longer lifts their shadows, so the screen-space occlusion, which a body
    // that carries light under its surface would not show this dark, is halved, the key is softer
    // and the back light stronger. (Was: environment 0.24, keyLight 5.54, backLight 2.5, ao 1.3,
    // subsurface blur 0.03 / 0.53 from the general defaults.)
    // (keyLight 3 and backLight 3.5 until the occlusion was confined to ambient light, 2026-12-07:
    // the lit fingers came out brighter by that much.)
    // (2026-12-08: the back light now casts a shadow and no longer fills the front of the fingers;
    // key 2.4 → 4, environment 0.3 → 0.45 bring the tones back: 10/30/50/70/90/98 % 73 / 136 /
    // 170 / 184 / 201 / 213 against the film's 72 / 135 / 167 / 186 / 195 / 215.)
    render: { studioYaw: 0, exposure: 0.83, environment: 0.45, keyLight: 4, keyX: -4.5, keyY: 6.2, keyZ: 3.2, keyDistance: 8, shadow: 0.38, backLight: 3, ao: 0.5, gi: 1.78, vignette: 0.04, keySize: 1.55, sssRadius: 0.06, sssAmount: 0.7,
      // Film look fitted on this frame (post/finish.ts).
      lookDensity: 0.935, lookContrast: 1.6, lookPivot: 0.65, lookBlack: 0.024, gradeSat: 0.8 },
  },
};
