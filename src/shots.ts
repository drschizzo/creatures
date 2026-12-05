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
    image: '/ref/straws.png',
    params: { seed: 55, archetype: 'straws', palette: 'orange' },
    camera: { position: [0.13, 3.4, 6.8], target: [0.13, 0.3, 0.2], fov: 20 },
    // Little ambient light and full occlusion: with the milky defaults the slots between the
    // sheets only go dark if nothing but the key reaches them.
    render: { aperture: 1.0, keyX: -1, keyY: 8, keyZ: 0.4, keyDistance: 4.5, keyLight: 17, environment: 0.06, backLight: 0.6, shadow: 1.0, keySize: 1.2, directOcc: 1.0, ao: 1.5, backlit: 0.8 },
  },
  crest: {
    image: '/ref/crest.png',
    params: { seed: 3, archetype: 'crest', palette: 'lavande' },
    camera: { position: [1.3, 0.75, 2.2], target: [0.1, 0.55, 0], fov: 20 },
    // Soft but directional: a broad key carries the level, the ambient is kept low so the valleys
    // between mounds and the inside of the cups fall off as in the film.
    render: { environment: 0.2, keyLight: 10.5, ao: 1.3, aperture: 1.1, keySize: 1.6, shadow: 1.0, directOcc: 0.95 },
  },
};
