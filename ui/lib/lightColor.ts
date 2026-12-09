import type { Device } from '../bindings/Device';
import type { DeviceColor } from '../bindings/DeviceColor';
import { isDeviceReadOnly } from './deviceCapabilities.ts';

/**
 * The two ways the shared light color control describes a color: a hue with
 * saturation, or a white by its temperature in kelvin. Each light receives
 * whichever form it supports (`colorForDevice`).
 */
export type LightColor = { h: number; s: number } | { ct: number };

type Rgb = [number, number, number];

const clampByte = (value: number) =>
  Math.max(0, Math.min(255, Math.round(value)));

/** Approximate black-body color of a white, for swatches and conversion. */
export function kelvinToRgb(kelvin: number): Rgb {
  const t = Math.max(1000, Math.min(40000, kelvin)) / 100;
  const red = t <= 66 ? 255 : 329.698727446 * (t - 60) ** -0.1332047592;
  const green =
    t <= 66
      ? 99.4708025861 * Math.log(t) - 161.1195681661
      : 288.1221695283 * (t - 60) ** -0.0755148492;
  const blue =
    t >= 66
      ? 255
      : t <= 19
        ? 0
        : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  return [clampByte(red), clampByte(green), clampByte(blue)];
}

/** CIE xy chromaticity at full brightness as sRGB. */
export function xyToRgb(x: number, y: number): Rgb {
  const safeY = y === 0 ? 0.0001 : y;
  const linearX = x / safeY;
  const linearZ = (1 - x - y) / safeY;
  const gamma = (value: number) =>
    value <= 0.0031308
      ? 12.92 * value
      : 1.055 * Math.pow(value, 1 / 2.4) - 0.055;
  return [
    clampByte(gamma(linearX * 1.656492 - 0.354851 - linearZ * 0.255038) * 255),
    clampByte(gamma(-linearX * 0.707196 + 1.655397 + linearZ * 0.036152) * 255),
    clampByte(gamma(linearX * 0.051713 - 0.121364 + linearZ * 1.01153) * 255),
  ];
}

/** Hue (degrees) and HSV saturation (0 to 1) of an sRGB color. */
export function rgbToHs([r, g, b]: Rgb): { h: number; s: number } {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (max === 0 || delta === 0) return { h: 0, s: 0 };
  const h =
    max === r
      ? ((g - b) / delta + 6) % 6
      : max === g
        ? (b - r) / delta + 2
        : (r - g) / delta + 4;
  return { h: h * 60, s: delta / max };
}

/** A hue and saturation at full brightness as sRGB. */
export function hsToRgb(h: number, s: number): Rgb {
  const channel = (n: number) => {
    const k = (n + h / 60) % 6;
    return clampByte(255 * (1 - s * Math.max(0, Math.min(k, 4 - k, 1))));
  };
  return [channel(5), channel(3), channel(1)];
}

export function lightColorRgb(color: LightColor): Rgb {
  return 'ct' in color ? kelvinToRgb(color.ct) : hsToRgb(color.h, color.s);
}

export function lightColorCss(color: LightColor): string {
  return `rgb(${lightColorRgb(color).join(' ')})`;
}

/** The hue/saturation of any light color, for placing it on the wheel. */
export function lightColorHs(color: LightColor): { h: number; s: number } {
  return 'ct' in color ? rgbToHs(kelvinToRgb(color.ct)) : color;
}

/** A reported device color in the control's terms; xy and rgb become hue. */
export function toLightColor(
  color: DeviceColor | null | undefined,
): LightColor | null {
  if (!color) return null;
  if ('ct' in color) return { ct: color.ct };
  if ('h' in color) return { h: color.h, s: color.s };
  if ('x' in color) return rgbToHs(xyToRgb(color.x, color.y));
  return rgbToHs([color.r, color.g, color.b]);
}

/** Close enough that a person would call two lights the same color. */
export function sameLightColor(
  a: LightColor | null,
  b: LightColor | null,
): boolean {
  if (!a || !b) return false;
  if ('ct' in a || 'ct' in b)
    return 'ct' in a && 'ct' in b && Math.abs(a.ct - b.ct) <= 25;
  if (Math.abs(a.s - b.s) > 0.02) return false;
  // Hue carries no information at (almost) no saturation.
  if (a.s < 0.02 && b.s < 0.02) return true;
  return Math.abs(((a.h - b.h + 540) % 360) - 180) <= 2;
}

function capabilities(device: Device) {
  return 'Controllable' in device.data
    ? device.data.Controllable.capabilities
    : null;
}

const isChromatic = (device: Device) => {
  const caps = capabilities(device);
  return Boolean(caps && (caps.hs || caps.xy || caps.rgb));
};

/**
 * The command that shows `color` on this light, or null when the light cannot
 * show it. A white goes out as a temperature where the light has one and as
 * the matching hue otherwise; a temperature-only light never receives a hue.
 */
export function colorForDevice(
  device: Device,
  color: LightColor,
): DeviceColor | null {
  const caps = capabilities(device);
  if (!caps) return null;
  if ('ct' in color) {
    if (caps.ct)
      return {
        ct: Math.round(
          Math.max(caps.ct.start, Math.min(caps.ct.end, color.ct)),
        ),
      };
    if (!isChromatic(device)) return null;
    const { h, s } = rgbToHs(kelvinToRgb(color.ct));
    return { h: Math.round(h), s: Math.round(s * 1000) / 1000 };
  }
  if (!isChromatic(device)) return null;
  return {
    h: Math.round(color.h * 10) / 10,
    s: Math.round(color.s * 1000) / 1000,
  };
}

/** Which of the given lights the color control can drive, and how. */
export function lightColorTargets(devices: Device[]) {
  const writable = devices.filter(
    (device) => 'Controllable' in device.data && !isDeviceReadOnly(device),
  );
  const chromatic = writable.filter(isChromatic);
  const tunable = writable.filter((device) => capabilities(device)?.ct);
  const targets = writable.filter(
    (device) => isChromatic(device) || capabilities(device)?.ct,
  );
  const ranges = tunable.flatMap((device) => {
    const ct = capabilities(device)?.ct;
    return ct ? [ct] : [];
  });
  const start = Math.max(...ranges.map((range) => range.start));
  const end = Math.min(...ranges.map((range) => range.end));
  return {
    writable,
    targets,
    chromatic,
    tunable,
    /** Temperatures every tunable light accepts, when they overlap. */
    range: ranges.length > 0 && start < end ? { start, end } : null,
  };
}

export type LightSwatch = { name: string; color: LightColor };

export const WHITE_SWATCHES: LightSwatch[] = [
  { name: 'Warm white', color: { ct: 2700 } },
  { name: 'Neutral white', color: { ct: 4000 } },
  { name: 'Daylight', color: { ct: 5000 } },
  { name: 'Cool white', color: { ct: 6500 } },
];

export const COLOR_SWATCHES: LightSwatch[] = [
  { name: 'Red', color: { h: 0, s: 1 } },
  { name: 'Orange', color: { h: 28, s: 1 } },
  { name: 'Yellow', color: { h: 52, s: 1 } },
  { name: 'Green', color: { h: 125, s: 1 } },
  { name: 'Teal', color: { h: 180, s: 1 } },
  { name: 'Blue', color: { h: 230, s: 1 } },
  { name: 'Pink', color: { h: 320, s: 0.85 } },
];

/** The color a light is set to, when it has one. */
export function deviceLightColor(device: Device): LightColor | null {
  return 'Controllable' in device.data
    ? toLightColor(device.data.Controllable.state.color)
    : null;
}

/**
 * Distinct colors of other lights that are on, so a selection can be matched
 * to a light elsewhere with one tap. Colors the selection already shows are
 * left out.
 */
export function colorsInUse(
  all: Device[],
  selected: Device[],
  limit = 6,
): { color: LightColor; device: Device }[] {
  const selectedKeys = new Set(
    selected.map((device) => `${device.integration_id}/${device.id}`),
  );
  const shown = selected.flatMap((device) => {
    const color = deviceLightColor(device);
    return color ? [color] : [];
  });
  const uniform =
    shown.length === selected.length &&
    shown.every((color) => sameLightColor(color, shown[0]));
  const found: { color: LightColor; device: Device }[] = [];
  for (const device of all) {
    if (found.length >= limit) break;
    if (!('Controllable' in device.data)) continue;
    if (selectedKeys.has(`${device.integration_id}/${device.id}`)) continue;
    const { state, disabled } = device.data.Controllable;
    if (disabled || !state.power) continue;
    const color = toLightColor(state.color);
    if (!color) continue;
    if (uniform && sameLightColor(color, shown[0])) continue;
    if (found.some((entry) => sameLightColor(entry.color, color))) continue;
    found.push({ color, device });
  }
  return found;
}
