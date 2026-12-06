import * as THREE from 'three';

/** Photographic finish in display space: grade, vignette, a touch of lateral chromatic aberration, film grain. */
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
    uSaturation: { value: 1 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime, uGrain, uVignette, uAberration, uAspect, uSaturation;
    uniform vec3 uSlope, uOffset, uPower;
    varying vec2 vUv;
    float hash( vec2 p ) { p = fract( p * vec2( 443.897, 441.423 ) ); p += dot( p, p.yx + 19.19 ); return fract( ( p.x + p.y ) * p.x ); }
    void main() {
      vec2 c = vUv - 0.5;
      vec2 off = c * uAberration * length( c ) * 4.0;
      vec3 col;
      col.r = texture2D( tDiffuse, vUv - off ).r;
      col.g = texture2D( tDiffuse, vUv ).g;
      col.b = texture2D( tDiffuse, vUv + off ).b;
      // Grade, in display space like a colourist's: slope / offset / power per channel (ASC CDL),
      // then saturation about the luma. An ordinary deterministic grade; the values of a shot are
      // fitted on the film frame by tools/fitgrade.py.
      col = pow( clamp( col * uSlope + uOffset, 0.0, 1.0 ), uPower );
      col = clamp( mix( vec3( dot( col, vec3( 0.2126, 0.7152, 0.0722 ) ) ), col, uSaturation ), 0.0, 1.0 );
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
