import * as THREE from 'three';
import { injectWaves, type WaveOptions } from './waves';
import { multiScatterLut, RHO_MAX, RHO_MIN, SS_ALPHA_T } from './ssProfile';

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
  // (1.12, wrap 0.6, bounce 1.4 and through 1.74 until 2026-12-06: with the rest of the fill they
  // lifted the side away from the key to four fifths of the lit side.)
  // (Then 0.8, 0.35, 0.6 and 1.2, and cut again.)
  // (0.45 and through 0.7 until the owner's settings of 2026-12-06 evening.)
  uSssScale: { value: 0.48 },
  // (Set from the render settings, pipeline.ts.)
  uSssAmbient: { value: 0.18 },
  /** How much of that ambient scattering the studio gives: 1 in a light studio, less in a dark one, where the key does the modelling (set by stage.ts). */
  uSssStudio: { value: 1 },
  uSssWrap: { value: 0.18 },
  uSssTint: { value: new THREE.Color(1.0, 0.72, 0.62) },
  /** Strength of the baked one-bounce light (bake.ts). */
  uBounce: { value: 0.2 },
  /** How much the baked sky visibility also dims direct light (shadow maps miss the finest crevices). */
  uDirectOcc: { value: 0.47 },
  /** Light through the material, from the shadow maps: extinction per world unit and strength. */
  uSssDensity: { value: 9 },
  uSssThrough: { value: 0.87 },
  /** Share of that light a face lit directly gives back from inside (the glow of a milky body), no shadow map involved. */
  // (0.07 keeps the frame as bright as when that share came from the shadow maps' noise; 0.3 bleaches orange to yellow.)
  uSssFill: { value: 0.07 },
  /**
   * Light seen by transparency: what a light gives the face turned away from it, having crossed
   * the part (thin sheets, tubes, stems), deep and saturated in the part's own colour.
   */
  uSssBack: { value: 1.2 },
  /**
   * How uneven the inside of the flesh is: what crosses it (rims, light through, glow) varies with a
   * slow noise fixed to each element, the denser places also a shade darker (the skin's mottling).
   */
  uSssCloud: { value: 1 },
  /** Depth of the key lights' shadow maps as plain textures (packed in their colour), set by stage.ts. */
  uSssDepth: { value: [] as THREE.Texture[] },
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
  /**
   * Single scattering worked out along the line of sight inside the element (docs/SSS-PLAN.md,
   * phase 1): strength (0 = off), mean free path (world units, before each channel's reach),
   * anisotropy of the Henyey-Greenstein phase function, and how much of the old "through" term
   * (its rough stand-in) it replaces on the materials that have it.
   */
  // (1 until the multiple-scattering term came in; 2 against the anemone frame, 2026-12-07.)
  uSs: { value: 2 },
  /**
   * Diagnostic: share kept of the hand-made translucency terms (wrap, leak, "through", back-lit
   * glow, glass-bead lens, ambient scattering, pale rim, deep / pale filter). 1 = the look as
   * tuned; 0 = what is left is the plain surface (diffuse, specular, coat), the light crossed from
   * the shadow maps and the single scattering, to see what the physical terms do on their own.
   */
  uSssTricks: { value: 1 },
  /**
   * Multiple scattering from the Burley profile with its single-scattering part removed,
   * pre-integrated round the element (ssProfile.ts), on the materials that carry `single`. It
   * replaces their Lambert diffuse and, as it rises to 1, the hand-made translucency terms on them.
   */
  uSsMulti: { value: 1 },
  uSsLut: { value: null as THREE.Texture | null },
  /**
   * Colour the physical terms scatter with: 0 = the surface colour, 1 = the scatter colour of
   * materials that have one (`inner`, the deep flesh under a white skin).
   */
  uSsBody: { value: 0 },
  /** How far apart the channels' mean free paths are, from the scatter colour (its power). */
  // (Fitted between the medusa's orange fingers, which need the colour, and the anemone shot,
  // whose inner colours are paled for it in anemone.ts.)
  uSsSpread: { value: 1.5 },
  uSsMfp: { value: 0.05 },
  uSsG: { value: 0.5 },
  uSsReplace: { value: 1 },
};

/** Depth range of the key lights' shadow cameras (main.ts must use the same). */
export const SHADOW_RANGE = { near: 1, far: 20 };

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
// Per-fragment factors of the four transport terms of sssDirect (set by sssSetup).
vec3 sssWrap, sssLeak, sssThrough, sssCrossTint, sssBack;
// 1 while the light at hand is the back light (the directional one, which casts no shadow).
float sssRimLight = 0.0;
// Share kept of the hand-made terms here: the diagnostic switch, and on a material that has its
// multiple scattering worked out, what that leaves of them.
float sssTricks = 1.0;
vec3 sssColor( const in vec3 albedo, float depth );
#ifdef SSS_SINGLE
vec3 ssAlbedo = vec3( 1.0 );
void ssSetup( const in vec3 n );
#endif
void sssSetup( const in vec3 albedo, const in vec3 n ) {
  sssTricks = uSssTricks;
  #ifdef SSS_SINGLE
  sssTricks *= 1.0 - uSsMulti;
  #endif
  vec3 fleshHue = vDeep / max( 1e-3, max( vDeep.r, max( vDeep.g, vDeep.b ) ) );
  sssBody = albedo * mix( vec3( 1.0 ), fleshHue, INNER );
  float hi = max( albedo.r, max( albedo.g, albedo.b ) ), lo = min( albedo.r, min( albedo.g, albedo.b ) );
  sssChroma = saturate( 1.6 * ( hi - lo ) / max( hi, 1e-3 ) );
  sssReach = 0.55 + 0.45 * sqrt( sssBody / max( 1e-3, max( sssBody.r, max( sssBody.g, sssBody.b ) ) ) );
  // (A scatter colour of its own spreads the channels further apart.)
  sssReach = mix( sssReach, sssReach * sssReach, INNER );
  sssGlow = mix( GLOW, min( GLOW, 1.5 ), sssChroma );
  // The rest is the same for every light: worked out here, once per fragment.
  // Soft, coloured terminator (diffusion profile): channels that scatter further (the material's
  // own colour) wrap further around into the shadow side. How far it wraps depends on the size
  // of the part against the scattering distance (pre-integrated scattering, Penner): a thin stem
  // is filled with light, a broad cushion keeps a terminator. Curvature = change of normal per
  // unit of surface.
  vec3 profile = sssColor( sssBody, 0.6 ) / max( 1e-3, max( sssBody.r, max( sssBody.g, sssBody.b ) ) );
  float curvature = length( fwidth( n ) ) / max( length( fwidth( vViewPosition ) ), 1e-5 );
  float filled = saturate( curvature * uSssRadius * sqrt( sssGlow ) );
  sssWrap = sssTricks * uSssWrap * mix( 0.45, 1.25, filled ) * ( 0.35 + 0.65 * profile );
  // What comes out under a cast shadow keeps the surface's colour there: tinted, the shadow's
  // edge would show as a change of colour instead of fading out.
  vec3 under = mix( sssBody, albedo, 0.85 * INNER );
  // (A translucent body carries much more light under a cast shadow: a neighbour's shadow fades
  // into it over the scattering distance instead of drawing a line.)
  // Flesh is not a clear gel: milkier in places, and less gets across there (never more than
  // the even material let through on average).
  float clear = max( 1.0 + uSssCloud * ( fleshCloud - 0.5 ), 0.0 );
  sssLeak = sssTricks * sssColor( under, 0.5 ) * mix( 0.18, 0.8, INNER ) * vThin * clear;
  sssThrough = sssTricks * sssColor( sssBody, 1.2 ) * uSssScale * vThin * sqrt( sssGlow ) * clear;
  #ifdef SSS_SINGLE
  // (The single-scattering term below is the same light, worked out: the rough lobe gives way.)
  sssThrough *= 1.0 - uSsReplace * step( 1e-4, uSs );
  ssAlbedo = albedo;
  ssSetup( n );
  #endif
  sssCrossTint = sssColor( under, 0.7 ) * uSssThrough * min( sssGlow, 2.5 ) * 0.5 * clear;
  // (Brought back to the level of the lit colour, then deepened: a pale part glows pale, a
  // coloured one in a richer shade of itself, never darker than it is lit.)
  // (Less clouded than the rest: over a broad back-lit sheet the full mottling drew blotches.)
  sssBack = sssTricks * sssColor( sssBody, 1.2 ) / max( 0.25, pow( max( sssBody.r, max( sssBody.g, sssBody.b ) ), 1.2 ) ) * uSssBack * vThin * sqrt( sssGlow ) * mix( 1.0, clear, 0.35 )
    // Whatever its pigment, flesh warms the light that crosses it: back-lit white silicone glows
    // peach in the film, not white.
    // (Half way only: at full strength the white fingers of the anemone shot turned pink.)
    * mix( vec3( 1.0 ), uSssTint * uSssTint, 0.5 - 0.2 * sssChroma );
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
// behind that this fragment lies is the thickness the light had to cross, and what gets through
// is exp(−density·thickness), each channel as far as the material carries it (sssReach).
// The thickness is read as a distance, from the depth the shadow pass packs into the colour of
// its target (uSssDepth; the depth textures themselves are comparison samplers). It used to be
// bracketed in eight steps of comparisons, which drew patches fixed to the shadow map's texels
// on smooth parts — a blotchy texture that slid over the beads and the body as they moved.
#if ( defined( SSS_CROSSED ) || defined( SSS_SINGLE ) ) && defined( USE_SHADOWMAP ) && defined( SHADOWMAP_TYPE_PCF ) && NUM_SPOT_LIGHT_SHADOWS > 0
#define SSS_DEPTH_MAPS
uniform sampler2D uSssDepth[ NUM_SPOT_LIGHT_SHADOWS ];
// (As three's packDepthToRGBA packs it.)
const vec4 SSS_UNPACK = vec4( 255.0 / 256.0, 255.0 / 65536.0, 255.0 / 16777216.0, 1.0 / 16777216.0 );
float sssLightDistance( float z ) {
  const float zn = ${SHADOW_RANGE.near.toFixed(1)}, zf = ${SHADOW_RANGE.far.toFixed(1)};
  return zn * zf / ( zf - z * ( zf - zn ) );
}
#endif
#if defined( SSS_CROSSED ) && defined( SSS_DEPTH_MAPS )
const int BULK_TAPS = 24;
const float BULK_RADIUS = 26.0;
vec3 sssCrossed( sampler2D map, vec4 coord ) {
  vec3 c = coord.xyz / coord.w;
  if ( c.x < 0.0 || c.x > 1.0 || c.y < 0.0 || c.y > 1.0 || c.z > 1.0 ) return vec3( 0.0 );
  float d = sssLightDistance( c.z );
  ivec2 size = textureSize( map, 0 );
  vec2 st = c.xy * vec2( size ) - 0.5;
  vec3 extinction = uSssDensity / sssReach;
  #ifdef SSS_BULK
  // The body is a broad mass with the coat standing on its lit side: read at one point, the
  // thickness is that of whichever element stands in front, and the coat was printed through
  // the body on its far side — dark dots that slid over the skin as the elements swayed. Light
  // that crossed a mass has lost the outline of what it entered through: the thickness is the
  // mean over a disc wider than an element (spiral of BULK_TAPS texels), and there is no upper
  // bound on it, everything in front of the body being flesh.
  float thickness = 0.0;
  for ( int k = 0; k < BULK_TAPS; k++ ) {
    float a = float( k ) * 2.399963;
    vec2 o = BULK_RADIUS * sqrt( ( float( k ) + 0.5 ) / float( BULK_TAPS ) ) * vec2( cos( a ), sin( a ) );
    float entered = sssLightDistance( dot( texelFetch( map, clamp( ivec2( st + 0.5 + o ), ivec2( 0 ), size - 1 ), 0 ), SSS_UNPACK ) );
    thickness += max( d - entered, 0.0 );
  }
  thickness /= float( BULK_TAPS );
  // (The lit face and a thin sheet get the steady share; the lookup is pushed back by the
  // light's normal bias, hence the margin.)
  return mix( vec3( uSssFill ), exp( -thickness * extinction ), smoothstep( 0.03, 0.09, thickness ) );
  #else
  ivec2 corner = ivec2( floor( st ) );
  vec2 f = fract( st );
  vec2 open = vec2( 0.0 );
  // Packed depths can't be filtered by the sampler: the four texels around are read as they
  // are, and what each lets through is blended (the thickness with it: one exp() for the four).
  for ( int k = 0; k < 4; k++ ) {
    ivec2 o = ivec2( k & 1, k >> 1 );
    float entered = sssLightDistance( dot( texelFetch( map, clamp( corner + o, ivec2( 0 ), size - 1 ), 0 ), SSS_UNPACK ) );
    // (Never negative: in front of what the map holds, exp() of it overflows and 0 × ∞ is NaN.)
    float thickness = max( d - entered, 0.0 );
    // Nothing on the lit face itself (within the shadow map's precision), nor from further in
    // front than an element is thick: that is another element's shadow, not this one's flesh.
    float through = smoothstep( 0.004, 0.016, thickness ) * ( 1.0 - smoothstep( 0.3, 0.45, thickness ) );
    vec2 w = mix( 1.0 - f, f, vec2( o ) );
    open += vec2( through, through * thickness ) * w.x * w.y;
  }
  return open.x * exp( -open.y / max( open.x, 1e-4 ) * extinction );
  #endif
}
#endif

#ifdef SSS_SINGLE
// Single scattering along the line of sight (after Zhang & d'Eon 2025, docs/SSS-PLAN.md): the
// paper ray-casts to find how far a ray runs inside the volume; an element of the coat is a lathe
// round a known axis, so the distances are closed forms. Locally the element is a cylinder round
// its axis (the shaft) or a sphere (the round head), blended by how far the normal turns towards
// the axis. The sight enters (refracted), the light is scattered once at depth t (deterministic
// quadrature, t drawn in [0, d] as in the paper), after crossing dL of flesh from the light.
// Each channel is extinguished over its own reach; the single-scattering albedo comes from the
// scatter colour (Kulla & Conty 2017).
varying vec2 vSsGeom;
const int SS_STEPS = 4;
vec3 ssP, ssA, ssW, ssCylC, ssSphC, ssSigmaT, ssSigmaS, ssLightPoint;
float ssD = 0.0, ssHead = 0.0, ssMean = 1.0;
// Multiple scattering: radius of the part in mean free paths, per channel (table row), and the
// single-scattering albedo as √(1 − α) (table channel).
vec3 ssRow, ssAlphaT, ssReach;
// Visibility of the light at the element's lit pole (spot keys: shadow map; set per light).
float ssPoleVis = 1.0;
float ssExit( const in vec3 x, const in vec3 dir ) {
  vec3 o = x - ssCylC;
  o -= ssA * dot( o, ssA );
  vec3 dd = dir - ssA * dot( dir, ssA );
  float a2 = dot( dd, dd ), b = dot( o, dd ), c = dot( o, o ) - vSsGeom.x * vSsGeom.x;
  float tc = a2 < 1e-6 ? 1e3 : ( -b + sqrt( max( b * b - a2 * c, 0.0 ) ) ) / a2;
  vec3 os = x - ssSphC;
  float bs = dot( os, dir ), cs = dot( os, os ) - vSsGeom.y * vSsGeom.y;
  float ts = -bs + sqrt( max( bs * bs - cs, 0.0 ) );
  // (Along the axis the cylinder never ends: the element does, a few radii on.)
  return clamp( mix( tc, ts, ssHead ), 0.0, 6.0 * vSsGeom.y );
}
void ssSetup( const in vec3 n ) {
  ssA = normalize( vAxis );
  ssP = -vViewPosition;
  vec3 v = normalize( vViewPosition );
  vec3 nPerp = n - ssA * dot( n, ssA );
  nPerp = dot( nPerp, nPerp ) > 1e-6 ? normalize( nPerp ) : n;
  ssCylC = ssP - nPerp * vSsGeom.x;
  ssSphC = ssP - n * vSsGeom.y;
  ssHead = smoothstep( 0.3, 0.7, dot( n, ssA ) );
  ssW = refract( -v, n, 1.0 / 1.4 );
  if ( dot( ssW, ssW ) < 0.5 ) ssW = -n;
  ssD = ssExit( ssP, ssW );
  // Mean free path per channel: the scatter colour says how far each channel travels (the
  // "subsurface radius" colour of film renderers), not what the surface reflects. Lit faces stay
  // the surface colour; light that went round or through the element comes out in that colour.
  vec3 hue = sssBody / max( 1e-3, max( sssBody.r, max( sssBody.g, sssBody.b ) ) );
  ssReach = max( pow( max( hue, vec3( 1e-3 ) ), vec3( uSsSpread ) ), vec3( 0.04 ) );
  ssSigmaT = 1.0 / max( uSsMfp * ssReach, vec3( 1e-4 ) );
  vec3 C = clamp( mix( ssAlbedo, sssBody, uSsBody ), 0.0, 0.999 );
  vec3 S = 4.09712 + 4.20863 * C - sqrt( 9.59217 + 41.6808 * C + 17.7126 * C * C );
  vec3 alpha = ( 1.0 - S * S ) / ( 1.0 - uSsG * S * S );
  ssSigmaS = alpha * ssSigmaT;
  ssMean = dot( ssSigmaT, vec3( 1.0 / 3.0 ) );
  float radius = mix( vSsGeom.x, vSsGeom.y, ssHead );
  vec3 rho = clamp( radius / max( uSsMfp * ssReach, vec3( 1e-4 ) ), ${RHO_MIN.toFixed(3)}, ${RHO_MAX.toFixed(3)} );
  ssRow = log( rho / ${RHO_MIN.toFixed(3)} ) / log( ${(RHO_MAX / RHO_MIN).toFixed(3)} );
  ssAlphaT = sqrt( max( 1.0 - alpha, 0.0 ) );
}
// One channel of the table: row, then the four albedos interpolated (piecewise linear in √(1 − α)).
float ssMultiChannel( float u, float row, float at ) {
  vec4 k = texture2D( uSsLut, vec2( u, row * ${((48 - 1) / 48).toFixed(5)} + ${(0.5 / 48).toFixed(5)} ) );
  const vec4 T = vec4( ${SS_ALPHA_T.map((t) => t.toFixed(3)).join(', ')} );
  if ( at >= T.y ) return mix( k.y, k.x, saturate( ( at - T.y ) / ( T.x - T.y ) ) );
  if ( at >= T.z ) return mix( k.z, k.y, ( at - T.z ) / ( T.y - T.z ) );
  return mix( k.w, k.z, saturate( ( at - T.w ) / ( T.z - T.w ) ) );
}
// Multiple scattering per unit of irradiance at normal incidence, times π (radiance = E · this / π).
vec3 sssMulti( float cosT ) {
  float u = ( cosT * 0.5 + 0.5 ) * ${((64 - 1) / 64).toFixed(5)} + ${(0.5 / 64).toFixed(5)};
  return vec3( ssMultiChannel( u, ssRow.r, ssAlphaT.r ), ssMultiChannel( u, ssRow.g, ssAlphaT.g ), ssMultiChannel( u, ssRow.b, ssAlphaT.b ) );
}
// The lit pole of the element at this cross-section (or of its head): where the light that
// scatters round to this fragment went in.
vec3 ssPole( const in vec3 L ) {
  vec3 Lp = L - ssA * dot( L, ssA );
  Lp = dot( Lp, Lp ) > 1e-6 ? normalize( Lp ) : L;
  return mix( ssCylC + Lp * vSsGeom.x, ssSphC + L * vSsGeom.y, ssHead );
}
// Radiance towards the eye per unit of light arriving from direction L (unshadowed); also leaves
// in ssLightPoint where the light entered for the middle sample (for its visibility).
vec3 sssSingle( const in vec3 L ) {
  ssLightPoint = ssP;
  if ( ssD < 1e-5 ) return vec3( 0.0 );
  float e = 1.0 - exp( -ssMean * ssD );
  vec3 acc = vec3( 0.0 );
  for ( int i = 0; i < SS_STEPS; i++ ) {
    float xi = ( float( i ) + 0.5 ) / float( SS_STEPS );
    float t = -log( 1.0 - xi * e ) / ssMean;
    float pdf = ssMean * exp( -ssMean * t ) / e;
    vec3 x = ssP + t * ssW;
    float dL = ssExit( x, L );
    acc += exp( -ssSigmaT * ( t + dL ) ) / pdf;
    if ( i == SS_STEPS / 2 ) ssLightPoint = x + dL * L;
  }
  float g = uSsG, cosT = dot( ssW, L );
  float hg = ( 1.0 - g * g ) / ( 12.566371 * pow( max( 1.0 + g * g - 2.0 * g * cosT, 1e-4 ), 1.5 ) );
  // (Fresnel transmission in and out, IOR 1.4: about 0.97 each at moderate angles.)
  return ssSigmaS * acc / float( SS_STEPS ) * hg * 0.94;
}
#if defined( SSS_DEPTH_MAPS ) && NUM_SPOT_LIGHT_COORDS > 0
uniform mat4 spotLightMatrix[ NUM_SPOT_LIGHT_COORDS ];
// Is the place where the light entered the element seen by the light, or hidden behind another
// element? Read from the packed depth of the key's shadow map, four texels blended.
float sssSingleVis( sampler2D map, const in mat4 m, const in vec3 point ) {
  vec3 xw = transpose( mat3( viewMatrix ) ) * ( point - viewMatrix[ 3 ].xyz );
  vec4 coord = m * vec4( xw, 1.0 );
  vec3 c = coord.xyz / coord.w;
  if ( c.x < 0.0 || c.x > 1.0 || c.y < 0.0 || c.y > 1.0 || c.z > 1.0 ) return 1.0;
  float mine = sssLightDistance( c.z );
  ivec2 size = textureSize( map, 0 );
  vec2 st = c.xy * vec2( size ) - 0.5;
  ivec2 corner = ivec2( floor( st ) );
  vec2 f = fract( st );
  float occ = 0.0;
  for ( int k = 0; k < 4; k++ ) {
    ivec2 o = ivec2( k & 1, k >> 1 );
    float entered = sssLightDistance( dot( texelFetch( map, clamp( corner + o, ivec2( 0 ), size - 1 ), 0 ), SSS_UNPACK ) );
    vec2 w = mix( 1.0 - f, f, vec2( o ) );
    occ += smoothstep( 0.02, 0.06, mine - entered ) * w.x * w.y;
  }
  return 1.0 - occ;
}
#endif
#endif

vec3 sssDirect( const in IncidentLight dl, const in vec3 unshadowed, const in vec3 crossed, const in vec3 n, const in vec3 v, const in vec3 albedo ) {
  float ndl = dot( n, dl.direction );
  vec3 ms = vec3( 0.0 );
  #ifdef SSS_SINGLE
  // 0. Multiple scattering, pre-integrated round the element (it replaces Lambert, see
  //    injectScattering). On the lit face the soft shadow of the keys says what arrives; the
  //    face turned away is in the element's own shadow, and what reaches it went in at the lit
  //    pole: the light there is what counts.
  vec3 shadowed = dl.color / max( unshadowed, vec3( 1e-5 ) );
  vec3 arrives = unshadowed * mix( vec3( ssPoleVis ), shadowed, smoothstep( 0.0, 0.35, ndl ) );
  ms = uSsMulti * arrives * sssMulti( ndl ) * RECIPROCAL_PI;
  #endif
  // 1. Soft, coloured terminator: the light wraps round into the shadow side (sssWrap).
  vec3 wrapped = saturate( ( vec3( ndl ) + sssWrap ) / ( 1.0 + sssWrap ) );
  wrapped *= wrapped;
  vec3 terminator = max( wrapped - vec3( saturate( ndl ) ), 0.0 ) * albedo;
  // The edge of the cast shadow is softened the same way: a little light leaks past it.
  vec3 shadowLeak = ( unshadowed - dl.color ) * saturate( ndl );
  // 2. Transmission through thin parts (lips, rims, bells, thin stalks) towards the viewer.
  vec3 h = normalize( dl.direction + n * uSssDistortion );
  float through = pow( saturate( dot( v, -h ) ), uSssPower );
  vec3 throughLight = mix( dl.color, unshadowed, vThin * 0.85 );
  vec3 light = terminator * dl.color + shadowLeak * sssLeak + through * sssThrough * throughLight;
  // 2b. …and diffusely, whatever the angle of view: the face turned away from the light shows
  //     the light that fell on the other side of the part. (The shadow maps hold the faces
  //     turned away from the light: such a face is only in shadow if something else stands
  //     between it and the light, which is what dl.color says.)
  float backLit = saturate( ( -ndl + 0.25 ) / 1.25 );
  //     The back light has no shadow map, so nothing says how much flesh stands behind a face:
  //     given to every face turned to the camera it was a flat fill that outshone the key (the
  //     picture hardly changed with the key off). From it, only the outline glows.
  float outline = pow( 1.0 - saturate( dot( n, v ) ), 2.0 );
  light += backLit * backLit * sssBack * mix( dl.color, unshadowed, 0.3 ) * mix( 1.0, outline, sssRimLight );
  #ifdef SSS_BUBBLE
  // 3. Glassy beads act as little lenses: the light that enters on the lit side is gathered into
  //    a bright crescent on the far side, inside the bead.
  float lens = pow( saturate( 0.25 - ndl ), 2.0 ) * ( 0.35 + 0.65 * saturate( dot( n, v ) ) );
  light += sssTricks * lens * unshadowed * albedo * 0.55;
  #endif
  #ifdef SSS_CROSSED
  // 4. What crossed the material arrives on the far side and in the element's own shadow: it
  //    leaves diffusely, coloured by the depth it travelled.
  //    Only where the filtered shadow says the light did not arrive directly: on a lit slope
  //    the thickness is the shadow map's own error, one value per texel, and showed as patches.
  float shaded = 1.0 - saturate( dot( dl.color, vec3( 1.0 ) ) / max( dot( unshadowed, vec3( 1.0 ) ), 1e-5 ) );
  //    A lit face gets a steady share instead: what entered around it and scattered back out.
  #ifdef SSS_BULK
  //    (The body's own reading already blends the two, by the mean thickness in front of it:
  //    the filtered shadow carries the outline of each element.)
  vec3 across = crossed;
  #else
  vec3 across = mix( vec3( uSssFill ), crossed, shaded );
  #endif
  light += across * unshadowed * sssCrossTint * ( 0.35 + 0.65 * saturate( 0.4 - ndl ) ) * ( 1.0 - saturate( 1.5 * INNER ) );
  #endif
  return light + ms;
}
`;

function injectScattering(chunk: string): string {
  const spotShadow = /(directLight\.color \*= \( directLight\.visible && receiveShadow \) \? getShadow\( spotShadowMap\[ i \][^;]+;)/;
  if (!spotShadow.test(chunk)) console.warn('flesh: spot shadow lookup not found, no light through the material');
  // Single scattering (SSS_SINGLE): the back light has no shadow map, the baked sky visibility
  // stands in for what hides it; the keys read their own maps (sssSingleVis).
  const singleDir = '\n\t\t#ifdef SSS_SINGLE\n\t\tssPoleVis = sqrt( vVis );\n\t\tsssSingleSum += sssSingle( directLight.direction ) * directLight.color * sqrt( vVis );\n\t\t#endif';
  const singleSpot = '\n\t\t#ifdef SSS_SINGLE\n\t\t{\n\t\t\tvec3 ssLight = sssSingle( directLight.direction ) * sssUnshadowed;\n\t\t\t#if defined( SSS_DEPTH_MAPS ) && NUM_SPOT_LIGHT_COORDS > 0\n\t\t\tif ( receiveShadow ) {\n\t\t\t\tssLight *= sssSingleVis( uSssDepth[ i ], spotLightMatrix[ i ], ssLightPoint );\n\t\t\t\tssPoleVis = sssSingleVis( uSssDepth[ i ], spotLightMatrix[ i ], ssPole( directLight.direction ) );\n\t\t\t}\n\t\t\t#endif\n\t\t\tsssSingleSum += ssLight;\n\t\t}\n\t\t#endif';
  return 'vec3 sssUnshadowed = vec3( 0.0 );\nvec3 ssLambertless = vec3( 0.0 );\nvec3 sssCrossedLight = vec3( 0.0 );\nvec3 sssSingleSum = vec3( 0.0 );\nsssSetup( material.diffuseColor, normal );\n' + chunk
    .replace(/(get\w+LightInfo\( [^;]+\);)/g, (m) => `${m}\n\t\tsssUnshadowed = directLight.color;\n\t\tsssCrossedLight = vec3( 0.0 );\n\t\tsssRimLight = ${m.includes('getDirectionalLightInfo') ? '1.0' : '0.0'};\n\t\t#ifdef SSS_SINGLE\n\t\tssPoleVis = 1.0;\n\t\t#endif${m.includes('getDirectionalLightInfo') ? singleDir : ''}`)
    .replace(spotShadow, (m) => `${m}${singleSpot}\n\t\t#if defined( SSS_CROSSED ) && defined( SHADOWMAP_TYPE_PCF ) && NUM_SPOT_LIGHT_SHADOWS > 0\n\t\t// (Only under a shadow: sssDirect gives a lit face its share without the map.)\n\t\t#ifndef SSS_BULK\n\t\tif ( receiveShadow && dot( directLight.color, vec3( 1.0 ) ) < 0.998 * dot( sssUnshadowed, vec3( 1.0 ) ) )\n\t\t#endif\n\t\tsssCrossedLight = sssCrossed( uSssDepth[ i ], vSpotLightCoord[ i ] );\n\t\t#endif`)
    .replace(
    /RE_Direct\( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight \);/g,
    (m) => `directLight.color *= cavityLight( directLight.direction, geometryNormal );\n\t\t#ifdef SSS_SINGLE\n\t\tssLambertless = reflectedLight.directDiffuse;\n\t\t#endif\n\t\t${m}\n\t\t#ifdef SSS_SINGLE\n\t\t// (Multiple scattering takes the place of the Lambert diffuse: sssDirect.)\n\t\treflectedLight.directDiffuse = mix( reflectedLight.directDiffuse, ssLambertless, uSsMulti );\n\t\t#endif\n\t\treflectedLight.directDiffuse += sssDirect( directLight, sssUnshadowed, sssCrossedLight, geometryNormal, geometryViewDir, material.diffuseColor );`,
  );
}

export interface FleshOptions {
  instanced: boolean;
  roughness?: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  /**
   * Thin-film colours in the highlights (nacre, wet membranes), 0..1. On a mesh that is not
   * instanced it only shows on its thin sheets (aThin), which are also made glossier: frills.
   */
  iridescence?: number;
  sheen?: number;
  side?: THREE.Side;
  /** Multiplier of the tentacle sway (0 for rigid things such as beads). */
  sway?: number;
  /** Scales: lift about the held edge in a slow travelling wave (radians, see WaveOptions). */
  flap?: number;
  /** Irregular, grown shape (meander and swellings; default 1 for what sways, 0 for rigid things). */
  organic?: number;
  /** Mottled, powdery surface: slow variations of tone and of roughness (default 0.16). */
  mottle?: number;
  /** Sparse dark specks on the skin (default 0). */
  speck?: number;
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
  /**
   * Single scattering along the line of sight, worked out on the element's own shape (strength,
   * × sss.uSs; instanced only). The shape is read as a cylinder round the axis, blended into a
   * sphere of radius `singleHead` widths on the round head.
   */
  single?: number;
  singleHead?: number;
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
  const waveOpts: WaveOptions = { sway: opts.sway ?? 1, height: opts.height ?? 1, organic: opts.instanced ? opts.organic ?? ((opts.sway ?? 1) > 0 ? 1 : 0) : 0, flap: opts.flap };
  // (Beads, coins and pearls are smooth: on them a wandering tone reads as a film of dirt.)
  const mottle = opts.mottle ?? ((opts.sway ?? 1) > 0 || !opts.instanced ? 0.16 : 0), speck = opts.speck ?? 0;
  const occ = opts.baseOcclusion ?? 1;
  const [g0, g1] = opts.gradRange ?? [0, 1];
  const glow = opts.glow ?? 1;
  const single = opts.instanced ? opts.single ?? 0 : 0, singleHead = opts.singleHead ?? 0.5;
  const cavity = opts.cavity ?? 0, deepInside = opts.deepInside ?? 0, deepTip = opts.deepTip ?? 0, lip = opts.lip ?? 0, heap = opts.heap ?? 0;
  const key = `${opts.instanced ? 'i' : 'm'}-${waveOpts.sway}-${waveOpts.height}-${occ}-${g0}-${g1}-${glow}-${opts.bubble ? 'b' : ''}-${cavity}-${deepInside}-${deepTip}-${lip}-${heap}-${opts.inner ?? 0}-${waveOpts.organic}-${mottle}-${speck}-${opts.iridescence ?? 0}-${opts.flap ?? 0}-${single}-${singleHead}`;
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
    iridescence: opts.iridescence ?? 0,
    iridescenceIOR: 1.33,
    iridescenceThicknessRange: [240, 520],
    side,
  });

  const instanced = opts.instanced;
  // Light that crossed the material (translucent shadow maps) is not shown on thick translucent
  // elements, so there it is not worked out at all. (When its thickness was bracketed in a few
  // steps of the shadow map, it came out on a fat cylinder as a pale band with a sharp edge that
  // came and went as it swayed: seen and singled out by the owner.)
  const crossed = (opts.inner ?? 0) < 2 / 3;
  if (single > 0 && !sss.uSsLut.value) sss.uSsLut.value = multiScatterLut();
  color.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, sss);
    injectWaves(shader, waveOpts);

    // aShade: x = painted shade, y = depth inside the cavity, z = lip (see primitives.ts).
    // iDeepBounce: the cavity's colour and the baked bounce, each packed in one float (index.ts,
    // packColour: WebGL allows 16 attributes and the instances use them all).
    const vertexDecl = instanced
      ? `attribute vec3 iTip;\nattribute vec3 aShade;\nattribute vec3 iVisThin;\nattribute vec2 iDeepBounce;
vec3 unpackColour( float v ) {
  float b = floor( v / 65536.0 );
  v -= b * 65536.0;
  float g = floor( v / 256.0 );
  vec3 c = vec3( v - g * 256.0, g, b ) / 255.0;
  return c * c;
}`
      : '';
    const vertexColor = instanced
      ? `vColor.rgb = mix( iBase.rgb, iTip, smoothstep( ${g0.toFixed(3)}, ${g1.toFixed(3)}, aGrad ) );
vColor.rgb *= aShade.x * mix( ${occ.toFixed(3)}, 1.0, pow( smoothstep( 0.0, 0.75, aGrad ), 1.4 ) );
vThin = mix( 0.3, 1.0, aGrad ) * iVisThin.z * aShade.x;
float bakeT = smoothstep( 0.1, 0.9, aGrad );
vVis = mix( iVisThin.x, iVisThin.y, bakeT );
vBounce = unpackColour( iDeepBounce.y );
vDeep = unpackColour( iDeepBounce.x );
vCav = vec3( ${cavDepth}, aShade.z, aGrad );
vMot = position * vec3( length( instanceMatrix[ 0 ].xyz ), length( instanceMatrix[ 1 ].xyz ), length( instanceMatrix[ 2 ].xyz ) ) * ( 46.0 / uSize ) + coatHash( instanceMatrix[ 3 ].xyz / uSize * 3.71 ) * 37.0;
vAxis = normalize( ( modelViewMatrix * vec4( uRibbon.z > 0.5 ? ribbonTurn( coatB, coatTurn ) : coatB, 0.0 ) ).xyz );
vVis *= ribbonOpen( coatRoot );${single > 0 ? `
// Radius of the cross-section here and of the round head, world units (single scattering).
{
  float ssScale = sqrt( coatScale2.x ) * coatSwell * length( ( modelViewMatrix * vec4( normalize( coatM[ 0 ] ), 0.0 ) ).xyz );
  vSsGeom = vec2( length( position.xz ), ${singleHead.toFixed(3)} ) * ssScale;
}` : ''}`
      : 'vMot = position * ( 46.0 / uSize );\nvThin = aThin;\nvVis = ribbonOpen( position );\nvBounce = vec3( 0.0 );\nvDeep = vec3( 0.0 );\nvCav = vec3( 0.0 );\nvAxis = vec3( 0.0, 1.0, 0.0 );';
    // vCav: x = depth inside the cavity (inner radii, 0 outside), y = lip, z = root → tip.
    const varyings = 'varying float vThin;\nvarying float vVis;\nvarying vec3 vBounce;\nvarying vec3 vDeep;\nvarying vec3 vCav;\nvarying vec3 vAxis;\nvarying vec3 vMot;';

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${varyings}\n${vertexDecl}${single > 0 ? '\nvarying vec2 vSsGeom;' : ''}`)
      .replace('#include <color_vertex>', `#include <color_vertex>\n${vertexColor}`);

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
${varyings}
uniform float uBounce, uDirectOcc, uMottle, uSpeck;
uniform float uSssDistortion, uSssPower, uSssScale, uSssAmbient, uSssStudio, uSssWrap, uSssDensity, uSssThrough, uSssFill, uSssBack, uSssCloud, uSssRadius, uSssDeep, uSssPale, uInnerTint, uInnerRim;
uniform vec3 uSssTint;
${opts.bubble ? '#define SSS_BUBBLE' : ''}
${crossed ? '#define SSS_CROSSED' : ''}
${crossed && !instanced ? '#define SSS_BULK' : ''}
${single > 0 ? '#define SSS_SINGLE' : ''}
uniform float uSs, uSsMfp, uSsG, uSsReplace, uSssTricks, uSsMulti, uSsBody, uSsSpread;
uniform sampler2D uSsLut;
const float SINGLE = ${single.toFixed(3)};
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
float fleshMottle = 0.5;
// The slow part of it: how clear the flesh is under this point (sssSetup).
float fleshCloud = 0.5;`,
      )
      // Colour by position on the element rather than by lighting: the inside of a bore or bell
      // goes to the instance's deep colour (the dark plum inside the cups, the red-brown bore of
      // the straws), and the rounded lip pales (gamma lift: lighter and less saturated, the cream
      // rings of the straws).
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>${
          (opts.iridescence ?? 0) > 0
            ? `
// Nacre: besides the thin film in the highlights, the whole face takes faint colours that turn
// with the angle of view and drift over the surface (pink, green, a little blue).
{
  float pearlNV = abs( dot( normalize( vNormal ), normalize( vViewPosition ) ) );
  // (Mostly a matter of where on the element, each with its own phase: tied to the angle of view
  // alone the colours ran across the whole creature instead of across each scale.)
  float pearlPh = 6.2832 * ( 0.3 * pearlNV + 0.3 * sin( dot( vMot, vec3( 0.5, 0.3, 0.62 ) ) ) + 0.22 * sin( dot( vMot, vec3( -0.42, 0.2, 0.5 ) ) + 2.0 ) );
  vec3 pearl = 0.5 + 0.5 * cos( pearlPh + vec3( 0.0, 2.1, 4.2 ) );
  diffuseColor.rgb *= mix( vec3( 1.0 ), 0.7 + 0.6 * pearl, ${(0.17 * (opts.iridescence ?? 0)).toFixed(3)}${instanced ? '' : ' * smoothstep( 0.3, 0.8, vThin )'} );
}`
            : ''
        }
{
  fleshCloud = fleshNoise( vMot );
  fleshMottle = 0.65 * fleshCloud + 0.35 * fleshNoise( vMot * 2.7 + 5.3 );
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
      .replace(
        '#include <lights_physical_fragment>',
        (opts.iridescence ?? 0) > 0
          ? `${instanced ? '' : 'float fleshSheet = smoothstep( 0.3, 0.8, vThin );\nroughnessFactor = mix( roughnessFactor, 0.3, fleshSheet );\n'}#include <lights_physical_fragment>
// The film is not of one thickness: its colours drift slowly over the surface.
material.iridescenceThickness = 380.0 + 140.0 * sin( dot( vMot, vec3( 0.9, 0.5, 1.1 ) ) );${instanced ? '' : '\nmaterial.iridescence *= fleshSheet;\nmaterial.clearcoat = max( material.clearcoat, 0.5 * fleshSheet );\nmaterial.clearcoatRoughness = mix( material.clearcoatRoughness, 0.2, fleshSheet );'}`
          : '#include <lights_physical_fragment>',
      )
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
reflectedLight.indirectDiffuse += sssTricks * sssColor( material.diffuseColor, 0.4 ) * vThin * uSssAmbient * uSssStudio * sssGlow * sqrt( skyVis ) * max( 1.0 + 0.5 * uSssCloud * ( fleshCloud - 0.5 ), 0.0 );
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
  vec3 deep = pow( max( hue, vec3( 1e-3 ) ), vec3( sssTricks * ( uSssDeep * buried - uSssPale * lit * ( 1.0 - INNER ) ) ) );
  reflectedLight.directDiffuse *= deep;
  reflectedLight.indirectDiffuse *= deep;
  // …and that skin scatters the surrounding light back: a pale, luminous rim around each
  // translucent element (untinted, added after the filter).
  reflectedLight.indirectDiffuse += sssTricks * INNER * rimEdge * uInnerRim * uSssAmbient * uSssStudio * material.diffuseColor * mix( 0.55, 1.0, vVis );
}
#ifdef SSS_SINGLE
// Single scattering is added after the filter above: its colour is already the material's own
// extinction, filtering it again would count the depth twice.
reflectedLight.directDiffuse += sssSingleSum * uSs * SINGLE;
#endif`,
      )
      // A sub-pixel glint can be hundreds of times brighter than its neighbours; averaged with
      // them by the multisample resolve it still saturates the pixel, and it comes and goes as
      // things move (blinking bright dots). Bound every sample before the resolve.
      .replace('#include <opaque_fragment>', 'outgoingLight = clamp( outgoingLight, vec3( 0.0 ), vec3( 2.2 ) );\n#include <opaque_fragment>');
  };
  color.customProgramCacheKey = () => `flesh-${key}`;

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
