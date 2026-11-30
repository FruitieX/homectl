export const DASHBOARD_COMPACT_BREAKPOINT_PX = 600;
export const DASHBOARD_WIDE_BREAKPOINT_PX = 1024;
export const DASHBOARD_MOBILE_COLUMNS = 4;
export const DASHBOARD_COMPACT_COLUMNS = 6;
export const DASHBOARD_WIDE_COLUMNS = 12;
export const DASHBOARD_MAX_ROWS = 8;
// The public layout unit remains the width of one logical dashboard column,
// but the rendered grid is split into quarter-unit tracks so values such as
// 1.25 and 1.5 can be laid out without changing the existing config format.
export const DASHBOARD_GRID_PRECISION = 4;
export const DASHBOARD_MIN_SIZE_UNIT = 1 / DASHBOARD_GRID_PRECISION;

export const DASHBOARD_GRID_HELP =
  'Dashboard widgets auto-layout by order and size. Width and height support quarter units (for example 1.25 or 1.5). Phones use 4 columns (below 600px), tablets 6 and desktops 12 (from 1024px). Sizes and order are set on the tablet; phone and desktop follow automatically, and each can be adjusted on its own in the dashboard editor. Widgets progressively hide secondary details when their own container becomes too small.';

function normalizeDashboardUnit(value: number, fallback: number) {
  const safeValue = Number.isFinite(value) ? value : fallback;
  return (
    Math.round(safeValue * DASHBOARD_GRID_PRECISION) / DASHBOARD_GRID_PRECISION
  );
}

export function clampDashboardWidgetWidth(
  width: number,
  columns = DASHBOARD_WIDE_COLUMNS,
) {
  return Math.min(
    columns,
    Math.max(
      DASHBOARD_MIN_SIZE_UNIT,
      normalizeDashboardUnit(width, DASHBOARD_MIN_SIZE_UNIT),
    ),
  );
}

export function clampDashboardWidgetHeight(height: number) {
  return Math.min(
    DASHBOARD_MAX_ROWS,
    Math.max(
      DASHBOARD_MIN_SIZE_UNIT,
      normalizeDashboardUnit(height, DASHBOARD_MIN_SIZE_UNIT),
    ),
  );
}

export function getDashboardWidgetMinimumWidth(widgetType: string) {
  switch (widgetType) {
    case 'home_overview':
    case 'rooms':
    case 'scenes':
    case 'spot_price':
    case 'train_schedule':
      return 4;
    case 'sensors':
    case 'indoor_climate':
    case 'timers':
      return 3;
    case 'device_timers':
    case 'clock':
    case 'weather':
    case 'controls':
    case 'text':
    case 'link':
    case 'image':
    case 'iframe':
    case 'custom':
      return 2;
    default:
      return 1;
  }
}

export function getDashboardWidgetSpanClass(
  width: number,
  widgetType?: string,
) {
  const minimumWidth = widgetType
    ? getDashboardWidgetMinimumWidth(widgetType)
    : 1;
  // Kept for older consumers that still use the integer Tailwind span
  // classes. The dashboard itself uses getDashboardWidgetGridStyle below so
  // fractional widths are preserved.
  const normalizedWidth = Math.round(
    clampDashboardWidgetWidth(Math.max(width, minimumWidth)),
  );
  switch (normalizedWidth) {
    case 1:
      return 'col-span-4 min-[37.5rem]:col-span-1 lg:col-span-1';
    case 2:
      return 'col-span-4 min-[37.5rem]:col-span-2 lg:col-span-2';
    case 3:
      return 'col-span-4 min-[37.5rem]:col-span-3 lg:col-span-3';
    case 4:
      return 'col-span-4 min-[37.5rem]:col-span-4 lg:col-span-4';
    case 5:
      return 'col-span-4 min-[37.5rem]:col-span-5 lg:col-span-5';
    case 6:
      return 'col-span-4 min-[37.5rem]:col-span-6 lg:col-span-6';
    case 7:
      return 'col-span-4 min-[37.5rem]:col-span-6 lg:col-span-7';
    default:
      return 'col-span-4 min-[37.5rem]:col-span-6 lg:col-span-8';
  }
}

export function getDashboardWidgetGridSpan(unit: number) {
  return Math.max(
    1,
    Math.round(
      normalizeDashboardUnit(unit, DASHBOARD_MIN_SIZE_UNIT) *
        DASHBOARD_GRID_PRECISION,
    ),
  );
}

export function getDashboardWidgetGridStyle(width: number, height: number) {
  const widthSpan = getDashboardWidgetGridSpan(width);
  return {
    gridColumn: `span ${widthSpan} / span ${widthSpan}`,
    gridRow: `span ${getDashboardWidgetGridSpan(height)} / span ${getDashboardWidgetGridSpan(height)}`,
  };
}

export function getDashboardWidgetRowSpanStyle(height: number) {
  return {
    gridRow: `span ${getDashboardWidgetGridSpan(height)} / span ${getDashboardWidgetGridSpan(height)}`,
  };
}

export type DashboardScreen = 'phone' | 'tablet' | 'desktop';

export const DASHBOARD_SCREENS: DashboardScreen[] = [
  'phone',
  'tablet',
  'desktop',
];

export const DASHBOARD_SCREEN_COLUMNS: Record<DashboardScreen, number> = {
  phone: DASHBOARD_MOBILE_COLUMNS,
  tablet: DASHBOARD_COMPACT_COLUMNS,
  desktop: DASHBOARD_WIDE_COLUMNS,
};

export function getDashboardScreenForWidth(width: number): DashboardScreen {
  if (width < DASHBOARD_COMPACT_BREAKPOINT_PX) return 'phone';
  if (width < DASHBOARD_WIDE_BREAKPOINT_PX) return 'tablet';
  return 'desktop';
}

/**
 * A widget's arrangement on one screen size, overriding the automatic one.
 * The tablet arrangement is the widget's own width, height and order; phone
 * and desktop derive from it unless adjusted.
 */
export interface DashboardScreenPlacement {
  w?: number;
  h?: number;
  order?: number;
  hidden?: boolean;
}

export type DashboardWidgetScreens = Partial<
  Record<DashboardScreen, DashboardScreenPlacement>
>;

interface PlaceableWidget {
  widget_type?: string;
  width: number;
  height: number;
  position: number;
  screens?: DashboardWidgetScreens;
}

export interface ResolvedDashboardPlacement {
  width: number;
  height: number;
  order: number;
  hidden: boolean;
  /** Size or order differs from the automatic arrangement on this screen. */
  adjusted: boolean;
}

function automaticWidth(widget: PlaceableWidget, screen: DashboardScreen) {
  const columns = DASHBOARD_SCREEN_COLUMNS[screen];
  if (screen === 'phone') {
    // Two small widgets share a row; anything wider takes the whole row.
    const minimum = widget.widget_type
      ? getDashboardWidgetMinimumWidth(widget.widget_type)
      : 1;
    return Math.max(widget.width, minimum) <= columns / 2
      ? columns / 2
      : columns;
  }
  // Desktop keeps each widget's size in columns, so twice as many fit side
  // by side and the dense grid fills the gaps.
  return clampDashboardWidgetWidth(widget.width, columns);
}

export function resolveDashboardPlacement(
  widget: PlaceableWidget,
  screen: DashboardScreen,
): ResolvedDashboardPlacement {
  const override = widget.screens?.[screen] ?? {};
  const columns = DASHBOARD_SCREEN_COLUMNS[screen];
  return {
    width: clampDashboardWidgetWidth(
      override.w ?? automaticWidth(widget, screen),
      columns,
    ),
    height: clampDashboardWidgetHeight(override.h ?? widget.height),
    order: override.order ?? widget.position,
    hidden: override.hidden === true,
    adjusted:
      override.w !== undefined ||
      override.h !== undefined ||
      override.order !== undefined,
  };
}

/** Whether any widget has its own arrangement on this screen. */
export function hasDashboardScreenAdjustments(
  widgets: PlaceableWidget[],
  screen: DashboardScreen,
) {
  return widgets.some((widget) => {
    const override = widget.screens?.[screen];
    return override !== undefined && Object.keys(override).length > 0;
  });
}

/** Removes empty placements so an untouched screen stores nothing. */
export function compactDashboardScreens(
  screens: DashboardWidgetScreens,
): DashboardWidgetScreens {
  return Object.fromEntries(
    Object.entries(screens).flatMap(([screen, placement]) => {
      const kept = Object.fromEntries(
        Object.entries(placement ?? {}).filter(
          ([key, value]) =>
            value !== undefined && !(key === 'hidden' && value === false),
        ),
      );
      return Object.keys(kept).length ? [[screen, kept]] : [];
    }),
  );
}

/**
 * Per-screen grid placement as CSS custom properties; the dashboard grid's
 * media queries pick the set for the current screen, so the right layout
 * renders on first paint without measuring the viewport.
 */
export function getDashboardWidgetScreenStyle(widget: PlaceableWidget) {
  const style: Record<string, string> = {};
  for (const screen of DASHBOARD_SCREENS) {
    const placement = resolveDashboardPlacement(widget, screen);
    style[`--dw-span-${screen}`] = String(
      getDashboardWidgetGridSpan(placement.width),
    );
    style[`--dw-rows-${screen}`] = String(
      getDashboardWidgetGridSpan(placement.height),
    );
    style[`--dw-order-${screen}`] = String(placement.order);
    style[`--dw-display-${screen}`] = placement.hidden ? 'none' : 'block';
  }
  return style;
}
