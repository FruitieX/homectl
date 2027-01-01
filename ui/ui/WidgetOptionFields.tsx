import { useUserTimers } from '@/hooks/useUserTimers';
import { numericReadings } from '@/ui/timers/TemperatureFields';
import {
  NO_DRAW_GRACE_MS,
  NO_DRAW_WATTS,
  numericRawFields,
} from '@/lib/devicePower';
import { Link } from 'react-router-dom';
import { useSensorData } from '@/hooks/influxdb';
import { useSensorCatalog } from '@/hooks/sensorCatalog';
import { useGroups, useHelpers, useScenes } from '@/hooks/useConfig';
import { type WidgetType } from '@/hooks/useDashboard';
import {
  DEFAULT_MAX_MINUTES_AHEAD,
  MAX_MAX_MINUTES_AHEAD,
} from '@/lib/trainSchedule';
import { SearchableMultiPicker, SearchablePicker } from '@/ui/SearchablePicker';
import { Button } from '@/ui/primitives/button';
import { ArrowUp, ArrowDown, X } from 'lucide-react';
import { useDevicesApi } from '@/hooks/useDevicesApi';
import { configItemHref } from '@/lib/configItemHref';
import { ConfigField, ConfigHelpPanel } from '@/ui/config-form';
import { Input } from '@/ui/primitives/input';
import { Textarea } from '@/ui/primitives/textarea';

import { SettingsSelect } from '@/ui/settings/SettingsSelect';

function WidgetEntitySelection({
  kind,
  value,
  onChange,
}: {
  kind: 'group' | 'scene';
  value: unknown;
  onChange: (value: string[]) => void;
}) {
  const groups = useGroups(),
    scenes = useScenes();
  const catalog = kind === 'group' ? groups : scenes;
  const selected = Array.isArray(value)
    ? [...new Set(value.filter((id): id is string => typeof id === 'string'))]
    : [];
  const move = (index: number, delta: number) => {
    const next = [...selected];
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    onChange(next);
  };
  return (
    <div className="space-y-2">
      {selected.map((id, index) => (
        <div
          key={id}
          className="flex items-center gap-1 rounded-md border border-border p-2"
        >
          <Link
            className="min-w-0 flex-1 truncate text-sm text-primary underline"
            to={configItemHref(kind, id)}
          >
            {catalog.data?.find((row) => row.id === id)?.name ??
              `${id} · Unavailable`}
          </Link>
          <Button
            size="icon"
            variant="ghost"
            aria-label={`Move ${id} up`}
            disabled={index === 0}
            onClick={() => move(index, -1)}
          >
            <ArrowUp />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={`Move ${id} down`}
            disabled={index === selected.length - 1}
            onClick={() => move(index, 1)}
          >
            <ArrowDown />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={`Remove ${id}`}
            onClick={() => onChange(selected.filter((key) => key !== id))}
          >
            <X />
          </Button>
        </div>
      ))}
      <SearchablePicker
        value=""
        options={(catalog.data ?? [])
          .filter((row) => !selected.includes(row.id))
          .map((row) => ({ value: row.id, label: row.name }))}
        placeholder={kind === 'group' ? 'Add a room or group…' : 'Add a scene…'}
        onChange={(id) => {
          if (id) onChange([...selected, id]);
        }}
      />
      {catalog.error && (
        <p role="alert" className="text-xs">
          Catalog unavailable. Saved selections are kept.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Displayed in this order. An empty selection shows no items.
      </p>
    </div>
  );
}

function IndoorClimateOptions({
  options,
  onChange,
}: {
  options: Record<string, unknown>;
  onChange: (key: string, value: unknown) => void;
}) {
  const { catalog, isError } = useSensorCatalog();
  const sensors = useSensorData();
  const choices = [
    ...(catalog?.sensors ?? [])
      .filter((s) => s.source === 'influxdb' && s.enabled)
      .map((s) => ({ value: s.id, label: s.name })),
    ...sensors
      .filter((s) => !catalog?.sensors.some((item) => item.id === s.device_id))
      .map((s) => ({ value: s.device_id, label: s.device_name })),
  ];
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <ConfigField label="Temperature sensor">
        <SearchablePicker
          ariaLabel="Temperature sensor"
          options={choices}
          value={
            typeof options.temperatureSensorId === 'string'
              ? options.temperatureSensorId
              : ''
          }
          placeholder="Choose a temperature sensor…"
          onChange={(id) => onChange('temperatureSensorId', id)}
        />
      </ConfigField>
      <ConfigField
        label="Humidity sensor"
        description="Leave empty to use the same sensor as temperature."
      >
        <SearchablePicker
          ariaLabel="Humidity sensor"
          options={choices}
          value={
            typeof options.humiditySensorId === 'string'
              ? options.humiditySensorId
              : ''
          }
          placeholder="Same as temperature"
          onChange={(id) => onChange('humiditySensorId', id)}
        />
      </ConfigField>
      <ConfigField label="History range">
        <SettingsSelect
          aria-label="History range"
          value={
            typeof options.range === 'string' && options.range
              ? options.range
              : '-24h'
          }
          onValueChange={(value) => onChange('range', value)}
          options={[
            { value: '-6h', label: '6 hours' },
            { value: '-24h', label: '24 hours' },
            { value: '-7d', label: '7 days' },
            ...(typeof options.range === 'string' &&
            options.range &&
            !['-6h', '-24h', '-7d'].includes(options.range)
              ? [{ value: options.range, label: options.range + ' · Custom' }]
              : []),
          ]}
        />
      </ConfigField>
      <div className="space-y-2 text-xs text-muted-foreground">
        <p>
          Uses the shared sensor reporting source. Values and history remain
          unavailable until the selected sensors report.
        </p>
        <Link className="settings-link" to="/config/sensors">
          Sensor catalog
        </Link>
      </div>
      {isError && (
        <p role="alert">
          Sensor catalog unavailable. Saved selections are kept.
        </p>
      )}
    </div>
  );
}

function OptionTextField({
  label,
  value,
  placeholder,
  type = 'text',
  onChange,
}: {
  label: string;
  value: string;
  placeholder?: string;
  type?: 'text' | 'url' | 'password';
  onChange: (value: string) => void;
}) {
  return (
    <ConfigField label={label}>
      <Input
        type={type}
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        aria-label={label}
        data-field={`option-${label}`}
        onChange={(event) => onChange(event.target.value)}
      />
    </ConfigField>
  );
}

function OptionNumberField({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
}: {
  label: string;
  value: number | string;
  min?: number;
  max?: number;
  step?: number | 'any';
  onChange: (value: number | string) => void;
}) {
  return (
    <ConfigField label={label}>
      <Input
        type="number"
        aria-label={label}
        data-field={`option-${label}`}
        value={value}
        min={min}
        max={max}
        step={step}
        required
        onChange={(event) =>
          onChange(
            Number.isFinite(event.target.valueAsNumber)
              ? event.target.valueAsNumber
              : event.target.value,
          )
        }
      />
    </ConfigField>
  );
}

function HelperOptionField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const { data: helpers, error, loading, refetch } = useHelpers();
  const hiddenSelection =
    helpers.find((helper) => helper.id === value)?.hidden === true;

  return (
    <ConfigField
      label="Helper"
      description="The mode widget shows this helper's current value and writes new values to it."
    >
      {error && (
        <p role="alert" className="text-sm">
          Could not refresh helpers. Your selection is kept.{' '}
          <Button variant="outline" size="sm" onClick={() => void refetch()}>
            Retry helpers
          </Button>
        </p>
      )}
      {loading && (
        <p role="status" className="text-sm text-muted-foreground">
          Loading helpers…
        </p>
      )}
      <SearchablePicker
        ariaLabel="Helper"
        value={value}
        onChange={onChange}
        placeholder="Select a helper…"
        options={(helpers ?? [])
          .filter((helper) => helper.hidden !== true || helper.id === value)
          .map((helper) => ({
            value: helper.id,
            label: helper.name || helper.id,
            detail:
              helper.id +
              ' · ' +
              helper.kind.kind +
              (helper.hidden ? ' · Hidden' : ''),
          }))}
      />
      {hiddenSelection && (
        <p className="text-xs text-muted-foreground">
          This helper is hidden from new selections. Existing widgets keep using
          it.
        </p>
      )}
      {value && (
        <Link
          className="settings-link text-xs"
          to={configItemHref('helper', value)}
        >
          Open helper
        </Link>
      )}
    </ConfigField>
  );
}

function GroupOptionField({
  value,
  onChange,
  emptyLabel = 'All controllable devices',
  description = 'Show controls for this group. Specific device keys below override it.',
}: {
  value: string;
  onChange: (value: string) => void;
  emptyLabel?: string;
  description?: string;
}) {
  const { data: groups } = useGroups();

  return (
    <ConfigField label="Group" description={description}>
      <SearchablePicker
        ariaLabel="Group"
        value={value}
        onChange={onChange}
        placeholder={emptyLabel}
        options={(groups ?? []).map((group) => ({
          value: group.id,
          label: group.name,
          detail: group.id,
        }))}
      />
      {value && (
        <Link
          className="settings-link text-xs"
          to={configItemHref('group', value)}
        >
          Open room or group
        </Link>
      )}
    </ConfigField>
  );
}

function OptionCheckboxField({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
      <input
        type="checkbox"
        className="size-4 shrink-0 rounded border border-input bg-background accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="text-sm font-medium">{label}</span>
    </label>
  );
}

function SensorPrimaryField({
  value,
  onChange,
}: {
  value: unknown;
  onChange: (value: string) => void;
}) {
  const sensors = useSensorData();
  const selected = typeof value === 'string' ? value : '';

  return (
    <ConfigField
      label="Header sensor"
      description="Shown beside the title in compact cards. Leave empty to use the first shown sensor."
    >
      <SearchablePicker
        ariaLabel="Header sensor"
        value={selected}
        onChange={onChange}
        placeholder="First shown sensor"
        options={sensors.map((sensor) => ({
          value: sensor.device_id,
          label: sensor.device_name,
        }))}
      />
    </ConfigField>
  );
}

function SensorVisibilityField({
  value,
  mode,
  onChange,
  onModeChange,
}: {
  value: unknown;
  mode: unknown;
  onChange: (value: string[]) => void;
  onModeChange: (mode: string) => void;
}) {
  const sensors = useSensorData();
  const { catalog } = useSensorCatalog();
  const selected = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
  const options = [
    ...(catalog?.sensors ?? []).map((sensor) => ({
      value: sensor.id,
      label: sensor.name,
    })),
    ...sensors
      .filter(
        (sensor) =>
          !catalog?.sensors.some((item) => item.id === sensor.device_id),
      )
      .map((sensor) => ({
        value: sensor.device_id,
        label: sensor.device_name,
      })),
  ];
  const effectiveMode =
    mode === 'all' || mode === 'selected'
      ? mode
      : selected.length
        ? 'selected'
        : 'all';
  return (
    <div className="space-y-3 md:col-span-2">
      <label className="block space-y-2 text-sm">
        <span className="font-medium">Sensors shown</span>
        <SettingsSelect
          aria-label="Sensors shown"
          value={effectiveMode}
          onValueChange={onModeChange}
          options={[
            { value: 'all', label: 'All enabled sensors' },
            { value: 'selected', label: 'Selected sensors' },
          ]}
        />
      </label>
      {effectiveMode === 'all' && (
        <p className="text-xs text-muted-foreground">
          Shown in the order of the sensor list in Sensors settings. Choose
          Selected sensors to pick and order them for this widget.
        </p>
      )}
      {effectiveMode === 'selected' && (
        <>
          <SearchableMultiPicker
            options={options}
            value={selected}
            onChange={onChange}
            placeholder="Add sensors…"
            ordered
          />
          <p className="text-xs text-muted-foreground">
            {selected.length} selected, shown in this order. An empty selection
            shows no sensors.
          </p>
        </>
      )}
    </div>
  );
}

function DeviceSelectionField({
  value,
  onChange,
}: {
  value: unknown;
  onChange: (value: string[]) => void;
}) {
  const api = useDevicesApi();
  return (
    <div className="space-y-2">
      <span className="text-sm font-medium">Specific devices</span>
      <SearchableMultiPicker
        value={
          Array.isArray(value)
            ? value.filter((item): item is string => typeof item === 'string')
            : []
        }
        options={api.devices
          .filter((device) => 'Controllable' in device.data)
          .map((device) => ({
            value: device.integration_id + '/' + device.id,
            label: device.name,
          }))}
        onChange={onChange}
        placeholder="Add devices…"
        hrefFor={(key) => configItemHref('device', key)}
      />
      {api.error && (
        <p role="alert">Device catalog unavailable; selections are kept.</p>
      )}
    </div>
  );
}

export function WidgetOptionFields({
  widgetType,
  options,
  onChange,
}: {
  widgetType: WidgetType;
  options: Record<string, unknown>;
  onChange: (key: string, value: unknown) => void;
}) {
  const getString = (key: string, fallback = '') => {
    const value = options[key];
    return typeof value === 'string' ? value : fallback;
  };
  const getNumber = (key: string, fallback: number) => {
    const value = options[key];
    return typeof value === 'string' ||
      (typeof value === 'number' && Number.isFinite(value))
      ? value
      : fallback;
  };
  const getBoolean = (key: string, fallback: boolean) => {
    const value = options[key];
    return typeof value === 'boolean' ? value : fallback;
  };

  if (widgetType === 'timers')
    return <TimerWidgetOptions options={options} onChange={onChange} />;
  if (widgetType === 'device_timers')
    return <DeviceTimersOptions options={options} onChange={onChange} />;
  if (widgetType === 'vacuums')
    return (
      <div className="grid gap-4 md:grid-cols-2">
        <DeviceSelectionField
          value={options.deviceKeys}
          onChange={(value) => onChange('deviceKeys', value)}
        />
        <ConfigHelpPanel>
          Choose devices that switch on while a robot works, such as those of a
          vacuum bridge over MQTT. Starting runs the routine set up for the
          robot.
        </ConfigHelpPanel>
      </div>
    );
  if (widgetType === 'indoor_climate')
    return <IndoorClimateOptions options={options} onChange={onChange} />;
  if (widgetType === 'rooms' || widgetType === 'scenes') {
    const rooms = widgetType === 'rooms';
    const modeKey = rooms ? 'roomSelection' : 'sceneSelection';
    return (
      <div className="space-y-4">
        <ConfigField label={rooms ? 'Rooms shown' : 'Scenes shown'}>
          <SettingsSelect
            aria-label={rooms ? 'Rooms shown' : 'Scenes shown'}
            value={getString(modeKey, 'all')}
            onValueChange={(value) => onChange(modeKey, value)}
            options={[
              {
                value: 'all',
                label: 'All visible ' + (rooms ? 'rooms' : 'scenes'),
              },
              {
                value: 'selected',
                label: 'Selected ' + (rooms ? 'rooms' : 'scenes'),
              },
            ]}
          />
        </ConfigField>
        {getString(modeKey, 'all') === 'selected' && (
          <WidgetEntitySelection
            kind={rooms ? 'group' : 'scene'}
            value={options[rooms ? 'groupIds' : 'sceneIds']}
            onChange={(value) =>
              onChange(rooms ? 'groupIds' : 'sceneIds', value)
            }
          />
        )}
        {rooms ? (
          <>
            <OptionCheckboxField
              label="Show room power controls"
              checked={getBoolean('showPower', true)}
              onChange={(value) => onChange('showPower', value)}
            />
            <OptionCheckboxField
              label="Show device attention counts"
              checked={getBoolean('showAttention', true)}
              onChange={(value) => onChange('showAttention', value)}
            />
            <OptionCheckboxField
              label="Show floorplan previews"
              checked={getBoolean('showFloorplan', true)}
              onChange={(value) => onChange('showFloorplan', value)}
            />
          </>
        ) : (
          <>
            <ConfigField label="Activation scope">
              <SettingsSelect
                aria-label="Activation scope"
                value={getString('scope', 'home')}
                onValueChange={(value) => onChange('scope', value)}
                options={[
                  { value: 'home', label: 'Whole home' },
                  { value: 'group', label: 'Room or group' },
                  { value: 'devices', label: 'Selected devices' },
                ]}
              />
            </ConfigField>
            {getString('scope', 'home') === 'group' && (
              <GroupOptionField
                value={getString('groupId')}
                emptyLabel="Choose a room or group…"
                description="Only devices in this room or group will be affected."
                onChange={(value) => onChange('groupId', value)}
              />
            )}
            {getString('scope', 'home') === 'devices' && (
              <DeviceSelectionField
                value={options.deviceKeys}
                onChange={(value) => onChange('deviceKeys', value)}
              />
            )}
            <p className="text-xs text-muted-foreground">
              Activation only affects devices targeted by both the scene and
              this scope. An empty room/device selection activates nothing.
            </p>
          </>
        )}
      </div>
    );
  }

  if (widgetType === 'home_overview')
    return (
      <p className="text-sm text-muted-foreground">
        Shows the home's scene shortcuts and room summaries. Room and scene
        settings control their content.
      </p>
    );

  if (widgetType === 'clock') {
    return (
      <div className="grid gap-4 md:grid-cols-2">
        <OptionTextField
          label="Calendar endpoint path"
          value={getString('calendarPath', '/api/calendar')}
          onChange={(value) => onChange('calendarPath', value)}
        />
        <OptionCheckboxField
          label="Show calendar summary"
          checked={getBoolean('showCalendar', true)}
          onChange={(value) => onChange('showCalendar', value)}
        />
        <OptionCheckboxField
          label="Show date under clock"
          checked={getBoolean('showDate', true)}
          onChange={(value) => onChange('showDate', value)}
        />
        <OptionCheckboxField
          label="Show seconds"
          checked={getBoolean('showSeconds', false)}
          onChange={(value) => onChange('showSeconds', value)}
        />
      </div>
    );
  }

  if (widgetType === 'weather') {
    return (
      <div className="grid gap-4 md:grid-cols-2">
        <OptionTextField
          label="Weather API URL"
          type="url"
          value={getString('weatherUrl')}
          onChange={(value) => onChange('weatherUrl', value)}
        />
        <OptionTextField
          label="Weather endpoint path"
          value={getString('weatherPath', '/api/weather')}
          onChange={(value) => onChange('weatherPath', value)}
        />
        <OptionTextField
          label="Outdoor temperature sensor id"
          value={getString('outdoorSensorId')}
          onChange={(value) => onChange('outdoorSensorId', value)}
        />
        <OptionTextField
          label="Sensor endpoint path"
          value={getString('sensorPath', '/api/influxdb/temp-sensors')}
          onChange={(value) => onChange('sensorPath', value)}
        />
        <OptionNumberField
          label="Hourly forecast hours"
          value={getNumber('forecastHours', 48)}
          min={1}
          max={120}
          onChange={(value) => onChange('forecastHours', value)}
        />
        <OptionNumberField
          label="Long-term days"
          value={getNumber('forecastDays', 5)}
          min={1}
          max={10}
          onChange={(value) => onChange('forecastDays', value)}
        />
        <OptionCheckboxField
          label="Show 3-day forecast on widget"
          checked={getBoolean('showWidgetForecast', false)}
          onChange={(value) => onChange('showWidgetForecast', value)}
        />
        <OptionNumberField
          label="Refresh seconds"
          value={getNumber('refreshSeconds', 60)}
          min={30}
          onChange={(value) => onChange('refreshSeconds', value)}
        />
      </div>
    );
  }

  if (widgetType === 'helper_mode') {
    return (
      <div className="grid gap-4 md:grid-cols-2">
        <HelperOptionField
          value={getString('helperId')}
          onChange={(value) => onChange('helperId', value)}
        />
      </div>
    );
  }

  if (widgetType === 'sensors') {
    return (
      <div className="grid gap-4 md:grid-cols-2">
        <OptionTextField
          label="InfluxDB URL"
          type="url"
          value={getString('influxUrl')}
          onChange={(value) => onChange('influxUrl', value)}
        />
        <OptionTextField
          label="Sensor endpoint path"
          value={getString('sensorPath', '/api/influxdb/temp-sensors')}
          onChange={(value) => onChange('sensorPath', value)}
        />
        <OptionTextField
          label="Range"
          value={getString('range', '-6h')}
          onChange={(value) => onChange('range', value)}
        />
        <OptionTextField
          label="Aggregation window"
          value={getString('window', '10m')}
          onChange={(value) => onChange('window', value)}
        />
        <SensorVisibilityField
          mode={options.sensorSelection}
          onModeChange={(value) => onChange('sensorSelection', value)}
          value={options.sensorIds}
          onChange={(value) => onChange('sensorIds', value)}
        />
        <SensorPrimaryField
          value={options.primarySensorId}
          onChange={(value) => onChange('primarySensorId', value)}
        />
        <Link
          className="settings-link text-sm md:col-span-2"
          to="/config/sensors"
        >
          Manage sensor names and groups
        </Link>
        <OptionCheckboxField
          label="Wrap preview sensor chips"
          checked={getBoolean('wrapPreview', true)}
          onChange={(value) => onChange('wrapPreview', value)}
        />
      </div>
    );
  }

  if (widgetType === 'controls') {
    return (
      <div className="grid gap-4 md:grid-cols-2">
        <GroupOptionField
          value={getString('groupId')}
          onChange={(value) => onChange('groupId', value)}
        />
        <DeviceSelectionField
          value={options.deviceKeys}
          onChange={(value) => onChange('deviceKeys', value)}
        />
        <ConfigHelpPanel>
          Specific device keys override the group. Leave both empty to show the
          first six controllable devices.
        </ConfigHelpPanel>
      </div>
    );
  }

  if (widgetType === 'spot_price') {
    return (
      <div className="grid gap-4 md:grid-cols-2">
        <OptionTextField
          label="Spot price endpoint path"
          value={getString('spotPricePath', '/api/influxdb/spot-prices')}
          onChange={(value) => onChange('spotPricePath', value)}
        />
        <ConfigHelpPanel>
          Bars fade smoothly from green through amber to red as the price moves
          between these thresholds. Values are in c/kWh.
        </ConfigHelpPanel>
        <OptionNumberField
          label="Low price threshold"
          step="any"
          value={getNumber('lowPriceThreshold', 2)}
          onChange={(value) => onChange('lowPriceThreshold', value)}
        />
        <OptionNumberField
          label="Medium price threshold"
          step="any"
          value={getNumber('mediumPriceThreshold', 5)}
          onChange={(value) => onChange('mediumPriceThreshold', value)}
        />
        <OptionNumberField
          label="High price threshold"
          step="any"
          value={getNumber('highPriceThreshold', 8)}
          onChange={(value) => onChange('highPriceThreshold', value)}
        />
      </div>
    );
  }

  if (widgetType === 'train_schedule') {
    return (
      <div className="grid gap-4 md:grid-cols-2">
        <OptionTextField
          label="Train API URL"
          type="url"
          value={getString('trainApiUrl')}
          onChange={(value) => onChange('trainApiUrl', value)}
        />
        <OptionTextField
          label="Train endpoint path"
          value={getString('trainSchedulePath', '/api/train-schedule')}
          onChange={(value) => onChange('trainSchedulePath', value)}
        />
        <OptionTextField
          label="Station id"
          value={getString('stationId', 'HSL:2131551')}
          onChange={(value) => onChange('stationId', value)}
        />
        <OptionTextField
          label="Destination contains"
          value={getString('destination', '')}
          onChange={(value) => onChange('destination', value)}
        />
        <label className="space-y-2 text-sm">
          <span className="block font-medium">Direction</span>
          <SettingsSelect
            aria-label="Direction"
            value={getString('directionId', '') || 'all'}
            onValueChange={(value) =>
              onChange('directionId', value === 'all' ? '' : value)
            }
            options={[
              { value: 'all', label: 'Both directions' },
              { value: '0', label: 'Direction 0' },
              { value: '1', label: 'Direction 1' },
            ]}
          />
          <span className="block text-xs text-muted-foreground">
            Direction numbers vary by route. Use a destination such as Helsinki
            to filter several routes together.
          </span>
        </label>
        <OptionNumberField
          label="Walk minutes"
          value={getNumber('walkMinutes', 12)}
          min={0}
          max={240}
          onChange={(value) => onChange('walkMinutes', value)}
        />
        <OptionNumberField
          label="Show departures overdue by (minutes)"
          value={getNumber('overdueMinutes', 3)}
          min={0}
          max={60}
          onChange={(value) => onChange('overdueMinutes', value)}
        />
        <OptionNumberField
          label="Show departures up to (minutes ahead)"
          value={getNumber('maxMinutesAhead', DEFAULT_MAX_MINUTES_AHEAD)}
          min={0}
          max={MAX_MAX_MINUTES_AHEAD}
          onChange={(value) => onChange('maxMinutesAhead', value)}
        />
        <OptionNumberField
          label="Result limit"
          value={getNumber('limit', 5)}
          min={1}
          max={20}
          onChange={(value) => onChange('limit', value)}
        />
        <OptionNumberField
          label="Departures visible in card"
          value={getNumber('displayLimit', 3)}
          min={1}
          max={20}
          onChange={(value) => onChange('displayLimit', value)}
        />
        <OptionCheckboxField
          label="Scroll for additional departures"
          checked={getBoolean('scrollMore', false)}
          onChange={(value) => onChange('scrollMore', value)}
        />
      </div>
    );
  }

  if (widgetType === 'text') {
    return (
      <ConfigField label="Body text">
        <Textarea
          className="min-h-32"
          value={getString('body')}
          onChange={(event) => onChange('body', event.target.value)}
        />
      </ConfigField>
    );
  }

  if (widgetType === 'link') {
    return (
      <div className="grid gap-4 md:grid-cols-2">
        <OptionTextField
          label="URL"
          value={getString('url', '/')}
          onChange={(value) => onChange('url', value)}
        />
        <OptionTextField
          label="Button label"
          value={getString('label', 'Open')}
          onChange={(value) => onChange('label', value)}
        />
        <OptionTextField
          label="Description"
          value={getString('description')}
          onChange={(value) => onChange('description', value)}
        />
      </div>
    );
  }

  if (widgetType === 'iframe') {
    return (
      <div className="grid gap-4 md:grid-cols-2">
        <OptionTextField
          label="Iframe URL"
          type="url"
          value={getString('url')}
          onChange={(value) => onChange('url', value)}
        />
        <OptionTextField
          label="Iframe title"
          value={getString('title', 'Embedded view')}
          onChange={(value) => onChange('title', value)}
        />
      </div>
    );
  }

  if (widgetType === 'image') {
    return (
      <div className="grid gap-4 md:grid-cols-2">
        <OptionTextField
          label="Image URL"
          type="url"
          value={getString('imageUrl')}
          onChange={(value) => onChange('imageUrl', value)}
        />
        <OptionTextField
          label="Alt text"
          value={getString('alt', 'Dashboard image')}
          onChange={(value) => onChange('alt', value)}
        />
      </div>
    );
  }

  if (widgetType === 'custom') {
    return (
      <div className="grid gap-4">
        <ConfigField
          label="HTML"
          description="Rendered in a sandboxed frame; scripts do not run."
        >
          <Textarea
            className="min-h-48 font-mono text-xs"
            placeholder="<div style='padding: 1rem'>Hello</div>"
            value={getString('content')}
            onChange={(event) => onChange('content', event.target.value)}
          />
        </ConfigField>
      </div>
    );
  }

  return (
    <ConfigHelpPanel>
      This widget type only exposes advanced JSON options for now.
    </ConfigHelpPanel>
  );
}

function DeviceTimersOptions({
  options,
  onChange,
}: {
  options: Record<string, unknown>;
  onChange: (key: string, value: unknown) => void;
}) {
  const api = useDevicesApi();
  const deviceKey =
    typeof options.deviceKey === 'string' ? options.deviceKey : '';
  const sensorKey =
    typeof options.sensorKey === 'string' ? options.sensorKey : '';
  const reading =
    typeof options.sensorReading === 'string' ? options.sensorReading : '';
  const powerField =
    typeof options.powerField === 'string' ? options.powerField : '';
  const powerFields = numericRawFields(
    api.devices.find(
      (device) => `${device.integration_id}/${device.id}` === deviceKey,
    )?.raw,
  );
  const sensors = api.devices.flatMap((device) =>
    Object.keys(numericReadings(device)).map((name) => ({
      value: `${device.integration_id}/${device.id}|${name}`,
      label: `${device.name} · ${name}`,
    })),
  );
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <ConfigField label="Device">
        <SearchablePicker
          ariaLabel="Device"
          value={deviceKey}
          options={api.devices
            .filter((device) => 'Controllable' in device.data)
            .map((device) => ({
              value: `${device.integration_id}/${device.id}`,
              label: device.name,
            }))}
          onChange={(value) => onChange('deviceKey', value)}
          placeholder="Choose the device to switch"
        />
      </ConfigField>
      <ConfigField label="Temperature shown">
        <SearchablePicker
          ariaLabel="Temperature shown"
          value={sensorKey ? `${sensorKey}|${reading || 'temperature'}` : ''}
          options={sensors}
          onChange={(value) => {
            const at = value.lastIndexOf('|');
            onChange('sensorKey', at < 0 ? '' : value.slice(0, at));
            onChange('sensorReading', at < 0 ? '' : value.slice(at + 1));
          }}
          placeholder="The timers' temperature sensor"
        />
      </ConfigField>
      <ConfigField label="Power draw">
        <SearchablePicker
          ariaLabel="Power draw"
          value={powerField}
          options={powerFields.map(({ pointer, value }) => ({
            value: pointer,
            label: `${pointer} (now ${value})`,
          }))}
          onChange={(value) => onChange('powerField', value)}
          placeholder="Not shown"
        />
      </ConfigField>
      <ConfigField label="Watts per unit">
        <Input
          aria-label="Watts per unit"
          type="number"
          step="any"
          min={0}
          value={String(options.powerScale ?? 1)}
          onChange={(event) =>
            onChange(
              'powerScale',
              event.target.value === '' ? 1 : Number(event.target.value),
            )
          }
        />
      </ConfigField>
      <ConfigHelpPanel>
        With a power draw reading, the tile warns when the device has been on
        for {NO_DRAW_GRACE_MS / 60_000} minutes drawing under {NO_DRAW_WATTS} W,
        such as a car heater whose cable is not plugged in. A Tuya plug reports
        tenths of a watt in field 19: choose /raw/19 and 0.1 watts per unit.
      </ConfigHelpPanel>
      <ConfigHelpPanel>
        Tap the widget to switch the device on or off. Hold it (or right-click)
        to edit the device&apos;s ready-by times, including a target
        temperature.{' '}
        <Link to="/config/timers" className="underline">
          All timers
        </Link>
      </ConfigHelpPanel>
      {api.error && (
        <p role="alert">Device catalog unavailable; selections are kept.</p>
      )}
    </div>
  );
}

function TimerWidgetOptions({
  options,
  onChange,
}: {
  options: Record<string, unknown>;
  onChange: (key: string, value: unknown) => void;
}) {
  const api = useUserTimers();
  const ids = Array.isArray(options.timerIds)
    ? options.timerIds.filter((id): id is string => typeof id === 'string')
    : [];
  return (
    <div className="space-y-4">
      <ConfigField label="Timers shown">
        <SettingsSelect
          aria-label="Timers shown"
          value={options.timerSelection === 'selected' ? 'selected' : 'all'}
          onValueChange={(value) => onChange('timerSelection', value)}
          options={[
            { value: 'all', label: 'All timers' },
            { value: 'selected', label: 'Selected timers' },
          ]}
        />
      </ConfigField>
      {options.timerSelection === 'selected' && (
        <SearchableMultiPicker
          value={ids}
          options={(api.data?.timers ?? []).map((t) => ({
            value: t.definition.id,
            label: t.definition.name,
          }))}
          onChange={(ids) => onChange('timerIds', ids)}
          placeholder="Add timers…"
          hrefFor={(id) => `/config/timers?timer=${encodeURIComponent(id)}`}
        />
      )}
      <Link to="/config/timers" className="text-sm text-primary underline">
        Manage timer schedules and icons
      </Link>
      {api.isError && (
        <p role="alert">Could not load timers. Existing selections are kept.</p>
      )}
    </div>
  );
}
