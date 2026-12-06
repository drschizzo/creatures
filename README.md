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
| `src/creature.ts` | 5 archetypes (`anemone`, `straws`, `helix`, `pompom`, `dendrite`): body + Poisson-disk scatter of elements, colour fields |
| `src/primitives.ts` | Lathe primitives: straw, ruffled trumpet cup, club, bead, coin, bristle (`aGrad` root→tip, `aShade` cavities) |
| `src/geometry.ts` | Body tubes and blobs (outward-facing normals) |
| `src/physics.ts` | Position-based dynamics on element tips: spring to rest, current, choreographed swing (crest ridges opening and closing in a wave), inextensibility, collisions between neighbours, surface constraint |
| `src/motion.ts` | Locomotion: gait wave along the body, travel on a treadmill (attitude, camera lag, water flow over the coat), suspended motes |
| `src/flesh.ts` | `MeshPhysicalMaterial` + subsurface scattering + wave deformation shared by colour, shadow and G-buffer |
| `src/bake.ts` | Per-element baked lighting: sky visibility and one colour bounce, near field (neighbouring capsules) and far field (occupancy grid: shadowed folds) |
| `src/post.ts` | G-buffer (depth + normals), screen-space GI with visibility bitmask (AO + one bounce + backdrop translucency), screen-space subsurface blur, depth of field with bokeh, grain / vignette / chromatic aberration |
| `src/studio.ts` | Studio environment (large soft box, rim strips, cyclorama) for image-based lighting |
| `src/shots.ts` | Reference shots for the comparison mode (creature, camera, lighting overrides) |
| `src/main.ts` | Scene, soft-box key (4 shadow-casting samples), SMAA, autofocus (G-buffer depth), GUI, `creatureDebug` console helpers |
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

One wave field (sum of travelling sines, weighted by the distance to an anchor) moves the body **and** the roots of the elements, computed identically on the GPU (GLSL) and the CPU (physics). Each element's tip is a simulated particle: it follows the current and its spring. Each flexible element is a capsule following its drawn profile (stalk, bell, ball); capsules collide with their neighbours and with the rigid elements (beads, coins), so nothing passes through anything else. The shader turns each element rigidly about its root so that the drawn shape is exactly the capsule that was collided. At construction, rigid spheres are shrunk to their free space, and elements crossing near the root (where no motion can separate them) are removed.
