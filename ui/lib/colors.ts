import { DeviceData } from '@/bindings/DeviceData';
import Color, { type ColorInstance } from 'color';
import { kelvinToRgb, xyToRgb } from './lightColor.ts';

type Color = ColorInstance;

export const black = Color('black');
export const white = Color('white');

type StatefulColorPayload = {
  power: boolean;
  brightness: number | null;
  color:
    | { h: number; s: number }
    | { x: number; y: number }
    | { r: number; g: number; b: number }
    | { ct: number }
    | null;
};

export type ResolvedDeviceColorState = {
  brightness: number;
  color: Color;
  power: boolean;
};

function isStatefulColorPayload(value: unknown): value is StatefulColorPayload {
  return Boolean(
    value &&
    typeof value === 'object' &&
    'power' in value &&
    typeof value.power === 'boolean' &&
    'brightness' in value &&
    'color' in value,
  );
}

function getStatefulColorPayload(
  data: DeviceData,
): StatefulColorPayload | null {
  if ('Controllable' in data) {
    return data.Controllable.state;
  }

  if ('Sensor' in data && isStatefulColorPayload(data.Sensor)) {
    return data.Sensor;
  }

  return null;
}

function getColorFromPayload(
  color: StatefulColorPayload['color'],
): Color | null {
  if (!color) {
    return null;
  }

  if ('h' in color && 's' in color) {
    return Color({
      h: color.h,
      s: color.s * 100,
      v: 100,
    });
  }

  if ('r' in color && 'g' in color && 'b' in color) {
    return Color.rgb(color.r, color.g, color.b);
  }

  if ('ct' in color) {
    // homectl uses Kelvin; approximate black-body RGB for UI/color-mode conversion.
    return Color.rgb(...kelvinToRgb(color.ct));
  }

  if ('x' in color && 'y' in color) {
    return Color.rgb(...xyToRgb(color.x, color.y));
  }

  return null;
}

export const getResolvedDeviceColorState = (
  data: DeviceData,
): ResolvedDeviceColorState | null => {
  const payload = getStatefulColorPayload(data);
  if (!payload) {
    return null;
  }

  const brightness = payload.brightness ?? (payload.power ? 1 : 0);

  return {
    brightness,
    color:
      getColorFromPayload(payload.color) ??
      (payload.power || brightness > 0 ? white : black),
    power: payload.power,
  };
};

export const getColor = (data: DeviceData): Color =>
  getResolvedDeviceColorState(data)?.color ?? black;

export const getBrightness = (data: DeviceData): number =>
  getResolvedDeviceColorState(data)?.brightness ?? 0;

export const getPower = (data: DeviceData): boolean =>
  getResolvedDeviceColorState(data)?.power ?? false;
