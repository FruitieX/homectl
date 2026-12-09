import { LightColorControl } from '@/ui/LightColorControl';
import { LiveStatePreview, devicePreviewState } from '@/ui/LiveStatePreview';
import {
  isDeviceReadOnly,
  supportsDeviceBrightness,
} from '@/lib/deviceCapabilities';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { useSceneRestore } from '@/hooks/useSceneRestore';
import { LoaderCircle, Power, SlidersHorizontal } from 'lucide-react';
import { LightQuickIndicator } from '@/ui/LightQuickIndicator';
import type { Device } from '@/bindings/Device';
import { useDeviceModalState } from '@/hooks/deviceModalState';
import { useLiveDeviceControls } from '@/hooks/useLiveDeviceControls';
export { useLiveDeviceControls } from '@/hooks/useLiveDeviceControls';
import { useConnectionStatus } from '@/hooks/websocket';
import { getColor, getPower } from '@/lib/colors';
import { getDeviceKey } from '@/lib/device';
import { getDeviceDisplayLabel } from '@/lib/deviceLabel';
import { Button } from '@/ui/primitives/button';
import { Slider } from '@/ui/primitives/slider';
import Color, { type ColorInstance } from 'color';

type Color = ColorInstance;

export function DeviceRow({
  device,
  displayNames = {},
  presentation = 'sidepanel',
  inlineBrightness = false,
  plain = false,
  actions,
}: {
  device: Device;
  displayNames?: Record<string, string>;
  presentation?: 'dialog' | 'sidepanel' | 'floorplan';
  inlineBrightness?: boolean;
  plain?: boolean;
  /** Extra controls after the power button, such as an edit menu. */
  actions?: ReactNode;
}) {
  const modal = useDeviceModalState();
  const connected = useConnectionStatus() === 'connected';
  const setState = useLiveDeviceControls();
  const [pending, setPending] = useState(false);
  const [brightnessDraft, setBrightnessDraft] = useState<number | null>(null);
  const label = getDeviceDisplayLabel(device, displayNames);
  const active = getPower(device.data);
  const state =
    'Controllable' in device.data ? device.data.Controllable.state : null;
  const disabled =
    'Controllable' in device.data && device.data.Controllable.disabled;
  if (!state) return null;
  return (
    <div
      className={`dashboard-device-row flex min-w-0 items-center gap-3 bg-card py-2 ${plain ? '' : 'rounded-lg border border-border px-3'}`}
    >
      <LightQuickIndicator
        device={device}
        displayNames={displayNames}
        onDetails={() => {
          modal.setState([getDeviceKey(device)]);
          modal.setPresentation(presentation);
          modal.setOpen(true);
        }}
      />
      <button
        className="dashboard-device-adjust flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={`Adjust ${label}`}
        onClick={() => {
          modal.setState([getDeviceKey(device)]);
          modal.setPresentation(presentation);
          modal.setOpen(true);
        }}
      >
        <span className="dashboard-device-label min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{label}</span>
          <span className="block text-sm text-muted-foreground">
            {disabled
              ? 'Disabled · last known '
              : isDeviceReadOnly(device)
                ? 'Read-only · '
                : ''}
            {active
              ? state.brightness === null
                ? 'On'
                : `On · ${Math.round(state.brightness * 100)}%`
              : 'Off'}
          </span>
        </span>
        <SlidersHorizontal className="dashboard-device-settings size-4 shrink-0 text-muted-foreground" />
      </button>
      {inlineBrightness && supportsDeviceBrightness(device) && (
        <div className="dashboard-device-brightness hidden w-36 shrink-0 items-center gap-2 md:flex">
          <Slider
            aria-label={`${label} brightness`}
            min={0}
            max={100}
            step={1}
            value={[
              brightnessDraft ?? Math.round((state.brightness ?? 1) * 100),
            ]}
            disabled={!connected || isDeviceReadOnly(device) || pending}
            onValueChange={(values) => setBrightnessDraft(values[0])}
            onValueCommit={async (values) => {
              setPending(true);
              try {
                await setState(device, true, values[0] / 100);
              } finally {
                setBrightnessDraft(null);
                setPending(false);
              }
            }}
          />
          <span className="w-9 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
            {brightnessDraft ?? Math.round((state.brightness ?? 1) * 100)}%
          </span>
        </div>
      )}
      <Button
        variant={active ? 'secondary' : 'outline'}
        size="icon"
        className="dashboard-device-power"
        aria-label={`Turn ${label} ${active ? 'off' : 'on'}`}
        aria-pressed={active}
        disabled={!connected || isDeviceReadOnly(device) || pending}
        aria-busy={pending}
        onClick={async () => {
          setPending(true);
          await setState(device, !active);
          setPending(false);
        }}
      >
        {pending ? <LoaderCircle className="animate-spin" /> : <Power />}
      </Button>
      {actions}
    </div>
  );
}

/**
 * Single icon button toggling every controllable device in a group at once.
 * Used by room cards where the full quick controls are too tall; it mirrors
 * the aggregate On/Off buttons: all on turns everything off, otherwise
 * everything on.
 */
export function DevicePowerToggle({
  devices,
  label,
  className,
}: {
  devices: Device[];
  label?: string;
  className?: string;
}) {
  const connected = useConnectionStatus() === 'connected';
  const setState = useLiveDeviceControls();
  const [pending, setPending] = useState(false);
  const controllable = devices.filter(
    (device) => 'Controllable' in device.data && !isDeviceReadOnly(device),
  );
  if (controllable.length === 0) return null;
  const allOn = controllable.every((device) => getPower(device.data));
  return (
    <Button
      variant={allOn ? 'secondary' : 'outline'}
      size="icon"
      className={className}
      aria-label={`Turn ${label ?? 'all devices'} ${allOn ? 'off' : 'on'}`}
      aria-pressed={allOn}
      disabled={!connected || pending}
      aria-busy={pending}
      onClick={async () => {
        setPending(true);
        await Promise.all(
          controllable.map((device) => setState(device, !allOn)),
        );
        setPending(false);
      }}
    >
      {pending ? <LoaderCircle className="animate-spin" /> : <Power />}
    </Button>
  );
}

export function DeviceQuickControls({
  devices,
  compact = false,
  status: statusSlot,
  children,
}: {
  devices: Device[];
  /** Power only, for pages that show the other controls themselves. */
  compact?: boolean;
  /** Shown beside the power button, such as a device health indicator. */
  status?: ReactNode;
  /** Placed between brightness and color, such as a room's scenes. */
  children?: ReactNode;
}) {
  const connected = useConnectionStatus() === 'connected';
  const setState = useLiveDeviceControls();
  const [draft, setDraft] = useState<number | null>(null);
  const [powerPending, setPowerPending] = useState(false);
  const brightnessGeneration = useRef(0);
  const [pendingBrightness, setPendingBrightness] = useState<number | null>(
    null,
  );
  const { canRestore, restoreLabel, restoring, restore } =
    useSceneRestore(devices);
  const allControllable = devices.filter(
    (device) => 'Controllable' in device.data,
  );
  const controllable = allControllable.filter(
    (device) => !isDeviceReadOnly(device),
  );
  const readonlyCount = allControllable.length - controllable.length;
  const dimmable = controllable.filter(supportsDeviceBrightness);
  const restoreScenes = async () => {
    if (await restore()) {
      setDraft(null);
      setPendingBrightness(null);
    }
  };
  const brightnessUnset = dimmable.every(
    (device) =>
      'Controllable' in device.data &&
      device.data.Controllable.state.brightness === null,
  );
  const values = dimmable.map((device) =>
    'Controllable' in device.data
      ? (device.data.Controllable.state.brightness ?? 1)
      : 0,
  );
  const mixed = values.some((value) => value !== values[0]);
  const confirmed =
    pendingBrightness !== null &&
    values.length > 0 &&
    values.every((value) => Math.round(value * 100) === pendingBrightness);
  useEffect(() => {
    if (pendingBrightness === null) return;
    if (confirmed || !connected) {
      setDraft(null);
      setPendingBrightness(null);
      return;
    }
    // Keep the released thumb in place while the device catches up, but
    // return to reported state if confirmation never arrives.
    const timeout = setTimeout(() => {
      setDraft(null);
      setPendingBrightness(null);
    }, 10000);
    return () => clearTimeout(timeout);
  }, [pendingBrightness, confirmed, connected]);
  const onCount = controllable.filter((device) => getPower(device.data)).length;
  if (controllable.length === 0)
    return readonlyCount > 0 ? (
      <p className="rounded-xl border border-border p-4 text-sm text-muted-foreground">
        Devices are disabled or read-only. Live controls are unavailable.
      </p>
    ) : null;
  const single = controllable.length === 1;
  // Like the room cards: all on turns everything off, otherwise everything on.
  const allOn = onCount === controllable.length;
  const togglePower = async () => {
    setPowerPending(true);
    await Promise.all(controllable.map((device) => setState(device, !allOn)));
    setPowerPending(false);
  };
  const brightness = draft ?? Math.round((values[0] ?? 0) * 100);
  const brightnessColor = dimmable[0]
    ? getColor(dimmable[0].data)
    : Color('#8aa7b8');
  const status = single
    ? allOn
      ? values.length && !brightnessUnset
        ? `On · ${brightness}%`
        : 'On'
      : 'Off'
    : `${onCount} of ${controllable.length} on`;
  return (
    <div className={compact ? 'space-y-2' : 'space-y-4'}>
      <div className="flex items-center gap-3">
        {!compact && (
          <LiveStatePreview
            size={40}
            states={controllable.map(devicePreviewState)}
          />
        )}
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium" data-light-status>
            {compact ? 'Power' : status}
          </p>
          {readonlyCount > 0 && (
            <p className="text-xs text-muted-foreground">
              {readonlyCount} disabled or read-only{' '}
              {readonlyCount === 1 ? 'device' : 'devices'} left out.
            </p>
          )}
        </div>
        {statusSlot}
        <Button
          variant={allOn ? 'default' : onCount > 0 ? 'secondary' : 'outline'}
          size="icon"
          className="size-12 shrink-0 rounded-full"
          aria-label={
            single
              ? `Turn ${allOn ? 'off' : 'on'}`
              : `Turn all ${allOn ? 'off' : 'on'}`
          }
          aria-pressed={allOn}
          disabled={!connected || powerPending}
          aria-busy={powerPending}
          onClick={() => void togglePower()}
        >
          {powerPending ? <LoaderCircle className="animate-spin" /> : <Power />}
        </Button>
      </div>
      {!compact && dimmable.length > 0 && (
        <div>
          <div className="mb-1 flex items-center justify-between text-sm">
            <span>Brightness</span>
            <span className="tabular-nums text-muted-foreground">
              {draft === null && brightnessUnset
                ? 'Not set'
                : mixed && draft === null
                  ? 'Mixed'
                  : `${brightness}%`}
            </span>
          </div>
          <Slider
            aria-label="Brightness"
            className="min-h-11"
            rangeClassName="bg-transparent"
            trackStyle={{
              backgroundImage: `linear-gradient(to right, #11161a, ${brightnessColor.value(100).hex()})`,
            }}
            value={[brightness]}
            min={0}
            max={100}
            step={1}
            disabled={!connected}
            onValueChange={([value]) => {
              brightnessGeneration.current++;
              setPendingBrightness(null);
              setDraft(value);
            }}
            onValueCommit={async ([value]) => {
              const generation = ++brightnessGeneration.current;
              setDraft(value);
              setPendingBrightness(value);
              const results = await Promise.all(
                dimmable.map((device) =>
                  setState(device, value > 0, value / 100),
                ),
              );
              if (
                results.some((applied) => !applied) &&
                brightnessGeneration.current === generation
              ) {
                setDraft(null);
                setPendingBrightness(null);
              }
            }}
          />
          {dimmable.length !== controllable.length && (
            <p className="text-xs text-muted-foreground">
              Applies to {dimmable.length} of {controllable.length} lights.
            </p>
          )}
          {mixed && draft === null && (
            // The slider levels every light; these keep their differences.
            <div className="mt-1 flex gap-2">
              {[-1, 1].map((direction) => (
                <Button
                  key={direction}
                  variant="outline"
                  size="sm"
                  className="flex-1"
                  disabled={!connected}
                  onClick={() =>
                    dimmable.forEach((device) => {
                      if (!('Controllable' in device.data)) return;
                      const value = Math.max(
                        0,
                        Math.min(
                          1,
                          (device.data.Controllable.state.brightness ?? 1) *
                            (direction < 0 ? 0.8 : 1.25),
                        ),
                      );
                      setState(device, getPower(device.data), value);
                    })
                  }
                >
                  {direction < 0 ? 'Dim each' : 'Brighten each'}
                </Button>
              ))}
            </div>
          )}
        </div>
      )}
      {children}
      {!compact && (
        <LightColorControl devices={devices} connected={connected} />
      )}
      {canRestore && (
        <Button
          variant="outline"
          disabled={
            !connected ||
            restoring ||
            powerPending ||
            pendingBrightness !== null
          }
          aria-busy={restoring}
          onClick={() => void restoreScenes()}
        >
          {restoring && <LoaderCircle className="animate-spin" />}
          {restoreLabel}
        </Button>
      )}
    </div>
  );
}
