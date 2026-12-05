# Pixel-perfect against the film — working notes and handoff

Goal: make the three.js render of each reference shot match the frame from the film
(https://x.com/_florianbaumann/status/2128806626711027799) as closely as possible — shapes,
materials (specular, subsurface scattering), lighting and framing — while keeping the wave
animation and **zero visible interpenetration** between meshes. Constraints from the owner:
three.js only (no video generation or AI post-processing), real-time, realistic physics.

Read `README.md` first for the architecture. This file is the iteration log and the method.

## The loop

1. `npm run dev` (Vite; any port). Open `http://localhost:<port>/#ref=crest` or `#ref=straws`.
   Shot mode fixes the creature (seed, archetype, palette), the camera and lighting overrides
   from `src/shots.ts`, forces a 16:9 viewport and overlays the reference frame with a wipe.
   **C** cycles wipe → reference only → render only; **H** hides the GUI.
2. Capture the render to disk from the page (dev server only):
   ```js
   await creatureDebug.capture('crest')   // → captures/crest.png
   ```
3. Compare:
   ```bash
   python3 tools/compare.py public/ref/crest.png captures/crest.png --diff captures/crest-diff.png
   ```
   Prints tone percentiles, backdrop samples, colour families (orange / green / purple / white)
   and the mean absolute difference; `--diff` writes reference | render | 3× difference.
   Look at the diff sheet: numbers say *how much*, the sheet says *where*.
4. Check physics after every shape change, **with the tab in the foreground** (a background tab
   is throttled and reports bogus penetration and timings):
   ```js
   const d = creatureDebug, p = d.creature().physics;
   ({ ms: d.physicsMs(), pen: p.maxPenetration, n: p.count, worst: p.worst })
   ```
   `pen` is the worst capsule overlap (world units) of the last step. Keep it ≲ 0.003
   (≈ 5 % of a straw radius). `worst` gives the pair and where along each (s, u ∈ [0, 1],
   0 = root): s or u ≈ 0 means a root-region contact, which the solver ignores by design
   (w < 0.04) and must be prevented at construction instead.
5. `npm run build` must pass (tsc + vite).

Useful knobs at runtime: `creatureDebug.render` (lighting, AO, DOF), `creatureDebug.sss`
(global subsurface uniforms), `creatureDebug.physicsSettings`. Changing `render.*` takes effect
on the next frame; shots can override `render` per shot in `src/shots.ts`.

## Where things stand (2026-12-05, fourth session)

### Rendering (all shots)

- **Screen-space GI with a visibility bitmask** (`BitmaskGIPass` in `src/post.ts`, after Therrien
  et al. 2023 — the successor of GTAO, which it replaces): 3 slices × 2 sides × 6 steps at half
  resolution, 32 angular sectors, surfaces of finite thickness; gives ambient visibility and one
  bounce of the lit colour of everything on screen. Depth/normal-aware blur, depth-aware
  upsample. No albedo buffer: the pixel's own hue stands in for it. Knobs: `render.ao`,
  `render.gi`, `render.giRadius`, `render.giThickness`.
- **Backdrop translucency** (same pass): parts standing in front of the backdrop receive its
  light, tinted by their own colour, in proportion to how much backdrop surrounds the pixel
  (`render.backlit`). This is the soft see-through look of the straws that stick out of the rim.
- **Baked GI per element** (`src/bake.ts`): near field (rays against ≤ 40 neighbouring
  capsules: crevices, one bounce) and now a **far field** (the same rays marched through a
  coarse occupancy grid of all elements, absorbing light and returning the cells' colour):
  this is what darkens whole folds between facing walls. `render.directOcc` sets how much of
  it also dims the direct light (0.45 by default, 0.9 in the straws shot).
- **Soft box key**: 4 shadow-casting spots on a rectangle (`render.keySize`), 2048 maps.
- **Screen-space subsurface** (`SubsurfacePass`): separable, per-channel width, depth-aware.
- **Glassy beads** (`bubble` option of `makeFlesh`): see-through core, bright rim, light
  gathered on the far side. Subtle at the current pearl size.
- **Blinking bright pixels**: every colour sample is bounded (2.2) before the multisample
  resolve, and an SMAA pass runs on the final image (the depth-aware passes work from one depth
  sample per pixel and undo the MSAA on silhouettes). `tools/flicker.py straws` (captures two
  simulation steps apart) went from 5 842 to 2 613 flagged pixels over 3 frame pairs; the count
  includes genuine motion of thin edges, so it is a relative measure. Not yet judged by eye
  in motion.
- **Light through the material** (`sssCrossed` in `src/flesh.ts`, translucent shadow maps):
  the key's shadow maps tell how deep behind the lit surface a fragment lies; the light that
  crossed that thickness (`exp(−density·δ)`, red further than blue) is added on the far side and
  in the element's own shadow. three r187 binds PCF maps as `sampler2DShadow` (comparison only,
  no raw depth), so the thickness is bracketed with 8 comparison lookups at growing offsets
  towards the light (0.006 → 0.4 world units) per spot. Knobs: `sss.uSssThrough` (2),
  `sss.uSssDensity` (14), in the GUI under Rendu. Shadow camera range lives in `SHADOW_RANGE`
  (flesh.ts) because the shader linearises depth with it. A/B: `captures/crest-thru0/1.png`.
  Thin parts in shadow (bristles, cup walls) now glow warm; still not the milky depth of the
  film, where the whole volume scatters.
- **Milky volume** (same file, fourth session, second pass): (1) the diffuse wrap now depends
  on the part's curvature against a scattering distance (`sss.uSssRadius`, 0.06; pre-integrated
  scattering after Penner, curvature from `fwidth` of normal and position): thin stems are lit
  all the way round, cushions keep a terminator; (2) **saturated shadows** (`sss.uSssDeep`,
  1.3): where little light arrives or the baked sky visibility is low, the non-dominant
  channels sink (`hue^(deep·buried)`), so slots between straws go red-orange instead of grey;
  (3) stems, cups, bristles and straws lost most of their clearcoat (roughness 0.5–0.55,
  clearcoat 0.12–0.22): the film's silicone is satin, with almost no highlight on the stems.
  Over-filling (wrap ×1.8, through 2, bristle glow 3) blows the whites out and flattens the
  straws; current values are the toned-down ones. Diffs after this pass: crest
  `[67, 73, 61]` (brighter than the film: whites and lavender too pale), straws
  `[60, 54, 44]`. Penetration: straws max 0.0065 / p95 0.0007, crest max 0.032 / p95 0.0028.
- **Path-traced reference, not real time** (`src/pathtrace.ts`, key **P**, GUI folder "Path
  tracing", `creatureDebug.pathTrace(true)`; `capture()` then saves its canvas):
  three-gpu-pathtracer 0.0.30, which is WebGPU only, in its own canvas over the real-time one.
  The creature is rebuilt from plain InstancedMeshes in its current pose. ≈ 1 sample/s at
  1 494 × 840 with the pane visible; no denoiser. The option "diffusion volumique" turns the
  elements into a scattering medium (transmission 1, mean free path 0.03·√glow, scatter albedo
  0.999, ≥ 16 bounces): it reads as translucent but stays **grey in the shadows and noisy** at
  55 samples, because a random walk cut at 16 bounces counts as absorbed (48 bounces: < 1
  sample per minute). It is not yet a usable target for the materials; the film frames remain
  the reference.
- Frame rate not re-measured this session (performance set aside on the owner's request); last
  figures, before the light-through term and the bristles: crest ≈ 51 fps, straws ≈ 47 fps.
- Still WebGL. A WebGPU/TSL port would bring temporal accumulation (TRAA) for the GI and the
  repository's own nodes; not started.

### Defaults set by the owner (2026-12-05)

The owner tuned the look by hand in the GUI and judged it closer to the film (milkier,
light-filled); these are now the defaults: `gi` 1.78, `giRadius` 0.89, `giThickness` 0.255,
`backlit` 1.18, `directOcc` 0.63, `grain` 0.041, `aberration` 0.002; `uSssAmbient` 0.37,
`uBounce` 1.4, `uSssThrough` 2.51, `uSssRadius` 0.17; motion: `uWaveAmp` 0.53, `uWaveSpeed`
2.11, `physicsSettings.current` 0.54, `stiffness` 0.88. One deviation, agreed: the screen-space
subsurface radius is 0.03 (the owner had 0.062, which smears pearls and cup edges; default was
0.014). Cost: shadows are lifted (p10 crest ≈ 100 vs 42 in the film, straws ≈ 55 vs 11) —
recover contrast with each shot's lighting, not by turning the translucency down. Do not
revert these without asking.

### Per-shot lighting after the owner's defaults (2026-12-05)

Contrast is recovered in `src/shots.ts`, leaving the milky defaults alone: low ambient, full
shadow and occlusion, stronger key. Crest: `environment` 0.2, `keyLight` 10.5, `ao` 1.3,
`keySize` 1.6, `shadow` 1.0, `directOcc` 0.95 → tones `[57,129,175,198,224,243]` vs film
`[42,113,148,194,222,241]` (was p10 102). Straws: `environment` 0.06, `keyLight` 17, `ao` 1.5,
`shadow` 1.0, `directOcc` 1.0 → `[26,58,105,154,185,212]` vs film `[11,52,133,184,202,214]`
(was p10 49); mid-tones are now too dark (105 vs 133): the film's lit faces are pale cream,
ours stay saturated orange. Mean abs diff: crest `[75, 78, 67]`, straws `[61, 55, 47]`.
A raking key (`keyX` −6, `keyY` 5) matches the crest's p10 (39) but streaks the stems; not kept.
`capture()` silently refuses names with capitals.

### Crest — `#ref=crest` (film 0:03, `buildCrest` in `src/creature.ts`)

Built: thick tube (R = 1) quilted with 5 rounded-rectangle cushions around, courses shifted by
2/5 of a cell like bricks. Pearls (rigid beads, up to three layers) cover the cushions. From
under the edge of each cushion a row of stems fans out along the body: long on one side
(0.54), short on the other (0.26), medium at the ends, in two tiers so the cups shingle.
Between two cushions the long row of one and the short row of the other face each other and
mesh: **two rows per ridge**. `trumpet()` is swept along a bent spine (the cup tips up, its
centre back on the capsule axis). 642 stems (of 720), 7 726 pearls, and 3 829 short white
**bristles** filling the body between cushions and under the cup rows (the film's small white
stems; there is no bare body left). Camera moved in to a close-up (`[0.55, 0.62, 2.1]` →
`[-0.05, 0.22, 0]`, fov 20).

**Choreography**: each stem carries a `swing` vector and a `phase` (physics.ts); its rest pose
lifts about the root by `smoothstep(0.5 + 0.5 sin(phase − t))`, the phase being a smooth
function of the position of its ridge (arclength / wavelength + 2 × angle). Facing rows share
the phase, so ridges close and part in a wave travelling along the tube
(`physicsSettings.swing`, `.swingSpeed`); the random current is turned down to 0.2 for them.
See `captures/crest-anim.png` (`tools/sheet.py crest` after capturing `crest-t0..3`).

Last measurements (ref vs render): tones `[42,113,148,194,222,241]` vs
`[70,118,160,188,222,236]`; purple hue 254° vs 262°, saturation 0.34 vs 0.36, value 0.41 vs
0.46; whites 211 vs 199 (those from the third session, not redone). Fourth session: mean abs
diff `[66, 70, 61]` with the close-up; penetration over 6 s after 2 s of settling: median
0.0006, p95 0.0031, **max 0.019** (regression since the bristles: 12 000 elements, some pairs
not resolved in the pass budget — to fix); physics ≈ 8.5 ms per step.

Fourth session, ridge pass: cushions twice as puffy (`HUMP` 0.27), stems longer and wider
(`LONG` 0.66, `MED` 0.38, `SHORT` 0.3, cup width 0.25, pitch 0.1, second tier lifted 0.4 rad),
cups bell-shaped with a thick rounded lip instead of pointed petals (`trumpet()`: wall 0.1,
flare exponent 1.7, axial lobes 0.07), camera in profile on the upper flank
(`[1.3, 0.75, 2.2]` → `[0.1, 0.55, 0]`). Counts: 517 stems (of 570), 9 256 pearls, 3 468
bristles. Penetration over 5 s after 2 s of settling: **max 0.0004, p95 0.0001** (was 0.03).
Two fixes: `pruneFlexible` keeps a 0.7 × radii berth between elements of different kinds
(bristles standing by a stem's root had nowhere to go), and populations under 4 500 elements
get 10 solver passes (physics ≈ 14 ms per step; the second-tier cups landed on their
neighbours' shafts with 4). Mean abs diff `[74, 79, 65]`: worse than before although the
picture is structurally closer, because the layout does not line up with the film frame —
the pixel diff only becomes meaningful once the composition matches.

Fourth session, **mound pass** (supersedes the layout described above): each cell is now a
tall mound (`HUMP` 0.34, cosine flank from e = 0.3 to `FOOT` = 1.3; `Au = 0.41 D`, `Av = 0.46`)
with a cap of pearls on top (e < `CAP` = 0.68) and a **skirt of stems down its flank**: roots
shoulder to shoulder on the rim of the cap, a second ring rooted 0.2 lower in the gaps the first
leaves as it fans out, cups reaching the valley (e ≈ 1.3) where the skirts of neighbouring
mounds meet in two facing rows; same choreography. Stems are paler (`lerp(p2, white, 0.55)`),
mint for longer (`gradRange [0.45, 0.9]`). Bristles only remain where no cup hangs
(e > `FOOT` + 0.16, 1 139 of them, 0.07–0.12 long): under the cups they showed through the cup
floors, and a cup pressed on a bristle root cannot be separated (pen 0.07). Cross-kind pruning
berth is 1.6 × radii. Counts: 472 stems (of 480), 7 539 pearls. Penetration over 5 s after 2 s:
**max 0.0029, p95 0.0006**; physics ≈ 5.4 ms. Mean abs diff `[68, 70, 60]`.

Fourth session, **pleat pass**: the second ring of roots is gone. One ring on the rim of the
cap (pitch 0.092), and the stem itself widens from root to neck (`trumpet()`: radius
0.17 → 0.27 linearly) at the rate the fan opens (× 1.9 from `CAP` to `FOOT`), so neighbours
stay in contact all the way down: a pleated skirt. Every other stem stops at 0.9 of the reach
and rides 0.22 rad higher. The collision shaft is thinner than the drawn one (0.14 vs
0.17–0.27 of the width) so that roots are not pruned: **neighbouring shafts are drawn fused
along their sides on purpose** (as in the film); this overlap is not seen by
`maxPenetration`. 510 stems kept of 510; penetration over 6 s after 2 s: max 0.0028, p95
0.0005; physics ≈ 6 ms. Mean abs diff `[68, 70, 60]`.

Biggest remaining gaps (see `captures/crest-pair.png`):
1. **Composition and scale.** The film frame shows three mounds on a diagonal, larger in
   frame, heaped high with pearls, skirts overlapping the next mound; ours shows one mound
   and a half with open valleys. Match the framing before trusting the pixel diff.
2. **Cups.** Film: large (twice the stem pitch), thick wavy lips, dark plum inside, crowding
   into a continuous ridge. Ours: smaller, pointed lobes, bluish, spaced out.
3. **Stems.** Film: thick, touching side by side, milky mint with a glow; ours are thinner
   with gaps, and the bare body reads as a white band between facing rows when they part.
4. **Pearls.** Film: tiny glassy bubbles of varied size, heaped high. Ours: matt, regular.
5. **Shadows.** p10 70 vs 42: no deep shadow under the ridges yet.

### Straws — `#ref=straws` (film 0:55, `buildStraws` in `src/creature.ts`)

Built: 5 hollow lobed columns standing close together (fused into one mass), straws 0.078
apart on the outer wall, over the rim and down 1.7 inside the hollows; narrow zig-zag teal
bands; creamy rims; inner walls dark orange. 5 636 straws (of 7 314 placed).

Last measurements: tones `[11,52,133,184,202,214]` vs `[34,67,111,153,184,211]`; orange hue
29.7° vs 30.3°, saturation 0.65 vs 0.79, value 0.66 vs 0.56; whites 196 vs 175; mean abs
diff `[60, 56, 48]`; penetration over 12 s: max 0.0076, p95 0.0012, median 0.0002 (rare
tip-to-tip peaks above the 0.003 target); physics ≈ 7.6 ms (4 passes).
Fourth session (light-through term on): mean abs diff `[59, 55, 47]`; penetration over 6 s
after 2 s of settling: median 0.0003, p95 0.0011, max 0.012; physics ≈ 8.0 ms.

Biggest remaining gaps (see `captures/straws-pair.png`):
1. **Fold shadows.** Now present (far-field bake + `directOcc`) but much weaker than the
   film's near-black folds: p10 34 vs 11. The film's sheets are thin and separated by deep
   slots; ours are fat columns pressed together, so there are few real folds to shade.
   Rebuild the walls as thin wavy ribbons (curve in plan, extruded up).
2. **Hollows.** The inner wall still shows (dark orange) where inner straws were pruned.
3. **Fringe.** Film rims are a thick creamy fringe, lighter than the rest; ours is the same
   orange as the wall (whites 175 vs 196), and too saturated.
4. **Backdrop translucency** is in but subtle; the film's is clearest on the fringe.

## Lessons learned (keep these)

- Measure, don't eyeball: `tools/compare.py` + the diff sheet after every change.
- Changing only the `#ref=` hash does not rebuild the creature: change the query string too
  (`?c=N#ref=straws`) or the capture is still the previous shot.
- Max penetration must be read after ≈ 2 s of settling and with its p95: the first frames
  after a build always peak.
- three-gpu-pathtracer ≥ 0.0.30 only ships a WebGPU tracer; Vite reloads the page the first
  time it is imported (dependency optimisation). Its volume scattering spends one bounce per
  scatter event, so a dense medium needs many bounces or it turns grey.
- PCF shadow maps cannot be read as depth in r187 (`sampler2DShadow`); anything that needs the
  occluder distance has to ask several comparison questions or render its own depth target.
- Element counts collapse silently when construction pruning is too aggressive; always look at
  `physics.count` next to `pen`.
- `pruneFlexible` removes the **smaller** of two capsules that cross or nearly touch in their
  root region (min(s, u) < 0.3); a tip resting near another's root gets a wider berth (1.4 ×
  radii) because sway would push it in. Spacing between roots must exceed the sum of root
  radii or whole populations get pruned.
- Exposure stays at 1 so the backdrop matches the painted colour; level is carried by the lights.
- Per-material translucency (`glow`) lets one shot's materials go milky without touching others;
  per-shot `render` overrides do the same for lighting.
- Screenshot-based capture via the browser pane works too (zoom on [0,0,800,450] after **H**
  and **C** twice), but `creatureDebug.capture()` is exact and scriptable.
- `tools/cmp.sh <shot>` runs the comparison and also writes `captures/<shot>-pair.png`
  (reference | render) — the quickest thing to look at. `creature().counts` gives placed / kept
  per kind after pruning.
- `THREE.MathUtils.smoothstep(x, min, max)` returns 0 when min > max: write falling ramps as
  `1 - smoothstep(x, lo, hi)`.
- Tightly packed fans jam: when the collision capsule of a head is wider than the root pitch
  allows, the solver throws stems far from rest (check the tips' deviation from rest, not only
  `pen`). The cup's collision radius is the bell without its ruffle (0.42 × width), and
  populations under 1 500 elements get 12 solver passes.
- A hidden browser pane throttles `requestAnimationFrame` to ≈ 2 fps: frame rate, timings and
  penetration are only valid with the pane visible (`document.hidden` stays false either way).
  Penetration must be sampled over several seconds — it peaks with the wave phase.
- Dragging in the page orbits the camera: reload before `capture()` if anyone touched it.
- Shader NaNs show as black discs after the blur passes: no `pow` of a negative, clamp HDR
  inputs.
- Capturing and measuring must not depend on the pane being visible: advance the simulation by
  hand (`waves.uTime.value += 1/60; creature().physics.step(1/60)` in a loop, with
  `render.animate = false`), then `capture()`. Frame rate is the only number that needs the
  pane in view.
- The drawn stem of `trumpet()` leaves its root below its straight capsule axis (it bows before
  curling up): give the axis ≈ 0.4 rad of elevation and lift the root, or half the stem is
  buried in the body and the fans look short.
- A long stem whose tip ends near the root of a facing short stem gets pruned (tip-near-root
  margin). Fit the lengths to the gap between cushions: long reach + short reach ≈ gap.
- `tools/flicker.py <shot>` counts isolated pixels that jump between captures; use it before
  and after touching anything that produces highlights or edge filtering.
