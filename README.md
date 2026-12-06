# Creature Machine

Procedural "creatures" in three.js (WebGL), in the spirit of the macro shots of soft corals and polyps: a body covered by a coat of hundreds to thousands of small elements, rendered in real time with no post-generated video.

```bash
npm install
npm run dev
```

## Controls

- **Space**: new creature · **click**: focus on a point · **H**: show/hide the interface
- URL hash `#seed=7&type=anemone&palette=cobalt` to reproduce a creature
- "Exporter PNG (x2)" for a high-resolution image
- **Comparison with the film**: `#ref=straws` or `#ref=anemone` reproduces a shot (fixed creature, camera, 16:9) with the reference frame revealed by a vertical wipe; **C** cycles reference / render / wipe. Frames are in `public/ref`, shots in `src/shots.ts`.
- **Measuring**: `await creatureDebug.capture('anemone')` in the page saves the render to `captures/anemone.png` (dev server only); `python3 tools/compare.py public/ref/anemone.png captures/anemone.png --diff captures/anemone-diff.png` compares it with the frame. The method, the current state and the open gaps per shot are in [docs/PIXEL-PERFECT.md](docs/PIXEL-PERFECT.md).

## Architecture

| File | Role |
| --- | --- |
| `src/creature.ts` | 6 archetypes (`anemone`, `straws`, `helix`, `pompom`, `dendrite`, `medusa`): body + Poisson-disk scatter of elements, colour fields |
| `src/primitives.ts` | Lathe primitives: straw, ruffled trumpet cup, club, bead, coin, bristle (`aGrad` root→tip, `aShade` cavities) |
| `src/geometry.ts` | Body tubes and blobs (outward-facing normals) |
| `src/physics.ts` | Coat dynamics: one element in eight is a simulated guide (damped spring to rest, current, drag), the others follow their nearest guides; then contacts between neighbouring capsules and with rigid elements, length and surface constraints |
| `src/motion.ts` | Locomotion: gait wave along the body, travel on a treadmill (attitude, camera lag, water flow over the coat), suspended motes |
| `src/flesh.ts` | `MeshPhysicalMaterial` + subsurface scattering + wave deformation, soft bend and organic irregularity of the elements, shared by colour, shadow, depth prepass and G-buffer |
| `src/bake.ts` | Per-element baked lighting: sky visibility and one colour bounce, near field (neighbouring capsules) and far field (occupancy grid: shadowed folds) |
| `src/post.ts` | G-buffer (depth + normals), screen-space GI with visibility bitmask (AO + one bounce + backdrop translucency), screen-space subsurface blur, depth of field with bokeh, grain / vignette / chromatic aberration |
| `src/studio.ts` | Studio environment (large soft box, rim strips, cyclorama) for image-based lighting |
| `src/shots.ts` | Reference shots for the comparison mode (creature, camera, lighting overrides) |
| `src/main.ts` | Scene, soft-box key (4 shadow-casting samples), SMAA, autofocus (G-buffer depth), frame pacing and adaptive resolution, GUI, `creatureDebug` console helpers |
| `tools/compare.py` | Reference vs render metrics and diff sheet (needs Pillow) |
| `tools/sheet.py`, `tools/flicker.py` | Contact sheet of animation captures; count of blinking pixels between captures |
| `tools/jerk.js` | In-page measure of how abrupt the coat's motion is (velocity jumps of the tips, pops per second) |
| `tools/families.py`, `tools/fitgrade.py` | Colour populations of a frame; fit of a shot's ASC-CDL grade to the reference |
| `tools/cmp.sh` | `tools/cmp.sh <shot>`: compare + side-by-side `captures/<shot>-pair.png` |
| `vite.config.ts` | Dev endpoints `/__ref` (store frames) and `/__capture` (store renders) |

### Path-traced reference (not real time)

Key **P** (or the "Path tracing" folder) freezes the creature in its current pose and path
traces it with three-gpu-pathtracer on WebGPU, in a canvas over the real-time one; samples
accumulate for as long as it stays on and "Exporter PNG" saves that canvas. `src/pathtrace.ts`
rebuilds the scene from plain meshes and materials. The volume-scattering option is
experimental (noisy, too dark in shadows).

The real-time flesh shader gets its translucency from the key's shadow maps instead
(`sssCrossed` in `src/flesh.ts`): thickness crossed by the light → light let through.

### Motion

One wave field (sum of travelling sines, weighted by the distance to an anchor) moves the body **and** the roots of the elements, computed identically on the GPU (GLSL) and the CPU (physics). One element in eight is a guide whose lean is simulated (it follows the current and its spring); the others take the lean of the guides around them. Each flexible element is then a capsule following its drawn profile (stalk, bell, ball); capsules collide with their neighbours and with the rigid elements (beads, coins). The shader leans each element from its root so that its tip lands where the physics put it, bending it on the way like a rod held at its root, and gives it a slight meander and swellings of its own: the head is drawn exactly where it was collided, the shaft within about half a width of it. At construction, rigid spheres are shrunk to their free space, and elements that cross where no lean can part them are removed.

Frames are paced: one is submitted only when the GPU has at most one in hand, at a whole number of display refreshes (60 per second at most), and outside the comparison shots the resolution follows what the GPU can hold (`creatureDebug.pacing`).
