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

- **Space**: new creature · **click**: focus on a point · **H**: show or hide the interface
- **P**: path-traced still of the current pose (WebGPU, not real time)
- URL hash `#seed=7&type=anemone&palette=cobalt` reproduces a creature
- "Exporter PNG (x2)" saves a high-resolution image

Types: `anemone`, `straws`, `helix`, `pompom`, `dendrite`, `medusa`.

## Comparison with the reference film

`#ref=straws` and `#ref=anemone` reproduce two shots of the film the project is matched against (fixed creature and camera, 16:9), with the reference frame shown behind a vertical wipe; **C** cycles reference / render / wipe. The frames are in `public/ref`, the shots in `src/shots.ts`.

The method, the measurements and the open gaps are in [docs/PIXEL-PERFECT.md](docs/PIXEL-PERFECT.md).

## How it works

One wave field moves the body and the roots of the elements, computed identically in the shader and on the CPU. One element in eight is a simulated guide (a damped spring pushed by the current); the others follow the guides around them and add a small sway of their own. Elements are then kept apart as capsules, and the shader bends each one from its root to where the physics put its tip.

| File | Role |
| --- | --- |
| `src/creature.ts` | The six creature types: body, scatter of elements, colours |
| `src/primitives.ts`, `src/geometry.ts` | Element shapes (lathes) and bodies (tubes, blended balls, sheets) |
| `src/physics.ts` | Coat dynamics: guides, followers, contacts |
| `src/motion.ts` | Gait, travel, suspended particles |
| `src/flesh.ts` | Material: subsurface scattering, wave deformation, bend and irregularity of the elements |
| `src/bake.ts` | Per-element baked sky visibility and colour bounce |
| `src/post.ts` | G-buffer, screen-space GI, subsurface blur, depth of field, grain and grade |
| `src/studio.ts`, `src/main.ts` | Lighting, scene, frame pacing, interface, `creatureDebug` console helpers |
| `src/pathtrace.ts` | Path-traced reference |
| `tools/` | Reference-versus-render metrics (`compare.py`, needs Pillow) and motion measures |
