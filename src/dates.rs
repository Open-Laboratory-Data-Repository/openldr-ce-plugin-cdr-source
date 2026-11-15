//! The source's date formats, with JavaScript's date arithmetic and no time zone.
//!
//! The toolchain runs with `TZ=UTC`, so a JavaScript `Date` is plain calendar fields here.
//! Arithmetic uses `i128` and the result is clamped to `i64`, so no input can overflow or panic.
//! The calendar helpers do not model JavaScript's limit of +/-8.64e15 ms (an "Invalid Date").
//! `date_parse`, the one reader of date text, does: past the limit it gives none.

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

// ---- date text, read as V8 reads it ----

/// One day in milliseconds.
pub const DAY_MS: i64 = 86_400_000;
/// A JavaScript time value is at most this many milliseconds either side of 1970.
const MAX_TIME_MS: i128 = 8_640_000_000_000_000;

/// `MakeDate(MakeDay(y, m0, d), MakeTime(h, mi, s, ms))`, every field free to roll over, then
/// `TimeClip`: none past the limit.
pub(crate) fn time_value(y: i128, m0: i128, d: i128, h: i128, mi: i128, s: i128, ms: i128) -> Option<i64> {
    let days = days_from_civil(y + m0.div_euclid(12), m0.rem_euclid(12) + 1, 1) + d - 1;
    let t = days * DAY_MS as i128 + h * 3_600_000 + mi * 60_000 + s * 1000 + ms;
    (t.abs() <= MAX_TIME_MS).then_some(t as i64)
}

/// Exactly `n` ASCII digits at `at`.
pub(crate) fn fixed_digits(b: &[u8], at: usize, n: usize) -> Option<i128> {
    let part = b.get(at..at.checked_add(n)?)?;
    part.iter().try_fold(0i128, |v, c| c.is_ascii_digit().then(|| v * 10 + i128::from(c - b'0')))
}

/// A run of 1 to `max` ASCII digits at `*at`, moving `*at` past it.
fn run_digits(b: &[u8], at: &mut usize, max: usize) -> Option<i128> {
    let n = b.get(*at..)?.iter().take_while(|c| c.is_ascii_digit()).count();
    if n == 0 || n > max {
        return None;
    }
    let v = fixed_digits(b, *at, n)?;
    *at += n;
    Some(v)
}

/// `Date.parse` with `TZ=UTC`, for the shapes the toolchain's dates can take. Local time is UTC
/// here, so every shape reads as UTC. A day up to 31 rolls over the month's end, as V8 rolls it.
/// Values were checked against Node 24.
///
/// - The ECMAScript format, `YYYY[-MM[-DD]]` or `+YYYYYY` and `-YYYYYY`, then optionally `T`,
///   `t` or (after a full date) a space, `HH:MM[:SS[.fraction]]`, and `Z`, `z` or `+HH:MM`.
/// - `M/D/Y[ H:MM[:SS]]`, V8's fallback parser on the decoder's own text. The year has 1 to 6
///   digits: 0 to 49 is 2000 plus it and 50 to 99 is 1900 plus it. A minus sign is none.
/// - The `Date.prototype.toString` text of a UTC date, which `date_string` writes.
///
/// Anything else is none, though V8's fallback parser reads more.
pub fn date_parse(t: &str) -> Option<i64> {
    let b = t.as_bytes();
    iso_date(b).or_else(|| month_day_year(b)).or_else(|| date_string_parse(t))
}

/// The ECMAScript date time string format, and the space form V8's fallback parser also reads.
fn iso_date(b: &[u8]) -> Option<i64> {
    let (year, mut i) = match b.first() {
        Some(&sign @ (b'+' | b'-')) => {
            let y = fixed_digits(b, 1, 6)?;
            if sign == b'-' && y == 0 {
                return None;
            }
            (if sign == b'-' { -y } else { y }, 7)
        }
        _ => (fixed_digits(b, 0, 4)?, 4),
    };
    let (mut month, mut day, mut full_date) = (1, 1, false);
    if b.get(i) == Some(&b'-') {
        month = fixed_digits(b, i + 1, 2)?;
        i += 3;
        if b.get(i) == Some(&b'-') {
            day = fixed_digits(b, i + 1, 2)?;
            i += 3;
            full_date = true;
        }
    }
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    if i == b.len() {
        return time_value(year, month - 1, day, 0, 0, 0, 0);
    }
    if !(matches!(b[i], b'T' | b't') || (b[i] == b' ' && full_date)) {
        return None;
    }
    let hour = fixed_digits(b, i + 1, 2)?;
    if b.get(i + 3) != Some(&b':') {
        return None;
    }
    let minute = fixed_digits(b, i + 4, 2)?;
    let (mut second, mut ms, mut offset_min) = (0, 0, 0);
    i += 6;
    if b.get(i) == Some(&b':') {
        second = fixed_digits(b, i + 1, 2)?;
        i += 3;
        if b.get(i) == Some(&b'.') {
            let n = b[i + 1..].iter().take_while(|c| c.is_ascii_digit()).count();
            if n == 0 {
                return None;
            }
            ms = (0..3).fold(0, |v, k| v * 10 + b.get(i + 1 + k).filter(|_| k < n).map_or(0, |c| i128::from(c - b'0')));
            i += 1 + n;
        }
    }
    if hour > 24 || minute > 59 || second > 59 || (hour == 24 && (minute, second, ms) != (0, 0, 0)) {
        return None;
    }
    match b.get(i) {
        None => {}
        Some(b'Z' | b'z') => i += 1,
        Some(&sign @ (b'+' | b'-')) => {
            let (h, m) = (fixed_digits(b, i + 1, 2)?, fixed_digits(b, i + 4, 2)?);
            if b.get(i + 3) != Some(&b':') || h > 23 || m > 59 {
                return None;
            }
            offset_min = if sign == b'+' { h * 60 + m } else { -(h * 60 + m) };
            i += 6;
        }
        _ => return None,
    }
    if i != b.len() {
        return None;
    }
    time_value(year, month - 1, day, hour, minute - offset_min, second, ms)
}

/// `M/D/Y[ H:MM[:SS]]`, as V8's fallback parser reads the decoder's text. The decoder pads the
/// month, day, hour and minute to two digits and prints the year with no padding, so a damaged
/// year can have any length from 1 to 5 digits.
fn month_day_year(b: &[u8]) -> Option<i64> {
    let mut i = 0;
    let month = run_digits(b, &mut i, 2)?;
    if b.get(i) != Some(&b'/') {
        return None;
    }
    i += 1;
    let day = run_digits(b, &mut i, 2)?;
    if b.get(i) != Some(&b'/') {
        return None;
    }
    i += 1;
    let year = run_digits(b, &mut i, 6)?;
    let (mut hour, mut minute, mut second) = (0, 0, 0);
    if i < b.len() {
        let spaces = b[i..].iter().take_while(|&&c| c == b' ').count();
        if spaces == 0 {
            return None;
        }
        i += spaces;
        hour = run_digits(b, &mut i, 2)?;
        if b.get(i) != Some(&b':') {
            return None;
        }
        i += 1;
        minute = run_digits(b, &mut i, 2)?;
        if b.get(i) == Some(&b':') {
            i += 1;
            second = run_digits(b, &mut i, 2)?;
        }
        if i != b.len() {
            return None;
        }
    }
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    if hour > 24 || minute > 59 || second > 59 || (hour == 24 && (minute, second) != (0, 0)) {
        return None;
    }
    let year = match year {
        0..=49 => 2000 + year,
        50..=99 => 1900 + year,
        _ => year,
    };
    time_value(year, month - 1, day, hour, minute, second, 0)
}

const WEEKDAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DATE_STRING_ZONE: &str = " GMT+0000 (Coordinated Universal Time)";

/// The text `date_string` writes, read back: `Www Mmm DD YYYY HH:MM:SS GMT+0000 (...)`.
fn date_string_parse(t: &str) -> Option<i64> {
    let body = t.strip_suffix(DATE_STRING_ZONE)?;
    let mut parts = body.split(' ');
    let (wd, mon, day, year, time) = (parts.next()?, parts.next()?, parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() || !WEEKDAYS.contains(&wd) || day.len() != 2 || time.len() != 8 {
        return None;
    }
    let m0 = MONTHS.iter().position(|m| *m == mon)? as i128;
    let d = fixed_digits(day.as_bytes(), 0, 2)?;
    let (neg, y) = match year.strip_prefix('-') {
        Some(y) => (true, y),
        None => (false, year),
    };
    // JavaScript dates reach year 275760, six digits.
    if !(4..=6).contains(&y.len()) {
        return None;
    }
    let y = fixed_digits(y.as_bytes(), 0, y.len())?;
    let tb = time.as_bytes();
    if tb[2] != b':' || tb[5] != b':' {
        return None;
    }
    let (h, mi, s) = (fixed_digits(tb, 0, 2)?, fixed_digits(tb, 3, 2)?, fixed_digits(tb, 6, 2)?);
    time_value(if neg { -y } else { y }, m0, d, h, mi, s, 0)
}

/// The calendar fields of a time value, as the local (here UTC) getters read them.
pub fn civil_of(ms: i64) -> Civil {
    let ms = ms as i128;
    let days = ms.div_euclid(DAY_MS as i128);
    let secs = ms.rem_euclid(DAY_MS as i128) / 1000;
    let (y, m, d) = civil_from_days(days);
    Civil {
        year: clamp(y),
        month0: clamp(m - 1),
        day: clamp(d),
        hour: clamp(secs / 3600),
        minute: clamp((secs / 60) % 60),
        second: clamp(secs % 60),
    }
}

/// `String(date)` for a UTC date: `Mon Feb 01 2027 00:00:00 GMT+0000 (Coordinated Universal Time)`.
pub fn date_string(ms: i64) -> String {
    let c = civil_of(ms);
    let weekday = WEEKDAYS[((ms as i128).div_euclid(DAY_MS as i128) + 4).rem_euclid(7) as usize];
    let year = if c.year < 0 { format!("-{:04}", -c.year) } else { format!("{:04}", c.year) };
    format!(
        "{weekday} {} {:02} {year} {:02}:{:02}:{:02}{DATE_STRING_ZONE}",
        MONTHS[c.month0.clamp(0, 11) as usize],
        c.day,
        c.hour,
        c.minute,
        c.second
    )
}

/// The text the toolchain reads for `DobAge`. A birth row's date is a JavaScript `Date` there,
/// which the decoded request writes as `YYYY-MM-DDTHH:MM:SS.sssZ`. The audit's `nullIfEmpty` and
/// the payload's `nz` both turn it into `String(date)`, which drops the milliseconds. A
/// registration value is text and stays as it is.
pub fn dob_text(raw: &str) -> String {
    let b = raw.as_bytes();
    let date_shaped = b.len() == 24 && b[23] == b'Z' && b[10] == b'T' && b[19] == b'.';
    match date_shaped.then(|| date_parse(raw)).flatten() {
        Some(ms) => date_string(ms),
        None => raw.to_string(),
    }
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
    // ---- date_parse ----

    #[test] fn the_iso_shapes_both_old_readers_split_on_all_read() {
        // `Date.parse` in Node 24 with TZ=UTC. The audit's old reader read the first two only,
        // the payload's old reader the last three only.
        let cases = [
            ("2019-03-04 07:00", 1_551_682_800_000),
            ("2019-03-04t07:00", 1_551_682_800_000),
            ("2019", 1_546_300_800_000),
            ("2019-03", 1_551_398_400_000),
            ("2019-03-04T07:00:00+03:00", 1_551_672_000_000),
        ];
        for (text, want) in cases { assert_eq!(date_parse(text), Some(want), "{text}"); }
    }
    #[test] fn month_day_year_with_any_year_length_reads_as_v8_reads_it() {
        let cases: [(&str, Option<i64>); 16] = [
            ("01/01/500", Some(-46_388_678_400_000)),
            ("01/01/219 10:30", Some(-55_256_218_200_000)),
            ("01/01/20190", Some(574_967_721_600_000)),
            ("01/01/20190 08:15", Some(574_967_751_300_000)),
            ("12/31/10000 23:59", Some(253_433_923_140_000)),
            ("01/01/65535 00:00", Some(2_005_917_609_600_000)),
            ("11/10/65556 15:15", Some(2_006_607_482_100_000)),
            ("01/01/100", Some(-59_011_459_200_000)),
            ("01/01/50", Some(-631_152_000_000)),
            ("06/15/49", Some(2_507_328_000_000)),
            ("06/15/5", Some(1_118_793_600_000)),
            ("02/31/20190", Some(574_972_992_000_000)),
            ("06/15/275760", Some(8_639_992_224_000_000)),
            ("12/15/275760", None),
            ("06/15/999999", None),
            ("01/01/-5", None),
        ];
        for (text, want) in cases { assert_eq!(date_parse(text), want, "{text}"); }
    }
    #[test] fn month_day_year_edges_follow_v8() {
        let cases: [(&str, Option<i64>); 14] = [
            ("06/15/005", Some(1_118_793_600_000)),
            ("06/15/0", Some(961_027_200_000)),
            ("06/15/219  10:30", Some(-55_241_962_200_000)),
            ("06/15/219 10:30:15", Some(-55_241_962_185_000)),
            ("06/15/219 24:00", Some(-55_241_913_600_000)),
            ("06/15/219 1:30", Some(-55_241_994_600_000)),
            ("06/15/219 24:30", None),
            ("06/15/219 23:60", None),
            ("13/01/219", None),
            ("00/01/219", None),
            ("01/32/219", None),
            ("01/00/219", None),
            ("06/15/219 10", None),
            ("03/04/2019T07:00", None),
        ];
        for (text, want) in cases { assert_eq!(date_parse(text), want, "{text}"); }
    }
    #[test] fn the_date_string_reads_back() {
        assert_eq!(date_parse("Mon Feb 01 2027 00:00:00 GMT+0000 (Coordinated Universal Time)"), Some(1_801_440_000_000));
        assert_eq!(date_string(1_801_440_000_000), "Mon Feb 01 2027 00:00:00 GMT+0000 (Coordinated Universal Time)");
        assert_eq!(dob_text("2027-02-01T00:00:00.000Z"), "Mon Feb 01 2027 00:00:00 GMT+0000 (Coordinated Universal Time)");
        assert_eq!(dob_text("06/15/219"), "06/15/219");
    }
    #[test] fn date_parse_never_panics() {
        for t in ["", "/", "1/", "1/1/", "\u{10FFFF}/1/1", "2019-", "2019-03-04T", "2019-03-04T07:00:00.", "+", "-000000", "01/01/2019 é", "9999999999/1/1"] {
            let _ = date_parse(t);
        }
    }
    #[test] fn wide_characters_do_not_panic() {
        let s: Chars = vec!['\u{10FFFF}'; 6];
        let _ = long_datetime(&s);
        let _ = short_datetime(&s[..4]);
    }
}
