import * as THREE from 'three';

/**
 * Flesh material: MeshPhysicalMaterial (clearcoat for the wet look, sheen for the velvety
 * grazing angles) plus a cheap subsurface-scattering term injected into every direct light.
 * Thin parts (tentacles, frills) let the back light through and glow with a saturated
 * version of their own colour, which is most of what makes the reference look "alive".
 *
 * Every material (colour, shadow depth, G-buffer normals) shares the same wave deformation,
 * injected right after <begin_vertex>, so shadows, AO and depth of field follow the motion.
 */
export const sss = {
  /** Mottling of the skin (slow wander of tone and roughness), as a multiplier of each material's own. */
  uMottle: { value: 0.3 },
  /** Dark grains on the skin, same. */
  uSpeck: { value: 0 },
  uSssDistortion: { value: 0.35 },
  uSssPower: { value: 2.2 },
  uSssScale: { value: 1.12 },
  uSssAmbient: { value: 0.66 },
  uSssWrap: { value: 0.6 },
  uSssTint: { value: new THREE.Color(1.0, 0.72, 0.62) },
  /** Strength of the baked one-bounce light (bake.ts). */
  uBounce: { value: 1.4 },
  /** How much the baked sky visibility also dims direct light (shadow maps miss the finest crevices). */
  uDirectOcc: { value: 0.47 },
  /** Light through the material, from the shadow maps: extinction per world unit and strength. */
  uSssDensity: { value: 9 },
  uSssThrough: { value: 1.74 },
  /** Scattering distance (world units): parts whose radius of curvature is below it are lit all the way round. */
  uSssRadius: { value: 0.17 },
  /** How much dim regions take the deep colour of light that travelled far inside the material. */
  uSssDeep: { value: 1.1 },
  /** How much fully lit faces pale (the non-dominant channels rise): light that only crossed the surface layers is hardly filtered. */
  // (0.3 bleached the lit orange straws to pale yellow; the owner wants them light orange.)
  uSssPale: { value: 0.16 },
  /** Materials with a scatter colour of their own (`inner`): strength of the tint, and of the pale rim. */
  uInnerTint: { value: 0.65 },
  uInnerRim: { value: 1.2 },
};

/** Depth range of the key lights' shadow cameras (main.ts must use the same). */
export const SHADOW_RANGE = { near: 1, far: 20 };

/**
 * Waves are a smooth field of travelling sines in creature space, weighted by the distance to an
 * anchor (the foot of a tree, the centre of a floater), so that the root stays put and extremities
 * float. Because the field is continuous, anything attached to the body (polyps, frills) moves with
 * it. Tentacles add their own sway, phased by their root position so ripples run across them.
 */
export const waves = {
  uTime: { value: 0 },
  uWaveAmp: { value: 0.37 },
  /** Irregularity of the elements' shapes (sideways meander, swellings): 0 = straight off the lathe. */
  uOrganic: { value: 1 },
  /** How much a leaning element bends instead of turning stiffly about its root (0 rigid, 1 a clamped rod). */
  uSoft: { value: 0.6 },
  uWaveSpeed: { value: 1.28 },
  uSway: { value: 1 },
  uRipple: { value: 1 },
  uSize: { value: 6 },
  uReach: { value: 4 },
  uAnchor: { value: new THREE.Vector3() },
  // Gait (set by the locomotion, motion.ts): one coherent wave running along the body from head
  // to tail, on top of the ambient waves. Heading, side and up directions in creature space;
  // amplitudes along (side, up, heading); phase = dot(p − anchor, uGaitWave) + uGaitPhase
  // (a function of the wave clock alone, so stepping the simulation by hand moves the gait too);
  // uGaitEnv.xyz · (p − anchor) is −1 at the tail and +1 at the head (the tail swings widest),
  // and uGaitEnv.w = 1 pins the wave at the anchor like the ambient waves (creatures on a foot).
  uGaitAxis: { value: new THREE.Vector3(1, 0, 0) },
  uGaitSide: { value: new THREE.Vector3(0, 0, 1) },
  uGaitUp: { value: new THREE.Vector3(0, 1, 0) },
  uGaitAmp: { value: new THREE.Vector3() },
  uGaitWave: { value: new THREE.Vector3() },
  uGaitEnv: { value: new THREE.Vector4() },
  /** Phase of the stride, radians; advanced by motion.ts at its own cadence (not the ambient waves'). */
  uGaitPhase: { value: 0 },
  // Ribbon (a sheet built flat along x and rolled into meanders by the shader, see setRibbon):
  // x = wave number along the sheet, y = steepest angle of the folds, z = 1 when on, w = J0(angle).
  uRibbon: { value: new THREE.Vector4() },
  // Harmonics of the centreline, across (x) and in depth (z).
  uRibbonX: { value: new THREE.Vector2() },
  uRibbonZ: { value: new THREE.Vector3() },
  // x = length the elements must fit in a hollow, y = half the wall, z = radians of fold per radian of stride.
  uRibbonL: { value: new THREE.Vector3() },
  // x = sky visibility at the bottom of a fold, y = height of the rim, z = depth over which the folds darken.
  uRibbonO: { value: new THREE.Vector3( 1, 0, 1 ) },
};

/** Bessel function of the first kind (series; fine for the small arguments used here). */
function besselJ(n: number, x: number): number {
  let sum = 0, term = Math.pow(x / 2, n);
  for (let k = 1; k <= n; k++) term /= k;
  for (let m = 0; m < 20; m++) {
    sum += term;
    term *= -(x * x) / 4 / ((m + 1) * (m + 1 + n));
  }
  return sum;
}

export interface Ribbon {
  /** Wave number of the folds along the sheet (radians per unit of its length). */
  kappa: number;
  /** Steepest angle of the centreline to the direction the folds run in, radians. */
  angle: number;
  /** Longest element of the coat, and half the thickness of the wall. */
  length: number;
  half: number;
  /** Height of the rim, and how dark the bottom of a fold is (sky visibility). */
  top: number;
  shade: number;
}

/**
 * A ribbon is a sheet built flat (length along x, thickness along z) whose centreline the shader
 * bends into a sine-generated curve: its angle to x is angle·sin(κs + phase), the shape of river
 * meanders, which keeps the sheet's length. As the phase advances the folds travel along the
 * sheet for ever, like a train of waves, while each point of it only goes round a small loop.
 * The curve has a closed form (Jacobi–Anger): x = J0·s + Σ J2k/(kκ)·sin 2kψ, z = −Σ 2J2k+1/((2k+1)κ)·cos (2k+1)ψ.
 */
export function setRibbon(r: Ribbon | null) {
  if (!r) {
    waves.uRibbon.value.set(0, 0, 0, 1);
    return;
  }
  const J = (n: number) => besselJ(n, r.angle);
  waves.uRibbon.value.set(r.kappa, r.angle, 1, J(0));
  waves.uRibbonX.value.set(J(2) / r.kappa, J(4) / (2 * r.kappa));
  waves.uRibbonZ.value.set((2 * J(1)) / r.kappa, (2 * J(3)) / (3 * r.kappa), (2 * J(5)) / (5 * r.kappa));
  waves.uRibbonL.value.set(r.length, r.half, waves.uRibbonL.value.z || 1);
  waves.uRibbonO.value.set(r.shade, r.top, 0.9);
}

/** Fraction of the flat sheet's length that the folded one spans. */
export function ribbonSpan(angle: number): number {
  return besselJ(0, angle);
}

/**
 * CPU mirror of the ribbon (ribbonLine, ribbonScale in the shader): where the point of the flat
 * sheet at (s, o) is carried, the angle it is turned by, and the scale of an element rooted there.
 */
export function ribbonAt(s: number, o: number, out: { x: number; z: number; turn: number; scale: number }) {
  const R = waves.uRibbon.value, X = waves.uRibbonX.value, Z = waves.uRibbonZ.value, L = waves.uRibbonL.value;
  const psi = R.x * s + L.z * waves.uGaitPhase.value;
  const th = R.y * Math.sin(psi);
  const cx = R.w * s + X.x * Math.sin(2 * psi) + X.y * Math.sin(4 * psi);
  const cz = -(Z.x * Math.cos(psi) + Z.y * Math.cos(3 * psi) + Z.z * Math.cos(5 * psi));
  out.x = cx - Math.sin(th) * o;
  out.z = cz + Math.cos(th) * o;
  out.turn = th;
  const hollow = Math.max(0, R.y * R.x * Math.cos(psi) * Math.min(1, Math.max(-1, o / L.y)));
  out.scale = 1 / (1 + (L.x * hollow) / (1 - hollow * L.y));
}


const WAVE_PARS = /* glsl */ `
// (The colour pass is drawn after a depth-only go of the same geometry: see ScenePass.)
invariant gl_Position;
uniform float uOrganic, uSoft, uTime, uWaveAmp, uWaveSpeed, uSway, uRipple, uSize, uReach, uGaitPhase;
uniform vec3 uAnchor;
uniform vec3 uGaitAxis, uGaitSide, uGaitUp, uGaitAmp, uGaitWave;
uniform vec4 uGaitEnv;
uniform vec4 uRibbon;
uniform vec2 uRibbonX;
uniform vec3 uRibbonZ, uRibbonL, uRibbonO;
#ifdef USE_INSTANCING
attribute float aGrad;
// rgb: colour at the root; w: static curl (attributes are scarce: WebGL allows 16).
attribute vec4 iBase;
attribute vec3 iOffset;
#define iBend iBase.w
#else
attribute float aThin;
#endif

float waveFlex( vec3 p ) {
  float d = clamp( length( p - uAnchor ) / uReach, 0.0, 1.0 );
  return d * d * ( 3.0 - 2.0 * d ) * 0.7 + d * 0.3;
}

vec3 waveField( vec3 p ) {
  float t = uTime * uWaveSpeed;
  vec3 q = p / uSize * 6.2831853;
  vec3 w = vec3(
    sin( dot( q, vec3( 0.9, 0.35, 0.2 ) ) * 0.9 - t * 1.10 )        + 0.45 * sin( dot( q, vec3( -0.2, 0.8, 0.55 ) ) * 1.9 - t * 1.70 + 1.7 ),
    sin( dot( q, vec3( 0.25, 0.9, -0.3 ) ) * 0.8 - t * 0.90 + 2.1 ) + 0.45 * sin( dot( q, vec3( 0.7, -0.2, 0.6 ) ) * 1.7 - t * 1.55 + 0.3 ),
    sin( dot( q, vec3( -0.4, 0.25, 0.9 ) ) * 1.0 - t * 1.00 + 4.2 ) + 0.45 * sin( dot( q, vec3( 0.5, 0.6, -0.45 ) ) * 2.0 - t * 1.85 + 2.9 )
  );
  return w * ( uWaveAmp * uSize * 0.022 );
}

// Locomotion: the wave that pushes the creature along. Mirrored on the CPU in physics.ts.
vec3 gaitField( vec3 p, float flex ) {
  vec3 r = p - uAnchor;
  float tail = 0.45 + 0.55 * clamp( 0.5 - 0.5 * dot( r, uGaitEnv.xyz ), 0.0, 1.0 );
  float th = dot( r, uGaitWave ) + uGaitPhase;
  vec3 g = uGaitSide * ( sin( th ) * uGaitAmp.x ) + uGaitUp * ( sin( th + 1.3 ) * uGaitAmp.y ) + uGaitAxis * ( cos( th ) * uGaitAmp.z );
  return g * ( mix( tail, flex, uGaitEnv.w ) * uSize * 0.022 );
}

// Ribbon (see setRibbon): centreline of the folded sheet at length s along the flat one, the
// angle it is turned by there and its curvature. Mirrored on the CPU (ribbonAt).
vec2 ribbonLine( float s, out float turn, out float curve ) {
  float psi = uRibbon.x * s + uRibbonL.z * uGaitPhase;
  turn = uRibbon.y * sin( psi );
  curve = uRibbon.y * uRibbon.x * cos( psi );
  return vec2(
    uRibbon.w * s + uRibbonX.x * sin( 2.0 * psi ) + uRibbonX.y * sin( 4.0 * psi ),
    -( uRibbonZ.x * cos( psi ) + uRibbonZ.y * cos( 3.0 * psi ) + uRibbonZ.z * cos( 5.0 * psi ) ) );
}
vec3 ribbonTurn( vec3 v, float turn ) {
  float c = cos( turn ), s = sin( turn );
  return vec3( v.x * c - v.z * s, v.y, v.x * s + v.z * c );
}
// Point p of the flat sheet (length along x, thickness along z), carried onto the folded one.
vec3 ribbonPoint( vec3 p, out float turn, out float curve ) {
  vec2 c = ribbonLine( p.x, turn, curve );
  return vec3( c.x - sin( turn ) * p.z, p.y, c.y + cos( turn ) * p.z );
}
// In the hollow of a fold the wall closes in on what grows out of it: elements rooted at depth o
// shrink by as much as the wall converges over their length, so they stand exactly as close
// together (relative to their size) as on the flat sheet their collisions are solved on.
float ribbonScale( float o, float curve ) {
  float hollow = max( 0.0, curve * clamp( o / uRibbonL.y, -1.0, 1.0 ) );
  return 1.0 / ( 1.0 + uRibbonL.x * hollow / ( 1.0 - hollow * uRibbonL.y ) );
}
// Sky seen from a face of the sheet: all of it on a crest, little at the bottom of a fold
// (each face lines one fold from crest to crest), opening out again towards the rim.
float ribbonOpen( vec3 p ) {
  if ( uRibbon.z < 0.5 ) return 1.0;
  float psi = uRibbon.x * p.x + uRibbonL.z * uGaitPhase;
  float u = 0.5 - 0.5 * clamp( p.z / uRibbonL.y, -1.0, 1.0 ) * cos( psi );
  float open = mix( uRibbonO.x, 1.0, u * u * ( 3.0 - 2.0 * u ) );
  return mix( open, 1.0, smoothstep( uRibbonO.y - uRibbonO.z, uRibbonO.y + 0.1, p.y ) );
}

vec3 waveDisp( vec3 p ) {
  float flex = waveFlex( p );
  return waveField( p ) * flex + gaitField( p, flex );
}

// Rotation taking unit vector a towards unit vector b (Rodrigues), by "part" of the angle
// between them, applied to v.
vec3 coatRotate( vec3 v, vec3 a, vec3 b, float part ) {
  vec3 k = cross( a, b );
  float s = length( k );
  if ( s < 1e-6 ) return v;
  k /= s;
  float angle = atan( s, dot( a, b ) ) * part;
  float c = cos( angle );
  return v * c + cross( k, v ) * sin( angle ) + k * dot( k, v ) * ( 1.0 - c );
}
// A leaning element bends like a rod held at its root rather than turning stiffly about it:
// the share of the lean reached at height g (0 root, 1 tip) is the chord of a clamped rod
// pushed at its end, g(3 - g)/2. The tip still lands exactly where the physics put it, and the
// head, near the tip, stays within a hair of the capsule that was collided.
float coatChord( float g ) {
  return mix( 1.0, g * ( 3.0 - g ) * 0.5, uSoft );
}
// The same for directions: the slope of that rod at g.
float coatSlope( float g ) {
  return mix( 1.0, g * ( 3.0 - 1.5 * g ), uSoft );
}
#ifdef USE_INSTANCING
// Nothing that grew is straight off a lathe: each element meanders a little on its way up and
// swells and narrows along its length, which is most of what makes a coat read as living tissue
// rather than as moulded plastic.
vec3 coatHash( vec3 p ) {
  p = fract( p * vec3( 443.897, 441.423, 437.195 ) );
  p += dot( p, p.yzx + 19.19 );
  return fract( ( p.xxy + p.yzz ) * p.zyx );
}
// Sideways offset of the axis at height g (0 root, 1 tip), in the instance's own x / z, in widths.
// It is nil at the root and returns to the axis, flat, at the tip: the head stays on the capsule
// the physics collides. Most of it follows a field that varies slowly over the body, so that
// neighbours lean the same way (groomed, and they do not meander into each other); the rest is
// the element's own. "slope" is its derivative in g.
vec2 organicBow( vec3 root, mat3 M, float g, out vec2 slope ) {
  vec3 h = coatHash( root / uSize * 7.31 + 0.137 );
  vec3 q = root / uSize * 7.0;
  vec3 field = vec3( sin( q.y * 1.3 + 1.7 * sin( q.z ) ), sin( q.z * 1.1 + 1.3 * sin( q.x ) ), sin( q.x * 1.2 + 1.9 * sin( q.y ) ) );
  vec2 d1 = vec2( dot( field, normalize( M[ 0 ] ) ), dot( field, normalize( M[ 2 ] ) ) );
  float a = 6.2831853 * h.x;
  d1 = d1 * 0.75 + vec2( cos( a ), sin( a ) ) * 0.3;
  float b = 6.2831853 * h.y;
  vec2 d2 = vec2( cos( b ), sin( b ) ) * ( 0.1 + 0.3 * h.z );
  float k = 1.0 - g;
  float b1 = 6.75 * g * k * k, s1 = 6.75 * k * ( 1.0 - 3.0 * g );
  float b2 = 1.5 * sin( 6.2831853 * g ) * k, s2 = 1.5 * ( 6.2831853 * cos( 6.2831853 * g ) * k - sin( 6.2831853 * g ) );
  slope = ( d1 * s1 + d2 * s2 ) * uOrganic;
  return ( d1 * b1 + d2 * b2 ) * uOrganic;
}
// Width at height g, as a factor (around 1); "slope" is its derivative in g.
float organicSwell( vec3 root, float g, out float slope ) {
  vec3 h = coatHash( root / uSize * 5.17 + 0.731 );
  float f1 = 4.0 + 5.0 * h.x, p1 = 6.2831853 * h.y;
  float f2 = 11.0 + 6.0 * h.z, p2 = 6.2831853 * h.x;
  float a1 = 0.085 * uOrganic, a2 = 0.035 * uOrganic;
  // (Nil at the root, where neighbours stand closest and nothing can move apart.)
  float rise = smoothstep( 0.0, 0.25, g ), dRise = 6.0 * ( g / 0.25 ) * ( 1.0 - g / 0.25 ) / 0.25 * step( g, 0.25 );
  float w = a1 * sin( f1 * g + p1 ) + a2 * sin( f2 * g + p2 ) + ( h.y - 0.5 ) * 0.1 * uOrganic;
  slope = dRise * w + rise * ( a1 * f1 * cos( f1 * g + p1 ) + a2 * f2 * cos( f2 * g + p2 ) );
  return 1.0 + rise * w;
}
#endif
`;

interface WaveOptions {
  sway: number;
  ripple: boolean;
  height: number;
  /** Strength of the organic irregularity of the shape (0 for rigid things). */
  organic: number;
}

function waveDeform(opts: WaveOptions): string {
  return /* glsl */ `
#ifdef USE_INSTANCING
  {
    vec3 root = instanceMatrix[ 3 ].xyz;
    mat3 M = mat3( instanceMatrix );
    ${coatAxes(opts.height)}
    ${
      opts.organic > 0
        ? `{
      vec2 bowSlope; float swellSlope;
      float swell = organicSwell( root, aGrad, swellSlope );
      transformed.xz = transformed.xz * swell + organicBow( root, M, aGrad, bowSlope ) * ${(0.5 * opts.organic).toFixed(3)};
    }`
        : ''
    }
    // Static curl, sideways along the instance's own X axis.
    vec3 local = M * transformed + normalize( M[ 0 ] ) * iBend * aGrad * aGrad * coatLen;
    // The element leans from its root so that its tip lands where the physics put it
    // (iOffset, see physics.ts), bending on the way (coatChord).
    local = coatRotate( local, coatA, coatB, coatChord( aGrad ) );
    vec3 carried = waveDisp( root );
    if ( uRibbon.z > 0.5 ) {
      float turn, curve;
      carried += ribbonPoint( root, turn, curve ) - root;
      local = ribbonTurn( local, turn ) * ribbonScale( root.z, curve );
    }
    transformed = inverse( M ) * ( local + carried );
  }
#else
  {
    vec3 delta = waveDisp( transformed );
    if ( uRibbon.z > 0.5 ) {
      float turn, curve;
      delta += ribbonPoint( transformed, turn, curve ) - transformed;
    }
    ${
      opts.ripple
        ? `float v = clamp( ( aThin - 0.65 ) / 0.35, 0.0, 1.0 );
    float t = uTime * uWaveSpeed;
    vec3 q = transformed / uSize * 6.2831853;
    float rip = sin( dot( q, vec3( 4.1, 2.3, -3.2 ) ) - t * 2.2 ) + 0.6 * sin( dot( q, vec3( -2.7, 3.9, 3.3 ) ) - t * 1.7 + 1.3 );
    delta += normal * rip * v * v * uRipple * uSize * 0.012;`
        : ''
    }
    transformed += delta;
  }
#endif
`;
}

/** Rest axis (coatA) and current axis (coatB) of an instance, in creature space. */
function coatAxes(height: number): string {
  return /* glsl */ `
    float coatLen = length( instanceMatrix[ 1 ].xyz ) * ${height.toFixed(3)};
    vec3 coatRest = normalize( instanceMatrix[ 1 ].xyz ) * coatLen + normalize( instanceMatrix[ 0 ].xyz ) * iBend * coatLen;
    vec3 coatA = normalize( coatRest );
    vec3 coatB = normalize( coatRest + iOffset );`;
}

/** Normals follow the same lean. */
function normalDeform(opts: WaveOptions): string {
  const height = opts.height;
  return /* glsl */ `
#ifdef USE_INSTANCING
  {
    mat3 M = mat3( instanceMatrix );
    ${
      opts.organic > 0
        ? `{
      // The meander and the swellings tilt the surface: a wall that moves sideways by o(y) or
      // widens by s(y) has its normal lowered by the slope.
      vec2 bowSlope; float swellSlope;
      float swell = organicSwell( instanceMatrix[ 3 ].xyz, aGrad, swellSlope );
      organicBow( instanceMatrix[ 3 ].xyz, M, aGrad, bowSlope );
      objectNormal.y -= ( dot( objectNormal.xz, bowSlope ) * ${(0.5 * opts.organic).toFixed(3)} + dot( objectNormal.xz, position.xz ) * swellSlope / swell ) / ${height.toFixed(3)};
      objectNormal = normalize( objectNormal );
    }`
        : ''
    }
    ${coatAxes(height)}
    vec3 sc = vec3( dot( M[ 0 ], M[ 0 ] ), dot( M[ 1 ], M[ 1 ] ), dot( M[ 2 ], M[ 2 ] ) );
    vec3 w = coatRotate( M * ( objectNormal / sc ), coatA, coatB, coatSlope( aGrad ) );
    if ( uRibbon.z > 0.5 ) {
      float turn, curve;
      ribbonLine( instanceMatrix[ 3 ].x, turn, curve );
      w = ribbonTurn( w, turn );
    }
    objectNormal = sc * ( inverse( M ) * w );
  }
#else
  if ( uRibbon.z > 0.5 ) {
    float turn, curve;
    ribbonLine( position.x, turn, curve );
    objectNormal = ribbonTurn( objectNormal, turn );
  }
#endif
`;
}

function injectWaves(shader: THREE.WebGLProgramParametersWithUniforms, opts: WaveOptions) {
  Object.assign(shader.uniforms, waves);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${WAVE_PARS}`)
    .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${normalDeform(opts)}`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>\n${waveDeform(opts)}`);
}

const SSS_FUNCTION = /* glsl */ `
// How far each channel travels inside the material, relative to the furthest (set once per
// fragment from the albedo, before the lights). A fixed "red goes furthest" profile is right for
// flesh and for the orange straws, but it turned everything white beige: in milky white or mint
// silicone no channel is favoured, so what crosses a stem must come out as neutral as it went in.
vec3 sssReach = vec3( 1.0 );
float sssChroma = 0.0;
// The material's milkiness (GLOW) as it applies to this fragment: a pigmented part absorbs what a
// white one scatters on, so the self-glow fades as the fragment gets coloured — or the cups at
// the end of the white stems, which share their material, turn into flat, shadowless violet.
float sssGlow = GLOW;
// What the light is filtered by under the surface. By default the surface colour itself; a
// material with a scatter colour of its own (INNER: white skin, coloured flesh) is white where
// lit and takes that colour only where light has travelled inside — the surface albedo and the
// subsurface colour of film renderers.
vec3 sssBody = vec3( 1.0 );
void sssSetup( const in vec3 albedo ) {
  vec3 fleshHue = vDeep / max( 1e-3, max( vDeep.r, max( vDeep.g, vDeep.b ) ) );
  sssBody = albedo * mix( vec3( 1.0 ), fleshHue, INNER );
  float hi = max( albedo.r, max( albedo.g, albedo.b ) ), lo = min( albedo.r, min( albedo.g, albedo.b ) );
  sssChroma = saturate( 1.6 * ( hi - lo ) / max( hi, 1e-3 ) );
  sssReach = 0.55 + 0.45 * sqrt( sssBody / max( 1e-3, max( sssBody.r, max( sssBody.g, sssBody.b ) ) ) );
  // (A scatter colour of its own spreads the channels further apart.)
  sssReach = mix( sssReach, sssReach * sssReach, INNER );
  sssGlow = mix( GLOW, min( GLOW, 1.5 ), sssChroma );
}

// Light that travelled under the surface comes out deeper and more saturated: each channel is
// absorbed in proportion to how little the material reflects it (albedo^k). The warm tint only
// applies as far as the material has a colour of its own (white stays white).
vec3 sssColor( const in vec3 albedo, float depth ) {
  return pow( max( albedo, vec3( 1e-3 ) ), vec3( 1.0 + depth ) ) * mix( vec3( 1.0 ), uSssTint, 0.35 * sssChroma );
}

// Closed-form light inside a hollow element (bore of a straw, bell of a cup). The fragment lies
// on the inner wall, vCav.x inner radii below the rim; light only enters through the opening.
// With c the cosine between the light and the axis and Lp the lateral part of the light, the ray
// towards the light has 2·(n·Lp)/|Lp| radii of room across the bore and needs h·tan to clear the
// rim: one side of the wall is lit, the other side and the bottom are not — at any resolution,
// and without the bias a shadow map needs at this scale.
float cavityLight( const in vec3 L, const in vec3 n ) {
  float h = vCav.x;
  if ( h <= 0.0 || CAVITY <= 0.0 ) return 1.0;
  vec3 a = normalize( vAxis );
  float c = max( dot( L, a ), 0.0 );
  vec3 Lp = L - a * dot( L, a );
  float s2 = dot( Lp, Lp );
  float wall = 2.0 * dot( n, Lp ) * c - h * s2;
  float bottom = c - h * sqrt( s2 );
  float k = mix( wall, bottom, smoothstep( 0.5, 0.9, dot( n, a ) ) );
  return mix( 1.0, smoothstep( -0.1, 0.35, k ), CAVITY );
}

// Light that crossed the material (translucent shadow maps, after Dachsbacher & Stamminger and
// the transmittance of Jimenez et al.). The shadow map knows where the light entered; how deep
// behind that this fragment lies is the thickness the light had to cross. The maps are comparison
// samplers, so the thickness is bracketed by asking "would I be lit if I were δ closer to the
// light?" for growing δ; each step that turns lit lets through exp(−density·δ), each channel as
// far as the material carries it (sssReach).
#if defined( USE_SHADOWMAP ) && defined( SHADOWMAP_TYPE_PCF )
vec3 sssCrossed( sampler2DShadow map, vec4 coord ) {
  vec3 c = coord.xyz / coord.w;
  if ( c.x < 0.0 || c.x > 1.0 || c.y < 0.0 || c.y > 1.0 || c.z > 1.0 ) return vec3( 0.0 );
  const float zn = ${SHADOW_RANGE.near.toFixed(1)}, zf = ${SHADOW_RANGE.far.toFixed(1)};
  float d = zn * zf / ( zf - c.z * ( zf - zn ) );
  // Depth-buffer units per world unit along the light, at this distance.
  float slope = zf * zn / ( ( zf - zn ) * d * d );
  float prev = texture( map, vec3( c.xy, c.z - 0.006 * slope ) );
  vec3 crossed = vec3( 0.0 );
  float last = 0.006;
  for ( int k = 0; k < 7; k++ ) {
    float delta = 0.012 * exp2( float( k ) * 0.85 );
    float lit = texture( map, vec3( c.xy, c.z - delta * slope ) );
    crossed += max( lit - prev, 0.0 ) * exp( -0.5 * ( delta + last ) * uSssDensity / sssReach );
    prev = max( prev, lit );
    last = delta;
  }
  return crossed;
}
#endif

vec3 sssDirect( const in IncidentLight dl, const in vec3 unshadowed, const in vec3 crossed, const in vec3 n, const in vec3 v, const in vec3 albedo ) {
  float ndl = dot( n, dl.direction );
  // 1. Soft, coloured terminator (diffusion profile): channels that scatter further (the
  //    material's own colour) wrap further around into the shadow side.
  vec3 profile = sssColor( sssBody, 0.6 ) / max( 1e-3, max( sssBody.r, max( sssBody.g, sssBody.b ) ) );
  // How far it wraps depends on the size of the part against the scattering distance
  // (pre-integrated scattering, Penner): a thin stem is filled with light, a broad cushion
  // keeps a terminator. Curvature = change of normal per unit of surface.
  float curvature = length( fwidth( n ) ) / max( length( fwidth( vViewPosition ) ), 1e-5 );
  float filled = saturate( curvature * uSssRadius * sqrt( sssGlow ) );
  vec3 w = uSssWrap * mix( 0.45, 1.25, filled ) * ( 0.35 + 0.65 * profile );
  vec3 wrapped = saturate( ( vec3( ndl ) + w ) / ( 1.0 + w ) );
  wrapped *= wrapped;
  vec3 terminator = max( wrapped - vec3( saturate( ndl ) ), 0.0 ) * albedo;
  // The edge of the cast shadow is softened the same way: a little light leaks past it.
  // (A translucent body carries much more of it under the shadow: a neighbour's cast shadow fades
  // into it over the scattering distance instead of drawing a line.)
  vec3 shadowLeak = ( unshadowed - dl.color ) * saturate( ndl ) * mix( 0.18, 0.8, INNER ) * vThin;
  // What comes out under a cast shadow keeps the surface's colour there: tinted, the shadow's
  // edge would show as a change of colour instead of fading out.
  vec3 under = mix( sssBody, albedo, 0.85 * INNER );
  // 2. Transmission through thin parts (lips, rims, bells, thin stalks) towards the viewer.
  vec3 h = normalize( dl.direction + n * uSssDistortion );
  float through = pow( saturate( dot( v, -h ) ), uSssPower ) * uSssScale * vThin * sqrt( sssGlow );
  vec3 throughLight = mix( dl.color, unshadowed, vThin * 0.85 );
  // 3. Glassy beads act as little lenses: the light that enters on the lit side is gathered into
  //    a bright crescent on the far side, inside the bead.
  float lens = BUBBLE * pow( saturate( 0.25 - ndl ), 2.0 ) * ( 0.35 + 0.65 * saturate( dot( n, v ) ) );
  // 4. What crossed the material arrives on the far side and in the element's own shadow: it
  //    leaves diffusely, coloured by the depth it travelled.
  vec3 glowThrough = crossed * unshadowed * sssColor( under, 0.7 ) * ( 0.35 + 0.65 * saturate( 0.4 - ndl ) ) * uSssThrough * min( sssGlow, 2.5 ) * 0.5
    // Not on thick translucent elements: the thickness is bracketed in a few steps of the shadow
    // map, which on a fat cylinder comes out as a pale band with a sharp edge that comes and goes
    // as it sways (seen and singled out by the owner).
    * ( 1.0 - saturate( 1.5 * INNER ) );
  return terminator * dl.color + shadowLeak * sssColor( under, 0.5 ) + through * sssColor( sssBody, 1.2 ) * throughLight + lens * unshadowed * albedo * 0.55 + glowThrough;
}
`;

// (The light that crossed the material is a soft glow: it is bracketed for two of the key's four
// samples, opposite corners of the soft box, at twice the weight — eight shadow lookups each.)
function injectScattering(chunk: string): string {
  const spotShadow = /(directLight\.color \*= \( directLight\.visible && receiveShadow \) \? getShadow\( spotShadowMap\[ i \][^;]+;)/;
  if (!spotShadow.test(chunk)) console.warn('flesh: spot shadow lookup not found, no light through the material');
  return 'vec3 sssUnshadowed = vec3( 0.0 );\nvec3 sssCrossedLight = vec3( 0.0 );\nsssSetup( material.diffuseColor );\n' + chunk
    .replace(/(get\w+LightInfo\( [^;]+\);)/g, (m) => `${m}\n\t\tsssUnshadowed = directLight.color;\n\t\tsssCrossedLight = vec3( 0.0 );`)
    .replace(spotShadow, (m) => `${m}\n\t\t#ifdef SHADOWMAP_TYPE_PCF\n\t\tif ( receiveShadow ) sssCrossedLight = sssCrossed( spotShadowMap[ i ], vSpotLightCoord[ i ] );\n\t\t#endif`)
    .replace(
    /RE_Direct\( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight \);/g,
    (m) => `directLight.color *= cavityLight( directLight.direction, geometryNormal );\n\t\t${m}\n\t\treflectedLight.directDiffuse += sssDirect( directLight, sssUnshadowed, sssCrossedLight, geometryNormal, geometryViewDir, material.diffuseColor );`,
  );
}

export interface FleshOptions {
  instanced: boolean;
  roughness?: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  sheen?: number;
  side?: THREE.Side;
  /** Multiplier of the tentacle sway (0 for rigid things such as beads). */
  sway?: number;
  /** Irregular, grown shape (meander and swellings; default 1 for what sways, 0 for rigid things). */
  organic?: number;
  /** Mottled, powdery surface: slow variations of tone and of roughness (default 0.16). */
  mottle?: number;
  /** Sparse dark specks on the skin (default 0). */
  speck?: number;
  /** Extra rippling of thin sheets (frills). */
  ripple?: boolean;
  /** Geometry height in instance-scale units (clubs are several ball diameters tall). */
  height?: number;
  /** How dark the root of an instance gets (crevice occlusion between packed elements), 1 = none. */
  baseOcclusion?: number;
  /** aGrad range over which the colour goes from base to tip. */
  gradRange?: [number, number];
  /** Milky, light-filled look: scales the subsurface ambient and transmission (1 = default). */
  glow?: number;
  /**
   * Scatter colour apart from the surface colour (0..1): the instance's deep colour is what light
   * is filtered by under the surface, in every transport term (terminator profile, translucent
   * shadow maps, transmission, far-travelled light in the shadows). The lit surface keeps its
   * own colour: white skin over coloured flesh.
   */
  inner?: number;
  /** Glassy bead shading: see-through core, bright rim, light gathered on the far side. */
  bubble?: boolean;
  /**
   * Hollow elements (aShade.y = depth inside the cavity): strength of the closed-form occlusion
   * of the key and of the ambient light inside the bore or bell (0 = none).
   */
  cavity?: number;
  /** How much the inside of the cavity takes the instance's deep colour (iDeep). */
  deepInside?: number;
  /** How much the outside takes the deep colour towards the tip (last fifth of aGrad): cups darkening to plum at the lip. */
  deepTip?: number;
  /** How much the rounded lip (aShade.z) pales: the thin rim of a tube is the most translucent part. */
  lip?: number;
  /**
   * Spheres heaped on a surface: how much the side turned towards the heap (away from the
   * instance's axis) is occluded by the neighbours it rests on (closed form, sphere on a plane).
   */
  heap?: number;
}

/**
 * Element identity for the screen-space passes, written in the alpha of the G-buffer normals:
 * integer part = a hash of the instance (1..31, 0 for the body), fraction = 0.9 × the baked sky
 * visibility of the fragment (including the cavity term). The subsurface blur uses the identity
 * to keep light inside the element it entered, the GI uses the visibility so that buried parts
 * are not refilled by the bounce.
 */
export const GBUFFER_IDS = 31;

export interface FleshSet {
  color: THREE.MeshPhysicalMaterial;
  /** Shadow-map depth with the same deformation. */
  depth: THREE.MeshDepthMaterial;
  /** View-space normals with the same deformation, for the AO / depth-of-field G-buffer. */
  normal: THREE.MeshNormalMaterial;
  /** Depth only, same deformation: laid down before the colour so hidden fragments are not shaded. */
  prepass: THREE.MeshDepthMaterial;
}

export function makeFlesh(opts: FleshOptions): FleshSet {
  const side = opts.side ?? THREE.FrontSide;
  const waveOpts: WaveOptions = { sway: opts.sway ?? 1, ripple: !!opts.ripple, height: opts.height ?? 1, organic: opts.instanced ? opts.organic ?? ((opts.sway ?? 1) > 0 ? 1 : 0) : 0 };
  // (Beads, coins and pearls are smooth: on them a wandering tone reads as a film of dirt.)
  const mottle = opts.mottle ?? ((opts.sway ?? 1) > 0 || !opts.instanced ? 0.16 : 0), speck = opts.speck ?? 0;
  const occ = opts.baseOcclusion ?? 1;
  const [g0, g1] = opts.gradRange ?? [0, 1];
  const glow = opts.glow ?? 1;
  const cavity = opts.cavity ?? 0, deepInside = opts.deepInside ?? 0, deepTip = opts.deepTip ?? 0, lip = opts.lip ?? 0, heap = opts.heap ?? 0;
  const key = `${opts.instanced ? 'i' : 'm'}-${waveOpts.sway}-${waveOpts.ripple}-${waveOpts.height}-${occ}-${g0}-${g1}-${glow}-${opts.bubble ? 'b' : ''}-${cavity}-${deepInside}-${deepTip}-${lip}-${heap}-${opts.inner ?? 0}-${waveOpts.organic}-${mottle}-${speck}`;
  // Depth inside the cavity in inner radii: the profile stores it for a square instance, the
  // instance's own proportions (length / width) stretch it.
  const cavDepth = 'aShade.y * length( instanceMatrix[ 1 ].xyz ) / max( length( instanceMatrix[ 0 ].xyz ), 1e-5 )';

  const color = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    roughness: opts.roughness ?? 0.5,
    metalness: 0,
    clearcoat: opts.clearcoat ?? 0.35,
    clearcoatRoughness: opts.clearcoatRoughness ?? 0.32,
    sheen: opts.sheen ?? 0.5,
    sheenRoughness: 0.55,
    sheenColor: new THREE.Color(1, 1, 1),
    specularIntensity: 1.0,
    side,
  });

  const instanced = opts.instanced;
  color.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, sss);
    injectWaves(shader, waveOpts);

    // aShade: x = painted shade, y = depth inside the cavity, z = lip (see primitives.ts).
    const vertexDecl = instanced ? 'attribute vec3 iTip;\nattribute vec3 aShade;\nattribute vec3 iVisThin;\nattribute vec3 iBounce;\nattribute vec3 iDeep;' : '';
    const vertexColor = instanced
      ? `vColor.rgb = mix( iBase.rgb, iTip, smoothstep( ${g0.toFixed(3)}, ${g1.toFixed(3)}, aGrad ) );
vColor.rgb *= aShade.x * mix( ${occ.toFixed(3)}, 1.0, pow( smoothstep( 0.0, 0.75, aGrad ), 1.4 ) );
vThin = mix( 0.3, 1.0, aGrad ) * iVisThin.z * aShade.x;
float bakeT = smoothstep( 0.1, 0.9, aGrad );
vVis = mix( iVisThin.x, iVisThin.y, bakeT );
vBounce = iBounce;
vDeep = iDeep;
vCav = vec3( ${cavDepth}, aShade.z, aGrad );
vMot = position * vec3( length( instanceMatrix[ 0 ].xyz ), length( instanceMatrix[ 1 ].xyz ), length( instanceMatrix[ 2 ].xyz ) ) * ( 46.0 / uSize ) + coatHash( instanceMatrix[ 3 ].xyz / uSize * 3.71 ) * 37.0;
{
  ${coatAxes(waveOpts.height)}
  if ( uRibbon.z > 0.5 ) {
    float turn, curve;
    ribbonLine( instanceMatrix[ 3 ].x, turn, curve );
    coatB = ribbonTurn( coatB, turn );
  }
  vAxis = normalize( ( modelViewMatrix * vec4( coatB, 0.0 ) ).xyz );
  vVis *= ribbonOpen( instanceMatrix[ 3 ].xyz );
}`
      : 'vMot = position * ( 46.0 / uSize );\nvThin = aThin;\nvVis = ribbonOpen( position );\nvBounce = vec3( 0.0 );\nvDeep = vec3( 0.0 );\nvCav = vec3( 0.0 );\nvAxis = vec3( 0.0, 1.0, 0.0 );';
    // vCav: x = depth inside the cavity (inner radii, 0 outside), y = lip, z = root → tip.
    const varyings = 'varying float vThin;\nvarying float vVis;\nvarying vec3 vBounce;\nvarying vec3 vDeep;\nvarying vec3 vCav;\nvarying vec3 vAxis;\nvarying vec3 vMot;';

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${varyings}\n${vertexDecl}`)
      .replace('#include <color_vertex>', `#include <color_vertex>\n${vertexColor}`);

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
${varyings}
uniform float uBounce, uDirectOcc, uMottle, uSpeck;
uniform float uSssDistortion, uSssPower, uSssScale, uSssAmbient, uSssWrap, uSssDensity, uSssThrough, uSssRadius, uSssDeep, uSssPale, uInnerTint, uInnerRim;
uniform vec3 uSssTint;
const float GLOW = ${glow.toFixed(3)};
const float BUBBLE = ${opts.bubble ? '1.0' : '0.0'};
const float CAVITY = ${cavity.toFixed(3)};
const float HEAP = ${heap.toFixed(3)};
const float INNER = ${(opts.inner ?? 0).toFixed(3)};
// Skin, not moulded plastic: tone and roughness wander slowly over the surface.
vec3 fleshHash( vec3 p ) {
  p = fract( p * vec3( 443.897, 441.423, 437.195 ) );
  p += dot( p, p.yzx + 19.19 );
  return fract( ( p.xxy + p.yzz ) * p.zyx );
}
float fleshNoise( vec3 p ) {
  vec3 i = floor( p ), f = fract( p );
  f = f * f * ( 3.0 - 2.0 * f );
  float a = mix( mix( fleshHash( i ).x, fleshHash( i + vec3( 1, 0, 0 ) ).x, f.x ), mix( fleshHash( i + vec3( 0, 1, 0 ) ).x, fleshHash( i + vec3( 1, 1, 0 ) ).x, f.x ), f.y );
  float b = mix( mix( fleshHash( i + vec3( 0, 0, 1 ) ).x, fleshHash( i + vec3( 1, 0, 1 ) ).x, f.x ), mix( fleshHash( i + vec3( 0, 1, 1 ) ).x, fleshHash( i + vec3( 1, 1, 1 ) ).x, f.x ), f.y );
  return mix( a, b, f.z );
}
float fleshMottle = 0.5;`,
      )
      // Colour by position on the element rather than by lighting: the inside of a bore or bell
      // goes to the instance's deep colour (the dark plum inside the cups, the red-brown bore of
      // the straws), and the rounded lip pales (gamma lift: lighter and less saturated, the cream
      // rings of the straws).
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  fleshMottle = 0.65 * fleshNoise( vMot ) + 0.35 * fleshNoise( vMot * 2.7 + 5.3 );
  diffuseColor.rgb *= 1.0 + ${mottle.toFixed(3)} * uMottle * ( fleshMottle - 0.5 );
  ${
    speck > 0
      ? `// Specks: a few dark grains, gone before they get smaller than a pixel (they would twinkle).
  vec3 sp = vMot * 2.6;
  vec3 sh = fleshHash( floor( sp ) + 0.5 );
  float grain = step( 0.88, sh.x ) * ( 1.0 - smoothstep( 0.1, 0.24, length( fract( sp ) - 0.5 - ( sh.yzx - 0.5 ) * 0.45 ) ) );
  diffuseColor.rgb *= 1.0 - ${speck.toFixed(3)} * uSpeck * grain * ( 1.0 - smoothstep( 0.2, 0.55, length( fwidth( sp ) ) ) );`
      : ''
  }
}
diffuseColor.rgb = mix( diffuseColor.rgb, vDeep, max( ${deepInside.toFixed(3)} * smoothstep( 0.0, 1.0, vCav.x ), ${deepTip.toFixed(3)} * smoothstep( 0.8, 1.0, vCav.z ) ) );
diffuseColor.rgb = mix( diffuseColor.rgb, pow( max( diffuseColor.rgb, vec3( 1e-4 ) ), vec3( 0.55 ) ), ${lip.toFixed(3)} * vCav.y );`,
      )
      // A skin is not evenly smooth: the highlight breaks up instead of running along the element.
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\nroughnessFactor = clamp( roughnessFactor + ${(mottle * 2.2).toFixed(3)} * uMottle * ( fleshMottle - 0.5 ), 0.05, 1.0 );`)
      .replace('#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>\n${SSS_FUNCTION}`)
      .replace('#include <lights_fragment_begin>', injectScattering(THREE.ShaderChunk.lights_fragment_begin))
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
// Baked lighting: the studio's ambient light only reaches as far as the sky is visible, and what
// is hidden from the sky receives the colour of its neighbours instead (one bounce).
// Two closed forms sharpen it per fragment: inside a bore, the share of the sky seen from a wall
// h radii below the rim (1 − h/√(h²+4)); on a bead of a heap, the side turned towards the heap
// only sees its neighbours (sphere resting on a plane), which draws the dark line under each one.
float cavSky = 1.0 - CAVITY * vCav.x / sqrt( vCav.x * vCav.x + 4.0 );
float heapSky = mix( 1.0, smoothstep( -1.0, 0.45, dot( geometryNormal, normalize( vAxis ) ) ), HEAP );
float skyVis = vVis * cavSky * heapSky;
reflectedLight.indirectDiffuse *= skyVis;
reflectedLight.indirectSpecular *= mix( 1.0, skyVis, 0.85 );
float directVis = mix( 1.0, skyVis, uDirectOcc );
reflectedLight.directDiffuse *= directVis;
reflectedLight.directSpecular *= directVis;
reflectedLight.indirectDiffuse += vBounce * material.diffuseColor * uBounce;
reflectedLight.indirectDiffuse += sssColor( material.diffuseColor, 0.4 ) * vThin * uSssAmbient * sssGlow * sqrt( skyVis );
// Glassy beads are thin milky shells, not solid white balls: what leaves towards the eye depends
// on how much shell the line of sight crosses. Edge-on (the rim) it is the brightest part; just
// inside, the sight goes through to the dim heap below; and the middle picks up the light the
// bead gathers like a lens. Applied to all the diffuse light, so a lit bead reads as a pale ring
// around a dimmer disc with a soft core instead of clipping to a flat white dot; the pinpoint
// highlight is left to the clearcoat.
{
  float mu = saturate( dot( geometryNormal, geometryViewDir ) );
  float shell = 0.62 + 0.7 * pow( 1.0 - mu, 1.5 ) + 0.2 * smoothstep( 0.75, 1.0, mu );
  reflectedLight.directDiffuse *= mix( 1.0, shell, BUBBLE );
  reflectedLight.indirectDiffuse *= mix( 1.0, shell, BUBBLE );
}
// Where little light arrives, what does arrive has travelled far inside the material and has
// been filtered by it at every step: shadows of a milky solid are not grey, they are a deeper,
// more saturated version of its colour (the red-orange slots between pale straws). The
// brightest channel is left alone, the others sink.
{
  vec3 hue = material.diffuseColor / max( 1e-3, max( material.diffuseColor.r, max( material.diffuseColor.g, material.diffuseColor.b ) ) );
  float arriving = dot( reflectedLight.directDiffuse + reflectedLight.indirectDiffuse, vec3( 0.3333 ) ) / max( dot( material.diffuseColor, vec3( 0.3333 ) ), 0.03 );
  // Parts buried among their neighbours (baked sky visibility) are reached the same way.
  float buried = max( 1.0 - smoothstep( 0.0, 0.9, arriving ), 0.9 * ( 1.0 - skyVis ) * ( 1.0 - INNER ) );
  // (With a scatter colour the filter is that colour, and only the light that arrives drives it:
  // the baked visibility is per vertex and would draw straight boundaries across an element.)
  hue = mix( hue, sssBody / max( 1e-3, max( sssBody.r, max( sssBody.g, sssBody.b ) ) ), INNER );
  // …and it must not follow the light that arrives here at all: the edge of a neighbour's cast
  // shadow is a straight line across the element, and a filter keyed to the light turns it into
  // a white / tinted boundary that moves as the elements sway. Light that reaches the root of a
  // translucent element has come down its length from the tip, more filtered the lower it gets
  // and the deeper the element stands among its neighbours — both continuous along it.
  float down = 1.0 - smoothstep( 0.05, 0.95, vCav.z );
  // Seen face-on the sight goes into the flesh; along the silhouette it only crosses the skin:
  // the middle of an element is a little more tinted than its outline (view-dependent, smooth).
  float rimEdge = pow( 1.0 - saturate( dot( geometryNormal, geometryViewDir ) ), 2.2 );
  buried = mix( buried, uInnerTint * ( 0.09 + 0.14 * ( 1.0 - rimEdge ) + 0.55 * down * mix( 0.6, 1.0, 1.0 - vVis ) ), INNER );
  // The other end of the same law: where a lot of light arrives, most of what comes back has
  // only crossed the first layers of the material and is hardly filtered, so fully lit faces
  // are paler than the pigment (the cream faces of the orange straws, the pale lavender of the
  // lit cups in the film), while the dominant channel keeps its level.
  float lit = smoothstep( 0.5, 2.0, arriving );
  vec3 deep = pow( max( hue, vec3( 1e-3 ) ), vec3( uSssDeep * buried - uSssPale * lit * ( 1.0 - INNER ) ) );
  reflectedLight.directDiffuse *= deep;
  reflectedLight.indirectDiffuse *= deep;
  // …and that skin scatters the surrounding light back: a pale, luminous rim around each
  // translucent element (untinted, added after the filter).
  reflectedLight.indirectDiffuse += INNER * rimEdge * uInnerRim * uSssAmbient * material.diffuseColor * mix( 0.55, 1.0, vVis );
}`,
      )
      // A sub-pixel glint can be hundreds of times brighter than its neighbours; averaged with
      // them by the multisample resolve it still saturates the pixel, and it comes and goes as
      // things move (blinking bright dots). Bound every sample before the resolve.
      .replace('#include <opaque_fragment>', 'outgoingLight = clamp( outgoingLight, vec3( 0.0 ), vec3( 2.2 ) );\n#include <opaque_fragment>');
  };
  color.customProgramCacheKey = () => `flesh-${key}`;
  // Read by the path-traced reference (pathtrace.ts), which rebuilds the look from plain parts.
  color.userData.flesh = { gradRange: [g0, g1], occ, height: waveOpts.height, glow };

  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side });
  depth.onBeforeCompile = (shader) => injectWaves(shader, waveOpts);
  depth.customProgramCacheKey = () => `flesh-depth-${key}`;

  const prepass = new THREE.MeshDepthMaterial({ side, colorWrite: false });
  prepass.onBeforeCompile = (shader) => injectWaves(shader, waveOpts);
  prepass.customProgramCacheKey = () => `flesh-prepass-${key}`;

  const normal = new THREE.MeshNormalMaterial({ side });
  normal.onBeforeCompile = (shader) => {
    injectWaves(shader, waveOpts);
    // Identity and visibility of the fragment in alpha (see GBUFFER_IDS).
    const info = instanced
      ? `{
  float gId = 1.0 + floor( fract( sin( dot( instanceMatrix[ 3 ].xyz, vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 ) * ${(GBUFFER_IDS - 0.01).toFixed(2)} );
  float gH = ${cavDepth};
  float gVis = mix( iVisThin.x, iVisThin.y, smoothstep( 0.1, 0.9, aGrad ) ) * ( 1.0 - ${cavity.toFixed(3)} * gH / sqrt( gH * gH + 4.0 ) );
  vGId = gId;
  vGVis = gVis;
}`
      : 'vGId = 0.0;\nvGVis = 1.0;';
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nflat varying float vGId;\nvarying float vGVis;\n${instanced ? 'attribute vec3 aShade;\nattribute vec3 iVisThin;' : ''}`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n${info}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <normal_pars_fragment>', '#include <normal_pars_fragment>\nflat varying float vGId;\nvarying float vGVis;')
      .replace('gl_FragColor.a = 1.0;', 'gl_FragColor.a = vGId + 0.9 * clamp( vGVis, 0.0, 1.0 );');
  };
  normal.customProgramCacheKey = () => `flesh-normal-${key}`;

  return { color, depth, normal, prepass };
}
