import { useState } from 'react';
import { useTimeout } from 'usehooks-ts';
import {
  LoaderCircle,
  Play,
  RobotVacuum,
  Square,
  TriangleAlert,
} from 'lucide-react';
import {
  type DashboardWidget,
  getDashboardWidgetOptionStringArray,
} from '@/hooks/useDashboard';
import useIdle from '@/hooks/useIdle';
import { useLiveDeviceControls } from '@/hooks/useLiveDeviceControls';
import { useDevicesState } from '@/hooks/websocket';
import { cn } from '@/lib/cn';
import {
  finishText,
  readVacuum,
  summarizeVacuums,
  type Vacuum,
} from '@/lib/vacuum';
import { Button } from '@/ui/primitives/button';
import { ResponsiveOverlay } from '@/ui/primitives/responsive-overlay';
import { ProgressBar } from '@/ui/ProgressBar';
import { DashboardCard } from './WidgetChrome';

/** Robot vacuums on one tile; a tap opens a dialog to start or stop each. */
export function VacuumsCard({ widget }: { widget: DashboardWidget }) {
  const keys = getDashboardWidgetOptionStringArray(widget, 'deviceKeys');
  const devices = useDevicesState();
  const control = useLiveDeviceControls();
  const [open, setOpen] = useState(false);
  const isIdle = useIdle();
  useTimeout(() => setOpen(false), open && isIdle ? 10 * 1000 : null);
  const vacuums = keys.map((key) => readVacuum(key, devices?.[key]));
  const title = widget.title || 'Robot vacuums';

  if (!keys.length)
    return (
      <DashboardCard className="p-4 text-sm text-muted-foreground">
        Choose the robot vacuums in widget settings.
      </DashboardCard>
    );

  const running = vacuums.some((v) => v.running);
  const pending = vacuums.some((v) => v.pending);
  const problem = vacuums.find((v) => v.problem || v.message);
  const inProgress = vacuums.filter((v) => v.progress !== undefined);
  const summary = devices ? summarizeVacuums(vacuums, Date.now()) : 'Loading…';

  return (
    <DashboardCard>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-label={`${title}: ${summary}. Open to start or stop.`}
        className={cn(
          'relative flex h-full min-h-0 w-full select-none items-center gap-3 p-4 text-left transition-colors',
          running ? 'bg-primary/15' : 'hover:bg-muted/50',
        )}
      >
        <span
          className={cn(
            'flex size-12 shrink-0 items-center justify-center rounded-full',
            running ? 'bg-primary text-primary-foreground' : 'bg-muted',
          )}
        >
          {pending ? (
            <LoaderCircle className="size-6 animate-spin" />
          ) : (
            <RobotVacuum className="size-6" />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{title}</span>
          <span className="block truncate text-sm">{summary}</span>
          {problem && (
            <span className="block truncate text-xs font-medium text-warning">
              {problem.name}: {problem.message ?? problem.problem}
            </span>
          )}
        </span>
        {/* Along the card's bottom edge, side by side when several run. */}
        {inProgress.length > 0 && (
          <span className="absolute inset-x-0 bottom-0 flex gap-1">
            {inProgress.map((v) => (
              <ProgressBar
                key={v.key}
                label={v.name}
                progress={v.progress ?? 0}
                className="flex-1"
              />
            ))}
          </span>
        )}
      </button>
      <ResponsiveOverlay
        open={open}
        onOpenChange={setOpen}
        title={title}
        description="Start a robot's cleaning routine, or stop it and send it back to its dock."
        className="max-w-lg"
      >
        <ul className="space-y-3 px-5 pb-5 md:px-0 md:pb-0">
          {vacuums.map((vacuum) => (
            <VacuumRow
              key={vacuum.key}
              vacuum={vacuum}
              onToggle={async () => {
                const device = devices?.[vacuum.key];
                if (device) await control(device, !vacuum.running);
              }}
            />
          ))}
        </ul>
      </ResponsiveOverlay>
    </DashboardCard>
  );
}

function VacuumRow({
  vacuum: v,
  onToggle,
}: {
  vacuum: Vacuum;
  onToggle: () => Promise<void>;
}) {
  const [sending, setSending] = useState(false);
  const details = [
    v.battery !== undefined && `Battery ${v.battery}%`,
    v.routine,
  ].filter(Boolean);
  const notice = v.message ?? v.problem;
  const finish = finishText(v, Date.now());
  return (
    <li className="flex items-center gap-3 rounded-lg border border-border p-3">
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{v.name}</div>
        <div className="text-sm" role="status">
          {v.status}
          {finish && `, ${finish}`}
        </div>
        {v.progress !== undefined && (
          <div className="my-1.5 flex items-center gap-2">
            <ProgressBar
              label={v.name}
              progress={v.progress}
              className="flex-1 rounded-full"
            />
            <span className="text-xs tabular-nums text-muted-foreground">
              ~{v.progress}%
            </span>
          </div>
        )}
        {details.length > 0 && (
          <div className="truncate text-xs text-muted-foreground">
            {details.join(' · ')}
          </div>
        )}
        {notice && (
          <div className="mt-1 flex items-start gap-1 text-xs font-medium text-warning">
            <TriangleAlert className="mt-px size-3.5 shrink-0" />
            {notice}
          </div>
        )}
      </div>
      {/* Stop stays available while starting: it replaces the request. */}
      <Button
        size="lg"
        variant={v.running ? 'outline' : 'default'}
        disabled={!v.reachable || sending || (v.pending && !v.running)}
        aria-label={`${v.running ? 'Stop' : 'Start'} ${v.name}`}
        onClick={async () => {
          setSending(true);
          try {
            await onToggle();
          } finally {
            setSending(false);
          }
        }}
      >
        {v.running ? <Square /> : <Play />}
        {v.running ? 'Stop' : 'Start'}
      </Button>
    </li>
  );
}
