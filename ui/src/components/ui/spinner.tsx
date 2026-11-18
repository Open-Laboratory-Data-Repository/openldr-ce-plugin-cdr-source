// Copied from openldr_ce apps/studio/src/components/ui/spinner.tsx at CE commit 2816ed87. Copied as it is: the page resolves @/ to ui/src, as the studio does.
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/cn';

/** A spinning loader glyph. Wraps lucide's Loader2 (the app's de-facto spinner) with an
 *  accessible role so screen readers announce the busy state. */
export function Spinner({ className }: { className?: string }) {
  return <Loader2 role="status" aria-label="Loading" className={cn('h-4 w-4 animate-spin text-muted-foreground', className)} />;
}

/** Spinner + optional label, centered. The loading counterpart to StripedEmpty, with the same
 *  layout and no stripes: stripes mean empty, so they never show while loading (CE AGENTS.md
 *  section 5). Give it a height (or `flex-1`/`min-h-*` via className) so it fills and doesn't
 *  jump between the loading, empty, and populated states. */
export function LoadingState({ label, className }: { label?: string; className?: string }) {
  return (
    <div className={cn('relative flex h-full w-full items-center justify-center overflow-hidden', className)}>
      <span className="flex items-center gap-2 text-xs text-muted-foreground">
        <Spinner />
        {label && <span>{label}</span>}
      </span>
    </div>
  );
}
