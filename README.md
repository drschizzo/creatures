# Creature Machine

Procedural creatures rendered in real time with three.js (WebGL): a body covered by a coat of hundreds to thousands of small elements that sway in the water, in the spirit of macro shots of soft corals and polyps.

Live: https://drschizzo.github.io/creatures/

## Run

```bash
npm install
npm run dev
```

`npm run build` type-checks and builds to `dist/`. Pushing to `main` deploys `dist/` to GitHub Pages (`.github/workflows/pages.yml`).

## Controls

- **Dock** (bottom): every creature crosses two archetypes, the **body** of one and the **coat** of the other (the same one twice: the pure archetype). Each has a menu and a lock: **New** (**Space**) draws again what is not locked; ⇄ (**X**) swaps body and coat. Then the palette. · **← →**: coat · **↑ ↓**: palette · **hover**: brush the coat · **click**: focus on a point and send a ripple through the coat · **H**: show or hide the interface. The icons bottom right save a still, open the advanced settings (lil-gui) and the help.
- Each new seed reshapes its creature beyond its type's usual build (`Builder.trait`: proportions, counts, which parts it has, the sliders' values). Links without `v=1` and the film shots build with `variety` 0, exactly as before.
- **P**: path-traced still of the current pose (WebGPU, not real time)
- URL hash `#seed=7&type=anemone&palette=cobalt` reproduces a creature (`&lock=body,coat`: the slots kept)
- "Exporter PNG (x2)" saves a high-resolution image

Types: `anemone`, `straws`, `helix`, `pompom`, `dendrite`, `medusa`, `urchin`, `chenille`, `arche`, `volants`, `ecailles`, `trompe`, `hybride` (a cross of two of the others: `#type=hybride&mix=helix,anemone`;
with variety > 0, a quarter of the auto seeds are hybrids). The interface no longer draws `auto`: a new creature
draws its body and coat itself (`newCreature` in `main.ts`, 12 % pure) and names them in the link.

## How it works

One wave field moves the body and the roots of the elements, computed identically in the shader and on the CPU. One element in eight is a simulated guide (a damped spring pushed by the current); the others follow the guides around them and add a small sway of their own. Elements are then kept apart as capsules, and the shader bends each one from its root to where the physics put its tip.

| File | Role |
| --- | --- |
| `src/creature/` | The creature types (`archetypes/`, one file each), the scatter of elements (`builder.ts`, `fit.ts`), element kinds and materials (`kinds.ts`) |
| `src/primitives.ts`, `src/geometry.ts` | Element shapes (lathes) and bodies (tubes, blended balls, sheets) |
| `src/physics.ts` | Coat dynamics: guides, followers, contacts |
| `src/motion.ts`, `src/waves.ts` | Gait, travel; the wave and the lean of the coat (uniforms and vertex shader) |
| `src/flesh.ts` | Material: subsurface scattering, light through the flesh, irregularity of the skin |
| `src/bake.ts` | Per-element baked sky visibility and colour bounce |
| `src/post/` | One pass per file: G-buffer, scene, screen-space GI, subsurface blur, depth of field, suspended particles, grain and grade |
| `src/stage.ts`, `src/studio.ts`, `src/pipeline.ts`, `src/settings.ts` | Renderer, scene, lights, studio environment; the chain of passes; the render settings |
| `src/main.ts` | The current creature, the frame loop, `creatureDebug` console helpers |
| `src/pacing.ts`, `src/ui.ts`, `src/gui.ts`, `src/pointer.ts`, `src/focus.ts`, `src/compare.ts` | Frame pacing, interface, advanced panel, pointer, focus, film-frame comparison |
| `tools/film.js`, `tools/film_edit.py` | Presentation film: clips recorded offline at fixed steps (`film_cast.json`), cut with Pillow + ffmpeg (`film_cut.json`) |
| `tools/` | Image comparison (`compare.py`, `imgdiff.py`, need Pillow), repeatable stills and frame timings (`bench.js`), motion measures |
