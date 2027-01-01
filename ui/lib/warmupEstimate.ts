/**
 * When a heater switched on by hand should reach its target, from the learned
 * model (`rise = rate · max(0, minutes − lag)`, see server/src/core/warmup.rs).
 * Returns `null` when the target is already reached.
 */
export function warmAtMs({
  current,
  target,
  rate,
  lag,
  onSinceMs,
  nowMs,
}: {
  current: number;
  target: number;
  rate: number;
  lag: number;
  /** When the heater was switched on; unknown means the lag has passed. */
  onSinceMs?: number;
  nowMs: number;
}): number | null {
  const rise = target - current;
  if (rise <= 0) return null;
  const elapsed =
    onSinceMs === undefined ? Infinity : (nowMs - onSinceMs) / 60_000;
  const lagLeft = Math.max(0, lag - Math.max(0, elapsed));
  return nowMs + (lagLeft + rise / Math.max(rate, 0.01)) * 60_000;
}

/** Longer than any warm-up: the start belongs to an earlier switch-on. */
const MAX_RUN_MS = 6 * 3_600_000;

/**
 * Rough percentage of the time from start to end that has passed; undefined
 * without a believable start. Stays below 100 until the end is confirmed.
 */
export function timeProgress(
  startMs: number | null | undefined,
  endMs: number,
  nowMs: number,
): number | undefined {
  if (startMs == null || startMs > nowMs || endMs <= startMs) return undefined;
  if (nowMs - startMs > MAX_RUN_MS) return undefined;
  return Math.min(
    99,
    Math.floor((100 * (nowMs - startMs)) / (endMs - startMs)),
  );
}
