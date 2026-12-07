import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

/**
 * Screen-space subsurface scattering (separable, after Jimenez et al.): the lit image is diffused
 * along the surface with a depth-aware kernel whose width is a world-space radius, wider for the
 * warm channels than for blue as in milky silicone or wax. Light bleeds across shadow edges and
 * between neighbouring thin parts, which is what makes the material read as translucent rather
 * than painted. Two passes (horizontal, vertical); the background and depth edges are left alone.
 */
export class SubsurfacePass extends Pass {
  readonly uniforms = {
    tColor: { value: null as THREE.Texture | null },
    tDepth: { value: null as THREE.Texture | null },
    uDir: { value: new THREE.Vector2(1, 0) },
    uPixel: { value: new THREE.Vector2() },
    uRadius: { value: 0.035 },
    uAmount: { value: 0.75 },
    uNear: { value: 0.1 },
    uFar: { value: 100 },
    uProj: { value: 1 },
    /** G-buffer normals; alpha carries the element identity (flesh.ts, GBUFFER_IDS). */
    tNormal: { value: null as THREE.Texture | null },
    /** Share of the light that passes from one element to its neighbour (0 = each element diffuses alone). */
    // (0.4 until 2026-12-07, for the milky look: light does not jump from one element to the
    // next through the air; what the neighbours give each other is the GI's.)
    uCross: { value: 0 },
    /** Upper bound of the kernel half-width, as a fraction of the image height. */
    uMaxSpread: { value: 0.029 },
    /**
     * Weight of the profile's long tail. Light in a milky body is not spread by one Gaussian: most
     * comes out close to where it entered, a little travels far, and that little is what lets a
     * shadow fade into the flesh instead of ending at a soft edge.
     */
    uTail: { value: 0.25 },
  };
  private readonly quad: FullScreenQuad;
  private readonly material: THREE.ShaderMaterial;
  private readonly temp: THREE.WebGLRenderTarget;

  constructor(private camera: THREE.PerspectiveCamera, depth: THREE.Texture, normal: THREE.Texture | null = null) {
    super();
    this.uniforms.tDepth.value = depth;
    this.uniforms.tNormal.value = normal;
    this.temp = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`,
      fragmentShader: /* glsl */ `
        #include <packing>
        uniform sampler2D tColor, tDepth, tNormal;
        uniform vec2 uDir, uPixel;
        uniform float uRadius, uAmount, uNear, uFar, uProj, uCross, uMaxSpread, uTail;
        varying vec2 vUv;
        float viewDepth( vec2 uv ) { return -perspectiveDepthToViewZ( texture2D( tDepth, uv ).x, uNear, uFar ); }
        void main() {
          // Glints can overflow the half-float buffer (inf), and inf × 0 is NaN: bound them first.
          vec3 centre = min( texture2D( tColor, vUv ).rgb, vec3( 64.0 ) );
          float raw = texture2D( tDepth, vUv ).x;
          if ( raw >= 0.9999 || uRadius <= 0.0 ) { gl_FragColor = vec4( centre, 1.0 ); return; }
          float cd = viewDepth( vUv );
          // World radius → screen radius (uv units along the blur axis).
          // In a close-up a world radius becomes tens of pixels and the kernel would wipe out the
          // form of whole stems: bound it on screen.
          vec2 stepUv = uDir * uPixel * min( uRadius * uProj / cd, uMaxSpread / uPixel.y ) / 6.0;
          // Per-channel falloff, following the material: in a coloured one the channels it
          // reflects travel furthest (red, for the orange straws); a white one diffuses evenly,
          // or its shadow edges turn pink.
          float hi = max( centre.r, max( centre.g, centre.b ) ), lo = min( centre.r, min( centre.g, centre.b ) );
          vec3 sigma = mix( vec3( 0.9 ), vec3( 1.0, 0.72, 0.55 ), clamp( 1.6 * ( hi - lo ) / max( hi, 1e-3 ), 0.0, 1.0 ) );
          // Light diffuses inside the element it entered: a sample on another element (identity in
          // the G-buffer alpha) only passes on a small share, so stems, straws and pearls keep
          // their outline instead of melting into their neighbours.
          float cid = floor( texture2D( tNormal, vUv ).a );
          vec3 acc = centre, tot = vec3( 1.0 );
          for ( int i = -6; i <= 6; i++ ) {
            if ( i == 0 ) continue;
            float x = float( i ) / 6.0;
            vec2 tc = vUv + stepUv * float( i );
            float sd = viewDepth( tc );
            // Samples off the surface (another element in front or behind, the backdrop) don't scatter here.
            float dz = ( sd - cd ) / ( uRadius * 1.5 );
            float follow = exp( -dz * dz ) * ( floor( texture2D( tNormal, tc ).a ) == cid ? 1.0 : uCross );
            vec3 w = ( exp( -( x * x ) / ( 0.35 * sigma * sigma ) ) + uTail * exp( -( x * x ) / ( 1.3 * sigma * sigma ) ) ) * follow;
            vec3 sc = min( texture2D( tColor, tc ).rgb, vec3( 64.0 ) );
            acc += sc * w;
            tot += w;
          }
          vec3 blurred = acc / tot;
          // Keep the sharp highlights: scattering concerns the light that entered the material.
          float spec = smoothstep( 0.9, 1.6, max( centre.r, max( centre.g, centre.b ) ) );
          gl_FragColor = vec4( mix( centre, blurred, uAmount * ( 1.0 - spec ) ), 1.0 );
        }`,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  setSize(width: number, height: number) {
    this.temp.setSize(width, height);
    this.uniforms.uPixel.value.set(1 / width, 1 / height);
  }

  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget) {
    const u = this.uniforms;
    u.uNear.value = this.camera.near;
    u.uFar.value = this.camera.far;
    // Pixels per world unit at view distance 1 (vertical); the horizontal pass has the same scale.
    const h = readBuffer.height;
    u.uProj.value = (h * 0.5) / Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5));
    u.tColor.value = readBuffer.texture;
    u.uDir.value.set(1, 0);
    renderer.setRenderTarget(this.temp);
    this.quad.render(renderer);
    u.tColor.value = this.temp.texture;
    u.uDir.value.set(0, 1);
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  dispose() {
    this.material.dispose();
    this.quad.dispose();
    this.temp.dispose();
  }
}
