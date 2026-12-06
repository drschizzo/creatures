// Paste into the page (or run through a browser tool) to measure how abrupt the coat's motion is.
// Steps the simulation by hand (works in a background tab) and looks at the frame-to-frame
// change of velocity of every tip, in mean element lengths per frame (one scale for all, so that
// the twitch of a tiny bristle counts for what it shows on screen): a tip that is stopped dead by
// a contact or popped out of an overlap shows as a spike. Returns percentiles over all tips and
// frames, the number of spikes ("pops") per second, and the penetration statistics.
//   creatureJerk(6)   →   { rms, p99, p999, max, popsPerSec, pen: { p95, max, rootBandMax }, moved }
window.creatureJerk = function (seconds = 6, settle = 2, popAt = 0.012) {
  const d = window.creatureDebug, p = d.creature().physics;
  const was = d.render.animate;
  d.render.animate = false;
  const step = () => {
    d.waves.uTime.value += 1 / 60;
    // The gait and the travel have their own clock (motion.ts).
    d.locomotion.update(1 / 60, d.camera);
    p.step(1 / 60);
  };
  for (let i = 0; i < settle * 60; i++) step();
  const n = p.count, tip = p.tip, anchor = p.anchorNow;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += p.len[i] / n;
  const rel = (out) => {
    for (let i = 0; i < n * 3; i++) out[i] = tip[i] - anchor[i];
    return out;
  };
  let a = rel(new Float32Array(n * 3)), b = new Float32Array(n * 3), c = new Float32Array(n * 3);
  step();
  rel(b);
  const acc = [], pens = [], roots = [];
  let pops = 0, sum = 0, moved = 0;
  const frames = seconds * 60;
  for (let f = 0; f < frames; f++) {
    step();
    rel(c);
    pens.push(p.maxPenetration);
    roots.push(p.maxRootPenetration ?? p.maxPenetration);
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      const ax = c[o] - 2 * b[o] + a[o], ay = c[o + 1] - 2 * b[o + 1] + a[o + 1], az = c[o + 2] - 2 * b[o + 2] + a[o + 2];
      const m = Math.hypot(ax, ay, az) / mean;
      sum += m * m;
      moved += Math.hypot(c[o] - b[o], c[o + 1] - b[o + 1], c[o + 2] - b[o + 2]) / mean;
      if (m > popAt) pops++;
      if ((i + f) % 7 === 0) acc.push(m);
    }
    const t = a; a = b; b = c; c = t;
  }
  acc.sort((x, y) => x - y);
  pens.sort((x, y) => x - y);
  const q = (arr, f) => arr[Math.min(arr.length - 1, Math.floor(arr.length * f))];
  d.render.animate = was;
  const r = (x) => +x.toFixed(5);
  return {
    n,
    rms: r(Math.sqrt(sum / (n * frames))),
    p99: r(q(acc, 0.99)),
    p999: r(q(acc, 0.999)),
    max: r(acc[acc.length - 1]),
    popsPerSec: +(pops / seconds).toFixed(1),
    // Mean speed, lengths per second: the motion must not simply have been frozen.
    moved: r((moved / (n * frames)) * 60),
    pen: { p95: r(q(pens, 0.95)), max: r(pens[pens.length - 1]), rootBandMax: r(Math.max(...roots)) },
  };
};
