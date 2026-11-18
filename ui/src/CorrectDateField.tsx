import { useState } from 'react';
import { Calendar, CALENDAR_END_MONTH } from '@/components/ui/calendar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { enUS, fr, pt } from 'react-day-picker/locale';
import { formatWallClock, resolveLocale, t } from './i18n';
import { readWallClock, timeOf, writeWallClock, type WallClock } from './wallClock';

/** The fields that hold a date. Only these get a calendar; any other field stays a text box whatever
 *  its value looks like (Codex review D5). */
export const DATE_FIELDS = new Set(['dob_age', 'taken', 'collected', 'received_in_lab', 'registered', 'analysed', 'authorised']);

const CALENDAR_LOCALE = { en: enUS, fr, pt } as const;

// Old enough for a date of birth, which the studio's filter calendar does not reach.
const START_MONTH = new Date(1900, 0, 1);

/** One correctable field: a calendar and a time box when the value is a date this form can write
 *  back in the source's own form, a text box otherwise (an age, a code, an unreadable value).
 *  Renders the control cell and, when open, a calendar row across both grid columns. */
export function CorrectField({ id, value, asRead, date, changed, disabled, onChange }: {
  id: string; value: string; asRead: string; date: boolean; changed: boolean; disabled: boolean; onChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = readWallClock(value);
  // A cleared value keeps the form the source wrote, so a day picked again is written the same way.
  const like: WallClock | null = !date ? null : current ?? (value === '' ? readWallClock(asRead) : null);
  const ring = changed && 'border-amber-500';

  if (!like) {
    return <Input id={id} data-testid={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={cn(ring)} />;
  }

  const day = current ? new Date(current.y, current.m - 1, current.d) : undefined;
  const pick = (d: Date | undefined) => {
    if (!d || disabled) return;
    onChange(writeWallClock(like, { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() }, current ? timeOf(current) : ''));
    setOpen(false);
  };
  const setTime = (time: string) => {
    // An emptied time box keeps the time there is: a missing time and midnight differ (Codex review D2).
    if (!current || time === '' || disabled) return;
    onChange(writeWallClock(like, current, time));
  };
  const dayText = current ? formatWallClock(`${current.y}-${String(current.m).padStart(2, '0')}-${String(current.d).padStart(2, '0')}`) : t('held.correct.pickDate');

  return (
    <>
      <div className="flex min-w-0 flex-wrap gap-2">
        <Button
          id={id}
          data-testid={id}
          type="button"
          variant="outline"
          disabled={disabled}
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className={cn('h-9 min-w-[9rem] flex-1 justify-start font-normal', !current && 'text-muted-foreground', ring)}
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mr-2 shrink-0" aria-hidden="true">
            <path d="M8 2v4" /><path d="M16 2v4" /><rect width="18" height="18" x="3" y="4" rx="2" /><path d="M3 10h18" />
          </svg>
          {dayText}
        </Button>
        {like.hasTime ? (
          <Input
            type="time"
            data-testid={`${id}-time`}
            aria-label={t('held.correct.time')}
            step={like.hasSeconds || like.form === 'iso' ? 1 : 60}
            value={current ? timeOf({ ...current, hasSeconds: like.hasSeconds || like.form === 'iso' }) : ''}
            disabled={disabled || !current}
            onChange={(e) => setTime(e.target.value)}
            className={cn('h-9 w-[8.5rem] shrink-0', ring)}
          />
        ) : null}
      </div>
      {open ? (
        <div data-testid={`${id}-calendar`} className="col-span-2 rounded-md border border-border">
          <Calendar
            mode="single"
            selected={day}
            onSelect={pick}
            captionLayout="dropdown"
            locale={CALENDAR_LOCALE[resolveLocale()]}
            disabled={disabled}
            startMonth={START_MONTH}
            endMonth={CALENDAR_END_MONTH}
            defaultMonth={day ?? new Date(like.y, like.m - 1, 1)}
            className="flex justify-center"
          />
          <div className="flex justify-end border-t border-border px-3 py-2">
            <Button type="button" variant="ghost" size="sm" data-testid={`${id}-clear`} disabled={disabled} className="text-xs text-muted-foreground" onClick={() => { onChange(''); setOpen(false); }}>
              {t('held.correct.clear')}
            </Button>
          </div>
        </div>
      ) : null}
    </>
  );
}
