import { useCallback, useEffect, useRef, useState } from 'react';
import { onConfigChange } from '@/lib/liveUpdates';
import { useAppConfig } from './appConfig';
import type { DashboardWidgetScreens } from '@/lib/dashboard-layout';

// Widget type definitions
export type WidgetType =
  | 'home_overview'
  | 'timers'
  | 'device_timers'
  | 'vacuums'
  | 'rooms'
  | 'scenes'
  | 'indoor_climate'
  | 'clock'
  | 'weather'
  | 'sensors'
  | 'controls'
  | 'helper_mode'
  | 'spot_price'
  | 'train_schedule'
  | 'text'
  | 'link'
  | 'iframe'
  | 'image'
  | 'custom';

export interface DashboardWidget {
  id: string;
  layoutId?: string;
  unsupportedType?: string;
  widget_type: WidgetType;
  title: string;
  position: number;
  x: number;
  y: number;
  width: number;
  height: number;
  options: Record<string, unknown>;
  /** Phone/tablet/desktop adjustments, stored as `config.screens`. */
  screens?: DashboardWidgetScreens;
  secret_fields?: string[];
  revision_token?: string;
}

export interface DashboardLayout {
  id: string;
  name: string;
  is_default: boolean;
}

const ABSOLUTE_URL_PATTERN = /^[a-z]+:\/\//i;

export function getDashboardWidgetOptionString(
  widget: DashboardWidget | null | undefined,
  optionKey: string,
  fallbackValue: string,
) {
  const value = widget?.options[optionKey];
  return typeof value === 'string' && value.trim() ? value : fallbackValue;
}

export function getDashboardWidgetOptionNumber(
  widget: DashboardWidget | null | undefined,
  optionKey: string,
  fallbackValue: number,
) {
  const value = widget?.options[optionKey];
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallbackValue;
  }

  return fallbackValue;
}

export function getDashboardWidgetOptionBoolean(
  widget: DashboardWidget | null | undefined,
  optionKey: string,
  fallbackValue: boolean,
) {
  const value = widget?.options[optionKey];
  return typeof value === 'boolean' ? value : fallbackValue;
}

export function getDashboardWidgetOptionStringArray(
  widget: DashboardWidget | null | undefined,
  optionKey: string,
  fallbackValue: string[] = [],
) {
  const value = widget?.options[optionKey];

  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }

  if (typeof value === 'string') {
    return value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  }

  return fallbackValue;
}

export function resolveDashboardWidgetUrl(apiEndpoint: string, path: string) {
  return ABSOLUTE_URL_PATTERN.test(path) ? path : `${apiEndpoint}${path}`;
}

export function buildDashboardWidgetProxyPath(
  path: string,
  params: Record<string, string | number | boolean | null | undefined>,
) {
  const searchParams = new URLSearchParams();

  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') {
      return;
    }

    searchParams.set(key, String(value));
  });

  const query = searchParams.toString();
  return query ? `${path}?${query}` : path;
}

export type DashboardLayoutRow = {
  id: number;
  name: string;
  is_default: boolean;
  revision_token?: string;
};

export type DashboardWidgetRow = {
  id: number;
  layout_id: number;
  widget_type: string;
  config: unknown;
  grid_x: number;
  grid_y: number;
  grid_w: number;
  grid_h: number;
  sort_order: number;
  revision_token?: string;
  secret_fields?: string[];
};

// Widget registry - maps widget types to their metadata
export const widgetRegistry: Record<
  WidgetType,
  { name: string; description: string; defaultOptions: Record<string, unknown> }
> = {
  timers: {
    name: 'Timers',
    description: 'Server countdowns, schedules and ready-by times',
    defaultOptions: { timerSelection: 'all', timerIds: [] },
  },
  device_timers: {
    name: 'Device with timers',
    description:
      'Tap to switch one device, hold for its ready-by times (e.g. a car heater)',
    defaultOptions: { deviceKey: '', sensorKey: '', sensorReading: '' },
  },
  vacuums: {
    name: 'Robot vacuums',
    description: 'Shows what the robots are doing; tap to start or stop each',
    defaultOptions: { deviceKeys: [] },
  },
  rooms: {
    name: 'Rooms',
    description: 'Room states, attention and direct room controls',
    defaultOptions: {
      roomSelection: 'all',
      groupIds: [],
      showPower: true,
      showAttention: true,
      showFloorplan: true,
    },
  },
  scenes: {
    name: 'Scenes',
    description: 'Scene previews and activation with an explicit target scope',
    defaultOptions: {
      sceneSelection: 'all',
      sceneIds: [],
      scope: 'home',
      groupId: '',
      deviceKeys: [],
    },
  },
  indoor_climate: {
    name: 'Indoor climate',
    description:
      'Temperature, humidity and a trend from selected sensor sources',
    defaultOptions: {
      temperatureSensorId: '',
      humiditySensorId: '',
      range: '-24h',
    },
  },
  home_overview: {
    name: 'Home overview',
    description: 'Summary, scenes, and room status cards from the home view',
    defaultOptions: {},
  },
  clock: {
    name: 'Clock',
    description: 'Displays current time and date',
    defaultOptions: {
      showSeconds: false,
      showDate: true,
      showCalendar: true,
      calendarUrl: '',
      calendarPath: '/api/calendar',
    },
  },
  weather: {
    name: 'Weather',
    description: 'Shows weather forecast',
    defaultOptions: {
      weatherUrl: '',
      weatherPath: '/api/weather',
      outdoorSensorId: '',
      sensorPath: '/api/influxdb/temp-sensors',
      forecastHours: 48,
      forecastDays: 5,
      showWidgetForecast: true,
      refreshSeconds: 60,
    },
  },
  sensors: {
    name: 'Sensors',
    description: 'Displays sensor data charts',
    defaultOptions: {
      sensorIds: [],
      primarySensorId: '',
      influxUrl: '',
      influxToken: '',
      sensorPath: '/api/influxdb/temp-sensors',
      range: '-6h',
      window: '10m',
      wrapPreview: true,
    },
  },
  controls: {
    name: 'Controls',
    description: 'Quick control buttons for scenes and devices',
    defaultOptions: { groupId: '', deviceKeys: [] },
  },
  helper_mode: {
    name: 'Mode / helper',
    description:
      'Shows a helper value and sets it with mode buttons or a value input',
    defaultOptions: { helperId: '' },
  },
  spot_price: {
    name: 'Spot Price',
    description: 'Electricity spot price display',
    defaultOptions: {
      spotPricePath: '/api/influxdb/spot-prices',
      lowPriceThreshold: 2,
      mediumPriceThreshold: 5,
      highPriceThreshold: 8,
    },
  },
  train_schedule: {
    name: 'Train Schedule',
    description: 'Upcoming train departures',
    defaultOptions: {
      trainApiUrl: '',
      trainSchedulePath: '/api/train-schedule',
      stationId: 'HSL:2131551',
      destination: '',
      directionId: '',
      walkMinutes: 12,
      overdueMinutes: 3,
      maxMinutesAhead: 100,
      limit: 5,
      displayLimit: 3,
      scrollMore: false,
    },
  },
  text: {
    name: 'Text',
    description: 'Static dashboard note or status text',
    defaultOptions: { body: 'Add useful dashboard text here.' },
  },
  link: {
    name: 'Link',
    description: 'Large tap target linking to another view or service',
    defaultOptions: { url: '/', label: 'Open', description: '' },
  },
  iframe: {
    name: 'Iframe',
    description: 'Embedded local dashboard or camera view',
    defaultOptions: { url: '', title: 'Embedded view' },
  },
  image: {
    name: 'Image',
    description: 'Static image, camera snapshot, or status graphic',
    defaultOptions: { imageUrl: '', alt: 'Dashboard image' },
  },
  custom: {
    name: 'Custom HTML',
    description:
      'Custom HTML and inline CSS, rendered sandboxed without scripts',
    defaultOptions: { content: '' },
  },
};

export const defaultDashboardWidgets: DashboardWidget[] = [
  {
    id: 'default-weather',
    widget_type: 'weather',
    title: widgetRegistry.weather.name,
    position: 0,
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    options: widgetRegistry.weather.defaultOptions,
  },
  {
    id: 'default-controls',
    widget_type: 'controls',
    title: widgetRegistry.controls.name,
    position: 1,
    x: 1,
    y: 0,
    width: 1,
    height: 1,
    options: widgetRegistry.controls.defaultOptions,
  },
  {
    id: 'default-clock',
    widget_type: 'clock',
    title: widgetRegistry.clock.name,
    position: 2,
    x: 2,
    y: 0,
    width: 2,
    height: 1,
    options: widgetRegistry.clock.defaultOptions,
  },
  {
    id: 'default-sensors',
    widget_type: 'sensors',
    title: widgetRegistry.sensors.name,
    position: 3,
    x: 0,
    y: 1,
    width: 4,
    height: 1,
    options: widgetRegistry.sensors.defaultOptions,
  },
  {
    id: 'default-spot-price',
    widget_type: 'spot_price',
    title: widgetRegistry.spot_price.name,
    position: 4,
    x: 0,
    y: 2,
    width: 4,
    height: 1,
    options: widgetRegistry.spot_price.defaultOptions,
  },
  {
    id: 'default-train-schedule',
    widget_type: 'train_schedule',
    title: widgetRegistry.train_schedule.name,
    position: 5,
    x: 0,
    y: 3,
    width: 4,
    height: 1,
    options: widgetRegistry.train_schedule.defaultOptions,
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getWidgetType(widgetType: string): WidgetType {
  return widgetType in widgetRegistry ? (widgetType as WidgetType) : 'custom';
}

function toDashboardLayout(row: DashboardLayoutRow): DashboardLayout {
  return {
    id: String(row.id),
    name: row.name,
    is_default: row.is_default,
  };
}

function toDashboardLayoutRow(
  layout: Partial<DashboardLayout>,
): DashboardLayoutRow {
  return {
    id: layout.id ? Number(layout.id) : 0,
    name: layout.name ?? 'New layout',
    is_default: layout.is_default ?? false,
  };
}

function toDashboardWidget(row: DashboardWidgetRow): DashboardWidget {
  const widgetType = getWidgetType(row.widget_type);
  const config = isRecord(row.config) ? row.config : {};
  const title =
    typeof config.title === 'string'
      ? config.title
      : widgetRegistry[widgetType].name;
  const options = isRecord(config.options) ? config.options : config;

  return {
    id: String(row.id),
    layoutId: String(row.layout_id),
    unsupportedType:
      row.widget_type in widgetRegistry ? undefined : row.widget_type,
    widget_type: widgetType,
    title,
    position: row.sort_order,
    x: row.grid_x,
    y: row.grid_y,
    width: row.grid_w,
    height: row.grid_h,
    options,
    screens: isRecord(config.screens)
      ? (config.screens as DashboardWidgetScreens)
      : {},
    secret_fields: row.secret_fields,
    revision_token: row.revision_token,
  };
}

function toDashboardWidgetRow(
  layoutId: string,
  widget: Partial<DashboardWidget>,
  existingRow?: DashboardWidgetRow,
): DashboardWidgetRow {
  const widgetType =
    widget.widget_type ?? getWidgetType(existingRow?.widget_type ?? 'custom');
  const registryEntry = widgetRegistry[widgetType];
  const existingConfig = isRecord(existingRow?.config)
    ? existingRow.config
    : {};
  const existingOptions = isRecord(existingConfig.options)
    ? existingConfig.options
    : {};

  return {
    id: widget.id ? Number(widget.id) : (existingRow?.id ?? 0),
    layout_id: Number(layoutId),
    widget_type: widget.unsupportedType ?? widgetType,
    config: {
      ...existingConfig,
      title:
        widget.title ??
        (typeof existingConfig.title === 'string'
          ? existingConfig.title
          : registryEntry.name),
      options:
        widget.options ?? existingOptions ?? registryEntry.defaultOptions,
    },
    grid_x: widget.x ?? existingRow?.grid_x ?? 0,
    grid_y: widget.y ?? existingRow?.grid_y ?? 0,
    grid_w: widget.width ?? existingRow?.grid_w ?? 2,
    grid_h: widget.height ?? existingRow?.grid_h ?? 2,
    sort_order: widget.position ?? existingRow?.sort_order ?? 0,
  };
}

// Hook for managing dashboard layouts
export function useDashboardLayouts() {
  const { apiEndpoint } = useAppConfig();
  const [layouts, setLayouts] = useState<DashboardLayout[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const baseUrl = `${apiEndpoint}/api/v1/config/dashboard/layouts`;

  const fetchLayouts = useCallback(
    async (quiet = false) => {
      try {
        if (!quiet) setLoading(true);
        const response = await fetch(baseUrl);
        const result = await response.json();
        if (result.success) {
          setLayouts(
            (result.data as DashboardLayoutRow[]).map(toDashboardLayout),
          );
        } else {
          setError(result.error || 'Failed to fetch layouts');
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Unknown error');
      } finally {
        setLoading(false);
      }
    },
    [baseUrl],
  );

  useEffect(() => {
    fetchLayouts();
  }, [fetchLayouts]);

  // Pick up layouts edited on another device without a reload.
  useEffect(
    () => onConfigChange(['dashboard'], () => void fetchLayouts(true)),
    [fetchLayouts],
  );

  const createLayout = useCallback(
    async (layout: Partial<DashboardLayout>) => {
      const response = await fetch(baseUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(toDashboardLayoutRow(layout)),
      });
      const result = await response.json();
      if (result.success) {
        await fetchLayouts();
        return toDashboardLayout(result.data as DashboardLayoutRow);
      }
      throw new Error(result.error || 'Failed to create layout');
    },
    [baseUrl, fetchLayouts],
  );

  const deleteLayout = useCallback(
    async (id: string) => {
      const response = await fetch(`${baseUrl}/${id}`, { method: 'DELETE' });
      const result = await response.json();
      if (result.success) {
        await fetchLayouts();
      } else {
        throw new Error(result.error || 'Failed to delete layout');
      }
    },
    [baseUrl, fetchLayouts],
  );

  return {
    layouts,
    loading,
    error,
    refetch: fetchLayouts,
    createLayout,
    deleteLayout,
  };
}

// Hook for managing widgets in a layout
export function useDashboardWidgets(layoutId: string | null) {
  const { apiEndpoint } = useAppConfig();
  const [widgets, setWidgets] = useState<DashboardWidget[]>([]);
  const [widgetRows, setWidgetRows] = useState<DashboardWidgetRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadedLayoutIdRef = useRef<string | null>(null);

  const baseUrl = `${apiEndpoint}/api/v1/config/dashboard`;

  const fetchWidgets = useCallback(async () => {
    if (!layoutId) {
      setWidgets([]);
      setWidgetRows([]);
      setLoading(false);
      loadedLayoutIdRef.current = null;
      return;
    }

    const showLoadingState = loadedLayoutIdRef.current !== layoutId;
    try {
      if (showLoadingState) {
        setLoading(true);
      }
      const response = await fetch(`${baseUrl}/layouts/${layoutId}/widgets`);
      const result = await response.json();
      if (result.success) {
        const nextRows = result.data as DashboardWidgetRow[];
        setWidgetRows(nextRows);
        setWidgets(nextRows.map(toDashboardWidget));
        loadedLayoutIdRef.current = layoutId;
      } else {
        setError(result.error || 'Failed to fetch widgets');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unknown error');
    } finally {
      setLoading(false);
    }
  }, [baseUrl, layoutId]);

  useEffect(() => {
    fetchWidgets();
  }, [fetchWidgets]);

  useEffect(() => {
    const handleDeviceConfigChanged = () => {
      void fetchWidgets();
    };

    window.addEventListener(
      'homectl:device-config-changed',
      handleDeviceConfigChanged,
    );
    // Widgets edited on another device appear without a reload.
    const stopConfigChanges = onConfigChange(
      ['dashboard'],
      handleDeviceConfigChanged,
    );
    return () => {
      window.removeEventListener(
        'homectl:device-config-changed',
        handleDeviceConfigChanged,
      );
      stopConfigChanges();
    };
  }, [fetchWidgets]);

  const addWidget = useCallback(
    async (widget: Partial<DashboardWidget>) => {
      if (!layoutId) {
        throw new Error('A layout must be selected before adding a widget');
      }

      const response = await fetch(`${baseUrl}/widgets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(toDashboardWidgetRow(layoutId, widget)),
      });
      const result = await response.json();
      if (result.success) {
        await fetchWidgets();
        return toDashboardWidget(result.data as DashboardWidgetRow);
      }
      throw new Error(result.error || 'Failed to add widget');
    },
    [baseUrl, layoutId, fetchWidgets],
  );

  const updateWidget = useCallback(
    async (id: string, widget: Partial<DashboardWidget>) => {
      if (!layoutId) {
        throw new Error('A layout must be selected before updating a widget');
      }

      const existingRow = widgetRows.find((row) => String(row.id) === id);
      const response = await fetch(`${baseUrl}/widgets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...toDashboardWidgetRow(layoutId, { ...widget, id }, existingRow),
          expected: existingRow?.revision_token,
        }),
      });
      const result = await response.json();
      if (result.success) {
        await fetchWidgets();
        return toDashboardWidget(result.data as DashboardWidgetRow);
      }
      throw new Error(result.error || 'Failed to update widget');
    },
    [baseUrl, fetchWidgets, layoutId, widgetRows],
  );

  const removeWidget = useCallback(
    async (id: string) => {
      const response = await fetch(`${baseUrl}/widgets/${id}`, {
        method: 'DELETE',
      });
      const result = await response.json();
      if (result.success) {
        await fetchWidgets();
      } else {
        throw new Error(result.error || 'Failed to remove widget');
      }
    },
    [baseUrl, fetchWidgets],
  );

  const reorderWidgets = useCallback(
    async (widgetIds: string[]) => {
      if (!layoutId) {
        throw new Error('A layout must be selected before reordering widgets');
      }

      const nextRows = widgetIds.map((id, index) => {
        const existingRow = widgetRows.find((row) => String(row.id) === id);
        if (!existingRow) {
          throw new Error(`Failed to reorder widgets: missing widget ${id}`);
        }

        return toDashboardWidgetRow(
          layoutId,
          {
            id,
            position: index,
          },
          existingRow,
        );
      });

      await Promise.all(
        nextRows.map(async (row) => {
          const response = await fetch(`${baseUrl}/widgets`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...row,
              expected: widgetRows.find((value) => value.id === row.id)
                ?.revision_token,
            }),
          });
          const result = await response.json();
          if (!result.success) {
            throw new Error(result.error || 'Failed to reorder widgets');
          }
        }),
      );

      await fetchWidgets();
    },
    [baseUrl, fetchWidgets, layoutId, widgetRows],
  );

  return {
    widgets,
    loading,
    error,
    refetch: fetchWidgets,
    addWidget,
    updateWidget,
    removeWidget,
    reorderWidgets,
  };
}
