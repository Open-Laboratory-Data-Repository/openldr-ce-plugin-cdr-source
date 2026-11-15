//! The source's date formats, with JavaScript's date arithmetic and no time zone.
//!
//! The toolchain runs with `TZ=UTC`, so a JavaScript `Date` is plain calendar fields here.
//! Arithmetic uses `i128` and the result is clamped to `i64`, so no input can overflow or panic.
//! JavaScript's own limit of +/-8.64e15 ms (an "Invalid Date") is not modelled. Real source
//! values never come near it.

use crate::text::{is_empty, substring};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Civil {
    pub year: i64,
    pub month0: i64,
    pub day: i64,
    pub hour: i64,
    pub minute: i64,
    pub second: i64,
}

pub(crate) fn days_from_civil(y: i128, m: i128, d: i128) -> i128 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

fn civil_from_days(z: i128) -> (i128, i128, i128) {
    let z = z + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

fn clamp(v: i128) -> i64 {
    v.clamp(i64::MIN as i128, i64::MAX as i128) as i64
}

fn build(year: i64, month0: i64, day: i64, hour: i64, minute: i64, second: i64) -> Civil {
    let (year, month0, day) = (year as i128, month0 as i128, day as i128);
    let days = days_from_civil(year + month0.div_euclid(12), month0.rem_euclid(12) + 1, 1) + (day - 1);
    let secs = days * 86400 + hour as i128 * 3600 + minute as i128 * 60 + second as i128;
    let (dd, r) = (secs.div_euclid(86400), secs.rem_euclid(86400));
    let (cy, cm, cd) = civil_from_days(dd);
    Civil {
        year: clamp(cy),
        month0: clamp(cm - 1),
        day: clamp(cd),
        hour: clamp(r / 3600),
        minute: clamp((r / 60) % 60),
        second: clamp(r % 60),
    }
}

/// `new Date(year, month0, day, hour, minute, second)`. Years 0 to 99 mean 1900 to 1999.
pub fn js_date(year: i64, month0: i64, day: i64, hour: i64, minute: i64, second: i64) -> Civil {
    let year = if (0..=99).contains(&year) { 1900 + year } else { year };
    build(year, month0, day, hour, minute, second)
}

/// The same arithmetic with no 1900 rule, as the `setFullYear`, `setDate` and `setHours` calls do.
pub fn js_set(year: i64, month0: i64, day: i64, hour: i64, minute: i64, second: i64) -> Civil {
    build(year, month0, day, hour, minute, second)
}

/// True when every character is NUL or a space. It does not trim: day 13 is a CR byte.
fn all_nul(s: &[char]) -> bool {
    s.iter().all(|&c| c == '\0' || c == ' ')
}

/// Four bytes: day, month, then the year as a little-endian 16-bit number.
pub fn long_date(s: &[char]) -> Option<Civil> {
    if s.len() != 4 || all_nul(s) {
        return None;
    }
    let year = s[2] as i64 + s[3] as i64 * 256;
    Some(js_date(year, s[1] as i64 - 1, s[0] as i64, 0, 0, 0))
}

/// Two bytes: minute, then hour. Returns `(hour, minute)`. Seconds are not read.
pub fn long_time(s: &[char]) -> Option<(i64, i64)> {
    if s.len() != 2 || all_nul(s) {
        return None;
    }
    Some(((s[1] as i64) % 24, (s[0] as i64) % 60))
}

/// Six bytes: `long_date` then `long_time`. Seconds are always 0.
pub fn long_datetime(s: &[char]) -> Option<Civil> {
    if s.len() != 6 || all_nul(s) {
        return None;
    }
    let date = long_date(&s[0..4])?;
    let (hour, minute) = long_time(&s[4..6])?;
    Some(js_date(date.year, date.month0, date.day, hour, minute, 0))
}

/// Four bytes of MS-DOS packed time then date, both little-endian.
pub fn short_datetime(s: &[char]) -> Option<Civil> {
    if s.len() != 4 {
        return None;
    }
    let text: String = s.iter().collect();
    if is_empty(&text) || is_empty(&text.replace('\0', " ")) {
        return None;
    }
    let (t, d) = (substring(s, 0, 2), substring(s, 2, 4));
    if all_nul(t) || all_nul(d) {
        return None;
    }
    // Time: bits 0-4 seconds/2, 5-10 minutes, 11-15 hours. Hours above 23 roll the day, which
    // the toolchain then drops, so only the time of day is kept.
    let (lo, hi) = (t[0] as i64, t[1] as i64);
    let tod = (hi >> 3) * 3600 + (((hi & 7) << 3) | (lo >> 5)) * 60 + (lo & 0x1f) * 2;
    let (hour, minute, second) = ((tod / 3600) % 24, (tod / 60) % 60, tod % 60);
    // Date: bits 0-4 day, 5-8 month, 9-15 years since 1980.
    let (lo, hi) = (d[0] as i64, d[1] as i64);
    let date = js_date((hi >> 1) + 1980, (((hi & 1) << 3) | (lo >> 5)) - 1, lo & 0x1f, 0, 0, 0);
    Some(js_date(date.year, date.month0, date.day, hour, minute, second))
}

pub fn mmddyyyy_hhmm(c: &Civil) -> String {
    format!("{:02}/{:02}/{} {:02}:{:02}", c.month0 + 1, c.day, c.year, c.hour, c.minute)
}

pub fn mmddyyyy(c: &Civil) -> String {
    format!("{:02}/{:02}/{}", c.month0 + 1, c.day, c.year)
}

pub fn ddmmyyyy(c: &Civil) -> String {
    format!("{:02}/{:02}/{}", c.day, c.month0 + 1, c.year)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::text::{latin1, Chars};
    fn l(b: &[u8]) -> Chars { latin1(b) }

    #[test] fn long_date_reads_day_month_year() { let c = long_date(&l(&[13, 9, 0xE2, 0x07])).unwrap(); assert_eq!((c.year, c.month0, c.day), (2018, 8, 13)); }
    #[test] fn a_day_that_is_a_whitespace_byte_is_still_a_day() { assert!(long_date(&l(&[10, 12, 0xE2, 0x07])).is_some()); }
    #[test] fn an_empty_slot_is_none() { assert!(long_date(&l(&[0, 0x20, 0, 0])).is_none()); assert!(long_datetime(&l(&[0; 6])).is_none()); }
    #[test] fn midnight_reads_as_no_time() { assert!(long_datetime(&l(&[1, 2, 0xE2, 0x07, 0, 0])).is_none()); }
    #[test] fn month_thirteen_rolls_into_next_year() { let c = long_date(&l(&[1, 13, 0xE2, 0x07])).unwrap(); assert_eq!((c.year, c.month0, c.day), (2019, 0, 1)); }
    #[test] fn day_zero_is_the_last_day_of_the_month_before() { let c = long_date(&l(&[0, 3, 0xE4, 0x07])).unwrap(); assert_eq!((c.year, c.month0, c.day), (2020, 1, 29)); }
    #[test] fn a_two_digit_year_is_in_the_1900s() { let c = long_date(&l(&[5, 6, 50, 0])).unwrap(); assert_eq!(c.year, 1950); }
    #[test] fn long_time_wraps_hours_and_minutes() { assert_eq!(long_time(&l(&[61, 25])), Some((1, 1))); }
    #[test] fn short_datetime_unpacks_dos_fields() { // 2019-01-23 15:42:52: date 0x4E37, time 0x7D5A
        let c = short_datetime(&l(&[0x5A, 0x7D, 0x37, 0x4E])).unwrap(); assert_eq!(mmddyyyy_hhmm(&c), "01/23/2019 15:42"); }
    #[test] fn formats_pad_to_two() { let c = js_date(2019, 0, 3, 4, 5, 0); assert_eq!(mmddyyyy_hhmm(&c), "01/03/2019 04:05"); assert_eq!(ddmmyyyy(&c), "03/01/2019"); assert_eq!(mmddyyyy(&c), "01/03/2019"); }
    #[test] fn js_set_does_not_apply_the_1900_rule() { assert_eq!(js_set(50, 0, 1, 0, 0, 0).year, 50); }

    #[test] fn wrong_length_slices_give_none() {
        for n in [0usize, 1, 3, 5, 7] {
            let s = vec!['a'; n];
            assert!(long_date(&s).is_none(), "long_date {n}");
            assert!(long_datetime(&s).is_none(), "long_datetime {n}");
        }
        for n in [0usize, 1, 3, 4] { assert!(long_time(&vec!['a'; n]).is_none(), "long_time {n}"); }
        for n in [0usize, 1, 2, 3, 5] { assert!(short_datetime(&vec!['a'; n]).is_none(), "short_datetime {n}"); }
        assert!(long_date(&['a'; 4]).is_some());
    }
    #[test] fn short_datetime_empty_slots_are_none() {
        assert!(short_datetime(&l(&[0, 0, 0, 0])).is_none());
        assert!(short_datetime(&l(&[0x20, 0x20, 0x20, 0x20])).is_none());
        assert!(short_datetime(&l(&[0, 0, 0x37, 0x4E])).is_none()); // time slot empty
        assert!(short_datetime(&l(&[0x5A, 0x7D, 0, 0x20])).is_none()); // date slot empty
        // JS trim() strips these four bytes, so the whole value counts as empty.
        assert!(short_datetime(&l(&[9, 10, 13, 32])).is_none());
    }
    #[test] fn js_date_rolls_over_every_field() {
        let c = js_date(2019, 0, 31, 23, 59, 60); // 1 Feb 2019 00:00:00
        assert_eq!((c.year, c.month0, c.day, c.hour, c.minute, c.second), (2019, 1, 1, 0, 0, 0));
        let c = js_date(2019, -1, 1, -1, 0, 0); // 1 Dec 2018 minus one hour: 30 Nov 23:00
        assert_eq!((c.year, c.month0, c.day, c.hour), (2018, 10, 30, 23));
    }
    #[test] fn js_date_never_panics_on_extremes() {
        for v in [i64::MIN, i64::MAX, 0, -1] {
            let _ = js_date(v, v, v, v, v, v);
            let _ = js_set(v, v, v, v, v, v);
        }
    }
    #[test] fn long_datetime_takes_time_from_long_time() {
        let c = long_datetime(&l(&[1, 2, 0xE2, 0x07, 30, 14])).unwrap();
        assert_eq!(mmddyyyy_hhmm(&c), "02/01/2018 14:30");
        assert_eq!(c.second, 0);
    }
    #[test] fn wide_characters_do_not_panic() {
        let s: Chars = vec!['\u{10FFFF}'; 6];
        let _ = long_datetime(&s);
        let _ = short_datetime(&s[..4]);
    }
}
