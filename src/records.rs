//! One parser per record kind. Each takes the record's bytes and never fails.

use crate::dates::{js_set, long_datetime, mmddyyyy, mmddyyyy_hhmm, short_datetime, Civil};
use crate::text::{fix_bytes, fix_text, is_empty, js_trim, latin1, substring, Chars};

#[derive(Debug, Clone, PartialEq)]
pub struct Registration {
    pub unique_id: String,
    pub reference_number: String,
    pub received_by: String,
    pub modified_by: String,
    pub inner_lab_number: String,
    pub nid: String,
    pub location: String,
    pub ward: String,
    pub folder_number: String,
    pub name: String,
    pub surname: String,
    pub middle_name: String,
    pub first_name: String,
    pub sex: String,
    pub specimen: String,
    pub condition: String,
    pub priority: String,
    pub therapy: String,
    pub notes: String,
    pub diagnosis: String,
    pub doctor_code: String,
    pub doctor: String,
    pub receipt: String,
    pub paid_by: String,
    pub dob_age: String,
    pub registered: Option<String>,
    pub received_in_lab: Option<String>,
    pub collected: Option<String>,
    pub taken: Option<String>,
    pub ordered_panels: Vec<String>,
    pub raw: Chars,
}

/// `REGDAT4.Populate` and the panel loop of `REGDAT4.Init`.
pub fn registration(bytes: &[u8]) -> Registration {
    let raw = latin1(bytes);
    let data = fix_bytes(&raw);
    let ft = |start: usize, end: usize| fix_text(&data, start, end);

    let name = ft(348, 392);
    let (mut surname, mut middle_name, mut first_name) = (String::new(), String::new(), String::new());
    if !is_empty(&name) {
        let parts: Vec<&str> = name.split(',').collect();
        surname = parts[0].to_string();
        // The empty middle part of `A,,C` is no middle name; the caller's emptiness test sees it.
        if parts.len() > 1 {
            middle_name = parts[1].to_string();
        }
        if parts.len() > 2 {
            first_name = parts[2].to_string();
        }
    }

    // Twenty slots of seven bytes from 187. Only the first five characters are the code.
    let mut ordered_panels = Vec::new();
    for slot in 0..20 {
        let start = 187 + slot * 7;
        let code: String = substring(substring(&data, start, start + 7), 0, 5).iter().collect();
        if !is_empty(&code) {
            ordered_panels.push(js_trim(&code).to_string());
        }
    }

    Registration {
        unique_id: ft(32, 41),
        reference_number: ft(66, 121),
        received_by: ft(135, 138),
        modified_by: ft(139, 142),
        inner_lab_number: ft(12, 22),
        nid: ft(393, 408),
        location: ft(421, 426),
        ward: ft(442, 448),
        folder_number: ft(427, 442),
        surname,
        middle_name,
        first_name,
        name,
        sex: ft(420, 421),
        specimen: ft(148, 153),
        condition: ft(548, 553),
        priority: ft(186, 187),
        therapy: ft(340, 344),
        notes: ft(174, 179),
        diagnosis: ft(334, 339),
        doctor_code: ft(507, 511),
        doctor: ft(513, 548),
        receipt: ft(653, 665),
        paid_by: ft(482, 507),
        dob_age: dob_or_age(&raw),
        registered: datetime_value(&raw, 126, 130, 132, 134),
        received_in_lab: datetime_value(&raw, 666, 670, 154, 156),
        collected: datetime_value(&raw, 159, 163, 163, 165),
        taken: short_datetime(substring(&raw, 615, 619)).map(|c| mmddyyyy_hhmm(&c)),
        ordered_panels,
        raw,
    }
}

/// A long date and a long time read from raw bytes, with NUL kept. `MM/DD/YYYY HH:MM` when a time
/// was recorded, `MM/DD/YYYY` when both time bytes are zero. A time recorded as exactly 00:00 is
/// also two zero bytes, so it prints with no time too.
fn datetime_value(raw: &[char], ds: usize, de: usize, ts: usize, te: usize) -> Option<String> {
    let mut v = substring(raw, ds, de).to_vec();
    v.extend_from_slice(substring(raw, ts, te));
    long_datetime(&v).map(|(c, timed)| if timed { mmddyyyy_hhmm(&c) } else { mmddyyyy(&c) })
}

/// The byte that holds the age in whole years.
pub const AGE_YEARS_AT: usize = 414;
/// The first of the two bytes, little-endian, that hold the age in whole days.
pub const AGE_DAYS_AT: usize = 417;

/// The stored age in whole days: bytes 417 and 418, little-endian. None when the record is too
/// short to hold byte 418, or when both bytes are 0.
pub fn stored_age_days(raw: &[char]) -> Option<u32> {
    let lo = *raw.get(AGE_DAYS_AT)? as u32 & 0xff;
    let hi = *raw.get(AGE_DAYS_AT + 1)? as u32 & 0xff;
    Some(lo + 256 * hi).filter(|&d| d != 0)
}

/// The date of birth worked out from the stored age and the collected date (bytes 159 to 164).
/// Days above 0 are the whole age: the collected day minus that many calendar days, whatever the
/// years say. Days 0 and years above 0: the collected date minus that many calendar years. A time
/// of day on the collected date is not used. No value when both are 0, when there is no
/// collected date, or when the record is too short to hold byte 418.
///
/// The toolchain (`DisaDateOfBirthOrAgeValue`, packages/disalab/src/lib/core.ts:190) read years at
/// 414, days at 416 and hours at 418, and gave the collected date itself with no age. Both are
/// faults; see `docs/fault-catalogue.md`, A2 and A9.
fn dob_or_age(raw: &[char]) -> String {
    if raw.len() <= AGE_DAYS_AT + 1 {
        return String::new();
    }
    let years = raw[AGE_YEARS_AT] as i64 & 0xff;
    let born = match stored_age_days(raw) {
        Some(_) => born_by_age_days(raw),
        None if years > 0 => collected_day(raw).map(|c| js_set(c.year.saturating_sub(years), c.month0, c.day, 0, 0, 0)),
        None => None,
    };
    born.map(|b| mmddyyyy(&b)).unwrap_or_default()
}

/// The collected date, bytes 159 to 164, as `long_datetime` reads it. Callers use its day only.
pub fn collected_day(raw: &[char]) -> Option<Civil> {
    let mut v = substring(raw, 159, 163).to_vec();
    v.extend_from_slice(substring(raw, 163, 165));
    long_datetime(&v).map(|(c, _timed)| c)
}

/// The collected day less the stored days (`stored_age_days`), in calendar days, at midnight: the
/// date of birth the stored days give. None when there are no stored days or no collected date.
pub fn born_by_age_days(raw: &[char]) -> Option<Civil> {
    let days = stored_age_days(raw)?;
    let c = collected_day(raw)?;
    Some(js_set(c.year, c.month0, c.day - days as i64, 0, 0, 0))
}

/// `TXT1DATA`: nothing before character 16 is kept, and a record of 15 characters or fewer
/// has no value. NUL becomes a space and the value is not trimmed.
pub fn text_value(bytes: &[u8]) -> String {
    let data = fix_bytes(&latin1(bytes));
    if data.len() > 15 {
        data[16..].iter().collect()
    } else {
        String::new()
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct AuditRow {
    pub code: String,
    pub user: String,
    pub data: String,
}

/// `AUDTDATA`: code at 19, user at 24, data at 36.
pub fn audit(bytes: &[u8]) -> AuditRow {
    let data = fix_bytes(&latin1(bytes));
    AuditRow { code: fix_text(&data, 19, 24), user: fix_text(&data, 24, 29), data: fix_text(&data, 36, 66) }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Slot {
    pub code: String,
    /// The code the parameter is looked up by: NUL becomes a space, then trim. It differs from
    /// `code` only when a NUL sits inside the code.
    pub lookup_code: String,
    pub type_byte: u32,
    pub entered: bool,
    pub raw: String,
    pub frame: f64,
}

/// `TestDataHeader`: the first 80 characters, NUL kept.
pub fn test_header(bytes: &[u8]) -> Chars {
    substring(&latin1(bytes), 0, 80).to_vec()
}

/// `OrderItem.Parse`, for slot boundaries only. The payload is the record from byte 80,
/// trimmed as one string, so a leading whitespace byte shifts every slot as it does there.
pub fn slots(bytes: &[u8]) -> Vec<Slot> {
    let raw = latin1(bytes);
    let payload: String = substring(&raw, 80, raw.len()).iter().collect();
    let data: Chars = js_trim(&payload).chars().collect();

    let mut out = Vec::new();
    let (mut visited, mut frame, mut start) = (0, 1.0f64, 0usize);
    while start + 12 < data.len() && visited < 50 {
        visited += 1;
        frame += 1.0;
        let code: String = substring(&data, start, start + 5).iter().collect();
        if !is_empty(&code.replace('\0', " ")) {
            out.push(Slot {
                code: js_trim(&js_trim(&code).replace('\0', "")).to_string(),
                lookup_code: js_trim(&code.replace('\0', " ")).to_string(),
                type_byte: data[start + 5] as u32,
                entered: data[start + 6] != '\0',
                raw: substring(&data, start + 7, start + 12).iter().collect(),
                frame,
            });
        }
        start += 12;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A zero-filled buffer with each piece placed at its offset.
    fn rec(len: usize, parts: &[(usize, &[u8])]) -> Vec<u8> {
        let mut b = vec![0u8; len];
        for (at, bytes) in parts {
            b[*at..*at + bytes.len()].copy_from_slice(bytes);
        }
        b
    }

    /// 13/09/2018 as the source stores it: day, month, year low byte, year high byte.
    const D_2018_09_13: [u8; 4] = [13, 9, 0xE2, 0x07];

    #[test]
    fn registration_reads_fields_at_their_offsets() {
        let b = rec(670, &[
            (148, b"A0001"), (420, b"M"), (421, b"LOC01"), (348, b"SMITH,,JOHN"),
            (126, &D_2018_09_13), (132, &[15, 8]),
        ]);
        let r = registration(&b);
        assert_eq!(r.specimen, "A0001");
        assert_eq!(r.sex, "M");
        assert_eq!(r.location, "LOC01");
        assert_eq!(r.name, "SMITH,,JOHN");
        assert_eq!(r.registered, Some("09/13/2018 08:15".to_string()));
    }

    #[test]
    fn every_text_field_comes_from_its_own_offset() {
        let b = rec(670, &[
            (12, b"INNER12345"), (32, b"UNIQUE123"), (66, b"REFNO"), (135, b"RCV"), (139, b"MOD"),
            (148, b"SPEC1"), (174, b"NOTES"), (186, b"U"), (334, b"DIAGN"), (340, b"THER"),
            (348, b"DOE,,JANE"), (393, b"NID12345"), (420, b"F"), (421, b"LOC01"),
            (427, b"FOLDER"), (442, b"WARD1"), (482, b"PAYER"), (507, b"DRID"), (513, b"DR WHO"),
            (548, b"COND1"), (653, b"RECEIPT"),
        ]);
        let r = registration(&b);
        assert_eq!(r.inner_lab_number, "INNER12345");
        assert_eq!(r.unique_id, "UNIQUE123");
        assert_eq!(r.reference_number, "REFNO");
        assert_eq!(r.received_by, "RCV");
        assert_eq!(r.modified_by, "MOD");
        assert_eq!(r.specimen, "SPEC1");
        assert_eq!(r.notes, "NOTES");
        assert_eq!(r.priority, "U");
        assert_eq!(r.diagnosis, "DIAGN");
        assert_eq!(r.therapy, "THER");
        assert_eq!(r.nid, "NID12345");
        assert_eq!(r.sex, "F");
        assert_eq!(r.location, "LOC01");
        assert_eq!(r.folder_number, "FOLDER");
        assert_eq!(r.ward, "WARD1");
        assert_eq!(r.paid_by, "PAYER");
        assert_eq!(r.doctor_code, "DRID");
        assert_eq!(r.doctor, "DR WHO");
        assert_eq!(r.condition, "COND1");
        assert_eq!(r.receipt, "RECEIPT");
    }

    #[test]
    fn a_field_stops_where_its_range_ends() {
        // Location is 421..426, so a sixth character is not part of it.
        let b = rec(670, &[(421, b"LOC012")]);
        assert_eq!(registration(&b).location, "LOC01");
        // Priority is one byte.
        let b = rec(670, &[(186, b"UX")]);
        assert_eq!(registration(&b).priority, "U");
    }

    #[test]
    fn text_fields_turn_nul_and_controls_into_space_and_trim() {
        let b = rec(670, &[(148, &[0, b'A', 7, b'B', 0])]);
        assert_eq!(registration(&b).specimen, "A B");
    }

    #[test]
    fn name_parts_are_split_on_commas_and_not_trimmed() {
        let b = rec(670, &[(348, b"SMITH, MID ,JOHN")]);
        let r = registration(&b);
        assert_eq!(r.surname, "SMITH");
        assert_eq!(r.first_name, "JOHN");
        // Two parts: no first name. No comma: surname only.
        let r = registration(&rec(670, &[(348, b"SMITH,X")]));
        assert_eq!((r.surname.as_str(), r.first_name.as_str()), ("SMITH", ""));
        let r = registration(&rec(670, &[(348, b"CHER")]));
        assert_eq!((r.surname.as_str(), r.first_name.as_str()), ("CHER", ""));
        // The parts keep their inner spaces.
        let r = registration(&rec(670, &[(348, b"A B,,C D")]));
        assert_eq!((r.surname.as_str(), r.first_name.as_str()), ("A B", "C D"));
    }

    #[test]
    fn a_registration_name_keeps_its_middle_part() {
        let parts = |name: &[u8]| {
            let r = registration(&rec(670, &[(348, name)]));
            (r.surname, r.middle_name, r.first_name)
        };
        let t = |a: &str, b: &str, c: &str| (a.to_string(), b.to_string(), c.to_string());
        assert_eq!(parts(b"SMITH,MARY,JANE"), t("SMITH", "MARY", "JANE"));
        assert_eq!(parts(b"A"), t("A", "", ""));
        assert_eq!(parts(b"A,B"), t("A", "B", ""));
        assert_eq!(parts(b"A,,C"), t("A", "", "C"));
        assert_eq!(parts(b"A,B,C,D"), t("A", "B", "C"));
        // Not trimmed, like the other parts.
        assert_eq!(parts(b"SMITH, MID ,JOHN"), t("SMITH", " MID ", "JOHN"));
        assert_eq!(registration(&rec(670, &[])).middle_name, "");
    }

    #[test]
    fn an_empty_name_gives_empty_surname_and_first_name() {
        let r = registration(&rec(670, &[]));
        assert_eq!((r.name.as_str(), r.surname.as_str(), r.first_name.as_str()), ("", "", ""));
    }

    #[test]
    fn registration_lists_ordered_panels_and_skips_blank_slots() {
        let b = rec(670, &[(187, b"HIVVL"), (201, b"CD4  ")]);
        // The slot at 194 is all NUL. The slot at 208 onward is NUL too.
        assert_eq!(registration(&b).ordered_panels, vec!["HIVVL".to_string(), "CD4".to_string()]);
    }

    #[test]
    fn panels_read_twenty_slots_of_seven_bytes() {
        // Slot 19 is the last, at 187 + 19 * 7 = 320. Slot 20 would start at 327 and is ignored.
        let b = rec(670, &[(320, b"LAST1"), (327, b"NOPE1")]);
        assert_eq!(registration(&b).ordered_panels, vec!["LAST1".to_string()]);
    }

    #[test]
    fn a_panel_slot_with_a_control_byte_is_not_blank() {
        // Panels use trim only, not the control-character clean-up of a text field.
        let b = rec(670, &[(187, &[1, 0, 0, 0, 0])]);
        assert_eq!(registration(&b).ordered_panels, vec!["\u{1}".to_string()]);
    }

    #[test]
    fn a_short_registration_gives_empty_fields_and_no_panic() {
        let r = registration(&[1, 2, 3]);
        assert_eq!(r.specimen, "");
        assert!(r.registered.is_none());
        assert!(r.ordered_panels.is_empty());
        assert_eq!(r.dob_age, "");
        assert_eq!(r.raw, vec!['\u{1}', '\u{2}', '\u{3}']);
        for len in [0usize, 80, 126, 400, 669] {
            let r = registration(&vec![0xFFu8; len]);
            assert_eq!(r.raw.len(), len);
        }
    }

    #[test]
    fn raw_keeps_nul() {
        let r = registration(&rec(670, &[(5, b"x")]));
        assert_eq!(r.raw.len(), 670);
        assert_eq!(r.raw[0], '\0');
        assert_eq!(r.raw[5], 'x');
    }

    #[test]
    fn a_registration_with_no_dates_has_none() {
        let r = registration(&rec(670, &[]));
        assert!(r.registered.is_none() && r.received_in_lab.is_none());
        assert!(r.collected.is_none() && r.taken.is_none());
    }

    #[test]
    fn the_four_dates_come_from_their_own_offsets() {
        let b = rec(670, &[
            (126, &D_2018_09_13), (132, &[15, 8]),
            (666, &[1, 2, 0xE2, 0x07]), (154, &[30, 14]),
            (159, &[20, 11, 0xE2, 0x07]), (163, &[5, 9]),
            (615, &[0x5A, 0x7D, 0x37, 0x4E]),
        ]);
        let r = registration(&b);
        assert_eq!(r.registered.as_deref(), Some("09/13/2018 08:15"));
        assert_eq!(r.received_in_lab.as_deref(), Some("02/01/2018 14:30"));
        assert_eq!(r.collected.as_deref(), Some("11/20/2018 09:05"));
        assert_eq!(r.taken.as_deref(), Some("01/23/2019 15:42"));
    }

    #[test]
    fn a_minute_of_0x20_is_real_data_in_a_date_but_not_in_text() {
        // Dates read the raw bytes. Minute 0x20 is 32 minutes past the hour.
        let b = rec(670, &[(126, &D_2018_09_13), (132, &[0x20, 8])]);
        assert_eq!(registration(&b).registered.as_deref(), Some("09/13/2018 08:32"));
        // A day of 0x20 is day 32, which rolls into the next month: 13 Sept + ... = 2 Oct.
        let b = rec(670, &[(126, &[0x20, 9, 0xE2, 0x07]), (132, &[15, 8])]);
        assert_eq!(registration(&b).registered.as_deref(), Some("10/02/2018 08:15"));
    }

    #[test]
    fn dob_age_takes_the_years_or_the_days_off_the_collected_date() {
        let collected = [(159, &[1u8, 3, 0xE4, 7][..]), (163, &[0, 10][..])];
        let mut parts = collected.to_vec();
        parts.push((414, &[1]));
        assert_eq!(registration(&rec(670, &parts)).dob_age, "03/01/2019");
        // Two days back from 1 March 2020 is 28 February.
        let mut parts = collected.to_vec();
        parts.push((417, &[2]));
        assert_eq!(registration(&rec(670, &parts)).dob_age, "02/28/2020");
        // Years and days at once: the days are the whole age, so the year is not taken off too.
        let mut parts = collected.to_vec();
        parts.extend_from_slice(&[(414, &[1]), (417, &[2])]);
        assert_eq!(registration(&rec(670, &parts)).dob_age, "02/28/2020");
        // No age: no date of birth (the toolchain gives the collected date itself).
        assert_eq!(registration(&rec(670, &collected)).dob_age, "");
    }

    #[test]
    fn a_damaged_collected_date_prints_its_year_with_no_padding() {
        // The bytes at 159 to 164, and the age in years at 414.
        let cases: [(&[u8], u8, &str, &str); 3] = [
            (&[0x0F, 0x06, 0xDE, 0x4E, 0x1E, 0x0A], 30, "06/15/20190 10:30", "06/15/20160"),
            (&[0xFF; 6], 1, "11/10/65556 15:15", "11/10/65555"),
            (&[0x0F, 0x06, 0xDB, 0x00, 0x1E, 0x0A], 1, "06/15/219 10:30", "06/15/218"),
        ];
        for (bytes, years, collected, dob_age) in cases {
            let r = registration(&rec(670, &[(159, bytes), (414, &[years])]));
            assert_eq!(r.collected.as_deref(), Some(collected));
            assert_eq!(r.dob_age, dob_age);
        }
    }

    #[test]
    fn dob_age_is_empty_when_there_is_no_collected_time() {
        assert_eq!(registration(&rec(670, &[(414, &[5])])).dob_age, "");
    }

    #[test]
    fn dob_age_does_not_change_the_collected_field() {
        let b = rec(670, &[(159, &[1, 3, 0xE4, 7]), (163, &[0, 10]), (414, &[1])]);
        assert_eq!(registration(&b).collected.as_deref(), Some("03/01/2020 10:00"));
    }

    #[test]
    fn a_registration_date_with_a_zero_time_is_kept_in_all_three_fields() {
        // Collected at 159..163 with its time at 163..165, received in lab at 666..670 with its
        // time at 154..156, registered at 126..130 with its time at 132..134. Every time is 0, 0.
        let b = rec(670, &[(159, &[20, 11, 0xE2, 0x07]), (666, &[1, 2, 0xE2, 0x07]), (126, &D_2018_09_13)]);
        let r = registration(&b);
        assert_eq!(r.collected.as_deref(), Some("11/20/2018"));
        assert_eq!(r.received_in_lab.as_deref(), Some("02/01/2018"));
        assert_eq!(r.registered.as_deref(), Some("09/13/2018"));
        // Each field on its own, so one field cannot borrow another's bytes.
        let r = registration(&rec(670, &[(159, &[20, 11, 0xE2, 0x07])]));
        assert_eq!(r.collected.as_deref(), Some("11/20/2018"));
        assert!(r.received_in_lab.is_none() && r.registered.is_none());
        let r = registration(&rec(670, &[(666, &[1, 2, 0xE2, 0x07])]));
        assert_eq!(r.received_in_lab.as_deref(), Some("02/01/2018"));
        assert!(r.collected.is_none() && r.registered.is_none());
        let r = registration(&rec(670, &[(126, &D_2018_09_13)]));
        assert_eq!(r.registered.as_deref(), Some("09/13/2018"));
        assert!(r.collected.is_none() && r.received_in_lab.is_none());
    }

    const D_2019_03_04: [u8; 4] = [4, 3, 0xE3, 0x07];

    #[test]
    fn a_registration_date_with_a_zero_time_prints_with_no_time() {
        // Collected at 159..163 with its time at 163..165, received in lab at 666..670 with its
        // time at 154..156, registered at 126..130 with its time at 132..134.
        let fields = |r: &Registration| (r.collected.clone(), r.received_in_lab.clone(), r.registered.clone());
        let some = |s: &str| Some(s.to_string());
        let zero = registration(&rec(670, &[(159, &D_2019_03_04), (666, &D_2019_03_04), (126, &D_2019_03_04)]));
        assert_eq!(fields(&zero), (some("03/04/2019"), some("03/04/2019"), some("03/04/2019")));
        // The same date with the time 10:05: minute 5, hour 10.
        let timed = registration(&rec(670, &[
            (159, &D_2019_03_04), (163, &[5, 10]),
            (666, &D_2019_03_04), (154, &[5, 10]),
            (126, &D_2019_03_04), (132, &[5, 10]),
        ]));
        assert_eq!(fields(&timed), (some("03/04/2019 10:05"), some("03/04/2019 10:05"), some("03/04/2019 10:05")));
        // A minute set and the hour zero is a recorded time: 00:05.
        let r = registration(&rec(670, &[(159, &D_2019_03_04), (163, &[5, 0])]));
        assert_eq!(r.collected.as_deref(), Some("03/04/2019 00:05"));
    }

    #[test]
    fn no_stored_age_gives_no_date_of_birth() {
        let collected = [(159, &[4u8, 3, 0xE3, 0x07][..]), (163, &[0, 10][..])];
        // Collected 03/04/2019 10:00 and bytes 414, 417 and 418 zero: no date of birth.
        let r = registration(&rec(670, &collected));
        assert_eq!(r.collected.as_deref(), Some("03/04/2019 10:00"));
        assert_eq!(r.dob_age, "");
        // An age of 30 years still gives a date of birth.
        let mut parts = collected.to_vec();
        parts.push((414, &[30]));
        assert_eq!(registration(&rec(670, &parts)).dob_age, "03/04/1989");
        // Byte 416 is not part of the age, so it does not count as one.
        let mut parts = collected.to_vec();
        parts.push((416, &[40]));
        assert_eq!(registration(&rec(670, &parts)).dob_age, "");
        // Byte 417 is: 40 days before 4 March 2019 is 23 January.
        let mut parts = collected.to_vec();
        parts.push((417, &[40]));
        assert_eq!(registration(&rec(670, &parts)).dob_age, "01/23/2019");
        // A zero-time collected date with no age gives none either.
        let r = registration(&rec(670, &[(159, &[4, 3, 0xE3, 0x07])]));
        assert_eq!(r.collected.as_deref(), Some("03/04/2019"));
        assert_eq!(r.dob_age, "");
    }

    // ---- the age: years at 414, whole days at 417 and 418 ----

    /// Collected 03/04/2019 10:00 with the age bytes 414, 416, 417 and 418.
    fn aged(years: u8, b416: u8, b417: u8, b418: u8) -> Vec<u8> {
        rec(670, &[(159, &D_2019_03_04), (163, &[0, 10]), (414, &[years]), (416, &[b416]), (417, &[b417, b418])])
    }

    #[test]
    fn an_age_in_days_is_taken_off_the_collected_date() {
        // 40 + 1 x 256 = 296 days before 4 March 2019 is 12 May 2018.
        assert_eq!(registration(&aged(0, 0, 40, 1)).dob_age, "05/12/2018");
    }

    #[test]
    fn the_days_are_the_whole_age_not_added_to_the_years() {
        // 32 + 3 x 256 = 800 days before 4 March 2019 is 24 December 2016. The 2 years are not
        // taken off as well.
        assert_eq!(registration(&aged(2, 0, 32, 3)).dob_age, "12/24/2016");
    }

    #[test]
    fn a_typed_age_in_years_gives_an_estimated_date() {
        // 205 + 42 x 256 = 10,957 days, 30 years of 365 days and 7 leap days, is 4 March 1989.
        assert_eq!(registration(&aged(30, 0, 205, 42)).dob_age, "03/04/1989");
    }

    #[test]
    fn byte_416_is_not_read() {
        assert_eq!(registration(&aged(0, 10, 0, 0)).dob_age, "");
    }

    #[test]
    fn an_age_of_years_only_keeps_the_calendar_years() {
        // Days 0 and years 2: the calendar years only. Byte 416 does not take off 10 days.
        assert_eq!(registration(&aged(2, 10, 0, 0)).dob_age, "03/04/2017");
    }

    #[test]
    fn a_date_with_no_time_gives_the_same_date_of_birth() {
        let zero_time = rec(670, &[(159, &D_2019_03_04), (417, &[40, 1])]);
        let r = registration(&zero_time);
        assert_eq!(r.collected.as_deref(), Some("03/04/2019"));
        assert_eq!(r.dob_age, "05/12/2018");
        // A time of 00:05 is a recorded time; it does not move the day either.
        let just_after_midnight = rec(670, &[(159, &D_2019_03_04), (163, &[5, 0]), (417, &[40, 1])]);
        assert_eq!(registration(&just_after_midnight).dob_age, "05/12/2018");
    }

    #[test]
    fn a_short_record_gives_no_date_of_birth_from_the_age() {
        // 418 characters: byte 418 is past the end, so the record holds no whole stored age.
        let mut short = aged(2, 0, 40, 0);
        short.truncate(418);
        assert_eq!(registration(&short).dob_age, "");
        let mut short = aged(2, 0, 0, 0);
        short.truncate(418);
        assert_eq!(registration(&short).dob_age, "");
        // One byte more holds byte 418, and the years give the date again.
        let mut long_enough = aged(2, 0, 0, 0);
        long_enough.truncate(419);
        assert_eq!(registration(&long_enough).dob_age, "03/04/2017");
    }

    #[test]
    fn stored_age_days_reads_two_bytes_little_endian() {
        assert_eq!(stored_age_days(&latin1(&aged(0, 0, 40, 1))), Some(296));
        assert_eq!(stored_age_days(&latin1(&aged(0, 0, 0, 1))), Some(256));
        assert_eq!(stored_age_days(&latin1(&aged(0, 0, 0xff, 0xff))), Some(65_535));
        assert_eq!(stored_age_days(&latin1(&aged(30, 9, 0, 0))), None);
        let mut short = aged(0, 0, 40, 1);
        short.truncate(418);
        assert_eq!(stored_age_days(&latin1(&short)), None);
        assert_eq!(stored_age_days(&[]), None);
    }

    #[test]
    fn byte_418_is_the_high_byte_of_the_days() {
        // 256 days before 4 March 2019 is 21 June 2018, whatever the time of day: no hours.
        for time in [[0u8, 0], [0, 10], [0, 3]] {
            let b = rec(670, &[(159, &D_2019_03_04), (163, &time), (418, &[1])]);
            assert_eq!(registration(&b).dob_age, "06/21/2018", "{time:?}");
        }
    }

    /// 80 header bytes, then the given payload.
    fn test_rec(payload: &[u8]) -> Vec<u8> {
        let mut b = vec![0u8; 80];
        b.extend_from_slice(payload);
        b
    }

    /// One 12-byte slot: five code bytes, type, entered flag, five result bytes.
    fn slot(code: &[u8; 5], ty: u8, entered: u8, result: &[u8; 5]) -> Vec<u8> {
        let mut v = code.to_vec();
        v.push(ty);
        v.push(entered);
        v.extend_from_slice(result);
        v
    }

    #[test]
    fn slots_are_twelve_bytes_from_byte_eighty() {
        let mut p = slot(b"HIVVQ", 1, 1, &[1, 2, 3, 4, 5]);
        p.extend(slot(b"RJREA", 3, 0, b"abcde"));
        p.push(b'x'); // the loop needs one more byte after the last slot
        let s = slots(&test_rec(&p));
        assert_eq!(s.len(), 2);
        assert_eq!((s[0].code.as_str(), s[0].type_byte, s[0].entered, s[0].frame), ("HIVVQ", 1, true, 2.0));
        assert_eq!(s[0].raw, "\u{1}\u{2}\u{3}\u{4}\u{5}");
        assert_eq!((s[1].code.as_str(), s[1].type_byte, s[1].entered, s[1].frame), ("RJREA", 3, false, 3.0));
        assert_eq!(s[1].raw, "abcde");
    }

    #[test]
    fn the_last_slot_is_skipped_when_it_ends_exactly_at_the_end() {
        let mut p = slot(b"HIVVQ", 1, 1, b"abcde");
        p.extend(slot(b"RJREA", 3, 1, b"vwxyz"));
        // 80 + 24 bytes: the second slot ends at the end, and 12 + 12 < 24 is false.
        let s = slots(&test_rec(&p));
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].code, "HIVVQ");
    }

    #[test]
    fn a_blank_slot_is_skipped_but_still_advances_the_frame() {
        let mut p = slot(b"HIVVQ", 1, 1, b"abcde");
        p.extend(vec![0u8; 12]); // blank code
        p.extend(slot(b"RJREA", 3, 1, b"vwxyz"));
        p.push(b'x');
        let s = slots(&test_rec(&p));
        assert_eq!(s.iter().map(|x| (x.code.as_str(), x.frame)).collect::<Vec<_>>(), vec![("HIVVQ", 2.0), ("RJREA", 4.0)]);
    }

    #[test]
    fn a_code_of_spaces_and_nul_is_blank_too() {
        let mut p = slot(b"HIVVQ", 1, 1, b"abcde");
        p.extend(slot(&[b' ', 0, b' ', 0, b' '], 1, 1, b"abcde"));
        p.extend(slot(b"RJREA", 3, 1, b"vwxyz"));
        p.push(b'x');
        let s = slots(&test_rec(&p));
        assert_eq!(s.len(), 2);
        assert_eq!(s[1].frame, 4.0);
    }

    #[test]
    fn a_payload_that_starts_with_a_whitespace_byte_shifts_as_the_toolchain_does() {
        // Byte 80 is a space, then a slot. The toolchain trims the whole payload, so the slot is
        // read one byte late: the same as if the space were not there.
        let mut p = vec![0x20u8];
        p.extend(slot(b"HIVVQ", 1, 1, b"abcde"));
        p.push(b'x');
        let shifted = slots(&test_rec(&p));
        let mut q = slot(b"HIVVQ", 1, 1, b"abcde");
        q.push(b'x');
        assert_eq!(shifted, slots(&test_rec(&q)));
        assert_eq!(shifted.len(), 1);
        assert_eq!(shifted[0].code, "HIVVQ");
        // Tab, line feed and a no-break space are whitespace to JavaScript as well.
        for lead in [vec![9u8], vec![10, 13], vec![0xA0]] {
            let mut p = lead;
            p.extend(slot(b"HIVVQ", 1, 1, b"abcde"));
            p.push(b'x');
            assert_eq!(slots(&test_rec(&p)), shifted);
        }
    }

    #[test]
    fn a_leading_nul_is_not_whitespace_and_does_not_shift() {
        // The code bytes are NUL, H, I, V, V. NUL is not whitespace to JavaScript, so the slot
        // starts where it does and the code loses only the NUL.
        let mut p = slot(&[0, b'H', b'I', b'V', b'V'], 1, 1, b"abcde");
        p.push(b'x');
        let s = slots(&test_rec(&p));
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].code, "HIVV");
        assert_eq!((s[0].type_byte, s[0].raw.as_str()), (1, "abcde"));
    }

    #[test]
    fn the_lookup_code_keeps_an_inner_nul_as_a_space() {
        let mut p = slot(&[b'A', 0, b'B', b' ', 0], 5, 1, b"abcde");
        p.push(b'x');
        let s = slots(&test_rec(&p));
        assert_eq!((s[0].code.as_str(), s[0].lookup_code.as_str()), ("AB", "A B"));
        let mut p = slot(&[0, b'H', b'I', b'V', b'V'], 1, 1, b"abcde");
        p.push(b'x');
        assert_eq!(slots(&test_rec(&p))[0].lookup_code, "HIVV");
    }

    #[test]
    fn the_code_drops_nul_and_edge_whitespace() {
        let mut p = slot(&[b'A', 0, b'B', b' ', 0], 5, 1, b"abcde");
        p.push(b'x');
        let s = slots(&test_rec(&p));
        assert_eq!(s[0].code, "AB");
        assert_eq!(s[0].type_byte, 5);
    }

    #[test]
    fn the_raw_result_keeps_nul_and_the_entered_flag_is_a_nul_test() {
        let mut p = slot(b"HIVVQ", 2, 0, &[0, 0, 0x80, 0x3F, 0]);
        p.extend(slot(b"RJREA", 2, 0x20, &[0, 0, 0, 0, 0]));
        p.push(b'x');
        let s = slots(&test_rec(&p));
        assert_eq!(s[0].raw, "\0\0\u{80}?\0");
        assert!(!s[0].entered);
        assert!(s[1].entered); // 0x20 is not NUL
    }

    #[test]
    fn at_most_fifty_slots_are_visited() {
        let mut p = Vec::new();
        for _ in 0..60 {
            p.extend(slot(b"ABCDE", 1, 1, b"abcde"));
        }
        let s = slots(&test_rec(&p));
        assert_eq!(s.len(), 50);
        assert_eq!(s.last().unwrap().frame, 51.0);
    }

    #[test]
    fn a_test_record_of_eighty_bytes_has_no_slots() {
        assert!(slots(&[0u8; 80]).is_empty());
        assert!(slots(&[]).is_empty());
        assert!(slots(&[0xFFu8; 79]).is_empty());
        assert!(slots(&[b'a'; 90]).is_empty()); // 10 payload bytes is under one slot
    }

    #[test]
    fn the_test_header_is_the_first_eighty_characters() {
        let b: Vec<u8> = (0..100u8).collect();
        let h = test_header(&b);
        assert_eq!(h.len(), 80);
        assert_eq!(h[0], '\0');
        assert_eq!(h[79], '\u{4f}');
        assert_eq!(test_header(&[1, 2, 3]).len(), 3);
        assert!(test_header(&[]).is_empty());
    }

    #[test]
    fn text_value_starts_at_sixteen_and_is_empty_for_a_short_record() {
        assert_eq!(text_value(&[b'x'; 15]), "");
        assert_eq!(text_value(&[b'x'; 16]), "");
        assert_eq!(text_value(&[]), "");
        let mut b = vec![b'x'; 15];
        b.push(b'R'); // byte 15 is the reference, not part of the value
        b.extend_from_slice(b"result");
        assert_eq!(text_value(&b), "result");
    }

    #[test]
    fn text_value_turns_nul_into_space_and_does_not_trim() {
        let mut b = vec![0u8; 16];
        b.extend_from_slice(b" a\0b ");
        assert_eq!(text_value(&b), " a b ");
    }

    #[test]
    fn audit_reads_code_user_and_data() {
        let b = rec(70, &[(19, b"LOGIN"), (24, b"JDOE "), (36, b"some audit data")]);
        let a = audit(&b);
        assert_eq!(a.code, "LOGIN");
        assert_eq!(a.user, "JDOE");
        assert_eq!(a.data, "some audit data");
        // Data stops at 66.
        let b = rec(80, &[(36, &[b'd'; 40])]);
        assert_eq!(audit(&b).data.len(), 30);
    }

    #[test]
    fn audit_of_a_short_record_is_empty() {
        for b in [&[][..], &[1, 2, 3][..], &[0u8; 80][..]] {
            assert_eq!(audit(b), AuditRow { code: String::new(), user: String::new(), data: String::new() });
        }
    }
}
