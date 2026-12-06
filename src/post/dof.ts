import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

/**
 * Lens-like depth of field: golden-angle spiral gather with the circle of confusion from the real
 * depth buffer, written as a scatter (each sample spreads its light over its own disc and only
 * reaches the pixels that disc covers):
 *  - a sample weighs the area it stands for over the area of its disc, so the energy of a bright
 *    out-of-focus point is shared out over its disc instead of every covered pixel taking it at
 *    full weight (which gave bright blobby halos around the pearls);
 *  - a sample behind the pixel is hidden by it as far as the pixel is sharp: a blurred
 *    background never bleeds over a sharp silhouette;
 *  - blurred samples in front of the pixel are gathered apart and laid over the rest by their
 *    coverage, so a soft foreground veils what is behind it instead of mixing half and half;
 *  - samples are bounded (uHighlight) before blurring: the film's blur is gentle, without
 *    specular bokeh discs.
 *
 * Most of the frame needs few of the samples, or none. The spiral runs from the centre outwards,
 * and a sample only counts if its own disc reaches the pixel: once the spiral is wider than the
 * largest disc anywhere around, nothing further out can count. A low-resolution map of that
 * largest disc (tiles of 8 pixels, spread by the reach of the blur) lets the gather stop there —
 * the same result, to the bit, at a fraction of the lookups wherever the subject is nearly in
 * focus — and skip the backdrop altogether where nothing stands within reach of it.
 */
/** Side of a tile of the circle-of-confusion map, in pixels, and the furthest it is spread, in tiles. */
const TILE = 8;
const MAX_SPREAD = 10;
const TILE_TARGET = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter } as const;

/** The lens, shared by the tile map and the gather. */
const LENS = /* glsl */ `
  #include <packing>
  uniform sampler2D tDepth;
  uniform vec2 uPixel;
  uniform float uFocus, uAperture, uMaxBlur, uNear, uFar;
  varying vec2 vUv;
  // Circle of confusion in pixels, thin-lens style: proportional to |1/f - 1/d|.
  float coc( float d ) {
    return clamp( abs( 1.0 / uFocus - 1.0 / d ) * uFocus * uAperture * uMaxBlur, 0.0, uMaxBlur );
  }`;

export class DofPass extends Pass {
  readonly uniforms = {
    tColor: { value: null as THREE.Texture | null },
    tDepth: { value: null as THREE.Texture | null },
    uPixel: { value: new THREE.Vector2() },
    uFocus: { value: 10 },
    uAperture: { value: 1 },
    uMaxBlur: { value: 18 },
    uNear: { value: 0.1 },
    uFar: { value: 100 },
    /** Upper bound of a sample's linear colour before it is blurred. */
    uHighlight: { value: 1.6 },
  };
  private readonly quad: FullScreenQuad;
  private readonly material: THREE.ShaderMaterial;
  /** Largest circle of confusion around each tile (r) and whether anything stands there (g). */
  private readonly tilesA = new THREE.WebGLRenderTarget(1, 1, TILE_TARGET);
  private readonly tilesB = new THREE.WebGLRenderTarget(1, 1, TILE_TARGET);
  private readonly tileMaterial: THREE.ShaderMaterial;
  private readonly spreadMaterial: THREE.ShaderMaterial;
  private readonly tileUniforms = {
    tTiles: { value: null as THREE.Texture | null },
    uTilePixel: { value: new THREE.Vector2() },
    uDir: { value: new THREE.Vector2(1, 0) },
  };

  constructor(private camera: THREE.PerspectiveCamera, depth: THREE.Texture, samples = 96) {
    super();
    this.uniforms.tDepth.value = depth;
    const vertexShader = /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;
    const uniforms = { ...this.uniforms, ...this.tileUniforms };
    this.tileMaterial = new THREE.ShaderMaterial({
      uniforms,
      vertexShader,
      fragmentShader: /* glsl */ `
        ${LENS}
        void main() {
          float most = 0.0, any = 0.0;
          for ( int y = 0; y < ${TILE}; y++ ) for ( int x = 0; x < ${TILE}; x++ ) {
            float d = texture2D( tDepth, vUv + ( vec2( x, y ) - ${(TILE / 2 - 0.5).toFixed(1)} ) * uPixel ).x;
            if ( d >= 0.9999 ) continue;
            any = 1.0;
            most = max( most, coc( -perspectiveDepthToViewZ( d, uNear, uFar ) ) );
          }
          gl_FragColor = vec4( most, any, 0.0, 1.0 );
        }`,
      depthTest: false,
      depthWrite: false,
    });
    this.spreadMaterial = new THREE.ShaderMaterial({
      uniforms,
      vertexShader,
      fragmentShader: /* glsl */ `
        uniform sampler2D tTiles;
        uniform vec2 uTilePixel, uDir;
        uniform float uMaxBlur;
        varying vec2 vUv;
        void main() {
          // Tiles within the reach of the blur, and one more for the pixels' place in their tile.
          int reach = int( ceil( uMaxBlur / ${TILE}.0 ) ) + 1;
          vec2 most = vec2( 0.0 );
          for ( int i = -${MAX_SPREAD}; i <= ${MAX_SPREAD}; i++ ) {
            if ( i < -reach || i > reach ) continue;
            most = max( most, texture2D( tTiles, vUv + uDir * uTilePixel * float( i ) ).rg );
          }
          gl_FragColor = vec4( most, 0.0, 1.0 );
        }`,
      depthTest: false,
      depthWrite: false,
    });
    this.material = new THREE.ShaderMaterial({
      uniforms,
      defines: { SAMPLES: samples },
      vertexShader,
      fragmentShader: /* glsl */ `
        ${LENS}
        uniform sampler2D tColor, tTiles;
        uniform float uHighlight;
        const float GOLDEN = 2.39996323;

        float viewDepth( vec2 uv ) {
          float d = texture2D( tDepth, uv ).x;
          return -perspectiveDepthToViewZ( d, uNear, uFar );
        }
        void main() {
          // Largest disc around, and whether anything but the backdrop is within reach.
          vec2 around = texture2D( tTiles, vUv ).rg;
          if ( around.g < 0.5 ) {
            // Backdrop with nothing near it: a smooth gradient, the same blurred or not.
            gl_FragColor = vec4( min( texture2D( tColor, vUv ).rgb, vec3( uHighlight ) ), 1.0 );
            return;
          }
          float raw = texture2D( tDepth, vUv ).x;
          float cd = -perspectiveDepthToViewZ( raw, uNear, uFar );
          float cs = coc( cd );
          // On the subject no disc that reaches this pixel is larger than the largest around; on
          // the backdrop the other backdrop pixels count at any distance, so the spiral runs out.
          float limit = raw >= 0.9999 ? uMaxBlur : around.r;
          // Area (px²) each sample of the spiral stands for; a disc smaller than that is a point.
          float cell = uMaxBlur * uMaxBlur / float( SAMPLES );
          float edge = max( 1.0, sqrt( cell ) );
          float wc = cell / max( cs * cs, cell );
          vec3 acc = min( texture2D( tColor, vUv ).rgb, vec3( uHighlight ) ) * wc;
          float tot = wc;
          vec3 front = vec3( 0.0 );
          float frontTot = 0.0;
          for ( int i = 1; i < SAMPLES; i++ ) {
            float fi = float( i );
            float r = uMaxBlur * sqrt( fi / float( SAMPLES ) );
            if ( r - edge >= limit ) break;
            float a = fi * GOLDEN;
            vec2 tc = vUv + vec2( cos( a ), sin( a ) ) * uPixel * r;
            vec3 sc = min( texture2D( tColor, tc ).rgb, vec3( uHighlight ) );
            float sd = viewDepth( tc );
            float ss = coc( sd );
            // A sample behind the centre is hidden by it wherever the centre is sharp.
            if ( sd > cd ) ss = min( ss, cs );
            float w = smoothstep( r - edge, r + edge, ss ) * cell / max( ss * ss, cell );
            // In front of the pixel and more blurred than it: the near field, composited over.
            float near = sd < cd ? smoothstep( cs + 0.5, cs + 2.0, ss ) : 0.0;
            front += sc * w * near;
            frontTot += w * near;
            acc += sc * w * ( 1.0 - near );
            tot += w * ( 1.0 - near );
          }
          vec3 col = acc / tot;
          col = mix( col, front / max( frontTot, 1e-4 ), clamp( frontTot, 0.0, 1.0 ) );
          gl_FragColor = vec4( col, 1.0 );
        }`,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  setSize(width: number, height: number) {
    this.uniforms.uPixel.value.set(1 / width, 1 / height);
    const w = Math.ceil(width / TILE), h = Math.ceil(height / TILE);
    this.tilesA.setSize(w, h);
    this.tilesB.setSize(w, h);
    this.tileUniforms.uTilePixel.value.set(1 / w, 1 / h);
  }

  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget) {
    const u = this.uniforms, tu = this.tileUniforms;
    // (Uniform objects are shared by the three materials: `value` is what must be set.)
    u.tColor.value = readBuffer.texture;
    u.uNear.value = this.camera.near;
    u.uFar.value = this.camera.far;
    this.quad.material = this.tileMaterial;
    renderer.setRenderTarget(this.tilesA);
    this.quad.render(renderer);
    this.quad.material = this.spreadMaterial;
    tu.tTiles.value = this.tilesA.texture;
    tu.uDir.value.set(1, 0);
    renderer.setRenderTarget(this.tilesB);
    this.quad.render(renderer);
    tu.tTiles.value = this.tilesB.texture;
    tu.uDir.value.set(0, 1);
    renderer.setRenderTarget(this.tilesA);
    this.quad.render(renderer);
    tu.tTiles.value = this.tilesA.texture;
    this.quad.material = this.material;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  dispose() {
    this.material.dispose();
    this.tileMaterial.dispose();
    this.spreadMaterial.dispose();
    this.tilesA.dispose();
    this.tilesB.dispose();
    this.quad.dispose();
  }
}
