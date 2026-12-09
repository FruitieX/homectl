import { useEffect, useRef, useState } from 'react';
import type { Device } from '@/bindings/Device';
import { useDeviceDisplayNames } from '@/hooks/useConfig';
import { useLiveDeviceControls } from '@/hooks/useLiveDeviceControls';
import { useDevicesState } from '@/hooks/websocket';
import { cn } from '@/lib/cn';
import { getPower } from '@/lib/colors';
import { getDeviceKey } from '@/lib/device';
import { getDeviceDisplayLabel } from '@/lib/deviceLabel';
import {
  COLOR_SWATCHES,
  WHITE_SWATCHES,
  colorForDevice,
  colorsInUse,
  deviceLightColor,
  lightColorCss,
  lightColorHs,
  lightColorTargets,
  sameLightColor,
  toLightColor,
  type LightColor,
} from '@/lib/lightColor';
import { createLightAdjustmentQueue } from '@/lib/lightQuickAdjust';
import { ColorWheel } from '@/ui/ColorWheel';
import { Slider } from '@/ui/primitives/slider';

const EXPANDED_KEY = 'homectl.lightColor.expanded';

function readExpanded() {
  try {
    const stored = localStorage.getItem(EXPANDED_KEY);
    if (stored !== null) return stored === '1';
  } catch {
    /* storage unavailable */
  }
  // Side panels and dialogs have room for the wheel; phone sheets do not.
  return window.matchMedia('(min-width: 768px)').matches;
}

function Swatch({
  name,
  background,
  active,
  expanded,
  onClick,
}: {
  name: string;
  background: string;
  active: boolean;
  expanded?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={name}
      title={name}
      aria-pressed={expanded === undefined ? active : undefined}
      aria-expanded={expanded}
      className={cn(
        'size-10 shrink-0 rounded-full border border-border outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-50',
        active && 'ring-2 ring-primary ring-offset-2 ring-offset-background',
      )}
      style={{ background }}
      onClick={onClick}
    />
  );
}

/**
 * The one color control for lights: whites and colors as swatches, any color
 * on a wheel, and the colors other lights are showing. It drives one light, a
 * selection or a room, sending each light the form of the color it supports.
 */
export function LightColorControl({
  devices,
  connected,
}: {
  devices: Device[];
  connected: boolean;
}) {
  const all = useDevicesState();
  const { data: overrides } = useDeviceDisplayNames();
  const setState = useLiveDeviceControls();
  const { writable, targets, chromatic, range } = lightColorTargets(devices);
  const [draft, setDraft] = useState<LightColor | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(readExpanded);
  const draftAt = useRef(0);
  // Decided once per pick or drag, so a drag that wakes lights up never
  // switches them off again before their new state has been reported.
  const wake = useRef(false);
  const dragRef = useRef(false);
  const latest = useRef({ targets, setState });
  latest.current = { targets, setState };
  const queue = useRef<ReturnType<typeof createLightAdjustmentQueue> | null>(
    null,
  );
  const targetKey = targets.map(getDeviceKey).join(',');
  useEffect(() => {
    setDraft(null);
    const commands = createLightAdjustmentQueue({
      send: async ({ color }) => {
        if (!color) return true;
        const results = await Promise.all(
          latest.current.targets.map((light) => {
            const command = colorForDevice(light, color as LightColor);
            return command
              ? latest.current.setState(
                  light,
                  wake.current || getPower(light.data),
                  undefined,
                  command,
                )
              : true;
          }),
        );
        return results.every(Boolean);
      },
      onBusy: setBusy,
      onFailure: () => setDraft(null),
    });
    queue.current = commands;
    return () => {
      commands.dispose();
      queue.current = null;
    };
  }, [targetKey]);

  /** Every light that can show `color` reports it. */
  const shown = (color: LightColor) => {
    const able = targets.filter((light) => colorForDevice(light, color));
    return (
      able.length > 0 &&
      able.every((light) =>
        sameLightColor(
          deviceLightColor(light),
          toLightColor(colorForDevice(light, color)),
        ),
      )
    );
  };
  const confirmed = draft !== null && shown(draft);
  useEffect(() => {
    if (!draft || dragging) return;
    if (confirmed && !busy) {
      setDraft(null);
      return;
    }
    // Hold the picked value while the lights catch up, then trust reports.
    const timer = setTimeout(
      () => setDraft(null),
      Math.max(0, 10000 - (Date.now() - draftAt.current)),
    );
    return () => clearTimeout(timer);
  }, [draft, dragging, confirmed, busy]);

  if (targets.length === 0) return null;

  const apply = (color: LightColor, commit = true) => {
    if (!connected) return;
    // A color picked for lights that are all off is meant to be seen; when
    // some are on, the others keep their power.
    if (commit || !dragRef.current)
      wake.current = !targets.some((light) => getPower(light.data));
    if (!commit) {
      dragRef.current = true;
      setDragging(true);
    }
    draftAt.current = Date.now();
    setDraft(color);
    queue.current?.update({ color });
    if (commit) queue.current?.flush();
  };
  const release = () => {
    dragRef.current = false;
    setDragging(false);
    queue.current?.flush();
  };
  const matches = (color: LightColor) =>
    draft ? sameLightColor(draft, color) : shown(color);
  const reported = targets.map(deviceLightColor);
  const lead = draft ?? reported.find((color) => color !== null) ?? null;
  const uniform =
    reported.every((color) => color === null) ||
    reported.every((color) => sameLightColor(color, reported[0]));
  const swatches = [
    ...WHITE_SWATCHES,
    ...(chromatic.length ? COLOR_SWATCHES : []),
  ];
  const named = swatches.find((swatch) => matches(swatch.color));
  const label = named
    ? named.name
    : draft || uniform
      ? lead
        ? 'ct' in lead
          ? `${Math.round(lead.ct)} K`
          : 'Custom'
        : ''
      : 'Mixed';
  const wheel = lead ? lightColorHs(lead) : { h: 0, s: 0 };
  const temperature =
    range && lead && 'ct' in lead
      ? Math.max(range.start, Math.min(range.end, lead.ct))
      : null;
  const names = Object.fromEntries(
    overrides.map((row) => [row.device_key, row.display_name]),
  );
  const others = colorsInUse(
    Object.values(all ?? {}).flatMap((device) => (device ? [device] : [])),
    targets,
  ).filter(({ color }) =>
    targets.some((light) => colorForDevice(light, color)),
  );
  const withoutColor = writable.length - targets.length;
  const whitesOnly = chromatic.length ? targets.length - chromatic.length : 0;
  const toggleExpanded = () => {
    const next = !expanded;
    setExpanded(next);
    try {
      localStorage.setItem(EXPANDED_KEY, next ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
  };

  return (
    <fieldset
      disabled={!connected}
      aria-label="Color"
      className="min-w-0 space-y-3"
    >
      <div className="flex items-center justify-between text-sm">
        <span>Color</span>
        <span className="tabular-nums text-muted-foreground">{label}</span>
      </div>
      <div className="flex flex-wrap gap-2" data-light-swatches>
        {swatches.map((swatch) => (
          <Swatch
            key={swatch.name}
            name={swatch.name}
            background={lightColorCss(swatch.color)}
            active={named === swatch}
            onClick={() => apply(swatch.color)}
          />
        ))}
        {chromatic.length > 0 && (
          <Swatch
            name="Any color"
            background="conic-gradient(from 0deg, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)"
            active={expanded}
            expanded={expanded}
            onClick={toggleExpanded}
          />
        )}
      </div>
      {(withoutColor > 0 || whitesOnly > 0) && (
        <p className="text-xs text-muted-foreground">
          {[
            whitesOnly > 0 &&
              `${whitesOnly} of ${writable.length} lights take whites only`,
            withoutColor > 0 &&
              `${withoutColor} of ${writable.length} have no color control`,
          ]
            .filter(Boolean)
            .join(' · ')}
          .
        </p>
      )}
      {expanded && chromatic.length > 0 && (
        <ColorWheel
          className="mx-auto"
          label="Hue and saturation"
          hue={wheel.h}
          saturation={wheel.s}
          disabled={!connected}
          onChange={(h, s) => apply({ h, s }, false)}
          onCommit={release}
          onCancel={() => {
            dragRef.current = false;
            setDragging(false);
            queue.current?.cancel();
            setDraft(null);
          }}
        />
      )}
      {range && (expanded || chromatic.length === 0) && (
        <div>
          <div className="flex items-center justify-between text-sm">
            <span>Temperature</span>
            <span className="tabular-nums text-muted-foreground">
              {temperature === null ? '' : `${Math.round(temperature)} K`}
            </span>
          </div>
          <Slider
            aria-label="Color temperature"
            className="min-h-11"
            rangeClassName="bg-transparent"
            trackStyle={{
              backgroundImage: `linear-gradient(to right, ${[
                0, 0.25, 0.5, 0.75, 1,
              ]
                .map((position) =>
                  lightColorCss({
                    ct: range.start + (range.end - range.start) * position,
                  }),
                )
                .join(', ')})`,
            }}
            min={range.start}
            max={range.end}
            step={50}
            value={[
              temperature ?? Math.min(range.end, Math.max(range.start, 4000)),
            ]}
            disabled={!connected}
            onValueChange={([ct]) => apply({ ct }, false)}
            onValueCommit={release}
          />
        </div>
      )}
      {others.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm">Match another light</p>
          <div className="flex flex-wrap gap-2" data-light-matches>
            {others.map(({ color, device }) => (
              <Swatch
                key={getDeviceKey(device)}
                name={`Match ${getDeviceDisplayLabel(device, names)}`}
                background={lightColorCss(color)}
                active={false}
                onClick={() => apply(color)}
              />
            ))}
          </div>
        </div>
      )}
    </fieldset>
  );
}
