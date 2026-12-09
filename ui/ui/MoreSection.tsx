import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

/**
 * Keeps everyday controls on top: whatever is used less often sits behind one
 * labelled disclosure at the end of a panel.
 */
export function MoreSection({
  label = 'More',
  children,
}: {
  label?: string;
  children: ReactNode;
}) {
  return (
    <details className="border-t border-border pt-1">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 rounded-lg text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 transition-transform [[open]>summary>&]:rotate-90" />
        {label}
      </summary>
      <div className="space-y-4 pb-1 pt-2">{children}</div>
    </details>
  );
}
