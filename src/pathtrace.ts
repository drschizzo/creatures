import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { WebGPUPathTracer } from 'three-gpu-pathtracer/webgpu';
import { GradientEquirectTexture, PhysicalCamera } from 'three-gpu-pathtracer';
import type { Creature } from './creature';

/**
 * Reference render, not real time: the creature as it stands (pose of the moment), path traced
 * with three-gpu-pathtracer on WebGPU in a canvas laid over the real-time one. It accumulates
 * samples for as long as it is left on.
 *
 * What it brings that the real-time pipeline only imitates: the soft box as a true area light
 * (penumbrae), every bounce of light between elements, real depth of field, and — with `sss` —
 * light actually scattering inside the material (volume random walk).
 *
 * The path tracer knows nothing of the flesh shader, so the scene is rebuilt from plain parts:
 * one InstancedMesh per kind with the physics pose baked into the instance matrices, the
 * root → tip colour gradient baked into vertex colours (average of the kind) and tinted per
 * instance, standard physical materials, one spot light the size of the soft box.
 */
export interface PathTraceSettings {
  keyPosition: THREE.Vector3;
  keyTargetY: number;
  /** Total intensity of the key (candela), its cone and the radius of its disc. */
  keyIntensity: number;
  keyAngle: number;
  keyRadius: number;
  backPosition: THREE.Vector3;
  backIntensity: number;
  environment: number;
  bg: THREE.Color;
  bgEdge: THREE.Color;
  focusDistance: number;
  /** Lens f-number; 0 turns depth of field off. */
  fStop: number;
  /** Volume scattering inside the elements (slower to converge). */
  sss: boolean;
  bounces: number;
}

interface FleshInfo { gradRange: [number, number]; occ: number; height: number; glow: number }

const smooth = (x: number, a: number, b: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function plainMaterial(src: THREE.MeshPhysicalMaterial, settings: PathTraceSettings, glow: number, volume: boolean): THREE.MeshPhysicalMaterial {
  const m = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    roughness: src.roughness,
    metalness: 0,
    clearcoat: src.clearcoat,
    clearcoatRoughness: src.clearcoatRoughness,
    side: src.side,
  });
  if (settings.sss && volume) {
    // A dense, pale scattering medium under a rough dielectric surface: silicone, wax, milk glass.
    // Light refracts in, takes a random walk and comes out elsewhere. The mean free path is a
    // fraction of an element's thickness (≈ 0.05), longer for the milkier kinds; nearly all of
    // the light survives each scatter event, so thin parts glow and edges soften.
    m.transmission = 1;
    m.thickness = 0.1;
    m.ior = 1.38;
    m.roughness = Math.max(0.3, src.roughness);
    m.attenuationColor = new THREE.Color(0.368, 0.368, 0.368);
    m.attenuationDistance = 0.03 * Math.sqrt(glow);
    m.scatterStrength = 1;
    m.multiscatterColor = new THREE.Color(0.999, 0.997, 0.994);
    m.scatterAnisotropy = 0.2;
  }
  return m;
}

/** The creature rebuilt from plain meshes and materials, in its current pose. */
function buildProxy(creature: Creature, settings: PathTraceSettings): THREE.Group {
  const root = new THREE.Group();
  root.position.copy(creature.group.position);
  root.scale.copy(creature.group.scale);
  const m = new THREE.Matrix4(), rot = new THREE.Matrix4(), toRoot = new THREE.Matrix4(), back = new THREE.Matrix4();
  const y = new THREE.Vector3(), cur = new THREE.Vector3(), pos = new THREE.Vector3(), q = new THREE.Quaternion();
  const col = new THREE.Color();
  for (const child of creature.group.children) {
    const src = child as THREE.Mesh;
    const srcMat = src.material as THREE.MeshPhysicalMaterial;
    const flesh = (srcMat.userData.flesh ?? { gradRange: [0, 1], occ: 1, height: 1, glow: 1 }) as FleshInfo;
    const inst = src as THREE.InstancedMesh;
    // The body stays opaque: it is hidden under the coat, and the elements' roots are sunk in it.
    const volume = settings.sss && !!inst.isInstancedMesh;
    const mat = plainMaterial(srcMat, settings, flesh.glow, volume);
    // The surface colour filters the light on its way in and again on its way out.
    const gamma = volume ? 0.5 : 1;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', src.geometry.getAttribute('position').clone());
    g.setAttribute('normal', src.geometry.getAttribute('normal').clone());
    if (src.geometry.index) g.setIndex(src.geometry.index.clone());
    if (!inst.isInstancedMesh) {
      g.setAttribute('color', src.geometry.getAttribute('color').clone());
      root.add(new THREE.Mesh(g, mat));
      continue;
    }
    const n = inst.count;
    const iBase = src.geometry.getAttribute('iBase'), iTip = src.geometry.getAttribute('iTip'), iOffset = src.geometry.getAttribute('iOffset');
    const grad = src.geometry.getAttribute('aGrad'), shade = src.geometry.getAttribute('aShade');
    // Average colours of the kind: the gradient goes into the vertex colours, relative to a
    // reference; each instance is tinted by how its own tip differs from the average.
    const meanBase = [0, 0, 0], meanTip = [0, 0, 0];
    for (let i = 0; i < n; i++)
      for (let c = 0; c < 3; c++) {
        meanBase[c] += iBase.getComponent(i, c) / n;
        meanTip[c] += iTip.getComponent(i, c) / n;
      }
    const ref = meanBase.map((b, c) => Math.max(b, meanTip[c], 1e-3));
    const colors = new Float32Array(grad.count * 3);
    const [g0, g1] = flesh.gradRange;
    for (let v = 0; v < grad.count; v++) {
      const a = grad.getX(v);
      const t = smooth(a, g0, g1);
      const k = shade.getX(v) * (flesh.occ + (1 - flesh.occ) * Math.pow(smooth(a, 0, 0.75), 1.4));
      for (let c = 0; c < 3; c++) colors[v * 3 + c] = Math.pow(((meanBase[c] + (meanTip[c] - meanBase[c]) * t) / ref[c]) * k, gamma);
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const out = new THREE.InstancedMesh(g, mat, n);
    for (let i = 0; i < n; i++) {
      inst.getMatrixAt(i, m);
      // The physics pose: the element turned about its root so its tip is where it was simulated.
      const e = m.elements;
      y.set(e[4], e[5], e[6]);
      const len = y.length() * flesh.height;
      y.normalize();
      cur.copy(y).multiplyScalar(len).add(pos.set(iOffset.getX(i), iOffset.getY(i), iOffset.getZ(i))).normalize();
      q.setFromUnitVectors(y, cur);
      pos.set(e[12], e[13], e[14]);
      rot.makeRotationFromQuaternion(q);
      toRoot.makeTranslation(-pos.x, -pos.y, -pos.z);
      back.makeTranslation(pos.x, pos.y, pos.z);
      m.premultiply(toRoot).premultiply(rot).premultiply(back);
      out.setMatrixAt(i, m);
      col.setRGB(
        Math.pow(Math.min(1, (iTip.getX(i) / Math.max(meanTip[0], 1e-3)) * ref[0]), gamma),
        Math.pow(Math.min(1, (iTip.getY(i) / Math.max(meanTip[1], 1e-3)) * ref[1]), gamma),
        Math.pow(Math.min(1, (iTip.getZ(i) / Math.max(meanTip[2], 1e-3)) * ref[2]), gamma),
      );
      out.setColorAt(i, col);
    }
    out.instanceMatrix.needsUpdate = true;
    root.add(out);
  }
  return root;
}

export class PathTraceView {
  readonly canvas = document.createElement('canvas');
  private renderer: WebGPURenderer | null = null;
  private tracer: WebGPUPathTracer | null = null;
  private scene: THREE.Scene | null = null;
  private running = false;
  private disposables: { dispose(): void }[] = [];
  samples = 0;
  status = '';

  constructor() {
    this.canvas.style.cssText = 'position:fixed;left:0;top:0;z-index:4;display:none';
    document.body.appendChild(this.canvas);
  }

  get active() {
    return this.running;
  }

  async start(creature: Creature, camera: THREE.PerspectiveCamera, width: number, height: number, pixelRatio: number, settings: PathTraceSettings) {
    this.stop();
    if (!('gpu' in navigator)) throw new Error('WebGPU is not available in this browser');
    this.status = 'préparation';
    if (!this.renderer) {
      this.renderer = new WebGPURenderer({ canvas: this.canvas, antialias: false });
      await this.renderer.init();
      this.renderer.toneMapping = THREE.NeutralToneMapping;
    }
    const renderer = this.renderer;
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height);
    this.canvas.style.display = '';

    const scene = new THREE.Scene();
    this.scene = scene;
    const proxy = buildProxy(creature, settings);
    scene.add(proxy);
    proxy.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) this.disposables.push(mesh.geometry, mesh.material as THREE.Material);
    });

    // The soft box: one spot light with the area of the box.
    const key = new THREE.SpotLight(0xfff4ea, settings.keyIntensity, 0, settings.keyAngle, 1, 2);
    key.position.copy(settings.keyPosition);
    key.target.position.set(0, settings.keyTargetY, 0);
    key.radius = settings.keyRadius;
    scene.add(key, key.target);
    const backLight = new THREE.DirectionalLight(0xffffff, settings.backIntensity);
    backLight.position.copy(settings.backPosition);
    scene.add(backLight);

    // Studio: bright ceiling, dimmer floor, as the real-time environment; the backdrop is painted.
    const env = new GradientEquirectTexture(128);
    env.topColor.setRGB(2.6, 2.6, 2.7);
    env.bottomColor.setRGB(0.45, 0.46, 0.48);
    env.exponent = 1.6;
    env.update();
    scene.environment = env;
    scene.environmentIntensity = settings.environment;
    const bg = new GradientEquirectTexture(128);
    bg.topColor.copy(settings.bg);
    bg.bottomColor.copy(settings.bgEdge);
    bg.exponent = 1;
    bg.update();
    scene.background = bg;
    this.disposables.push(env, bg);

    const cam = new PhysicalCamera(camera.fov, camera.aspect, camera.near, camera.far);
    cam.position.copy(camera.position);
    cam.quaternion.copy(camera.quaternion);
    cam.updateMatrixWorld();
    cam.focusDistance = settings.focusDistance;
    cam.fStop = settings.fStop > 0 ? settings.fStop : 1000;
    cam.bokehSize = settings.fStop > 0 ? cam.bokehSize : 0;
    scene.updateMatrixWorld(true);

    const tracer = new WebGPUPathTracer(renderer);
    this.tracer = tracer;
    // A random walk inside the material spends a bounce per scatter event: cut short, it reads as
    // absorption and the creature turns grey.
    tracer.maxBounces = settings.sss ? Math.max(settings.bounces, 16) : settings.bounces;
    tracer.filterGlossyFactor = 0.5;
    tracer.renderScale = 1;
    tracer.dynamicLowRes = false;
    tracer.addEventListener('progress', (e: { stage: string; samples?: { avg?: number } }) => {
      this.status = e.stage;
      if (e.samples?.avg !== undefined) this.samples = e.samples.avg;
    });
    await tracer.setScene(scene, cam);
    this.running = true;
    const loop = () => {
      if (!this.running || this.tracer !== tracer) return;
      tracer.renderSample();
      requestAnimationFrame(loop);
    };
    loop();
  }

  /** One more round of samples, then the canvas as a PNG data URL. */
  snapshot(rounds = 1): string {
    for (let i = 0; i < rounds; i++) this.tracer?.renderSample();
    return this.canvas.toDataURL('image/png');
  }

  stop() {
    this.running = false;
    this.canvas.style.display = 'none';
    this.tracer?.dispose?.();
    this.tracer = null;
    this.disposables.forEach((d) => d.dispose());
    this.disposables = [];
    this.scene = null;
    this.samples = 0;
    this.status = '';
  }
}
