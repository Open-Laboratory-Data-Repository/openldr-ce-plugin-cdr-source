// Copied from openldr_ce apps/studio/src/components/ui/combobox.tsx at CE commit f324cc1b.
// Options include a searchable type hint. On phones the hint sits below the full name.
// Optional test ids name the trigger and options.
import { useMemo, useState } from 'react';
import { Check, ChevronsUpDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { TruncatedText } from '@/components/ui/truncated-text';
import { cn } from '@/lib/cn';

// cdr-source: `hint`.
export interface ComboboxOption { value: string; label: string; hint?: string }

export function Combobox({
  options, value, onChange, placeholder, searchPlaceholder, disabled, testId,
}: {
  options: ComboboxOption[];
  value: string | null;
  onChange: (value: string) => void;
  placeholder: string;
  searchPlaceholder: string;
  disabled?: boolean;
  /** cdr-source: the trigger is `testId`, each option `testId-option-<value>`. */
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const selected = options.find((o) => o.value === value) ?? null;
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    // cdr-source: the hint is searched too.
    return q ? options.filter((o) => o.label.toLowerCase().includes(q) || (o.hint ?? '').toLowerCase().includes(q)) : options;
  }, [options, query]);

  return (
    // `modal`: inside a Sheet, react-remove-scroll only lets the Sheet's own subtree scroll, so the
    // portalled list would not take the wheel or touch scroll. A modal popover brings its own scroll
    // allowance (AGENTS.md section 6). Only a real browser can confirm it; jsdom cannot scroll.
    <Popover modal open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQuery(''); }}>
      <PopoverTrigger asChild>
        <Button variant="outline" disabled={disabled} className="w-full justify-between font-normal" data-testid={testId} aria-label={selected ? selected.label : placeholder}>
          <TruncatedText text={selected ? selected.label : placeholder} className={cn('min-w-0', !selected && 'text-muted-foreground')} />
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
        <div className="p-2"><Input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder={searchPlaceholder} aria-label={searchPlaceholder} /></div>
        <div className="max-h-64 overflow-y-auto p-1">
          {filtered.length === 0 ? (
            <div className="px-2 py-3 text-center text-sm text-muted-foreground">{searchPlaceholder}…</div>
          ) : filtered.map((o) => (
            <Button
              variant="ghost"
              key={o.value}
              type="button"
              className="h-auto w-full justify-between px-2 py-2 text-left text-sm font-normal"
              data-testid={testId ? `${testId}-option-${o.value}` : undefined}
              onClick={() => { onChange(o.value); setOpen(false); setQuery(''); }}
            >
              {/* cdr-source: the hint, muted, after the label. */}
              <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5 sm:flex-row sm:items-baseline sm:gap-2">
                <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">{o.label}</span>
                {o.hint ? <span className="shrink-0 text-xs text-muted-foreground">{o.hint}</span> : null}
              </span>
              {o.value === value ? <Check className="ml-2 h-4 w-4 shrink-0" /> : null}
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
