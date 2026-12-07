import GUI from 'lil-gui';
import { compare } from './compare';
import { ARCHETYPES, type CreatureParams } from './creature';
import { sss } from './flesh';
import { motion } from './motion';
import type { FramePacer } from './pacing';
import { PALETTE_NAMES } from './palettes';
import { physicsSettings } from './physics';
import { dof, finish, gi, scenePass, smaa, subsurface } from './pipeline';
import { render } from './settings';
import { keys } from './stage';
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
  fM.add(physicsSettings, 'individuality', 0, 2, 0.01).name('stalk independence');
  fM.add(physicsSettings, 'skin', 0, 1, 0.01).name('contact cushion');

  const fR = gui.addFolder('Render');
  fR.add(h.pacer.state, 'adaptive').name('adaptive resolution').onChange((on: boolean) => { if (!on) h.pacer.setScale(1); });
  fR.add(render, 'exposure', 0.3, 2, 0.01).name('exposure');
  fR.add(render, 'environment', 0, 2, 0.01).name('environment');
  fR.add(render, 'keyLight', 0, 6, 0.01).name('key light');
  fR.add(render, 'backLight', 0, 8, 0.01).name('back light');
  fR.add(waves.uOrganic, 'value', 0, 2, 0.01).name('organic irregularity');
  fR.add(sss.uMottle, 'value', 0, 2, 0.01).name('skin mottling');
  fR.add(sss.uSpeck, 'value', 0, 2, 0.01).name('dark specks');
  fR.add(sss.uSssScale, 'value', 0, 5, 0.01).name('translucency');
  fR.add(render, 'sssAmbient', 0, 1.5, 0.01).name('ambient scattering');
  fR.add(sss.uSssThrough, 'value', 0, 4, 0.01).name('transmitted light');
  fR.add(sss.uSssFill, 'value', 0, 0.5, 0.01).name('inner glow (lit faces)');
  fR.add(sss.uSssBack, 'value', 0, 3, 0.01).name('light through');
  fR.add(sss.uSssCloud, 'value', 0, 2, 0.01).name('uneven flesh');
  fR.add(sss.uSssRadius, 'value', 0, 0.3, 0.005).name('scattering distance');
  fR.add(sss.uSssDeep, 'value', 0, 3, 0.05).name('saturated shadows');
  fR.add(sss.uSssPale, 'value', 0, 1, 0.01).name('pale lit faces');
  fR.add(sss.uInnerTint, 'value', 0, 2, 0.01).name('inner tint (anemone)');
  fR.add(sss.uInnerRim, 'value', 0, 3, 0.01).name('rim (anemone)');
  fR.add(sss.uSssDensity, 'value', 1, 60, 0.5).name('material density');
  fR.add(sss.uSs, 'value', 0, 4, 0.01).name('single scattering');
  fR.add(sss.uSssTricks, 'value', 0, 1, 0.01).name('diagnostic: hand-made terms');
  fR.add(sss.uSsMulti, 'value', 0, 1, 0.01).name('multiple scattering (Burley)');
  fR.add(sss.uSsBody, 'value', 0, 1, 0.01).name('physical: inner colour');
  fR.add(sss.uSsSpread, 'value', 0, 6, 0.05).name('physical: colour of the reach');
  fR.add(sss.uSsMfp, 'value', 0.005, 0.3, 0.005).name('single: mean free path');
  fR.add(sss.uSsG, 'value', -0.5, 0.95, 0.01).name('single: forward (g)');
  fR.add(sss.uSsReplace, 'value', 0, 1, 0.01).name('single: replaces through');
  fR.add(render, 'ao', 0, 1.5, 0.01).name('occlusion');
  fR.add(render, 'keySize', 0, 4, 0.01).name('softbox size');
  fR.add(render, 'shadow', 0, 1, 0.01).name('shadows');
  fR.add(render, 'directOcc', 0, 1, 0.01).name('fold shadows');
  fR.add(sss.uBounce, 'value', 0, 3, 0.01).name('baked bounce');
  fR.add(render, 'gi', 0, 3, 0.01).name('screen GI');
  fR.add(render, 'giRadius', 0.05, 1.5, 0.01).name('GI reach');
  fR.add(render, 'giThickness', 0.005, 0.4, 0.005).name('GI thickness');
  fR.add(render, 'backlit', 0, 2, 0.01).name('see-through on backdrop');
  fR.add(render, 'sssRadius', 0, 0.15, 0.001).name('SSS radius');
  fR.add(render, 'sssAmount', 0, 1, 0.01).name('SSS amount');
  fR.add(subsurface.uniforms.uCross, 'value', 0, 1, 0.01).name('SSS between elements (milky)');
  fR.add(subsurface.uniforms.uMaxSpread, 'value', 0.004, 0.06, 0.001).name('SSS max spread (screen)');
  fR.add(subsurface.uniforms.uTail, 'value', 0, 1, 0.01).name('SSS long tail');
  fR.add(render, 'contact', 0, 1, 0.01).name('contact shadows');
  fR.add(render, 'contactLength', 0.02, 0.4, 0.005).name('contact shadow reach');
  fR.add(render, 'crease', 0, 1, 0.01).name('contact lines');
  fR.add(render, 'creaseRadius', 0.003, 0.05, 0.001).name('contact line radius');
  fR.add(render, 'giOcc', 0, 1, 0.01).name('GI held in folds');
  fR.add(render, 'autoRotate').name('auto-rotate');
  const fL = gui.addFolder('Optics');
  fL.add(render, 'aperture', 0, 4, 0.01).name('aperture (blur)');
  fL.add(render, 'maxBlur', 2, 32, 1).name('max blur (px)');
  fL.add(render, 'grain', 0, 0.12, 0.001);
  fL.add(render, 'vignette', 0, 1, 0.01);
  fL.add(render, 'aberration', 0, 0.006, 0.0001).name('aberration');
  fL.add(render, 'gradeSat', 0, 1.5, 0.01).name('grade saturation');
  gui.add({ png: () => h.exportPNG(2) }, 'png').name('Export PNG (x2)');
  // Switches for telling which part of the pipeline an artefact comes from.
  const fD = gui.addFolder('Diagnostic');
  fD.add(scenePass, 'prepass').name('depth prepass');
  fD.add(gi, 'enabled').name('indirect light (GI)');
  fD.add(subsurface, 'enabled').name('subsurface blur');
  fD.add(dof, 'enabled').name('depth of field');
  fD.add(smaa, 'enabled').name('anti-aliasing (SMAA)');
  fD.add(finish, 'enabled').name('grain, vignette, grade');
  fD.add({ shadows: true }, 'shadows').name('cast shadows').onChange((on: boolean) => keys.forEach((l) => (l.castShadow = on)));
  fD.close();
  fW.close();
  fM.close();
  fR.close();
  fL.close();
  return gui;
}
