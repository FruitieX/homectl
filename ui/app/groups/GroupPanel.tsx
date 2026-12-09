import { Link } from 'react-router-dom';
import { Button } from '@/ui/primitives/button';
import {
  useConnectionStatus,
  useDevicesState,
  useGroupsState,
} from '@/hooks/websocket';
import { useDeviceDisplayNames } from '@/hooks/useConfig';
import { resolveGroupDeviceKeys } from '@/lib/group-floorplan-preview';
import { configItemHref } from '@/lib/configItemHref';
import { DeviceQuickControls, DeviceRow } from '@/ui/DeviceControls';
import { LiveSensorRow } from '@/ui/LiveSensorRow';
import { DeviceEffectControls } from '@/ui/DeviceEffectControls';
import { MoreSection } from '@/ui/MoreSection';
import { LiveAttention } from '@/ui/LiveAttention';
import { FloorplanInspector } from '@/ui/FloorplanInspector';
import { SceneList } from './[id]/SceneList';

/** The floorplan keeps map context while exposing the same room controls. */
export function GroupPanel({
  groupId,
  onClose,
  onSelect,
}: {
  groupId: string;
  onClose: () => void;
  onSelect?: (keys: string[]) => void;
}) {
  const groups = useGroupsState(),
    state = useDevicesState();
  const connected = useConnectionStatus() === 'connected';
  const { data: overrides } = useDeviceDisplayNames();
  const names = Object.fromEntries(
    overrides.map((row) => [row.device_key, row.display_name]),
  );
  const group = groups?.[groupId];
  if (!group) return null;
  const keys = resolveGroupDeviceKeys(groupId, groups ?? {});
  const devices = keys.flatMap((key) => (state?.[key] ? [state[key]!] : []));
  const controls = devices.filter((d) => 'Controllable' in d.data);
  return (
    <FloorplanInspector title={group.name} onClose={onClose}>
      <div className="space-y-4 px-3 pb-3 md:px-0 md:pb-0">
        {keys.length > devices.length && (
          <p role="status" className="text-xs text-muted-foreground">
            {keys.length - devices.length} of {keys.length} devices unavailable.
          </p>
        )}
        <LiveAttention deviceKeys={keys} />
        <DeviceQuickControls key={groupId} devices={controls}>
          <section className="space-y-2">
            <h3 className="text-sm">Scenes</h3>
            <SceneList deviceKeys={keys} compact />
          </section>
        </DeviceQuickControls>
        <section className="space-y-2 border-t border-border pt-3">
          <h3 className="text-sm font-semibold">Devices</h3>
          {keys.map((key) => {
            const device = state?.[key];
            return device ? (
              'Controllable' in device.data ? (
                <DeviceRow
                  key={key}
                  device={device}
                  displayNames={names}
                  presentation="floorplan"
                />
              ) : (
                <LiveSensorRow key={key} device={device} displayNames={names} />
              )
            ) : (
              <Link
                key={key}
                className="block text-sm text-primary underline"
                to={configItemHref('device', key)}
              >
                {names[key] ?? key} · Unavailable
              </Link>
            );
          })}
          {!keys.length && (
            <p className="text-sm text-muted-foreground">
              No devices in this room yet.
            </p>
          )}
        </section>
        <MoreSection>
          <DeviceEffectControls devices={controls} connected={connected} />
          {onSelect && controls.length > 1 && (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                onSelect(
                  controls.map(
                    (device) => `${device.integration_id}/${device.id}`,
                  ),
                )
              }
            >
              Choose which lights to adjust
            </Button>
          )}
          <div className="flex flex-col text-sm">
            <Link
              className="flex min-h-11 items-center text-primary underline"
              to={`/groups/${encodeURIComponent(groupId)}`}
              onClick={onClose}
            >
              Room details
            </Link>
            <Link
              className="flex min-h-11 items-center text-primary underline"
              to={configItemHref('group', groupId)}
              onClick={onClose}
            >
              Room settings
            </Link>
          </div>
        </MoreSection>
      </div>
    </FloorplanInspector>
  );
}
export default GroupPanel;
