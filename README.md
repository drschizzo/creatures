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

- **Space**: new creature · **hover**: brush the coat · **click**: focus on a point and send a ripple through the coat · **H**: show or hide the interface
- **P**: path-traced still of the current pose (WebGPU, not real time)
- URL hash `#seed=7&type=anemone&palette=cobalt` reproduces a creature
- "Exporter PNG (x2)" saves a high-resolution image

Types: `anemone`, `straws`, `helix`, `pompom`, `dendrite`, `medusa`.

## How it works

One wave field moves the body and the roots of the elements, computed identically in the shader and on the CPU. One element in eight is a simulated guide (a damped spring pushed by the current); the others follow the guides around them and add a small sway of their own. Elements are then kept apart as capsules, and the shader bends each one from its root to where the physics put its tip.

| File | Role |
| --- | --- |
| `src/creature.ts` | The six creature types: body, scatter of elements, colours |
| `src/primitives.ts`, `src/geometry.ts` | Element shapes (lathes) and bodies (tubes, blended balls, sheets) |
| `src/physics.ts` | Coat dynamics: guides, followers, contacts |
| `src/motion.ts`, `src/motes.ts` | Gait, travel; suspended particles |
| `src/flesh.ts` | Material: subsurface scattering, wave deformation, bend and irregularity of the elements |
| `src/bake.ts` | Per-element baked sky visibility and colour bounce |
| `src/post.ts` | G-buffer, screen-space GI, subsurface blur, depth of field, grain and grade |
| `src/studio.ts`, `src/main.ts` | Lighting, scene, frame pacing, interface, `creatureDebug` console helpers |
| `src/pathtrace.ts` | Path-traced reference |
| `tools/` | Image comparison (`compare.py`, needs Pillow) and motion measures |
