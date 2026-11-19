// Copied from openldr_ce apps/studio/src/components/ui/interruption-badge.tsx (design
// 2026-11-18-interrupted-jobs), for demo.4 item 9. cdr-source: the page's own strings and time
// format, and a test id.
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { formatTime, t } from '../../i18n';

/** One cut of a long job, as CE hands it with the run. */
export interface JobInterruption {
  id: string;
  at: string;
  cause: string;
  resumedAt: string | null;
  /** `self`: the job carried on by itself. `person`: someone chose Continue. Null: it waits. */
  resumedBy: 'self' | 'person' | null;
}

/** Says a job was interrupted, and how each time it came back. Nothing for a job never cut. The
 *  tooltip lists every cut, oldest first. */
export function InterruptionBadge({ interruptions, testId }: { interruptions: JobInterruption[] | undefined; testId?: string }) {
  if (!interruptions || interruptions.length === 0) return null;
  const when = (iso: string | null) => (iso ? formatTime(iso) : '');
  const line = (r: JobInterruption) => {
    const at = when(r.at);
    if (r.resumedBy === 'self') return t('interruptions.carriedOn', { at, back: when(r.resumedAt) });
    if (r.resumedBy === 'person') return t('interruptions.continued', { at, back: when(r.resumedAt) });
    return t('interruptions.waiting', { at });
  };
  const waiting = interruptions.some((r) => r.resumedBy === null);
  return (
    <TooltipProvider>
      <Tooltip>
        {/* A span takes the trigger's ref and keyboard focus, so the list opens from the keyboard too. */}
        <TooltipTrigger asChild>
          <span tabIndex={0} className="inline-flex rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Badge variant="outline" data-testid={testId} className={waiting ? 'border-destructive/40 text-destructive' : 'text-muted-foreground'}>
              {interruptions.length === 1 ? t('interruptions.badgeOnce') : t('interruptions.badgeMany', { count: interruptions.length })}
            </Badge>
          </span>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs">
          <ul className="m-0 list-none space-y-1 p-0 text-xs">{interruptions.map((r) => <li key={r.id}>{line(r)}</li>)}</ul>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** The cuts CE attached to a run, if any. Older CE sends none. */
export const cutsOf = (run: unknown): JobInterruption[] | undefined =>
  (run as { interruptions?: JobInterruption[] } | null)?.interruptions;
