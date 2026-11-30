import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compactDashboardScreens,
  getDashboardScreenForWidth,
  getDashboardWidgetScreenStyle,
  hasDashboardScreenAdjustments,
  resolveDashboardPlacement,
} from './dashboard-layout.ts';

const widget = (
  widget_type: string,
  width: number,
  height: number,
  position: number,
  screens = {},
) => ({ widget_type, width, height, position, screens });

test('screen sizes follow the dashboard breakpoints', () => {
  assert.equal(getDashboardScreenForWidth(390), 'phone');
  assert.equal(getDashboardScreenForWidth(800), 'tablet');
  assert.equal(getDashboardScreenForWidth(1920), 'desktop');
});

test('the tablet shows the arrangement as authored', () => {
  const placement = resolveDashboardPlacement(
    widget('weather', 3, 2, 4),
    'tablet',
  );
  assert.deepEqual(placement, {
    width: 3,
    height: 2,
    order: 4,
    hidden: false,
    adjusted: false,
  });
  // Older desktop-wide widths still fit the tablet.
  assert.equal(
    resolveDashboardPlacement(widget('text', 8, 1, 0), 'tablet').width,
    6,
  );
});

test('desktop keeps widget sizes in columns so more fit side by side', () => {
  assert.equal(
    resolveDashboardPlacement(widget('weather', 3, 2, 0), 'desktop').width,
    3,
  );
  assert.equal(
    resolveDashboardPlacement(widget('spot_price', 6, 2, 0), 'desktop').width,
    6,
  );
});

test('phones put small widgets in pairs and give the rest a full row', () => {
  assert.equal(
    resolveDashboardPlacement(widget('clock', 2, 1, 0), 'phone').width,
    2,
  );
  assert.equal(
    resolveDashboardPlacement(widget('device_timers', 3, 1, 0), 'phone').width,
    4,
  );
  // A widget that needs more room than half a phone gets a full row.
  assert.equal(
    resolveDashboardPlacement(widget('sensors', 1, 1, 0), 'phone').width,
    4,
  );
});

test('adjustments replace the automatic arrangement on their screen only', () => {
  const adjusted = widget('clock', 3, 2, 1, {
    desktop: { w: 4, h: 1, order: 0 },
    phone: { hidden: true },
  });
  assert.deepEqual(resolveDashboardPlacement(adjusted, 'desktop'), {
    width: 4,
    height: 1,
    order: 0,
    hidden: false,
    adjusted: true,
  });
  const phone = resolveDashboardPlacement(adjusted, 'phone');
  assert.equal(phone.hidden, true);
  assert.equal(phone.adjusted, false);
  assert.equal(resolveDashboardPlacement(adjusted, 'tablet').width, 3);
  assert.ok(hasDashboardScreenAdjustments([adjusted], 'phone'));
  assert.ok(!hasDashboardScreenAdjustments([adjusted], 'tablet'));
});

test('screen styles carry quarter-unit spans, order and visibility per screen', () => {
  const style = getDashboardWidgetScreenStyle(
    widget('clock', 1.5, 2, 3, { phone: { hidden: true } }),
  );
  assert.equal(style['--dw-span-tablet'], '6');
  assert.equal(style['--dw-rows-desktop'], '8');
  assert.equal(style['--dw-order-desktop'], '3');
  assert.equal(style['--dw-display-phone'], 'none');
  assert.equal(style['--dw-display-tablet'], 'block');
});

test('empty adjustments are dropped', () => {
  assert.deepEqual(
    compactDashboardScreens({
      phone: { hidden: false },
      desktop: { w: 4, h: undefined },
    }),
    { desktop: { w: 4 } },
  );
});
