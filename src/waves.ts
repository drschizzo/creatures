import * as THREE from 'three';

/**
 * Everything that moves the vertices, shared by every material of a creature (colour, shadow
 * depth, G-buffer normals, depth prepass) so that shadows, AO and depth of field follow the
 * motion: the ambient wave field, the gait, the ribbon fold, and the lean, bend and organic
 * irregularity of the coat's elements. The CPU mirrors of the same fields live in physics.ts.
 */

/**
 * Waves are a smooth field of travelling sines in creature space, weighted by the distance to an
 * anchor (the foot of a tree, the centre of a floater), so that the root stays put and extremities
 * float. Because the field is continuous, anything attached to the body (polyps, frills) moves with
 * it. Tentacles add their own sway, phased by their root position so ripples run across them.
 */
export const waves = {
  uTime: { value: 0 },
  uWaveAmp: { value: 0.37 },
  /** Share of the ambient waves kept (motion.ts lowers it on a swimmer: its own gait drives it). */
  uWaveCalm: { value: 1 },
  /** Irregularity of the elements' shapes (sideways meander, swellings): 0 = straight off the lathe. */
  uOrganic: { value: 1 },
  /** How much a leaning element bends instead of turning stiffly about its root (0 rigid, 1 a clamped rod). */
  uSoft: { value: 0.6 },
  /**
   * How much of the bend running along an element is drawn (physics.ts, whipLag): while its lean
   * changes, its middle goes ahead of its tip, so it arcs through the water instead of turning
   * as one rod. Nil at the root and at the tip, which stays where the physics put it.
   */
  uWhip: { value: 1.1 },
  uWaveSpeed: { value: 1.28 },
  uSway: { value: 1 },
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
  /** Centre of the body (the spine runs through it along uGaitAxis); the envelope is measured from it. */
  uGaitCentre: { value: new THREE.Vector3() },
  /**
   * The body bends about its spine instead of being sheared: its cross-sections turn with the
   * slope of the wave (x = wave number along the spine, y = how far they turn, 0..1, set by
   * motion.ts from the girth; 0 for what stands on a foot).
   */
  uGaitBend: { value: new THREE.Vector2() },
  /**
   * Contraction wave (spine.ts, set by motion.ts): x = its clock in cycles, y = cycles between the
   * source and the farthest tip (how far behind the tips draw in), z = how far the body draws in
   * towards its axes, w = how much the elements shrink about their roots. Each point carries the
   * vector to its part's axis and its distance along the skeleton (aPulse, iPulse).
   */
  uPulse: { value: new THREE.Vector4() },
  /**
   * Fin (a sheet that swims by rippling its margins, motion.ts): xyz = the direction across the
   * heading in the sheet's plane over its half-width; when set (w = 1) the gait's envelope is the
   * square of the distance from the midline that way instead of the swimmer's, so the midline
   * stays still and the waves run back along both margins.
   */
  uGaitFin: { value: new THREE.Vector4() },
  /**
   * Rowing (arms swept back with each contraction, motion.ts): xyz = the heading times how far the
   * arms' tips are swept (creature units), w = 1 / the reach of the arms from the axis. The sweep
   * grows with the square of the distance from the axis and follows the contraction wave
   * (pulseAt), so each arm strokes from its root out to its tip.
   */
  uFlap: { value: new THREE.Vector4() },
  /**
   * Bell (a trunk's bell, an arch's legs: motion.ts): with each stroke the part beyond `from` along
   * the axis closes towards the axis, more the farther out along it, and what grows on it turns
   * with its wall (the trunk's fringe of rods sweeps in and out). O = origin xyz, w = how far it
   * closes at the far end (share of the distance to the axis); A = axis xyz, w = how far the
   * elements turn there (radians); X = from, to (along the axis), radius it reaches to, and the
   * stroke now (0..1; negative: −amount, each point following the contraction where it stands).
   * Off while to <= from.
   */
  uBellO: { value: new THREE.Vector4() },
  uBellA: { value: new THREE.Vector4() },
  uBellX: { value: new THREE.Vector4() },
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


/** Largest bend running along an element that is packed (element lengths; physics.ts, packWhip). */
export const WHIP_RANGE = 0.4;

const WAVE_PARS = /* glsl */ `
// (The colour pass is drawn after a depth-only go of the same geometry: see ScenePass.)
invariant gl_Position;
uniform float uOrganic, uSoft, uWhip, uTime, uWaveAmp, uWaveCalm, uWaveSpeed, uSize, uReach, uGaitPhase;
uniform vec3 uAnchor;
uniform vec3 uGaitAxis, uGaitSide, uGaitUp, uGaitAmp, uGaitWave, uGaitCentre;
uniform vec2 uGaitBend;
uniform vec4 uPulse;
uniform vec4 uGaitEnv;
uniform vec4 uGaitFin;
uniform vec4 uFlap;
uniform vec4 uBellO, uBellA, uBellX;
uniform vec4 uRibbon;
uniform vec2 uRibbonX;
uniform vec3 uRibbonZ, uRibbonL, uRibbonO;
#ifdef USE_INSTANCING
attribute float aGrad;
// rgb: colour at the root; w: static curl (attributes are scarce: WebGL allows 16).
attribute vec4 iBase;
// xyz: where the physics put the tip; w: the bend running along the element (packed, physics.ts).
attribute vec4 iOffset;
attribute vec4 iPulse;
#define iBend iBase.w
#else
attribute float aThin;
// Frills (geometry.ts, buildFrill): the mesh holds the sheet unfolded, the folds are made here so
// that they can travel. aFrill: xyz the sideways direction times the swing at this point, w the
// phase of the folds; aFrill2: xyz the direction along the tube, w the phase per unit of length;
// aFrill3: x the growth of the swing outwards, y the lap of the curl, z half the thickness, w the
// face (+1 / -1, 0 for what is not a frill).
attribute vec4 aFrill;
attribute vec4 aFrill2;
attribute vec4 aFrill3;
// x the distance run along the tube.
attribute vec4 aFrill4;
attribute vec4 aPulse;
float frillOn;
vec3 frillMove, frillNrm;
#endif

float waveFlex( vec3 p ) {
  float d = clamp( length( p - uAnchor ) / uReach, 0.0, 1.0 );
  return d * d * ( 3.0 - 2.0 * d ) * 0.7 + d * 0.3;
}

// Water moving round the creature: long waves, so that the body sways and bends as a whole with
// a lag along it rather than wobbling like a jelly (short, unrelated waves read as a sine field
// pushed through the mesh).
vec3 waveField( vec3 p ) {
  float t = uTime * uWaveSpeed;
  vec3 q = p / uSize * 6.2831853;
  vec3 w = vec3(
    sin( dot( q, vec3( 0.9, 0.35, 0.2 ) ) * 0.55 - t * 1.10 )        + 0.3 * sin( dot( q, vec3( -0.2, 0.8, 0.55 ) ) * 1.3 - t * 1.70 + 1.7 ),
    sin( dot( q, vec3( 0.25, 0.9, -0.3 ) ) * 0.5 - t * 0.90 + 2.1 ) + 0.3 * sin( dot( q, vec3( 0.7, -0.2, 0.6 ) ) * 1.2 - t * 1.55 + 0.3 ),
    sin( dot( q, vec3( -0.4, 0.25, 0.9 ) ) * 0.6 - t * 1.00 + 4.2 ) + 0.3 * sin( dot( q, vec3( 0.5, 0.6, -0.45 ) ) * 1.4 - t * 1.85 + 2.9 )
  );
  return w * ( uWaveAmp * uWaveCalm * uSize * 0.022 );
}

// Locomotion: the wave that pushes the creature along. Mirrored on the CPU in physics.ts.
// Envelope of a swimmer: the head hardly moves (the rig's recoil turns it), the wave grows towards
// the tail, most of it in the last third. u: 0 at the head, 1 at the tail; dEnv: its slope along
// the spine.
float gaitEnvelope( vec3 p, out float dEnv ) {
  float u = 0.5 - 0.5 * dot( p - uGaitCentre, uGaitEnv.xyz );
  float uc = clamp( u, 0.0, 1.0 );
  dEnv = u > 0.0 && u < 1.0 ? ( -0.3 + 2.2 * uc ) * ( -0.5 * dot( uGaitEnv.xyz, uGaitAxis ) ) : 0.0;
  return 0.2 + uc * ( -0.3 + 1.1 * uc );
}
vec3 gaitField( vec3 p, float flex ) {
  vec3 r = p - uAnchor;
  float dEnv;
  float env = mix( gaitEnvelope( p, dEnv ), flex, uGaitEnv.w );
  if ( uGaitFin.w > 0.0 ) {
    float a = dot( p - uGaitCentre, uGaitFin.xyz );
    env = min( a * a, 1.5 );
    dEnv = 0.0;
  }
  float th = dot( r, uGaitWave ) + uGaitPhase;
  float s1 = sin( th ), c1 = cos( th ), s2 = sin( th + 1.3 ), c2 = cos( th + 1.3 );
  vec3 g = ( uGaitSide * ( s1 * uGaitAmp.x ) + uGaitUp * ( s2 * uGaitAmp.y ) + uGaitAxis * ( c1 * uGaitAmp.z ) ) * env;
  // The spine bends: each cross-section turns with its slope, so the flank on the inside of the
  // bend closes up and the outside opens out (a shear would keep the sections square to the axis).
  vec3 q = p - uGaitCentre;
  float slopeS = uGaitAmp.x * ( env * uGaitBend.x * c1 + dEnv * s1 );
  float slopeU = uGaitAmp.y * ( env * uGaitBend.x * c2 + dEnv * s2 );
  g -= uGaitAxis * ( ( dot( q, uGaitSide ) * slopeS + dot( q, uGaitUp ) * slopeU ) * uGaitBend.y );
  return g * ( uSize * 0.022 );
}
// What the gait does to a surface normal at rest point p: n − Jᵀn (J the gradient of the gait,
// the envelope taken as constant). Mirrored by the coat's tilt in physics.ts.
vec3 gaitNormal( vec3 p, vec3 n ) {
  if ( dot( uGaitAmp, uGaitAmp ) == 0.0 ) return n;
  vec3 r = p - uAnchor;
  float dEnv;
  float c = mix( gaitEnvelope( p, dEnv ), waveFlex( p ), uGaitEnv.w ) * uSize * 0.022;
  if ( uGaitFin.w > 0.0 ) {
    float a = dot( p - uGaitCentre, uGaitFin.xyz );
    c = min( a * a, 1.5 ) * uSize * 0.022;
  }
  float th = dot( r, uGaitWave ) + uGaitPhase;
  float s1 = sin( th ), c1 = cos( th ), s2 = sin( th + 1.3 ), c2 = cos( th + 1.3 );
  vec3 q = p - uGaitCentre;
  float k = uGaitBend.x * uGaitBend.y;
  float G0 = c * uGaitAmp.x * c1, G1 = c * uGaitAmp.y * c2;
  float G2 = c * ( uGaitAmp.z * s1 - k * ( dot( q, uGaitSide ) * uGaitAmp.x * s1 + dot( q, uGaitUp ) * uGaitAmp.y * s2 ) );
  float na = dot( n, uGaitAxis );
  float tilt = dot( n, uGaitSide ) * G0 + dot( n, uGaitUp ) * G1 - na * G2;
  return normalize( n - uGaitWave * tilt + ( uGaitSide * G0 + uGaitUp * G1 ) * ( k * na ) );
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

// The contraction wave where the skeleton distance is sigma: 0 at rest; each point draws in
// (the quicker part, 0.32 of the stroke) and lets go (slowly) once per cycle, the tips after the
// source; and it rests between two (0.25 of the cycle). Mirrored in motion.ts (pulseAt).
// (Two half cosines, smooth everywhere. It was sin²(π u^0.6) over 0.55 of the cycle: every
// stroke started with a kick, its acceleration two hundred times this one's; the owner found the
// animation abrupt, lacking grace, 2026-12-08.)
float pulseAt( float sigma ) {
  float u = fract( uPulse.x - sigma * uPulse.y ) / 0.75;
  if ( u >= 1.0 ) return 0.0;
  return u < 0.32 ? 0.5 - 0.5 * cos( 3.14159265 * u / 0.32 ) : 0.5 + 0.5 * cos( 3.14159265 * ( u - 0.32 ) / 0.68 );
}

// Rowing (uFlap): how far the point at p, where the contraction wave stands at w, is swept back.
vec3 flapDisp( vec3 p, float w ) {
  vec3 q = p - uGaitCentre;
  float a = dot( q, uGaitAxis );
  float rho2 = max( 0.0, dot( q, q ) - a * a ) * uFlap.w * uFlap.w;
  return -uFlap.xyz * ( min( rho2, 1.5 ) * pulseAt( w ) );
}

// Bell (uBell*): how much of the stroke reaches p (0 short of the bell), and the vector from the
// axis out to p.
float bellWeight( vec3 p, out vec3 radial ) {
  vec3 q = p - uBellO.xyz;
  float x = dot( q, uBellA.xyz );
  radial = q - uBellA.xyz * x;
  return smoothstep( uBellX.x, uBellX.y, x ) * ( 1.0 - smoothstep( uBellX.z * 1.3, uBellX.z * 1.8, length( radial ) ) );
}
float bellStroke( float w ) {
  return uBellX.w >= 0.0 ? uBellX.w : -uBellX.w * pulseAt( w );
}
vec3 bellDisp( vec3 p, float w ) {
  vec3 r;
  float k = bellWeight( p, r );
  return -r * ( uBellO.w * k * bellStroke( w ) );
}

vec3 waveDisp( vec3 p ) {
  float flex = waveFlex( p );
  return waveField( p ) * flex + gaitField( p, flex );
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
// What an instance's vertices share, worked out once per vertex (coatSetup, first thing in main)
// for the colour, the normal and the position alike: the instance's frame, its rest axis (coatA)
// and its axis now (coatB) in creature space, the rotation from one to the other (axis coatK,
// angle coatAngle), the ribbon's fold at its root, and its organic meander and swell at this height.
vec3 coatLean( vec3 v, float part );
mat3 coatM;
vec3 coatRoot, coatScale2, coatA, coatB, coatK, coatBellK;
float coatLen, coatAngle, coatTurn, coatCurve, coatFlap, coatBellAngle, coatBellShrink;
vec2 coatFold;
vec2 coatBow, coatBowSlope;
float coatSwell, coatSwellSlope;
void coatSetup( float height, float organic ) {
  coatM = mat3( instanceMatrix );
  coatRoot = instanceMatrix[ 3 ].xyz;
  // (The instance's axes are orthogonal: its inverse is its transpose over the squared scales.)
  coatScale2 = vec3( dot( coatM[ 0 ], coatM[ 0 ] ), dot( coatM[ 1 ], coatM[ 1 ] ), dot( coatM[ 2 ], coatM[ 2 ] ) );
  coatLen = sqrt( coatScale2.y ) * height;
  vec3 rest = normalize( coatM[ 1 ] ) * coatLen + normalize( coatM[ 0 ] ) * iBend * coatLen;
  coatA = normalize( rest );
  coatB = normalize( rest + iOffset.xyz );
  coatK = cross( coatA, coatB );
  float s = length( coatK );
  coatAngle = s < 1e-6 ? 0.0 : atan( s, dot( coatA, coatB ) );
  coatK = s < 1e-6 ? vec3( 0.0, 1.0, 0.0 ) : coatK / s;
  coatFlap = 0.0;
  // The bell's wall turns as it closes, and what grows on it with it: about radial × axis, which
  // brings the outward direction round towards the axis (its far edge in towards the middle).
  coatBellAngle = 0.0;
  coatBellShrink = 1.0;
  coatBellK = vec3( 0.0, 1.0, 0.0 );
  if ( uBellX.y > uBellX.x ) {
    vec3 r;
    float k = bellWeight( coatRoot, r );
    float l = length( r );
    if ( k > 0.0 && l > 1e-5 ) {
      vec3 axis = cross( r / l, uBellA.xyz );
      float s = length( axis );
      float stroke = k * bellStroke( iPulse.w + 0.04 );
      if ( s > 1e-4 ) {
        coatBellK = axis / s;
        coatBellAngle = uBellA.w * stroke;
      }
      // (Rooted closer together, they shrink as much: neighbours stay clear.)
      coatBellShrink = 1.0 - uBellO.w * stroke;
    }
  }
  coatTurn = 0.0;
  coatCurve = 0.0;
  coatFold = vec2( 0.0 );
  if ( uRibbon.z > 0.5 ) coatFold = ribbonLine( coatRoot.x, coatTurn, coatCurve );
  coatBow = vec2( 0.0 );
  coatBowSlope = vec2( 0.0 );
  coatSwell = 1.0;
  coatSwellSlope = 0.0;
  if ( organic > 0.0 ) {
    coatSwell = organicSwell( coatRoot, aGrad, coatSwellSlope );
    coatBow = organicBow( coatRoot, coatM, aGrad, coatBowSlope ) * ( 0.5 * organic );
    coatBowSlope *= 0.5 * organic;
  }
  // The bend running along the element (uWhip): the lean the root has reached and the tip not yet,
  // drawn as a bow 4g(1 - g) in the direction the lean is heading; taken back to the rest frame
  // (before the lean) and into the instance's x / z.
  if ( uWhip > 0.0 && iOffset.w > 0.0 ) {
    vec3 q = mod( floor( iOffset.w / vec3( 1.0, 256.0, 65536.0 ) ), 256.0 );
    vec3 d = ( q - 127.5 ) / 127.5 * ( ${WHIP_RANGE.toFixed(3)} * uWhip * coatLen );
    d = coatLean( d, -1.0 );
    vec2 w = vec2( dot( d, coatM[ 0 ] ) / coatScale2.x, dot( d, coatM[ 2 ] ) / coatScale2.z );
    coatBow += w * ( 4.0 * aGrad * ( 1.0 - aGrad ) );
    coatBowSlope += w * ( 4.0 - 8.0 * aGrad );
  }
}
// Turns v about coatK by "part" of the lean (Rodrigues).
vec3 coatLean( vec3 v, float part ) {
  float angle = coatAngle * part;
  float c = cos( angle );
  return v * c + cross( coatK, v ) * sin( angle ) + coatK * dot( coatK, v ) * ( 1.0 - c );
}
// Turns v with the bell's wall (coatBellK, coatBellAngle).
vec3 coatBellTurn( vec3 v ) {
  float c = cos( coatBellAngle );
  return v * c + cross( coatBellK, v ) * sin( coatBellAngle ) + coatBellK * dot( coatBellK, v ) * ( 1.0 - c );
}
// Flat things held by one edge (scales) lift and settle about that edge: a turn about the
// instance's Z axis, which raises its +X side towards its +Y.
vec3 coatFlapTurn( vec3 v ) {
  vec3 k = normalize( coatM[ 2 ] );
  float c = cos( coatFlap );
  return v * c + cross( k, v ) * sin( coatFlap ) + k * dot( k, v ) * ( 1.0 - c );
}
#endif
#ifndef USE_INSTANCING
void frillSetup() {
  float amp = length( aFrill.xyz );
  // (A mesh without these attributes reads 0, 0, 0, 1: the swing tells a frill, not the face.)
  frillOn = abs( aFrill3.w ) > 0.5 && amp > 1e-7 ? 1.0 : 0.0;
  frillMove = vec3( 0.0 );
  frillNrm = vec3( 0.0, 1.0, 0.0 );
  if ( frillOn < 0.5 ) return;
  vec3 side = aFrill.xyz / max( amp, 1e-9 );
  vec3 along = aFrill2.xyz;
  vec3 outw = cross( side, along );
  float t = uTime * uWaveSpeed;
  // The folds run down the frill, fast enough to be seen running, the edge trailing behind the
  // root as cloth does; they swell and flatten as they go, a longer wave runs up through them the
  // other way, and a slow, broad billow carries the whole from side to side. (A pattern that only
  // slid along at a walking pace read as a stiff pleated collar being carried about.)
  float lag = 2.2 * aFrill3.x;
  float ph = aFrill.w - t * 2.6 - lag;
  float ph2 = aFrill.w * 0.38 + t * 1.7 - lag * 0.5;
  // The fold is a meander (the curve whose direction swings as a sine of the distance run: even
  // loops that overhang, like the edge of a ruffle), in its first harmonics: sideways sin - 0.067
  // sin 3, along the frill sin 2 + 0.045 sin 4. Kept nearly pure: uneven depths, a crimp and a
  // strong second wave on top made the frills look hacked about beside the film's.
  float m = 0.93 + 0.1 * sin( aFrill.w * 0.23 - t * 1.1 );
  float w = ( sin( ph ) - 0.067 * sin( ph * 3.0 ) ) * m + 0.14 * sin( ph2 );
  float dw = ( cos( ph ) - 0.2 * cos( ph * 3.0 ) ) * m + 0.053 * cos( ph2 );
  // (By the distance along the tube, the same for the frills rooted side by side, which must
  // billow together or they would meet.)
  float run = aFrill4.x;
  float billow = 0.38 * sin( run * 1.6 - t * 0.8 ) + 0.2 * sin( run * 3.1 + t * 0.47 + 1.9 );
  frillMove = side * amp * ( w + billow ) + along * aFrill3.y * ( sin( ph * 2.0 ) + 0.045 * sin( ph * 4.0 ) );
  // The folded sheet's normal, from its two tangents (along the tube, and outwards).
  float stretch = 1.0 + aFrill3.y * 2.0 * aFrill2.w * cos( ph * 2.0 );
  frillNrm = normalize( side * stretch - outw * stretch * aFrill3.x * ( w + billow ) - along * amp * aFrill2.w * dw );
}
#endif
`;

export interface WaveOptions {
  /** Multiplier of the sway (0 for rigid things such as beads); only its being nil matters to the shader's defaults. */
  sway: number;
  height: number;
  /** Strength of the organic irregularity of the shape (0 for rigid things). */
  organic: number;
  /**
   * Scales: amplitude (radians) of the lift about the held edge, a slow wave travelling over the
   * creature. Long compared with a scale, so that neighbours stay near parallel and cannot cross.
   */
  flap?: number;
}

/** First thing in main: the instance's shared quantities (see coatSetup). */
function setup(opts: WaveOptions): string {
  return /* glsl */ `
#ifdef USE_INSTANCING
  coatSetup( ${opts.height.toFixed(3)}, ${opts.organic.toFixed(3)} );
${opts.flap ? `  {
    float ft = uTime * uWaveSpeed;
    float fp = dot( coatRoot, vec3( 0.7, 2.6, 0.5 ) );
    coatFlap = ${opts.flap.toFixed(3)} * uWaveAmp / 0.37 * ( 1.0 + 0.75 * sin( fp - ft * 1.3 ) + 0.25 * sin( fp * 0.43 + coatRoot.x * 1.1 + ft * 0.6 ) );
  }
` : ''}#else
  frillSetup();
#endif
`;
}

const POSITION_DEFORM = /* glsl */ `
#ifdef USE_INSTANCING
  {
    // Organic meander and swell, in the instance's own frame.
    transformed.xz = transformed.xz * coatSwell + coatBow;
    // Static curl, sideways along the instance's own X axis.
    vec3 local = coatM * transformed + normalize( coatM[ 0 ] ) * iBend * aGrad * aGrad * coatLen;
    // The element leans from its root so that its tip lands where the physics put it
    // (iOffset, see physics.ts), bending on the way (coatChord).
    local = coatLean( local, coatChord( aGrad ) );
    if ( coatFlap != 0.0 ) local = coatFlapTurn( local );
    if ( coatBellAngle != 0.0 ) local = coatBellTurn( local ) * coatBellShrink;
    vec3 carried = waveDisp( coatRoot );
    // The contraction: the root draws in with the body under it, and the element shrinks about
    // its root a moment later (by at least as much: neighbours that draw together keep clear).
    if ( uPulse.z > 0.0 ) {
      float drawn = uPulse.z * pulseAt( iPulse.w );
      carried += iPulse.xyz * drawn;
      if ( uFlap.w > 0.0 ) carried += flapDisp( coatRoot, iPulse.w );
      local *= 1.0 - max( drawn, uPulse.w * pulseAt( iPulse.w + 0.06 ) );
    }
    if ( uBellX.y > uBellX.x ) carried += bellDisp( coatRoot, iPulse.w );
    if ( uRibbon.z > 0.5 ) {
      carried += vec3( coatFold.x - sin( coatTurn ) * coatRoot.z, coatRoot.y, coatFold.y + cos( coatTurn ) * coatRoot.z ) - coatRoot;
      local = ribbonTurn( local, coatTurn ) * ribbonScale( coatRoot.z, coatCurve );
    }
    // Back into the instance's frame (three applies instanceMatrix afterwards).
    transformed = ( ( local + carried ) * coatM ) / coatScale2;
  }
#else
  {
    if ( frillOn > 0.5 ) transformed += frillMove + frillNrm * aFrill3.z * aFrill3.w;
    vec3 delta = waveDisp( transformed );
    if ( uPulse.z > 0.0 ) delta += aPulse.xyz * ( uPulse.z * pulseAt( aPulse.w ) );
    if ( uFlap.w > 0.0 ) delta += flapDisp( transformed, aPulse.w );
    if ( uBellX.y > uBellX.x ) delta += bellDisp( transformed, aPulse.w );
    if ( uRibbon.z > 0.5 ) {
      float turn, curve;
      delta += ribbonPoint( transformed, turn, curve ) - transformed;
    }
    transformed += delta;
  }
#endif
`;

/** Normals follow the same lean. */
function normalDeform(opts: WaveOptions): string {
  return /* glsl */ `
#ifdef USE_INSTANCING
  {
    ${
      opts.organic > 0 || opts.sway > 0
        ? `// The meander and the swellings tilt the surface: a wall that moves sideways by o(y) or
    // widens by s(y) has its normal lowered by the slope.
    objectNormal.y -= ( dot( objectNormal.xz, coatBowSlope ) + dot( objectNormal.xz, position.xz ) * coatSwellSlope / coatSwell ) / ${opts.height.toFixed(3)};
    objectNormal = normalize( objectNormal );`
        : ''
    }
    vec3 w = coatLean( coatM * ( objectNormal / coatScale2 ), coatSlope( aGrad ) );
    if ( coatFlap != 0.0 ) w = coatFlapTurn( w );
    if ( coatBellAngle != 0.0 ) w = coatBellTurn( w );
    if ( uRibbon.z > 0.5 ) w = ribbonTurn( w, coatTurn );
    objectNormal = w * coatM;
  }
#else
  if ( frillOn > 0.5 ) objectNormal = frillNrm * aFrill3.w;
  // The body's shading follows its bend.
  objectNormal = gaitNormal( frillOn > 0.5 ? position + frillMove : position, objectNormal );
  if ( uRibbon.z > 0.5 ) {
    float turn, curve;
    ribbonLine( position.x, turn, curve );
    objectNormal = ribbonTurn( objectNormal, turn );
  }
#endif
`;
}

export function injectWaves(shader: THREE.WebGLProgramParametersWithUniforms, opts: WaveOptions) {
  Object.assign(shader.uniforms, waves);
  if (!shader.vertexShader.includes('void main() {')) console.warn('waves: main() not found, the coat will not move');
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${WAVE_PARS}`)
    .replace('void main() {', `void main() {\n${setup(opts)}`)
    .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${normalDeform(opts)}`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>\n${POSITION_DEFORM}`);
}
