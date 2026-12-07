import assert from 'node:assert/strict';
import test from 'node:test';
import {
  NO_DRAW_GRACE_MS,
  noPowerDraw,
  numericRawFields,
  rawNumber,
} from './devicePower.ts';

const raw = { power: true, raw: { '1': true, '19': 11533, '20': 2304 } };

test('raw numbers are found and read by JSON pointer', () => {
  assert.deepEqual(numericRawFields(raw), [
    { pointer: '/raw/19', value: 11533 },
    { pointer: '/raw/20', value: 2304 },
  ]);
  assert.equal(rawNumber(raw, '/raw/19'), 11533);
  assert.equal(rawNumber(raw, '/power'), undefined);
  assert.equal(rawNumber(raw, '/raw/99'), undefined);
  assert.equal(rawNumber({ 'a/b': 2 }, '/a~1b'), 2);
});

test('no draw is reported only after the grace period while on', () => {
  const since = 1_000_000;
  const at = (ms: number, watts: number | undefined, on = true) =>
    noPowerDraw({ on, watts, since, now: since + ms });
  assert.equal(at(NO_DRAW_GRACE_MS - 1, 0), false);
  assert.equal(at(NO_DRAW_GRACE_MS, 0), true);
  assert.equal(at(NO_DRAW_GRACE_MS, 1153), false);
  assert.equal(at(NO_DRAW_GRACE_MS, 0, false), false);
  assert.equal(at(NO_DRAW_GRACE_MS, undefined), false);
});
