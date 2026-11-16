// Copied from openldr_ce apps/studio/src/components/ui/table-pagination.tsx at CE commit f324cc1b.
// Changed in three places, all marked "cdr-source": `t` comes from the page's own strings, not
// react-i18next; the four English words are page strings, so fr and pt work; and an optional
// `testIdPrefix` names the range and the two buttons for the page's tests.
import * as React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
// cdr-source: the page's strings and number format.
import { formatNumber, t } from '@/i18n';

export interface TablePaginationProps {
  page: number;
  pageSize: number;
  /** null means no total was computed. Supply the returned row count and continuation flag. */
  total: number | null;
  rowCount?: number;
  hasMore?: boolean;
  onPageChange: (p: number) => void;
  onPageSizeChange: (n: number) => void;
  leftSlot?: React.ReactNode;
  /** cdr-source: `<prefix>-range`, `<prefix>-prev`, `<prefix>-next` and `<prefix>-size`. */
  testIdPrefix?: string;
}

// The 53px row aligns with the studio sidebar footer: 32px controls, 20px padding, 1px rule.
export function TablePagination({
  page,
  pageSize,
  total,
  rowCount = 0,
  hasMore = false,
  onPageChange,
  onPageSizeChange,
  leftSlot,
  testIdPrefix,
}: TablePaginationProps) {
  const id = (part: string) => (testIdPrefix ? `${testIdPrefix}-${part}` : undefined);
  const from = (total ?? rowCount) === 0 ? 0 : page * pageSize + 1;
  const to = total === null
    ? (rowCount === 0 ? 0 : page * pageSize + rowCount)
    : Math.min((page + 1) * pageSize, total);

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-border px-3 py-2.5 text-xs">
      <div>{leftSlot}</div>
      <div className="flex max-w-full flex-wrap items-center gap-3">
        <Select
          value={String(pageSize)}
          onValueChange={(v) => onPageSizeChange(Number(v))}
        >
          <SelectTrigger aria-label={t('table.rowsPerPage')} className="h-7 w-20 text-xs" data-testid={id('size')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {[10, 25, 50, 100].map((n) => (
              <SelectItem key={n} value={String(n)}>
                {n}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="min-w-0 max-w-full break-words text-muted-foreground" data-testid={id('range')}>
          {total === null
            ? t('table.unknownTotalRange', { from: formatNumber(from), to: formatNumber(to) })
            : t('table.range', { from: formatNumber(from), to: formatNumber(to), total: formatNumber(total) })}
        </span>
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="sm"
            onClick={() => onPageChange(page - 1)}
            disabled={page === 0}
            aria-label={t('table.prev')}
            data-testid={id('prev')}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onPageChange(page + 1)}
            disabled={total === null ? !hasMore : (page + 1) * pageSize >= total}
            aria-label={t('table.next')}
            data-testid={id('next')}
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}
