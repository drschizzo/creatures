import { SHOTS, type Shot } from './shots';

/**
 * Comparison with a frame of the film (#ref=straws): fixed creature and camera, 16:9 viewport,
 * the reference laid over the render and revealed by a vertical wipe (C cycles wipe → reference
 * only → render only).
 */
export const shot: Shot | null = SHOTS[new URLSearchParams(location.hash.slice(1)).get('ref') ?? ''] ?? null;
export const compare = { split: 0.5 };

const refImage = document.createElement('img');
if (shot) {
  refImage.src = shot.image;
  refImage.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;z-index:5;object-fit:fill';
  document.body.appendChild(refImage);
}

export function layoutCompare(w: number, h: number) {
  refImage.style.width = `${w}px`;
  refImage.style.height = `${h}px`;
  refImage.style.clipPath = `inset(0 ${(1 - compare.split) * 100}% 0 0)`;
}

export function cycleCompare() {
  compare.split = compare.split > 0.99 ? 0 : compare.split < 0.01 ? 0.5 : 1;
}
