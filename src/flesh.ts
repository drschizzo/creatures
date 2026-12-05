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
  uSssDistortion: { value: 0.35 },
  uSssPower: { value: 2.2 },
  uSssScale: { value: 0.7 },
  uSssAmbient: { value: 0.37 },
  uSssWrap: { value: 0.6 },
  uSssTint: { value: new THREE.Color(1.0, 0.72, 0.62) },
  /** Strength of the baked one-bounce light (bake.ts). */
  uBounce: { value: 1.4 },
  /** How much the baked sky visibility also dims direct light (shadow maps miss the finest crevices). */
  uDirectOcc: { value: 0.45 },
  /** Light through the material, from the shadow maps: extinction per world unit and strength. */
  uSssDensity: { value: 14 },
  uSssThrough: { value: 2.51 },
  /** Scattering distance (world units): parts whose radius of curvature is below it are lit all the way round. */
  uSssRadius: { value: 0.17 },
  /** How much dim regions take the deep colour of light that travelled far inside the material. */
  uSssDeep: { value: 1.3 },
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
  uWaveAmp: { value: 0.53 },
  uWaveSpeed: { value: 2.11 },
  uSway: { value: 1 },
  uRipple: { value: 1 },
  uSize: { value: 6 },
  uReach: { value: 4 },
  uAnchor: { value: new THREE.Vector3() },
};

const WAVE_PARS = /* glsl */ `
uniform float uTime, uWaveAmp, uWaveSpeed, uSway, uRipple, uSize, uReach;
uniform vec3 uAnchor;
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

vec3 waveDisp( vec3 p ) {
  return waveField( p ) * waveFlex( p );
}

// Rotation taking unit vector a onto unit vector b (Rodrigues), applied to v.
vec3 coatRotate( vec3 v, vec3 a, vec3 b ) {
  vec3 k = cross( a, b );
  float s = length( k );
  float c = dot( a, b );
  if ( s < 1e-6 ) return v;
  k /= s;
  return v * c + cross( k, v ) * s + k * dot( k, v ) * ( 1.0 - c );
}
`;

function waveDeform(opts: { sway: number; ripple: boolean; height: number }): string {
  return /* glsl */ `
#ifdef USE_INSTANCING
  {
    vec3 root = instanceMatrix[ 3 ].xyz;
    mat3 M = mat3( instanceMatrix );
    ${coatAxes(opts.height)}
    // Static curl, sideways along the instance's own X axis.
    vec3 local = M * transformed + normalize( M[ 0 ] ) * iBend * aGrad * aGrad * coatLen;
    // The element turns rigidly about its root so its tip lands where the physics put it
    // (iOffset, see physics.ts): the drawn shape is exactly the capsule that was collided.
    local = coatRotate( local, coatA, coatB );
    transformed = inverse( M ) * ( local + waveDisp( root ) );
  }
#else
  {
    vec3 delta = waveDisp( transformed );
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

/** Normals follow the same rigid rotation. */
function normalDeform(height: number): string {
  return /* glsl */ `
#ifdef USE_INSTANCING
  {
    mat3 M = mat3( instanceMatrix );
    ${coatAxes(height)}
    vec3 sc = vec3( dot( M[ 0 ], M[ 0 ] ), dot( M[ 1 ], M[ 1 ] ), dot( M[ 2 ], M[ 2 ] ) );
    vec3 w = coatRotate( M * ( objectNormal / sc ), coatA, coatB );
    objectNormal = sc * ( inverse( M ) * w );
  }
#endif
`;
}

function injectWaves(shader: THREE.WebGLProgramParametersWithUniforms, opts: { sway: number; ripple: boolean; height: number }) {
  Object.assign(shader.uniforms, waves);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${WAVE_PARS}`)
    .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${normalDeform(opts.height)}`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>\n${waveDeform(opts)}`);
}

const SSS_FUNCTION = /* glsl */ `
// Light that travelled under the surface comes out deeper and more saturated: each channel is
// absorbed in proportion to how little the material reflects it (albedo^k).
vec3 sssColor( const in vec3 albedo, float depth ) {
  return pow( max( albedo, vec3( 1e-3 ) ), vec3( 1.0 + depth ) ) * mix( vec3( 1.0 ), uSssTint, 0.35 );
}

// Light that crossed the material (translucent shadow maps, after Dachsbacher & Stamminger and
// the transmittance of Jimenez et al.). The shadow map knows where the light entered; how deep
// behind that this fragment lies is the thickness the light had to cross. The maps are comparison
// samplers, so the thickness is bracketed by asking "would I be lit if I were δ closer to the
// light?" for growing δ; each step that turns lit lets through exp(−density·δ), red further
// than green, green further than blue, as in milky silicone.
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
    crossed += max( lit - prev, 0.0 ) * exp( -0.5 * ( delta + last ) * uSssDensity / vec3( 1.0, 0.8, 0.66 ) );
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
  vec3 profile = sssColor( albedo, 0.6 ) / max( 1e-3, max( albedo.r, max( albedo.g, albedo.b ) ) );
  // How far it wraps depends on the size of the part against the scattering distance
  // (pre-integrated scattering, Penner): a thin stem is filled with light, a broad cushion
  // keeps a terminator. Curvature = change of normal per unit of surface.
  float curvature = length( fwidth( n ) ) / max( length( fwidth( vViewPosition ) ), 1e-5 );
  float filled = saturate( curvature * uSssRadius * sqrt( GLOW ) );
  vec3 w = uSssWrap * mix( 0.45, 1.25, filled ) * ( 0.35 + 0.65 * profile );
  vec3 wrapped = saturate( ( vec3( ndl ) + w ) / ( 1.0 + w ) );
  wrapped *= wrapped;
  vec3 terminator = max( wrapped - vec3( saturate( ndl ) ), 0.0 ) * albedo;
  // The edge of the cast shadow is softened the same way: a little light leaks past it.
  vec3 shadowLeak = ( unshadowed - dl.color ) * saturate( ndl ) * 0.18 * vThin;
  // 2. Transmission through thin parts (lips, rims, bells, thin stalks) towards the viewer.
  vec3 h = normalize( dl.direction + n * uSssDistortion );
  float through = pow( saturate( dot( v, -h ) ), uSssPower ) * uSssScale * vThin * sqrt( GLOW );
  vec3 throughLight = mix( dl.color, unshadowed, vThin * 0.85 );
  // 3. Glassy beads act as little lenses: the light that enters on the lit side is gathered into
  //    a bright crescent on the far side, inside the bead.
  float lens = BUBBLE * pow( saturate( 0.25 - ndl ), 2.0 ) * ( 0.35 + 0.65 * saturate( dot( n, v ) ) );
  // 4. What crossed the material arrives on the far side and in the element's own shadow: it
  //    leaves diffusely, coloured by the depth it travelled.
  vec3 glowThrough = crossed * unshadowed * sssColor( albedo, 0.7 ) * ( 0.35 + 0.65 * saturate( 0.4 - ndl ) ) * uSssThrough * min( GLOW, 2.5 ) * 0.5;
  return terminator * dl.color + shadowLeak * sssColor( albedo, 0.5 ) + through * sssColor( albedo, 1.2 ) * throughLight + lens * unshadowed * albedo * 0.55 + glowThrough;
}
`;

function injectScattering(chunk: string): string {
  const spotShadow = /(directLight\.color \*= \( directLight\.visible && receiveShadow \) \? getShadow\( spotShadowMap\[ i \][^;]+;)/;
  if (!spotShadow.test(chunk)) console.warn('flesh: spot shadow lookup not found, no light through the material');
  return 'vec3 sssUnshadowed = vec3( 0.0 );\nvec3 sssCrossedLight = vec3( 0.0 );\n' + chunk
    .replace(/(get\w+LightInfo\( [^;]+\);)/g, (m) => `${m}\n\t\tsssUnshadowed = directLight.color;\n\t\tsssCrossedLight = vec3( 0.0 );`)
    .replace(spotShadow, (m) => `${m}\n\t\t#ifdef SHADOWMAP_TYPE_PCF\n\t\tif ( receiveShadow ) sssCrossedLight = sssCrossed( spotShadowMap[ i ], vSpotLightCoord[ i ] );\n\t\t#endif`)
    .replace(
    /RE_Direct\( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight \);/g,
    (m) => `${m}\n\t\treflectedLight.directDiffuse += sssDirect( directLight, sssUnshadowed, sssCrossedLight, geometryNormal, geometryViewDir, material.diffuseColor );`,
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
  /** Glassy bead shading: see-through core, bright rim, light gathered on the far side. */
  bubble?: boolean;
}

export interface FleshSet {
  color: THREE.MeshPhysicalMaterial;
  /** Shadow-map depth with the same deformation. */
  depth: THREE.MeshDepthMaterial;
  /** View-space normals with the same deformation, for the AO / depth-of-field G-buffer. */
  normal: THREE.MeshNormalMaterial;
}

export function makeFlesh(opts: FleshOptions): FleshSet {
  const side = opts.side ?? THREE.FrontSide;
  const waveOpts = { sway: opts.sway ?? 1, ripple: !!opts.ripple, height: opts.height ?? 1 };
  const occ = opts.baseOcclusion ?? 1;
  const [g0, g1] = opts.gradRange ?? [0, 1];
  const glow = opts.glow ?? 1;
  const key = `${opts.instanced ? 'i' : 'm'}-${waveOpts.sway}-${waveOpts.ripple}-${waveOpts.height}-${occ}-${g0}-${g1}-${glow}-${opts.bubble ? 'b' : ''}`;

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

    const vertexDecl = instanced ? 'attribute vec3 iTip;\nattribute float aShade;\nattribute vec3 iVisThin;\nattribute vec3 iBounce;' : '';
    const vertexColor = instanced
      ? `vColor.rgb = mix( iBase.rgb, iTip, smoothstep( ${g0.toFixed(3)}, ${g1.toFixed(3)}, aGrad ) );
vColor.rgb *= aShade * mix( ${occ.toFixed(3)}, 1.0, pow( smoothstep( 0.0, 0.75, aGrad ), 1.4 ) );
vThin = mix( 0.3, 1.0, aGrad ) * iVisThin.z * aShade;
float bakeT = smoothstep( 0.1, 0.9, aGrad );
vVis = mix( iVisThin.x, iVisThin.y, bakeT );
vBounce = iBounce;`
      : 'vThin = aThin;\nvVis = 1.0;\nvBounce = vec3( 0.0 );';

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying float vThin;\nvarying float vVis;\nvarying vec3 vBounce;\n${vertexDecl}`)
      .replace('#include <color_vertex>', `#include <color_vertex>\n${vertexColor}`);

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying float vThin;
varying float vVis;
varying vec3 vBounce;
uniform float uBounce, uDirectOcc;
uniform float uSssDistortion, uSssPower, uSssScale, uSssAmbient, uSssWrap, uSssDensity, uSssThrough, uSssRadius, uSssDeep;
uniform vec3 uSssTint;
const float GLOW = ${glow.toFixed(3)};
const float BUBBLE = ${opts.bubble ? '1.0' : '0.0'};`,
      )
      .replace('#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>\n${SSS_FUNCTION}`)
      .replace('#include <lights_fragment_begin>', injectScattering(THREE.ShaderChunk.lights_fragment_begin))
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
// Baked lighting: the studio's ambient light only reaches as far as the sky is visible, and what
// is hidden from the sky receives the colour of its neighbours instead (one bounce).
reflectedLight.indirectDiffuse *= vVis;
reflectedLight.indirectSpecular *= mix( 1.0, vVis, 0.85 );
// Glassy beads: looking straight in you see through to the dim heap below, while the rim, where
// the milky wall is seen edge-on, is the brightest part.
float bubbleRim = pow( 1.0 - saturate( dot( geometryNormal, geometryViewDir ) ), 1.6 );
reflectedLight.directDiffuse *= mix( 1.0, mix( 0.7, 1.3, bubbleRim ), BUBBLE );
reflectedLight.indirectDiffuse *= mix( 1.0, mix( 0.72, 1.35, bubbleRim ), BUBBLE );
float directVis = mix( 1.0, vVis, uDirectOcc );
reflectedLight.directDiffuse *= directVis;
reflectedLight.directSpecular *= directVis;
reflectedLight.indirectDiffuse += vBounce * material.diffuseColor * uBounce;
reflectedLight.indirectDiffuse += sssColor( material.diffuseColor, 0.8 ) * vThin * uSssAmbient * GLOW * sqrt( vVis );
// Where little light arrives, what does arrive has travelled far inside the material and has
// been filtered by it at every step: shadows of a milky solid are not grey, they are a deeper,
// more saturated version of its colour (the red-orange slots between pale straws). The
// brightest channel is left alone, the others sink.
{
  vec3 hue = material.diffuseColor / max( 1e-3, max( material.diffuseColor.r, max( material.diffuseColor.g, material.diffuseColor.b ) ) );
  float arriving = dot( reflectedLight.directDiffuse + reflectedLight.indirectDiffuse, vec3( 0.3333 ) ) / max( dot( material.diffuseColor, vec3( 0.3333 ) ), 0.03 );
  // Parts buried among their neighbours (baked sky visibility) are reached the same way.
  float buried = max( 1.0 - smoothstep( 0.0, 0.9, arriving ), 0.9 * ( 1.0 - vVis ) );
  vec3 deep = pow( max( hue, vec3( 1e-3 ) ), vec3( uSssDeep * buried ) );
  reflectedLight.directDiffuse *= deep;
  reflectedLight.indirectDiffuse *= deep;
}`,
      )
      // A sub-pixel glint can be hundreds of times brighter than its neighbours; averaged with
      // them by the multisample resolve it still saturates the pixel, and it comes and goes as
      // things move (blinking bright dots). Bound every sample before the resolve.
      .replace('#include <opaque_fragment>', 'outgoingLight = min( outgoingLight, vec3( 2.2 ) );\n#include <opaque_fragment>');
  };
  color.customProgramCacheKey = () => `flesh-${key}`;
  // Read by the path-traced reference (pathtrace.ts), which rebuilds the look from plain parts.
  color.userData.flesh = { gradRange: [g0, g1], occ, height: waveOpts.height, glow };

  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side });
  depth.onBeforeCompile = (shader) => injectWaves(shader, waveOpts);
  depth.customProgramCacheKey = () => `flesh-depth-${key}`;

  const normal = new THREE.MeshNormalMaterial({ side });
  normal.onBeforeCompile = (shader) => injectWaves(shader, waveOpts);
  normal.customProgramCacheKey = () => `flesh-normal-${key}`;

  return { color, depth, normal };
}
