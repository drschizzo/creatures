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

// Composed creatures: every body × every layout with three elements, the twelve elements taken
// in turn (frills and scales included), on one seed. Captures are
// captures/<prefix>-<body>-<layout>.png; window.mixLog gets the same figures as above, plus
// whether every element asked for was laid. Layouts that do not fit a body are skipped.
// In the page: await import('/tools/mixcheck.js'); composeCheck('cx', 4242)
// (Which kinds each element lays: enough to tell one missing.)
const LAID = { straws: ['straw'], cups: ['trumpet'], frills: ['spine'], knobs: ['clubShort'], drums: ['drum', 'bead'], fingers: ['fingerS', 'finger', 'fingerL'], beads: ['bead', 'clubShort', 'clubLong'], spines: ['spine'], fur: ['bristle', 'paddle'], rods: ['rod'], scales: ['scale', 'scaleP', 'scaleK'], heap: ['cup'] };
const BODIES = ['cluster', 'lobed', 'globes', 'pebble', 'chain', 'serpent', 'spiral', 'arch', 'star', 'coral', 'club', 'trunk', 'sheet'];
const LAYOUTS = ['crowns', 'patches', 'bands', 'sides', 'ends', 'parts'];
const TRIPLES = [['straws', 'cups', 'frills'], ['knobs', 'drums', 'fingers'], ['beads', 'spines', 'fur'], ['rods', 'scales', 'heap']];

window.composeCheck = async (prefix, seed, bodies = BODIES, layouts = LAYOUTS, triples = TRIPLES) => {
  const d = window.creatureDebug;
  const { layoutFits } = await import('/src/creature/mix/catalog.ts');
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  document.querySelector('.cm-ui')?.style.setProperty('display', 'none');
  window.mixLog = [];
  window.mixDone = false;
  let turn = 0;
  for (const body of bodies)
    for (const layout of layouts) {
      let elements = triples[turn++ % triples.length];
      if (!layoutFits(layout, body, elements)) elements = triples[turn++ % triples.length];
      if (!layoutFits(layout, body, elements)) continue;
      Object.assign(d.params, { seed, variety: 1, palette: 'auto', archetype: 'hybride', body, elements, layout, parents: null, count: null, trunk: null });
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
      await d.capture(`${prefix}-${body}-${layout}`);
      const info = window.hybridInfo, counts = d.creature().counts;
      // (Which kinds each element lays: enough to tell one missing.)
      const KINDS = LAID;
      const missing = elements.filter((e) => !KINDS[e].some((k) => counts[k]?.kept > 0) || (e === 'frills' && !info.frills));
      window.mixLog.push({ body, layout, elements, ms, err, pen: +pen.toFixed(4), got: info.layout, missing });
    }
  window.mixDone = true;
  return window.mixLog;
};

// Body shapes: each body at its fewest and most (BODIES[…].count), and with a trunk, two elements
// in turn. Captures are captures/<prefix>-<body>-<n|trunk>.png; mixLog as above, plus the count
// the body got and whether the trunk was grown.
// In the page: await import('/tools/mixcheck.js'); shapeCheck('sx', 4242)  (trunks only: …, undefined, (s) => s.trunk)
const PAIRS = [['straws', 'cups'], ['knobs', 'frills'], ['fingers', 'scales'], ['spines', 'drums'], ['beads', 'fur'], ['rods', 'heap']];
window.shapeCheck = async (prefix, seed, bodies = BODIES, keep = () => true) => {
  const d = window.creatureDebug;
  const { BODIES: CATALOG } = await import('/src/creature/mix/catalog.ts');
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  document.querySelector('.cm-ui')?.style.setProperty('display', 'none');
  window.mixLog = [];
  window.mixDone = false;
  let turn = 0;
  for (const body of bodies) {
    const range = CATALOG[body].count;
    const shapes = [...(range ? [{ count: range.min }, { count: range.max }] : []), ...(body === 'trunk' || body === 'club' ? [] : [{ trunk: 'hollow' }, { trunk: 'solid' }])];
    for (const shape of shapes.filter(keep)) {
      const elements = PAIRS[turn++ % PAIRS.length];
      Object.assign(d.params, { seed, variety: 1, palette: 'auto', archetype: 'hybride', body, elements, layout: null, parents: null, count: shape.count ?? null, trunk: shape.trunk ?? null });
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
      const tag = shape.trunk ? shape.trunk : `n${shape.count}`;
      await d.capture(`${prefix}-${body}-${tag}`);
      const info = window.hybridInfo, counts = d.creature().counts, KINDS = LAID;
      const missing = elements.filter((e) => (KINDS[e] && !KINDS[e].some((k) => counts[k]?.kept > 0)) || (e === 'frills' && !info.frills));
      window.mixLog.push({ body, tag, elements, ms, err, pen: +pen.toFixed(4), got: info.layout, count: info.count, trunk: info.trunk, missing });
    }
  }
  window.mixDone = true;
  return window.mixLog;
};
