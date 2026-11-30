import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { entityDraftStore } from '@/lib/entityDraft';
import {
  RUNNING_BUILD_ID,
  isNewerBuild,
  mayReloadForUpdate,
  onConfigChange,
} from '@/lib/liveUpdates';
import { useConnectionStatus } from './websocket';

const VERSION_CHECK_INTERVAL_MS = 5 * 60_000;
const RELOAD_ATTEMPT_INTERVAL_MS = 15_000;

/** Refetch configuration queries whenever the server reports a change. */
function useConfigRefetch() {
  const queryClient = useQueryClient();
  useEffect(
    () =>
      onConfigChange(null, () => {
        // Only queries that are on screen refetch; the rest go stale.
        void queryClient.invalidateQueries({ queryKey: ['config'] });
        void queryClient.invalidateQueries({
          queryKey: ['config-diagnostics'],
        });
        void queryClient.invalidateQueries({ queryKey: ['sensor-catalog'] });
      }),
    [queryClient],
  );
}

/**
 * Notice a deploy: compare /version.json with the running build on an
 * interval, when the page becomes visible and after the websocket reconnects
 * (a deploy restarts the server). Returns the id of a waiting build.
 */
function useNewBuild() {
  const [available, setAvailable] = useState<string | null>(null);
  const connectionStatus = useConnectionStatus();
  const previousStatus = useRef(connectionStatus);

  const check = useCallback(async () => {
    if (!RUNNING_BUILD_ID) return;
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}version.json`, {
        cache: 'no-store',
      });
      if (!response.ok) return;
      const published: unknown = await response.json();
      if (isNewerBuild(RUNNING_BUILD_ID, published))
        setAvailable((published as { buildId: string }).buildId);
    } catch {
      // Offline or not a build (the dev server has no version file).
    }
  }, []);

  useEffect(() => {
    void check();
    const interval = setInterval(() => void check(), VERSION_CHECK_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [check]);

  useEffect(() => {
    const reconnected =
      connectionStatus === 'connected' &&
      previousStatus.current !== 'connected' &&
      previousStatus.current !== 'connecting';
    previousStatus.current = connectionStatus;
    if (reconnected) void check();
  }, [check, connectionStatus]);

  return available;
}

const RELOADED_FOR_KEY = 'homectl-update-reloaded-for';

function reloadedFor(): string | null {
  try {
    return sessionStorage.getItem(RELOADED_FOR_KEY);
  } catch {
    return null;
  }
}

function rememberReloadFor(buildId: string) {
  try {
    sessionStorage.setItem(RELOADED_FOR_KEY, buildId);
  } catch {
    // Without storage a stuck update could reload repeatedly; that is still
    // better than never loading it.
  }
}

/**
 * Load a waiting build as soon as nobody is using the page. Only one
 * automatic reload per build: if it still is not served afterwards (a cache
 * in between), the banner's button remains.
 */
function useReloadWhenIdle(buildId: string | null) {
  const lastInteraction = useRef(Date.now());

  useEffect(() => {
    const touched = () => {
      lastInteraction.current = Date.now();
    };
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
    for (const event of events)
      window.addEventListener(event, touched, { passive: true });
    return () => {
      for (const event of events) window.removeEventListener(event, touched);
    };
  }, []);

  useEffect(() => {
    if (!buildId || reloadedFor() === buildId) return;
    const attempt = () => {
      const reload = mayReloadForUpdate({
        hasDraft: entityDraftStore
          .list()
          .some((draft) => draft.dirty || draft.saving),
        dialogOpen: Boolean(
          document.querySelector(
            '[role="dialog"], [role="alertdialog"], [role="menu"]',
          ),
        ),
        domFullscreen: Boolean(document.fullscreenElement),
        idleMs: Date.now() - lastInteraction.current,
      });
      if (!reload) return;
      rememberReloadFor(buildId);
      window.location.reload();
    };
    attempt();
    const interval = setInterval(attempt, RELOAD_ATTEMPT_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [buildId]);
}

/**
 * Keep an open page current: refetch configuration when it changes and load
 * new builds after a deploy. Returns whether a new build is waiting.
 */
export function useLiveUpdates() {
  useConfigRefetch();
  const waitingBuild = useNewBuild();
  useReloadWhenIdle(waitingBuild);
  return waitingBuild !== null;
}
