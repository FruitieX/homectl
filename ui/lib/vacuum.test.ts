import assert from 'node:assert/strict';
import test from 'node:test';
import type { Device } from '../bindings/Device.ts';
import { finishText, readVacuum, summarizeVacuums } from './vacuum.ts';

function device(name: string, power: boolean, raw: unknown): Device {
  return {
    id: name.toLowerCase(),
    name,
    integration_id: 'vacuums',
    data: { Controllable: { state: { power } } },
    raw,
  } as unknown as Device;
}

test('reads what the robot reports', () => {
  const v = readVacuum(
    'vacuums/a',
    device('A', true, {
      power: true,
      status: 'Mopping',
      battery: 81,
      routine: 'Regular clean',
      problem: null,
    }),
  );
  assert.equal(v.running, true);
  assert.equal(v.pending, false);
  assert.equal(v.status, 'Mopping');
  assert.equal(v.battery, 81);
  assert.equal(v.problem, undefined);
});

test('shows a request until the robot has answered it', () => {
  const docked = { power: false, status: 'Docked' };
  const starting = readVacuum('k', device('A', true, docked));
  assert.deepEqual([starting.pending, starting.status], [true, 'Starting…']);
  const stopping = readVacuum(
    'k',
    device('A', false, { power: true, status: 'Vacuuming' }),
  );
  assert.deepEqual([stopping.pending, stopping.status], [true, 'Stopping…']);
});

test('a finished robot is off without anything pending', () => {
  const v = readVacuum(
    'k',
    device('A', false, { power: false, status: 'Returning to the dock' }),
  );
  assert.deepEqual(
    [v.running, v.pending, v.status],
    [false, false, 'Returning to the dock'],
  );
});

test('missing and unreachable robots say so', () => {
  assert.equal(readVacuum('k', undefined).status, 'Not reachable');
  const lost = readVacuum(
    'k',
    device('A', true, { power: true, reachable: false }),
  );
  assert.equal(lost.status, 'Not reachable');
});

test('summarizes the busy robots, or the common state', () => {
  const docked = readVacuum(
    'a',
    device('A', false, { power: false, status: 'Docked' }),
  );
  const busy = readVacuum(
    'b',
    device('B', true, { power: true, status: 'Mopping' }),
  );
  assert.equal(summarizeVacuums([docked, busy], 0), 'B: Mopping');
  assert.equal(
    summarizeVacuums([docked, { ...docked, name: 'C' }], 0),
    'Docked',
  );
  assert.equal(
    summarizeVacuums([docked, readVacuum('c', undefined)], 0),
    'c not reachable',
  );
});

test('shows an estimated finish only while it is ahead and the robot runs', () => {
  const finish = new Date(2027, 0, 1, 15, 10).getTime();
  const raw = { power: true, status: 'Mopping', finish_at: finish };
  const busy = readVacuum('a', device('A', true, raw));
  assert.match(finishText(busy, finish - 60_000) ?? '', /^done about .*10/);
  assert.match(
    summarizeVacuums([busy], finish - 60_000),
    /^A: Mopping, done about /,
  );
  assert.equal(finishText(busy, finish), undefined);
  assert.equal(summarizeVacuums([busy], finish), 'A: Mopping');
  const stopping = readVacuum('a', device('A', false, raw));
  assert.equal(stopping.finishAt, undefined);
});

test('shows progress only while the robot runs, within 0 to 100', () => {
  const read = (on: boolean, progress: unknown, reachable = true) =>
    readVacuum('a', device('A', on, { power: true, reachable, progress }))
      .progress;
  assert.equal(read(true, 45.4), 45);
  assert.equal(read(true, 130), 100);
  assert.equal(read(true, null), undefined);
  assert.equal(read(true, 45, false), undefined);
  assert.equal(read(false, 45), undefined);
});
