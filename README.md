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

- **Dock** (bottom): a creature is composed of a **body** (its overall shape: Cluster, Lobes, Globes, Pebble, Chain, Serpent, Spiral, Arch, Star, Coral, Club, Trunk, Sheet; most bodies count something, their buds, arms, balls, bends or turns: − + beside the body sets how many, the number again draws it; **+ trunk** grows the trompe's hollow ribbed bell, bare but for a fringe of rods round its rim, on any body but the trunk and the club; click its name for a solid neck coated like the rest, × to take it off) and one to three kinds of **element** grown on it (Tubes, Cups, Cup heap, Ball stalks, Stacked discs, Frills, Fingers, Beads, Spines, Fur, Rods, Scales), see `src/creature/mix/catalog.ts`. Click an element to replace it, × to take it off, + to add one; changing a part rebuilds the same seed in the same colours. **Layout**: how the elements share the body (Crowns, Patches, Bands, Sides, Ends, Parts; Auto lets each creature draw one that suits its body; those that do not fit are greyed). Body and elements each have a lock: **New** (**Space**) draws again what is not locked. The film's own specimens are apart (first icon bottom right). · **← →**: body · **↑ ↓**: palette · **hover**: brush the coat · **click**: focus on a point and send a ripple through the coat · **H**: show or hide the interface. The other icons bottom right save a still, open the advanced settings (lil-gui) and the help.
- Each new seed reshapes its creature beyond its type's usual build (`Builder.trait`: proportions, counts, which parts it has, the sliders' values). Links without `v=1` and the film shots build with `variety` 0, exactly as before.
- **P**: path-traced still of the current pose (WebGPU, not real time)
- URL hash `#seed=7&type=anemone&palette=cobalt` reproduces a film specimen, `#seed=7&body=star&el=cups,frills` a composed creature (`&layout=bands`: the layout asked for; `&n=6`: how many of what the body counts; `&trunk=hollow` or `&trunk=solid`: a trunk on the body; `&lock=body,elements`: the parts kept)
- "Exporter PNG (x2)" saves a high-resolution image

Types (the film's specimens): `anemone`, `straws`, `helix`, `pompom`, `dendrite`, `medusa`, `urchin`, `chenille`, `arche`, `volants`, `ecailles`, `trompe`; and `hybride`, a composed creature (`body`, `el`; the first crosses' links `#type=hybride&mix=helix,anemone` still open, as the first archetype's body with both archetypes' elements). With variety > 0, a quarter of the `auto` seeds are composed; the interface never draws `auto`: a new creature draws its body and elements itself (`newCreature` in `main.ts`: one, two or three elements, 15 / 60 / 25 %).

## How it works

One wave field moves the body and the roots of the elements, computed identically in the shader and on the CPU. One element in eight is a simulated guide (a damped spring pushed by the current); the others follow the guides around them and add a small sway of their own. Elements are then kept apart as capsules, and the shader bends each one from its root to where the physics put its tip.

Each body has its own way of getting about (`src/gaits.ts`): a bell or a head with drooping arms swims by **jet** (the contraction is its stroke: a kick, then it coasts), a coiled tube **screws** itself along by turning about its axis, buds, balls and smooth masses are **rowed by their coat** (every element beats, fast back and slowly forwards, in waves running over the body), a wide sheet **ripples its margins** (its midline still, waves running back along both edges), a chain of balls **contracts ring after ring** from its head down, a head on a stalk swims **like a tadpole**, an arch **claps** its legs together, a coral **rows** with its branches, and the serpent keeps undulating. Everything swims in open water: what stood on a foot lets go of it (the film's reference shots alone keep their old gait). A head with arms **rows** with them on each stroke of its jet, root to tip, and a trunk's bell closes on each stroke, its fringe of rods sweeping in and out with its wall. On a composed creature what it carries helps: fur, rods or fingers beat like cilia, a hollow trunk's bell jets with each contraction. The travel is integrated from that thrust against the water's drag, so the speed always follows what the body does. The advanced panel's Motion › gait forces one to compare.

| File | Role |
| --- | --- |
| `src/creature/` | The creature types (`archetypes/`, one file each), the scatter of elements (`builder.ts`, `fit.ts`), element kinds and materials (`kinds.ts`) |
| `src/primitives.ts`, `src/geometry.ts` | Element shapes (lathes) and bodies (tubes, blended balls, sheets) |
| `src/physics.ts` | Coat dynamics: guides, followers, contacts |
| `src/gaits.ts`, `src/motion.ts`, `src/waves.ts` | Each body's gait (jet, screw, ciliary beat…), travel by thrust and drag; the wave and the lean of the coat (uniforms and vertex shader) |
| `src/flesh.ts` | Material: subsurface scattering, light through the flesh, irregularity of the skin |
| `src/bake.ts` | Per-element baked sky visibility and colour bounce |
| `src/post/` | One pass per file: G-buffer, scene, screen-space GI, subsurface blur, depth of field, suspended particles, grain and grade |
| `src/stage.ts`, `src/studio.ts`, `src/pipeline.ts`, `src/settings.ts` | Renderer, scene, lights, studio environment; the chain of passes; the render settings |
| `src/main.ts` | The current creature, the frame loop, `creatureDebug` console helpers |
| `src/pacing.ts`, `src/ui.ts`, `src/gui.ts`, `src/pointer.ts`, `src/focus.ts`, `src/compare.ts` | Frame pacing, interface, advanced panel, pointer, focus, film-frame comparison |
| `tools/film.js`, `tools/film_edit.py` | Presentation film: clips recorded offline at fixed steps (`film_cast.json`), cut with Pillow + ffmpeg (`film_cut.json`) |
| `tools/` | Image comparison (`compare.py`, `imgdiff.py`, need Pillow), repeatable stills and frame timings (`bench.js`), motion measures |
