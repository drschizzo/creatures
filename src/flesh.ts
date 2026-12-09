import * as THREE from 'three';
import { injectWaves, type WaveOptions } from './waves';
import { multiScatterLut, RHO_MAX, RHO_MIN, SS_ALPHA_T, SS_ROWS } from './ssProfile';
import { SHADOW, shadowGlsl, shadowUniforms } from './shadows';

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
  /** Light that crossed a wall of the body, from the key's depth layers (shadows.ts): strength, 1 = diffuse transmission with the diffusion's own extinction. */
  uSssThrough: { value: 1 },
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
  /** Diagnostic: draw one shadow term alone (1 key, 2 key at the lit pole, 3 back light, 4 back light at the pole, 5 light crossed; tools/shadowshots.js). */
  uDebug: { value: 0 },
};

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

// (Set once per fragment for the soft box, injectScattering: share of the box seen, light that
// crossed a wall, share seen from the element's lit pole; single scattering towards its centre.)
float shKeyVis = 1.0, shKeyPole = 1.0;
uniform float uDebug;
vec4 shDbg = vec4( 0.0 );
vec3 shKeyCross = vec3( 0.0 ), ssSingleShared = vec3( 0.0 ), ssBoxL = vec3( 0.0, 1.0, 0.0 );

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
  // The body is no lathe: locally a sphere as round as the surface here (aRad, creature/index.ts:
  // the radius of curvature at each vertex), flattened towards a thin sheet where the mesh says
  // it is one (frills).
  float R = clamp( vRad, 0.03, 0.6 );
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
  // Unrolled: no array constructor (some mobile drivers reject float[8](…) with "no default
  // precision defined for variable 'float[8]'" and the whole material fails to compile).
  if ( at >= ${SS_ALPHA_T[0].toFixed(3)} ) return k0.x;
${SS_ALPHA_T.slice(1).map((t, j) => {
    const K = ['k0.x', 'k0.y', 'k0.z', 'k0.w', 'k1.x', 'k1.y', 'k1.z', 'k1.w'];
    const tp = SS_ALPHA_T[j];
    return `  if ( at >= ${t.toFixed(3)} ) return mix( ${K[j + 1]}, ${K[j]}, ( at - ${t.toFixed(3)} ) / ${(+tp.toFixed(3) - +t.toFixed(3)).toFixed(3)} );`;
  }).join('\n')}
  return k1.w;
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
// Least half-width of a shadow read at the lit pole: the light that went in there has spread
// inside the element by the time it comes out, over about half its radius.
// (Floor 0.03 until 2026-12-08 late: on a ribbed or beaded wall the pole's shadow picked out every
// rib and bead and read as dirt or a checkerboard. Light that went in that far has spread over a
// few centimetres of flesh: its shadow cannot be sharper than that.)
float ssPoleBlur() { return clamp( 0.5 * mix( ssGeom.x, ssGeom.y, ssHead ), 0.06, 0.12 ); }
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
  // Light that crossed a wall of the body (shadows.ts, shKCross): what fell on its far side gets
  // through by exp(−σ_eff · the wall's thickness) and leaves diffusely. Only where the soft
  // shadow says the key did not arrive directly.
  float lit = saturate( dot( dl.color, vec3( 1.0 ) ) / max( dot( unshadowed, vec3( 1.0 ) ), 1e-5 ) );
  light += crossed * ( 1.0 - lit ) * unshadowed * max( abs( ndl ), 0.3 ) * sssCrossTint * RECIPROCAL_PI;
  #endif
  return light;
}
`;

function injectScattering(chunk: string): string {
  if (!/getSpotLightInfo\( [^;]+\);/.test(chunk)) console.warn('flesh: spot light loop not found, no shadow of the key');
  // The key (the four spot lights that sample the soft box): the share of the box seen from the
  // fragment, the light that crossed a wall to get there and the share seen from the element's
  // lit pole are worked out once, for the box as a whole, and serve its four samples.
  const spot = `
		#if UNROLLED_LOOP_INDEX == 0
		#if NUM_SPOT_LIGHTS == 4
		ssBoxL = normalize( 0.25 * ( spotLights[ 0 ].position + spotLights[ 1 ].position + spotLights[ 2 ].position + spotLights[ 3 ].position ) - geometryPosition );
		#else
		ssBoxL = directLight.direction;
		#endif
		ssSingleShared = sssSingle( ssBoxL );
		if ( receiveShadow ) {
			shKeyVis = mix( 1.0, shKVis( shWorld( geometryPosition ), shWorldDir( geometryNormal ), 0.0015, 0.0, ${SHADOW.search}, ${SHADOW.tapsMin}, ${SHADOW.tapsMax}, 0.0 ), uShKPar.z );
			#ifdef SSS_CROSSED
			shKeyCross = shKCross( ssSigmaT * 1.732 * ssAlphaT );
			#endif
			shKeyPole = mix( 1.0, shKVis( shWorld( ssPole( ssBoxL ) ), shWorldDir( ssBoxL ), 0.03, ssPoleBlur(), ${SHADOW.poleSearch}, ${SHADOW.poleTaps}, ${SHADOW.poleTaps}, 0.31 ), step( 0.001, uShKPar.z ) );
		}
		#endif
		directLight.color *= shKeyVis;
		shDbg.x = shKeyVis; shDbg.y = shKeyPole;
		sssCrossedLight = shKeyCross;
		ssPoleVis = shKeyPole;
		sssSingleSum += ssSingleShared * sssUnshadowed * ssPoleVis;`;
  // The back light: its own shadow, and at the lit pole for the light that glows through — there,
  // what stands nearer than SHADOW.backReach in front of the pole does not hide it: the light
  // that far inside the flesh has gone round it (a bead on the bell glows with the bell).
  const dir = `
		#if UNROLLED_LOOP_INDEX == 0
		if ( receiveShadow ) {
			shDbg.z = mix( 1.0, shBVis( shWorld( geometryPosition ), shWorldDir( geometryNormal ), 0.003, 0.0, ${SHADOW.poleSearch}, ${SHADOW.poleTaps}, ${SHADOW.poleTaps + 8}, 0.53 ), uShBPar.z );
			directLight.color *= shDbg.z;
			ssPoleVis = mix( 1.0, shBVis( shWorld( ssPole( directLight.direction ) ), shWorldDir( directLight.direction ), ${SHADOW.backReach.toFixed(3)}, ssPoleBlur(), ${SHADOW.poleSearch}, ${SHADOW.poleTaps}, ${SHADOW.poleTaps}, 0.77 ), step( 0.001, uShBPar.z ) );
		}
		#endif
		shDbg.w = ssPoleVis;
		sssSingleSum += sssSingle( directLight.direction ) * sssUnshadowed * ssPoleVis;`;
  return 'vec3 sssUnshadowed = vec3( 0.0 );\nvec3 ssLambertless = vec3( 0.0 );\nvec3 sssCrossedLight = vec3( 0.0 );\nvec3 sssSingleSum = vec3( 0.0 );\nsssSetup( material.diffuseColor, normal );\n' + chunk
    .replace(/(get\w+LightInfo\( [^;]+\);)/g, (m) => `${m}\n\t\tsssUnshadowed = directLight.color;\n\t\tsssCrossedLight = vec3( 0.0 );\n\t\tssPoleVis = 1.0;${m.includes('getDirectionalLightInfo') ? dir : m.includes('getSpotLightInfo') ? spot : ''}`)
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
  /** View-space normals with the same deformation, for the AO / depth-of-field G-buffer. */
  normal: THREE.MeshNormalMaterial;
  /** Depth only, same deformation: laid down before the colour so hidden fragments are not shaded. */
  prepass: THREE.MeshDepthMaterial;
  /** Depth of the faces turned to a lamp and of those turned away, for its shadow layers (shadows.ts). */
  shadow: { front: THREE.Material; back: THREE.Material };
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
    Object.assign(shader.uniforms, sss, shadowUniforms);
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
      : 'attribute float aOcc;\nattribute float aCoat;\nattribute float aRad;\nvarying float vRad;';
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
      : 'vMot = position * ( 46.0 / uSize );\nvRad = aRad * length( modelMatrix[ 0 ].xyz );\nvThin = aThin;\n// (aOcc: the sky a revolved part does not see, deep in a throat: builder.ts.)\n// (aCoat: the sky hidden by the coat standing on the body, bake.ts bakeSurface.)\nvVis = ribbonOpen( position ) * ( 1.0 - aOcc ) * ( 1.0 - aCoat );\nvBounce = vec3( 0.0 );\nvDeep = vec3( 0.0 );\n// (vCav.x on the body: the occlusion of a throat alone, for the bounces there.)\nvCav = vec3( aOcc, 0.0, 0.0 );\nvAxis = vec3( 0.0, 1.0, 0.0 );';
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
${instanced ? '' : '#define SSS_CROSSED\nvarying float vRad;'}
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
      .replace('#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>\n${shadowGlsl()}\n${SSS_FUNCTION}`)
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
  if ( uDebug > 0.5 ) gl_FragColor = vec4( vec3( uDebug < 1.5 ? shDbg.x : uDebug < 2.5 ? shDbg.y : uDebug < 3.5 ? shDbg.z : uDebug < 4.5 ? shDbg.w : dot( shKeyCross, vec3( 0.333 ) ) ) * 0.8, 0.0 );
}`,
      );
  };
  // (The shadow lookups are compiled in: after changing SHADOW, set needsUpdate on the materials.)
  color.customProgramCacheKey = () => `flesh-${key}-${JSON.stringify(SHADOW)}`;

  // Depth alone, same deformation: the pass that lays the depth down before the colour, and the
  // lamps' front layer (shadows.ts). The back layer is the same with the faces turned away.
  const prepass = new THREE.MeshDepthMaterial({ side, colorWrite: false });
  prepass.onBeforeCompile = (shader) => injectWaves(shader, waveOpts);
  prepass.customProgramCacheKey = () => `flesh-prepass-${key}`;
  const away = new THREE.MeshDepthMaterial({ side: side === THREE.FrontSide ? THREE.BackSide : side, colorWrite: false });
  away.onBeforeCompile = (shader) => injectWaves(shader, waveOpts);
  away.customProgramCacheKey = () => `flesh-away-${key}`;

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

  return { color, normal, prepass, shadow: { front: prepass, back: away } };
}
