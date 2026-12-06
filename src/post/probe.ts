import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

/**
 * Reads the G-buffer depth around a screen point and returns the distance of the visible
 * surface there: the autofocus sees exactly what is drawn (tips of the coat, thin branches),
 * not a proxy mesh. A 5×5 pattern skips holes onto the background.
 */
export class DepthProbe {
  private readonly target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false });
  private readonly material: THREE.ShaderMaterial;
  private readonly quad: FullScreenQuad;
  private readonly pixel = new Float32Array(4);

  constructor(depthTexture: THREE.Texture) {
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: { value: depthTexture },
        uCenter: { value: new THREE.Vector2(0.5, 0.5) },
        uSpread: { value: new THREE.Vector2(0.03, 0.03) },
        uNear: { value: 0.1 },
        uFar: { value: 80 },
      },
      vertexShader: /* glsl */ `void main() { gl_Position = vec4( position.xy, 0.0, 1.0 ); }`,
      fragmentShader: /* glsl */ `
#include <packing>
uniform sampler2D tDepth;
uniform vec2 uCenter, uSpread;
uniform float uNear, uFar;
void main() {
  float sum = 0.0, count = 0.0, nearest = 1e9;
  for ( int y = -2; y <= 2; y++ ) for ( int x = -2; x <= 2; x++ ) {
    float d = texture2D( tDepth, uCenter + vec2( x, y ) * 0.5 * uSpread ).x;
    if ( d >= 0.9999 || d <= 1e-4 ) continue; // background, or nothing written yet
    float z = -perspectiveDepthToViewZ( d, uNear, uFar );
    sum += z; count += 1.0; nearest = min( nearest, z );
  }
  gl_FragColor = vec4( sum, count, nearest, 1.0 );
}`,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  /** View-space distance of the surface around uv (0..1), or null when only background is there. */
  read(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, uv: THREE.Vector2, aspect: number): number | null {
    const u = this.material.uniforms;
    u.uCenter.value.copy(uv);
    u.uSpread.value.set(0.04 / aspect, 0.04);
    u.uNear.value = camera.near;
    u.uFar.value = camera.far;
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.target);
    this.quad.render(renderer);
    renderer.readRenderTargetPixels(this.target, 0, 0, 1, 1, this.pixel);
    renderer.setRenderTarget(prev);
    const [sum, count, nearest] = this.pixel;
    if (count < 1) return null;
    // Between the nearest and the mean: favour the front of the coat, as a photographer would.
    return 0.8 * nearest + 0.2 * (sum / count);
  }
}
