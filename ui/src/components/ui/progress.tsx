// A thin bar for how far a job has got. The plugin page has no Radix progress package, so this is
// built in the same `cn` pattern as the other parts here, with the ARIA a progress bar needs.
import * as React from 'react';
import { cn } from '@/lib/cn';

export interface ProgressProps extends React.HTMLAttributes<HTMLDivElement> {
  /** 0 to 100. */
  value: number;
}

export function Progress({ value, className, ...props }: ProgressProps) {
  const shown = Math.max(0, Math.min(100, value));
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.floor(shown)}
      className={cn('h-1.5 w-full overflow-hidden rounded-full bg-muted', className)}
      {...props}
    >
      <div className="h-full bg-primary transition-[width]" style={{ width: `${shown}%` }} />
    </div>
  );
}
