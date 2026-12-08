import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createRng } from '../rng';
import { getPalette, PALETTE_NAMES } from '../palettes';
import type { FleshSet } from '../flesh';
import { waves, setRibbon, ribbonSpan } from '../waves';
import { CoatPhysics, type PhysicsElement } from '../physics';
import { bakeLighting, bakeSurface, type BakeItem } from '../bake';
import { Builder } from './builder';
import { fallbackSpine, pulseField } from './spine';
import { pruneFlexible, fitRigid } from './fit';
import { DYNAMIC, MATERIALS, PRIMS, PRIMS_LIGHT, RIGID, SHINGLE_KINDS, UNDERSTORY, type Kind } from './kinds';
import { ARCHETYPES, type Archetype, type Creature, type CreatureParams } from './types';
import { buildAnemone } from './archetypes/anemone';
import { buildDendrite } from './archetypes/dendrite';
import { buildHelix } from './archetypes/helix';
import { buildMedusa } from './archetypes/medusa';
import { buildPompom } from './archetypes/pompom';
import { buildStraws } from './archetypes/straws';
import { buildUrchin } from './archetypes/urchin';
import { buildChenille } from './archetypes/chenille';
import { buildArche } from './archetypes/arche';
import { buildVolants } from './archetypes/volants';
import { buildEcailles } from './archetypes/ecailles';
import { buildTrompe } from './archetypes/trompe';
import { buildHybride, composition } from './archetypes/hybride';
import { BODIES, ELEMENTS } from './mix/catalog';

export { understorySettings } from './builder';
export { pruneDebug } from './fit';
export { ARCHETYPES, DEFAULT_PARAMS, type Archetype, type Creature, type CreatureParams } from './types';

const PREFERRED_PALETTES: Record<Archetype, string[]> = {
  anemone: ['cobalt', 'cobalt', 'lavande'],
  straws: ['orange', 'orange', 'peche', 'cobalt'],
  helix: ['pastel', 'pastel', 'lavande'],
  pompom: ['cobalt', 'cobalt', 'peche'],
  dendrite: ['corail', 'corail', 'pastel'],
  medusa: ['lavande', 'pastel', 'peche', 'corail'],
  urchin: ['citron', 'citron', 'corail', 'pastel', 'peche'],
  chenille: ['lagon', 'lagon', 'pastel', 'citron', 'orange'],
  arche: ['jade', 'jade', 'lavande', 'citron'],
  volants: ['corolle', 'corolle', 'peche', 'lavande'],
  ecailles: ['nacre', 'nacre', 'peche', 'cobalt', 'calice', 'jade'],
  trompe: ['calice', 'calice', 'peche', 'corolle'],
  // (The palettes of the specimens its body and elements come from: see resolveArchetype.)
  hybride: [],
};

const BUILDERS: Record<Archetype, (b: Builder) => void> = {
  anemone: buildAnemone,
  straws: buildStraws,
  helix: buildHelix,
  pompom: buildPompom,
  dendrite: buildDendrite,
  medusa: buildMedusa,
  urchin: buildUrchin,
  chenille: buildChenille,
  arche: buildArche,
  volants: buildVolants,
  ecailles: buildEcailles,
  trompe: buildTrompe,
  hybride: buildHybride,
};

/**
 * Radius of curvature of the body at each vertex (the geometry's own units): the flesh shader
 * reads the body, locally, as a sphere that round (flesh.ts, ssSetup). Mean over the edges at
 * the vertex of how fast the normal turns, then smoothed twice over the neighbours. (It was
 * taken from screen-space derivatives of the normal, which are constant over a triangle: the
 * light scattered inside the body, and the place its shadow was read at, changed from one
 * triangle to the next, in dark and light facets along every rib of the trunk's neck.)
 */
function curvatureRadius(geo: THREE.BufferGeometry): Float32Array {
  const pos = geo.getAttribute('position').array, nor = geo.getAttribute('normal').array;
  const n = geo.getAttribute('position').count, index = geo.index?.array;
  const tris = index ? index.length / 3 : n / 3;
  const at = (t: number, k: number) => (index ? index[t * 3 + k] : t * 3 + k);
  let k = new Float32Array(n), sum = new Float32Array(n);
  const count = new Float32Array(n);
  for (let t = 0; t < tris; t++) {
    for (let e = 0; e < 3; e++) {
      const a = at(t, e) * 3, b = at(t, (e + 1) % 3) * 3;
      const dp = Math.hypot(pos[a] - pos[b], pos[a + 1] - pos[b + 1], pos[a + 2] - pos[b + 2]);
      if (dp < 1e-7) continue;
      const c = Math.hypot(nor[a] - nor[b], nor[a + 1] - nor[b + 1], nor[a + 2] - nor[b + 2]) / dp;
      k[a / 3] += c;
      k[b / 3] += c;
      count[a / 3]++;
      count[b / 3]++;
    }
  }
  for (let i = 0; i < n; i++) k[i] /= Math.max(1, count[i]);
  for (let pass = 0; pass < 2; pass++) {
    sum.set(k);
    for (let t = 0; t < tris; t++) {
      for (let e = 0; e < 3; e++) {
        const a = at(t, e), b = at(t, (e + 1) % 3);
        sum[a] += k[b];
        sum[b] += k[a];
      }
    }
    for (let i = 0; i < n; i++) sum[i] /= 1 + count[i];
    [k, sum] = [sum, k];
  }
  for (let i = 0; i < n; i++) k[i] = 1 / Math.max(k[i], 1e-3);
  return k;
}

/** The specimens a composed creature's body and elements come from. */
function sourcesOf(p: CreatureParams): string[] {
  const c = composition(p);
  return [BODIES[c.body].source, ...c.elements.map((e) => ELEMENTS[e].source)];
}

export function resolveArchetype(p: CreatureParams): { archetype: Archetype; paletteName: string } {
  const rng = createRng(p.seed ^ 0x5bd1e995);
  // (Drawn among the archetypes that existed before the hybrids, so old links keep their
  // creature; with variety, a quarter of the seeds are hybrids instead, from a stream of their own.)
  let archetype: Archetype = p.archetype === 'auto' ? rng.pick(ARCHETYPES.filter((a) => a !== 'hybride')) : p.archetype;
  if (p.archetype === 'auto' && p.variety > 0 && createRng(p.seed ^ 0x3c6ef372)() < 0.25) archetype = 'hybride';
  // (A hybrid takes after either parent.)
  const preferred = archetype === 'hybride' ? sourcesOf(p).flatMap((a) => PREFERRED_PALETTES[a as Archetype] ?? []) : PREFERRED_PALETTES[archetype];
  let paletteName = p.palette === 'auto' || !PALETTE_NAMES.includes(p.palette) ? rng.pick(preferred) : p.palette;
  // With variety, an automatic palette strays from the type's own now and then (any palette suits
  // any type: their roles are generic). Drawn after the others, so they keep their values.
  if (p.palette === 'auto' && p.variety > 0) {
    const stray = createRng(p.seed ^ 0x1b873593);
    if (stray() < 0.35 * p.variety) paletteName = stray.pick(PALETTE_NAMES);
  }
  return { archetype, paletteName };
}

/**
 * The sliders as this seed builds with them: with variety, each creature takes its own share of
 * density, element length and relief round the panel's values (from a stream of its own).
 */
function seedParams(p: CreatureParams): CreatureParams {
  const v = THREE.MathUtils.clamp(p.variety, 0, 1);
  if (v === 0) return p;
  const r = createRng(p.seed ^ 0x68e31da4);
  const k = (min: number, max: number) => THREE.MathUtils.lerp(1, r.range(min, max), v);
  return {
    ...p,
    density: THREE.MathUtils.clamp(p.density * k(0.8, 1.12), 0.5, 1.8),
    elementSize: THREE.MathUtils.clamp(p.elementSize * k(0.72, 1.18), 0.5, 1.8),
    lumpiness: THREE.MathUtils.clamp(p.lumpiness * k(0.45, 1.35), 0, 2.5),
  };
}

export function generateCreature(params: CreatureParams): Creature {
  const { archetype, paletteName } = resolveArchetype(params);
  const p = seedParams(params);
  const pal = getPalette(paletteName);
  const timings: Record<string, number> = {};
  let mark = performance.now();
  const lap = (name: string) => {
    const now = performance.now();
    timings[name] = Math.round(now - mark);
    mark = now;
  };
  const b = new Builder(p, pal, createRng(p.seed));
  BUILDERS[archetype](b);
  lap('build');

  const group = new THREE.Group();
  const disposables: THREE.BufferGeometry[] = [];
  const addMesh = (mesh: THREE.Mesh, set: FleshSet) => {
    mesh.userData.shadowMaterials = set.shadow;
    mesh.userData.normalMaterial = set.normal;
    mesh.userData.prepassMaterial = set.prepass;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    disposables.push(mesh.geometry);
  };

  const bodyGeo = mergeGeometries(b.body);
  b.body.forEach((g) => g.dispose());
  // The contraction wave (spine.ts): for each point, the vector to its part's axis and how far
  // along the skeleton the wave reaches it.
  const spine = b.spine.length ? { branches: b.spine, source: b.spineSource ?? b.spine[0].points[0] } : fallbackSpine(bodyGeo);
  {
    const pos = bodyGeo.getAttribute('position') as THREE.BufferAttribute;
    const pulse = new Float32Array(pos.count * 4);
    pulseField(spine.branches, spine.source, pos.array, pos.count, pulse);
    bodyGeo.setAttribute('aPulse', new THREE.BufferAttribute(pulse, 4));
  }
  bodyGeo.setAttribute('aRad', new THREE.BufferAttribute(curvatureRadius(bodyGeo), 1));
  lap('pulse');
  const bodyMesh = new THREE.Mesh(bodyGeo, MATERIALS.body.color);
  addMesh(bodyMesh, MATERIALS.body);

  const counts: Creature['counts'] = {};
  for (const [kind, batch] of b.batches) counts[kind] = { placed: batch.matrices.length, kept: 0 };
  lap('body');
  // (Elements added after an understory are not pruned again: none is, the understory comes last.)
  if (!b.pruned) pruneFlexible(b.batches);
  lap('prune');
  const statics = [...fitRigid(b.batches), ...b.statics];
  lap('fit');
  for (const [kind, batch] of b.batches) counts[kind].kept = batch.matrices.length;
  // Precomputed lighting: sky visibility and one bounce of colour for every element (bake.ts).
  const bakeItems: BakeItem[] = [];
  const bakeStart = new Map<Kind, number>();
  for (const [kind, batch] of b.batches) {
    bakeStart.set(kind, bakeItems.length);
    const dyn = DYNAMIC[kind];
    const rig = RIGID[kind];
    const shingle = (SHINGLE_KINDS as readonly Kind[]).includes(kind);
    batch.matrices.forEach((m, i) => {
      const e = m.elements;
      const width = Math.hypot(e[0], e[1], e[2]);
      const base: [number, number, number] = [batch.base[i * 3], batch.base[i * 3 + 1], batch.base[i * 3 + 2]];
      const tip: [number, number, number] = [batch.tip[i * 3], batch.tip[i * 3 + 1], batch.tip[i * 3 + 2]];
      if (dyn) bakeItems.push({ ax: e[12], ay: e[13], az: e[14], dx: e[4] * dyn.height, dy: e[5] * dyn.height, dz: e[6] * dyn.height, r0: width * dyn.shaft, r1: width * dyn.head, base, tip });
      else if (shingle) {
        // A scale, held by its root: a ball over its middle, as thick as it is high over the skin.
        const k = 0.01;
        bakeItems.push({ ax: e[12] + e[0] * 0.5, ay: e[13] + e[1] * 0.5, az: e[14] + e[2] * 0.5, dx: e[4] * k, dy: e[5] * k, dz: e[6] * k, r0: width * 0.32, r1: width * 0.32, base, tip });
      } else {
        const c = rig?.centre ?? 0, r = (rig?.radius ?? 0.5) * width;
        // A sphere: a capsule of (almost) no length, pointing along the instance's axis.
        const len = Math.hypot(e[4], e[5], e[6]) || 1;
        const k = (r * 0.02) / len;
        bakeItems.push({ ax: e[12] + e[4] * c, ay: e[13] + e[5] * c, az: e[14] + e[6] * c, dx: e[4] * k, dy: e[5] * k, dz: e[6] * k, r0: r, r1: r, base, tip });
      }
    });
  }
  // The understory (Builder.understory) is baked like the skin it covers, not as
  // elements: tens of thousands of them, each looking for its neighbours among the others, took
  // longer than all the rest of a creature; and they are too low to shade the coat above.
  const under = new Uint8Array(bakeItems.length);
  for (const kind of UNDERSTORY) {
    const from = bakeStart.get(kind);
    if (from !== undefined) under.fill(1, from, from + b.batches.get(kind)!.matrices.length);
  }
  const coatIndex: number[] = [], underIndex: number[] = [];
  bakeItems.forEach((_, i) => (under[i] ? underIndex : coatIndex).push(i));
  const coatItems = coatIndex.map((i) => bakeItems[i]);
  const bakedCoat = bakeLighting(coatItems);
  const baked = { visibility: new Float32Array(bakeItems.length * 2), bounce: new Float32Array(bakeItems.length * 6) };
  coatIndex.forEach((i, j) => {
    baked.visibility.set(bakedCoat.visibility.subarray(j * 2, j * 2 + 2), i * 2);
    baked.bounce.set(bakedCoat.bounce.subarray(j * 6, j * 6 + 6), i * 6);
  });
  lap('bake');
  {
    // The body under its coat (bake.ts, bakeSurface): the sky the coat hides from it (aCoat).
    const pos = bodyGeo.getAttribute('position') as THREE.BufferAttribute;
    const nor = bodyGeo.getAttribute('normal') as THREE.BufferAttribute;
    bodyGeo.setAttribute('aCoat', new THREE.BufferAttribute(bakeSurface(pos.array, nor.array, pos.count, coatItems), 1));
  }
  if (underIndex.length) {
    // Each grain sees the sky of the skin it stands on: the nearest body vertex's (aCoat).
    const pos = bodyGeo.getAttribute('position') as THREE.BufferAttribute;
    const coat = bodyGeo.getAttribute('aCoat') as THREE.BufferAttribute;
    const g0 = bakeItems[underIndex[0]];
    const cell = Math.max(4 * Math.max(g0.r0, 1e-3), 0.02);
    const key = (x: number, y: number, z: number) => ((Math.floor(x / cell) + 32768) * 65536 + (Math.floor(y / cell) + 32768)) * 65536 + (Math.floor(z / cell) + 32768);
    const grid = new Map<number, number[]>();
    for (let v = 0; v < pos.count; v++) {
      const k = key(pos.getX(v), pos.getY(v), pos.getZ(v));
      const l = grid.get(k);
      if (l) l.push(v);
      else grid.set(k, [v]);
    }
    for (const i of underIndex) {
      const it = bakeItems[i];
      let best = Infinity, hidden = 0;
      for (let r = 1; r <= 3 && best === Infinity; r++)
        for (let dx = -r; dx <= r; dx++)
          for (let dy = -r; dy <= r; dy++)
            for (let dz = -r; dz <= r; dz++)
              grid.get(key(it.ax + dx * cell, it.ay + dy * cell, it.az + dz * cell))?.forEach((v) => {
                const d = (pos.getX(v) - it.ax) ** 2 + (pos.getY(v) - it.ay) ** 2 + (pos.getZ(v) - it.az) ** 2;
                if (d < best) (best = d), (hidden = coat.getX(v));
              });
      const v = 1 - hidden;
      // (Root and top of a grain see about the same sky; what the coat hides returns some of its colour, as in bakeLighting.)
      baked.visibility[i * 2] = v;
      baked.visibility[i * 2 + 1] = Math.min(1, v * 1.1);
      for (let c = 0; c < 3; c++) baked.bounce[i * 6 + c] = baked.bounce[i * 6 + 3 + c] = 0.5 * (1 - v) * it.base[c];
    }
  }
  lap('bake body');

  const detail: Creature['detail'] = [];
  const underMeshes: { kind: Kind; mesh: THREE.InstancedMesh; batch: (typeof b.batches extends Map<Kind, infer B> ? B : never) }[] = [];
  const physicsElements: PhysicsElement[] = [];
  const offsetAttrs: THREE.InstancedBufferAttribute[] = [];
  for (const [kind, batch] of b.batches) {
    const geo = PRIMS[kind]().geometry;
    const offsets = new THREE.InstancedBufferAttribute(new Float32Array(batch.matrices.length * 4), 4);
    offsets.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iOffset', offsets);
    const batchIndex = offsetAttrs.length;
    offsetAttrs.push(offsets);
    for (const e of batch.elements) if (!e.still) physicsElements.push({ ...e, batch: batchIndex });
    const baseBend = new Float32Array(batch.matrices.length * 4);
    for (let i = 0; i < batch.matrices.length; i++) baseBend.set([batch.base[i * 3], batch.base[i * 3 + 1], batch.base[i * 3 + 2], batch.bend[i]], i * 4);
    geo.setAttribute('iBase', new THREE.InstancedBufferAttribute(baseBend, 4));
    geo.setAttribute('iTip', new THREE.InstancedBufferAttribute(new Float32Array(batch.tip), 3));
    {
      // The contraction wave at each element's root (see the body's above).
      const roots = new Float32Array(batch.matrices.length * 3);
      batch.matrices.forEach((m, i) => roots.set([m.elements[12], m.elements[13], m.elements[14]], i * 3));
      const pulse = new Float32Array(batch.matrices.length * 4);
      pulseField(spine.branches, spine.source, roots, batch.matrices.length, pulse);
      geo.setAttribute('iPulse', new THREE.InstancedBufferAttribute(pulse, 4));
    }
    const b0 = bakeStart.get(kind)!, bn = batch.matrices.length;
    // Sky visibility (root, tip) and translucency share one attribute: WebGL allows 16 in all.
    const vis = new Float32Array(bn * 3), deepBounce = new Float32Array(bn * 2), bounce = [0, 0, 0];
    for (let i = 0; i < bn; i++) {
      vis[i * 3] = baked.visibility[(b0 + i) * 2];
      vis[i * 3 + 1] = baked.visibility[(b0 + i) * 2 + 1];
      vis[i * 3 + 2] = batch.thin[i];
      for (let c = 0; c < 3; c++) bounce[c] = 0.5 * (baked.bounce[(b0 + i) * 6 + c] + baked.bounce[(b0 + i) * 6 + 3 + c]);
      deepBounce[i * 2] = packColour(batch.deep[i * 3], batch.deep[i * 3 + 1], batch.deep[i * 3 + 2]);
      deepBounce[i * 2 + 1] = packColour(bounce[0], bounce[1], bounce[2]);
    }
    geo.setAttribute('iVisThin', new THREE.InstancedBufferAttribute(vis, 3));
    geo.setAttribute('iDeepBounce', new THREE.InstancedBufferAttribute(deepBounce, 2));
    const set = MATERIALS[kind];
    const mesh = new THREE.InstancedMesh(geo, set.color, batch.matrices.length);
    mesh.userData.kind = kind;
    batch.matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
    mesh.frustumCulled = false;
    addMesh(mesh, set);
    if (UNDERSTORY.includes(kind)) underMeshes.push({ kind, mesh, batch });
    // Glass beads let the light through: hard little shadows under each bead
    // only dappled the stems below. Their mutual occlusion is closed-form in the shader (heap).
    if (kind === 'pearl') mesh.castShadow = false;
    // (Grains are small and many, and sit in the coat's shade: their own shadows are not worth drawing.)
    if (UNDERSTORY.includes(kind)) mesh.castShadow = false;
    const lightPrim = PRIMS_LIGHT[kind];
    if (lightPrim) {
      const light = lightPrim().geometry;
      for (const [name, attr] of Object.entries(geo.attributes)) if ((attr as THREE.InstancedBufferAttribute).isInstancedBufferAttribute) light.setAttribute(name, attr);
      disposables.push(light);
      const widths = batch.matrices.map((m) => Math.hypot(m.elements[0], m.elements[1], m.elements[2])).sort((x, y) => x - y);
      detail.push({ mesh, full: geo, light, width: widths[widths.length >> 1] ?? 0 });
    }
  }

  const box = new THREE.Box3().setFromObject(group);
  const centre = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  // (A ribbon is measured folded: it is built flat, and far longer than it will ever be.)
  const maxDim = Math.max(size.x, size.y, size.z) * (b.ribbon ? ribbonSpan(b.ribbon.angle) + 0.08 : 1);
  const s = (4.4 * b.fit) / maxDim;
  group.scale.setScalar(s);
  for (const d of detail) d.width *= s;
  group.position.copy(centre).multiplyScalar(-s);
  let reach = 0;
  for (let i = 0; i < 8; i++) {
    const corner = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
    reach = Math.max(reach, corner.distanceTo(b.anchor));
  }

  lap('meshes');
  // The coat is settled in the wave field it will live in (anchor, reach and size are this
  // creature's, not the previous one's), with the gait still: motion.ts brings it in gently.
  waves.uAnchor.value.copy(b.anchor);
  waves.uReach.value = reach * 0.8;
  waves.uSize.value = maxDim;
  waves.uGaitAmp.value.set(0, 0, 0);
  setRibbon(b.ribbon);
  const physics = new CoatPhysics(physicsElements, offsetAttrs, statics);
  lap('physics');
  physics.relax(1.5);
  lap('relax');
  // The understory was placed against the stems at rest; where the settled coat leans into a
  // grain anyway (a crowded patch), that grain goes (drawn at zero size).
  for (const { kind, mesh, batch } of underMeshes) {
    const at = [0.32];
    const balls = new Float32Array(batch.matrices.length * at.length * 4);
    batch.matrices.forEach((m, k) => {
      const e = m.elements, w = Math.hypot(e[0], e[1], e[2]);
      at.forEach((t, a) => balls.set([e[12] + e[4] * t, e[13] + e[5] * t, e[14] + e[6] * t, 0.5 * w], (k * at.length + a) * 4));
    });
    const pen = physics.overlapBalls(balls, 0.3);
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    let culled = 0;
    for (let k = 0; k < batch.matrices.length; k++) {
      let worst = -Infinity;
      for (let a = 0; a < at.length; a++) worst = Math.max(worst, pen[k * at.length + a]);
      if (worst > 0) (mesh.setMatrixAt(k, zero), culled++);
    }
    mesh.instanceMatrix.needsUpdate = true;
    counts[kind].kept -= culled;
    counts[kind].culled = culled;
  }
  lap('understory');

  return {
    group,
    physics,
    archetype,
    composition: b.composition,
    paletteName,
    palette: pal,
    counts,
    detail,
    body: bodyMesh,
    coatDepth: b.coatDepth * s,
    anchor: b.anchor.clone(),
    bell: b.bell,
    skeleton: { source: spine.source.clone(), branches: spine.branches.map((br) => br.points.map((q) => q.clone())) },
    reach: reach * 0.8,
    size: maxDim,
    timings,
    dispose: () => disposables.forEach((g) => g.dispose()),
  };
}

/**
 * A colour in [0, 1] packed into one float, 8 bits a channel on the square root (finer in the
 * darks), exact in a float's 24-bit mantissa; unpackColour in flesh.ts.
 */
function packColour(r: number, g: number, b: number): number {
  const q = (v: number) => Math.round(Math.sqrt(THREE.MathUtils.clamp(v, 0, 1)) * 255);
  return q(r) + q(g) * 256 + q(b) * 65536;
}

/** For checks (creatureDebug.detail): 'full' or 'light' draws every kind with that mesh whatever its size on screen. */
export const detailMode: { force: 'auto' | 'full' | 'light' } = { force: 'auto' };

/** Elements narrower than this on screen (device pixels) are drawn with their lighter mesh; back to the full one above the second. */
const DETAIL_PX = [32, 40];

/**
 * Picks, for each kind that has one, the lighter mesh when its elements are small on screen and
 * the full one when they are not. `pxPerUnit`: device pixels a world unit covers at the nearest
 * part of the creature, at the full resolution. Two thresholds, so a camera resting near one does not flip back and forth.
 */
export function updateDetail(creature: Creature, pxPerUnit: number) {
  for (const d of creature.detail) {
    const px = detailMode.force === 'full' ? Infinity : detailMode.force === 'light' ? 0 : d.width * pxPerUnit;
    if (d.mesh.geometry === d.full ? px < DETAIL_PX[0] : px <= DETAIL_PX[1]) d.mesh.geometry = d.light;
    else d.mesh.geometry = d.full;
  }
}
