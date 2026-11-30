import { useAtom } from 'jotai';
import { atomWithStorage } from 'jotai/utils';

/**
 * The dashboard this browser opens instead of the default, for a display
 * that needs completely different widgets (a wall tablet, say). Saved in
 * this browser only; a `?layout=` link still wins.
 */
const dashboardDeviceLayoutAtom = atomWithStorage<string | null>(
  'homectl-dashboard-device-layout',
  null,
  undefined,
  { getOnInit: true },
);

export const useDashboardDeviceLayout = () =>
  useAtom(dashboardDeviceLayoutAtom);
