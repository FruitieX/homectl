import { SettingsSelect } from '@/ui/settings/SettingsSelect';
import { useUserTimers } from '@/hooks/useUserTimers';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useDeviceModalState } from '@/hooks/deviceModalState';
import {
  useDevicesState,
  useGroupsState,
  useScenesState,
  useConnectionStatus,
  useWebsocket,
} from '@/hooks/websocket';
import { useDeviceDisplayNames } from '@/hooks/useConfig';
import { useSettingsPreferences } from '@/hooks/useSettingsPreferences';
import { useSaveSceneModalState } from '@/hooks/saveSceneModalState';
import { useSelectedDevices } from '@/hooks/selectedDevices';
import { getDeviceDisplayLabel } from '@/lib/deviceLabel';
import { resolveGroupDeviceKeys } from '@/lib/group-floorplan-preview';
import { configItemHref } from '@/lib/configItemHref';
import { isDeviceReadOnly } from '@/lib/deviceCapabilities';
import { DeviceQuickControls } from '@/ui/DeviceControls';
import { DeviceReportStatus } from '@/ui/DeviceReportStatus';
import { DeviceEffectControls } from '@/ui/DeviceEffectControls';
import { ImagePalette } from '@/ui/ImagePalette';
import { MoreSection } from '@/ui/MoreSection';
import { lightColorTargets } from '@/lib/lightColor';
import { SceneList } from 'app/groups/[id]/SceneList';
import { ResponsiveOverlay } from '@/ui/primitives/responsive-overlay';
import { Button } from '@/ui/primitives/button';

/** One shared control composition for rooms, widgets and floorplan selections. */
export function ColorPickerModal() {
  const modal = useDeviceModalState();
  const selecting = modal.presentation === 'floorplan' && modal.selecting;
  const devices = useDevicesState();
  const timers = useUserTimers({ enabled: modal.open });
  const groups = useGroupsState();
  const scenes = useScenesState();
  const connected = useConnectionStatus() === 'connected';
  const ws = useWebsocket();
  const { advanced } = useSettingsPreferences();
  const { data: overrides } = useDeviceDisplayNames();
  const names = Object.fromEntries(
    overrides.map((row) => [row.device_key, row.display_name]),
  );
  const capture = useSaveSceneModalState();
  const [, setSelectedDevices] = useSelectedDevices();
  const [showAll, setShowAll] = useState(false);
  const [overridePending, setOverridePending] = useState<boolean | null>(null);
  const [overrideError, setOverrideError] = useState('');
  const initialSelection = useRef<string[]>([]);
  useEffect(() => {
    if (!modal.open) {
      initialSelection.current = [];
      setOverridePending(null);
    } else if (modal.state.length > 1 && !initialSelection.current.length)
      initialSelection.current = modal.state;
  }, [modal.open, modal.state]);
  const selected = modal.state.flatMap((key) =>
    devices?.[key] ? [devices[key]!] : [],
  );
  const writable = selected.filter((device) => !isDeviceReadOnly(device));
  const activeGroup = Object.entries(groups ?? {}).find(([id]) => {
    const keys = resolveGroupDeviceKeys(id, groups ?? {});
    return (
      keys.length === modal.state.length &&
      keys.every((key) => modal.state.includes(key))
    );
  });
  const title =
    activeGroup?.[1]?.name ??
    (modal.state.length === 1
      ? selected[0]
        ? getDeviceDisplayLabel(selected[0], names)
        : 'Unavailable device'
      : selected.every((device) => 'Controllable' in device.data)
        ? `${modal.state.length} lights`
        : `${modal.state.length} devices`);
  const withScenes = writable.filter(
    (d) =>
      'Controllable' in d.data &&
      d.data.Controllable.scene_id &&
      scenes?.[d.data.Controllable.scene_id],
  );
  const persisted = withScenes.filter(
    (d) =>
      'Controllable' in d.data &&
      scenes?.[d.data.Controllable.scene_id!]?.active_overrides.includes(
        `${d.integration_id}/${d.id}`,
      ),
  );
  const allPersist =
    withScenes.length > 0 && persisted.length === withScenes.length;
  useEffect(() => {
    if (overridePending === null) return;
    if (!connected) {
      setOverrideError(
        'Connection lost. Check the scene autosave setting after reconnecting.',
      );
      setOverridePending(null);
      return;
    }
    if (
      (overridePending && allPersist) ||
      (!overridePending && !persisted.length)
    ) {
      setOverridePending(null);
      return;
    }
    const timer = setTimeout(() => {
      setOverridePending(null);
      setOverrideError(
        'No updated autosave setting received. Check before trying again.',
      );
    }, 10000);
    return () => clearTimeout(timer);
  }, [overridePending, allPersist, persisted.length, connected]);
  function toggleAutosave() {
    if (!connected || !ws || !withScenes.length) return;
    setOverrideError('');
    setOverridePending(!allPersist);
    ws.send(
      JSON.stringify({
        EventMessage: {
          Action: {
            action: 'ToggleDeviceOverride',
            device_keys: withScenes.map((d) => `${d.integration_id}/${d.id}`),
            override_state: !allPersist,
          },
        },
      }),
    );
  }
  const close = () => {
    if (modal.presentation === 'floorplan') {
      modal.setSelecting(false);
      setSelectedDevices([]);
    }
    modal.setOpen(false);
  };
  const captureScene = () => {
    if (!selecting) {
      setSelectedDevices(modal.state);
      modal.setOpen(false);
    }
    capture.setOpen(true);
  };
  const lights = selected.filter((device) => 'Controllable' in device.data);
  const noun = lights.length === selected.length ? 'light' : 'device';
  return (
    <ResponsiveOverlay
      open={modal.open}
      onOpenChange={(open) => (open ? modal.setOpen(true) : close())}
      title={title}
      desktopPresentation={modal.presentation}
      className="max-w-2xl"
      description={`${modal.state.length} selected ${modal.state.length === 1 ? noun : `${noun}s`}. Controls apply immediately.`}
    >
      <div className="space-y-4 px-3 pb-3 md:px-0 md:pb-0">
        {!connected && (
          <p role="status" className="text-sm text-destructive">
            Disconnected. Controls will be available when the connection
            returns.
          </p>
        )}
        {modal.state.length > selected.length && (
          <p role="status" className="text-sm text-muted-foreground">
            {modal.state.length - selected.length} selected devices are
            unavailable.
          </p>
        )}
        <DeviceQuickControls
          key={modal.state.join(',')}
          devices={selected}
          status={<DeviceReportStatus devices={selected} />}
        />
        {modal.presentation === 'floorplan' && (
          <p className="text-xs text-muted-foreground" data-selection-hint>
            {selecting
              ? 'Tap lights to add or remove them. Hold a room to add all of its lights.'
              : 'Hold another light to adjust it together with this one.'}
          </p>
        )}
        <MoreSection>
          {initialSelection.current.length > 1 && !selecting && (
            <label className="block text-xs text-muted-foreground">
              Apply controls to
              <SettingsSelect
                aria-label="Apply controls to"
                className="mt-1"
                value={
                  modal.state.length === 1
                    ? 'device:' + modal.state[0]
                    : 'selection'
                }
                onValueChange={(value) =>
                  modal.setState(
                    value === 'selection'
                      ? initialSelection.current
                      : [value.slice(7)],
                  )
                }
                options={[
                  {
                    value: 'selection',
                    label: `All ${initialSelection.current.length} selected devices`,
                  },
                  ...initialSelection.current.map((key) => ({
                    value: 'device:' + key,
                    label: devices?.[key]
                      ? getDeviceDisplayLabel(devices[key]!, names)
                      : key + ' · unavailable',
                  })),
                ]}
              />
            </label>
          )}
          <section className="space-y-2" aria-label="Scenes for selection">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Scenes</h3>
              <Button
                size="sm"
                variant="ghost"
                disabled={!writable.length}
                onClick={captureScene}
              >
                Save as scene
              </Button>
            </div>
            <SceneList deviceKeys={modal.state} showAll={showAll} compact />
            <label className="flex min-h-11 items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={showAll}
                onChange={(e) => setShowAll(e.target.checked)}
              />
              Include hidden scenes
            </label>
            {withScenes.length > 0 && (
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={allPersist}
                  disabled={!connected || overridePending !== null}
                  onChange={toggleAutosave}
                />
                Scene autosave
                {overridePending !== null
                  ? ' · Updating…'
                  : persisted.length && !allPersist
                    ? ' · Mixed'
                    : ''}
              </label>
            )}
            <p className="text-xs text-muted-foreground">
              {persisted.length
                ? `Scene autosave is on for ${persisted.length} ${persisted.length === 1 ? 'device' : 'devices'}: changes here update their scene.`
                : 'Changes here leave saved scenes as they are.'}
            </p>
            {overrideError && (
              <p role="alert" className="text-xs text-destructive">
                {overrideError}
              </p>
            )}
          </section>
          <DeviceEffectControls devices={selected} connected={connected} />
          {lightColorTargets(selected).chromatic.length > 0 && (
            <MoreSection label="Colors from an image">
              <ImagePalette devices={selected} connected={connected} />
            </MoreSection>
          )}
          <div className="flex flex-col text-sm">
            {(timers.data?.timers ?? [])
              .filter((t) =>
                [t.definition.action, t.definition.finish_action].some(
                  (a) =>
                    a?.kind === 'device' && modal.state.includes(a.device_key),
                ),
              )
              .map((t) => (
                <Link
                  key={t.definition.id}
                  to={`/config/timers?timer=${encodeURIComponent(t.definition.id)}`}
                  onClick={close}
                  className="flex min-h-11 items-center text-primary underline"
                >
                  Timer · {t.definition.name}
                </Link>
              ))}
            {modal.state.length === 1 && (
              <Link
                to={`/config/timers?device=${encodeURIComponent(modal.state[0])}`}
                onClick={close}
                className="flex min-h-11 items-center text-primary underline"
              >
                Schedule a timer
              </Link>
            )}
            {modal.state.length === 1 && (
              <Link
                className="flex min-h-11 items-center text-primary underline"
                to={configItemHref('device', modal.state[0])}
                onClick={close}
              >
                Device settings
              </Link>
            )}
            {activeGroup && (
              <Link
                className="flex min-h-11 items-center text-primary underline"
                to={`/groups/${encodeURIComponent(activeGroup[0])}`}
                onClick={close}
              >
                Room controls
              </Link>
            )}
          </div>
          {advanced && (
            <p className="break-all font-mono text-[10px] text-muted-foreground">
              {modal.state.join(' · ')}
            </p>
          )}
        </MoreSection>
      </div>
    </ResponsiveOverlay>
  );
}
