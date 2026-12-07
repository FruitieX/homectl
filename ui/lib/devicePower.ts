/**
 * Power draw read from a device's raw state, for plugs that report it next to
 * their on/off state (a Tuya plug reports tenths of a watt as `/raw/19`).
 */

/** Numeric fields of a raw state as JSON pointers, with their values. */
export function numericRawFields(
  raw: unknown,
  prefix = '',
  depth = 0,
): { pointer: string; value: number }[] {
  if (!raw || typeof raw !== 'object' || depth > 3) return [];
  return Object.entries(raw as Record<string, unknown>).flatMap(
    ([key, value]) => {
      const pointer = `${prefix}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`;
      if (typeof value === 'number' && Number.isFinite(value))
        return [{ pointer, value }];
      return numericRawFields(value, pointer, depth + 1);
    },
  );
}

/** The value at a JSON pointer, when it is a finite number. */
export function rawNumber(raw: unknown, pointer: string): number | undefined {
  if (!pointer.startsWith('/')) return undefined;
  let value: unknown = raw;
  for (const token of pointer.slice(1).split('/')) {
    if (!value || typeof value !== 'object') return undefined;
    value = (value as Record<string, unknown>)[
      token.replace(/~1/g, '/').replace(/~0/g, '~')
    ];
  }
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

/** Below this a heater, charger or similar load is not connected. */
export const NO_DRAW_WATTS = 20;
/** Plugs report their draw with a delay after switching on. */
export const NO_DRAW_GRACE_MS = 3 * 60_000;

/**
 * Whether a switched-on device has drawn no power for longer than the grace
 * period. `since` is when it was last seen off or drawing power (or switched
 * on through homectl), whichever is latest.
 */
export function noPowerDraw({
  on,
  watts,
  since,
  now,
}: {
  on: boolean;
  watts: number | undefined;
  since: number;
  now: number;
}): boolean {
  return (
    on &&
    watts !== undefined &&
    watts < NO_DRAW_WATTS &&
    now - since >= NO_DRAW_GRACE_MS
  );
}
