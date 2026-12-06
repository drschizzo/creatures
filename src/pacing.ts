/**
 * Frame pacing. Handing the GPU more frames than it can draw doesn't show as a lower frame rate
 * but as a stutter: the queue fills for a few frames, then the browser stalls until it drains
 * (measured: eleven frames at 8 to 17 ms, then one of 95). So:
 *  - a frame is only submitted once the one before the previous has left the GPU (fences);
 *  - frames are drawn every `cadence` display refreshes, so that they are evenly spaced
 *    (60 per second at most);
 *  - a frame not ready for its slot is a miss; the rate of misses, not a GPU time, drives the
 *    resolution (outside the comparison shots) and then the cadence. GPU times mislead: the
 *    GPU slows its clock when it has spare time (the same frame took 13 ms back to back and
 *    25 ms with pauses), so a time budget with a margin chases it all the way down.
 */
export class FramePacer {
  /** State, shown by `creatureDebug.pacing`; `adaptive` is the GUI's "résolution adaptative". */
  readonly state = { adaptive: true, scale: 1, missRate: 0, vsync: 1000 / 60, cadence: 1, fps: 0 };
  private readonly fences: WebGLSync[] = [];
  private readonly refreshes: number[] = [];
  private readonly tally = { frames: 0, misses: 0, clean: 0, retryAfter: 2, tried: false, graceUntil: 0 };
  private lastRaf = -1;
  private lastFrame = -1;
  private missed = false;

  /**
   * `baseRatio`: the pixel ratio at scale 1 (the resolution never goes below one device pixel
   * per CSS pixel, or 0.6 of it). `applyScale` resizes the renderer and the passes.
   */
  constructor(private readonly gl: WebGL2RenderingContext, private readonly baseRatio: number, private readonly applyScale: (scale: number) => void) {}

  setScale(scale: number) {
    this.state.scale = scale;
    this.applyScale(scale);
  }

  /**
   * A new creature is a new load: forget what the last one could not hold, and don't take the
   * hitch of building it (shaders compiling, buffers uploading) for a GPU that can't keep up.
   */
  newLoad() {
    this.tally.retryAfter = 2;
    this.tally.graceUntil = performance.now() + 1500;
  }

  /**
   * Called on every display refresh with its timestamp. Returns the time step of the frame to
   * draw now (seconds), or -1 when this refresh is to be skipped (not this frame's slot, or the
   * GPU is still busy).
   */
  begin(now: number): number {
    const s = this.state;
    if (this.lastRaf >= 0) {
      this.refreshes.push(now - this.lastRaf);
      if (this.refreshes.length > 90) this.refreshes.shift();
      // The display's period: the shortest gap between callbacks that isn't a glitch.
      const sorted = [...this.refreshes].sort((a, b) => a - b);
      s.vsync = Math.max(4, sorted[Math.floor(sorted.length * 0.1)]);
    }
    this.lastRaf = now;
    if (this.lastFrame >= 0 && now - this.lastFrame < (s.cadence - 0.5) * s.vsync) return -1;
    if (!this.gpuReady()) {
      if (!this.missed && performance.now() > this.tally.graceUntil) this.tally.misses++;
      this.missed = true;
      return -1;
    }
    this.missed = false;
    // Time comes from the display's own frame timestamps: they are even, where the moment the
    // callback happens to run is not, and an uneven clock shows as a hitch in every wave at once.
    const dt = this.lastFrame < 0 ? 1 / 60 : Math.min(Math.max((now - this.lastFrame) / 1000, 0), 0.05);
    this.lastFrame = now;
    if (dt > 0) s.fps += (1 / dt - s.fps) * 0.05;
    this.pace();
    return dt;
  }

  /** Called once the frame's commands are issued: marks where the GPU will have finished it. */
  submitted() {
    const fence = this.gl.fenceSync(this.gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (fence) this.fences.push(fence);
    this.gl.flush();
  }

  /**
   * True unless two frames are still on the GPU. One in flight is normal (the GPU draws a frame
   * while the next is being prepared); two means it isn't keeping up.
   */
  private gpuReady(): boolean {
    const { gl, fences } = this;
    while (fences.length && gl.clientWaitSync(fences[0], 0, 0) !== gl.TIMEOUT_EXPIRED) gl.deleteSync(fences.shift()!);
    return fences.length < 2;
  }

  /** One notch lighter (dir -1) or heavier (+1): resolution first, then cadence. False at the end stop. */
  private notch(dir: number): boolean {
    const s = this.state;
    const base = Math.max(1, Math.round(1000 / 60 / s.vsync));
    const floor = Math.max(0.6, Math.min(1, 1 / this.baseRatio));
    if (dir < 0) {
      if (s.adaptive && s.scale > floor + 1e-3) this.setScale(Math.max(floor, s.scale - 0.05));
      else if (s.cadence < base * 4) s.cadence++;
      else return false;
    } else {
      if (s.cadence > base) s.cadence--;
      else if (s.adaptive && s.scale < 1 - 1e-3) this.setScale(Math.min(1, s.scale + 0.05));
      else return false;
    }
    return true;
  }

  /** Every half second or so: lighter if frames miss their slot, a careful try at heavier if none does. */
  private pace() {
    const s = this.state, tally = this.tally;
    const base = Math.max(1, Math.round(1000 / 60 / s.vsync));
    if (s.cadence < base) s.cadence = base;
    if (++tally.frames < 30) return;
    const rate = tally.misses / tally.frames;
    s.missRate = rate;
    const seconds = (tally.frames * s.cadence * s.vsync) / 1000;
    tally.frames = tally.misses = 0;
    if (rate > 0.1) {
      // A try that failed: back off, and wait twice as long before the next one.
      if (tally.tried) tally.retryAfter = Math.min(60, tally.retryAfter * 2);
      tally.tried = false;
      tally.clean = 0;
      this.notch(-1);
      if (rate > 0.5) this.notch(-1);
      return;
    }
    tally.tried = false;
    tally.clean = rate === 0 ? tally.clean + seconds : 0;
    if (tally.clean >= tally.retryAfter) {
      tally.clean = 0;
      tally.tried = this.notch(1);
    }
  }
}
