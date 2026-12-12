import assert from 'node:assert/strict';
import test from 'node:test';
import { warmAtMs } from './warmupEstimate.ts';

const base = { target: 5, rate: 0.5, lag: 6, nowMs: 0 };

test('the remaining lag is added to the time the rise takes', () => {
  // Switched on 2 minutes ago: 4 minutes of lag left, then 10 minutes.
  assert.equal(
    warmAtMs({ ...base, current: 0, onSinceMs: -2 * 60_000 }),
    14 * 60_000,
  );
});

test('the lag is skipped once passed or when the switch-on time is unknown', () => {
  assert.equal(
    warmAtMs({ ...base, current: 0, onSinceMs: -30 * 60_000 }),
    10 * 60_000,
  );
  assert.equal(warmAtMs({ ...base, current: 0 }), 10 * 60_000);
});

test('no estimate at or above the target', () => {
  assert.equal(warmAtMs({ ...base, current: 5 }), null);
});
