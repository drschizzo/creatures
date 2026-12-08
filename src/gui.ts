import GUI from 'lil-gui';
import { compare } from './compare';
import { ARCHETYPES, type CreatureParams } from './creature';
import { sss } from './flesh';
import { gaitHooks, motion } from './motion';
import type { FramePacer } from './pacing';
import { PALETTE_NAMES } from './palettes';
import { physicsSettings } from './physics';
import { dof, finish, gi, scenePass, smaa, subsurface } from './pipeline';
import { render } from './settings';
import { backShadow, keyShadow } from './shadows';
import { waves } from './waves';

export interface GuiHooks {
  params: CreatureParams;
  /** Comparison mode (adds the wipe slider). */
  shot: boolean;
  pacer: FramePacer;
  regenerate(): void;
  resize(): void;
  exportPNG(scale: number): void;
}

/**
 * The advanced settings (lil-gui), in English like the rest of the interface. The everyday
 * controls (type, palette, new creature) are in ui.ts; this panel stays hidden until asked for,
 * except in comparison mode, where it is the interface.
 */
export function buildGui(h: GuiHooks): GUI {
  const gui = new GUI({ title: 'Advanced settings' });
  if (h.shot) gui.add(compare, 'split', 0, 1, 0.01).name('reference ◀▶ render').onChange(h.resize);
  else gui.domElement.classList.add('cm-hidden');
  const fC = gui.addFolder('Creature');
  if (h.shot) {
    fC.add(h.params, 'archetype', ['auto', ...ARCHETYPES]).name('type').onChange(h.regenerate);
    fC.add(h.params, 'palette', ['auto', ...PALETTE_NAMES]).name('palette').onChange(h.regenerate);
  }
  fC.add(h.params, 'seed', 0, 1e9, 1).name('seed').onFinishChange(h.regenerate);
  fC.add(h.params, 'variety', 0, 1, 0.01).name('variety (per seed)').onFinishChange(h.regenerate);
  fC.add(h.params, 'density', 0.5, 1.8, 0.05).name('density').onFinishChange(h.regenerate);
  fC.add(h.params, 'elementSize', 0.5, 1.8, 0.05).name('element length').onFinishChange(h.regenerate);
  fC.add(h.params, 'lumpiness', 0, 2.5, 0.05).name('lumpiness').onFinishChange(h.regenerate);

  const fW = gui.addFolder('Waves');
  fW.add(render, 'animate').name('animate');
  fW.add(waves.uWaveAmp, 'value', 0, 3, 0.01).name('amplitude');
  fW.add(waves.uWaveSpeed, 'value', 0, 3, 0.01).name('speed');
  fW.add(physicsSettings, 'current', 0, 1.5, 0.01).name('current');
  fW.add(physicsSettings, 'stiffness', 0.3, 3, 0.01).name('stiffness (Hz)');
  fW.add(physicsSettings, 'damping', 0.8, 0.995, 0.001).name('damping');

  const fM = gui.addFolder('Motion');
  // (Its body's gait, or another one forced on it to compare: gaits.ts.)
  fM.add(motion, 'gaitKind', { "its body's": 'body', 'from its shape': 'auto', jet: 'jet', screw: 'screw', cilia: 'cilia', fin: 'fin', rings: 'rings', tadpole: 'tadpole', flex: 'flex', clap: 'clap' }).name('gait').onChange(() => gaitHooks.replan());
  fM.add(motion, 'pulse', 0, 2.5, 0.01).name('contraction (mouth → tips)');
  fM.add(motion, 'pulseRate', 0, 1, 0.01).name('contraction rate (/s)');
  fM.add(motion, 'gait', 0, 2.5, 0.01).name('gait (undulation)');
  fM.add(motion, 'cadence', 0, 1, 0.01).name('cadence (beats/s)');
  fM.add(motion, 'travel', 0, 2, 0.01).name('swim speed');
  fM.add(motion, 'wander', 0, 2.5, 0.01).name('wander (heading, roll)');
  fM.add(motion, 'lag', 0.1, 3, 0.01).name('camera lag (s)');
  fM.add(motion, 'motes', 0, 2, 0.01).name('floating motes');
  fM.add(physicsSettings, 'drag', 0, 1, 0.01).name('coat drag');
  fM.add(physicsSettings, 'lean', 0.3, 2.5, 0.01).name('coat suppleness');
  fM.add(physicsSettings, 'trail', 0, 8, 0.05).name('trail (stalk inertia)');
  fM.add(waves.uSoft, 'value', 0, 1, 0.01).name('stalk bend');
  fM.add(waves.uWhip, 'value', 0, 2.5, 0.01).name('suppleness');
  fM.add(physicsSettings, 'individuality', 0, 2, 0.01).name('stalk independence');
  fM.add(physicsSettings, 'skin', 0, 1, 0.01).name('contact cushion');

  // Render settings, rebuilt with the physical subsurface model (2026-12-07): only what changes
  // the picture in a way worth trying. Light first, then the material, then what fills the shade.
  const fR = gui.addFolder('Lighting');
  fR.add(render, 'exposure', 0.3, 2, 0.01).name('exposure');
  fR.add(render, 'keyLight', 0, 12, 0.01).name('key light');
  fR.add(render, 'studioYaw', -Math.PI, Math.PI, 0.01).name('studio rotation');
  fR.add(render, 'keyX', -8, 8, 0.1).name('key: left ◀▶ right');
  fR.add(render, 'keyY', 0, 10, 0.1).name('key: height');
  fR.add(render, 'keyZ', -8, 8, 0.1).name('key: behind ◀▶ front');
  fR.add(render, 'keyDistance', 2, 12, 0.1).name('key distance (falloff)');
  fR.add(render, 'keySize', 0, 4, 0.01).name('softbox size');
  fR.add(render, 'shadow', 0, 1, 0.01).name('shadows');
  fR.add(render, 'shadowSoftness', 0, 2, 0.01).name('shadow softness');
  fR.add(render, 'backLight', 0, 8, 0.01).name('back light');
  fR.add(render, 'environment', 0, 2, 0.01).name('environment (studio)');
  const fS = gui.addFolder('Material (subsurface)');
  fS.add(sss.uSsMfp, 'value', 0.005, 0.3, 0.005).name('mean free path (depth)');
  fS.add(sss.uSsSpread, 'value', 0, 6, 0.05).name('colour of the depth');
  fS.add(sss.uSs, 'value', 0, 4, 0.01).name('single scattering');
  fS.add(sss.uSsG, 'value', -0.5, 0.95, 0.01).name('forward scattering (g)');
  fS.add(sss.uSssThrough, 'value', 0, 4, 0.01).name('light through the walls');
  fS.add(sss.uCavityBounce, 'value', 0, 1.5, 0.01).name('bounces in a throat');
  fS.add(render, 'sssAmount', 0, 1, 0.01).name('soft shadow edges');
  fS.add(render, 'sssRadius', 0, 0.15, 0.001).name('soft edge width');
  fS.add(sss.uMottle, 'value', 0, 2, 0.01).name('skin mottling');
  fS.add(waves.uOrganic, 'value', 0, 2, 0.01).name('organic irregularity');
  const fA = gui.addFolder('Shade (ambient, occlusion)');
  fA.add(render, 'ao', 0, 1.5, 0.01).name('occlusion');
  fA.add(render, 'gi', 0, 3, 0.01).name('bounce light (screen)');
  fA.add(render, 'giRadius', 0.05, 1.5, 0.01).name('bounce reach');
  fA.add(sss.uBounce, 'value', 0, 3, 0.01).name('bounce light (baked)');
  fA.add(render, 'contact', 0, 1, 0.01).name('contact shadows');
  fA.add(render, 'contactLength', 0.02, 0.4, 0.005).name('contact shadow reach');
  const fL = gui.addFolder('Optics');
  fL.add(render, 'aperture', 0, 4, 0.01).name('aperture (blur)');
  fL.add(render, 'maxBlur', 2, 32, 1).name('max blur (px)');
  fL.add(render, 'grain', 0, 0.12, 0.001);
  fL.add(render, 'vignette', 0, 1, 0.01);
  fL.add(render, 'aberration', 0, 0.006, 0.0001).name('aberration');
  fL.add(render, 'autoRotate').name('auto-rotate');
  // The film look (post/finish.ts): a colourist's few knobs, after the per-shot grade.
  const fG = gui.addFolder('Grade (film look)');
  fG.add(render, 'look', 0, 1, 0.01).name('film look (0 = off)');
  fG.add(render, 'lookDensity', 0.7, 1.3, 0.005).name('density');
  fG.add(render, 'lookContrast', 0.8, 1.8, 0.01).name('contrast');
  fG.add(render, 'lookPivot', 0.3, 0.75, 0.005).name('contrast pivot');
  fG.add(render, 'lookKnee', 0.4, 0.9, 0.01).name('highlight knee');
  fG.add(render, 'lookRolloff', 0, 1, 0.01).name('highlight roll-off');
  fG.add(render, 'lookBlack', -0.08, 0.08, 0.001).name('black level');
  fG.add(render, 'gradeSat', 0.5, 1.5, 0.01).name('saturation');
  fG.add(render, 'lookShadowSat', 0, 1.5, 0.01).name('shadow saturation');
  fG.add(render, 'lookHighlightSat', 0, 1.5, 0.01).name('highlight saturation');
  fG.add(render, 'lookShadowHue', 0, 360, 1).name('shadow tint hue');
  fG.add(render, 'lookShadowTint', 0, 0.1, 0.001).name('shadow tint');
  fG.add(render, 'lookHighlightHue', 0, 360, 1).name('highlight tint hue');
  fG.add(render, 'lookHighlightTint', 0, 0.1, 0.001).name('highlight tint');
  fG.add(render, 'lookBalance', -1, 1, 0.01).name('tint balance');
  fG.add(render, 'soften', 0, 1, 0.01).name('softness');
  gui.add({ png: () => h.exportPNG(2) }, 'png').name('Export PNG (x2)');
  // Switches for telling which part of the pipeline an artefact comes from.
  const fD = gui.addFolder('Diagnostic');
  fD.add(h.pacer.state, 'adaptive').name('adaptive resolution').onChange((on: boolean) => { if (!on) h.pacer.setScale(1); });
  fD.add(scenePass, 'prepass').name('depth prepass');
  fD.add(gi, 'enabled').name('indirect light (GI)');
  fD.add(subsurface, 'enabled').name('subsurface blur');
  fD.add(dof, 'enabled').name('depth of field');
  fD.add(smaa, 'enabled').name('anti-aliasing (SMAA)');
  fD.add(finish, 'enabled').name('grain, vignette, grade');
  fD.add({ shadows: true }, 'shadows').name('cast shadows').onChange((on: boolean) => (keyShadow.enabled = backShadow.enabled = on));
  fD.close();
  fW.close();
  fM.close();
  fR.close();
  fS.close();
  fA.close();
  fL.close();
  return gui;
}
