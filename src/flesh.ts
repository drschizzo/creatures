import * as THREE from 'three';
import { injectWaves, type WaveOptions } from './waves';
import { multiScatterLut, RHO_MAX, RHO_MIN, SS_ALPHA_T, SS_ROWS } from './ssProfile';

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
  /** Strength of the baked one-bounce light (bake.ts). */
  uBounce: { value: 0.2 },
  /** Light bouncing from wall to wall inside a throat (body only, from aOcc): 1 is the closed form. */
  uCavityBounce: { value: 1 },
  /** Share of the single-scattering albedo given back to the multiple scattering (MS_KEEP). */
  uSsKeep: { value: 1 },
  /**
   * Light that crossed a wall of the body, read from the key lights' shadow maps (strength: 1 is
   * diffuse transmission with the diffusion's own extinction, sssCrossed).
   */
  uSssThrough: { value: 1 },
  /** Depth of the key lights' shadow maps as plain textures (packed in their colour), set by stage.ts. */
  uSssDepth: { value: [] as THREE.Texture[] },
  /** Soft shadows (SOFT_SHADOW): width of each key sample's share of the soft box, world units, and shadow-map texels per unit of lateral size over distance. Set by stage.ts. */
  uKeySpan: { value: 2.8 },
  uKeyScale: { value: 1000 },
  /**
   * Single scattering worked out along the line of sight inside the element (docs/SSS-PLAN.md,
   * phase 1): strength (0 = off), mean free path (world units, before each channel's reach),
   * anisotropy of the Henyey-Greenstein phase function.
   */
  // (1 until the multiple-scattering term came in; 2 against the anemone frame, 2026-12-07.)
  uSs: { value: 2 },
  /**
   * (2026-12-07, owner: "supprimer toutes les couches qui ont été ajoutées pour tricher". Removed
   * with the switch that faded them out: wrap, leak, the "through" lobe, the back-lit glow, the
   * glass-bead lens and shell, the ambient glow of the flesh, the deep / pale filter, the inner
   * tint and rim, the cloudy flesh, the dimming of direct light by the baked sky visibility. The
   * multiple scattering below, pre-integrated round the element (ssProfile.ts), takes the place
   * of Lambert on every material; single scattering along the line of sight is added to it; light
   * that crossed a wall of the body comes from the shadow maps; a throat lights itself by bounces.)
   */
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
};

/** Depth range of the key lights' shadow cameras (main.ts must use the same). */
export const SHADOW_RANGE = { near: 1, far: 20 };

/**
 * Shadow lookups per fragment (read when the materials compile: after a change, set needsUpdate
 * on them). `search`: blocker lookups for the penumbra (once per fragment); `taps`: comparisons
 * per key; `pole`: lookups for the light reaching the element's lit pole (shared by the four keys
 * with `boxOnce`). `boxOnce`: single scattering and its pole's visibility worked out once for the
 * soft box rather than once per key (−20 % of the frame on a dense coat, same picture: docs/
 * PIXEL-PERFECT.md). `stub` (diagnostic): s, p, c stub out the soft shadow, the pole, the light
 * crossed.
 */
export const shadowQuality = { search: 6, taps: 8, pole: 16, boxOnce: true, stub: '' };

const softShadow = () => /* glsl */ `
// ----- soft shadows of the soft box (after shadowmap_pars_fragment) ---------------------------
// The key is a soft box sampled by four spot lights, each with its shadow map. Filtered over a
// few texels, as three does it, each map drew a hard shadow: under anything that stands far
// from what it shades (the tail under the collar, the beads of a pompom under each other) the
// four overlapping shadows were dark patches and dots, sliding over the creature as it moved.
// The penumbra of an area light widens with the gap between the occluder and what it shades
// (PCSS, Fernando 2005): the blockers are found in the packed depth (uSssDepth), their mean
// distance gives the width of the penumbra of this sample's share of the soft box, and the
// comparisons are spread over it.
#if defined( SSS_DEPTH_MAPS )
uniform float uKeySpan, uKeyScale;
const int PCSS_SEARCH = ${shadowQuality.search};
const int PCSS_TAPS = ${shadowQuality.taps};
const int POLE_TAPS = ${shadowQuality.pole};
const float PCSS_SEARCH_R = 20.0;
const float PCSS_MAX = 32.0;
// (The four samples of the soft box are close together: the blockers are looked for once per
// fragment, in the first one's map, and the penumbra found serves all four. Searched for each,
// with twice the taps, the frame took twice as long on a dense coat.)
float sssPenR = -2.0, sssPoleR = -2.0, ssPoleShared = 1.0;
// (BOX_ONCE: single scattering is worked out once, towards the centre of the box, ssBoxL, and
// each key takes it times its own light; likewise the visibility of the lit pole, sssPoleBox.
// Per key, these two were 40 % of the frame on a dense coat.)
vec3 ssSingleShared = vec3( 0.0 ), ssBoxL = vec3( 0.0, 1.0, 0.0 );
${shadowQuality.boxOnce ? '#define BOX_ONCE' : ''}
// Radius of the penumbra in texels, or −1 if nothing within reach is between this point and the
// light (further than tol in front of it).
float sssPenumbra( sampler2D map, vec2 uv, float zR, float tol, float phi, float minR ) {
  ivec2 size = textureSize( map, 0 );
  float sum = 0.0, found = 0.0;
  for ( int k = 0; k < PCSS_SEARCH; k++ ) {
    vec2 st = uv * vec2( size ) + vogelDiskSample( k, PCSS_SEARCH, phi ) * PCSS_SEARCH_R;
    float z = sssLightDistance( dot( texelFetch( map, clamp( ivec2( st ), ivec2( 0 ), size - 1 ), 0 ), SSS_UNPACK ) );
    if ( z < zR - tol ) { sum += z; found += 1.0; }
  }
  if ( found == 0.0 ) return -1.0;
  float zB = sum / found;
  // (Half the width of the penumbra at the receiver, then in texels at its distance.)
  float w = 0.5 * uKeySpan * ( zR - zB ) / max( zB, 0.1 );
  return clamp( w * uKeyScale / zR, minR, PCSS_MAX );
}
float sssSoftShadow( sampler2DShadow shadowMap, sampler2D depthMap, vec2 mapSize, float intensity, float bias, float radius, vec4 coord, float seed ) {
  vec3 c = coord.xyz / coord.w;
  c.z += bias;
  if ( c.x < 0.0 || c.x > 1.0 || c.y < 0.0 || c.y > 1.0 || c.z > 1.0 ) return 1.0;
  float phi = ( interleavedGradientNoise( gl_FragCoord.xy ) + seed ) * PI2;
  if ( sssPenR < -1.5 ) sssPenR = sssPenumbra( depthMap, c.xy, sssLightDistance( c.z ), 0.01, phi, radius );
  // (No blocker near: lit. Hardware comparisons still, in case one stands just outside the search.)
  float r = max( sssPenR, radius );
  float s = 0.0;
  for ( int k = 0; k < PCSS_TAPS; k++ )
    s += texture( shadowMap, vec3( c.xy + vogelDiskSample( k, PCSS_TAPS, phi ) * r / mapSize, c.z ) );
  return mix( 1.0, s / float( PCSS_TAPS ), intensity );
}
#if NUM_SPOT_LIGHT_COORDS > 0
uniform mat4 spotLightMatrix[ NUM_SPOT_LIGHT_COORDS ];
// Is the place where the light entered the element seen by the light, or hidden behind another
// element? Read from the packed depth of the key's shadow map, with the same soft penumbra.
// (Four texels blended until 2026-12-07: a hard edge, dark dots on the far side of the beads.)
float sssSingleVis( sampler2D map, const in mat4 m, const in vec3 point, float seed ) {
  vec3 xw = transpose( mat3( viewMatrix ) ) * ( point - viewMatrix[ 3 ].xyz );
  vec4 coord = m * vec4( xw, 1.0 );
  vec3 c = coord.xyz / coord.w;
  if ( c.x < 0.0 || c.x > 1.0 || c.y < 0.0 || c.y > 1.0 || c.z > 1.0 ) return 1.0;
  float mine = sssLightDistance( c.z );
  float phi = ( interleavedGradientNoise( gl_FragCoord.xy ) + seed ) * PI2;
  if ( sssPoleR < -1.5 ) sssPoleR = sssPenumbra( map, c.xy, mine, 0.04, phi, 1.5 );
  if ( sssPoleR < 0.0 ) return 1.0;
  ivec2 size = textureSize( map, 0 );
  float occ = 0.0;
  for ( int k = 0; k < POLE_TAPS; k++ ) {
    vec2 st = c.xy * vec2( size ) + vogelDiskSample( k, POLE_TAPS, phi ) * sssPoleR;
    float entered = sssLightDistance( dot( texelFetch( map, clamp( ivec2( st ), ivec2( 0 ), size - 1 ), 0 ), SSS_UNPACK ) );
    occ += smoothstep( 0.02, 0.06, mine - entered );
  }
  return 1.0 - occ / float( POLE_TAPS );
}
#ifdef BOX_ONCE
// The same for the whole soft box at once: the samples of the box stand close together, so the
// lit pole is found once (for the first) and the POLE_TAPS taps are dealt out over the maps of
// all four, each reading its own. Reading the first map alone printed its shadow where the
// others saw light: dark patches on the far side of tentacles.
const int POLE_SHARE = POLE_TAPS / NUM_SPOT_LIGHT_SHADOWS;
float sssPoleBox( const in vec3 point ) {
  vec3 xw = transpose( mat3( viewMatrix ) ) * ( point - viewMatrix[ 3 ].xyz );
  float phi = ( interleavedGradientNoise( gl_FragCoord.xy ) + 0.31 ) * PI2;
  float occ = 0.0;
  #pragma unroll_loop_start
  for ( int i = 0; i < NUM_SPOT_LIGHT_SHADOWS; i ++ ) {
    {
      vec4 coord = spotLightMatrix[ i ] * vec4( xw, 1.0 );
      vec3 c = coord.xyz / coord.w;
      if ( c.x >= 0.0 && c.x <= 1.0 && c.y >= 0.0 && c.y <= 1.0 && c.z <= 1.0 ) {
        float mine = sssLightDistance( c.z );
        if ( sssPoleR < -1.5 ) sssPoleR = sssPenumbra( uSssDepth[ i ], c.xy, mine, 0.04, phi, 1.5 );
        if ( sssPoleR >= 0.0 ) {
          ivec2 size = textureSize( uSssDepth[ i ], 0 );
          for ( int k = 0; k < POLE_SHARE; k++ ) {
            vec2 st = c.xy * vec2( size ) + vogelDiskSample( k * NUM_SPOT_LIGHT_SHADOWS + UNROLLED_LOOP_INDEX, POLE_TAPS, phi ) * sssPoleR;
            float entered = sssLightDistance( dot( texelFetch( uSssDepth[ i ], clamp( ivec2( st ), ivec2( 0 ), size - 1 ), 0 ), SSS_UNPACK ) );
            occ += smoothstep( 0.02, 0.06, mine - entered );
          }
        }
      }
    }
  }
  #pragma unroll_loop_end
  return 1.0 - occ / float( POLE_SHARE * NUM_SPOT_LIGHT_SHADOWS );
}
#endif
#endif
#endif
`;

const SSS_FUNCTION = /* glsl */ `
// What the light is filtered by under the surface. By default the surface colour itself; a
// material with a scatter colour of its own (INNER: white skin, coloured flesh) is white where
// lit and takes that colour only where light has travelled inside — the surface albedo and the
// subsurface colour of film renderers.
vec3 sssBody = vec3( 1.0 );
// What leaves a wall of the body when light crossed it (set by sssSetup).
vec3 sssCrossTint = vec3( 0.0 );
vec3 ssAlbedo = vec3( 1.0 );
// (Physical model, docs/SSS-PLAN.md: shared with the light crossed from the shadow maps.)
vec3 ssP, ssA, ssW, ssCylC, ssSphC, ssSigmaT, ssSigmaS, ssLightPoint;
float ssD = 0.0, ssHead = 0.0, ssMean = 1.0;
vec3 ssRow, ssAlphaT, ssReach, ssAlbedoMs, ssKeep;
void ssSetup( const in vec3 n );
float ssMultiChannel( float u, float row, float at );
void sssSetup( const in vec3 albedo, const in vec3 n ) {
  vec3 fleshHue = vDeep / max( 1e-3, max( vDeep.r, max( vDeep.g, vDeep.b ) ) );
  sssBody = albedo * mix( vec3( 1.0 ), fleshHue, INNER );
  ssAlbedo = albedo;
  ssSetup( n );
  // Light that crossed a wall leaves its far side diffusely, with the albedo of the multiple
  // scattering (its colour along the way is the extinction's, sssCrossed).
  sssCrossTint = ssAlbedoMs * ssKeep * uSssThrough;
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
// is exp(−σ_eff·thickness) per channel, σ_eff the diffusion's effective extinction.
// The thickness is read as a distance, from the depth the shadow pass packs into the colour of
// its target (uSssDepth; the depth textures themselves are comparison samplers). It used to be
// bracketed in eight steps of comparisons, which drew patches fixed to the shadow map's texels
// on smooth parts — a blotchy texture that slid over the beads and the body as they moved.
#if defined( USE_SHADOWMAP ) && defined( SHADOWMAP_TYPE_PCF ) && NUM_SPOT_LIGHT_SHADOWS > 0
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
  // The light that crossed the flesh by diffusion fades with the diffusion's effective
  // extinction, σt √(3 (1 − α)) per channel: the channels the material absorbs (its α is lower)
  // die out first, so what comes through a pink wall is red-orange.
  vec3 extinction = ssSigmaT * 1.732 * ssAlphaT;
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
  // (Nothing on the lit face: what entered there and came back out is the multiple scattering.)
  return exp( -thickness * extinction ) * smoothstep( 0.03, 0.09, thickness );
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
#ifdef SS_FROM_VERTEX
varying vec2 vSsGeom;
#endif
// (Radius of the cylinder here, radius of the sphere: world units.)
vec2 ssGeom = vec2( 0.05 );
const int SS_STEPS = 4;
// Multiple scattering: radius of the part in mean free paths, per channel (table row), and the
// single-scattering albedo as √(1 − α) (table channel).
// Visibility of the light at the element's lit pole (spot keys: shadow map; set per light).
float ssPoleVis = 1.0;
float ssExit( const in vec3 x, const in vec3 dir ) {
  vec3 o = x - ssCylC;
  o -= ssA * dot( o, ssA );
  vec3 dd = dir - ssA * dot( dir, ssA );
  float a2 = dot( dd, dd ), b = dot( o, dd ), c = dot( o, o ) - ssGeom.x * ssGeom.x;
  float tc = a2 < 1e-6 ? 1e3 : ( -b + sqrt( max( b * b - a2 * c, 0.0 ) ) ) / a2;
  vec3 os = x - ssSphC;
  float bs = dot( os, dir ), cs = dot( os, os ) - ssGeom.y * ssGeom.y;
  float ts = -bs + sqrt( max( bs * bs - cs, 0.0 ) );
  // (Along the axis the cylinder never ends: the element does, a few radii on.)
  return clamp( mix( tc, ts, ssHead ), 0.0, 6.0 * ssGeom.y );
}
void ssSetup( const in vec3 n ) {
  #ifdef SS_FROM_VERTEX
  ssGeom = vSsGeom;
  #else
  // The body is no lathe: locally a sphere as round as the surface here (curvature, as for the
  // wrap above), flattened towards a thin sheet where the mesh says it is one (frills).
  float curv = length( fwidth( n ) ) / max( length( fwidth( vViewPosition ) ), 1e-5 );
  float R = clamp( 1.0 / max( curv, 1e-3 ), 0.03, 0.6 );
  R = mix( R, 0.02, smoothstep( 0.3, 0.9, vThin ) );
  ssGeom = vec2( R );
  #endif
  ssA = normalize( vAxis );
  ssP = -vViewPosition;
  vec3 v = normalize( vViewPosition );
  vec3 nPerp = n - ssA * dot( n, ssA );
  nPerp = dot( nPerp, nPerp ) > 1e-6 ? normalize( nPerp ) : n;
  ssCylC = ssP - nPerp * ssGeom.x;
  ssSphC = ssP - n * ssGeom.y;
  ssHead = max( smoothstep( 0.3, 0.7, dot( n, ssA ) ), SS_SPHERE );
  ssW = refract( -v, n, 1.0 / 1.4 );
  if ( dot( ssW, ssW ) < 0.5 ) ssW = -n;
  ssD = ssExit( ssP, ssW );
  // Mean free path per channel: the scatter colour says how far each channel travels (the
  // "subsurface radius" colour of film renderers), not what the surface reflects. Lit faces stay
  // the surface colour; light that went round or through the element comes out in that colour.
  vec3 hue = sssBody / max( 1e-3, max( sssBody.r, max( sssBody.g, sssBody.b ) ) );
  ssReach = max( pow( max( hue, vec3( 1e-3 ) ), vec3( uSsSpread ) ), vec3( 0.04 ) );
  ssSigmaT = 1.0 / max( uSsMfp * ssReach, vec3( 1e-4 ) );
  // Single-scattering albedo such that the profile's albedo A(α) is the colour asked for: the
  // inverse of Burley's fit, √(1 − α) = (1 − C) / (1 + 1.554 C). (The mapping of Kulla & Conty
  // gave a different A than the table's and washed saturated colours out: jade came out grey.)
  vec3 C = clamp( mix( ssAlbedo, sssBody, uSsBody ), 0.004, 0.999 );
  vec3 at = ( 1.0 - C ) / ( 1.0 + 1.554 * C );
  vec3 alpha = 1.0 - at * at;
  ssSigmaS = alpha * ssSigmaT;
  ssMean = dot( ssSigmaT, vec3( 1.0 / 3.0 ) );
  float radius = mix( ssGeom.x, ssGeom.y, ssHead );
  vec3 rho = clamp( radius / max( uSsMfp * ssReach, vec3( 1e-4 ) ), ${RHO_MIN.toFixed(3)}, ${RHO_MAX.toFixed(3)} );
  ssRow = log( rho / ${RHO_MIN.toFixed(3)} ) / log( ${(RHO_MAX / RHO_MIN).toFixed(3)} );
  ssAlphaT = at;
  // Albedo of the multiple scattering on a broad face (the table's last row, light at the normal).
  float uN = ${((64 - 0.5) / 64).toFixed(5)};
  ssAlbedoMs = vec3( ssMultiChannel( uN, 1.0, at.r ), ssMultiChannel( uN, 1.0, at.g ), ssMultiChannel( uN, 1.0, at.b ) );
  // Without its single-scattering share the multiple scattering returns only 52 % (C = 0.3) to
  // 79 % (C = 0.9) of the colour asked for. The single term below gives that share back only
  // where the line of sight runs through an element of known shape (the anemone's fingers);
  // elsewhere — the body, a heap of tubes seen end on, flat discs — everything came out a dull
  // grey. There the multiple scattering is brought back to the painted colour (MS_KEEP).
  ssKeep = mix( vec3( 1.0 ), C / max( ssAlbedoMs, vec3( 0.01 ) ), uSsKeep * MS_KEEP );
}
// One channel of the table: row, then the eight albedos interpolated (piecewise linear in √(1 − α)).
float ssMultiChannel( float u, float row, float at ) {
  float v = row * ${((SS_ROWS - 1) / SS_ROWS).toFixed(5)} + ${(0.5 / SS_ROWS).toFixed(5)};
  vec4 k0 = texture2D( uSsLut, vec2( u, v * 0.5 ) );
  vec4 k1 = texture2D( uSsLut, vec2( u, 0.5 + v * 0.5 ) );
  float k[ 8 ] = float[ 8 ]( k0.x, k0.y, k0.z, k0.w, k1.x, k1.y, k1.z, k1.w );
  const float T[ 8 ] = float[ 8 ]( ${SS_ALPHA_T.map((t) => t.toFixed(3)).join(', ')} );
  if ( at >= T[ 0 ] ) return k[ 0 ];
  for ( int i = 1; i < 8; i++ ) {
    if ( at >= T[ i ] ) return mix( k[ i ], k[ i - 1 ], ( at - T[ i ] ) / ( T[ i - 1 ] - T[ i ] ) );
  }
  return k[ 7 ];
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
  return mix( ssCylC + Lp * ssGeom.x, ssSphC + L * ssGeom.y, ssHead );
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
#endif

vec3 sssDirect( const in IncidentLight dl, const in vec3 unshadowed, const in vec3 crossed, const in vec3 n ) {
  float ndl = dot( n, dl.direction );
  // Multiple scattering, pre-integrated round the element (in place of Lambert, see
  // injectScattering). On the lit face the soft shadow of the keys says what arrives; the face
  // turned away is in the element's own shadow, and what reaches it went in at the lit pole: the
  // light there is what counts.
  vec3 shadowed = dl.color / max( unshadowed, vec3( 1e-5 ) );
  vec3 arrives = unshadowed * mix( vec3( ssPoleVis ), shadowed, smoothstep( 0.0, 0.35, ndl ) );
  vec3 light = arrives * sssMulti( ndl ) * ssKeep * RECIPROCAL_PI;
  #ifdef SSS_CROSSED
  // Light that crossed a wall of the body (the elements' own walls are in the term above): what
  // fell on the far side, at about the angle this face turns from the light, gets through by
  // exp(−σ_eff d) and leaves diffusely. Only where the filtered shadow says the light did not
  // arrive directly: on a lit slope the thickness is the shadow map's own error.
  #ifdef SSS_BULK
  vec3 across = crossed;
  #else
  vec3 across = crossed * ( 1.0 - saturate( dot( dl.color, vec3( 1.0 ) ) / max( dot( unshadowed, vec3( 1.0 ) ), 1e-5 ) ) );
  #endif
  light += across * unshadowed * max( -ndl, 0.3 ) * sssCrossTint * RECIPROCAL_PI;
  #endif
  return light;
}
`;

function injectScattering(chunk: string): string {
  const spotShadow = /(directLight\.color \*= \( directLight\.visible && receiveShadow \) \? getShadow\( spotShadowMap\[ i \][^;]+;)/;
  if (!spotShadow.test(chunk)) console.warn('flesh: spot shadow lookup not found, no light through the material');
  // Single scattering (SSS_SINGLE): the back light has no shadow map, the baked sky visibility
  // stands in for what hides it; the keys read their own maps (sssSingleVis).
  const singleDir = '\n\t\t#ifdef SSS_SINGLE\n\t\tssPoleVis = sqrt( vVis );\n\t\tsssSingleSum += sssSingle( directLight.direction ) * directLight.color * sqrt( vVis );\n\t\t#endif';
  const singleSpot = '\n\t\t#ifdef SSS_SINGLE\n\t\t{\n\t\t\t#ifdef BOX_ONCE\n\t\t\t#if UNROLLED_LOOP_INDEX == 0\n\t\t\t#if NUM_SPOT_LIGHTS == 4\n\t\t\tssBoxL = normalize( 0.25 * ( spotLights[ 0 ].position + spotLights[ 1 ].position + spotLights[ 2 ].position + spotLights[ 3 ].position ) - geometryPosition );\n\t\t\t#else\n\t\t\tssBoxL = directLight.direction;\n\t\t\t#endif\n\t\t\tssSingleShared = sssSingle( ssBoxL );\n\t\t\t#endif\n\t\t\tvec3 ssLight = ssSingleShared * sssUnshadowed;\n\t\t\t#else\n\t\t\tvec3 ssLight = sssSingle( directLight.direction ) * sssUnshadowed;\n\t\t\t#endif\n\t\t\t#if defined( SSS_DEPTH_MAPS ) && NUM_SPOT_LIGHT_COORDS > 0\n\t\t\tif ( receiveShadow ) {\n\t\t\t\t#ifdef BOX_ONCE\n\t\t\t\t#if UNROLLED_LOOP_INDEX == 0\n\t\t\t\tssPoleShared = sssPoleBox( ssPole( ssBoxL ) );\n\t\t\t\t#endif\n\t\t\t\tssPoleVis = ssPoleShared;\n\t\t\t\t#else\n\t\t\t\tssPoleVis = sssSingleVis( uSssDepth[ i ], spotLightMatrix[ i ], ssPole( directLight.direction ), float( UNROLLED_LOOP_INDEX ) * 0.618 + 0.31 );\n\t\t\t\t#endif\n\t\t\t\tssLight *= ssPoleVis;\n\t\t\t}\n\t\t\t#endif\n\t\t\tsssSingleSum += ssLight;\n\t\t}\n\t\t#endif';
  return 'vec3 sssUnshadowed = vec3( 0.0 );\nvec3 ssLambertless = vec3( 0.0 );\nvec3 sssCrossedLight = vec3( 0.0 );\nvec3 sssSingleSum = vec3( 0.0 );\nsssSetup( material.diffuseColor, normal );\n' + chunk
    .replace(/(get\w+LightInfo\( [^;]+\);)/g, (m) => `${m}\n\t\tsssUnshadowed = directLight.color;\n\t\tsssCrossedLight = vec3( 0.0 );\n\t\tssPoleVis = 1.0;${m.includes('getDirectionalLightInfo') ? singleDir : ''}`)
    .replace(spotShadow, (m) => `#ifdef SSS_DEPTH_MAPS\n\t\t${m.replace('getShadow( spotShadowMap[ i ], ', 'sssSoftShadow( spotShadowMap[ i ], uSssDepth[ i ], ').replace('vSpotLightCoord[ i ] )', 'vSpotLightCoord[ i ], float( UNROLLED_LOOP_INDEX ) * 0.618 )')}\n\t\t#else\n\t\t${m}\n\t\t#endif${singleSpot}\n\t\t#if defined( SSS_CROSSED ) && defined( SHADOWMAP_TYPE_PCF ) && NUM_SPOT_LIGHT_SHADOWS > 0\n\t\t// (Only under a shadow: sssDirect gives a lit face its share without the map.)\n\t\t#ifndef SSS_BULK\n\t\tif ( receiveShadow && dot( directLight.color, vec3( 1.0 ) ) < 0.998 * dot( sssUnshadowed, vec3( 1.0 ) ) )\n\t\t#endif\n\t\tsssCrossedLight = sssCrossed( uSssDepth[ i ], vSpotLightCoord[ i ] );\n\t\t#endif`)
    .replace(
    /RE_Direct\( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight \);/g,
    (m) => `directLight.color *= cavityLight( directLight.direction, geometryNormal );\n\t\tssLambertless = reflectedLight.directDiffuse;\n\t\t${m}\n\t\t// (Multiple scattering takes the place of the Lambert diffuse: sssDirect.)\n\t\treflectedLight.directDiffuse = ssLambertless + sssDirect( directLight, sssUnshadowed, sssCrossedLight, geometryNormal );`,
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
  /** The whole element is read as a sphere of radius `singleHead` widths (beads, discs, thin sheets). */
  singleSphere?: boolean;
  /** Bring the multiple scattering back to the painted colour (1, the default) or leave it to the single term to make up (0: the anemone's fingers). */
  msKeep?: number;
  /** Upper bound of the cylinder's radius, widths: thin-walled elements (bore of a straw, bell). */
  singleMax?: number;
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
  // (The physical model is every material's since 2026-12-07; `single` is the strength of its single-scattering part.)
  const single = opts.single ?? 1, singleHead = opts.singleHead ?? 0.5, singleSphere = opts.singleSphere ? 1 : 0, singleMax = opts.singleMax ?? 10, msKeep = opts.msKeep ?? 1;
  const cavity = opts.cavity ?? 0, deepInside = opts.deepInside ?? 0, deepTip = opts.deepTip ?? 0, lip = opts.lip ?? 0, heap = opts.heap ?? 0;
  const key = `${opts.instanced ? 'i' : 'm'}-${waveOpts.sway}-${waveOpts.height}-${occ}-${g0}-${g1}-${glow}-${cavity}-${deepInside}-${deepTip}-${lip}-${heap}-${opts.inner ?? 0}-${waveOpts.organic}-${mottle}-${speck}-${opts.iridescence ?? 0}-${opts.flap ?? 0}-${single}-${singleHead}-${singleSphere}-${singleMax}-${msKeep}`;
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
  if (!sss.uSsLut.value) sss.uSsLut.value = multiScatterLut();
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
      : 'attribute float aOcc;\nattribute float aCoat;';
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
vVis *= ribbonOpen( coatRoot );${`
// Radius of the cross-section here and of the round head, world units (single scattering).
{
  float ssScale = sqrt( coatScale2.x ) * coatSwell * length( ( modelViewMatrix * vec4( normalize( coatM[ 0 ] ), 0.0 ) ).xyz );
  vSsGeom = vec2( min( length( position.xz ), ${singleMax.toFixed(3)} ), ${singleHead.toFixed(3)} ) * ssScale;
}`}`
      : 'vMot = position * ( 46.0 / uSize );\nvThin = aThin;\n// (aOcc: the sky a revolved part does not see, deep in a throat: builder.ts.)\n// (aCoat: the sky hidden by the coat standing on the body, bake.ts bakeSurface.)\nvVis = ribbonOpen( position ) * ( 1.0 - aOcc ) * ( 1.0 - aCoat );\nvBounce = vec3( 0.0 );\nvDeep = vec3( 0.0 );\n// (vCav.x on the body: the occlusion of a throat alone, for the bounces there.)\nvCav = vec3( aOcc, 0.0, 0.0 );\nvAxis = vec3( 0.0, 1.0, 0.0 );';
    // vCav: x = depth inside the cavity (inner radii, 0 outside), y = lip, z = root → tip.
    const varyings = 'varying float vThin;\nvarying float vVis;\nvarying vec3 vBounce;\nvarying vec3 vDeep;\nvarying vec3 vCav;\nvarying vec3 vAxis;\nvarying vec3 vMot;';

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${varyings}\n${vertexDecl}${instanced ? '\nvarying vec2 vSsGeom;' : ''}`)
      .replace('#include <color_vertex>', `#include <color_vertex>\n${vertexColor}`);

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
${varyings}
uniform float uBounce, uMottle, uSpeck, uCavityBounce, uSsKeep, uSssThrough;
${instanced ? '' : '#define SSS_CROSSED\n#define SSS_BULK'}
#define SSS_SINGLE
${instanced ? '#define SS_FROM_VERTEX' : ''}
const float SS_SPHERE = ${singleSphere.toFixed(1)};
const float MS_KEEP = ${msKeep.toFixed(1)};
uniform float uSs, uSsMfp, uSsG, uSsBody, uSsSpread;
uniform sampler2D uSsLut;
const float SINGLE = ${single.toFixed(3)};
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
      .replace('#include <shadowmap_pars_fragment>', `#include <shadowmap_pars_fragment>\n${softShadow()}`)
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
// (Direct light is the shadow maps' and the contact shadows' business: dimming it by the baked
// sky visibility as well, uDirectOcc, was taken out with the other hand-made terms.)
reflectedLight.indirectDiffuse += vBounce * material.diffuseColor * uBounce;${instanced ? '' : `
// Inside a throat the wall faces itself: light that enters bounces from wall to wall, each bounce
// filtered by the flesh's colour. In an enclosure that sees itself over a share o of its view,
// E = E0 + ρ o E, so E = E0 / (1 − ρ o) per channel (the closed sum of every bounce): a pink
// cavity glows red-orange towards its back (the trunk's throat in the film). ρ is the
// multiple-scattering albedo with the physical model. (o: the sky the wall does not see, aOcc.)
{
  float o = vCav.x * uCavityBounce;
  vec3 rho = min( ssAlbedoMs * ssKeep, vec3( 0.97 ) );
  vec3 gain = 1.0 / max( 1.0 - rho * o, vec3( 0.05 ) );
  reflectedLight.directDiffuse *= gain;
  reflectedLight.indirectDiffuse *= gain;
}`}
// Single scattering along the line of sight (its colour is the material's own extinction).
reflectedLight.directDiffuse += sssSingleSum * uSs * SINGLE;`,
      )
      // A sub-pixel glint can be hundreds of times brighter than its neighbours; averaged with
      // them by the multisample resolve it still saturates the pixel, and it comes and goes as
      // things move (blinking bright dots). Bound every sample before the resolve.
      .replace(
        '#include <opaque_fragment>',
        `outgoingLight = clamp( outgoingLight, vec3( 0.0 ), vec3( 2.2 ) );
#include <opaque_fragment>
// Share of the light here that came from the studio round about rather than from the lamps
// (alpha of the scene colour): the screen-space occlusion (post/gi.ts) only dims that share.
// Ambient occlusion is a visibility of the ambient light; on the light of the key it darkened
// lit crowns that the key's own shadows already accounted for.
{
  vec3 ambient = reflectedLight.indirectDiffuse + reflectedLight.indirectSpecular;
  float total = dot( outgoingLight, vec3( 0.333 ) );
  gl_FragColor.a = total > 1e-4 ? clamp( dot( ambient, vec3( 0.333 ) ) / total, 0.0, 1.0 ) : 1.0;
}`,
      );
    // (Diagnostic: stub the shadow terms out, s = soft shadow, p = pole, c = crossed.)
    const stub = shadowQuality.stub;
    if (stub.includes('s')) shader.fragmentShader = shader.fragmentShader.replace(/(float sssSoftShadow\([^)]*\) \{)/, '$1 return 1.0;');
    if (stub.includes('p')) shader.fragmentShader = shader.fragmentShader.replace(/(float sssSingleVis\([^)]*\) \{)/, '$1 return 1.0;');
    if (stub.includes('c')) shader.fragmentShader = shader.fragmentShader.replace(/(vec3 sssCrossed\([^)]*\) \{)/, '$1 return vec3( 0.0 );');
  };
  // (Read at each compile: after changing shadowQuality, set needsUpdate on the materials.)
  color.customProgramCacheKey = () => `flesh-${key}-${shadowQuality.search}.${shadowQuality.taps}.${shadowQuality.pole}.${shadowQuality.boxOnce ? 1 : 0}.${shadowQuality.stub}`;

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
