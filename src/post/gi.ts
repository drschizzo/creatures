import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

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
