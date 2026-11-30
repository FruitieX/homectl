import { useMemo } from 'react';
import { useAppConfig } from '@/hooks/appConfig';
import { readApiResponse } from '@/hooks/useConfig';
import { useEntityDraft } from '@/hooks/useEntityDraft';
import { useRecordConfigWrite } from '@/hooks/configWriteStatus';
import type { DashboardWidget } from '@/hooks/useDashboard';
import {
  compactDashboardScreens,
  type DashboardScreen,
  type DashboardScreenPlacement,
  type DashboardWidgetScreens,
} from '@/lib/dashboard-layout';

export type Arrangement = {
  layout_id: number;
  placements: Record<
    string,
    {
      grid_x: number;
      grid_y: number;
      grid_w: number;
      grid_h: number;
      sort_order: number;
      /** Phone/tablet/desktop adjustments; the tablet's size and order are
       * the grid fields above. */
      screens: DashboardWidgetScreens;
      revision_token: string;
    }
  >;
  removed_ids: number[];
};
export function useDashboardArrangement(
  layoutId: string | undefined,
  widgets: DashboardWidget[],
  loaded: boolean,
  refetch: () => Promise<void>,
) {
  const { apiEndpoint } = useAppConfig(),
    recordWrite = useRecordConfigWrite();
  const item = useMemo<Arrangement | undefined>(
    () =>
      loaded && layoutId
        ? {
            layout_id: Number(layoutId),
            removed_ids: [],
            placements: Object.fromEntries(
              widgets.map((row) => [
                row.id,
                {
                  grid_x: row.x,
                  grid_y: row.y,
                  grid_w: row.width,
                  grid_h: row.height,
                  sort_order: row.position,
                  screens: row.screens ?? {},
                  revision_token: row.revision_token ?? '',
                },
              ]),
            ),
          }
        : undefined,
    [layoutId, loaded, widgets],
  );
  const draft = useEntityDraft({
    key: `${apiEndpoint}/dashboard-arrangement/${layoutId}`,
    item,
    label: 'Dashboard arrangement',
    href: `/?edit=1&layout=${layoutId}`,
    save: async (value, expected) => {
      const result = await readApiResponse<Arrangement>(
        await fetch(
          `${apiEndpoint}/api/v1/config/dashboard/layouts/${layoutId}/arrangement`,
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ value, expected }),
            signal: AbortSignal.timeout(20000),
          },
        ),
        'Could not save the dashboard arrangement',
      );
      recordWrite('Dashboard arrangement', result.write);
      await refetch();
      return result.data;
    },
  });
  const arranged = useMemo(
    () =>
      widgets
        .filter((row) => !draft.value?.removed_ids.includes(Number(row.id)))
        .map((row) => {
          const placement = draft.value?.placements[row.id];
          return placement
            ? {
                ...row,
                x: placement.grid_x,
                y: placement.grid_y,
                width: placement.grid_w,
                height: placement.grid_h,
                position: placement.sort_order,
                screens: placement.screens,
              }
            : row;
        })
        .sort((a, b) => a.position - b.position),
    [widgets, draft.value],
  );
  const adjust = (
    id: string,
    screen: DashboardScreen,
    patch: DashboardScreenPlacement,
  ) =>
    draft.change((current) => {
      const placement = current.placements[id];
      return {
        ...current,
        placements: {
          ...current.placements,
          [id]: {
            ...placement,
            screens: compactDashboardScreens({
              ...placement.screens,
              [screen]: { ...placement.screens?.[screen], ...patch },
            }),
          },
        },
      };
    });
  return {
    draft,
    widgets: arranged,
    /** Resizes on one screen: the tablet size is the widget's own size. */
    resize: async (
      id: string,
      patch: Partial<DashboardWidget>,
      screen: DashboardScreen = 'tablet',
    ) => {
      const row = arranged.find((row) => row.id === id);
      if (!row) throw Error('Widget is unavailable.');
      if (screen === 'tablet')
        draft.change((current) => ({
          ...current,
          placements: {
            ...current.placements,
            [id]: {
              ...current.placements[id],
              grid_w: patch.width ?? row.width,
              grid_h: patch.height ?? row.height,
            },
          },
        }));
      else adjust(id, screen, { w: patch.width, h: patch.height });
      return { ...row, ...patch };
    },
    /** Orders the visible widgets of one screen. */
    reorder: async (ids: string[], screen: DashboardScreen = 'tablet') => {
      if (screen !== 'tablet') {
        draft.change((current) => ({
          ...current,
          placements: Object.fromEntries(
            Object.entries(current.placements).map(([id, placement]) => [
              id,
              ids.includes(id)
                ? {
                    ...placement,
                    screens: compactDashboardScreens({
                      ...placement.screens,
                      [screen]: {
                        ...placement.screens?.[screen],
                        order: ids.indexOf(id),
                      },
                    }),
                  }
                : placement,
            ]),
          ),
        }));
        return;
      }
      draft.change((current) => ({
        ...current,
        placements: Object.fromEntries(
          Object.entries(current.placements).map(([id, placement]) => [
            id,
            ids.includes(id)
              ? { ...placement, sort_order: ids.indexOf(id) }
              : placement,
          ]),
        ),
      }));
    },
    setHidden: (id: string, screen: DashboardScreen, hidden: boolean) =>
      adjust(id, screen, { hidden }),
    /** Back to the automatic arrangement on one screen. */
    resetScreen: (screen: DashboardScreen) =>
      draft.change((current) => ({
        ...current,
        placements: Object.fromEntries(
          Object.entries(current.placements).map(([id, placement]) => {
            const screens = { ...placement.screens };
            delete screens[screen];
            return [id, { ...placement, screens }];
          }),
        ),
      })),
    remove: (id: string) =>
      draft.change((current) => ({
        ...current,
        removed_ids: [...new Set([...current.removed_ids, Number(id)])],
      })),
  };
}
