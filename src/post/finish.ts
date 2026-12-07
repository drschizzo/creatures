import * as THREE from 'three';

/**
 * Photographic finish in display space: softness, grade, film look, vignette, a touch of lateral
 * chromatic aberration, film grain.
 *
 * Order: aberration → softness → CDL (per shot) → film look → saturation → vignette → grain.
 * The film look (2026-12-07, fitted on the film frames against our renders, creature only, by
 * statistics — luma percentiles, chroma per luma band, shadow / highlight tint, clipping, backdrop
 * level; the fit lives outside the repository, its result is the defaults in settings.ts):
 *   density   display gain before the curve (follows exposure changes: ~1.065 at exposure 0.85);
 *   contrast  power S-curve about the pivot, per channel (also a little mid chroma, like print
 *             film) — our lower half was 15–50 levels too high while the whites matched;
 *   knee / rolloff  quadratic shoulder (slope 1 at the knee): the straws clipped on 6 % of the
 *             creature, the film on 1 %;
 *   black     black level (+ milky lift, − crush);
 *   saturation by luma (shadows less, highlights more: the film's whites are cream, its deep
 *             shadows nearly neutral), split toning (teal shadows cancel our red-brown ones);
 *   soften    four bilinear taps (σ ≈ 1 px): the film is 1.4–1.8× softer at the pixel scale.
 * Halation was tried and left out: it only raised the highlights; the film shows no glow.
 * uLook = 0 gives the earlier finish back exactly.
 */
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
    uSaturation: { value: 0.97 },
    uTexel: { value: new THREE.Vector2(1 / 1920, 1 / 1080) }, // 1 / render target size, set on resize
    // Film look (new). uLook blends the whole stage (0 = off, 1 = on): handy A/B in the panel.
    uLook: { value: 1 },
    uDensity: { value: 1 },
    uContrast: { value: 1.4 },
    uPivot: { value: 0.57 },
    uKnee: { value: 0.6 },
    uRolloff: { value: 0.45 },
    uBlack: { value: -0.045 },
    uShadowSat: { value: 0.6 },
    uHighlightSat: { value: 1.2 },
    uShadowHue: { value: 155 },
    uShadowTint: { value: 0.035 },
    uHighlightHue: { value: 0 },
    uHighlightTint: { value: 0.013 },
    uTintBalance: { value: 0 },
    uSoften: { value: 0.4 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime, uGrain, uVignette, uAberration, uAspect, uSaturation;
    uniform vec3 uSlope, uOffset, uPower;
    uniform float uLook, uDensity, uContrast, uPivot, uKnee, uRolloff, uBlack;
    uniform float uShadowSat, uHighlightSat, uShadowHue, uShadowTint, uHighlightHue, uHighlightTint, uTintBalance;
    uniform float uSoften;
    uniform vec2 uTexel;
    varying vec2 vUv;
    const vec3 LUMA = vec3( 0.2126, 0.7152, 0.0722 );
    float hash( vec2 p ) { p = fract( p * vec2( 443.897, 441.423 ) ); p += dot( p, p.yx + 19.19 ); return fract( ( p.x + p.y ) * p.x ); }

    // Unit chroma direction (zero luma) of a hue given in degrees.
    vec3 hueTint( float deg ) {
      vec3 c = clamp( abs( fract( deg / 360.0 + vec3( 0.0, 2.0 / 3.0, 1.0 / 3.0 ) ) * 6.0 - 3.0 ) - 1.0, 0.0, 1.0 );
      c -= dot( c, LUMA );
      return c / max( length( c ), 1e-4 );
    }

    // Tone curve, per channel: S-curve about the pivot, shoulder above the knee, black level.
    vec3 filmCurve( vec3 x ) {
      x = max( x * uDensity, 0.0 );
      vec3 lo = uPivot * pow( clamp( x / uPivot, 0.0, 1.0 ), vec3( uContrast ) );
      vec3 hi = 1.0 - ( 1.0 - uPivot ) * pow( clamp( ( 1.0 - x ) / ( 1.0 - uPivot ), 0.0, 1.0 ), vec3( uContrast ) );
      vec3 y = mix( lo, hi, step( uPivot, x ) );
      vec3 t = clamp( ( y - uKnee ) / ( 1.0 - uKnee ), 0.0, 1.0 );
      y = mix( y, uKnee + ( 1.0 - uKnee ) * t * ( 1.0 - 0.5 * uRolloff * t ), step( uKnee, y ) );
      return uBlack + ( 1.0 - uBlack ) * y;
    }

    vec3 filmLook( vec3 col ) {
      vec3 y = filmCurve( col );
      float L = dot( y, LUMA );
      // Saturation by luma: shadows below ~0.35, highlights above 0.5; the mids keep their chroma.
      float s = mix( uShadowSat, 1.0, smoothstep( 0.0, 0.35, L ) ) * mix( 1.0, uHighlightSat, smoothstep( 0.5, 1.0, L ) );
      y = L + ( y - L ) * s;
      // Split toning, fading to nothing at black and at white.
      float wh = smoothstep( 0.0, 1.0, clamp( L - 0.5 * uTintBalance, 0.0, 1.0 ) );
      y += uShadowTint * ( 1.0 - wh ) * ( 1.0 - L ) * hueTint( uShadowHue )
         + uHighlightTint * wh * L * hueTint( uHighlightHue );
      return clamp( y, 0.0, 1.0 );
    }

    void main() {
      vec2 c = vUv - 0.5;
      vec2 off = c * uAberration * length( c ) * 4.0;
      vec3 col;
      col.r = texture2D( tDiffuse, vUv - off ).r;
      col.g = texture2D( tDiffuse, vUv ).g;
      col.b = texture2D( tDiffuse, vUv + off ).b;
      // Softness: four bilinear taps at +-0.75 texel average a 4x4 tent (~ gaussian sigma 1 px).
      if ( uSoften > 0.0 ) {
        vec2 d = 0.75 * uTexel;
        vec3 s = texture2D( tDiffuse, vUv + vec2( d.x, d.y ) ).rgb + texture2D( tDiffuse, vUv + vec2( -d.x, d.y ) ).rgb
               + texture2D( tDiffuse, vUv + vec2( d.x, -d.y ) ).rgb + texture2D( tDiffuse, vUv - d ).rgb;
        col = mix( col, 0.25 * s, uSoften );
      }
      // Grade, in display space like a colourist's: slope / offset / power per channel (ASC CDL,
      // per shot, fitted by tools/fitgrade.py) ...
      col = pow( clamp( col * uSlope + uOffset, 0.0, 1.0 ), uPower );
      // ... then the film look (density, contrast, roll-off, saturation by luma, split toning) ...
      col = mix( col, filmLook( col ), uLook );
      // ... then saturation about the luma (moved after the look: identical when the look is off).
      col = clamp( mix( vec3( dot( col, LUMA ) ), col, uSaturation ), 0.0, 1.0 );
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
