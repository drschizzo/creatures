import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { sss } from './flesh';
import { GBufferPass } from './post/gbuffer';
import { ShadowPass } from './shadows';
import { ScenePass } from './post/scene';
import { BitmaskGIPass } from './post/gi';
import { SubsurfacePass } from './post/subsurface';
import { DofPass } from './post/dof';
import { MotesPass } from './post/motes';
import { FinishShader } from './post/finish';
import { DepthProbe } from './post/probe';
import type { RenderSettings } from './settings';
import { camera, keyCentre, renderer, scene } from './stage';

/**
 * The frame, pass by pass: the lamps' shadow layers (shadows.ts) → G-buffer (normals, depth,
 * element ids) → scene colour → screen-space GI → subsurface blur → depth of field → motes →
 * tone mapping → SMAA → grade and grain.
 */
const composerTarget = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
export const composer = new EffectComposer(renderer, composerTarget);
export const shadowPass = new ShadowPass(scene);
composer.addPass(shadowPass);
export const gbuffer = new GBufferPass(scene, camera);
composer.addPass(gbuffer);
export const scenePass = new ScenePass(scene, camera);
composer.addPass(scenePass);
const depth = gbuffer.target.depthTexture!;
// Ambient occlusion and one bounce of indirect light from everything on screen.
export const gi = new BitmaskGIPass(camera, depth, gbuffer.target.texture);
composer.addPass(gi);
export const subsurface = new SubsurfacePass(camera, depth, gbuffer.target.texture);
composer.addPass(subsurface);
export const dof = new DofPass(camera, depth, 96);
composer.addPass(dof);
// Suspended particles, over the blurred image: each draws its own out-of-focus disc.
export const motes = new MotesPass(camera, depth, dof);
composer.addPass(motes);
composer.addPass(new OutputPass());
// The depth-aware passes above work from one depth sample per pixel, so they leave stair-steps and
// stray bright pixels on silhouettes that the multisampled colour had smoothed, and these crawl
// when things move. A morphological pass on the final image puts the edges back together.
export const smaa = new SMAAPass();
composer.addPass(smaa);
export const finish = new ShaderPass(FinishShader);
composer.addPass(finish);

/** Reads the depth of the frame just drawn (autofocus, pointer). */
export const probe = new DepthProbe(depth);

export function resizePipeline(width: number, height: number) {
  composer.setPixelRatio(renderer.getPixelRatio());
  composer.setSize(width, height);
  finish.uniforms.uAspect.value = width / height;
  finish.uniforms.uTexel.value.set(1 / (width * renderer.getPixelRatio()), 1 / (height * renderer.getPixelRatio()));
}

/** Sets the passes' uniforms from the render settings. */
export function applyPost(render: RenderSettings, dark = false) {
  const g = gi.uniforms;
  g.uAo.value = render.ao;
  g.uGi.value = render.gi;
  g.uRadius.value = render.giRadius;
  g.uThickness.value = render.giThickness;
  g.uContact.value = render.contact;
  g.uContactLength.value = render.contactLength;
  g.uGiOcc.value = render.giOcc;
  gi.keyWorld.copy(keyCentre);
  subsurface.uniforms.uRadius.value = render.sssRadius;
  subsurface.uniforms.uAmount.value = render.sssAmount;
  dof.uniforms.uAperture.value = render.aperture * 0.35;
  dof.uniforms.uMaxBlur.value = render.maxBlur * renderer.getPixelRatio();
  const f = finish.uniforms;
  f.uGrain.value = render.grain;
  f.uVignette.value = render.vignette;
  // (Against a dark backdrop the colour fringes of bright edges show three times as much.)
  f.uAberration.value = render.aberration * (dark ? 0.35 : 1);
  f.uSlope.value.set(render.gradeSlopeR, render.gradeSlopeG, render.gradeSlopeB);
  f.uOffset.value.set(render.gradeOffsetR, render.gradeOffsetG, render.gradeOffsetB);
  f.uPower.value.set(render.gradePowerR, render.gradePowerG, render.gradePowerB);
  f.uSaturation.value = render.gradeSat;
  f.uLook.value = render.look;
  f.uDensity.value = render.lookDensity;
  f.uContrast.value = render.lookContrast;
  f.uPivot.value = render.lookPivot;
  f.uKnee.value = render.lookKnee;
  f.uRolloff.value = render.lookRolloff;
  f.uBlack.value = render.lookBlack;
  f.uShadowSat.value = render.lookShadowSat;
  f.uHighlightSat.value = render.lookHighlightSat;
  f.uShadowHue.value = render.lookShadowHue;
  f.uShadowTint.value = render.lookShadowTint;
  f.uHighlightHue.value = render.lookHighlightHue;
  f.uHighlightTint.value = render.lookHighlightTint;
  f.uTintBalance.value = render.lookBalance;
  f.uSoften.value = render.soften;
}
