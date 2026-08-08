export type FrameStats = {
  fps: number;
  frameMs: number;
  time: number;
};

export type FrameLoopHandlers = {
  onFrame: (dt: number, time: number) => void;
  onStats?: (stats: FrameStats) => void;
};

/** Fixed-ish dt clamp so tab switches do not explode simulation later. */
const MAX_DT = 1 / 20;

/** Clamp dt and drive rAF; reports smoothed fps about twice per second. */
export function startFrameLoop(handlers: FrameLoopHandlers): () => void {
  let raf = 0;
  let last = performance.now();
  let time = 0;
  let fpsAccum = 0;
  let fpsFrames = 0;
  let fpsLast = last;
  let smoothedMs = 0;

  /** One animation frame: compute dt, invoke onFrame, periodically emit stats. */
  const tick = (now: number) => {
    raf = requestAnimationFrame(tick);
    const rawDt = (now - last) / 1000;
    last = now;
    const dt = Math.min(Math.max(rawDt, 0), MAX_DT);
    time += dt;

    handlers.onFrame(dt, time);

    smoothedMs = smoothedMs === 0 ? rawDt * 1000 : smoothedMs * 0.9 + rawDt * 1000 * 0.1;
    fpsAccum += rawDt;
    fpsFrames += 1;
    if (now - fpsLast >= 500) {
      const fps = fpsFrames / Math.max(fpsAccum, 1e-6);
      handlers.onStats?.({ fps, frameMs: smoothedMs, time });
      fpsAccum = 0;
      fpsFrames = 0;
      fpsLast = now;
    }
  };

  raf = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(raf);
}
