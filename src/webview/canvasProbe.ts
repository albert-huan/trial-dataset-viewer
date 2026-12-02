/** Development-only, true Webview paint and RAF counters during programmatic scrolling. */
export function runCanvasProbe(grid: HTMLElement, canvas: HTMLCanvasElement, done: (result: Record<string, number>) => void) {
  const original = grid.scrollTop;
  const max = Math.min(10_000, grid.scrollHeight - grid.clientHeight);
  if (max < 100) return;
  let frames = 0, paints = 0, frame = 0, previous = 0;
  const gaps: number[] = [];
  const started = performance.now();
  const onPaint = () => paints++;
  canvas.dataset.probe = '1';
  grid.addEventListener('sas-canvas-paint', onPaint);
  const stop = () => {
    cancelAnimationFrame(frame);
    grid.removeEventListener('sas-canvas-paint', onPaint);
    delete canvas.dataset.probe;
    grid.scrollTop = original;
  };
  const tick = (now: number) => {
    if (previous) gaps.push(now - previous);
    previous = now;
    ++frames;
    const elapsed = now - started;
    if (elapsed < 4000) {
      grid.scrollTop = Math.round(max * elapsed / 4000);
      frame = requestAnimationFrame(tick);
    } else {
      stop();
      gaps.sort((a, b) => a - b);
      done({ elapsedMs: elapsed, frames, paints, rafFps: frames * 1000 / elapsed, canvasFps: paints * 1000 / elapsed,
        frameGapP95Ms: gaps[Math.max(0, Math.ceil(gaps.length * 0.95) - 1)] ?? 0,
        viewportWidth: grid.clientWidth, viewportHeight: grid.clientHeight, dpr: window.devicePixelRatio, scrollPx: max });
    }
  };
  frame = requestAnimationFrame(tick);
  return stop;
}
