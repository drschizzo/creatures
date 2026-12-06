import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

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
 */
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

  constructor(private camera: THREE.PerspectiveCamera, depth: THREE.Texture, samples = 96) {
    super();
    this.uniforms.tDepth.value = depth;
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      defines: { SAMPLES: samples },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`,
      fragmentShader: /* glsl */ `
        #include <packing>
        uniform sampler2D tColor, tDepth;
        uniform vec2 uPixel;
        uniform float uFocus, uAperture, uMaxBlur, uNear, uFar, uHighlight;
        varying vec2 vUv;
        const float GOLDEN = 2.39996323;

        float viewDepth( vec2 uv ) {
          float d = texture2D( tDepth, uv ).x;
          return -perspectiveDepthToViewZ( d, uNear, uFar );
        }
        // Circle of confusion in pixels, thin-lens style: proportional to |1/f - 1/d|.
        float coc( float d ) {
          return clamp( abs( 1.0 / uFocus - 1.0 / d ) * uFocus * uAperture * uMaxBlur, 0.0, uMaxBlur );
        }
        void main() {
          float cd = viewDepth( vUv );
          float cs = coc( cd );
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
  }

  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget) {
    this.uniforms.tColor.value = readBuffer.texture;
    this.uniforms.uNear.value = this.camera.near;
    this.uniforms.uFar.value = this.camera.far;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  dispose() {
    this.material.dispose();
    this.quad.dispose();
  }
}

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
    // 0.12 kept every element crisp but lost the milky look the owner wants (light bleeding
    // from one element into the next): half way is the trade.
    uCross: { value: 0.4 },
    /** Upper bound of the kernel half-width, as a fraction of the image height. */
    uMaxSpread: { value: 0.029 },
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
        uniform float uRadius, uAmount, uNear, uFar, uProj, uCross, uMaxSpread;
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
            vec3 w = exp( -( x * x ) / ( 0.35 * sigma * sigma ) ) * follow;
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

/**
 * Screen-space global illumination with a visibility bitmask (Therrien, Levesque, Gilet 2023,
 * "Screen Space Indirect Lighting with Visibility Bitmask"), the successor of horizon-based AO
 * (GTAO): for a few slices through the view direction, the pass walks the depth buffer on both
 * sides of the pixel and records which of 32 angular sectors of the hemisphere each sample
 * hides. Unlike a horizon angle, the bitmask treats what it meets as surfaces of finite
 * thickness, so light passes behind thin stems and between beads instead of everything under the
 * highest sample going dark. Every sample also sends its own lit colour through the sectors it
 * newly covers: one bounce of indirect light from everything on screen, at the cost of the AO.
 *
 * Half resolution, interleaved-gradient noise, then a depth- and normal-aware blur and a
 * depth-aware upsample. Output: colour × ambient visibility + bounced light × the pixel's own tint,
 * plus the backdrop's light let through by thin parts that stand in front of it.
 */
export class BitmaskGIPass extends Pass {
  readonly uniforms = {
    tColor: { value: null as THREE.Texture | null },
    tDepth: { value: null as THREE.Texture | null },
    tNormal: { value: null as THREE.Texture | null },
    tGI: { value: null as THREE.Texture | null },
    uProj: { value: new THREE.Matrix4() },
    uProjInv: { value: new THREE.Matrix4() },
    uPixel: { value: new THREE.Vector2() },
    uDir: { value: new THREE.Vector2(1, 0) },
    /** Reach of the gather, world units. */
    uRadius: { value: 0.45 },
    /** Assumed thickness of what the depth buffer shows, world units. */
    uThickness: { value: 0.06 },
    uAo: { value: 0.8 },
    uGi: { value: 1.0 },
    /** Backdrop light let through by parts standing in front of it: strength and reach (world units). */
    uBacklit: { value: 0.6 },
    uBackRadius: { value: 0.12 },
    /** How much the baked visibility of a fragment (G-buffer alpha) holds back the bounce it receives. */
    uGiOcc: { value: 0.7 },
    /** Key light position in view space (set from keyWorld every frame). */
    uKeyPos: { value: new THREE.Vector3(0, 10, 0) },
    /** Contact shadows towards the key: strength and length of the ray (world units). */
    uContact: { value: 0.6 },
    uContactLength: { value: 0.12 },
    /** Crease lines (depth unsharp mask): strength and radius (world units). */
    uCrease: { value: 0.6 },
    uCreaseRadius: { value: 0.012 },
  };
  /** World position of the key light, for the contact shadows. */
  readonly keyWorld = new THREE.Vector3(0, 10, 0);
  private readonly quad: FullScreenQuad;
  private readonly gather: THREE.ShaderMaterial;
  private readonly blur: THREE.ShaderMaterial;
  private readonly composite: THREE.ShaderMaterial;
  private readonly a: THREE.WebGLRenderTarget;
  private readonly b: THREE.WebGLRenderTarget;

  constructor(private camera: THREE.PerspectiveCamera, depth: THREE.Texture, normal: THREE.Texture, slices = 3, steps = 6) {
    super();
    this.uniforms.tDepth.value = depth;
    this.uniforms.tNormal.value = normal;
    const opts = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    this.a = new THREE.WebGLRenderTarget(1, 1, opts);
    this.b = new THREE.WebGLRenderTarget(1, 1, opts);
    const vertexShader = /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;
    const common = /* glsl */ `
      uniform sampler2D tColor, tDepth, tNormal, tGI;
      uniform mat4 uProj, uProjInv;
      uniform vec2 uPixel, uDir;
      uniform float uRadius, uThickness, uAo, uGi, uBacklit, uBackRadius, uGiOcc, uContact, uContactLength, uCrease, uCreaseRadius;
      uniform vec3 uKeyPos;
      varying vec2 vUv;
      vec3 viewPos( vec2 uv ) {
        vec4 v = uProjInv * vec4( uv * 2.0 - 1.0, texture2D( tDepth, uv ).x * 2.0 - 1.0, 1.0 );
        return v.xyz / v.w;
      }
      vec3 viewNormal( vec2 uv ) { return normalize( texture2D( tNormal, uv ).xyz * 2.0 - 1.0 ); }`;
    this.gather = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      defines: { SLICES: slices, STEPS: steps },
      vertexShader,
      fragmentShader: /* glsl */ `
        ${common}
        const float PI = 3.14159265;
        const float SECTORS = 32.0;
        float ign( vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }
        uint countBits( uint v ) {
          v = v - ( ( v >> 1u ) & 0x55555555u );
          v = ( v & 0x33333333u ) + ( ( v >> 2u ) & 0x33333333u );
          return ( ( ( v + ( v >> 4u ) ) & 0x0F0F0F0Fu ) * 0x01010101u ) >> 24u;
        }
        // Bits of the sectors between two horizon angles (both mapped to 0..1 over the hemisphere).
        uint sectors( float lo, float hi ) {
          uint start = uint( lo * SECTORS );
          uint count = uint( ceil( ( hi - lo ) * SECTORS ) );
          uint bits = count > 0u ? ( 0xFFFFFFFFu >> ( 32u - min( count, 32u ) ) ) : 0u;
          return bits << min( start, 31u );
        }
        void main() {
          if ( texture2D( tDepth, vUv ).x >= 0.9999 ) { gl_FragColor = vec4( 0.0, 0.0, 0.0, 1.0 ); return; }
          vec3 P = viewPos( vUv );
          vec3 N = viewNormal( vUv );
          vec3 V = normalize( -P );
          // World radius → uv.
          vec2 reach = vec2( uProj[ 0 ][ 0 ], uProj[ 1 ][ 1 ] ) * 0.5 * uRadius / -P.z;
          float n1 = ign( gl_FragCoord.xy ), n2 = ign( gl_FragCoord.yx + 31.7 );
          float visibility = 0.0;
          vec3 light = vec3( 0.0 );
          for ( int s = 0; s < SLICES; s++ ) {
            float phi = ( float( s ) + n1 ) * PI / float( SLICES );
            vec2 omega = vec2( cos( phi ), sin( phi ) );
            vec3 dir = vec3( omega, 0.0 );
            vec3 ortho = dir - dot( dir, V ) * V;
            vec3 axis = normalize( cross( dir, V ) );
            vec3 projN = N - axis * dot( N, axis );
            float projLen = max( length( projN ), 1e-4 );
            float nAngle = sign( dot( ortho, projN ) ) * acos( clamp( dot( projN, V ) / projLen, 0.0, 1.0 ) );
            uint occluded = 0u;
            for ( int side = 0; side < 2; side++ ) {
              float sgn = side == 0 ? -1.0 : 1.0;
              for ( int j = 0; j < STEPS; j++ ) {
                float t = ( float( j ) + n2 ) / float( STEPS );
                vec2 suv = vUv + sgn * omega * reach * ( t * t + 0.02 );
                if ( suv.x < 0.0 || suv.y < 0.0 || suv.x > 1.0 || suv.y > 1.0 ) break;
                vec3 d = viewPos( suv ) - P;
                float dl = length( d );
                if ( dl < 1e-5 ) continue;
                vec3 front = d / dl;
                vec3 back = normalize( d - V * uThickness );
                vec2 h = acos( clamp( vec2( dot( front, V ), dot( back, V ) ), -1.0, 1.0 ) );
                h = clamp( ( sgn * -h - nAngle + PI * 0.5 ) / PI, 0.0, 1.0 );
                h = sgn >= 0.0 ? h.yx : h.xy;
                uint bits = sectors( h.x, h.y );
                uint fresh = bits & ~occluded;
                if ( fresh != 0u ) {
                  // Light the sample sends through the sectors only it covers.
                  float facing = clamp( dot( N, front ), 0.0, 1.0 ) * clamp( dot( viewNormal( suv ), -front ) * 0.7 + 0.3, 0.0, 1.0 );
                  float fade = 1.0 - t * t;
                  light += min( texture2D( tColor, suv ).rgb, vec3( 3.0 ) ) * ( float( countBits( fresh ) ) / SECTORS ) * facing * fade;
                }
                occluded |= bits;
              }
            }
            visibility += 1.0 - float( countBits( occluded ) ) / SECTORS;
          }
          gl_FragColor = vec4( light / float( SLICES ), visibility / float( SLICES ) );
        }`,
      depthTest: false,
      depthWrite: false,
    });
    this.blur = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader,
      fragmentShader: /* glsl */ `
        ${common}
        void main() {
          float cd = viewPos( vUv ).z;
          vec3 cn = viewNormal( vUv );
          vec4 acc = vec4( 0.0 );
          float tot = 0.0;
          for ( int i = -3; i <= 3; i++ ) {
            vec2 tc = vUv + uDir * uPixel * 2.0 * float( i );
            float dz = ( viewPos( tc ).z - cd ) / ( 0.04 * abs( cd ) + 0.01 );
            float w = exp( -float( i * i ) / 6.0 ) * exp( -dz * dz ) * pow( max( dot( cn, viewNormal( tc ) ), 0.0 ), 4.0 );
            acc += texture2D( tGI, tc ) * w;
            tot += w;
          }
          gl_FragColor = tot > 0.0 ? acc / tot : texture2D( tGI, vUv );
        }`,
      depthTest: false,
      depthWrite: false,
    });
    this.composite = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader,
      fragmentShader: /* glsl */ `
        ${common}
        void main() {
          vec3 c = max( texture2D( tColor, vUv ).rgb, vec3( 0.0 ) );
          if ( texture2D( tDepth, vUv ).x >= 0.9999 ) { gl_FragColor = vec4( c, 1.0 ); return; }
          // Depth-aware upsample of the half-resolution result.
          float cd = viewPos( vUv ).z;
          vec4 acc = vec4( 0.0 );
          float tot = 0.0;
          for ( int y = -1; y <= 1; y++ ) for ( int x = -1; x <= 1; x++ ) {
            vec2 tc = vUv + vec2( x, y ) * uPixel * 1.5;
            float dz = ( viewPos( tc ).z - cd ) / ( 0.03 * abs( cd ) + 0.005 );
            float w = exp( -dz * dz ) + 1e-4;
            acc += texture2D( tGI, tc ) * w;
            tot += w;
          }
          vec4 gi = acc / tot;
          // No albedo buffer: the pixel's own hue stands in for it.
          vec3 tint = mix( vec3( 0.75 ), c / max( max( c.r, max( c.g, c.b ) ), 0.04 ), 0.85 ) * 0.8;
          // Backdrop seen through: thin translucent parts that stand in front of the bright studio
          // backdrop let some of it through. Around the pixel, how much of the neighbourhood is
          // backdrop (and how bright) tells how much light arrives from behind; it comes out
          // tinted by the material.
          vec2 ring = vec2( uProj[ 0 ][ 0 ], uProj[ 1 ][ 1 ] ) * 0.5 * uBackRadius / -cd;
          vec3 behind = vec3( 0.0 );
          for ( int i = 0; i < 12; i++ ) {
            float a = float( i ) * 2.39996323 + 0.7;
            vec2 tc = vUv + vec2( cos( a ), sin( a ) ) * ring * sqrt( ( float( i ) + 0.5 ) / 12.0 );
            if ( texture2D( tDepth, tc ).x >= 0.9999 ) behind += texture2D( tColor, tc ).rgb;
          }
          behind /= 12.0;
          vec3 through = behind * tint * tint * uBacklit;
          vec3 P = viewPos( vUv );
          vec3 N = viewNormal( vUv );
          // Baked sky visibility of this fragment (fraction of the G-buffer alpha): what is buried
          // in a fold or down a bore receives little of the bounce too, or the screen-space light
          // refills exactly the places the bake had darkened.
          float buried = 1.0 - clamp( fract( texture2D( tNormal, vUv ).a ) / 0.9, 0.0, 1.0 );
          float open = 1.0 - uGiOcc * buried;

          // Contact shadows: a short march through the depth buffer towards the key. The shadow
          // maps cover the whole creature with a bias of half a straw; this finds the shadow an
          // element casts on its immediate neighbour, at full resolution.
          float contact = 0.0;
          vec3 L = normalize( uKeyPos - P );
          float ndl = dot( N, L );
          if ( uContact > 0.0 && ndl > 0.0 ) {
            float jitter = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
            for ( int i = 0; i < 8; i++ ) {
              float t = ( float( i ) + 0.4 + jitter ) / 8.0;
              vec3 Q = P + L * ( t * uContactLength );
              vec4 clip = uProj * vec4( Q, 1.0 );
              vec2 quv = clip.xy / clip.w * 0.5 + 0.5;
              if ( quv.x < 0.0 || quv.y < 0.0 || quv.x > 1.0 || quv.y > 1.0 ) break;
              // How far the visible surface stands in front of the ray there; an occluder is
              // about as thick as the ray is long (elements are as deep as they are wide).
              float dz = viewPos( quv ).z - Q.z;
              float hit = smoothstep( 0.1, 0.25, dz / ( t * uContactLength ) ) * ( 1.0 - smoothstep( 0.6, 1.0, dz / uContactLength ) );
              contact = max( contact, hit * ( 1.0 - t * t ) );
            }
            contact *= clamp( ndl * 4.0, 0.0, 1.0 );
          }

          // Crease lines (unsharp masking of the depth buffer, Luft et al. 2006): where the two
          // neighbours on either side of the pixel stand in front of its tangent plane, the pixel
          // lies in a crease or just behind a silhouette. This draws the thin dark line that
          // separates each stem, straw and pearl from the one behind it in the film.
          float crease = 0.0;
          if ( uCrease > 0.0 ) {
            vec2 r = clamp( vec2( uProj[ 0 ][ 0 ], uProj[ 1 ][ 1 ] ) * 0.5 * uCreaseRadius / -cd, 1.5 * uPixel, 6.0 * uPixel );
            float range = uCreaseRadius * 1.5;
            for ( int i = 0; i < 4; i++ ) {
              float a = ( float( i ) + 0.25 ) * 0.7853982;
              vec2 o = vec2( cos( a ), sin( a ) ) * r;
              float za = viewPos( vUv + o ).z, zb = viewPos( vUv - o ).z;
              float d = 0.5 * ( za + zb ) - cd;
              // Something far in front (another mound, a cup in the foreground) draws no line.
              crease += clamp( d / range, 0.0, 1.0 ) * ( 1.0 - smoothstep( 3.0, 8.0, ( max( za, zb ) - cd ) / range ) );
            }
            crease *= 0.25;
          }
          // Each term stays within 0..1 whatever the sliders say: a negative colour here is spread by
          // the subsurface blur and comes out of the tone mapping as a bluish white with a black rim.
          float shade = clamp( 1.0 - uContact * contact, 0.0, 1.0 ) * clamp( 1.0 - uCrease * crease, 0.0, 1.0 );
          gl_FragColor = vec4( max( ( c * mix( 1.0, gi.a, uAo ) + gi.rgb * tint * uGi * open ) * shade + through * open, vec3( 0.0 ) ), 1.0 );
        }`,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.gather);
  }

  setSize(width: number, height: number) {
    this.a.setSize(Math.ceil(width / 2), Math.ceil(height / 2));
    this.b.setSize(Math.ceil(width / 2), Math.ceil(height / 2));
    this.uniforms.uPixel.value.set(1 / width, 1 / height);
  }

  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget) {
    const u = this.uniforms;
    u.uProj.value.copy(this.camera.projectionMatrix);
    u.uProjInv.value.copy(this.camera.projectionMatrixInverse);
    u.uKeyPos.value.copy(this.keyWorld).applyMatrix4(this.camera.matrixWorldInverse);
    u.tColor.value = readBuffer.texture;
    this.quad.material = this.gather;
    renderer.setRenderTarget(this.a);
    this.quad.render(renderer);
    this.quad.material = this.blur;
    u.tGI.value = this.a.texture;
    u.uDir.value.set(1, 0);
    renderer.setRenderTarget(this.b);
    this.quad.render(renderer);
    u.tGI.value = this.b.texture;
    u.uDir.value.set(0, 1);
    renderer.setRenderTarget(this.a);
    this.quad.render(renderer);
    this.quad.material = this.composite;
    u.tGI.value = this.a.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  dispose() {
    this.gather.dispose();
    this.blur.dispose();
    this.composite.dispose();
    this.quad.dispose();
    this.a.dispose();
    this.b.dispose();
  }
}

/** Photographic finish in display space: grade, vignette, a touch of lateral chromatic aberration, film grain. */
export const FinishShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uTime: { value: 0 },
    uGrain: { value: 0.035 },
    uVignette: { value: 0.32 },
    uAberration: { value: 0.0015 },
    uAspect: { value: 1 },
    // Grade (ASC CDL per channel, then saturation), identity by default; see tools/fitgrade.py.
    uSlope: { value: new THREE.Vector3(1, 1, 1) },
    uOffset: { value: new THREE.Vector3(0, 0, 0) },
    uPower: { value: new THREE.Vector3(1, 1, 1) },
    uSaturation: { value: 1 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime, uGrain, uVignette, uAberration, uAspect, uSaturation;
    uniform vec3 uSlope, uOffset, uPower;
    varying vec2 vUv;
    float hash( vec2 p ) { p = fract( p * vec2( 443.897, 441.423 ) ); p += dot( p, p.yx + 19.19 ); return fract( ( p.x + p.y ) * p.x ); }
    void main() {
      vec2 c = vUv - 0.5;
      vec2 off = c * uAberration * length( c ) * 4.0;
      vec3 col;
      col.r = texture2D( tDiffuse, vUv - off ).r;
      col.g = texture2D( tDiffuse, vUv ).g;
      col.b = texture2D( tDiffuse, vUv + off ).b;
      // Grade, in display space like a colourist's: slope / offset / power per channel (ASC CDL),
      // then saturation about the luma. An ordinary deterministic grade; the values of a shot are
      // fitted on the film frame by tools/fitgrade.py.
      col = pow( clamp( col * uSlope + uOffset, 0.0, 1.0 ), uPower );
      col = clamp( mix( vec3( dot( col, vec3( 0.2126, 0.7152, 0.0722 ) ) ), col, uSaturation ), 0.0, 1.0 );
      vec2 vc = c * vec2( uAspect, 1.0 );
      float vig = 1.0 - uVignette * smoothstep( 0.25, 1.05, length( vc ) * 1.15 );
      col *= vig;
      float g = hash( gl_FragCoord.xy + fract( uTime * 7.31 ) * 917.0 ) - 0.5;
      // Grain is stronger in the mid-tones, like film.
      float lum = dot( col, vec3( 0.299, 0.587, 0.114 ) );
      col += g * uGrain * ( 0.4 + 0.6 * ( 1.0 - abs( lum * 2.0 - 1.0 ) ) );
      gl_FragColor = vec4( col, 1.0 );
    }`,
};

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
