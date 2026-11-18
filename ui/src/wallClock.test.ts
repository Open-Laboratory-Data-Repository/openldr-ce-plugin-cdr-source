import { readWallClock, writeWallClock } from './wallClock';

// A corrected date goes back in the form it was read in: the v1 decoder needs the full ISO time and
// the lab system's decoder needs month first (Codex UI review, 2026-11-18). No time zone is applied.
describe('reading and writing a source date', () => {
  it('reads a v1 time with fraction and writes it back in the same form', () => {
    const w = readWallClock('2016-03-23T20:08:02.000')!;
    expect(w).toMatchObject({ y: 2016, m: 3, d: 23, hh: 20, mi: 8, ss: 2, hasTime: true, hasSeconds: true });
    expect(writeWallClock(w, { y: 2016, m: 3, d: 24 }, '21:15:30')).toBe('2016-03-24T21:15:30.000');
    expect(writeWallClock(w, { y: 2016, m: 3, d: 24 }, '21:15')).toBe('2016-03-24T21:15:00.000');
  });

  it('keeps a fraction of a second as written when only the day changes (D1)', () => {
    const w = readWallClock('2016-03-23T20:08:02.120')!;
    expect(writeWallClock(w, { y: 2016, m: 3, d: 24 }, '20:08:02')).toBe('2016-03-24T20:08:02.120');
  });

  it('reads a v1 time without fraction and keeps that', () => {
    const w = readWallClock('2020-01-05T07:00:00')!;
    expect(writeWallClock(w, { y: 2020, m: 1, d: 6 }, '07:00:00')).toBe('2020-01-06T07:00:00');
  });

  it('reads a bare ISO date and writes a bare date', () => {
    const w = readWallClock('2024-03-11')!;
    expect(w.hasTime).toBe(false);
    expect(writeWallClock(w, { y: 2023, m: 3, d: 11 }, '')).toBe('2023-03-11');
  });

  it('reads the lab system form month first, with or without a time, and keeps it', () => {
    const timed = readWallClock('03/23/2016 20:08')!;
    expect(timed).toMatchObject({ y: 2016, m: 3, d: 23, hh: 20, mi: 8, hasSeconds: false });
    expect(writeWallClock(timed, { y: 2016, m: 3, d: 9 }, '06:05')).toBe('03/09/2016 06:05');
    const seconds = readWallClock('03/23/2016 20:08:02')!;
    expect(writeWallClock(seconds, { y: 2016, m: 3, d: 9 }, '06:05:07')).toBe('03/09/2016 06:05:07');
    const day = readWallClock('11/30/1985')!;
    expect(writeWallClock(day, { y: 1985, m: 12, d: 1 }, '')).toBe('12/01/1985');
  });

  it('reads nothing it cannot write back: an age, a zone, an impossible day, an empty value', () => {
    for (const text of ['34Y', '2016-03-23T20:08:02Z', '2016-02-31', '13/01/2016', '', '23.03.2016']) {
      expect(readWallClock(text)).toBeNull();
    }
  });
});
