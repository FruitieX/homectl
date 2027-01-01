import assert from 'node:assert/strict';
import test from 'node:test';
import { timeProgress, warmAtMs } from './warmupEstimate.ts';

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

test('progress is the share of the time that has passed', () => {
  const min = 60_000;
  assert.equal(timeProgress(0, 40 * min, 10 * min), 25);
  assert.equal(timeProgress(0, 40 * min, 50 * min), 99);
});

test('no progress without a believable start', () => {
  const hour = 3_600_000;
  assert.equal(timeProgress(undefined, hour, 0), undefined);
  assert.equal(timeProgress(null, hour, 0), undefined);
  assert.equal(timeProgress(hour, 2 * hour, 0), undefined);
  // Switched on at the plug today, last switched from homectl yesterday.
  assert.equal(timeProgress(0, 25 * hour, 24 * hour), undefined);
});
