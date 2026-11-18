// A date or time as a source wrote it, read so a picker can change it and written back in the same
// form. The v1 decoder needs the full ISO time (src/v1/text.rs) and the lab system's decoder reads
// month first (src/payload.rs), so the form read is the form written. These are wall clocks: no time
// zone is applied, and a value with one is not read.

export type WallClockForm = 'iso' | 'us';

export interface WallClock {
  form: WallClockForm;
  y: number; m: number; d: number;
  hh: number; mi: number; ss: number;
  hasTime: boolean;
  hasSeconds: boolean;
  /** The fraction of a second as written, such as `.000`, kept on a value written back. */
  fraction: string;
}

export interface Day { y: number; m: number; d: number }

const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(\.\d+)?)?$/;
const US = /^(\d{2})\/(\d{2})\/(\d{4})(?: (\d{2}):(\d{2})(?::(\d{2}))?)?$/;

function realDay(y: number, m: number, d: number): boolean {
  const at = new Date(Date.UTC(y, m - 1, d));
  return at.getUTCFullYear() === y && at.getUTCMonth() === m - 1 && at.getUTCDate() === d;
}

/** The text as a date, or null when it is not one this form can write back. */
export function readWallClock(text: string): WallClock | null {
  const iso = ISO.exec(text);
  const us = iso ? null : US.exec(text);
  if (!iso && !us) return null;
  const [y, m, d, hh, mi, ss] = iso
    ? [iso[1], iso[2], iso[3], iso[4], iso[5], iso[6]]
    : [us![3], us![1], us![2], us![4], us![5], us![6]];
  const n = (s: string | undefined) => (s === undefined ? 0 : Number(s));
  if (!realDay(n(y), n(m), n(d))) return null;
  if (n(hh) > 23 || n(mi) > 59 || n(ss) > 59) return null;
  return {
    form: iso ? 'iso' : 'us',
    y: n(y), m: n(m), d: n(d), hh: n(hh), mi: n(mi), ss: n(ss),
    hasTime: hh !== undefined,
    hasSeconds: ss !== undefined,
    fraction: iso?.[7] ? `.${'0'.repeat(iso[7].length - 1)}` : '',
  };
}

const two = (n: number) => String(n).padStart(2, '0');

/** `HH:mm`, or `HH:mm:ss` when the source wrote seconds: the value of a time input. */
export function timeOf(w: WallClock): string {
  if (!w.hasTime) return '';
  return w.hasSeconds ? `${two(w.hh)}:${two(w.mi)}:${two(w.ss)}` : `${two(w.hh)}:${two(w.mi)}`;
}

/** The day and time written in the form `like` was read in. `time` is a time input's value; a form
 *  with no time ignores it, and an empty time on a timed form is midnight. */
export function writeWallClock(like: WallClock, day: Day, time: string): string {
  const [hh = 0, mi = 0, ss = 0] = time.split(':').map(Number);
  if (like.form === 'iso') {
    const date = `${day.y}-${two(day.m)}-${two(day.d)}`;
    // v1 needs the seconds whether or not the time input showed them.
    return like.hasTime ? `${date}T${two(hh)}:${two(mi)}:${two(ss)}${like.fraction}` : date;
  }
  const date = `${two(day.m)}/${two(day.d)}/${day.y}`;
  if (!like.hasTime) return date;
  return like.hasSeconds ? `${date} ${two(hh)}:${two(mi)}:${two(ss)}` : `${date} ${two(hh)}:${two(mi)}`;
}
