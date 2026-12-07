# Subsurface scattering upgrade — implementation plan and handoff

Source: *Real-Time Subsurface Scattering via Hybrid ReSTIR-Path-Tracing and Diffusion*
(Tianyi Zhang, Eugene d'Eon, NVIDIA, SIGGRAPH 2025 Advances in Real-Time Rendering; open-source
reference implementation in NVIDIA RTX Character Rendering, github.com/NVIDIA-RTX/RTXCR).
This file is the reference for continuing the work from another session: read it, then
`docs/PIXEL-PERFECT.md` (the general loop and constraints), then update the **Status** section at
the bottom before ending a session.

Constraints that still hold: three.js / WebGL2 only, real time, wave animation kept, no visible
interpenetration, owner's look settings are not reverted without asking.

## 1. What the paper says (the parts that matter here)

1. **Key observation (slide 44).** When the curvature of the object is comparable to the mean free
   path (mfp), most of the appearance comes from **zero scattering** (the *boundary term*: light
   that crosses the volume unscattered, `T(d) = exp(-σt d)`) and **single scattering** (one
   scattering event in the volume). Higher orders only soften / saturate.
2. **Diffusion profiles fail there (slides 36–42).** Burley / screen-space diffusion assumes a
   flat, semi-infinite slab. On thin or curved parts (relative to mfp) it overshoots: spot too
   large, too much energy, no awareness of thickness or concavity.
3. **Hybrid method.** Single scattering is computed exactly (ray casts inside the mesh: exit
   distance `d`, scatter distance sampled in `[0, d]`, Henyey-Greenstein phase, second exit
   distance towards the light). Multiple scattering comes from a diffusion profile **with the
   single-scattering part removed**: `R_n(r) = R(r) − R_1(r)`, otherwise single scattering is
   counted twice and the result is oversaturated and too bright (slide 71).
   - Burley: `R(r) = A s (e^{-s r/ℓ} + e^{-s r/(3ℓ)}) / (8π ℓ r)`, `s = 1.85 − A + 7|A − 0.8|³`.
   - Fitted `A(α) = (1 − √(1−α)) / (1.554 √(1−α) + 1)` (diffuse transmission, IOR 1.4).
   - Single-scattering profile: `R_1(r) = 0.0423281 (e^{-5.434 r/ℓ} + e^{-1.8113 r/ℓ}) / (ℓ r)`.
4. **Material parameterisation (slide 29, Kulla & Conty 2017).** Artist colour `C` and scatter
   distance `mfp` (plus a scale and anisotropy `g`):
   `S = 4.09712 + 4.20863 C − √(9.59217 + 41.6808 C + 17.7126 C²)`,
   `α = (1 − S²) / (1 − g S²)`, `σt = 1 / mfp`, `σs = α / mfp`.
5. **Distance sampling inside a known exit distance d (slide 60):**
   `t = −ln(1 − ξ (1 − e^{−σt d})) / σt`, `p(t) = σt e^{−σt t} / (1 − e^{−σt d})`.
6. Not usable in WebGL: hardware ray casts against a BVH, ReSTIR (refraction-direction reservoirs),
   DLSS-RR denoising, hero-wavelength channel CDF (we evaluate RGB together, deterministically).
   Usable ideas: albedo demodulation before blurring, LTC area light + ratio shadow estimator.

## 2. Where the project stands (before this work)

All of the translucency is in `src/flesh.ts` (`SSS_FUNCTION`, `sssSetup`, `sssDirect`, the
`lights_fragment_end` block) and `src/post/subsurface.ts`. Every term is of the *diffusion*
family, hand-tuned:

| term | where | nature |
|---|---|---|
| wrapped terminator, curvature-dependent | `sssWrap`, `sssDirect` §1 | pre-integrated diffusion (Penner) |
| leak past cast-shadow edges | `sssLeak` | heuristic |
| "through" towards the viewer | `sssThrough`, `pow(dot(v,-h), uSssPower)` | Barré-Brisebois, crude phase function |
| back-lit diffuse glow | `sssBack` | heuristic |
| light crossed from the shadow maps | `sssCrossed`, `sssCrossTint` | boundary term on the light side (translucent shadow maps) — the only physically based one; **off for `inner ≥ 2/3`** (fingers) |
| ambient scattering | `uSssAmbient` in `lights_fragment_end` | constant glow |
| deep / pale colouring | `uSssDeep`, `uSssPale` (`pow(hue, k)`) | heuristic stand-in for α^n |
| screen-space blur | `SubsurfacePass`: Gaussian + tail, hard-coded per-channel sigmas | diffusion, applied to final colour (albedo and highlights included) |

There is **no view-dependent single-scattering term**. Elements (fingers, straws, spines, beads)
have radii ≈ 0.03–0.15 world units, the same order as `uSssRadius` (0.17): exactly the regime
where the paper says diffusion fails and single scattering dominates. The history in
`PIXEL-PERFECT.md` shows the double-counting symptom (turning terms up blows whites out / bleaches
orange to yellow).

## 3. Plan, in order

### Phase 1 — analytic single scattering on instanced elements (prototype: fingers)

Idea: the paper ray-casts to find distances inside the volume. Our elements are lathe primitives
with a known axis and radius, so the distances are closed-form in the fragment shader — no BVH,
no noise, no denoiser.

- Local model of the element at the fragment: an **infinite cylinder** (radius `r`, axis `a` =
  `vAxis`, centre line through `P − r·n⊥`) on the shaft; a **sphere** (centre `P − r·n`) on the
  round head; blended on `aGrad`.
- View ray inside: `w = refract(−v, n, 1/1.4)`; exit distance `d` (ray–cylinder / ray–sphere).
- Deterministic quadrature: `N` (4) stratified ξ, `t_i` from formula §1.5 with a grey `σ̄t`;
  per channel weight `σs_c e^{−σt_c t_i} / p(t_i)`.
- At each `x_i = P + t_i w`: distance to the surface towards the light `d_L` (same intersection),
  attenuation `e^{−σt_c d_L}`.
- Phase: Henyey-Greenstein with `cos θ = dot(w, L)` (light propagating along −L, scattered back
  along −w).
- Visibility: other elements between the light and the element. Spot keys: one lookup of the
  shadow map's packed depth at the light-side exit point of the middle sample (cheap test against
  `uSssDepth`, like `sssCrossed`). Back light (directional, no map): visibility 1.
- Coefficients: `σt_c = 1 / (mfp · sssReach_c)` (channels that travel further, as the rest of the
  shader already says), `α` from the scatter colour `sssBody` through the Kulla mapping (§1.4).
- Output added to `reflectedLight.directDiffuse` per light, × (1 − F) twice (entry / exit, F≈0.04),
  × a strength uniform.
- **Avoid double counting:** the crude `sssThrough` term is the old stand-in for the same light;
  on materials with single scattering it is scaled by `1 − uSsReplace`.
- Opt-in per material (`FleshOptions.single`), first on `fingerS / finger / fingerL` (anemone shot).

Uniforms (in `sss`, panel + `creatureDebug.sss`): `uSs` (strength, 0 = off), `uSsMfp` (world
units), `uSsG` (anisotropy), `uSsReplace` (share of `sssThrough` removed).

Checks: anemone shot before / after (capture + `tools/compare.py` against `public/ref/anemone.png`),
frame time (`creatureBench.time()`, pane in view), penetration unchanged (shader-only change, no
geometry), `npm run build`.

### Phase 2 — extend single scattering

- Other kinds: spines, rods, clubs (cylinder + sphere head), beads / pearls (sphere), straws
  (hollow: annulus — ray against two cylinders, wall chord), trumpets (cone, later).
- Bending: the shader bends and swells elements (`coatBow`, `coatSwell`); the local cylinder uses
  the *vertex* tangent rather than the instance axis if the error shows.
- The body (not instanced, arbitrary mesh): back-face depth pre-pass → view-side thickness; the
  light-side thickness is the existing `sssCrossed` / `SSS_BULK` reading.
- Cost control: single scattering only for the key centre + back light rather than per key sample
  if the four samples cost too much; `N` = 3 on light meshes (`PRIMS_LIGHT`).

### Phase 3 — screen-space blur with a Burley multiple-scattering-only profile

`src/post/subsurface.ts`: replace the Gaussian + `uTail` with Burley `R(r)` sampled per channel
(`s` from the albedo), minus `R_1` on pixels whose material carries explicit single scattering
(needs a flag in the G-buffer alpha or a material id). Golubev 2018 for the sampling.

### Phase 4 — physical material parameters

Per material `(C, mfp RGB, g)` → `(σt, σs, α)` shared by every term (boundary, single, profile,
wrap LUT built from `R_n`), replacing `uSssDensity`, `sssReach`, `sssColor(pow…)`, `uSssDeep`,
`uSssPale` where they overlap. Breaks every tuned look: needs the owner's agreement and a re-fit of
both shots.

### Phase 5 — independent improvements suggested by the paper

- **Diffuse / specular split before the blur** (albedo demodulation, slide 102): MRT in `ScenePass`
  (diffuse lighting / albedo in one target, specular + clearcoat in another), blur the first,
  multiply back. Replaces the luminance threshold `smoothstep(0.9, 1.6)` in `SubsurfacePass`.
- **Soft box as an LTC rectangle light** (`RectAreaLight`, works with `MeshPhysicalMaterial`) with
  the four shadow maps kept for a visibility ratio (Heitz 2018). To check first on a close-up of a
  glossy bead: the four spot samples may show as four highlights.
- Transmission weighted by (1 − Fresnel) of the coat layers (slide 85: layering shifts colour).
- Narrow the screen-space kernel on elements thinner than the scatter distance.

## 4. How to verify (any phase)

1. `npm install`, `npm run dev`, open `#ref=anemone` (or `#ref=straws`).
2. `await creatureDebug.capture('anemone-ss')`; `python3 tools/compare.py public/ref/anemone.png
   captures/anemone-ss.png --diff captures/anemone-ss-diff.png`. `public/ref/` is not in git:
   the frames come from the film (see `PIXEL-PERFECT.md`, eleventh session, for how it was fetched).
3. A/B in one page load: `creatureDebug.sss.uSs.value = 0` vs default.
4. Frame time: `tools/bench.js` (`creatureBench.time()`), pane in the foreground, real GPU.
   Timings from a headless / software-GL browser (cloud sessions) mean nothing.
5. Penetration (`PIXEL-PERFECT.md` step 4) when geometry changes; `npm run build` always.

## 5. Status (update at the end of each session)

- 2026-12-07: plan written. Phase 1 prototype started on branch `claude/busy-hopper-wwk5qu`.
- 2026-12-07, phase 1 prototype in (`src/flesh.ts`: `ssSetup`, `sssSingle`, `sssSingleVis`,
  `SSS_SINGLE`; option `single` in `FleshOptions`, on `fingerS / finger / fingerL` only;
  sliders "single scattering", "single: mean free path", "single: forward (g)",
  "single: replaces through"; `creatureDebug.sss.uSs` etc.). How it is wired:
  - vertex: `vSsGeom` = (radius of the cross-section here, radius of the head) in world units;
  - per fragment (`sssSetup` → `ssSetup`): local cylinder / sphere, refracted sight, exit `ssD`,
    σt per channel = 1 / (`uSsMfp` · `sssReach`), α from `sssBody` (Kulla);
  - per light: spot keys after their shadow lookup (`sssSingleVis` reads the packed depth at the
    light-side entry of the middle sample, through `spotLightMatrix[i]` declared in the fragment
    shader), back light in the `getDirectionalLightInfo` hook with `sqrt(vVis)` as visibility;
  - the sum `sssSingleSum` is added to `directDiffuse` **after** the deep / pale filter of
    `lights_fragment_end` (its colour is already the extinction);
  - `sssThrough` × (1 − `uSsReplace`) while `uSs` > 0.
  Checked in a cloud session only (headless Chromium, SwiftShader): shaders compile, no console
  error, `npm run build` passes. Anemone shot, one page load, `uSs` 0 / 1: mean |diff| ≈ 8.7 / 255
  per channel, fingers lighter and whiter, the pink of the old "through" lobe gone; × 4 shows the
  term clearly (fingers filled with light, shaded ones included) but **neutral white: it lifts
  the shadows towards grey**, the film's shade is deep and saturated. `uSsMfp` 0.02–0.12 changes
  little: with mfp well under the radius the quadrature saturates (≈ α · phase), as expected.
  The creature moves between captures (animation), so the stills are not pixel-aligned.
  **Not done:** comparison with the film frame (`public/ref/` absent in the cloud session, and
  fetching the film was refused there), frame time on a real GPU, the owner's judgement.
  Next: on the owner's machine, A/B with `compare.py` on `#ref=anemone` and `creatureBench.time()`;
  decide strength / g; then try the chroma of the shadow side (single scattering only carries
  colour through σt per channel — a larger spread of `sssReach` for this term, or Phase 3's
  multiple-scattering profile, is where the deep colour must come from).
- 2026-12-07, later: **the owner sees very little difference** and suspects the hand-made terms
  hide the new one. Measured with a diagnostic switch, `sss.uSssTricks` (panel "diagnostic:
  hand-made terms", default 1 = unchanged look; 0 removes wrap, leak, "through", back-lit glow,
  bead lens, ambient scattering, pale rim and the deep / pale filter). Anemone shot, pose frozen
  (`render.animate = false`), one page load, mean |diff| per channel / 255:
  | comparison | R | G | B |
  |---|---|---|---|
  | same settings twice (grain, motes: the noise floor) | 3.0 | 3.0 | 3.0 |
  | single scattering on/off, hand-made terms on | 3.8 | 3.7 | 4.0 |
  | single scattering on/off, hand-made terms off | 8.3 | 7.1 | 8.0 |
  | hand-made terms on/off (single scattering off) | 44.7 | 37.6 | 42.1 |
  Mean image level: terms on ≈ (167, 157, 159), off ≈ (123, 121, 118). So the owner is right: on
  top of the hand-made terms the new one is barely above the noise. And with them off the fingers
  are **grey plaster** (`captures/tricks-sheet.png`, not in git): the milky, pink look is entirely
  made by the hand-made terms. That is physics, not a bug: for a high-albedo milky material most of
  the light comes back after *many* scattering events; single scattering is the minority of the
  energy and carries the directional character (silhouettes, lit flanks, back light), which is
  where the term shows (×4 difference image). The hand-made terms stand in for the missing
  multiple scattering.
  Seen on the ×4 difference: a dark spot at the centre of heads seen end-on (no single scattering
  there) — not explained yet (suspects: the light-side visibility lookup at a grazing exit point,
  or the sphere/cylinder blend).
  **Revised order (proposed to the owner, not started):** bring multiple scattering in *before*
  tuning single scattering — on the materials that carry `single`, replace Lambert + wrap + leak +
  back + ambient + deep/pale by (a) a pre-integrated multiple-scattering term built from the
  Burley `R_n = R − R_1` profile (lookup table over curvature × N·L, per channel, Penner-style) and
  (b) the screen-space blur with the same `R_n` profile (phase 3); colour then comes from
  (C, mfp RGB, g) only (phase 4). This changes the tuned look: owner's go-ahead needed.
- 2026-12-07, third session (on the owner's machine, real GPU, film frame available). The owner
  said to go on with the plan and to revisit every lighting setting for the new model. Done:
  - **Pre-integrated multiple scattering** (`src/ssProfile.ts`): Burley profile minus the
    single-scattering fit, `R_n = R − α R_1`, floored at 0.15 R (the two fits disagree within a
    fifth of a mfp and the difference went negative: thin parts then lit their far side), and
    **integrated along the axis** (`K(d) = ∫ R_n(√(d²+z²)) dz`: the fingers are cylinders; round a
    ring alone the 1/r singularity kept a terminator on parts far thinner than a mfp). Then round
    the ring (Penner), times the multiple-scattering albedo A_n. Half-float table 64 (cos θ) × 48
    (log ρ = radius / mfp, 0.05–40), four α in RGBA (√(1−α) = 0.316, 0.16, 0.08, 0.025),
    built once in JS (≈ 0.1 s).
  - Shader (`flesh.ts`, materials with `single`): `sssMulti(cos θ)` per channel replaces the
    Lambert diffuse of every direct light (saved / restored round `RE_Direct`), × irradiance
    with the key's soft shadow on the lit face and, on the face turned away, the visibility of
    the **lit pole** of the cross-section (`ssPole`, packed shadow-map depth, `sssSingleVis` now
    takes the point). The back light uses √vVis. `uSsMulti` (default 1) also fades out the
    hand-made terms on these materials (`sssTricks`, a per-fragment copy of `uSssTricks`): wrap,
    leak, through, back glow, ambient scattering, pale rim, deep / pale filter.
  - **Colour:** α from the surface colour (`uSsBody` = 0; 1 = the inner colour). The inner colour
    sets the **mean free path per channel** instead (`uSsSpread`: reach = hue^spread, like the
    "subsurface radius" colour of film renderers): lit faces keep the surface colour, the light
    that went round or through comes out tinted. With `uSsBody` = 1 the anemone turned
    dusky pink-brown, and the medusa's fingers did not get their orange back either way until
    the reach carried the colour. Spread 1.5; the anemone's inner colours are paled 75 % towards
    white (`INNER_PALE`, anemone.ts) — at full strength the fingers were rose / lilac all over.
  - Single scattering: `uSs` 1 → 2, `uSsG` 0.4 → 0.5 (more of the forward lobe: the luminous
    white of the fingertips). `uSsMfp` 0.05 kept (0.05–0.4 changes little at these radii).
  - **Anemone shot lighting refitted** (`shots.ts`): keyLight 5.54 → 3, environment 0.24 → 0.3,
    backLight 2.5 → 3.5, ao 1.3 → 0.5, subsurface blur radius 0.03 → 0.06, amount 0.53 → 0.7.
    The screen-space AO was the largest lever by far: with the hand-made glow gone it crushed
    the shade between the fingers (physically, a body that carries light under its surface does
    not show its occlusion that dark).
  Measured on the fingers (new script, histogram of the value of unsaturated pixels in a crop
  that holds only the creature, 9 bins, and the hue (R−G, G−B) per bin, against the same on the
  film frame; pose frozen):
  | state | histogram distance (0 = same) | hue distance |
  |---|---|---|
  | before this session (hand-made terms, old lighting) | 0.365 | 4.9 |
  | physical terms, old lighting | ≈ 0.19 | 5.5 |
  | physical terms + refitted lighting (final) | 0.116 | 3.7 |
  Whole frame, `compare.py` mean |diff|: 48–49 → 38–40 / 255 (dominated by the framing: the
  film's fingers are bigger on screen). Sheet: `captures/anemone-sss-sheet.png` (film | before |
  after), `captures/medusa-sss-sheet.png` (before | after, default lighting). Not in git.
  Frame time on the anemone shot: 22.3–23 ms with the physical terms on or off (the same
  program runs either way, so this is not the full cost of the code; the per-light work is a
  few texture reads). Physics untouched (penetration 0.0011).
  Seen, not done: the remaining histogram gap is a distribution still a little wider than the
  film's (too much at 130–150 and above 215): no lighting setting closes it (32-combination
  grid, plateau ≈ 0.11–0.12), and the existing screen-space blur hardly moves it (bounded by
  `uMaxSpread`), so phase 3 would gain little here. The film's fingers have dark specks
  (`uSpeck` is 0) and per-finger green / yellow tints stronger than ours. The medusa's fingers
  are now amber rather than luminous salmon (default lighting; not a reference shot: owner to
  judge). The dark spot at the centre of heads seen end-on was not looked at.
  Next: the owner's judgement on the anemone shot and the medusa; then the straws shot (no
  `single` there yet: phase 2, straws as annuli); the body (phase 2, back-face thickness).

- 2026-12-07 (evening, fourteenth session): model generalised to all flesh materials; eight-albedo
  LUT; α by inverting Burley's A(α); crossed light with σ_eff = σt √(3(1−α)) on the body; cavity
  bounces (`uCavityBounce`) and `aOcc` for the trunk's throat; `msKeep` / `uSsKeep` renormalises
  the multiple scattering to the painted colour except on the anemone's fingers. **Next:** the light
  studio needs refitting for the physical model (without the hand-made ambient terms dense parts
  like the trunk's heap go grey — see PIXEL-PERFECT "Where things stand"); then a physical stand-in
  for ambient light diffusing under occluded flesh (AO softened over the mean free path).
  Trunk: penetration 0.0008, frame ≈ 49 ms in the in-app browser (not comparable with earlier timings).
- 2026-12-07 (later): hand-made translucency terms and their switches (`uSssTricks`, `uSsMulti`,
  `uSsReplace` …) deleted, the physical model is the only path; light studio refitted (key above
  and behind, environment 0.4, AO 0.7). Next: a physical stand-in for ambient light diffusing
  under occluded flesh; AO is still applied to the whole lit colour in the GI pass (direct light
  included), which a split of direct / indirect buffers would fix.
- 2026-12-07 (night): AO confined to the ambient share (scene alpha), body sky visibility under
  the coat baked (`aCoat`), satin glossy kinds, trunk heap of flared cups. Next: shadowing of the
  gaps between packed elements by the key (contact shadows reach / shadow map resolution).

- 2026-12-07 (late night): **soft shadows of the soft box** (flesh.ts `SOFT_SHADOW`, PCSS after
  Fernando 2005). Owner's report: seen from below, dark bands and moving dark dots on most
  creatures. Cause, isolated with synchronous renders of a frozen frame: each of the four key
  samples drew a hard shadow (three's PCF, 5 taps over 3 texels); under anything far from what it
  shades (the trunk's tail under the collar, a pompom's spines under each other) the four
  overlapping copies were bands and dots that slid as the creature moved. Now the blockers are
  searched in the packed depth (6 taps, once per fragment in the first key's map), the penumbra
  of each sample's share of the box (`uKeySpan` = 1.2 keySize × `shadowSoftness`) is spread over
  8 hardware comparisons per key; the single-scattering pole visibility (`sssSingleVis`) uses the
  same penumbra (6 packed taps, one lookup instead of two per key). Panel: Lighting → shadow
  softness (1 = physical). Cost: pompom from below 18.6 → 20.4 ms, trunk ≈ +2.6 ms (searching per
  key with 16 taps had doubled the frame). Physics untouched: penetration on the trunk median
  0.001, occasional spikes to ≈ 0.010 with and without the change (pairs near the roots, the
  fade band; not chased here).
