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
   `pen` is the worst capsule overlap (world units) right now, measured exactly over all pairs
   (heads included) each time it is read. Keep it ≲ 0.003
   (≈ 5 % of a straw radius). `worst` gives the pair and where along each (s, u ∈ [0, 1],
   0 = root): s or u ≈ 0 means a root-region contact, which the solver ignores by design
   (w < 0.04) and must be prevented at construction instead.
5. `npm run build` must pass (tsc + vite).

Useful knobs at runtime: `creatureDebug.render` (lighting, AO, DOF), `creatureDebug.sss`
(global subsurface uniforms), `creatureDebug.physicsSettings`. Changing `render.*` takes effect
on the next frame; shots can override `render` per shot in `src/shots.ts`.

## Where things stand (2026-12-07, twelfth and thirteenth sessions)

**Supple elements (2026-12-08; owner: the elements move too stiffly, they should bend with the
water's drag and their inertia).** Each element used to turn as one rod towards where the physics
put its tip. Now the bend runs along it: `physics.ts` keeps a lagged copy of the guides'
deflection (`whipLag` 0.22 s) and hands each element the difference (field only, so neighbours
arc alike), packed in `iOffset.w`; the shader (`waves.ts`, `uWhip` 1.1, GUI "suppleness") draws
it as a bow 4g(1−g) that way, nil at the root and the tip, normals tilted with it. The contacts
and `maxPenetration` see the bow (`bow()` in `closest` and the sphere test). Measured:
maxPenetration unchanged (spiral seed 972549910: p50 0.0016 / max 0.018 with, 0.0017 / 0.031
without; anemone: p50 0.0032 / max 0.011 with, 0.0038 / 0.012 without); step cost unchanged
(~3.2 ms, 1 169 elements). Bend sizes: median 0.08, p90 0.13 element lengths.
Not judged by the owner yet; the anemone and straws shots were not recompared.

**Scales as a hybrid coat (2026-12-08; owner: "ajoute les écailles comme revêtement des hybrides").**
Ecailles now hands down `scales` (and beads). The clearance machinery of `ecailles.ts` moved to
`creature/shingles.ts` (samples, poses, `clash`, `ShingleField`); Écailles builds bit-identical
instances (matrix hashes of seeds 3, 5, 6 equal before/after). `mix/scales.ts` lays the coat
after all others: each scale points along `Form.flow` (towards a tube's far end, down from a
ball's crown), laid upstream first, kept only where it clears the skin (`Form.skin`, ring-plane
height over tubes — a union of balls bulged at the closing tips and left them bare), every scale
laid, and every other element (capsules at rest + 0.15 of their length to lean, rigid balls).
Each scale is covered by 5 balls (posed half lifted) handed to the physics as statics
(`Builder.statics`) and to the understory as `avoid`: before that, swinging fingers crossed
scale edges by up to 4 cm. Measured: 0 scale crossings (`scaleCheck`, 5 bodies × 5 instants);
`scaleContact` (new, tools/scalecheck.js) 0 finger–scale contacts on ecailles×anemone (was
12–21); drops 5–25 %; maxPenetration 0.0003–0.0015.
Not yet measured with the covers (the tab went to the background): `scaleContact` on
anemone×ecailles, chenille×ecailles, helix×ecailles; physics cost of the extra statics.

**Hybrids (2026-12-08; owner: "prépare les mix entre créatures").** New archetype `hybride`
(`archetypes/hybride.ts`) on two new libraries: `mix/forms.ts` rebuilds each archetype's body
apart (buds, blob, string, coil, star, stalk; each with `probe` → part/along/crown, `open(h)` for
room above a root, `buried` for roots inside another tube) and `mix/coats.ts` its elements as
coats placing one element per site (fingers, spines, fur, straws, beads, rods, cups, heap,
knobs, drums). The mother gives the body, both parents give coats (2, or 3 on sides / parts /
bands), laid in zones: crowns, patches, bands, sides, ends or whole parts, with elements
shortened near zone borders. Unit spacing aims at ~3 800 roots whatever the body. Parents come
from the seed (`seed ^ 0x6a09e667`) or `mix=a,b`; auto picks a hybrid for 25 % of seeds only
when variety > 0 (variety 0 and the shots are unchanged: they name their archetype).
Measured on seeds 1–12: maxPenetration settled 0.0003–0.0018 (seed 11 peaks 0.0041 during the
first second, then ≤ 0.0011); 4 000–26 000 instances; build 0.8–2.5 s, bake 0.16–0.5 s.
Gaps: stars with cups/knobs are the slowest (2.3–2.5 s) and the busiest.

**Hybrids checked cross by cross (2026-12-08; owner: "les mix sont parfois peu cohérents").**
The UI now composes every creature as body × coat (locks, swap; `ui.ts`, `main.ts`).
`tools/mixcheck.js` builds all 144 pairs on one seed (captures + penetration + layout) and
`tools/mixsheet.py` lays them out (`captures/mix-sheet-before.png` / `-after.png`, seed 4242).
What the check found, and the fixes:
- Frills (volants) handed down the urchin's coat (`spines`): Frills × Urchin drew a random third
  coat from neither parent, and 11 pairs of crosses were the same creature. `volants` now hands
  down `frills` (`mix/frills.ts`): the wide pale ruffle and the narrow dark one of the volants,
  along every tube of the body (winding round it) or as a collar under each bud's crown, in the
  frills zone only, over a fuzz of short spines (`COATS.frills`). Part of the body mesh, not
  simulated: every root of any coat within `0.32 × min(height, frill width) + 0.6 × spacing` of a
  frill root is left empty, and the understory too. Frill crosses only use layouts that run along
  the body (no `patches`, no `sides`: those cut the line into scraps or nothing).
- Secondary coats (anemone's straws, pompom's straws, medusa's fingers and beads, chenille's
  spines and cups, ecailles' beads, trompe's rods) were other archetypes' signatures: 11 crosses
  collapsed into their mother (Anemone × Straws = fingers + straws = an anemone). Each archetype
  now hands down its one signature coat, 12 distinct, and a cross is always mother's + father's.
- Bodies were shared within families: anemone / pompom / urchin one `buds`, helix / volants /
  arche a `coil` whose shape (conch, snake, arch) came from the seed, medusa / dendrite one
  `star`, ecailles / trompe one `stalk`; changing the body between them changed nothing.
  `buildForm` now takes the mother: buds with each archetype's own `growLobes` proportions,
  conch / snake / arch per archetype, medusa's head with drooping arms vs dendrite's forked fan,
  trompe's lying body whose neck rises into a bell (`trunk`).
Measured (seed 4242, 144 pairs): before maxPenetration ≤ 0.014 (dendrite×chenille), after ≤ 0.0108 (dendrite×urchin, first second only; settles to 0.001–0.0034 over 400 frames). All 18 frill crosses lay frills; build ≤ 3.9 s (medusa bodies the slowest).
Still open: frills against the swing of long neighbours (fur, fingers) is kept by the clearance
band only, checked by eye, not measured; medusa crosses all read alike at sheet size (flat star,
small coats); pompom crosses show its fur as a lone tuft when the fur zone is one small bud.
Element density was checked and left: u ≈ 0.054–0.1 against 0.04–0.068 in the archetypes.

**Composer (2026-12-08; owner: "choisir parmi une sélection de corps… puis ajouter plusieurs types
d'éléments").** Archetype names are gone from the composer: `mix/catalog.ts` names 12 bodies by
their shape and 12 elements by what they are, each with the specimen it comes from (`source`,
for the favourite palettes). `hybride` builds `params.body` + `params.elements` (1–2,
`MAX_ELEMENTS`; one element covers the whole body); `composition()` turns the old `mix=a,b`
links into the same body + elements, so they still open as they did. The film's specimens are a
list apart (dock shows "Film specimen" while one is up). Editing a part keeps the seed and
freezes the palette. Next steps agreed with the owner: up to 3 elements and a layout choice
(crowns / patches / ends cut in 2 zones only today), then new bodies (sheet, a trunk as an option
on any body) and per-body settings (arms, segments, buds).

**Composer, step 2 (2026-12-08): up to three elements and a layout choice.** `MAX_ELEMENTS` = 3
(random draws: one, two, three elements 15 / 60 / 25 %). `params.layout` (dock "Layout", `#layout=`)
picks the zones; Auto draws among `AUTO_LAYOUTS` of the body's family as before (the draw is always
made, so a seed's other draws keep). `layoutFits` greys what does not work: parts on a single tube
(spiral, serpent, arch) or on the club with three elements (it has two parts), patches with
frills. With three kinds: crowns cut at crown 0.55 / 0.0; patches at the thirds of the noise
measured on the body; bands and ends over the span `along` really has on the body (2nd–98th
percentile; on buds it runs from about 0.3 to 1, and bands or ends cut on the raw value left a
kind out); collars of frills go to the height of each bud most inside the frills zone.
`tools/mixcheck.js` `composeCheck` builds every body × layout with three elements, the twelve
elements in turn, and lists any element asked for and not laid (`tools/mixsheet.py … compose`).
Before the fixes 7 of the first 18 lacked one kind (cluster/lobed/globes in crowns, bands, ends).
After: 68 builds (every body × layout, four triples of elements in turn), no error, every element present on every creature but one (coral in bands with frills: the forked branches cut into bands leave only scraps of frill, so that layout is now refused for coral with frills), maxPenetration ≤ 0.0041, builds 1.9–2.5 s. Open gaps: frills next to tall neighbours only checked by eye; no thumbnails for elements in the popover yet.

### Composer step 3: body shapes (2026-12-08)

New body **Sheet** (mix/forms.ts `sheet`): a thick lobed sheet, thinner to its rounded rim, waving
round its edge, cupped or domed, stood up like a sea fan facing the camera's usual place (edge on it
read as a slab). Its parts are its lobes, its frills run round the rim. Every body but the arch, the
club and the trunk counts something (buds, arms, balls, swellings, bends, turns, branches, lobes:
`BODIES[…].count`, − + in the dock, `#n=`); a **trunk** (`withTrunk`: a neck from the body's highest
outer point curving over into a bell, one more part, its far end) on any body but the trunk and the
club (`#trunk=1`; a new creature draws one one time in five).

Measured (`shapeCheck('sx', 4242)`: each body at its fewest and most, and with a trunk; plus
`composeCheck('cx', 4242, ['sheet'])`): 37 builds, no error, every element present, every count
asked for obtained, every trunk grown, maxPenetration ≤ 0.0024, builds 1.0–3.0 s.
Found on the way: long fur in the sheet's troughs closed in (0.04): the waves are now bounded to a
trough radius of about 1.1 (wave · (waves / R)² ≤ 0.9). Open gaps: the trunk always rises from the
highest outer point (no choice of where); the star with many arms and a trunk is busy; the counts
have no keyboard shortcut.

Trunks, two kinds (owner, 2026-12-08: the trunk was meant hollow, as on the trompe; keep both):
**hollow** (`withHollowTrunk`, the default of + trunk, 12 % of new creatures): the trompe's revolved
profile on a straight axis, ribbed outside, its well rippled and shaded (aOcc) down into the neck,
bare; its mouth turned towards the camera's usual place (straight up, only the outside of the cup
showed); kept out of the form's geometry, the body's elements kept clear by `buried`/`open` and held
off by static spheres down its axis. **solid** (`withTrunk`, 8 %): the coated neck and bell above.
With a trunk the creature is framed at 0.88 (the bell touched the top of the frame).
Measured (`shapeCheck('sx', 4242, undefined, (s) => s.trunk)`, 22 builds): no error, every element
present, every trunk grown as asked, maxPenetration ≤ 0.0023. Open gap: the hollow bell is the
trompe's shape only (no collar, no fringe of rods on its rim).

Owner, 2026-12-08: trunks too long, the hollow one badly joined to the body; frills angular.
- Frills: their folds are drawn on the path's points, and the body's own axes gave 7 to 9 points
  a fold (a collar's 72, a tube's 220): each path is now resampled (Catmull-Rom) to about 24 a fold
  (`densify`, step w · 0.012, at most 1 600 points), the smoothing window and the roots' spacing
  kept at their old lengths.
- Trunks: about 0.45 of the body's size instead of 0.6–0.75. The hollow one rises from where the
  skin already faces its way (the site's score counts the normal against it, and its axis is
  mostly the skin's normal), its foot flares out into the body in the body's colour and closes
  like a bulb inside it, never deeper than the body is thick there (it came through thin sheets).
- Two more layouts refused with frills (the sweep order shifted and met them): the sheet in bands
  (its frills run round the rim, in one ring) and the club in sides (no belly on an upright stalk).
Measured: trunks 22 builds and every composition 74 builds: no error, every element present
(but the two now refused), maxPenetration ≤ 0.0046 (coral, hollow trunk, while settling).
Open gap: the hollow trunk's foot still shows a soft swelling where it meets the coat.

Owner, 2026-12-08: a fringe of rods on the hollow trunk's rim; frills often run through long tubes.
- Fringe: the trompe's, one or two staggered rows of rods round the rim following the flare,
  sized from the neck (rods 0.15 of its radius thick, 0.75–1 long; at the trompe's scale they were
  hairs on a slimmer neck).
- Frills against the coat: a root was kept if it stood far enough from a frill's root line, but a
  collar stands out over the bud below it and the elements there grew up through it. `clear` now
  tests each element's shaft (root to 1.15 × its height along its normal) against the volume the
  frill swings through (balls along each root's outward line, radius w · (0.08 + 0.42 v^1.5) at
  v = 0.1 … 0.9 of its width, in a grid), and the physics gets a coarser set of the same balls
  (`Frills.statics`), so long elements are held off the folds as they move. That measure found
  0.05–0.17 on every bud body with frills before (unseen by maxPenetration, which did not know
  the frills).
- The hollow trunk has no wave branch of its own any more: it shook long elements of the body
  into each other while settling (0.009–0.028 on the spiral); the body's waves carry it.
Measured: 22 trunk builds and 74 compositions: no error, every element present, maxPenetration
≤ 0.0033, now including the frills' balls.

**Écailles rebuilt from scratch (2026-12-08; owner: "écaille qui est vraiment très pauvre").**
The pins-with-discs head on a beaded stalk is gone (`tack` kind and primitive removed, old
`scalecheck` replaced). `archetypes/ecailles.ts` now builds one or more *shoots* (tubes round a
curved axis) clad in scales held by their root:
- Forms by `seed % 7`: cone on a short stem, club on a long stalk, fern crozier (curvature tied
  to girth, r·κ ≈ 0.27, so the coil is a log spiral whose turns clear each other), bunch of 3–5
  cones from one knot. Each shoot ends in a `pearl` where the lattice closes on a point.
- Placement: a Fibonacci lattice per shoot (golden angle round it, equal shares of area along
  it, the shares weighted by the scale size², which follows the girth), so the scales run in the
  crossing parastichies of a pine cone. Scale length = 1.85 × the lattice spacing. Each points
  down the meridian towards the free end, lifted 0.34–0.46 rad (flared at the foot, gathered at
  the tip): it covers the roots of the scales ahead of it.
- Scales: `shingle(ShingleShape)` in `primitives.ts`, three kinds — `scale` (round, nacre),
  `scaleP` (pointed bract), `scaleK` (broad, keeled, pangolin). Thick arched plates, free end
  turned up, pale translucent rim (`lip`). Flap `SHINGLE_FLAP` = 0.1 (lift 0 … 0.2 rad).
- No interpenetration by construction: a scale is kept only if samples of its faces and rim
  clear the skin (distance to the ring through the point, slope-corrected) and enter no
  neighbour's slab nor lie on both sides of it, in seven poses of the lift (both ends of its
  range, in step and out of step by 2.5 × flap × the distance between roots); otherwise sizes
  down to 0.52 are tried, then it is left out: 1.5–4 % of the lattice on single shoots, 14–22 %
  on bunches (mostly inside the neighbouring cones at the junctions). The skin margin is
  relative to the scale (0.012 × length + 2 mm): an absolute 6 mm one dropped 39 % of a cone
  whose scales `variety` had made small.
- Colour, mixed in sRGB (mixing in linear light washed every pattern out to cream): deep tone
  at the foot → main → accent at the tip; a pattern from `spiral` (every 2nd–4th line of the
  parastichy family nearest on the belly), `dipped`, `rings`, `patches`, `rims`; per scale a
  darker root and a pale edge. Palettes now nacre, peach, cobalt, calice, jade.
- Checks: new `tools/scalecheck.js` (independent of the placement: reads the matrices back,
  applies the shader's flap per instance at each instant, tests every pair with the real
  outline) — seeds 1, 2, 4, 5, 6 × five instants: **0 crossings, 0 pearls hit**. It does find
  crossings when the flap is raised ×6 (36–154), and only one contact within 3 % of a scale
  length at the normal flap; with `variety` 1 (seeds 21, 22, 27) also 0. 800–1 500 scales,
  2 600 at most with variety; generation 0.5–1 s (1.8 s for that one); 109 fps on a cone.
  Overview: `captures/ecailles-sheet.png`. Shots untouched in code (anemone `[43.1, 41.1,
  40.9]`, straws `[62.3, 64.8, 65.3]` at this commit; no A/B against the previous one).
- Gaps: the skin test ignores the body's own wave displacement (scales ride their root's);
  dropped scales leave dark holes at bunch junctions; the old `scale` disc is replaced, so
  nothing else may have used it (nothing did).


**Shadows rebuilt (2026-12-08, evening; owner: "manque de résolution dans les ombres", "comme si
la lumière passait à travers les feuilles").** three's shadow maps are off; `src/shadows.ts`
draws and reads the two lamps' shadows. What was wrong, from close stills of the trunk
(`tools/shadowshots.js`, seed 838877425):
- **Resolution.** Four 1024² maps for the key (6 mm a texel on the creature, 3 to 4 pixels in a
  close view) and one 512² for the back light (13 mm), read at single texels for the lit pole and
  the light crossed, the grain then hidden by the subsurface blur: smeared, stair-stepped shadows.
- **Light through the sheets.** three draws the *back* faces into its maps, and the "light
  crossed" took the gap of air behind the first back face for a thickness of flesh: a frill 5 cm
  behind another received about a third of the key through it, whatever the first one's thickness.
- **Facets on the body** (ribs of the neck, throat): its local radius came from screen-space
  derivatives of the normal, constant over a triangle, so the scattering and the place its shadow
  was read at jumped from one triangle to the next. Not a shadow-map fault, but it read as one.
- **Back light**: its 0.2 margin let everything but the body through — no shadow between elements.

What stands now:
- One camera per lamp, fitted to the creature: key 4096² (1.4 mm a texel), back light 2048²
  (3.3 mm). Three depth layers each: nearest faces turned to the lamp, nearest turned away (half
  size), and a **mid layer** the comparisons are made against — the front depth pushed back by
  half the thickness of what is there, five texels at most (dual depth layers). No bias to tune:
  a lit face is in front of it, the far side of the same sheet behind it.
- The soft box's shadow is worked out **once per fragment for the whole box** (PCSS) and shared
  by the four spot lights that still sample it for the shading: blockers looked for inside the
  cone from the fragment to the lamp's rim, comparisons against the fragment's **tangent plane**
  (a wide penumbra on a slope no longer shades itself), 10 to 28 hardware comparisons according
  to the penumbra's width. Same for the lit pole of each element, and for the back light.
- **Light crossed** (body): exp(−σ_eff · thickness) with the thickness measured front layer to
  back layer, so a wall lets through what its real thickness allows; what is behind it across
  air gets 0.22 of that (`SHADOW.across`). The back light's glow at a lit pole ignores occluders
  nearer than 0.2 (`SHADOW.backReach`: a bead on the bell glows with the bell).
- Body: radius of curvature baked per vertex (`aRad`, creature/index.ts) in place of the derivatives.
- Diagnostic: `creatureDebug.sss.uDebug.value = 1…5` draws one term alone (key, key at the pole,
  back, back at the pole, light crossed); `shadowShots.terms()` saves the five.
- **Later the same evening, owner: "c'est un peu mieux mais lorsque je déplace la lumière
  (Shift + souris) j'ai des ombres très disgracieuses".** Three causes, all found with the key
  swung to six directions round the trunk's bell (`captures/kf.png` before, `captures/kj.png`
  after): (1) the maps covered a sphere of fixed radius 2.9 round the origin, cut to the key's
  cone (0.75 rad), but the trunk is 5 × 3.6 × 4.6 and travels: its bell stuck out, read as fully
  lit, and the map's edge drew a straight shadow across the throat that swept as the lamp moved.
  Each lamp's frustum is now fitted every frame to the creature's own bounding box (built once
  per creature in its group's frame, `setShadowSubject` in stage.ts, + `SHADOW.margin` 0.3 for
  the waves and the sway; `ShadowRig.aim` takes the eight corners). The key's map is wider for
  it (fov 58° → 78° on the opening view, still ≈ 2 mm a texel). (2) The light crossed term was
  four taps over 2 cm on a back layer at half size: blotches and a checkerboard on the ribbed
  throat under a side light. Now 12 taps over 8 cm (light that crossed a wall has spread over
  about its thickness) and the back layer at full size. (3) The lit pole's shadow picked out
  every rib and bead (dirt, waffle pattern): its least blur 0.03 → 0.06, poleSearch 6 → 8,
  poleTaps 12 → 20. Debug terms before / after: `captures/kg.png`, `captures/ki.png`. Frame: 25.8
  → 29.6 ms with the bell filling the frame. Ref tones unchanged (anemone 73 / 137 / 171 / 185 /
  205 / 214, straws 27 / 80 / 146 / 170 / 199 / 218); lightGrip's nearest key distance 2 → 3.

Measurements (in-app browser, 1823 × 1025, trunk opening view): frame 26.0 → 27.8 ms, of which
the six depth passes and two merges ≈ 1.8 ms and the lookups ≈ 10 ms (`SHADOW` taps: 28.5 ms with
14 / 12–36 / 8 / 14 / 6, 24.9 ms with 10 / 10–24 / 6 / 10 / 4). Max penetration: trunk 0.0005
(snap), volants 0.0001, medusa 0.0007. Shots, tones 10 / 30 / 50 / 70 / 90 / 98: anemone 75 / 139
/ 170 / 184 / 202 / 213 → 69 / 139 / 169 / 184 / 203 / 213 (film 72 / 135 / 167 / 186 / 195 / 215),
straws 25 / 79 / 147 / 169 / 196 / 218 → 20 / 79 / 152 / 170 / 198 / 215 (film 11 / 52 / 133 / 184
/ 202 / 214); no setting of the shots was changed. Sheet: `captures/shadows-before-after.png`.
Open: the unblurred picture still has the dither grain of 10–28 taps in wide penumbrae (a coarser
depth level for penumbrae wider than ~10 cm would remove it); penumbrae are capped at 0.3 world
units half-width and blockers searched within 0.22; one map at the box's centre cannot see what
only the box's edges see (umbrae a little too wide under small occluders); instanced elements
get no light through a body sheet from the key; ~250 MB of depth textures (drop `SHADOW.keySize`
to 3072 on a small GPU); the owner has not judged it yet.


**Lighting pass (2026-12-08, sixteenth session, DP / art-director brief: balanced, SSS shown,
cinematic, close to the film).** Findings and changes:
- **The free view's studio was back to front.** Everything in it (key, back light, env soft box,
  rim strips) is laid out for a camera on +Z, as in the shots; the free camera is on −Z, so the
  "back" light (2.5, 3, −6) and the rim strips shone from the front. Now `render.studioYaw`
  (−2.76 by default, facing the opening view; 0 in the shots) turns the whole studio once
  (stage.ts `rig`, `scene.environmentRotation`); the lights then stay fixed in the world as the
  camera orbits. Key X / Y / Z are in the studio's frame; lightGrip converts. (A first version
  turned the studio with the camera every frame: every view lit from the front, flat, and the
  shadows slid over a still creature — rejected by the owner, see below.)
- **The back light had no shadow** and went through the whole creature: on the anemone's free
  view it lit the centre more than the key (88 vs 69 of 255) and greyed every colour. It now casts
  one (orthographic, 512², radius 6, `BACK_SHADOW` in flesh.ts) and its single scattering reads the
  lit pole's visibility in that map (`sssDirPoleVis`, 6 hardware comparisons over 4 texels). The
  depth bias is `BACK_SHADOW.margin` = 0.2 world units: only the body shadows, not single tubes or
  cups — with 0.06 the trunk's cups threw shadows on the body that flickered as they swayed (a
  512² map over 6.8 units is 1.3 cm a texel, a cup's width). Cost on the trunk: 24.1 → 26.0 ms.
- **Owner's verdict on the first version (trunk): "zones complètement cramées (volants)", "ombres
  pas réalistes / cohérentes", "ombres qui scintillent".** Measured on six trunk views (front,
  3/4, below, side, back, top): with key 8 frontal + back 5 the frills' median was 179 (p90 225),
  the back light acting as a second front light from the views facing it; the side key (−6, 6,
  1.5) cut a hard dark wedge across the bell throat. Final light-studio defaults: key (−4.5, 6.2,
  3.2) at 6, level 5.5, size 2.31, back 2.5, environment 0.4, gi 0.25. Frills p10 / 50 / 90 now
  133 / 170 / 208 on the front view (bk 122 / 164 / 195, below 30 / 125 / 182), throat shading
  soft, no flicker on a four-frame burst of the heap (`captures/kon.png`). Dark studio: key gain
  1.4, side 0.8, front 1, back 0.5 (rims against the black).
- **Shots** (`captures/lighting-pass-shots.png`): anemone key 2.4 → 4, environment 0.3 → 0.45:
  tones 73 / 136 / 170 / 184 / 201 / 213 vs film 72 / 135 / 167 / 186 / 195 / 215 (was 107 / 151
  / 172 / …); mean |diff| 39 → 43, worse: with the framing off, a flatter picture scores better —
  the tone curve is the measure trusted here. Straws: key nearer (3.2), aimed higher (target y 1),
  cone 0.55, level 21: tones 25 / 79 / 147 / 169 / 196 / 218 vs film 11 / 52 / 133 / 184 / 202 /
  214; mean |diff| ≈ 66 (framing-dominated). Max penetration: straws 0.001, trunk 0.0005.
Open: the shade side of white elements is a muddy grey-olive where the film's is pale lavender /
green (scatter colour, material side); straws' green bands too bright in shade, its blacks not
deep enough (p10 25 vs 11); the owner has not judged the corrected trunk yet.

**Key light in hand (2026-12-08).** `src/lightGrip.ts`: Shift + drag swings the key soft box
round the creature, Shift + wheel sets its distance, a faint frame shows where it stands. It only
writes `render.keyX/Y/Z` and `keyDistance` (undoing the dark studio's scaling) and is off in the
`#ref=` shots, so the comparisons are untouched. Baked bounce, studio PMREM and backdrop do not
follow the light.

**Subsurface scattering upgrade, after the SIGGRAPH 2025 hybrid SSS talk.** Plan, design and
status are in `docs/SSS-PLAN.md` (read it to continue). Phase 1 prototype: analytic single
scattering on the anemone's fingers (`single` option, `sss.uSs`, on by default at 1). Not yet
compared with the film frame nor timed on a real GPU (cloud session: no `public/ref/`, software GL).

Later the same day, on the owner's machine: pre-integrated **multiple scattering** (Burley minus
single, integrated round the finger as a cylinder, `src/ssProfile.ts`) now replaces Lambert and
every hand-made translucency term on the fingers; the inner colour sets the per-channel mean free
path; the anemone shot's lighting was refitted for it (key 3, back 3.5, AO 0.5, environment 0.3,
wider subsurface blur). Fingers against the film: histogram distance 0.365 → 0.116, hue 4.9 → 3.7;
whole frame mean |diff| 48 → 39. Details, measures and what is left: `docs/SSS-PLAN.md`, Status.

Fourteenth session (2026-12-07, evening): the physical model is now on **every** flesh material
(`SSS_SINGLE` everywhere, per-kind shapes in `kinds.ts`; LUT extended to eight albedos and α
taken from inverting Burley's fit, which fixed the grey arch). Arch: pale milky mint close to the
film's (mean (121,134,98) vs (111,131,103)). Trunk throat: closed-form cavity sky visibility per
vertex (`aOcc`), light crossing the walls with the diffusion's extinction, wall-to-wall bounces
E0 / (1 − ρ o) (`uCavityBounce`), throat painted rose-red (`deepC`): the owner finds it "pas mal".
**Open, owner's remark: everything else on the trunk is far too grey** (heap, collar, neck). Cause
measured on the 3/4 view, heap mean: old look 132, physical 79, plain Lambert 87 — the hand-made
terms (ambient glow in the flesh, wrap) were what lit the heap in the light studio, whose
environment is 0.008. Studio retunes tried (not applied, they change every creature): environment
0.4 / AO 0.7 / exposure 0.85 brings the heap back to 126. Even the old look is grey against the
film's cream (≈ 210): the tubes' dark bores seen end on dominate. `msKeep` (multiple scattering
brought back to the painted colour where the single term can't make up its share) added, small effect.

Then, at the owner's request ("supprimer toutes les couches qui ont été ajoutées pour tricher"),
**the hand-made layers are gone**: in flesh.ts wrap, leak, the "through" lobe, back-lit glow,
glass-bead lens and shell, ambient glow, deep / pale filter, inner tint and rim, cloudy flesh,
the direct light dimmed by baked visibility (`directOcc`); in the GI pass the backdrop
see-through (`backlit`) and the crease lines; the subsurface blur no longer passes light between
elements (`uCross` 0). Left: the physical model (multiple + single scattering, crossed light on
the body with 1/π and the entry cosine, cavity bounces), baked sky visibility on ambient only,
contact shadows, AO, GI, the within-element blur. Light studio refitted for it: key above and a
little behind (-1, 7, -2), environment 0.4, AO 0.7, exposure 0.85. Trunk: heap mean 79 → about
125, the throat glows red-orange by the light through its walls (`captures/trompe-physical-sheet.png`:
film | before / after 3/4 | before / after mouth). Anemone shot: mean |diff| 38.6 (was 39), finger
histogram 0.129, hue 3.5. Straws shot relit (environment 0.3, AO 0.8): mean |diff| 61 → 57, lit
orange still darker than the film's (0.56 vs 0.66 value). Advanced panel regrouped: Lighting
(key position X / Y / Z, distance, softbox…), Material (subsurface), Shade. Trunk physics:
penetration 0.0018, frame 29.8 ms in the in-app browser.
Gaps: the trunk's heap is still beige-grey against the film's cream (dark bores seen end on);
anemone fingers a little dull; the straws shot's framing differs from the film's.

Same evening, after the owner's remarks (heap: more tubes, a little higher, more flared, "trop
fins"; some objects looking non-physical; occlusion):
- Trunk heap: new `cup` primitive (narrow root, mouth flaring out, thick rounded lip, shallow
  light bore) instead of straight straws, sown at 0.075 R (twice the size of the 0.042 tried
  first, close to the film's ~25 across the heap), mouths at the nearest neighbour's distance;
  warmer cream with the flesh pink; buds spread wider and lifted (heap higher). Heap mean on the
  3/4 view (173, 153, 138) against the film's (191, 166, 160); was (79, 70, 55) at the start of
  the day.
- Body under its coat: per-vertex sky visibility baked against the elements (`bakeSurface`,
  attribute `aCoat`), so the skin between packed elements no longer catches the whole ambient
  light. The throat's bounce term keeps its own occlusion (`aOcc`, read through vCav.x).
  Generation cost 0.64 s on the trunk (157 000 vertices; memoised per fine cell).
- Screen-space AO now dims only the ambient share of each pixel (scene colour alpha written by
  flesh.ts); it dimmed the key's light too. Anemone shot relit for it (key 2.4, back 3): mean
  |diff| 39.7 / 38.2 / 37.7, finger histogram 0.145, hue 4.0. Straws shot: mean |diff| ~57, lit
  orange value 0.60 (film 0.66).
- Glossy kinds (pearl, bead, coin, paddle, scale, tack) made satin: their clearcoat glare and
  chrome nacre hid the subsurface light. All materials do go through the physical model.
- Default exposure 1 (backdrop at the film's level).
Trunk: penetration 0.0004–0.0015, frame 24.8 ms in the in-app browser.
Open: gaps between the cups still lit by the key (shadow maps too coarse for them); the cups a
little less pink than the film's; generation time +0.64 s.

Late night (owner: artefacts seen from below, "surexposé", wants a colourist's grade):
- **Soft shadows** (flesh.ts `SOFT_SHADOW`, PCSS): the dark bands on the trunk's tail and the
  moving dark dots on pompoms / spines were the four key samples' hard shadows overlapping; now
  the penumbra widens with the gap to the occluder. Panel: Lighting → shadow softness. Cost about
  +2 ms. Details in `docs/SSS-PLAN.md`, Status.
- **Film look** in the finish pass (post/finish.ts; panel folder "Grade (film look)"): density,
  S-curve contrast about a pivot, highlight knee / roll-off, black level, saturation by luma,
  split toning (teal shadows), 1-px softening. Fitted by a colourist pass on the film frames
  (statistics on the creature only): defaults contrast 1.4 / pivot 0.57 / knee 0.6 / roll-off
  0.45 / black −0.045 / saturation 0.97 (shadows 0.6, highlights 1.2), shadow tint 155° 0.035,
  highlight tint 0° 0.013, soften 0.4; per shot in shots.ts. Diagnosis: our lower half sat 15–50
  levels above the film's while the whites matched (flat, not overexposed); the straws clipped
  on 6 % of the creature. Measured: straws tones 10 % 62 → 35 (film 11), anemone 132 → 108
  (film 72); mean |diff| unchanged (framing-dominated: anemone 38.7, straws ≈ 64 — this capture's
  straws framing is tighter than the film's). Exposure left at 1 (the backdrop matches the film;
  if lowered to 0.85, raise density to ~1.065). Not a grade problem: the anemone's shaded finger
  sides are too bright (fill), fine detail sharper than the film, trunk whites duller than the film's.
Trunk: frame 30.8 ms in the in-app browser; penetration median 0.0015 with spikes to ≈ 0.011
(seen with and without these changes: pairs in the root fade band, to look at).
Then (after commit 1afa917):
- Anemone fingers re-measured with the film look: histogram distance 0.096 (was 0.145), finger
  tones p25 / p50 / p75 109 / 145 / 178 against the film's 103 / 149 / 175. The colourist's "shaded
  sides too bright" came from a whole-creature mask (blue core included); on the fingers alone it
  does not hold. Single scattering is most of their light (off: median 145 → 107).
- Trunk heap in distinct mounds, as in the film: central ball 0.7 R (was R), buds 0.72 R off the
  axis (0.6); cups sown at 0.092 R (0.075). Heap close-up against the film: darkest tenth 147 → 112
  (film 95), median 173 (174), darkest fifth (135, 108, 85) vs (112, 82, 73), was (166, 140, 119).
  Fewer cups (1 283): frame 30.8 → 22.5 ms, pruning 737 → 58 ms; penetration seed 11 max 0.001,
  seed 27 0.0008, seed 3 0.0053 (owner: the trunk's penetrations later).
- Cups as little trumpets (owner's go-ahead): narrower root (0.42 → 0.34 of the mouth), flaring
  later (power 1.6 → 2.1), slightly deeper bore (0.35 → 0.3 of the length, longer element), 1.25–1.7
  mouth widths long (1.1–1.5); collision shaft 0.2, head from 0.58. Tried first: root 0.26, power
  2.4, 1.5–2.1 widths — thin cones that read as spikes, the body showing between them. Heap
  close-up: median 184 (film 174), darkest tenth 117 (95). Frame 21.3 ms; penetration seed 11 max
  0.0009, seed 27 0.0006, seed 3 0.0031. Sheet: `captures/trompe-cups.png`.
Open: the film's bells have wider, rounder lips and a little more shadow between them.

**Fifteenth session (2026-12-07, night): the understory.** Owner: the creatures lack density
against the film, where a body is almost always fully hidden under layered elements.
- **Measure:** `await creatureDebug.coverage([0, 90, 180, 270], 'name')` draws the creature
  alone with its G-buffer materials and returns the share of its pixels where the body is the
  nearest surface (`mask` also saves captures/name-<az>.png, body red). Frills and the trunk's
  bell are body geometry, so volants / trompe read high for that reason. Seed 838877425, matched
  palettes, default view: dendrite 0.50, ecailles 0.24, chenille 0.21, arche 0.15, pompom 0.14,
  medusa 0.14, helix 0.13, urchin 0.12, straws 0.08, anemone 0.05.
- **`Builder.understory(geo, spacing, opts)`**: once the coat is sown (and pruned, which it does
  first), rigid `grain` domes fill the skin left bare between roots, in two passes (spacing, then
  half-size grains in the holes). Each grain keeps clear of every stem's capsule plus a lean of
  0.45 × its length at that height (`LEAN`: the settled coat leans that far where crowded) and is
  at most 0.6 of a main bead. Grains: not in the physics (fit.ts skips them in the statics), no
  shadows, baked from the nearest body vertex's `aCoat` (baking them as elements took 4–7 s on
  pompom). After `physics.relax`, grains a settled stem goes into (with 0.3 × length of sway
  room, `CoatPhysics.overlapBalls`) are drawn at zero size. `creatureDebug.understory.on` for A/B;
  `creatureBench.grains()` (tools/bench.js) measures stems in grains in the pose drawn now.
  Light grain mesh: 10 sides (with 6 the nearest grains of a close view showed as hexagons: the
  switch goes by the median grain's size on screen).
- Applied to **dendrite** (polyp crust of the branch colour, 0.034) and **medusa** (beads of the
  arm's flesh, 0.5 s). Coverage, four azimuths: dendrite 0.51 → 0.28, medusa 0.11 → 0.08 (fixed
  close camera: 0.46 → 0.15, 0.17 → 0.10). Stems in grains (animated, 2 s): medusa 0.0032,
  7 pairs; dendrite 0.0042, 1 pair. Frame: dendrite +1.5 ms, medusa +0.5–4 ms (drifts between
  loads); generation dendrite 0.65 → 1.5 s, **medusa 1.2 → 3.9–4.2 s** (18 000 grains; the
  scatter is most of it). Sheet: `captures/understory-sheet.jpg`.
- **Pompom: tried and taken out.** Grains (owner: "trop petits et courts, on dirait une texture
  à points"), then still upright stubs (only ~340 fit, stems swayed into them), then short
  simulated bristles (6 400 sown, 1 650 survived the pruning, 8.5 s to generate), then the fur
  at 1.4 × density: coverage did not move (0.131 → 0.131). The coverage mask shows why: the skin
  shows at the crown of each tuft, where the bristles fan out and are seen end on, not between
  roots. To try next: fur tufts that do not part at the crown (bristles leaning together, or
  wider roots), or a short simulated undercoat placed with the main scatter rather than after it.
- **Owner, after: density is lacking on most creatures, not only pompom** (close-ups of pompom,
  chenille, volants). Tried and measured, seed 838877425:
  - Combing (every simulated element leaned 23° or 40° along a smooth field): coverage chenille
    0.155 → 0.159 / 0.157, pompom 0.19 → 0.20 / 0.23 (more pruned). No gain; taken out.
  - Darkening the skin by hand (test only): chenille's is already dark and still reads sparse;
    pompom reads a little denser. Not the main lever.
  - **Twice the elements (density × 2, each one thinner)**: chenille and volants come much
    closer to the film's look (`captures/density-x2.jpg`); coverage is scale-free, so it does not
    move, but the grain of the coat does. Cost, in-app browser: frame chenille 27.8 → 32.6 ms
    (×1.5: 28.9), volants 27.2 → 35.9 (×1.5: 30.9); **physics on the CPU doubles** (chenille 6 →
    12 ms, volants 4.8 → 13.8, pompom 7 → 15); generation 1.4 → 2.7 s, 1.9 → 4.1 s. Penetration
    stays in range (chenille 0.0027, volants 0.0012; pompom 0.017 → 0.0064).
  - Next: raise each archetype's own spacing rather than the global slider, and keep the
    physics cost flat by simulating a fixed number of guides (the solver already has guides and
    followers) with the rest following them.
- **Which side limits the frame (`creatureBench.cpuGpu()`, in-app browser, seed 838877425, slider
  density 1.45 = ×1).** The display refreshes at 120 Hz; the pacer draws one refresh in 3–4.

  | | CPU per frame (physics + draw calls) | GPU per frame (frozen, serialised) | frames drawn |
  |---|---|---|---|
  | chenille ×1 | 4.3 + 0.4 ms | 22.2 ms | 40/s (scale 0.85) |
  | chenille ×2 | 9.4 + 0.4 ms | 23.9 ms | 35/s (scale 0.67) |
  | volants ×1 | 7.3 + 0.3 ms | 26.2 ms | 32/s (scale 0.67) |
  | volants ×2 | 10.4 + 0.3 ms | 30.2 ms | 32/s (scale 0.67) |

  **GPU-bound, by 2–4×**: the CPU waits on it. Moving the physics to the GPU would only add to
  the side that limits. `breakdown()` on volants ×2: of 30 ms, 20.7 ms go when the keys stop
  casting shadows, ~2 ms of it drawing the four maps.
- **What the shadows cost, and the fix** (`creatureDebug.shadowQuality`, volants ×2 at 1410 px;
  after a change set `needsUpdate` on the materials: they are built once, not per creature).
  - Fewer taps hardly matter: PCSS search 6 → 1, filter 8 → 1, pole 6 → 1 together save ~5 ms.
    Nor do the four `vSpotLightCoord` varyings (computed per fragment instead: same time).
  - Stubbing the terms out (`stub`): the pole visibility of single scattering ~9 ms, the soft
    shadow ~5–8 ms, the light crossed ~1–2 ms; all three: 36 → 17 ms. The cost is the per-key
    work around the taps (single scattering's 4 steps and its pole, done for each of 4 keys).
  - **`boxOnce` (default)**: single scattering is worked out once towards the centre of the soft
    box, each key taking it times its own light, and the pole's visibility once with its taps
    dealt out over the four maps (`sssPoleBox`, 4 per map: with 2 the stills were 2 % grainier). Volants ×2 37.7 → 30.2 ms, chenille
    ×2 29 → 23.6 ms (−20 %); volants ×1 at 990 px: GPU 26.2 → 22.7 ms, live 32 → 40 fps.
    Stills (anemone, pompom, volants, straws, frozen pose): mean difference ~1/255, no pattern.
    Tried first: the pole read from the first key's map only (dark patches on the far side of
    anemone tentacles), single scattering towards the first key only (tentacles too pink and
    bright); splitting the soft-shadow taps over the four maps (no gain, taken out).
  - Left: the MSAA ×4 of the scene costs ~8 ms on a dense coat (thin elements are all edges);
    the soft shadow ~5–8 ms. Next if needed: shadows resolved in screen space from the G-buffer.
- **Owner, after the shadow work: holes on pompom (and many creatures), an artefact on straws,
  lighting "a little lower in quality".**
  - Straws artefact: holes through the body (the backdrop showed, ringed by straw mouths).
    `pulseField` (spine.ts) kept its run bounds in a Float32Array: for a run of one sample the
    rounded lower bound exceeded the upper one, every run was skipped and the points beyond the
    end of the axis got NaN in `aPulse` (14 vertices on seed 838877425): the contraction wave
    sent them to NaN and their triangles vanished. Bounds in doubles now; the same field places
    the elements' roots (iPulse), so it held for every creature.
  - Lighting: the stills with `boxOnce` were 2 % grainier (high-pass RMS); 16 pole taps (4 per
    map) bring it back to the old level for +0.3 ms. The in-app tab had also been left by the
    measurements at a fixed render size with adaptive resolution off (reload to restore).
  - Pompom's holes: `pruneDebug.show` paints what pruning removes: the bald crown in the centre
    of the shot was all pruned bristles, plus a ring round each coin's stalk (676 bristles and
    92 straws for 72 coins). Two changes in `pruneFlexible`:
    - "unequal" (wider berth by a much bigger element) compares the radii where the two come
      closest, not their heads: by a coin's thin stalk a bristle is not by a big element.
    - A crossing element is first leant aside (up to 0.6 rad about its root, away from the
      other), else cut back (to 25 % of its length at least, three widths), and only then
      removed; a last pass removes any rescued element that now meets one checked before.
    Pompom keeps 4 026 bristles of 4 678 (3 492 before) and 648 straws of 700 (472); body seen
    (four azimuths) 0.14 → 0.113; penetration animated median 0.0097, max 0.016 (in the range
    already noted for this seed); prune 0.65 → 0.9 s. Chenille now keeps all its rods and
    spines; urchin 4 104 of 4 220. Sheet: `captures/pompom-holes-before-after.jpg`.
  - Still visible: the skin at the very crown of a tuft, where bristles fan out end on.
- **Dark studio: black from below, white on top** (owner, 2026-12-08, anemone 536565931). Not
  the shadow optimisation: the pre-optimisation shader gives the same picture (boxOnce darkens
  the underside by ~15 % only). The dark studio's key is doubled and overhead and nothing lit the
  underside (the studio environment's floor is at 12 % of the walls, and at 0.55 of it). Added a
  floor bounce (stage.ts `floor`, a hemisphere light: black above, warm grey below, at
  DARK_STUDIO.floor = 1, 0 in the light studio). Underside of the anemone, mean over the creature:
  36 → 50 of 255; crown 102 → 105; at 2 the forms went flat. No measurable cost
  (`captures/anemone-floor-bounce.jpg`: below and above, before / after).
- **Grain on the lit tips with boxOnce** (owner, 2026-12-08: "un effet bizarre sur
  l'eclairage" since the optimisation). The shared pole lookup gave each map only POLE_TAPS/4
  taps, interleaved from one Vogel disk with the same rotation: a fine crosshatched grain on the
  lit, back-scattering tips, where the old per-key lookup (6 per key, rotated per key) was
  smooth. Now each map takes its own full Vogel disk of POLE_SHARE taps, rotated by the golden
  angle per map, and pole = 32 (8 per map). Grain (mean |image − median 5×5|, close-up of straws
  838877425): before the optimisation 0.62, pole 16 0.69, pole 24 0.62, pole 32 0.59. Frame
  (same view): per key 21.2 ms, box 16 18.5, 24 18.8, 32 19.6 ms
  (`captures/pole-grain-16-32-old.jpg`: 16, 32, before).
- **Trunk: the neck's foot stood proud of the heap on some seeds** (owner, 2026-12-08). The neck
  starts at 0.45 R along the axis with its swollen foot 0.92 R wide, wider than the core ball
  (0.7 R): only the buds hid it, and on a sparse or low heap a ribbed ring with an edge showed.
  `footR` (trompe.ts) keeps the foot 0.03 R under the heap's skin (the surface found along each
  direction as buildLobes finds it), releasing it towards the neck proper (smoothstep from a
  quarter of the way up to xNeck), never inside the throat; the cups' keep-out round the foot
  follows it. Seeds 11, 222, 3333, 44444, 555555, 6666666: the neck now grows out from under the
  cups (`captures/trunk-foot-before-after.jpg`, 3333 on top); penetration animated 0.0002 / 0.003.
- Pompom penetration reads 0.016 median on this seed with or without any of this (the notes had
  0.004–0.010): pre-existing, not looked at.

## Earlier: eleventh session (2026-12-06)

**Path tracer removed (2026-12-06).** Owner: it worked badly and served no purpose. Gone:
`src/pathtrace.ts`, key **P**, the GUI folder, `creatureDebug.pathTrace` / `pathView` / `pt`,
the `userData.flesh` it read, and the `three-gpu-pathtracer` / `three-mesh-bvh` dependencies.
The film frames stay the only reference.

**Contraction wave (2026-12-06, late evening).** Owner: on the trompe the motion should run
along the trunk — the open bell closes a little, then the middle draws in and lets go, then the
stalks with beads — and the same kind of motion suits every creature. Now `src/creature/spine.ts`:
each archetype declares the centre lines it is built round (`b.addSpine`: tubes via `tubeAlong`,
lobe chains via `growLobes`, the trompe's axis from its rim, the medusa's head then arms, the
dendrite's twigs, ecailles head → stalk; a straight fallback otherwise) and the source of the wave.
At build time every body vertex (`aPulse`) and element root (`iPulse`) gets the vector to its
part's axis (soft nearest, continuous at junctions) and its distance along the skeleton
(Dijkstra, normalised). The shader (`pulseAt` in waves.ts, mirrored in motion.ts) draws the body
in by 13 % at the peak and shrinks the elements about their roots by at least as much (20 %, a
little later): neighbours keep their proportions, so no new overlaps; the physics is untouched.
`motion.pulse` / `pulseRate` (0.3 /s) in the panel; side undulation `gait` 0.88 → 0.35; each
contraction also pushes the creature on. Off for the ribbon. To fit the new attribute,
`iDeep` and `iBounce` are packed into `iDeepBounce` (8 bits a channel on the square root):
the instances were at WebGL's 16 attributes. Precompute: trompe 258 ms, medusa 50, helix 10.
Physics penetration unchanged (trompe 0.0015 / 0.0056, chenille 0.001 / 0.0019, helix 0.0008 / 0.0021).

**Body motion pass (2026-12-06, evening).** Owner's remark: the body's motion read as a sine
pushed through the mesh, with no structure. Causes: the gait was a pure shear (cross-sections
never turned), its envelope was linear (head at 45 % of the tail, so the whole body slid
sideways), body normals ignored it, and six short unrelated ambient waves made it wobble.
Now (waves.ts `gaitField` / `gaitNormal`, mirrored in physics.ts `WaveTable` and `compose`):
- a swimmer bends about a spine through its centre: the sections turn with the slope of the
  wave (inner flank closes up, outer opens). How far they turn (`uGaitBend.y`) is set per
  creature in motion.ts from girth · amplitude · κ² ≤ 0.3, so wide bodies (helix 0.25, trompe
  0.13, pompom 0.18) stay between bend and shear and never fold over themselves; chenille 0.84.
- envelope 0.2 − 0.3u + 1.1u² (u 0 head → 1 tail): the head hardly moves, the rig's recoil turns it;
- body normals follow the gait (shading moves with the bend);
- ambient waves longer (spatial factors ×~0.6, second wave 0.3) and kept at 40 % on a swimmer
  (`uWaveCalm`); creatures on a foot keep the shear and full ambient waves.
Penetration (median / max, 3 s windows): helix 0.0009/0.0017, chenille 0.001/0.002, trompe
0.0011/0.0021, volants 0/0.0006, pompom 0.004–0.0054/0.007–0.010 (before: 0.0051/0.0139),
straws 0.0027/0.0074 (0.0038/0.0082), urchin 0.0024/0.0047 (0.0027/0.005). Not tuned by eye
in motion beyond a few frames: the 0.3 strain limit and the envelope are the knobs.

**Density pass (2026-12-06, later the same day).** Owner's remark: every creature lacks strand
density against the film, the smooth body shows where the film hides it almost entirely — worst
on helix, straws, volants, ecailles, trompe; *not* the anemone (its fat fingers are sparse in
the film too: an understory of short still fingers was tried there and taken out again).

- **Helix done.** The tentacled edge was sown at 1.6 s with nothing but stalks, so the dark body
  showed between them. It is now sown at 0.85 s over a wider arc (`EDGE` 0.7, was 0.78): two
  points in five grow a tentacle (a little smaller: 0.8–1.3, was 0.95–1.5), the others a bead at
  its foot; on the underside 40 % clubs (was 70 %), beads elsewhere. Default creature: beads
  4561 → 5984, clubs 1071 → 1108 kept (1603 placed: the pruning of crossing heads is what caps
  the number of tentacles, not the sowing). Physics 3.1 ms; penetration over 6 s median 0.0014,
  max 0.0031. **Cost: the adaptive resolution settles at ×0.75 (was ×0.9)** at 52–55 fps.
- **Straws (blob variant) done.** 45 % of the straws were pruned (5319 placed, 2928 kept).
  Logging the pruned pairs: half crossed at the root (one width for all, 0.9–1 s, on roots 1 s
  apart at the closest, plus the bulge of a ±0.15 curl), half jammed higher up (straws converging
  in the hollows of a lumpy body). Now each straw is as wide as its own gap (`nearest` × 0.88),
  curl ±0.06, and in a hollow (curvature read off the neighbours' normals) it is shortened and
  thinned to where it stands at 0.72 of its spacing. Kept: 4383. Penetration median 0.0059, max
  0.010 (was 0.006 / 0.010). **Cost: about 46 fps with missed frames at the resolution floor
  (was 55 at ×0.67)** — the columns variant and the `#ref=straws` shot are untouched.
- **Trompe done.** Hollow tubes of the heap sown at 0.05 R (was 0.07), same absolute length:
  1889 → 3759 kept; clubs on the flare at 0.052 R (was 0.07) and thinning out as 1 − t³:
  328 → 648. Physics 5.2 ms (was 4.1). Penetration median 0.0029, **max 0.0081 (was 0.001 /
  0.0043): over target at its peaks**, worst pair mid-shaft between two tubes. Pacing ≈ 50 fps at
  ×0.67 (was 58 at ×0.87).
- **Not done:** volants, ecailles (no bare body seen on the default creature; ask the owner where).
- **Measuring pacing:** the cadence does not come back up when a lighter creature is regenerated
  in the same page; reload before reading fps.
- **Where the frame goes (straws, 4383 elements, 1000×900, `creatureBench.time()`):** 18.5 ms,
  of which 14 are the instances (4.7 ms with their count at 1). Measured in one session, back to
  back — timings drift by ±1 ms between page loads, so only A/B within a session counts:
  - a quarter of the pixels: 14.5 ms — not bound by resolution, the adaptive scale cannot help;
  - half the triangles of the element mesh in the camera's passes: 13.6 ms (−26 %);
  - shadow filter at 3 taps for 5 (turned per key sample), or half-detail meshes in the four
    shadow passes: **no measurable gain**; both tried and taken out;
  - light through the flesh (`sssCrossed`) off: −4 ms, but it is the look;
  - no depth prepass: +9 ms.
- **Mesh detail by size on screen** (`PRIMS_LIGHT` in kinds.ts, `updateDetail` in
  creature/index.ts, called from `applySettings`). Kinds with a lighter mesh (straw, clubs,
  bead, fingers, spine, rod, hair: same profile, 10 sides for 14, 14 for 22…) switch to it when
  their median width is under 32 device pixels at the full resolution, back above 40.
  `creatureDebug.detail.force = 'full' | 'light' | 'auto'` for checks. Shots are close enough to
  stay in full. Checks: full against auto on deterministic stills (`creatureBench.snap`) —
  differences on contours only, mean 0.4–1.1 / 255, nothing to see at 3×; blinking pixels over
  6 consecutive frames (`tools/flicker.py`, same start state) helix 1789 full / 1779 auto,
  straws 399 / 377 (the helix ones are slivers of backdrop between moving stalks, not a fault).
  Frame: straws 18.3 → 14.8 ms forced light, helix 14.5 → 13.2 auto, trompe 18.4 → 16.4 auto.
  Live, after a reload: **straws 57 fps (was 40–46)**; trompe 53 fps with missed frames at ×0.67
  (its body is 220 k triangles of its own).
- **Trompe, the bell is a well.** The throat stopped halfway down the flare (0.75 R from the
  rim); it now runs down the neck (1.5 R), and the heap is dented under the neck (`dented`) or
  its top shows at the bottom of the well — seen on the first front view.
- **Trompe's frame is its tubes, not its body.** Hiding the body (310 k triangles) saves 2 ms of
  20; the instances are 12 (3768 tubes). The light straw now also has fewer rings over the lip
  and down the bore (`straw(..., [6, 4, 3])`, 300 triangles for 560; the wall keeps its rings,
  which carry the gradient along the straw). Frame, same session: trompe 22.9 → 18.0 ms, straws
  25.5 → 19.8. Live after a reload: **trompe 59 fps at ×0.9 (was ≈53 with missed frames at
  ×0.67)**, penetration median 0.0024, max 0.0064. At 4× the rim's bright ring is a shade softer
  on straws near the 40-pixel threshold; not seen at 1×. Not captured frame by frame: the moment
  a kind switches mesh during a zoom.
- Stills are only comparable within one page load at one pane size: the pane was resized between
  loads more than once (and that clears an emulated viewport), which changes the capture size.
- Capture names must be lower case (`/__capture` refuses the others without a word).
- **Dark dots sliding over the trompe's bare back** (owner's report, seen from the tail side,
  seed 838877425 / orange). Found by toggling terms on a frozen frame (`captures/dotv-*`,
  `dotw-*`): gone with `sss.uSssThrough = 0`, not with mottle, specks, GI or the screen-space
  pass. `sssCrossed` read the thickness at one point of the shadow map; on the body that is the
  depth of whichever tube stands on the lit side, so the coat was printed through the body
  (rings and dots) and moved as the tubes swayed. The body's material (`SSS_BULK`, every
  non-instanced flesh) now reads the mean thickness over a disc of 24 texels on a spiral, radius
  26 texels (≈ 0.15 units, wider than a tube), with no upper bound on the thickness, and blends
  with the steady share itself instead of by the filtered shadow (which carries each element's
  outline). Eight fixed-step frames before / after (`dots-t*`, `dotfix-t*`, `dotnear-t*` closer):
  the body is even, only the skin's own mottle is left. Stills before / after on helix, straws,
  volants, ecailles, trompe (`bulk-before-*`, `bulk-after-*`): no change seen by eye (the pairs
  were taken at different adaptive resolutions, so the diff numbers mean nothing). Trompe frame
  17.3 → 17.5 ms. *Lesson:* a shadow-map depth read at one point is the depth of the nearest
  thing, not of the part being shaded — fine inside one element, wrong for a body under a coat.
- The full `hair` mesh goes from 10 to 16 sides: its ball heads showed as decagons in the same
  close view (round on `captures/dothair.png`; not re-timed on creatures with many hairs).
- Gaps: the owner's exact framing was lost on reload (orbit target is not exposed in
  `creatureDebug`; the camera position was put back, the target not); no sequence taken on
  creatures other than trompe; penetration on this view 0.0045, above the 0.003 target as before.
- **Owner's panel settings taken as defaults** (read from the live page, every control of the
  panel compared with the code): exposure 0.83 → 0.72, keyLight 14 → 6, keySize 1.1 → 2.31,
  sssAmbient 0 → 0.2, backLight 0.15 → 0.77, ao 1.5 → 1.16 (`settings.ts`); `uSssScale` 0.45 →
  0.48, `uSssThrough` 0.7 → 0.87 (`flesh.ts`). Everything else was at its default. The keyLight
  slider stops at 6, so 6 may be the stop and not the owner's choice. Both shots set the six
  render values themselves; the two flesh uniforms are global and do change them — shots not
  re-scored. The dark studio's gains (`DARK_STUDIO`) were tuned against the old key of 14: not
  looked at again.
- WebGPU would not change any of this: the coat is already one instanced draw per kind, the cost
  is vertices and pixels (each element is drawn about six times a frame: four shadow maps,
  G-buffer, colour). Cheaper shadow-pass meshes are the lever for more elements.

**Eleventh session (2026-12-06): more variety, and the dark studio.** The owner asked for more
variety of creatures and a render closer to the film, taken from the video itself.

- **The film on disk.** The post's video is 120 s, 1280×720 (the largest variant X serves), 24 fps:
  fetched through the public syndication endpoint (`cdn.syndication.twimg.com/tweet-result?id=…`),
  cut into one frame per second and 25 full-size stills. Not kept in the repository. Shots read
  for this session: 0:54 (yellow / mint spines), 1:18 (string of balls), 0:41 (jade arch). Still to
  mine: 0:12 (tube with ruffled iridescent frills), 0:14 (trumpet mouth + brain-coral balls), 0:23
  (velvet lobes, pearls, pins), 0:58 (shingled nacre scales), 1:03 (star with long ribbons), 1:07
  (ribbed bulb with feathered arms), 0:49 (stalk with pin-cushion balls).
- **Three new archetypes** (`src/creature/archetypes/`), each from one shot:
  `urchin` (budding balls of fat tapering spines, a short pale "eye" on each crown ringed by
  long ones, ≈3 000 spines whatever the body), `chenille` (a string of balls on a pinched tube:
  thick pale rods on top, thinner belt, drooping skirt of spines, ruffled cups underneath),
  `arche` (an arch whose back is paved with stacks of discs and beads, flanks fringed with long
  pins). New kinds `spine`, `rod`, `hair` (flexible) and `drum` (rigid, dominant); new palettes
  `citron`, `lagon`, `jade` (dark studios). `'auto'` now draws among nine types, so a seed with
  type `auto` no longer gives the creature it used to (explicit types are unchanged).
- **`fitRigid`**: two spheres whose radii differ by more than 1.6× share the gap between them in
  proportion to their radii instead of half each (beads were shrinking the stacks of discs).
  Equal-sized beads are fitted as before.
- **Dark studio** (`DARK_STUDIO` in `src/stage.ts`, live as `creatureDebug.darkStudio`). Measured
  on the urchin: with the owner's defaults the key gave ≈12 % of the image; the rest was the
  flesh's ambient scattering (a constant, light-independent term) and the back light glowing
  through thin parts, which alone lit everything orange. Right in a white studio, wrong against
  black, where the film's forms turn from pale crowns to deep shade. For dark palettes only:
  ambient scattering × 0.25 (`sss.uSssStudio`), key × 1.3 and swung towards the camera (x × 0.6,
  z × 2: a coat of spines only lights up when lit along its length), shadows × 2.4, back light
  × 0.15, lateral chromatic aberration × 0.35 (orange fringes on bright edges). Light palettes
  and the owner's defaults are untouched. *Lesson:* `composer.render(0)` does not apply the
  light settings; use `creatureDebug.film.step(0, 1)` (or `capture`) when measuring a setting.
- **Backdrops of the dark palettes**: the default grade takes red out of the darks (`#232a31`
  came out `(0, 20, 27)`); the three new ones are painted redder to land near the film's
  charcoal (≈ `(8, 8, 22)` at the centre now, film `(13, 18, 23)` … `(25, 30, 37)`; still too
  blue and too dark at the edges). `corail` and `pastel` were left as they were.
- **Checks.** Penetration over 6 s of fixed steps after 2 s (p95 / max): chenille 0.0012 / 0.0015,
  arche 0.0019 / 0.0021, urchin 0.0032–0.0062 / 0.0034–0.0083 depending on the seed (seed 23, the
  worst of three tried: above the 0.003 target, in the valleys between balls). Physics ≈ 2.5–3.4 ms
  per step. Shots: anemone 53.5 / 52.0 / 53.4, straws 64.1 / 60.9 / 59.0 (not at a fixed gait
  phase). `npm run build` passes. Side by side with the film: `captures/film-vs-new-types.jpg`.
- **Dark patches sliding over the body of the arch** (owner's report, same day). I had made the
  bodies of the three new types pale so the gaps would not read as holes: lit, a bare body takes
  the screen-space occlusion and contact shadows of everything standing on it, and those move
  with the view. Bodies are back in the shade (`tubeAlong`'s rule: what shows between elements
  reads as shadow), and the arch's back gets a third scatter of small beads between discs and
  beads (bead count 495 → 1 625, penetration unchanged: 0.0019 / 0.0021). Checked on two stills
  5 s apart, not on a recorded sequence. Key gain of the dark studio lowered 2.3 → 1.3: faces square to
  the key (disc tops, beads) went past the shoulder of the tone curve and came out white —
  `(234, 234, 243)` at 1.9, `(217, 234, 191)` at 1. The gain had been set on the urchin, whose
  spines only take the key at a grazing angle; it still reads at 1.3. *Lesson:* never light a body that shows; pave it or keep it dark.
- **Interface and variety (2026-12-06, not a look change).** New interface (`src/ui.ts`), the
  lil-gui panel behind an icon; new loading screen. Seeds now carry traits (`Builder.trait`,
  `params.variety`): with variety 0 — the shots, the owner's opening creature, old links — every
  creature is built exactly as before (traits are drawn from their own stream). Shots unaffected
  (anemone checked: 1 824 instances, same params). Penetration with traits on, trompe seeds 12345 /
  404 over 4 s: median 0.0061 / 0.0057, max 0.0099 / 0.019 (one spike; 0.0085 on a second run),
  against 0.0074 / 0.0047 max with variety 0; tube length trait then narrowed (×0.8–1.25).
- **Gaps.** Urchin: spines bend like noodles under the current (the film's are stiff), balls
  still merge more than the film's, and the deep amber of the film's valleys is only hinted at.
  Chenille: no blue furry balls nor the continuous ruffle underneath (cups stand in for it); the
  belt reads sage rather than teal. Arche: the film's stacks are taller and tilt every way. Frame
  rate of the new types not measured with the pane in view (one reading: 12.5 ms on arche). The
  dark studio was judged on stills of five creatures, not in motion, and not yet by the owner.
  The default palette is `orange`: a new type picked in the panel keeps it unless the palette is
  set to `auto`.

**Later the same session: frills, nacre scales, iridescence.** Two more film shots became
archetypes, and the owner asked for a slight iridescence.

- `volants` (film 0:12, `src/creature/archetypes/volants.ts`): a snaking tube in a fur of short
  `spine`s with two or three ruffled frills wound round it: a wide pale one turned towards the
  viewer half-way along, a narrow dark glossy one against it (the one that shows the thin-film
  colours), sometimes a pale violet third. The frills are `buildFrill` (`src/geometry.ts`): a
  strip rooted on a line of the tube whose edge swings sideways and laps back along the tube
  (`curl`), ending in a rounded lip; they belong to the body mesh, and spines are not planted
  at their feet. What made them read as ruffles: a fold about a quarter of the frill's width
  long, a swing no larger than the fold, and all of it towards the edge (`v²`: flat at the
  root). On the inside of a bend of the tube the frill is squeezed along it: it stops short of
  where the squeeze reaches a quarter and its curl is squeezed with it (it crossed itself there).
- Frills move, and it is the shader that folds them. The owner found a first movement (a small
  to-and-fro of the folds added to a static mesh) not fluid: "only deformed by the creature's
  general deformation". Now the mesh holds the sheet **unfolded** and `frillSetup` (`waves.ts`)
  makes the folds. A second remark followed ("I see practically no difference: the folds
  should undulate"): a pattern only sliding along at 1.6 rad/s read as a stiff pleated collar
  carried about by the creature. Now the folds run at ≈ 3.3 rad/s with the edge trailing the
  root (`lag`), swell and flatten as they go, a longer wave runs up through them the other
  way, and a slow broad billow carries the whole from side to side; it also works out the folded normal (from the tangents along and across) and
  gives the sheet its thickness along it, in the colour, depth and normal materials alike.
  Attributes `aFrill`, `aFrill2`, `aFrill3` (see `waves.ts`), nil on every other part of a body
  (`Builder.pushBody`). A travelling fold is the same family of shapes as at rest, so it cannot
  make the frill cross itself. Consequences: anything reading the body mesh on the CPU (picking)
  sees flat fans; the shape of a fold lives in two places (`buildFrill` for
  the amplitudes, `frillSetup` for the wave), keep them in step.
- `ecailles` (film 0:58, `archetypes/ecailles.ts`): an egg head on a stalk covered with nacre
  discs, a dark "dipped" patch, beads of two colours on the stalk. **Third version**, after the
  owner's remarks in turn: regular rings were "far too basic" and still; a loose spiral showed
  too much body and went through the beads of the neck; and, looking closely at the film, the
  discs are the heads of small pins. Now each scale is a `tack` (`primitives.ts`): a short stem
  leaning up from the surface (0.62 rad) and a disc hung from it by a point near its upper edge
  (`TACK_OFFSET`). They are sown at random (Poisson, 0.36 of a disc apart) and each tries four
  sizes × five stem lengths, keeping the first that touches nothing already standing (`apart`:
  rim against face, stem against face, in three poses of the nod); beads of the neck are kept
  only where they clear every disc and stem (`clears`). That gives the film's dense, disordered
  overlap: ≈ 500–600 discs at different heights (disc ≈ 0.245). The lean falls to almost
  nothing towards the crown (`down · n`): with stems leaning up everywhere they all made for
  the same point and the crown stayed bald. A rim is also kept out of the body (`offBody`). What did not work: stems square to a centred
  disc (long stems, body showing, "lollipops" on the silhouette): density needs short leaning
  stems, which need the disc set off or its upper rim enters the body.
- Scales move: `flap` (`WaveOptions`, `FleshOptions`; 0.09 on `tack`) nods each instance about
  its root (turn about instance Z) in a slow wave, 0 … +0.18 rad, in the vertex shader of the
  colour, depth and normal materials alike. The placement test covers 0 … 0.2.
- **Scales are not in `maxPenetration`.** Measure them with `tools/scalecheck.js`
  (`await import('/tools/scalecheck.js'); scaleCheck([0, 0.5, …])`): discs through discs, stems
  through discs, discs through beads, at given times of the wave. Six seeds × ten instants:
  0, 0 and 0; generation ≈ 1.2–1.6 s. It does not test scales against the body, and it copies
  the flap formula of `waves.ts` and the tack's proportions by hand: keep them in step.
- Iridescence (`iridescence` in `FleshOptions`): three's thin film in the highlights, plus a
  faint tint of the whole face (pink / green) in `flesh.ts`. The owner found a first tint driven
  by the angle of view "in the wrong frame of reference": the colours ran across the whole
  creature. It is now mostly a function of the place on the element with a phase of its own per
  instance (`vMot`), strength 0.17 × `iridescence`. `tack` 1, `pearl` 0.5, and 1 on the body
  **only where it is a thin sheet** (`aThin` > 0.3: the frills, also made glossier there).
- Checks: volants penetration at rest 0–0.0006 on four seeds (3 000–3 900 spines); ecailles
  see `scalecheck` above; shots anemone `[52.6, 51.0, 52.7]` (unchanged); straws read
  `[60.3, 56.7, 52.6]`, `[65.7, 66.8, 65.8]`, `[64.1, 65.9, 65.7]` and `[63.6, 63.7, 63.3]` on
  four captures of the same code: the ribbon moves, and a capture in a background tab does
  not land on the reference's instant, so ±5 there is noise (the picture is intact, looked
  at); `npm run build` passes. Not measured this time: frame rate and penetration over time for
  volants (the tab was in the background), frills against spines in motion (by eye only), and
  nothing tests a frill for crossing itself.
- Gaps: seen edge-on from below the wide frill still shows pointed pleats; the film's frills are
  fuller (more, deeper lobes that overhang) and its fur blunt and denser; our scales nod in one
  smooth wave where the film's flutter one by one; the old `scale` kind is left unused.

## Earlier: tenth session (2026-12-06)

**Tenth session (2026-12-06): technical pass — structure, cost, light through the flesh.**

- **Structure.** `creature.ts` → `src/creature/` (one file per archetype, `builder.ts`, `fit.ts`,
  `kinds.ts`, `types.ts`); `post.ts` and `motes.ts` → `src/post/` (one pass per file); `main.ts`
  split into `stage.ts` (renderer, scene, lights), `pipeline.ts` (passes), `settings.ts`,
  `pacing.ts`, `gui.ts`, `pointer.ts`, `focus.ts`, `compare.ts`; the wave/lean vertex code is
  `waves.ts`. Paths named further down this file (`src/post.ts`, `src/creature.ts`,
  `src/motes.ts`) are the old ones. The move alone is pixel-identical (max diff 1/255 on the
  bench stills). Dead code removed (`buildFrill`, `buildColumn`, `unitTentacle/Spine/Bead`,
  `pearl()`, the zero-intensity fill lights).
- **Tools.** `tools/bench.js` (`creatureBench.snap/time/breakdown/timeAll`: repeatable stills,
  frame time) and `tools/imgdiff.py`. GPU timer queries and `gl.finish` are useless on this
  tile-based GPU: frame time is the median of frames drawn back to back, each ended by a
  `readPixels`, pane in view. The first still after a page load differs: take a warm-up one.
- **Cost, same image** (≤0.006 % of pixels differ by more than 2/255), 1536×960: helix 16.4 →
  11.2 ms per frame, straws 21.2 → 12.4. Where it went: the coat's vertex shader works its
  per-instance frame out once (`coatSetup`) and uses the transpose instead of `inverse()`; the
  light-independent SSS factors are computed once per fragment (`sssSetup`); the DoF gather stops
  at the largest blur of its tile (`TILE`, max-CoC map) and skips sharp tiles. After the changes
  below: helix 12.0 ms, straws not re-timed after the last shader trim (14.6 before it).
- **The blotchy "texture" sliding over beads and bodies** (owner's report) was the light-through
  term: `sssCrossed` bracketed the thickness with eight shadow comparisons, which gave patches
  fixed to the shadow map's texels. It now reads the thickness as a distance. *Lesson:* three's
  PCF shadow target has an RGBA8 colour attachment, and the flesh's depth material
  (`RGBADepthPacking`) writes the packed depth into it: `light.shadow.map.texture` is a plain
  depth map for free (`sss.uSssDepth`, set in `stage.ts`). Two traps met on the way: a negative
  thickness makes `exp()` overflow and 0 × ∞ = NaN (black patches on the club heads, spread by
  the blurs); and on a lit slope the thickness is the map's own error, so the term is now only
  applied under the filtered shadow (`shaded`), a lit face getting a steady share instead
  (`uSssFill`, 0.07 = same mean brightness as before; 0.3 bleaches orange to yellow).
- **Finer translucency** (both subtle at their defaults, sliders in the panel): the inside of
  the flesh is uneven (`uSssCloud`, 1: what crosses it follows the slow octave of the skin's
  mottling, fixed to the element, at no extra noise lookup); the screen-space profile has a long
  tail (`uTail`, 0.25, added to the Gaussian — nothing is sharpened).
- **Checks.** Shots: anemone 52.9 / 51.5 / 53.4 (was 53.5 / 51.8 / 52.9), straws 64.3 / 64.6 /
  64.6 (was 64.9 / 65.2 / 64.8; still not taken at a fixed gait phase). Penetration: anemone shot
  0.0013, straws shot 0.0007, helix 0.0011 after 2 s of fixed steps (0.019 max seen free-running,
  within the range below). `npm run build` passes.
- **Gaps left by this session.** The sliding blotches were checked on stills (close-up before /
  after, `captures/glide-before-after.png`), not on a recorded sequence. Pompom, medusa and anemone
  were looked at on one still each after the light-through change (nothing wrong seen), not
  re-timed; dendrite neither. `Creature.coatDepth`
  is written by every archetype and read by nothing. Framing gaps of both shots are unchanged.

**Ninth session (2026-12-06), no change to the look or to the shots:** a loading screen
(`index.html`, lifted by `main.ts` after four frames), the panel folded at start, and the pointer
as a hand in the water (`touch` in `physics.ts`). Hovering parts and combs the coat (a push on the
guides, like the current) and gives the coat under it more room to lean (`touch.give`); a click
sends a ring through the coat. The body is not touched: a version that also pushed the flesh aside
was rejected by the owner (it changed the creature's overall shape; the stems are what must
react). Off in the comparison shots. Without `give` nothing showed: the lean saturates at `lim`
(median 0.16 element lengths on helix), which the current already uses up. With a still hand,
tips now move by up to 0.5 element lengths. Penetration, helix, 8 s of fixed steps with the hand
sweeping fast and a tap every 50 steps: p95 0.0025–0.0026 / max 0.014–0.021, against
0.0023–0.0027 / 0.014–0.017 idle in the same run; 0.0007 under a still hand. Shot diffs not
re-measured; ribbon not re-measured since `give` was added.

The owner's four remarks: render still "plastic" rather than milky and organic, not enough variety
of shapes, motion sometimes jerky, performance low. All measurements below are at the owner's
defaults (seed 838877425, palette orange, density 1.45, length 1.5, relief 1.75) on a 120 Hz
display, pane in the foreground.

| shot | mean abs diff RGB | penetration now (`maxPenetration`, exact, see below) | physics |
|---|---|---|---|
| straws (density 1) | 64.9 / 65.2 / 64.8 (was 52.3 / 48.9 / 45.5: **the ribbon's folds move with the gait, the capture was not taken at the phase the camera was fitted on** — retake at a fixed gait phase before reading anything into it) | 0.0004 standing, folded 0.0072 | ≈3.1 ms (was 12.7), 6566 elements, 770 guides |
| anemone | 53.5 / 51.8 / 52.9 (was 54.1 / 54.7 / 56.0) | 0.0014 | ≈3.5 ms (was 7), 1024 elements |

Free mode, per archetype (physics ms · pops per second from `tools/jerk.js` · penetration p95 / max
over 3 s of fixed steps · frame pacing reached):

| archetype | elements (guides) | physics | pops/s (before) | penetration p95 / max | pacing |
|---|---|---|---|---|---|
| helix | 1071 (167) | 3.2 ms (was 7.8) | 112 (7756) | 0.0026 / 0.017 | 60 fps, resolution ×0.8 |
| anemone | 1031 (126) | 2.9 ms (9.9) | 536 (11429) | 0.011 / 0.015 | 60 fps |
| straws (blob variant) | 2928 (416) | 3.5 ms (15.8) | 1081 (19555) | 0.006 / 0.010 | 40–60 fps at the resolution floor |
| pompom | 5921 (698) | 6.5 ms (26.4) | 163 (5049) | 0.014 / 0.036 | 40 fps at the resolution floor |
| dendrite | 612 (193) | 0.9 ms (1.1) | 6 (774) | 0.0008 / 0.0014 | 60 fps |
| medusa (new) | 1440 (239) | 2.1 ms | 52 | 0.005 / 0.006 | 60 fps |

**The penetration numbers are not comparable with earlier sessions.** `maxPenetration` is now an
exact all-pairs measure that also tests head against head (clubs, fingers); the old solver's own
figure missed those. Measured with the new metric, the *old* solver gave helix 0.049 median /
0.054 max, anemone 0.036 / 0.052, dendrite 0.029 / 0.039 — so the coats overlap less than before,
but the target of ≲ 0.003 is only met by dendrite and the two shots.

What changed:

- **Physics by guides** (`src/physics.ts`, rewritten). One element in eight is a guide: a damped
  spring on a dimensionless deflection, stepped at a fixed 60 Hz and interpolated to the frame.
  The others take the weighted deflection of their three nearest guides standing the same way
  (`FOLLOW`), saturated softly by the room their three tightest neighbours leave (`lim`). Contacts
  are then swept over everything (Gauss-Seidel, a correction `corr` that persists and is released
  slowly, bounded per frame so nothing pops), 1 to 4 sweeps while they still get somewhere, 2 at
  most above 3000 elements. Root displacement is exact (`WaveTable`: the wave field's sines per
  point, no trig per frame). The crest's swing choreography is no longer simulated.
- **Jammed pairs are removed at construction** (`JAM` in `pruneFlexible`): two elements that cross
  deep, high up (both sides of a crease leaning into each other) can't be parted by leaning and
  shuddered against each other for ever — that was most of the pops of the blob straws (10700/s →
  1081/s; penetration 0.087 → 0.010). Cost: 9 to 24 % fewer elements in creased bodies (straws
  blob 3841 → 2928, anemone 1224 → 1031), which shows as a little more body between the fingers
  of the anemone shot. A better fix would shorten the element instead of removing it.
- **Frame pacing** (`src/main.ts`, the loop). The stutter the owner saw was not the simulation:
  the page handed the GPU more frames than it could draw, and the browser stalled ≈95 ms every
  twelve frames to drain the queue. Now a frame is submitted only if at most one is still on the
  GPU (fences), frames are drawn every `cadence` refreshes (60 fps at most), and frames that miss
  their slot drive the resolution down a notch (×0.67 at the lowest: pixel ratio 1.0 on a 2×
  display), then the cadence. No GPU *time* is used: the GPU lowers its clock when it has spare
  time (the same frame took 13 ms back to back, 25 ms with pauses), and a time budget chased it
  down to 25 fps. `creatureDebug.pacing` shows the state; "résolution adaptative" in the GUI
  turns it off; it is off in shot mode (the straws shot then runs at ≈26 fps, full resolution).
- **GPU cost**: depth-only prepass before the colour pass (`ScenePass`, `prepassMaterial`), shadow
  maps rendered once per frame instead of three times and at 1024, multisampling only on the
  scene's own target (every post-processing pass was resolving 4× samples), translucent shadow
  lookups on two of the four key samples (reverted since, see below).
- **Soft bend** (`coatChord` / `coatSlope` in `src/flesh.ts`, `uSoft` = "courbure des tiges",
  0.6): a leaning element bends like a rod clamped at its root instead of turning stiffly about
  it; the tip still lands exactly where the physics put it.
- **Organic shapes** (`organicBow`, `organicSwell`, `uOrganic` = "irrégularité organique"): each
  element meanders sideways (most of it along a field that varies slowly over the body, so
  neighbours go the same way) and swells and narrows along its length; nil at the root and back
  on the axis at the tip, so the head stays on its capsule. Against the film this was the largest
  visible gap: ours were straight off the lathe.
- **Matte, powdery surface**: clearcoat and gloss cut on clubs, straws, beads, coins, paddles,
  fingers and the body; tone and roughness wander slowly over the skin (`mottle`), a few dark
  grains on fingers and body (`speck`, faded before they reach pixel size). None of the owner's
  render / SSS defaults were touched, and no sharpening term was added.
- **Variety**: new archetype `medusa` (a head crowned with ruffled cups, 5 to 8 tapering arms that
  curl, beads in bands on their backs, a fringe of fingers, tubes underneath); `helix` comes in
  three body forms read off the seed (`seed % 7`: conch, snake, horseshoe — the owner's default
  seed stays the conch it was).

Owner's feedback on the above, same day, and what was done:

- *"On a perdu un peu en esthétisme, surtout sur helix : avant les filaments longs s'animaient un
  peu indépendamment avec le courant, là ils ne semblent animés que par le mouvement général."*
  Followers took exactly their guides' lean, so the coat swayed as one sheet. Every element now
  adds a sway of its own (`physicsSettings.individuality`, 0.6, "indépendance des tiges"): small
  eddies a few elements across, closed form (no extra simulation), slower and wider on long
  elements, saturated with the rest. Cost: pops/s helix 112 → 214, anemone 536 → 1066, pompom
  163 → 301 (still 30–50× under the old solver); physics time unchanged. **Not yet judged by the
  owner** — if it is still too uniform, raise it, or give the guides a stiffness that depends on
  their length.
- *"Une sorte de voile en screen space avec des taches noires."* The motes. Their G-buffer
  material left alpha at 1, which the GI pass reads as "element 1, fully buried": it shaded them
  black, and a mote near the lens became a dark veil once the depth of field spread it. They now
  write alpha 0.9 (no element, open sky). On pale backdrops two motes in three were also tinted
  0.55 × backdrop by design; that is now 0.8. If a veil remains it is probably the adaptive
  resolution (the image is softer at ×0.67): try with "résolution adaptative" off.

- **The veil is still there for the owner, and was not the motes** (third message): "mappé sur
  l'objet mais comme en screen space", still visible with shadows and GI off. **Not reproduced.**
  Ruled out here, on the same machine: the depth prepass (identical close-ups with and without),
  shadow-map size (1024 vs 2048 identical), the mottling (`uMottle` 0 vs 1: no visible
  difference), and any pattern fixed on the screen — averaging the fine and the coarse detail of
  90 to 120 frames while the creature is spun leaves only noise. What looks like dark blots on
  the helix in stills are bead colour zones and short clubs, the same beads from any angle.
  The translucent shadow lookups are back on all four key samples (they had been cut to two,
  doubled: a pattern fixed in light space, the one suspect that could not be switched live).
  Not ruled out: something that only shows in motion, or the
  resolution changing. A "Diagnostic" folder in the GUI switches each stage; mottling and specks
  are now sliders (`sss.uMottle` 0.3, `sss.uSpeck` 0, none on rigid beads). Next step: a
  screenshot from the owner, or which switch removes it.

Open gaps, in order:

1. **Drawn shape vs collided shape.** The physics collides straight capsules; the shader now
   bends and meanders the shafts (up to about half a width mid-shaft). `maxPenetration` does not
   see that. Not visible in the captures taken, but nothing measures it: a check of the drawn
   axes (as `foldedPenetration` does for the ribbon) is missing.
2. **Penetration above target** on helix / anemone / pompom maxima (0.015–0.036): heads pressed
   together in dense spots; the per-frame bound on corrections trades depth for smoothness.
3. **Pompom and blob straws run at 40 fps** at the resolution floor: fragment-bound (5900
   bristles); the 96-sample depth of field (≈3.5 ms) and the GI are the next things to look at.
4. **Anemone shot**: fingers still too straight, too sparse and too evenly lit against the film's
   packed, curling ones; the pruning above made it slightly sparser.
5. **Straws shot**: needs a capture at a fixed gait phase (see the table) and a re-fit.
6. Resolution takes ≈2 s per notch to come back up after a heavy moment.

## Earlier: seventh session (2026-12-06)

The owner's GUI state is now the default (helix, orange, density 1.45, element length 1.5, relief
1.75, their render / SSS / motion values); shots pin the creature parameters they were fitted with.
`crest` is retired (builder kept, `void buildCrest`; frame still in `public/ref`); its place is
taken by `anemone` (film at 0:28, `#ref=anemone`, frame `public/ref/anemone.png`).

| shot | mean abs diff RGB | penetration (median / p95 / max over 240 steps) | physics |
|---|---|---|---|
| straws (density 1) | 52.3 / 48.9 / 45.5 | 0.0007 / 0.0027 / 0.0041 | ≈12.7 ms, 5622 simulated of 7575 drawn |
| anemone | 54.1 / 54.7 / 56.0 | 0.0004 / 0.0008 / 0.030 (3 steps of 300 above 0.004: heads of long fingers meeting) | ≈7 ms, 1181 elements |

Other archetypes at the owner's defaults: helix 0.0005 / 0.0008 / 0.003, ≈8 ms; pompom
0.0018 / 0.0064 / 0.0071, ≈23 ms (over target on both counts).

What changed:

- **Bodies**: `buildLobes` (geometry.ts) makes a body of blended balls (metaballs, outermost
  crossing along each ray from the origin); `growLobes` grows buds and short arms from a core.
  Used by anemone and pompom. `openness()` is 1 on convex parts and falls to 0.4 in the valleys
  between lobes, where elements must be shorter / thinner / closer. Helix is a conch (coil
  tightening upwards, wandering axis, tube tapering and pinching).
- **Variety in the coats**: three lengths mixed (stubs, bulk, a few long), girth in zones, hollow
  tubes mixed with solid fingers (anemone); mixed bristle lengths (pompom); short and long clubs
  mixed (helix); stubs and long rim straws (straws).
- **Anemone material**: `finger` primitives in three proportions (round tip at any length), one
  milky tone from root to tip. Colour is never painted: the first attempt (rose base → white tip,
  shadows tinted through the baked per-vertex visibility) looked like paint and showed straight
  white/pink boundaries — the owner rejected it. So was the second (an analytic chord through a
  cylinder plus a Fresnel rim: "pas naturel"). Third, current: `inner` gives the material a
  **scatter colour apart from its surface colour** (the instance's deep colour), as film
  renderers do. `sssBody` replaces the albedo in every transport term that already existed —
  terminator profile, transmission, and the far-travelled-light filter. Three things had to go
  for these thick elements, each of which drew a **pale band with a sharp edge** that came and
  went as the fingers swayed: (1) the translucent-shadow-map glow (`glowThrough`: thickness
  bracketed in a few steps of the shadow map — the owner singled it out on the term-by-term
  sheet), now off when `inner` is set; (2) a filter keyed to the light arriving, which turned
  every cast-shadow edge into a white/tinted boundary — the filter now follows the height along
  the element (`vCav.z`) and its baked occlusion, both continuous; (3) tinted light under cast
  shadows — what leaks under a shadow now keeps the surface colour and is much stronger (0.8),
  so a neighbour's shadow fades out instead of drawing a line.
  The owner then found the fingers too white and missed the film's rim: the albedo is lower
  (0.84), the filter has a floor in full light and is stronger face-on than along the silhouette,
  and a pale rim is added at grazing angles. Both are sliders ("teinte interne", "liseré":
  `sss.uInnerTint` 0.65, `sss.uInnerRim` 1.2) — a matter of taste, to be set by the owner.
- **Anemone packing**: fingers swell towards the tip by the splay of the bud they stand on
  (f^-1/4 of the body's field at the tip = 1 + length / radius of curvature), so the heads close
  over the body without pressing on each other.
- **Pompom discs** are `paddle` elements (disc on a stalk rooted on the body, simulated) instead
  of static spheres floating in the fur.
- **Physics cost**: contact passes stop as soon as one finds less than `physicsSettings.converged`
  (8e-4) to push apart; `still` elements are drawn and pruned but not simulated (straws deep
  inside closed folds, `enclosed && below > 0.4`); the extra passes for mid-sized coats now apply
  under 3000 elements (`midIterations` 8). Straws are denser than before (spacing 0.064, was 0.078)
  for about the same cost.

Later the same day, on the owner's request ("beaucoup trop lent… trop grand"), **straws was made
smaller**: four folds instead of five, coat height 1.8 instead of 3.0 (`bottom` −1.15), no bare
skirt — the sheet's lower edge is rounded like the rim (`buildSheet`) and coated, the straws
turning down over it — and `b.fit = 0.8` keeps it small on screen instead of scaling it up to
the common size (which made the straws coarse). At the owner's defaults: 6383 straws drawn (about
11 000 before), 4335 simulated, ≈14 ms a step, penetration 0.0006 / 0.0033 / 0.0035. The shot
was re-framed (camera closer, density 1.6): 6537 drawn, ≈10.7 ms, 0.0002 / 0.0008 / 0.0010 —
but it no longer matches the film's tall columns running out of the bottom of the frame; see the
diff below.

Open gaps:

- **Anemone is far from the film** (the owner: "on est très loin du film", mainly translucency).
  The owner said the scatter-colour version is on the right track; the band fix has not been
  judged in motion by them yet (three instants checked here, no band). Still off: fingers
  straight and alike (the film's are sinuous, of very unequal girth), shadows greyer than the film's,
  blue showing in the valleys, framing and grade not fitted (`tools/fitgrade.py`). The
  screen-space diffusion (post.ts) still spreads all channels alike on white.
- **Still straws** are not seen by `maxPenetration`; a simulated straw can lean into one. Not
  checked visually in the folds.
- **Pompom**: penetration p95 0.006 and ≈23 ms at the owner's density; the body shows through
  in the valleys.
- At the owner's density (1.45) straws was 27 ms before this session; not re-measured after it.
- `tools/cmp.sh crest` no longer has a shot to capture.

## Earlier: sixth session

### Sixth session: owner's five remarks (artefact, generation time, crest, locomotion, straws)

| | crest | straws |
|---|---|---|
| mean abs diff RGB | `[53.4, 55.7, 53.3]` (was `[47.8, 50.2, 47.1]`) | `[54.1, 48.8, 44.7]` (was `[61.5, 55.3, 45.7]`) |
| tones 10/30/50/70/90/98 | `[93, 170, 183, 201, 227, 238]` | `[15, 55, 101, 155, 185, 214]` |
| penetration p95 / max | 0.0007 / 0.0018 | ≈0.001, isolated peaks to 0.007 |
| elements | 306 trumpets, 753 ball stalks, 6906 pearls | 5649 straws |
| generation | ≈2.0 s (was ≈5.3 s; 10.4 s → ≈2.5 s with density/length/relief at their maximum) | ≈2.1 s |

Crest moved *away* from the film frame on purpose: the owner asked for shorter collared stems
and room for small white ball-tipped stalks, which the frame does not show.

- **White patches with a black rim** (owner's screenshot, dendrite close-up): a negative colour.
  `1 − uCrease·crease` goes below zero when the "traits de contact" slider is above 1 (it went
  to 1.5); the subsurface blur spreads the negative value and the Neutral tone mapping turns a
  negative orange into a bluish white, black where it crosses zero. Reproduced only by forcing
  `crease = 1.5` (a debug view of negative pixels showed nothing at any other slider extreme);
  the owner's exact settings were not recovered, so this is the likely cause, not a proven one.
  Fixed by clamping both shade terms, the composite and the material output to ≥ 0; slider now 0..1.
- **Generation time**: `creature.timings` gives the milliseconds per stage. Scatter uses a dense
  head/next grid instead of a string-keyed map and turns candidates down before calling the
  spacing function; crest's `coords` searches locally; `fitRigid` visits the capsule's own box;
  the bake has a second grid for small elements and keeps its 40 nearest by insertion; `relax`
  stops when nothing moves or overlaps. Same counts as before for the same seed.
- **Start-up overlaps**: the coat used to be relaxed in the previous creature's wave field
  (`uAnchor/uReach/uSize` were set afterwards) and the gait came on at once: 0.03 of
  penetration for the first 1.5 s. The uniforms are now set before `relax`, and the gait,
  current and drag ease in over 2.5 s.
- **Locomotion** (`src/motion.ts`): the gait has its own clock (`motion.cadence`, strides per
  second, `waves.uGaitPhase`) — it used to run on the ambient waves' speed. Larger amplitudes,
  burst-and-coast effort (the creature runs ahead in the frame and the operator catches up),
  faster wander, heave; more and larger motes, tinted against the backdrop, plus far flakes.
  Shots keep the amplitude their cameras were fitted with (`motion.gait = 0.67`).
- **Crest**: stems stop at `SKIRT = 1.08` (was the foot, 1.3), cups 0.22 wide; the bristles are
  replaced by `clubShort` ball stalks from `SKIRT + 0.25`, a single layer of pearls carpets the
  valleys from `SKIRT + 0.13`, the body is nearly as pale as the pearls. `SWAY_ROOM` keeps
  rigid beads clear of the stems' swing.
- **Straws**: one sheet folded in a meander (`buildSheet` in `src/geometry.ts`, five folds),
  straws on both faces and over the rim, shorter and thinner in the hollow of the turns. The
  upright gait is a wave of compression across the folds. Camera raised by 0.43. Straws stay
  light orange (less cream in base/tip, `uSssPale` 0.3 → 0.16) after the owner found them
  turning pale yellow.

Gaps / to do next:
- Physics cost rose with the ball stalks (crest ≈ 9–14 ms per step measured in a hidden tab,
  5.3 before; straws ≈ 15 ms): measure in the foreground and trim if frames drop.
- Straws: isolated penetration peaks (0.004–0.007) during bursts; the rim's ridge shows bare
  between the splayed straws; camera not refitted on the film frame for the new shape.
- Crest: pops per second not re-measured since the ball stalks; the ball stalks read as a
  regular grid of dots from afar (vary sizes).
- The owner has not yet judged the milky look restored last session, nor this session's motion.

## Earlier: fifth session (2026-12-05)

### Fifth session: render pass by the technical artist, soft contacts, locomotion

Numbers at the end of the session (both shots, gait on, `travel` 0 as always in shot mode):

| | crest | straws |
| --- | --- | --- |
| tones 10/30/50/70/90/98 (film) | `[74,128,183,200,224,238]` (`[42,113,148,194,222,241]`) | `[19,50,92,153,186,218]` (`[11,52,133,184,202,214]`) |
| mean abs diff RGB | `[66.9, 68.2, 62.6]` (was `[75, 78, 67]`) | `[62.2, 56.0, 47.4]` (unchanged) |
| purple / orange hue, sat, value (film) | 254.6°, 0.34, 0.50 (254.2°, 0.34, 0.41) | 28.4°, 0.74, 0.53 (29.7°, 0.65, 0.66) |
| penetration over 5–6 s after 2 s: p95 / max | 0.0007 / 0.0047 (old code, same run: 0.0003 / 0.0072) | 0.0025 / 0.0045 (old: 0.0016 / 0.0027) |
| pops per second, p99.9, max, rms (`tools/jerk.js`) | 594, 0.042, 0.23, 0.0034 (old: 1 383, 0.125, 0.74, 0.0100) | 1 091, 0.023, 0.18, 0.0025 (old: 3 989, 0.042, 0.73, 0.0046) |
| physics per step, background tab | 9.7 ms (old 7.0) | 16.0 ms (old 11.4) |

Straws penetration is above the 0.003 target at its peaks since the gait: lower the upright gait
(`amp` in `motion.ts`, or `motion.gait`) or give the straws 6 passes (p95 0.0015, + 30 % time).
Frame rate was not measured (pane hidden all session).

**Rendering** (all in `src/flesh.ts` fragment side, `src/post.ts`, `src/primitives.ts`):

- **Subsurface blur that knows the elements** (`SubsurfacePass`): the G-buffer alpha carries an
  element id (1..31, hash of the instance root; `GBUFFER_IDS`) plus the baked visibility; the
  blur hardly crosses from one element to the next (`uCross` 0.12) and is bounded on screen
  (`uMaxSpread`). This, not the depth of field, was what smeared pearls and cups in close-up
  (0.03 world units is 29–50 px there).
- **Contact shadows and crease lines in screen space** (composite of `BitmaskGIPass`, full
  resolution): 8 depth steps towards the key plus an unsharp mask of depth. `render.contact`
  0.6, `contactLength` 0.12, `crease` 0.6, `creaseRadius` 0.012, `giOcc` 0.7.
- **Closed-form cavity occlusion** (`cavityLight`): `aShade` is now a vec3 (shade, cavity depth,
  lip); the sky seen from the bottom of a tube is `1 − h/√(h²+4)`. Dark bores for the straws,
  plum throat and thick rounded lip for the cups, heap occlusion and a shell profile for the
  pearls, which no longer cast shadows (their four hard shadows spotted the stems). Material
  options `cavity`, `deepInside`, `deepTip`, `lip`, `heap`.
- **Colour hygiene of the subsurface term** (`sssSetup`, `sssReach`, `sssChroma`, `sssGlow`): the
  fixed red-biased extinction made whites beige; reach and tint now derive from the albedo.
  `uSssDeep` 1.3 → 0.5, new `uSssPale` 0.3.
- **Depth of field rewritten** (`DofPass`): area-weighted scatter-as-gather, the sharp no longer
  bleeds onto the blurred, near field composited, highlights clamped (`uHighlight` 1.6).
- **Per-shot ASC-CDL grade** (`FinishShader`, `gradeSlope*/Offset*/Power*` in `shots.ts`), fitted
  by `tools/fitgrade.py` from `tools/families.py` populations, on a capture with a neutral grade.
- Tried and dropped: wider or cross-element subsurface (mush again), shadow radius 8 for the
  pearls, a back key on the crest (yellow stems), grading by histogram matching (tinted the
  backdrop), `uSssPale` 0.6. The 3D occupancy volume was not built.

**Contacts** (`src/physics.ts`; measure with `tools/jerk.js`: load it in the page, `creatureJerk(6)`):

- A **cushion** before the hard contact (`cushion()`, once per frame): a spring that starts from
  nothing at `skin` × radii and only counts compression beyond the rest pose, and a squeeze film
  that takes `film` of the approach speed along the normal (sliding is free).
- **Plastic contacts** (`settle()`): what the solver moved a tip by no longer turns into velocity
  beyond stopping the approach. Before, a tip pushed out of an overlap was flung about sixteen
  times the depth (Verlet, damping 0.94).
- Contacts next to the roots **fade in** over `rootFade` (0.02 in s² + u²) instead of switching on
  at five-fold leverage. `maxPenetration` counts them by that weight; `maxRootPenetration` is the
  raw depth in that band (0.016–0.037), which continues the region the solver ignores by design.
- Nearly **parallel** capsules take their contact towards the tips (`PARALLEL`), where the closest
  pair of points used to jump from end to end.
- `substep` is split into `cushion` / `solve` / `settle`: as one function it ran twice as slow
  (too big for the JIT), and `Math.hypot` in a hot loop costs as much again.

**Locomotion** (`src/motion.ts`, GUI folder "Déplacement", `creatureDebug.motion`):

- **Gait**: one wave from head to tail added to the wave field (`gaitField` in `flesh.ts`,
  mirrored in `waveDisp` of `physics.ts`). Heading = principal axis of the body; long bodies
  undulate, compact ones squeeze and stretch, creatures on a foot lean and whip. The physics
  tilts each element (and its floor) with the sheared surface; the shader follows because it
  aims the drawn element at the simulated tip. Phase is a function of the wave clock, so
  stepping by hand moves it too.
- **Travel** as a treadmill: the creature stays near the origin (lights, shadow maps and bake
  stay valid) on a rig that carries its attitude (wandering yaw, bank, pitch, recoil) and its
  lead on the camera, which follows with `lag`; the water streams back over the coat
  (`physicsSettings.flow`, `drag`), and out-of-focus motes drift by (`motion.motes`).
- Shot mode sets `travel`, `wander` and `motes` to 0: the frame stays fixed, the gait stays.
  When stepping by hand for a capture, also call `locomotion.update(1/60)`.
- **Motes redrawn** (2026-12-06, owner: "un peu trop basique"): no longer opaque spheres in the
  scene blurred by the DoF gather, but `MotesPass` (`src/motes.ts`), drawn over the DoF output.
  Each mote computes its own circle of confusion (same formula and uniforms as `DofPass`) and
  draws a feathered fleck or disc; steep size law (dust, flecks, 4.5 % flakes), tumbling glint,
  warm-to-cool whites, per-mote eddies, occlusion from the G-buffer depth. Additive on dark
  backdrops, laid over on pale ones (three in four lighter than the backdrop, one darker).
  They are no longer in the G-buffer, so GI/SSS never see them. **Not yet judged by the owner.**

**Crest recomposed, milky look restored** (end of the fifth session; supersedes the crest column
of the table above and the layout figures of the "mound pass"):

- The film's tube is thin for its mounds: a band about one cap-length thick with two courses in
  view. `buildCrest` now has `R` 0.58 (was 1), **3 mounds around** (`AROUND` 3, `SHEAR` 1; was
  5 / 2), `Av` 0.46, `HUMP` 0.6 (relative to R), paler body (`lerp(p2, white, 0.6) × 0.85`: what
  shows between stems reads as stem, not olive), cups darker (`deepTip` 0.8, `gradRange`
  `[0.3, 0.8]`). Counts: 306 stems (of 306), 618 bristles, 5 222 pearls.
- **Camera fitted, not guessed**: a search in the page over the angle around the tube axis, the
  offset along it, the distance and a lift, scoring each view by mean abs diff against the film
  frame at 160 × 90 (≈ 37 ms a view, 500 views in 20 s). Result `[1.85, −0.851, 4.707]` →
  `[0.024, −0.079, 0.306]`. The global optimum sat at the tapered end of the tube (bare body);
  the one kept is the best away from the ends. The search hit its largest distance (4.8): the
  film is probably a little closer, with larger elements.
- Crest now: tones `[49,146,178,199,221,234]` (film `[42,113,148,194,222,241]`), purple 258.5°,
  0.42, 0.34 (film 254.2°, 0.34, 0.41), **mean abs diff `[47.8, 50.2, 47.1]`** (was
  `[66.9, 68.2, 62.6]`); penetration over 6 s: p95 0.0002, max 0.0011; 264 pops per second, max
  0.13; physics ≈ 5.3 ms. Straws: `[61.5, 55.3, 45.7]`.
- **Milky look** (owner, same day: "on a perdu un peu l'aspect laiteux"): the element-aware
  subsurface blur at `uCross` 0.12 and the contact / crease lines at 0.6 had made everything
  crisp. Defaults are now `uCross` 0.5, `uMaxSpread` 0.026, `contact` 0.3, `crease` 0.3, `giOcc`
  0.35, and the first two are in the GUI ("SSS entre éléments (laiteux)", "SSS étalement max").
  `sssRadius` 0.05 on top of that is mush again. A/B sheet: `captures/milk-sheet.png`.

Biggest gaps now, in order:
1. **Crest scale and mid-tones**: elements a little small in frame (bring the camera in and
   re-fit, or thicken stems and cups); p30 146 against 113: the stems' shadowed sides are too
   light; ridges of cups should be thicker and more ruffled, valleys still show some body.
   (Was: **Crest composition and coverage**, now largely done: olive body visible between the stems (the film shows
   none), one mound and a half in frame instead of three; the top-right backdrop is dark in the
   film (framing). The pixel diff will not mean much before this.)
2. **Pearls**: still opaque matt beads, spaced out; the film's are a tight heap of milky glass.
   Next: a thickness pass (back − front depth of the pearls) for transmission, denser placement.
3. **Cups**: dark purple is 3 % of the frame against 10 %; push `deepTip` / `deepInside`, ruffle
   the lips (geometry: re-check penetration).
4. **Straws mid-tones** (92 against 133) and saturation; greens too blue (133° against 107°);
   straws thicker and fewer than the film's.
5. **Free mode**: the crest tube ends in a flat cut, which shows now that it swims.
6. Remaining pops are mostly crest bristles against pearls (rigid spheres do not tilt with the gait).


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
- **Path-traced reference, not real time** (removed 2026-12-06: it worked badly and was of no
  use; was `src/pathtrace.ts`, key **P**, GUI folder "Path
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

### Volants: proportions and fold shape (2026-12-06, after three remarks from the owner)

- Proportions read off the film (0:12) in tube radii: wide frill ≈ 1.2 beyond the surface, a fold
  every ≈ 0.5; dark frill ≈ 0.65, a fold every ≈ 0.33; violet one just past the wide one; the
  three rooted side by side; fur ≈ 0.25 R long and dense. Ours were twice too wide and the fur
  twice too long: widths, fold counts and fur set accordingly, no spines between the frills, and
  the wide frill stands up across the view (`facing`).
- Fold shape: a meander (sideways sin − 0.067 sin 3, along sin 2 + 0.045 sin 4, swing 0.6 of a
  fold's length, curl 1.17, lap growing as the square of the swing). Pure, it read as machined
  ("too regular / artificial"): `buildFrill` now lets the fold length wander (0.5–1.5 × the mean
  over a few folds, phase integrated along the tube), long folds deeper and overhanging further,
  with a separate ±16 % depth drift. `aFrill4.x` carries the distance along the tube so that the
  rows still billow together.
- Squeezed folds (inside of a tube bend) are made shallower by the same factor: at full depth
  they crumpled into each other there.
- Checks: spine penetration 0 on seeds 11, 4, 23 at rest; `npm run build` passes; folds seen to
  travel on uTime-stepped stills (background tab), not watched live.
- Gaps: the film's edge is ruffled much tighter and finer than ours (small omega loops on a
  pleated fan), its tube coils on itself; nothing tests a frill crossing itself or the spines in
  motion; frame rate not measured for this creature.

### Trompe: a new creature after film 0:14 (2026-12-06)

- `archetypes/trompe.ts`, palette `calice`. A heap of blended balls packed with short open tubes
  (`straw`, ≈1 500, bores varying with a noise), a ribbed neck flaring into a bell, a fringe of
  `rod`s in two rows round the rim, `clubShort`s on the back of the flare, two thick collars
  (`buildFrill` along a circle round the axis, seam underneath) and a tail of `hair`s.
- Neck, flare, lip and inside of the bell are one surface: `buildRevolve` (geometry.ts), a profile
  turned about a straight axis that may double back and whose radius varies round the axis (ribs
  outside, ripples inside).
- Checks: `maxPenetration` 0.001–0.004 over seeds 11, 4, 23, 7, 31 right after generation (two
  seeds above the 0.003 aim; the reading moved between two runs of the same seed); `npm run build`
  passes. Not measured: frame rate, penetration over time, the collar or the bell against the
  coat in motion (neither is simulated).
- Gaps with the film: its body is several distinct cauliflower lumps, ours reads as one ball;
  its tubes are funnel-mouthed and of more varied sizes; its neck ribs are free-standing
  lamellae, ours a relief; its bell is deeper and redder inside with violet clubs on the lip;
  its collar is evenly lit cream (ours has dark patches in the folds); its tail is far longer and
  denser (most of our hairs are pruned for overlapping).

### Light seen through the flesh, and the lighting for it (2026-12-06, owner's request)

- Owner: the film shows "une jolie lumière par transparence", the project not at all; and the
  lighting should be revisited to favour it.
- Finding: the shadow maps hold the faces turned away from the light (three's default shadow
  side), so the thickness read for a part's own far face is nil: the "crossed" term only ever
  lit what stands behind another part, and a face turned away from a light got the wrap of the
  terminator and the narrow forward lobe, nothing else.
- Added `uSssBack` (flesh.ts, GUI "lumière par transparence", default 1.2): every light gives
  the face turned away from it a diffuse share, in a deepened shade of the part's colour
  (albedo^2.2 brought back to its level), warmed half way by `uSssTint`, scaled by `vThin` and
  the material's glow, lightly clouded. Applies to the back light too, which has no shadow map:
  nothing but `vThin` stands for the thickness there.
- Lighting defaults changed (were the owner's: key (-4.5, 6.2, 3.2), back 2.5): key box nearly
  overhead (-3.4, 7, 0.6), back light 3.2. Shots keep their own key.
- Trompe: bell wall and ribs made more translucent (`thin` 0.95 inside, 0.55-0.9 outside).
- Measured, same session, `uSssBack` 0 → 1.2 with the full warm tint: anemone
  53.1/50.6/52.5 → 53.5/53.9/55.7 (worse: white fingers pinker, and the two captures are not the
  same instant), straws 65.7/66.8/66.0 → 65.3/66.7/66.6. The tint was halved after that and the
  shots not measured again. `npm run build` passes.
- Still far from the film: its back-lit walls glow deep red-orange and its folds have warm
  shadows; ours gain luminosity and some saturation only. The black patches in the trompe's
  collar are the dark body seen at the bottom of the folds, not the material.

### Lighting rebuilt round the key (2026-12-06, owner: "trop plat", "rendu démo 3D")

- The owner judged the previous step (light seen through the flesh, key overhead) flat, and the
  film's lighting "beaucoup plus travaillé et cinématographique".
- Measured on the trompe (luminance percentiles 5/25/50/75/95 over the body): everything on
  0.29/0.47/0.73/0.87/0.93; key off 0.20/0.36/0.62/0.76/0.88; key alone 0.15/0.28/0.46/0.61/0.79.
  No single fill mattered (each off moved the median by 0.01-0.08), together they lit the
  picture without the key: ambient scattering, screen-space bounce, environment, and the back
  light, which casts no shadow and reached every face turned to the camera. Film frames: 10th
  percentile 0.10-0.19 where ours had 0.35.
- New defaults (settings.ts; old values in the comment there): key close (4.5 instead of 8) at
  (-3.5, 6.5, 2.5), keyLight 12, shadow 0.9, directOcc 0.9, ao 1.5, environment 0.07, gi 0.8,
  backLight 1.8, vignette 0.22, and `sssAmbient` 0.18 — now a render setting (was the uniform's
  own default, 0.66), so a shot can override it.
- flesh.ts: from the back light (the directional one, flagged `sssRimLight` in the light loop)
  the diffuse light-through only reaches outlines; from the keys it is unchanged.
- The anemone shot keeps the former, milky lighting as its own override (with the new defaults
  it went from 53 to 59.7/58.7/59.0); straws keeps `gi` 1.78 and `sssAmbient` 0.66.
- After: anemone 53.1/52.1/53.3, straws 64.7/61.2/59.4 (straws is known to wander 60-66 between
  captures). `npm run build` passes. Trompe seed 4 `maxPenetration` 0.0023.
- Not done: the film's backdrop gradients differ shot by shot (dark above and bright below at
  0:12), its shadows are deep but coloured where ours can go black between elements (medusa),
  and nothing was judged in motion or at the owner's own camera.

### Fill cut a second time (2026-12-06, owner: "continue, mais l'ambient est trop fort")

- Lowering only the ambient settings (environment, sssAmbient, gi, backlit) no longer changed
  the picture. Under-exposed to stay off the tone curve, on the trompe: lit side 0.44, side away
  from the key 0.29; key off 0.09 both; every fill off 0.13 / 0.06. What lifted the far side was
  spread over the back light, the baked bounce, the wrap, the two light-through terms and the
  ambient scattering, each for 0.03-0.07.
- New defaults: environment 0.03, sssAmbient 0.05, gi 0.6, backLight 0.6 (settings.ts);
  uSssScale 0.8, uSssWrap 0.35, uBounce 0.6, uSssThrough 1.2 (flesh.ts; these four are not
  render settings, so the shots take them too).
- Trompe, tone-mapped: lit side median 0.71 → 0.66, far side 0.57 → 0.43 (10th percentile
  0.22 → 0.16).
- After: anemone 52.4/50.8/52.1, straws 65.5/66.9/66.4 (inside its usual 60-66 wander, at the
  top of it). `npm run build` passes.
- Still open: black between the medusa's cups (the film's shadows keep a colour), backdrop
  gradients per shot, nothing judged in motion.

### Fill cut a third time (2026-12-06, owner: "encore moins d'ambiance")

- New defaults: environment 0.008, sssAmbient 0, gi 0.25, backLight 0.15, shadow and directOcc
  1, keyLight 14, keySize 1.1 (settings.ts); uSssScale 0.45, uSssWrap 0.18, uBounce 0.2,
  uSssThrough 0.7 (flesh.ts). The anemone shot keeps keySize 1.55.
- Trompe, tone-mapped: lit side median 0.67 → 0.64, far side 0.44 → 0.36 (10th percentile
  0.17 → 0.13). Diminishing returns: the two steps tried gave 0.38 and 0.36. What lights the
  far side now comes from the key itself (its light through the flesh, `uSssBack`, the
  screen-space subsurface blur, the size of the box), not from ambient terms.
- After: anemone 51.0/49.6/49.9 (a little better), straws 66.0/67.3/66.3 (top of its usual
  wander). `npm run build` passes.
- Still open: black between the medusa's cups, backdrop gradients per shot, nothing judged in
  motion.

### Key moved to the side (2026-12-06, owner's go-ahead)

- Default key direction (-3.5, 6.5, 2.5) → (-6, 4, 2.5), same distance. Trompe: flank towards
  the key 0.56 → 0.47 (median luminance), lower far flank 0.38 → 0.31 (10th percentile
  0.17 → 0.11). A lower, purely lateral key (-6.5, 3.2, 0.8) gave the same far flank.
- Both shots carry their own key: not measured again. `npm run build` passes.
