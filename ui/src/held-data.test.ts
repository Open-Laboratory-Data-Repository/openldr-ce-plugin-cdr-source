import { findingsOf } from './held-data';
import { resetLocale } from './i18n';

// Layer proven here: how the page words a pair of dates from a finding. Not proven: the plugin's
// output on real rows. Every value is made up.

const wall = (y: number, m: number, d: number, h: number, mi: number) =>
  new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d, h, mi)));
const day = (y: number, m: number, d: number) =>
  new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)));

const pairLine = (earlier: unknown, later: unknown) =>
  findingsOf([{ class: 'dates_out_of_order', severity: 'error', message: 'm', details: { pairs: [{ earlier: 'specimen', earlier_value: earlier, later: 'received', later_value: later }] } }])[0]!.values[0];

beforeEach(() => resetLocale());

describe('a pair of dates in a finding (M12)', () => {
  it('shows a stored time as the wall clock it is, with no zone letter', () => {
    expect(pairLine('2019-03-04T09:15:00.000Z', '2019-03-04T09:00:00Z')).toBe(`specimen ${wall(2019, 3, 4, 9, 15)}, then received ${wall(2019, 3, 4, 9, 0)}`);
  });

  it('shows a date only as a date, and the lab-system forms the same way', () => {
    expect(pairLine('2024-03-05', '03/04/2024')).toBe(`specimen ${day(2024, 3, 5)}, then received ${day(2024, 3, 4)}`);
    expect(pairLine('03/04/2019 08:15', '2019-03-03T10:00:00')).toBe(`specimen ${wall(2019, 3, 4, 8, 15)}, then received ${wall(2019, 3, 3, 10, 0)}`);
  });

  it('leaves a value it cannot read as it is', () => {
    expect(pairLine('not a date', 7)).toBe('specimen not a date, then received 7');
  });
});
