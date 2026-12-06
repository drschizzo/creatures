import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

/**
 * The colour pass, drawn in two goes. A coat is thousands of elements in front of one another:
 * drawn in any order, most fragments are shaded in full (four shadowed lights, the light
 * through the material…) only to be covered by a nearer one. So depth alone is laid down first,
 * with a material that costs nothing per fragment, and the colour go then only shades what is
 * visible. Both goes move the vertices with the same code and declare gl_Position invariant, so
 * their depths agree exactly. Shadow maps were already drawn this frame by the G-buffer pass.
 */
export class ScenePass extends Pass {
  private readonly swapped: { mesh: THREE.Mesh; material: THREE.Material | THREE.Material[] }[] = [];
  private readonly hidden: THREE.Object3D[] = [];
  /**
   * The scene's own multisampled target. Only the scene needs its edges smoothed: the composer's
   * buffers are plain, or every post-processing pass would pay for a multisample resolve.
   */
  private readonly target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
  private readonly copy = new FullScreenQuad(new THREE.ShaderMaterial({
    uniforms: { tDiffuse: { value: null } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
    fragmentShader: 'uniform sampler2D tDiffuse; varying vec2 vUv; void main() { gl_FragColor = texture2D( tDiffuse, vUv ); }',
    depthTest: false,
    depthWrite: false,
  }));
  /** Off to compare (creatureDebug). */
  prepass = true;

  constructor(private scene: THREE.Scene, private camera: THREE.Camera) {
    super();
    this.needsSwap = false;
  }

  setSize(width: number, height: number) {
    this.target.setSize(width, height);
  }

  render(renderer: THREE.WebGLRenderer, _write: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget) {
    const autoClear = renderer.autoClear, shadows = renderer.shadowMap.autoUpdate;
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.autoClear = false;
    renderer.shadowMap.autoUpdate = false;
    if (this.prepass) {
      this.scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || !mesh.visible) return;
        const pm = mesh.userData?.prepassMaterial as THREE.Material | undefined;
        if (pm) {
          this.swapped.push({ mesh, material: mesh.material });
          mesh.material = pm;
        } else {
          this.hidden.push(mesh);
          mesh.visible = false;
        }
      });
      const bg = this.scene.background;
      this.scene.background = null;
      renderer.render(this.scene, this.camera);
      this.scene.background = bg;
      for (const s of this.swapped) s.mesh.material = s.material;
      for (const o of this.hidden) o.visible = true;
      this.swapped.length = 0;
      this.hidden.length = 0;
    }
    renderer.render(this.scene, this.camera);
    renderer.autoClear = autoClear;
    renderer.shadowMap.autoUpdate = shadows;
    (this.copy.material as THREE.ShaderMaterial).uniforms.tDiffuse.value = this.target.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
    this.copy.render(renderer);
  }

  dispose() {
    this.target.dispose();
    this.copy.dispose();
  }
}
