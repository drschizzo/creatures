import * as THREE from 'three';
import { Pass } from 'three/addons/postprocessing/Pass.js';

/**
 * Renders view-space normals and depth with each mesh's own deforming normal material
 * (mesh.userData.normalMaterial), so AO and depth of field see the waves too.
 * Doesn't touch the colour buffers.
 */
export class GBufferPass extends Pass {
  readonly target: THREE.WebGLRenderTarget;
  private readonly swapped: { mesh: THREE.Mesh; material: THREE.Material | THREE.Material[] }[] = [];
  private readonly savedClear = new THREE.Color();

  constructor(private scene: THREE.Scene, private camera: THREE.Camera) {
    super();
    this.needsSwap = false;
    const depthTexture = new THREE.DepthTexture(1, 1);
    depthTexture.format = THREE.DepthStencilFormat;
    depthTexture.type = THREE.UnsignedInt248Type;
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      type: THREE.HalfFloatType,
      depthTexture,
    });
  }

  setSize(width: number, height: number) {
    this.target.setSize(width, height);
  }

  render(renderer: THREE.WebGLRenderer) {
    this.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      const nm = mesh.userData?.normalMaterial as THREE.Material | undefined;
      if (mesh.isMesh && nm) {
        this.swapped.push({ mesh, material: mesh.material });
        mesh.material = nm;
      }
    });
    const bg = this.scene.background;
    this.scene.background = null;
    renderer.getClearColor(this.savedClear);
    const alpha = renderer.getClearAlpha();
    renderer.setClearColor(0x7777ff, 1);
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(this.scene, this.camera);
    renderer.setClearColor(this.savedClear, alpha);
    this.scene.background = bg;
    for (const s of this.swapped) s.mesh.material = s.material;
    this.swapped.length = 0;
  }

  dispose() {
    this.target.dispose();
  }
}
