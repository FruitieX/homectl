import type { Device } from '@/bindings/Device';

/**
 * A robot vacuum as the vacuums widget shows it. On/off is the device's own
 * power state; the rest comes from its last MQTT message (`device.raw`, see
 * docs/robot-vacuums.md) and is optional.
 */
export type Vacuum = {
  key: string;
  name: string;
  /** Has an unfinished job, also while paused or washing its mop halfway. */
  running: boolean;
  /** The robot has not confirmed the last request yet. */
  pending: boolean;
  reachable: boolean;
  status: string;
  routine?: string;
  battery?: number;
  /** Rough percentage of the whole run, 0 to 100. */
  progress?: number;
  /** When the run should be done, in Unix milliseconds. */
  finishAt?: number;
  /** What needs someone's attention at the robot or its dock. */
  problem?: string;
  /** Why the last request failed. */
  message?: string;
};

function text(value: unknown) {
  return typeof value === 'string' && value ? value : undefined;
}

export function readVacuum(key: string, device: Device | undefined): Vacuum {
  const raw =
    device?.raw && typeof device.raw === 'object' && !Array.isArray(device.raw)
      ? (device.raw as Record<string, unknown>)
      : {};
  const controllable =
    device && 'Controllable' in device.data ? device.data.Controllable : null;
  const running = !!controllable?.state.power;
  const reachable = !!controllable && raw.reachable !== false;
  // Right after a tap the requested state is known before the robot's answer.
  const waiting = typeof raw.power === 'boolean' && raw.power !== running;
  const number = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  const progress =
    reachable && running && !waiting ? number(raw.progress) : undefined;
  return {
    key,
    name: device?.name ?? key,
    running,
    pending: reachable && (raw.pending === true || waiting),
    reachable,
    status: !reachable
      ? 'Not reachable'
      : waiting
        ? running
          ? 'Starting…'
          : 'Stopping…'
        : (text(raw.status) ?? (running ? 'Cleaning' : 'Off')),
    routine: text(raw.routine),
    battery: number(raw.battery),
    progress:
      progress === undefined
        ? undefined
        : Math.round(Math.min(100, Math.max(0, progress))),
    finishAt:
      reachable && running && !waiting ? number(raw.finish_at) : undefined,
    problem: text(raw.problem),
    message: text(raw.message),
  };
}

/** "done about 15:10", or nothing without an estimate that is still ahead. */
export function finishText(
  { finishAt }: Vacuum,
  nowMs: number,
): string | undefined {
  if (finishAt === undefined || finishAt <= nowMs) return undefined;
  const at = new Date(finishAt).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `done about ${at}`;
}

/** One line for the tile: what is going on, or that nothing is. */
export function summarizeVacuums(vacuums: Vacuum[], nowMs: number): string {
  const busy = vacuums.filter((v) => v.running || v.pending);
  if (busy.length)
    return busy
      .map((v) =>
        [`${v.name}: ${v.status}`, finishText(v, nowMs)]
          .filter(Boolean)
          .join(', '),
      )
      .join(' · ');
  const away = vacuums.filter((v) => !v.reachable);
  if (away.length === vacuums.length) return 'Not reachable';
  if (away.length) return `${away.map((v) => v.name).join(', ')} not reachable`;
  const statuses = [...new Set(vacuums.map((v) => v.status))];
  return statuses.length === 1
    ? statuses[0]
    : vacuums.map((v) => `${v.name}: ${v.status}`).join(' · ');
}
