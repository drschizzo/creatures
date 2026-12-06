import * as THREE from 'three';
import { Pass } from 'three/addons/postprocessing/Pass.js';

const COUNT = 1100;
/** Half-extents of the box of water the motes live in; they wrap at its faces. */
const BOX = new THREE.Vector3(8, 5, 8);

/**
 * Marine snow: what floats in the water and gives the travel something to be read against.
 *
 * Drawn after the depth of field, straight over its output, rather than as geometry in the scene.
 * A speck a pixel wide cannot be blurred well by a screen-space gather (it came out as hard white
 * dots near the focal plane and clipped blobs away from it), so each mote works out its own
 * circle of confusion with the lens's formula and draws its disc itself: a soft fleck when sharp,
 * a wide, faint, feathered disc when not, its light shared out over the disc. The creature hides
 * them through the G-buffer's depth.
 *
 * Everything per mote happens in the vertex shader (drift, wrap, fades); the CPU only moves the
 * water.
 */
export class MotesPass extends Pass {
  /** Amount (0 = none): up to 1 it is how many are shown, beyond 1 they also grow. */
  amount = 1;
  private readonly drift = new THREE.Vector3();
  private readonly scene = new THREE.Scene();
  private readonly geometry = new THREE.InstancedBufferGeometry();
  private readonly uniforms = {
    tDepth: { value: null as THREE.Texture | null },
    uRes: { value: new THREE.Vector2(1, 1) },
    uBox: { value: BOX },
    uDrift: { value: this.drift },
    uTime: { value: 0 },
    uGrow: { value: 1 },
    uRange: { value: 10 },
    uFocus: { value: 10 },
    uAperture: { value: 0 },
    uMaxBlur: { value: 16 },
    uNear: { value: 0.1 },
    uFar: { value: 100 },
    uBg: { value: new THREE.Color(0.02, 0.02, 0.02) },
    /** 1 on a pale backdrop: motes cover (a shade lighter, a few darker) instead of adding light. */
    uPale: { value: 0 },
  };

  /** `dof`: the uniforms of the depth-of-field pass, so both agree on the lens. */
  constructor(
    private camera: THREE.PerspectiveCamera,
    depth: THREE.Texture,
    private dof: { enabled: boolean; uniforms: { uFocus: { value: number }; uAperture: { value: number }; uMaxBlur: { value: number } } },
  ) {
    super();
    this.needsSwap = false;
    this.uniforms.tDepth.value = depth;

    const quad = new THREE.PlaneGeometry(2, 2);
    this.geometry.index = quad.index;
    this.geometry.setAttribute('position', quad.getAttribute('position'));
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    const home = new Float32Array(COUNT * 3), rand = new Float32Array(COUNT * 4);
    for (let i = 0; i < COUNT; i++) {
      home.set([(rnd() * 2 - 1) * BOX.x, (rnd() * 2 - 1) * BOX.y, (rnd() * 2 - 1) * BOX.z], i * 3);
      rand.set([rnd(), rnd(), rnd(), rnd()], i * 4);
    }
    this.geometry.setAttribute('aHome', new THREE.InstancedBufferAttribute(home, 3));
    this.geometry.setAttribute('aRand', new THREE.InstancedBufferAttribute(rand, 4));

    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        attribute vec3 aHome;
        attribute vec4 aRand;
        uniform vec3 uBox, uDrift;
        uniform vec2 uRes;
        uniform float uTime, uGrow, uRange, uFocus, uAperture, uMaxBlur;
        varying vec2 vPx;
        varying vec4 vShape; // radius of the disc (px), feather (px), aspect, rotation
        varying vec3 vLook;  // strength, tone (warm..cool), shade (pale backdrops)
        varying float vZ;
        const float TAU = 6.2831853;
        void main() {
          // Sizes follow a steep law: a haze of fine dust, some flecks, a handful of flakes.
          float flake = step( 0.955, aRand.w );
          float size = mix( 0.008 + 0.034 * pow( aRand.x, 4.0 ), 0.035 + 0.045 * aRand.x, flake );
          // Slow eddies: each mote loops on its own, the small ones livelier.
          float ph = aRand.y * TAU, sp = 0.18 + 0.32 * aRand.z;
          vec3 eddy = vec3(
            sin( uTime * sp + ph ) + 0.5 * sin( uTime * sp * 2.3 + ph * 3.1 ),
            sin( uTime * sp * 0.8 + ph * 1.7 ) + 0.5 * cos( uTime * sp * 1.9 + ph ),
            cos( uTime * sp * 1.1 + ph * 2.3 ) + 0.5 * sin( uTime * sp * 2.7 + ph * 0.7 ) ) * ( 0.05 + 0.07 * aRand.w );
          vec3 p = mod( aHome + uDrift + eddy + uBox, 2.0 * uBox ) - uBox;

          // They fade at the faces of the box instead of popping when they wrap; none among the
          // coat, nor between the lens and the creature where they would read as dirt on it.
          vec3 e = ( uBox - abs( p ) ) / 0.8;
          float k = clamp( min( e.x, min( e.y, e.z ) ), 0.0, 1.0 );
          k *= smoothstep( 2.9, 3.9, length( p ) );
          vec4 mv = viewMatrix * vec4( p, 1.0 );
          float z = -mv.z;
          if ( z < uRange ) {
            float lateral = length( mv.xy );
            k *= smoothstep( 0.0, 0.7, lateral - 2.7 * max( z, 0.0 ) / uRange );
          }
          k *= smoothstep( 0.3, 1.2, z );

          float pxPerUnit = projectionMatrix[ 1 ][ 1 ] * uRes.y * 0.5 / max( z, 1e-3 );
          float r = size * uGrow * pxPerUnit;
          // Thinner than a pixel: drawn a pixel wide and fainter, or it would shimmer.
          float rr = max( r, 0.7 );
          float coc = clamp( abs( 1.0 / uFocus - 1.0 / max( z, 1e-3 ) ) * uFocus * uAperture * uMaxBlur, 0.0, uMaxBlur );
          float disc = sqrt( rr * rr + coc * coc );
          float sharp = rr * rr / ( disc * disc );
          // Light is shared out over the disc, though not quite: a strict share makes every
          // defocused mote vanish, and the far ones are what gives the water its depth.
          float strength = ( r * r ) / ( rr * rr ) * pow( sharp, 0.4 );
          // A flake tumbles as it sinks and catches the light now and then.
          float turn = uTime * ( 0.25 + 0.9 * aRand.y ) + aRand.x * TAU;
          float glint = 0.62 + 0.38 * pow( abs( sin( turn ) ), 3.0 );
          strength *= glint * ( 0.4 + 0.6 * aRand.z ) * mix( 1.0, 0.6, flake );

          float feather = max( 1.1, 0.6 * rr + 0.22 * coc );
          float pad = disc + feather + 1.0;
          vShape = vec4( disc, feather, mix( mix( 0.4, 1.0, aRand.w * aRand.w ), 1.0, 1.0 - sharp ), turn * 0.35 + ph );
          vLook = vec3( strength * k, aRand.y, step( 0.74, fract( aRand.x * 7.31 + aRand.z ) ) );
          vPx = position.xy * pad;
          vZ = z;
          vec4 clip = projectionMatrix * mv;
          clip.xy += position.xy * pad * 2.0 / uRes * clip.w;
          gl_Position = k > 0.002 ? clip : vec4( 2.0, 2.0, 2.0, 1.0 );
        }`,
      fragmentShader: /* glsl */ `
        #include <packing>
        uniform sampler2D tDepth;
        uniform vec2 uRes;
        uniform vec3 uBg;
        uniform float uNear, uFar, uPale;
        varying vec2 vPx;
        varying vec4 vShape;
        varying vec3 vLook;
        varying float vZ;
        void main() {
          // A sharp mote is a little oblong fleck; out of focus it rounds into the lens's disc.
          float c = cos( vShape.w ), s = sin( vShape.w );
          vec2 q = vec2( c * vPx.x + s * vPx.y, ( c * vPx.y - s * vPx.x ) / vShape.z );
          float d = length( q );
          float a = 1.0 - smoothstep( vShape.x - vShape.y, vShape.x + vShape.y, d );
          // Denser at the heart, so a disc reads as a soft glow and not as a cut-out.
          a *= 0.72 + 0.28 * exp( -2.5 * d * d / ( vShape.x * vShape.x ) );
          float scene = -perspectiveDepthToViewZ( texture2D( tDepth, gl_FragCoord.xy / uRes ).x, uNear, uFar );
          a *= smoothstep( 0.0, 0.25, scene - vZ ) * vLook.x;
          if ( a < 0.002 ) discard;
          // Slightly warm to slightly cool, never coloured.
          vec3 tone = mix( vec3( 1.0, 0.95, 0.86 ), vec3( 0.9, 0.96, 1.0 ), vLook.y );
          // Dark water: they add light. Pale backdrop: most are a shade lighter than it, one in
          // four a shade darker, laid over.
          vec3 lit = mix( 0.62 * tone, mix( uBg, vec3( 1.3 ), 0.8 ) * tone, uPale );
          vec3 col = mix( lit, uBg * 0.84, uPale * vLook.z );
          a = min( a * mix( 1.0, 0.9, uPale ), 1.0 );
          gl_FragColor = vec4( col * a, a * uPale );
        }`,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(this.geometry, material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  /** Motes read against the backdrop: light added on a dark one, a shade of it on a pale one. */
  tint(bg: THREE.Color) {
    this.uniforms.uBg.value.copy(bg);
    this.uniforms.uPale.value = bg.r + bg.g + bg.b < 0.6 ? 0 : 1;
  }

  /** The water goes by: `velocity` is the camera's, dt is 0 when the animation is paused. */
  advance(velocity: THREE.Vector3, dt: number) {
    this.uniforms.uTime.value += dt;
    this.drift.addScaledVector(velocity, -dt);
    this.drift.y -= 0.012 * dt;
    // Kept within one box: the shader wraps anyway, and a long session would lose precision.
    this.drift.set(this.drift.x % (2 * BOX.x), this.drift.y % (2 * BOX.y), this.drift.z % (2 * BOX.z));
  }

  render(renderer: THREE.WebGLRenderer, _write: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget) {
    if (this.amount <= 0) return;
    const u = this.uniforms;
    this.geometry.instanceCount = Math.min(COUNT, Math.round(COUNT * Math.min(1, this.amount)));
    u.uGrow.value = Math.max(1, this.amount);
    u.uRes.value.set(readBuffer.width, readBuffer.height);
    u.uRange.value = this.camera.position.length() || 1;
    u.uNear.value = this.camera.near;
    u.uFar.value = this.camera.far;
    u.uFocus.value = this.dof.uniforms.uFocus.value;
    u.uAperture.value = this.dof.enabled ? this.dof.uniforms.uAperture.value : 0;
    u.uMaxBlur.value = this.dof.uniforms.uMaxBlur.value;
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(readBuffer);
    renderer.render(this.scene, this.camera);
    renderer.autoClear = autoClear;
  }

  dispose() {
    this.geometry.dispose();
  }
}
