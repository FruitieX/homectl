import { cn } from '@/lib/cn';

/** A slim bar for a rough percentage, e.g. along the bottom edge of a card. */
export function ProgressBar({
  label,
  progress,
  className,
}: {
  /** What is in progress, for screen readers. */
  label: string;
  /** 0 to 100. */
  progress: number;
  className?: string;
}) {
  return (
    <span
      role="progressbar"
      aria-label={`${label}: about ${progress}% done`}
      aria-valuenow={progress}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cn('block h-1.5 overflow-hidden bg-primary/20', className)}
    >
      <span
        className="block h-full bg-primary transition-[width] duration-700"
        style={{ width: `${progress}%` }}
      />
    </span>
  );
}
