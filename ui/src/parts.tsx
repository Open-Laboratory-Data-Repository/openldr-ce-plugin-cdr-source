import { forwardRef, useState, type HTMLAttributes, type ReactNode, type RefObject } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { TablePagination } from '@/components/ui/table-pagination';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/cn';

// Small parts the three tabs share. Each is built from the copied studio components.

/**
 * A dots menu, as the studio's (Connectors.tsx). The page holds its open state, so one menu at
 * most is open. On top of Radix's own keys: focus goes to the first usable item on open, Tab
 * closes it, and Escape gives focus back to the button at once. When it closes, focus that was
 * in it goes to the button, or to `fallback` when the button is off. Focus the user moved
 * elsewhere is left alone. The menu is not modal, so moving focus out of it closes it.
 */
export function DotsMenu({ testId, label, open, onOpenChange, disabled, fallback, triggerRef, children }: {
  testId: string;
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled: boolean;
  fallback: () => HTMLElement | null;
  triggerRef: RefObject<HTMLButtonElement>;
  children: ReactNode;
}) {
  const toButton = () => {
    const b = triggerRef.current;
    if (b && !b.disabled) b.focus();
    else fallback()?.focus();
  };
  return (
    <DropdownMenu open={open} onOpenChange={(o) => { if (!o || !disabled) onOpenChange(o); }} modal={false}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <Button ref={triggerRef} variant="ghost" size="icon" className="h-8 w-8 shrink-0" data-testid={testId} aria-label={label}>
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        loop
        aria-label={label}
        // Radix's menu takes onOpenAutoFocus but leaves it out of the dropdown's types.
        {...({ onOpenAutoFocus: firstItem } as object)}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          const at = document.activeElement;
          if (at === null || at === document.body) toButton();
        }}
        onEscapeKeyDown={() => { toButton(); }}
        onKeyDown={(e) => { if (e.key === 'Tab') onOpenChange(false); }}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** On open, focus goes to the first item that can be used, as the page's menus did before. */
function firstItem(e: Event) {
  e.preventDefault();
  const items = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role="menuitem"]')];
  (items.find((i) => !i.hasAttribute('data-disabled')) ?? items[0])?.focus();
}

export { DropdownMenuItem as MenuItem };

/** Labels stay left of controls. On phones they wrap within a bounded column. */
export function FormGrid({ children, className, testId }: { children: ReactNode; className?: string; testId?: string }) {
  return (
    <div className={cn('grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] sm:grid-cols-[auto_minmax(0,1fr)] items-start gap-x-4 gap-y-3 lg:grid-cols-[auto_1fr_auto_1fr]', className)} data-testid={testId}>
      {children}
    </div>
  );
}

/** Labels align with the control above its help text. */
export function FieldLabel({ htmlFor, children }: { htmlFor: string; children: ReactNode }) {
  return <Label htmlFor={htmlFor} className="flex min-h-9 items-center py-1.5 [overflow-wrap:anywhere] sm:max-w-48">{children}</Label>;
}

/** The field column of a form row: the control, then a problem line and a help line. */
export function FieldCell({ children }: { children: ReactNode }) {
  return <div className="flex min-w-0 flex-col gap-1">{children}</div>;
}

export function Help({ children }: { children: ReactNode }) {
  return <span className="text-xs text-muted-foreground">{children}</span>;
}

export function Problem({ children, testId }: { children: ReactNode; testId: string }) {
  return <span className="text-xs text-destructive" data-testid={testId}>{children}</span>;
}

export type Tone = 'muted' | 'error' | 'ok' | 'warn';
const TONES: Record<Tone, string> = {
  muted: 'text-muted-foreground',
  error: 'text-destructive',
  ok: 'text-success',
  warn: 'text-warning',
};

/** A line of text in one tone. `data-tone` tells a quiet line from an error line. */
export const Note = forwardRef<HTMLParagraphElement, HTMLAttributes<HTMLParagraphElement> & { tone: Tone; testId?: string }>(
  ({ tone, testId, children, className, ...rest }, ref) => (
    <p ref={ref} {...rest} className={cn('m-0 text-sm [overflow-wrap:anywhere]', TONES[tone], className)} data-tone={tone} data-testid={testId}>{children}</p>
  ),
);
Note.displayName = 'Note';

/** A section heading inside a tab. */
export function Heading({ children }: { children: ReactNode }) {
  return <h2 className="m-0 text-sm font-semibold text-foreground">{children}</h2>;
}

/** A status dot, by the tone of the status. */
export function Dot({ tone }: { tone: 'pass' | 'warn' | 'fail' | 'skip' }) {
  const color = tone === 'pass' ? 'bg-success' : tone === 'fail' ? 'bg-destructive' : tone === 'warn' ? 'bg-warning' : 'bg-muted-foreground';
  return <span aria-hidden="true" className={cn('mt-1.5 inline-block h-2 w-2 shrink-0 rounded-full', color)} />;
}

/** A page of a list held in the page: the rows of one page, and the pagination bar under the
 *  table. Every table on the page has one, as the studio's rule says. */
export function usePaged<T>(rows: T[], start = 25) {
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(start);
  // A list that shrank keeps the page in range.
  const last = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
  const at = Math.min(page, last);
  const shown = rows.slice(at * pageSize, (at + 1) * pageSize);
  const bar = (testIdPrefix?: string) => (
    <TablePagination
      page={at}
      pageSize={pageSize}
      total={rows.length}
      onPageChange={setPage}
      onPageSizeChange={(n) => { setPageSize(n); setPage(0); }}
      testIdPrefix={testIdPrefix}
    />
  );
  return { shown, bar, reset: () => setPage(0) };
}

/** The studio's table style, as pages/Users.tsx draws it: a sticky header, a closing rule under
 *  the last row, and its row hover. */
export const TABLE_HEAD = 'sticky top-0 z-10 bg-background';
export const TABLE_BODY = '[&_tr:last-child]:border-b';
/** The last column of a table whose cells are a row's menu: it sticks to the right edge of the
 *  scroll wrapper, with the page background behind it so the cells it passes over do not show. */
export const STICKY_END = 'sticky right-0 bg-background';
export const TABLE_ROW = 'transition-colors hover:bg-[rgba(70,130,180,0.08)]';

/** On a phone a table in a sheet becomes a stack of blocks, each cell named by its column, so
 *  nothing scrolls sideways. The cells carry `data-label`; these classes draw it. */
export const STACK_TABLE = 'max-sm:block max-sm:[&_thead]:hidden max-sm:[&_tbody]:block max-sm:[&_tr]:block max-sm:[&_tr]:py-2';
export const STACK_CELL = 'max-sm:block max-sm:px-0 max-sm:py-0.5 [overflow-wrap:anywhere] max-sm:before:mr-1 max-sm:before:font-medium max-sm:before:text-muted-foreground max-sm:before:content-[attr(data-label)]';
