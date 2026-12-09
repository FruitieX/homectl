import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  colorForDevice,
  colorsInUse,
  hsToRgb,
  kelvinToRgb,
  lightColorTargets,
  rgbToHs,
  sameLightColor,
  toLightColor,
} from './lightColor.ts';
import type { Device } from '../bindings/Device';
import type { Capabilities } from '../bindings/Capabilities';
import type { DeviceColor } from '../bindings/DeviceColor';

const light = (
  id: string,
  capabilities: Partial<Capabilities>,
  state: { power?: boolean; color?: DeviceColor | null } = {},
  disabled = false,
): Device =>
  ({
    id,
    integration_id: 'dummy',
    name: id,
    data: {
      Controllable: {
        capabilities: {
          brightness: true,
          hs: false,
          rgb: false,
          xy: false,
          ct: null,
          ...capabilities,
        },
        disabled,
        managed: 'Full',
        state: {
          power: state.power ?? true,
          brightness: 0.5,
          color: state.color ?? null,
        },
      },
    },
  }) as unknown as Device;

const color = (id: string, state = {}) => light(id, { hs: true }, state);
const tunable = (id: string, state = {}) =>
  light(id, { ct: { start: 2200, end: 6500 } }, state);
const both = (id: string, state = {}) =>
  light(id, { xy: true, ct: { start: 2000, end: 4000 } }, state);
const plain = (id: string) => light(id, {});

test('hue and saturation survive a round trip through rgb', () => {
  for (const [h, s] of [
    [0, 1],
    [28, 1],
    [125, 0.6],
    [230, 0.85],
    [320, 0.4],
  ]) {
    const back = rgbToHs(hsToRgb(h, s));
    assert.ok(Math.abs(back.h - h) < 1.5, `hue ${h} came back ${back.h}`);
    assert.ok(Math.abs(back.s - s) < 0.02, `saturation ${s}`);
  }
  assert.deepEqual(rgbToHs([255, 255, 255]), { h: 0, s: 0 });
});

test('warm whites are warmer than cool whites', () => {
  const [, , warmBlue] = kelvinToRgb(2700);
  const [coolRed, , coolBlue] = kelvinToRgb(6500);
  assert.ok(warmBlue < 200);
  assert.ok(coolBlue > 240 && coolRed > 240);
});

test('each light receives the form of a color it supports', () => {
  // A white is a temperature where the light has one, clamped to its range.
  assert.deepEqual(colorForDevice(tunable('t'), { ct: 2700 }), { ct: 2700 });
  assert.deepEqual(colorForDevice(both('b'), { ct: 6500 }), { ct: 4000 });
  // A color-only light shows the white as its matching warm hue.
  const asHue = colorForDevice(color('c'), { ct: 2700 });
  assert.ok(asHue && 'h' in asHue);
  assert.ok(asHue.h > 15 && asHue.h < 45 && asHue.s > 0.2 && asHue.s < 0.8);
  // Hues go to any chromatic light and never to a temperature-only one.
  assert.deepEqual(colorForDevice(both('b'), { h: 28.04, s: 1 }), {
    h: 28,
    s: 1,
  });
  assert.equal(colorForDevice(tunable('t'), { h: 28, s: 1 }), null);
  assert.equal(colorForDevice(plain('p'), { ct: 2700 }), null);
});

test('reported colors compare in the control’s terms', () => {
  assert.deepEqual(toLightColor({ ct: 3000 }), { ct: 3000 });
  assert.deepEqual(toLightColor({ h: 10, s: 0.5 }), { h: 10, s: 0.5 });
  const red = toLightColor({ r: 255, g: 0, b: 0 });
  assert.ok(sameLightColor(red, { h: 0, s: 1 }));
  assert.equal(toLightColor(null), null);

  assert.ok(sameLightColor({ h: 359, s: 1 }, { h: 0.5, s: 1 }));
  assert.ok(!sameLightColor({ h: 20, s: 1 }, { h: 28, s: 1 }));
  assert.ok(sameLightColor({ h: 20, s: 0.01 }, { h: 200, s: 0 }));
  assert.ok(sameLightColor({ ct: 2700 }, { ct: 2710 }));
  assert.ok(!sameLightColor({ ct: 2700 }, { ct: 3000 }));
  assert.ok(!sameLightColor({ ct: 2700 }, { h: 30, s: 0.5 }));
  assert.ok(!sameLightColor(null, null));
});

test('a mixed selection reports what the color control can drive', () => {
  const result = lightColorTargets([
    color('c'),
    tunable('t'),
    both('b'),
    plain('p'),
    light('off', { hs: true }, {}, true),
  ]);
  assert.deepEqual(
    result.writable.map((device) => device.id),
    ['c', 't', 'b', 'p'],
  );
  assert.deepEqual(
    result.targets.map((device) => device.id),
    ['c', 't', 'b'],
  );
  assert.deepEqual(
    result.chromatic.map((device) => device.id),
    ['c', 'b'],
  );
  // Only temperatures every tunable light accepts.
  assert.deepEqual(result.range, { start: 2200, end: 4000 });
  assert.equal(lightColorTargets([color('c')]).range, null);
});

test('other lights offer their distinct colors for matching', () => {
  const selected = [color('a', { color: { h: 28, s: 1 } })];
  const all = [
    ...selected,
    color('same', { color: { h: 28.5, s: 1 } }),
    color('blue', { color: { h: 230, s: 0.85 } }),
    color('blue2', { color: { h: 231, s: 0.85 } }),
    tunable('warm', { color: { ct: 2700 } }),
    color('off', { power: false, color: { h: 120, s: 1 } }),
    color('unset'),
    plain('p'),
  ];
  assert.deepEqual(
    colorsInUse(all, selected).map((entry) => entry.device.id),
    ['blue', 'warm'],
  );
  // A selection of differing colors can be matched to any of them.
  const mixed = [
    color('a', { color: { h: 28, s: 1 } }),
    color('b', { color: { h: 120, s: 1 } }),
  ];
  assert.deepEqual(
    colorsInUse(
      [...mixed, color('same', { color: { h: 28, s: 1 } })],
      mixed,
    ).map((entry) => entry.device.id),
    ['same'],
  );
  assert.equal(colorsInUse(all, selected, 1).length, 1);
});
