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
  pathTrace: { sss: boolean; bounces: number; toggle(): void };
}

/**
 * The advanced settings (lil-gui), in French like the rest of the interface. The everyday
 * controls (type, palette, new creature) are in ui.ts; this panel stays hidden until asked for,
 * except in comparison mode, where it is the interface.
 */
export function buildGui(h: GuiHooks): GUI {
  const gui = new GUI({ title: 'Réglages avancés' });
  if (h.shot) gui.add(compare, 'split', 0, 1, 0.01).name('référence ◀▶ rendu').onChange(h.resize);
  else gui.domElement.classList.add('cm-hidden');
  const fC = gui.addFolder('Créature');
  if (h.shot) {
    fC.add(h.params, 'archetype', ['auto', ...ARCHETYPES]).name('type').onChange(h.regenerate);
    fC.add(h.params, 'palette', ['auto', ...PALETTE_NAMES]).name('palette').onChange(h.regenerate);
  }
  fC.add(h.params, 'seed', 0, 1e9, 1).name('graine').onFinishChange(h.regenerate);
  fC.add(h.params, 'variety', 0, 1, 0.01).name('variété (selon la graine)').onFinishChange(h.regenerate);
  fC.add(h.params, 'density', 0.5, 1.8, 0.05).name('densité').onFinishChange(h.regenerate);
  fC.add(h.params, 'elementSize', 0.5, 1.8, 0.05).name('longueur éléments').onFinishChange(h.regenerate);
  fC.add(h.params, 'lumpiness', 0, 2.5, 0.05).name('relief').onFinishChange(h.regenerate);

  const fW = gui.addFolder('Vagues');
  fW.add(render, 'animate').name('animer');
  fW.add(waves.uWaveAmp, 'value', 0, 3, 0.01).name('amplitude');
  fW.add(waves.uWaveSpeed, 'value', 0, 3, 0.01).name('vitesse');
  fW.add(physicsSettings, 'current', 0, 1.5, 0.01).name('courant');
  fW.add(physicsSettings, 'stiffness', 0.3, 3, 0.01).name('raideur (Hz)');
  fW.add(physicsSettings, 'damping', 0.8, 0.995, 0.001).name('amortissement');

  const fM = gui.addFolder('Déplacement');
  fM.add(motion, 'pulse', 0, 2.5, 0.01).name('contraction (bouche → pointes)');
  fM.add(motion, 'pulseRate', 0, 1, 0.01).name('rythme de contraction (/s)');
  fM.add(motion, 'gait', 0, 2.5, 0.01).name('démarche (ondulation)');
  fM.add(motion, 'cadence', 0, 1, 0.01).name('cadence (battements/s)');
  fM.add(motion, 'travel', 0, 2, 0.01).name('vitesse de nage');
  fM.add(motion, 'wander', 0, 2.5, 0.01).name('errance (cap, roulis)');
  fM.add(motion, 'lag', 0.1, 3, 0.01).name('retard caméra (s)');
  fM.add(motion, 'motes', 0, 2, 0.01).name('particules en suspension');
  fM.add(physicsSettings, 'drag', 0, 1, 0.01).name('traînée du pelage');
  fM.add(physicsSettings, 'lean', 0.3, 2.5, 0.01).name('souplesse du pelage');
  fM.add(physicsSettings, 'trail', 0, 8, 0.05).name('traîne (inertie des tiges)');
  fM.add(waves.uSoft, 'value', 0, 1, 0.01).name('courbure des tiges');
  fM.add(physicsSettings, 'individuality', 0, 2, 0.01).name('indépendance des tiges');
  fM.add(physicsSettings, 'skin', 0, 1, 0.01).name('coussin de contact');

  const fR = gui.addFolder('Rendu');
  fR.add(h.pacer.state, 'adaptive').name('résolution adaptative').onChange((on: boolean) => { if (!on) h.pacer.setScale(1); });
  fR.add(render, 'exposure', 0.3, 2, 0.01).name('exposition');
  fR.add(render, 'environment', 0, 2, 0.01).name('environnement');
  fR.add(render, 'keyLight', 0, 6, 0.01).name('lumière principale');
  fR.add(render, 'backLight', 0, 8, 0.01).name('contre-jour');
  fR.add(waves.uOrganic, 'value', 0, 2, 0.01).name('irrégularité organique');
  fR.add(sss.uMottle, 'value', 0, 2, 0.01).name('marbrure de la peau');
  fR.add(sss.uSpeck, 'value', 0, 2, 0.01).name('grains sombres');
  fR.add(sss.uSssScale, 'value', 0, 5, 0.01).name('translucidité');
  fR.add(render, 'sssAmbient', 0, 1.5, 0.01).name('diffusion ambiante');
  fR.add(sss.uSssThrough, 'value', 0, 4, 0.01).name('lumière traversante');
  fR.add(sss.uSssFill, 'value', 0, 0.5, 0.01).name('lueur interne (faces éclairées)');
  fR.add(sss.uSssBack, 'value', 0, 3, 0.01).name('lumière par transparence');
  fR.add(sss.uSssCloud, 'value', 0, 2, 0.01).name('chair hétérogène');
  fR.add(sss.uSssRadius, 'value', 0, 0.3, 0.005).name('distance de diffusion');
  fR.add(sss.uSssDeep, 'value', 0, 3, 0.05).name('ombres saturées');
  fR.add(sss.uSssPale, 'value', 0, 1, 0.01).name('faces éclairées pâles');
  fR.add(sss.uInnerTint, 'value', 0, 2, 0.01).name('teinte interne (anémone)');
  fR.add(sss.uInnerRim, 'value', 0, 3, 0.01).name('liseré (anémone)');
  fR.add(sss.uSssDensity, 'value', 1, 60, 0.5).name('densité de la matière');
  fR.add(render, 'ao', 0, 1.5, 0.01).name('occlusion');
  fR.add(render, 'keySize', 0, 4, 0.01).name('taille boîte à lumière');
  fR.add(render, 'shadow', 0, 1, 0.01).name('ombres');
  fR.add(render, 'directOcc', 0, 1, 0.01).name('ombres des replis');
  fR.add(sss.uBounce, 'value', 0, 3, 0.01).name('rebond précalculé');
  fR.add(render, 'gi', 0, 3, 0.01).name('GI écran');
  fR.add(render, 'giRadius', 0.05, 1.5, 0.01).name('GI portée');
  fR.add(render, 'giThickness', 0.005, 0.4, 0.005).name('GI épaisseur');
  fR.add(render, 'backlit', 0, 2, 0.01).name('transparence sur fond');
  fR.add(render, 'sssRadius', 0, 0.15, 0.001).name('SSS rayon');
  fR.add(render, 'sssAmount', 0, 1, 0.01).name('SSS quantité');
  fR.add(subsurface.uniforms.uCross, 'value', 0, 1, 0.01).name('SSS entre éléments (laiteux)');
  fR.add(subsurface.uniforms.uMaxSpread, 'value', 0.004, 0.06, 0.001).name('SSS étalement max (écran)');
  fR.add(subsurface.uniforms.uTail, 'value', 0, 1, 0.01).name('SSS longue portée');
  fR.add(render, 'contact', 0, 1, 0.01).name('ombres de contact');
  fR.add(render, 'contactLength', 0.02, 0.4, 0.005).name('ombres de contact portée');
  fR.add(render, 'crease', 0, 1, 0.01).name('traits de contact');
  fR.add(render, 'creaseRadius', 0.003, 0.05, 0.001).name('traits de contact rayon');
  fR.add(render, 'giOcc', 0, 1, 0.01).name('GI retenue des replis');
  fR.add(render, 'autoRotate').name('rotation auto');
  const fL = gui.addFolder('Optique');
  fL.add(render, 'aperture', 0, 4, 0.01).name('ouverture (flou)');
  fL.add(render, 'maxBlur', 2, 32, 1).name('flou max (px)');
  fL.add(render, 'grain', 0, 0.12, 0.001);
  fL.add(render, 'vignette', 0, 1, 0.01);
  fL.add(render, 'aberration', 0, 0.006, 0.0001).name('aberration');
  fL.add(render, 'gradeSat', 0, 1.5, 0.01).name('étalonnage saturation');
  gui.add({ png: () => h.exportPNG(2) }, 'png').name('Exporter PNG (x2)');
  // Switches for telling which part of the pipeline an artefact comes from.
  const fD = gui.addFolder('Diagnostic');
  fD.add(scenePass, 'prepass').name('pré-passe de profondeur');
  fD.add(gi, 'enabled').name('éclairage indirect (GI)');
  fD.add(subsurface, 'enabled').name('flou sous la peau');
  fD.add(dof, 'enabled').name('profondeur de champ');
  fD.add(smaa, 'enabled').name('anticrénelage (SMAA)');
  fD.add(finish, 'enabled').name('grain, vignette, étalonnage');
  fD.add({ shadows: true }, 'shadows').name('ombres portées').onChange((on: boolean) => keys.forEach((l) => (l.castShadow = on)));
  fD.close();
  const fP = gui.addFolder('Path tracing (hors temps réel)');
  fP.add(h.pathTrace, 'toggle').name('Lancer / arrêter (P)');
  fP.add(h.pathTrace, 'sss').name('diffusion volumique (expérimental)');
  fP.add(h.pathTrace, 'bounces', 2, 16, 1).name('rebonds');
  fW.close();
  fM.close();
  fR.close();
  fL.close();
  fP.close();
  return gui;
}
