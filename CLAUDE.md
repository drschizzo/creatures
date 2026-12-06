# Creature Machine — notes for Claude

- The owner speaks French: reply in French. Code, comments and docs are in English.
- Current goal: match the reference frames of the film "pixel perfect" (shots `#ref=anemone`,
  `#ref=straws`). Follow the loop in `docs/PIXEL-PERFECT.md` (capture → `tools/compare.py` →
  diff sheet → physics check → `npm run build`) and update that file's "Where things stand"
  section with the new measurements and gaps at the end of each session.
- Hard constraints: three.js only, real time, wave animation kept, no visible interpenetration
  (check `creatureDebug.creature().physics.maxPenetration` with the tab in the foreground).
- Python edits via short scripts are fine; `tools/compare.py` needs Pillow.
