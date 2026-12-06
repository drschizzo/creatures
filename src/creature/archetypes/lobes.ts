import * as THREE from 'three';
import { lobeField, type Lobe } from '../../geometry';
import { jitterDir, type Builder } from '../builder';

/**
 * Lobes for buildLobes: a core ball with buds growing out of it, each a short chain of shrinking
 * balls that wanders off its first direction — knobs, arms and shoulders instead of a sphere.
 * `reach` stretches the chains (the creature's "relief" slider feeds it).
 */
export function growLobes(b: Builder, core: number, buds: number, o: { size?: [number, number]; chain?: [number, number]; reach?: number; flat?: number } = {}): Lobe[] {
  const { rng } = b;
  const reach = (o.reach ?? 1) * (0.55 + 0.26 * b.p.lumpiness);
  const lobes: Lobe[] = [{ c: new THREE.Vector3(), r: core }];
  const dirs: THREE.Vector3[] = [];
  for (let i = 0; i < buds; i++) {
    let d = new THREE.Vector3();
    for (let tries = 0; tries < 30; tries++) {
      d = new THREE.Vector3(rng.range(-1, 1), rng.range(-1, 1) * (1 - (o.flat ?? 0)), rng.range(-1, 1)).normalize();
      if (dirs.every((e) => e.dot(d) < 0.55)) break;
    }
    dirs.push(d.clone());
    let r = core * rng.range(...(o.size ?? [0.45, 0.7]));
    const c = d.clone().multiplyScalar(core * 0.8);
    const n = rng.int(...(o.chain ?? [1, 3]));
    // The contraction runs from the core out along each chain.
    const chain = [new THREE.Vector3()];
    for (let k = 0; k < n; k++) {
      chain.push(c.clone());
      lobes.push({ c: c.clone(), r });
      d = jitterDir(d, 0.45, rng);
      c.addScaledVector(d, r * 0.95 * reach);
      r *= rng.range(0.7, 0.85);
    }
    b.addSpine(chain);
  }
  return lobes;
}

const _open = new THREE.Vector3();
/**
 * 1 on the open, convex parts of a lobed body, down to 0.4 in the valleys between lobes, where
 * elements `h` long from both sides would converge: there they must stand shorter and thinner.
 */
export function openness(lobes: Lobe[], p: THREE.Vector3, n: THREE.Vector3, h: number): number {
  const q = _open.copy(p).addScaledVector(n, h);
  return 1 - THREE.MathUtils.clamp((lobeField(lobes, q.x, q.y, q.z) - 0.24) * 1.8, 0, 0.6);
}
