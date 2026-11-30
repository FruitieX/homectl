/**
 * Keeping open clients current without a manual reload: configuration
 * sections carry revisions over the websocket, and each build publishes its id
 * in /version.json.
 */

export type ConfigRevisions = Record<string, number>;

/** Window event fired with `{ sections }` when configuration changed. */
export const CONFIG_CHANGED_EVENT = 'homectl:config-changed';

export interface ConfigChangedDetail {
  sections: string[];
}

/**
 * Sections whose revision differs from the last seen one. The first full
 * state only records revisions: the page has just loaded them.
 */
export function changedConfigSections(
  previous: ConfigRevisions | null,
  next: ConfigRevisions | null | undefined,
): string[] {
  if (!previous || !next) return [];
  return Object.keys(next).filter(
    (section) => previous[section] !== next[section],
  );
}

export function announceConfigChange(sections: string[]) {
  if (sections.length === 0) return;
  window.dispatchEvent(
    new CustomEvent<ConfigChangedDetail>(CONFIG_CHANGED_EVENT, {
      detail: { sections },
    }),
  );
}

/** Subscribe to configuration changes; returns the unsubscribe function. */
export function onConfigChange(
  sections: string[] | null,
  listener: (changed: string[]) => void,
): () => void {
  const handle = (event: Event) => {
    const changed =
      (event as CustomEvent<ConfigChangedDetail>).detail?.sections ?? [];
    if (!sections || changed.some((section) => sections.includes(section)))
      listener(changed);
  };
  window.addEventListener(CONFIG_CHANGED_EVENT, handle);
  return () => window.removeEventListener(CONFIG_CHANGED_EVENT, handle);
}

/** Build id of the running bundle. Only builds publish /version.json. */
export const RUNNING_BUILD_ID: string = import.meta.env?.VITE_BUILD_ID ?? '';

/** Whether /version.json names a different build than the one running. */
export function isNewerBuild(running: string, published: unknown): boolean {
  if (!running || !published || typeof published !== 'object') return false;
  const buildId = (published as { buildId?: unknown }).buildId;
  return typeof buildId === 'string' && buildId !== '' && buildId !== running;
}

export interface UpdateReloadConditions {
  /** Unsaved or saving editor drafts. */
  hasDraft: boolean;
  /** An open dialog, sheet or menu. */
  dialogOpen: boolean;
  /** DOM fullscreen, which a reload drops until the next tap. */
  domFullscreen: boolean;
  /** Milliseconds since the last touch, click or key press. */
  idleMs: number;
}

/** Reload once nobody is using the page; a kiosk window may reload freely. */
export const UPDATE_IDLE_MS = 60_000;

export function mayReloadForUpdate(
  conditions: UpdateReloadConditions,
): boolean {
  return (
    !conditions.hasDraft &&
    !conditions.dialogOpen &&
    !conditions.domFullscreen &&
    conditions.idleMs >= UPDATE_IDLE_MS
  );
}
