import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';

/**
 * The shadows of the two lamps, drawn and read by our own code (three's shadow maps are off).
 *
 * Each lamp has one camera fitted to the creature and three depth layers:
 *  - `front`: the nearest faces turned to the lamp — where its light goes into the flesh;
 *  - `back`:  the nearest faces turned away — where it comes out of the first thing it met
 *             (full size: at half size, its texels showed as blotches in the light crossing a
 *             ribbed wall);
 *  - `mid`:   what the comparisons are made against, between the two: the front depth pushed
 *             back by half the thickness of what is there, and by no more than a few texels
 *             (dual depth layers, Weiskopf & Ertl 2003, after Woo's midpoint shadow maps). A
 *             lit face is in front of it by construction and the far side of the same sheet
 *             behind it, with no bias to tune: no acne on a tube seen at a grazing angle, no
 *             light creeping under what stands on the body, and a sheet two texels thick still
 *             shades its own back. Read with hardware comparisons (four texels blended a tap).
 *
 * The flesh shader (GLSL below) reads them once per fragment and per lamp:
 *  - soft shadow of an area light (PCSS): blockers are looked for in the front layer inside the
 *    cone that joins the fragment to the lamp's surface, their mean depth gives the width of
 *    the penumbra, and the comparisons are spread over it — against the fragment's tangent
 *    plane, not a constant depth, so that a wide penumbra on a slope does not shade itself;
 *  - the same at the lit pole of an element, for the light that goes round inside it;
 *  - the thickness of flesh crossed, front to back layer: what a wall lets through is bounded
 *    by how thick the wall really is, and what is behind it across a gap of air only gets a
 *    share of that (SHADOW.across).
 *
 * Before 2026-12-08 (evening) the soft box was four spot lights with a 1024² map each (three's
 * own, back faces only) and the back light one of 512² whose bias let everything but the body
 * through. A texel was 6 mm on the creature (13 mm for the back light), several pixels wide in
 * a close view; the four shadows stacked in bands; and the "light crossed" was worked out from
 * the gap of air behind the first back face, so that a sheet 5 cm behind another received a
 * third of the key through it (owner: "comme si la lumière passait à travers les feuilles").
 */
export const SHADOW = {
  /** Side of the key's map, texels (the back layer is half of it), and of the back light's. */
  keySize: 4096,
  backSize: 2048,
  /** Room left round the subject's resting bounding box for the waves and the coat's sway, world units. */
  margin: 0.3,
  /** Most the mid layer is pushed behind the front one, in texels of the map at that depth. */
  biasTexels: 5,
  // (Lookups, trunk, whole frame at 1823 × 1025: 14 / 12–36 / 8 / 14 / 6 → 28.5 ms, 10 / 10–24 / 6 / 10 / 4
  // → 24.9 ms, next to none → 17 ms. After a change, set needsUpdate on the materials.)
  /** Blocker search: radius (world units at the fragment) and lookups; widest penumbra (half-width, world units). */
  searchWorld: 0.22,
  search: 12,
  maxWorld: 0.3,
  /** Comparisons: fewest (sharp contact shadows) and most (the widest penumbrae). */
  tapsMin: 10,
  tapsMax: 28,
  /** At the lit pole of an element: lookups for the blockers and comparisons. */
  // (6 / 12 until 2026-12-08 late: on the trunk's ribbed throat the pole's shadow came out a
  // checkerboard once the subsurface blur had spread the dither.)
  poleSearch: 8,
  poleTaps: 20,
  /** Thickness lookups (body), and the radius they are spread over, world units. */
  // (4 over 0.02 with a back layer at half size until 2026-12-08 late: blotches and a checkerboard
  // in the throat when the key came from the side.)
  // (The light that crossed a wall has spread over about its thickness: averaged that wide.)
  crossTaps: 12,
  crossWorld: 0.08,
  /** Share of the light that crossed a sheet that lands on what stands behind it, across air. */
  across: 0.22,
  /** The back light is a large lamp far away: tangent of its angular radius. */
  backAngle: 0.3,
  /** Back light glowing through an element: occluders nearer than this to its lit pole are let through, world units. */
  backReach: 0.2,
};

type Layer = 'front' | 'back';
const AIM_C = new THREE.Vector3(), AIM_D = new THREE.Vector3(), AIM_P = new THREE.Vector3(), AIM_M = new THREE.Matrix4();

function depthTarget(size: number, compare: boolean) {
  const depthTexture = new THREE.DepthTexture(size, size, THREE.UnsignedIntType);
  depthTexture.format = THREE.DepthFormat;
  depthTexture.minFilter = depthTexture.magFilter = compare ? THREE.LinearFilter : THREE.NearestFilter;
  if (compare) depthTexture.compareFunction = THREE.LessEqualCompare;
  // (Nothing is written to the colour: one byte per texel is the least a target can have.)
  return new THREE.WebGLRenderTarget(size, size, {
    format: THREE.RedFormat,
    type: THREE.UnsignedByteType,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    generateMipmaps: false,
    depthTexture,
  });
}

const LIN = (ortho: boolean, n: string, f: string) => (ortho ? `( ${n} + d * ( ${f} - ${n} ) )` : `( ${n} * ${f} / ( ${f} - d * ( ${f} - ${n} ) ) )`);
const D01 = (ortho: boolean, n: string, f: string) => (ortho ? `( ( z - ${n} ) / ( ${f} - ${n} ) )` : `( ${f} * ( z - ${n} ) / ( z * ( ${f} - ${n} ) ) )`);

/** One lamp's shadow camera, its three layers and the uniforms the flesh shader reads them with. */
export class ShadowRig {
  readonly camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  readonly front: THREE.WebGLRenderTarget;
  readonly back: THREE.WebGLRenderTarget;
  readonly mid: THREE.WebGLRenderTarget;
  /** Off (diagnostic, creatureDebug): the layers are left as they are. */
  enabled = true;
  /**
   * cmp / front / back: the layers. view: world → the lamp's view space. proj: half-width of
   * the view at distance 1 (perspective) or in world units (orthographic), unused, near, far.
   * par: size of the map, half-size of the lamp (its angular radius' tangent if orthographic),
   * shadow strength, unused.
   */
  readonly uniforms: Record<string, THREE.IUniform>;
  private readonly merge: FullScreenQuad;
  private readonly swapped: { mesh: THREE.Mesh; material: THREE.Material | THREE.Material[] }[] = [];
  private readonly hidden: THREE.Object3D[] = [];

  constructor(readonly name: string, readonly size: number, readonly ortho: boolean) {
    this.camera = ortho ? new THREE.OrthographicCamera(-1, 1, 1, -1, 0.5, 16) : new THREE.PerspectiveCamera(50, 1, 1, 20);
    this.front = depthTarget(size, false);
    this.back = depthTarget(size, false);
    this.mid = depthTarget(size, true);
    this.uniforms = {
      [`uSh${name}Cmp`]: { value: this.mid.depthTexture },
      [`uSh${name}Front`]: { value: this.front.depthTexture },
      [`uSh${name}Back`]: { value: this.back.depthTexture },
      [`uSh${name}View`]: { value: this.camera.matrixWorldInverse },
      [`uSh${name}Proj`]: { value: new THREE.Vector4(1, 0, 1, 20) },
      [`uSh${name}Par`]: { value: new THREE.Vector4(size, 1, 1, 0) },
    };
    this.merge = new FullScreenQuad(new THREE.ShaderMaterial({
      uniforms: { tFront: { value: this.front.depthTexture }, tBack: { value: this.back.depthTexture }, uRange: { value: new THREE.Vector2(1, 20) }, uBias: { value: 0.001 } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
      fragmentShader: /* glsl */ `
        uniform sampler2D tFront, tBack;
        uniform vec2 uRange;
        // (World units a texel, at distance 1 for a perspective map.)
        uniform float uBias;
        varying vec2 vUv;
        float lin( float d ) { return ${LIN(ortho, 'uRange.x', 'uRange.y')}; }
        void main() {
          float a = lin( texelFetch( tFront, ivec2( gl_FragCoord.xy ), 0 ).r ), b = lin( texture2D( tBack, vUv ).r );
          // (Nearest first, whichever way it faces: an open sheet seen from behind still shades.)
          float z1 = min( a, b ), z2 = max( a, b );
          float z = min( z1 + min( 0.5 * ( z2 - z1 ), uBias${ortho ? '' : ' * z1'} ), uRange.y );
          gl_FragDepth = ${D01(ortho, 'uRange.x', 'uRange.y')};
        }`,
      // (Every texel is written, whatever was there.)
      depthFunc: THREE.AlwaysDepth,
      colorWrite: false,
    }));
  }

  /**
   * Places the camera at `from`, looking at the middle of `corners` (the subject's bounding box,
   * world space), its frustum fitted to those corners: the whole creature is in the map, however
   * far it stretches and wherever the lamp is swung, and no texel is spent outside it.
   * (Before: a sphere of fixed radius 2.9 round the origin, cut to the lamp's cone. The trunk is
   * 5 × 3.6 × 4.6: its bell stuck out of the map, read as fully lit, and the map's edge drew a
   * hard straight shadow across the throat that swept over it as the lamp moved.)
   * `lamp`: half-size of the lamp, world units (tangent of its angular radius if orthographic);
   * `strength`: 0 = no shadow.
   */
  aim(from: THREE.Vector3, corners: THREE.Vector3[], lamp: number, strength: number) {
    const cam = this.camera;
    const centre = AIM_C.set(0, 0, 0);
    for (const c of corners) centre.add(c);
    centre.multiplyScalar(1 / corners.length);
    cam.position.copy(from);
    cam.up.set(0, 1, 0);
    // (Straight above or below: any other up will do.)
    if (Math.abs(AIM_D.subVectors(centre, from).normalize().y) > 0.999) cam.up.set(0, 0, 1);
    cam.lookAt(centre);
    cam.updateMatrixWorld();
    const inv = AIM_M.copy(cam.matrixWorld).invert();
    let half = 0, zMin = Infinity, zMax = 0;
    for (const c of corners) {
      const p = AIM_P.copy(c).applyMatrix4(inv), z = -p.z;
      zMin = Math.min(zMin, z);
      zMax = Math.max(zMax, z);
      half = Math.max(half, cam instanceof THREE.OrthographicCamera ? Math.max(Math.abs(p.x), Math.abs(p.y)) : Math.max(Math.abs(p.x), Math.abs(p.y)) / Math.max(z, 0.05));
    }
    // (A small margin: a texel or two of filter at the edge.)
    half *= 1.02;
    if (cam instanceof THREE.OrthographicCamera) {
      cam.left = cam.bottom = -half;
      cam.right = cam.top = half;
      cam.near = Math.max(0.05, zMin - 0.1);
    } else {
      // (A lamp brought into the creature's box: what is beside or behind it gets no light from
      // the spot anyway.)
      half = Math.min(half, Math.tan(THREE.MathUtils.degToRad(72)));
      cam.fov = THREE.MathUtils.radToDeg(2 * Math.atan(half));
      cam.near = Math.max(0.05, zMin - 0.1);
    }
    cam.far = Math.max(cam.near + 0.5, zMax + 0.1);
    cam.updateProjectionMatrix();
    const u = this.uniforms, n = this.name;
    (u[`uSh${n}Proj`].value as THREE.Vector4).set(half, 0, cam.near, cam.far);
    (u[`uSh${n}Par`].value as THREE.Vector4).set(this.size, lamp, strength, 0);
    const m = (this.merge.material as THREE.ShaderMaterial).uniforms;
    m.uRange.value.set(cam.near, cam.far);
    m.uBias.value = (SHADOW.biasTexels * 2 * half) / this.size;
  }

  private draw(renderer: THREE.WebGLRenderer, scene: THREE.Scene, layer: Layer) {
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh && !(o as THREE.Points).isPoints && !(o as THREE.Line).isLine) return;
      if (!mesh.visible) return;
      const mats = mesh.userData?.shadowMaterials as Record<Layer, THREE.Material> | undefined;
      if (mats && mesh.castShadow) {
        this.swapped.push({ mesh, material: mesh.material });
        mesh.material = mats[layer];
      } else {
        this.hidden.push(mesh);
        mesh.visible = false;
      }
    });
    renderer.setRenderTarget(layer === 'front' ? this.front : this.back);
    renderer.clear();
    renderer.render(scene, this.camera);
    for (const s of this.swapped) s.mesh.material = s.material;
    for (const o of this.hidden) o.visible = true;
    this.swapped.length = 0;
    this.hidden.length = 0;
  }

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
    if (!this.enabled) return;
    const bg = scene.background;
    scene.background = null;
    this.draw(renderer, scene, 'front');
    this.draw(renderer, scene, 'back');
    scene.background = bg;
    renderer.setRenderTarget(this.mid);
    this.merge.render(renderer);
  }
}

export const keyShadow = new ShadowRig('K', SHADOW.keySize, false);
export const backShadow = new ShadowRig('B', SHADOW.backSize, true);
export const shadowUniforms: Record<string, THREE.IUniform> = { ...keyShadow.uniforms, ...backShadow.uniforms };

/** Draws the lamps' depth layers, first thing in the frame. */
export class ShadowPass extends Pass {
  constructor(private scene: THREE.Scene) {
    super();
    this.needsSwap = false;
  }

  render(renderer: THREE.WebGLRenderer) {
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    keyShadow.render(renderer, this.scene);
    backShadow.render(renderer, this.scene);
    renderer.autoClear = autoClear;
  }
}

// ----- GLSL ----------------------------------------------------------------------------------

/** The lookups of one lamp (`n`: K or B). */
function lampGlsl(n: string, ortho: boolean) {
  const P = `uSh${n}Proj`, R = `uSh${n}Par`, f = `sh${n}`;
  return /* glsl */ `
uniform highp sampler2DShadow uSh${n}Cmp;
uniform highp sampler2D uSh${n}Front, uSh${n}Back;
uniform mat4 uSh${n}View;
uniform vec4 ${P}, ${R};
// (Distance along the lamp's axis ↔ depth in the map.)
float ${f}Lin( float d ) { return ${LIN(ortho, `${P}.z`, `${P}.w`)}; }
float ${f}D01( float z ) { return ${D01(ortho, `${P}.z`, `${P}.w`)}; }
// The point looked up, in the lamp's view space, its tangent plane, where it falls in the map,
// its distance and the map's texels per world unit there.
vec3 ${f}P, ${f}N;
vec2 ${f}Uv;
float ${f}Z, ${f}Tpu, ${f}Slope;
bool ${f}Begin( const in vec3 xw, const in vec3 nw ) {
  ${f}P = ( uSh${n}View * vec4( xw, 1.0 ) ).xyz;
  ${f}Z = -${f}P.z;
  ${ortho
    ? `${f}Uv = 0.5 + 0.5 * ${f}P.xy / ${P}.x;
  ${f}Tpu = ${R}.x / ( 2.0 * ${P}.x );
  vec3 L = vec3( 0.0, 0.0, 1.0 );`
    : `${f}Uv = 0.5 + 0.5 * ${f}P.xy / ( max( ${f}Z, 1e-3 ) * ${P}.x );
  ${f}Tpu = ${R}.x / ( 2.0 * ${P}.x * max( ${f}Z, 1e-3 ) );
  vec3 L = normalize( -${f}P );`}
  // The tangent plane is not followed past 81° from the lamp: its depth would run away over
  // the width of a penumbra (and a face turned from the lamp has no use for it).
  vec3 nl = mat3( uSh${n}View ) * nw;
  float d = dot( nl, L );
  if ( d < 0.15 ) {
    vec3 tg = nl - d * L;
    float l = length( tg );
    nl = l > 1e-4 ? tg * ( 0.9887 / l ) + 0.15 * L : L;
  }
  ${f}N = nl;
  // (The mesh is flat between its vertices and the normal is not: at a grazing angle the two
  // part by more of the depth, a texel's worth times the slope.)
  ${f}Slope = ( 1.0 / max( d, 0.15 ) - 1.0 ) / ${f}Tpu;
  return ${f}Uv.x > 0.0 && ${f}Uv.x < 1.0 && ${f}Uv.y > 0.0 && ${f}Uv.y < 1.0 && ${f}Z > ${P}.z && ${f}Z < ${P}.w;
}
// Distance at which the lamp's ray through uv meets the tangent plane.
float ${f}Plane( const in vec2 uv ) {
  ${ortho
    ? `return ${f}Z + dot( ( 2.0 * uv - 1.0 ) * ${P}.x - ${f}P.xy, ${f}N.xy ) / ${f}N.z;`
    : `return dot( ${f}P, ${f}N ) / dot( vec3( ( 2.0 * uv - 1.0 ) * ${P}.x, -1.0 ), ${f}N );`}
}
// Share of the lamp seen from xw (1 = all of it). nw: the surface's normal there; tol: depth
// let through in front of the point (world units); least half-width of the penumbra (world).
float ${f}Vis( const in vec3 xw, const in vec3 nw, float tol, float minWorld, const int nSearch, const int tapsMin, const int tapsMax, float seed ) {
  if ( ! ${f}Begin( xw, nw ) ) return 1.0;
  tol += 1.5 * ${f}Slope;
  float size = ${R}.x, lamp = ${R}.y;
  float phi = ( shNoise( gl_FragCoord.xy ) + seed ) * 6.2831853;
  // Blockers: what the front layer holds nearer than the plane, inside the cone from this point
  // to the lamp's rim — a neighbour as high as the fragment and a hand's width away hides
  // nothing of the lamp, and counted, it widened every penumbra on a bumpy coat.
  float rs = ${Number(SHADOW.searchWorld).toFixed(3)} * ${f}Tpu;
  float sum = 0.0, found = 0.0;
  for ( int k = 0; k < nSearch; k++ ) {
    // (Denser towards the centre: what is nearest counts most and is the thinnest.)
    float rr = ( float( k ) + 0.5 ) / float( nSearch );
    float th = float( k ) * 2.399963 + phi;
    vec2 o = rr * vec2( cos( th ), sin( th ) ) * rs;
    vec2 uv = ${f}Uv + o / size;
    float zb = ${f}Lin( textureLod( uSh${n}Front, uv, 0.0 ).r );
    float gap = ${f}Plane( uv ) - tol - zb;
    ${ortho
      ? `float cone = lamp * gap;`
      : `float cone = lamp * gap / max( zb, 0.1 );`}
    if ( gap > 0.004 && rr * rs <= ( cone + 0.004 ) * ${f}Tpu + 2.0 ) { sum += zb; found += 1.0; }
  }
  float w = 0.0;
  if ( found > 0.0 ) {
    float zB = sum / found;
    ${ortho
      ? `w = lamp * ( ${f}Z - zB );`
      : `w = lamp * ( ${f}Z - zB ) / max( zB, 0.1 );`}
  }
  float r = max( clamp( w, minWorld, ${Number(SHADOW.maxWorld).toFixed(3)} ) * ${f}Tpu, 1.0 );
  // (More comparisons for a wide penumbra, where each stands for more of the map.)
  int taps = found > 0.0 ? int( clamp( float( tapsMin ) + r * 0.2, float( tapsMin ), float( tapsMax ) ) ) : tapsMin / 2;
  float s = 0.0;
  for ( int k = 0; k < taps; k++ ) {
    vec2 uv = ${f}Uv + shVogel( k, taps, phi + 1.9 ) * r / size;
    s += texture( uSh${n}Cmp, vec3( uv, ${f}D01( ${f}Plane( uv ) - tol ) ) );
  }
  return s / float( taps );
}
// What the flesh between the lamp and the point last looked up lets through, per channel
// (extinction per world unit). The first thing the lamp's ray meets is flesh from the front
// layer to the back one, and no further: light that left it and crossed air to get here is
// what a sheet throws on its neighbour, a share of it only (across).
vec3 ${f}Cross( const in vec3 extinction ) {
  float phi = ( shNoise( gl_FragCoord.xy ) + 0.47 ) * 6.2831853;
  float r = ${Number(SHADOW.crossWorld).toFixed(3)} * ${f}Tpu / ${R}.x;
  vec3 acc = vec3( 0.0 );
  for ( int k = 0; k < ${SHADOW.crossTaps}; k++ ) {
    vec2 uv = ${f}Uv + shVogel( k, ${SHADOW.crossTaps}, phi ) * r;
    float a = ${f}Lin( textureLod( uSh${n}Front, uv, 0.0 ).r ), b = ${f}Lin( textureLod( uSh${n}Back, uv, 0.0 ).r );
    float z1 = min( a, b ), z2 = max( a, b );
    float thickness = max( min( ${f}Z, z2 ) - z1, 0.0 );
    float own = 1.0 - smoothstep( 0.01, 0.05, ${f}Z - z2 );
    acc += exp( -thickness * extinction ) * mix( ${Number(SHADOW.across).toFixed(3)}, 1.0, own ) * smoothstep( 0.002, 0.01, ${f}Z - z1 );
  }
  return acc / ${SHADOW.crossTaps.toFixed(1)};
}
`;
}

/** Declarations and lookups for the flesh's fragment shader (view-space points and normals in). */
export const shadowGlsl = () => /* glsl */ `
float shNoise( vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }
vec2 shVogel( int i, int n, float phi ) {
  float r = sqrt( ( float( i ) + 0.5 ) / float( n ) ), th = float( i ) * 2.399963 + phi;
  return r * vec2( cos( th ), sin( th ) );
}
// (View space → world.)
vec3 shWorld( const in vec3 pv ) { return transpose( mat3( viewMatrix ) ) * ( pv - viewMatrix[ 3 ].xyz ); }
vec3 shWorldDir( const in vec3 dv ) { return transpose( mat3( viewMatrix ) ) * dv; }
${lampGlsl('K', false)}
${lampGlsl('B', true)}
`;
