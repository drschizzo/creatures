// Cross check of the hybrids (archetypes/hybride.ts): builds every body × coat pair (12 × 12, the
// diagonal being the pure archetypes) on one seed, lets each settle 40 frames, saves a capture of
// each (captures/<prefix>-<body>-<coat>.png, for tools/mixsheet.py) and logs the build time, the
// worst penetration while settling, the layout, the coats and the frills laid.
// Keep the tab in the foreground (a background tab is throttled and reports bogus penetration).
// In the page: await import('/tools/mixcheck.js'); mixCheck('mx', 4242)  → window.mixLog, mixDone
// One pair or a few: mixCheck('mt', 4242, [['volants', 'anemone']])
const PARENTS = ['anemone', 'straws', 'helix', 'pompom', 'dendrite', 'medusa', 'urchin', 'chenille', 'arche', 'volants', 'ecailles', 'trompe'];

window.mixCheck = async (prefix, seed, pairs = PARENTS.flatMap((a) => PARENTS.map((c) => [a, c]))) => {
  const d = window.creatureDebug;
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  document.querySelector('.cm-ui')?.style.setProperty('display', 'none');
  window.mixLog = [];
  window.mixDone = false;
  for (const [a, c] of pairs) {
    Object.assign(d.params, { seed, variety: 1, palette: 'auto', archetype: a === c ? a : 'hybride', parents: a === c ? null : [a, c] });
    let err = null;
    const t0 = performance.now();
    try {
      d.regenerate();
    } catch (e) {
      err = String(e);
    }
    const ms = Math.round(performance.now() - t0);
    let pen = 0;
    for (let i = 0; i < 40; i++) {
      await frame();
      if (i > 20) pen = Math.max(pen, d.creature().physics.maxPenetration ?? 0);
    }
    await d.capture(`${prefix}-${a}-${c}`);
    const info = a === c ? null : window.hybridInfo;
    window.mixLog.push({ a, c, ms, err, pen: +pen.toFixed(4), info: info && { form: info.form, layout: info.layout, coats: info.coats, frills: info.frills, u: info.u } });
  }
  window.mixDone = true;
  return window.mixLog;
};
