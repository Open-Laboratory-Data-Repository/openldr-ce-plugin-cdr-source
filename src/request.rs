//! One decoded request, joined from the rows CE copied for one key.
//!
//! This is the toolchain's `SpecimenRecpt.Fetch`, with `REGDAT4.Init`, `TESTDATA` and
//! `OrderItem.Parse` inside it, and the ward lookup of `WardDictResolver`. Where the toolchain
//! runs a query per lookup, this reads the page's rows and the dictionaries in memory.

use crate::dates::{ddmmyyyy, long_date, Civil};
use crate::dict::Dictionaries;
use crate::records::{
    audit, born_by_age_days, collected_day, registration, slots, stored_age_days, test_header, text_value, AuditRow, Registration, Slot,
};
use crate::sqlcmp::sql_key;
use crate::text::{base64_decode, is_empty, is_icd10_shaped, js_trim, Chars};
use serde_json::{json, Map, Value};
use std::collections::HashMap;

/// One detail's rows, grouped by `sql_key(__key)`, each group in arrival order.
type KeyGroups<'a> = HashMap<String, Vec<&'a Map<String, Value>>>;

/// The detail rows of one page, as `import_map` receives them, grouped by key once.
pub struct PageRows<'a> {
    /// Per detail: the rows of each key, keyed by `sql_key(__key)`, in arrival order.
    /// Lookup order never reaches the output, because each key's rows stay in a `Vec`.
    groups: HashMap<&'a str, KeyGroups<'a>>,
}

impl<'a> PageRows<'a> {
    pub fn new(rows: &'a Value) -> PageRows<'a> {
        let mut groups = HashMap::new();
        if let Value::Object(details) = rows {
            for (name, list) in details {
                let Value::Array(list) = list else { continue };
                let mut by_key: KeyGroups<'a> = HashMap::new();
                for row in list.iter().filter_map(Value::as_object) {
                    if row.contains_key("__key") {
                        by_key.entry(sql_key(&text(row, "__key"))).or_default().push(row);
                    }
                }
                groups.insert(name.as_str(), by_key);
            }
        }
        PageRows { groups }
    }

    /// The rows of `detail` whose `__key` SQL Server would call equal to `key`, in the order
    /// they arrived. A missing detail, or a row that is not an object, gives nothing.
    pub fn of(&self, detail: &str, key: &str) -> &[&'a Map<String, Value>] {
        self.groups
            .get(detail)
            .and_then(|by_key| by_key.get(&sql_key(key)))
            .map_or(&[], Vec::as_slice)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum ItemValue {
    Text(String),
    Number(f64),
    /// A numeric result whose four bytes are NaN or infinite. JSON has no such number, so the
    /// request writes it as null. The float is kept: an observation prints it as `NaN`,
    /// `Infinity` or `-Infinity`, as JavaScript does.
    NotFinite(f64),
}

#[derive(Debug, Clone, PartialEq)]
pub struct ResultItem {
    pub code: String,
    pub type_byte: u32,
    pub value: ItemValue,
    pub raw_value: String,
    pub description: Option<String>,
    pub resulted: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TestRun {
    pub datestamp: Option<String>,
    /// The row's `LABNO` exactly as stored.
    pub lab_no: String,
    pub test_code: String,
    pub test_index: f64,
    pub header: Chars,
    pub items: Vec<ResultItem>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Facility {
    pub code: String,
    pub name: String,
    pub region: String,
    pub district: String,
    pub postal_address: String,
    pub street: String,
}

/// Every value of the toolchain's `SpecimenRecpt`. `Amount` is not held: the toolchain always
/// sets it to null.
#[derive(Debug, Clone, PartialEq)]
pub struct Request {
    pub lab_number: String,
    pub inner_lab_number: Option<String>,
    pub reference_number: Option<String>,
    pub unique_id: Option<String>,
    pub nid: Option<String>,
    pub facility: Facility,
    pub ward_clinic: Option<String>,
    pub folder_no: Option<String>,
    pub last_name: Option<String>,
    pub middle_name: Option<String>,
    pub first_name: Option<String>,
    pub sex: Option<String>,
    pub phone: Option<String>,
    pub work: Option<String>,
    pub mobile: Option<String>,
    pub email: Option<String>,
    pub address: Option<String>,
    pub icd10: Option<String>,
    pub therapy: Option<String>,
    pub therapy_text: Option<String>,
    pub notes: Option<String>,
    pub notes_text: Option<String>,
    pub clinical_diagnosis: Option<String>,
    pub clinical_diagnosis_text: Option<String>,
    pub specimen: Option<String>,
    pub specimen_info: Option<String>,
    pub condition: Option<String>,
    pub taken: Option<String>,
    pub taken_by: Option<String>,
    pub collected: Option<String>,
    pub collected_by: Option<String>,
    pub received_in_lab: Option<String>,
    pub received_in_lab_by: Option<String>,
    pub registered: Option<String>,
    pub priority: Option<String>,
    pub registered_by: Option<String>,
    pub registration_blob: Chars,
    pub doctor_code: Option<String>,
    pub doctor: Option<String>,
    pub doctor_phone: Option<String>,
    pub doctor_fax: Option<String>,
    pub doctor_mobile: Option<String>,
    pub doctor_email: Option<String>,
    pub receipt: Option<String>,
    pub paid_by: Option<String>,
    pub dob_age: Option<String>,
    /// True when `dob_age` was worked out from the registration's stored age, false when it came
    /// from a birth row or is empty. Not printed: the request stage keeps the old tool's keys.
    pub dob_from_age: bool,
    /// Set when the birth rows give two or more dates and the stored age confirms none of them.
    /// Not printed. The audit reads it.
    pub birth_dates_disagree: Option<BirthDatesDisagree>,
    pub test_orders: Vec<String>,
    pub test_runs: Vec<TestRun>,
    /// `WardDictResolver.resolve` for this facility and ward.
    pub ward_resolved: Option<String>,
    /// The frame 11 text, set only when it is clinical information (not blank, not code-shaped).
    /// Not printed. The check compares it with v1's clinical information on its own.
    pub frame_11_clinical: Option<String>,
    /// The frame 12 text, set only beside a clinical frame 11 text and when not blank. Not
    /// printed. The check compares it with v1's clinical information on its own.
    pub frame_12_clinical: Option<String>,
}

/// The birth dates of a request whose stored age confirms none of them: each distinct date as
/// `YYYY-MM-DD`, earliest first, and the stored age in days (`stored_age_days`), none when 0 or
/// when the record is too short to hold it.
#[derive(Debug, Clone, PartialEq)]
pub struct BirthDatesDisagree {
    pub dates: Vec<String>,
    pub age_days: Option<u32>,
}

// ---- columns ----

/// A text column. Null, missing and other types read as empty text. A number reads as its digits.
fn text(row: &Map<String, Value>, name: &str) -> String {
    match row.get(name) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

/// A datetime column: text with no zone, or nothing.
fn datetime(row: &Map<String, Value>, name: &str) -> Option<String> {
    row.get(name).and_then(Value::as_str).map(str::to_string)
}

/// A number column. Anything else is NaN, which equals nothing.
fn number(row: &Map<String, Value>, name: &str) -> f64 {
    row.get(name).and_then(Value::as_f64).unwrap_or(f64::NAN)
}

fn bytes(row: &Map<String, Value>, name: &str) -> Vec<u8> {
    match row.get(name) {
        Some(Value::String(s)) => base64_decode(s),
        _ => Vec::new(),
    }
}

/// `Core.IsNullOrEmpty(x) ? null : x`.
fn non_empty(s: String) -> Option<String> {
    if is_empty(&s) {
        None
    } else {
        Some(s)
    }
}

fn non_empty_opt(s: Option<String>) -> Option<String> {
    s.and_then(non_empty)
}

/// A `Date` the toolchain prints with `JSON.stringify`: the zone-less text plus `Z`.
fn as_utc(s: &str) -> String {
    format!("{s}Z")
}

/// The day of a birth row's `DOBDATE`, `YYYY-MM-DDTHH:MM:SS.mmm`, printed by `birth_text` as
/// `MM/DD/YYYY`: the form a registration's own date of birth has. The date is read from the text,
/// so no zone can move the day. Text that does not start with such a date, month 1 to 12 and day 1
/// to 31, gives None. Dropping the time means the audit's one-day test runs from midnight of the
/// birth date.
fn birth_day(s: &str) -> Option<Day> {
    let b = s.as_bytes();
    let digits = |from: usize, to: usize| -> Option<i64> {
        let part = b.get(from..to)?;
        part.iter().all(u8::is_ascii_digit).then(|| part.iter().fold(0, |n, d| n * 10 + i64::from(d - b'0')))
    };
    let (year, month, day) = (digits(0, 4)?, digits(5, 7)?, digits(8, 10)?);
    if b[4] != b'-' || b[7] != b'-' || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    Some((year, month, day))
}

/// A calendar day as year, month and day, compared as numbers.
type Day = (i64, i64, i64);

/// A birth day as a registration's own date of birth reads: `MM/DD/YYYY`.
fn birth_text((year, month, day): Day) -> String {
    format!("{month:02}/{day:02}/{year:04}")
}

/// `Core.DateOnlyIso`: `YYYY-MM-DD` with the year not padded. Text that is not a date gives None.
#[cfg(test)]
fn date_only(s: &str) -> Option<String> {
    taken_day(s).map(taken_text)
}

/// A taken day as `Core.DateOnlyIso` writes it. Its month and day were two digits each in the
/// text, so they print back as they were.
fn taken_text((year, month, day): Day) -> String {
    format!("{year}-{month:02}-{day:02}")
}

/// The day `Core.DateOnlyIso` reads, or None.
fn taken_day(s: &str) -> Option<Day> {
    let mut parts = s.splitn(3, '-');
    let year: i64 = parts.next()?.parse().ok()?;
    let month = parts.next()?;
    let day = parts.next()?.get(0..2)?;
    if month.len() != 2 || !month.bytes().chain(day.bytes()).all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((year, month.parse().ok()?, day.parse().ok()?))
}

/// The distinct days `read` gives for `column` of `rows`, earliest first. A row it reads no day
/// from is skipped.
fn distinct_days(rows: &[&Map<String, Value>], column: &str, read: fn(&str) -> Option<Day>) -> Vec<Day> {
    let mut days: Vec<Day> = rows.iter().filter_map(|r| datetime(r, column)).filter_map(|s| read(&s)).collect();
    days.sort_unstable();
    days.dedup();
    days
}

fn is_day(c: &Civil, (year, month, day): Day) -> bool {
    (c.year, c.month0 + 1, c.day) == (year, month, day)
}

/// The birth day of a request and, when its stored age confirms none of two or more, what the
/// audit notes. One distinct day is taken as it is. Of two or more, the first whose day is the
/// collected day less the stored days (`born_by_age_days`), else the earliest. No day: none.
fn choose_birth_day(days: &[Day], raw: &[char]) -> (Option<Day>, Option<BirthDatesDisagree>) {
    match days {
        [] => (None, None),
        [one] => (Some(*one), None),
        many => {
            let by_age = born_by_age_days(raw);
            if let Some(d) = many.iter().find(|&&d| by_age.as_ref().is_some_and(|c| is_day(c, d))) {
                return (Some(*d), None);
            }
            let dates = many.iter().map(|(y, m, d)| format!("{y:04}-{m:02}-{d:02}")).collect();
            (Some(many[0]), Some(BirthDatesDisagree { dates, age_days: stored_age_days(raw) }))
        }
    }
}

/// The taken day the index gives: the first on the collected day, else the earliest.
fn choose_taken_day(days: &[Day], raw: &[char]) -> Option<Day> {
    let collected = collected_day(raw);
    days.iter().find(|&&d| collected.as_ref().is_some_and(|c| is_day(c, d))).or(days.first()).copied()
}

// ---- text rows ----

struct TextRow {
    test_code: String,
    test_index: f64,
    frame: f64,
    value: String,
}

/// The values `REGDAT4.Init` takes from text rows. `None` means the toolchain never set it.
#[derive(Default)]
struct RegistrationTexts {
    collected_by: Option<String>,
    taken_by: Option<String>,
    received_in_lab_by: Option<String>,
    phone: Option<String>,
    work: Option<String>,
    mobile: Option<String>,
    email: Option<String>,
    doctor_mobile: Option<String>,
    doctor_email: Option<String>,
    doctor_phone: Option<String>,
    doctor_fax: Option<String>,
    postal: [Option<String>; 3],
    notes: Option<String>,
    therapy: Option<String>,
    diagnosis: Option<String>,
    /// The text of frame 11: an ICD-10 code or clinical information (`clinical_texts`).
    frame_11: Option<String>,
    specimen: Option<String>,
}

/// Sets `slot` only when the toolchain would: when the item exists.
fn set(slot: &mut Option<String>, v: Option<String>) {
    if v.is_some() {
        *slot = v;
    }
}

/// `REGDAT4.Init`: each text row in the order it arrived. A later row for a field wins.
fn registration_texts(texts: &[TextRow]) -> RegistrationTexts {
    const FRAMELESS: &str = ".....";
    let mut f = RegistrationTexts::default();
    for t in texts {
        let items: Vec<&str> = t.value.split('|').collect();
        let item = |i: usize| items.get(i).map(|s| js_trim(s).to_string());
        let whole = || Some(js_trim(&t.value).to_string());
        let frameless = t.test_code == FRAMELESS;
        // A frame that is not a whole number matches no rule, as `===` against one would.
        let frame = if t.frame.fract() == 0.0 && t.frame.abs() < 1e9 { t.frame as i64 } else { -1 };
        match frame {
            63 => {
                set(&mut f.collected_by, item(0));
                set(&mut f.taken_by, item(1));
                set(&mut f.received_in_lab_by, item(2));
            }
            61 => {
                set(&mut f.phone, item(0));
                set(&mut f.work, item(1));
                set(&mut f.mobile, item(2));
                set(&mut f.email, item(3));
            }
            53 => {
                set(&mut f.doctor_mobile, item(2));
                set(&mut f.doctor_email, item(3));
            }
            52 => {
                set(&mut f.doctor_phone, item(2));
                set(&mut f.doctor_fax, item(4));
            }
            48 | 49 if frameless => f.postal[2] = whole(),
            47 if frameless => f.postal[1] = whole(),
            46 if frameless => f.postal[0] = whole(),
            31 if frameless => f.notes = whole(),
            21 if frameless => f.therapy = whole(),
            12 if frameless => f.diagnosis = whole(),
            11 if frameless => f.frame_11 = whole(),
            1 if frameless => f.specimen = whole(),
            _ => {}
        }
    }
    f
}

/// The texts of frame 11 and frame 12, each trimmed, as the request holds them.
struct ClinicalTexts {
    icd10: Option<String>,
    diagnosis_text: Option<String>,
    /// The frame 11 text when it is clinical information, and the frame 12 text beside it when
    /// not blank. Else none.
    frame_11_clinical: Option<String>,
    frame_12_clinical: Option<String>,
}

/// Frame 11 is clinical information, and an ICD-10 code only when it is code-shaped
/// (`is_icd10_shaped`). A clinical text comes first, then `; ` and the frame 12 text when that is
/// not blank, as the source orders its frames. A blank frame 11 gives no code and adds nothing to
/// the frame 12 text: its `ICD10` is the empty text it printed before. Frame 12 is otherwise as
/// it was.
fn clinical_texts(frame_11: Option<String>, frame_12: Option<String>) -> ClinicalTexts {
    match frame_11 {
        Some(t) if !is_empty(&t) && !is_icd10_shaped(&t) => {
            let beside = frame_12.filter(|d| !is_empty(d));
            let diagnosis_text = Some(match &beside {
                Some(d) => format!("{t}; {d}"),
                None => t.clone(),
            });
            ClinicalTexts { icd10: None, diagnosis_text, frame_11_clinical: Some(t), frame_12_clinical: beside }
        }
        icd10 => ClinicalTexts { icd10, diagnosis_text: frame_12, frame_11_clinical: None, frame_12_clinical: None },
    }
}

/// The three postal lines, each trimmed and ended with CRLF. None when all three are empty.
fn address(postal: &[Option<String>; 3]) -> Option<String> {
    fn line(p: &Option<String>) -> Option<&str> {
        p.as_deref().filter(|s| !is_empty(s))
    }
    if postal.iter().all(|p| line(p).is_none()) {
        return None;
    }
    let mut out = String::new();
    for p in postal {
        if let Some(s) = line(p) {
            out.push_str(js_trim(s));
        }
        out.push_str("\r\n");
    }
    Some(out)
}

// ---- result items ----

/// `BitConverter.ToSingle`: the first four UTF-16 units, each cut to a byte, as a little-endian
/// float. A missing unit is 0.
fn to_single(s: &str) -> f64 {
    let mut b = [0u8; 4];
    for (i, unit) in s.encode_utf16().take(4).enumerate() {
        b[i] = (unit & 0xff) as u8;
    }
    f32::from_le_bytes(b) as f64
}

/// `OrderItem.Parse` for one slot, then the `OrderItem` constructor.
fn result_item(slot: &Slot, run: &TestRun, texts: &[TextRow], dict: &Dictionaries) -> ResultItem {
    let mut result = slot.raw.clone();
    let mut description = None;
    if !is_empty(&run.test_code) {
        if let Some(p) = dict.parameter(&slot.lookup_code) {
            description = Some(p.description.clone());
            let code = sql_key(&run.test_code);
            let text_row = texts
                .iter()
                .find(|t| sql_key(&t.test_code) == code && t.test_index == run.test_index && t.frame == slot.frame);
            match text_row {
                Some(t) if !is_empty(&t.value) => {
                    result = t.value.split('\u{ba}').next().unwrap_or("").to_string();
                }
                _ => {
                    // A numeric result (type 1 or 2) is read from its own bytes, never looked up
                    // as a comment code: see `docs/fault-catalogue.md`, A20.
                    let numeric = slot.type_byte == 1 || slot.type_byte == 2;
                    if !numeric && p.context != -1 && !is_empty(&result) && !is_empty(&result.replace('\0', " ")) {
                        let code = js_trim(&result).replace('\0', "");
                        if let Some(d) = dict.comment(p.context, &code) {
                            if !is_empty(d) {
                                result = d.to_string();
                            }
                        }
                    }
                }
            }
        }
    }

    let ty = slot.type_byte;
    let value_text = js_trim(&result.replace('\0', "")).to_string();
    let has_value = !is_empty(&value_text);
    let numeric = ty == 1 || ty == 2;
    let resulted = if numeric { has_value || slot.entered } else { has_value };
    let raw_value = slot.raw.replace('\0', "");

    let mut value = ItemValue::Text(value_text);
    if numeric && resulted {
        // Kept on purpose: when a text row replaced the result, its first four characters are
        // read as the float, as the toolchain does. A comment never replaces a numeric result.
        let f = to_single(&result);
        value = if f.is_finite() { ItemValue::Number(f) } else { ItemValue::NotFinite(f) };
    }
    if ty == 7 && resulted {
        let raw: Chars = raw_value.chars().collect();
        if raw.len() >= 4 {
            if let Some(c) = long_date(&raw[0..4]) {
                value = ItemValue::Text(ddmmyyyy(&c));
            }
        }
    }

    ResultItem { code: slot.code.clone(), type_byte: ty, value, raw_value, description, resulted }
}

// ---- the join ----

/// The surname, middle name and first name from the newest audit row with code WS203 and data.
/// A part the row does not hold is `None`.
fn audit_name(mut rows: Vec<(Option<String>, AuditRow)>) -> (Option<String>, Option<String>, Option<String>) {
    // Newest DATESTAMP first. A null sorts last, as SQL Server sorts it in DESC. The sort is
    // stable, so ties keep the order the copy delivered.
    rows.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, a) in rows {
        if a.code == "WS203" && !is_empty(&a.data) {
            let names: Vec<&str> = a.data.split(',').collect();
            let part = |i: usize| names.get(i).map(|s| s.to_string());
            return (part(0), part(1), part(2));
        }
    }
    (None, None, None)
}

fn facility(reg: &Registration, dict: &Dictionaries) -> Facility {
    let bare = || Facility {
        code: reg.location.clone(),
        name: String::new(),
        region: String::new(),
        district: String::new(),
        postal_address: String::new(),
        street: String::new(),
    };
    if is_empty(&reg.location) {
        return bare();
    }
    match dict.location(&reg.location) {
        Some(l) => Facility {
            code: l.code.clone(),
            name: l.description.clone(),
            street: l.address[0].clone(),
            postal_address: l.address[1].clone(),
            district: l.address[2].clone(),
            region: l.address[3].clone(),
        },
        None => bare(),
    }
}

/// Decodes the request `key` from one page of rows. The only error is a key with no
/// registration row.
pub fn decode_request(key: &str, rows: &PageRows, dict: &Dictionaries) -> Result<Request, &'static str> {
    let reg_row = *rows.of("registration", key).first().ok_or("NO_REGISTRATION")?;
    let reg = registration(&bytes(reg_row, "REGDAT4_STATUS"));
    let lab_number = match reg_row.get("LabNo") {
        Some(Value::String(s)) => s.clone(),
        _ => key.to_string(),
    };

    let texts: Vec<TextRow> = rows
        .of("texts", key)
        .iter()
        .copied()
        .map(|r| TextRow {
            test_code: text(r, "TESTCODE"),
            test_index: number(r, "TESTINDEX"),
            frame: number(r, "FRAMEREF"),
            value: text_value(&bytes(r, "TXT1DATA_STATUS")),
        })
        .collect();
    let t = registration_texts(&texts);
    let clinical = clinical_texts(t.frame_11, t.diagnosis);

    let audit_rows = rows
        .of("audit", key)
        .iter()
        .copied()
        .map(|r| (datetime(r, "DATESTAMP"), audit(&bytes(r, "AUDTDATA_STATUS"))))
        .collect();
    let (audit_last, audit_middle, audit_first) = audit_name(audit_rows);
    let last_name = non_empty_opt(audit_last).or_else(|| non_empty(reg.surname.clone()));
    let middle_name = non_empty_opt(audit_middle).or_else(|| non_empty(reg.middle_name.clone()));
    let first_name = non_empty_opt(audit_first).or_else(|| non_empty(reg.first_name.clone()));

    // Two birth dates and two taken dates: see `docs/fault-catalogue.md`, A10 and A11. The rows
    // arrive ordered by date, but the choice does not depend on their order.
    let (birth_row, birth_dates_disagree) = choose_birth_day(&distinct_days(rows.of("births", key), "DOBDATE", birth_day), &reg.raw);
    let (dob_age, dob_from_age) = match birth_row {
        Some(day) => (Some(birth_text(day)), false),
        None => {
            let from_age = non_empty(reg.dob_age.clone());
            let set = from_age.is_some();
            (from_age, set)
        }
    };

    let taken = non_empty_opt(reg.taken.clone()).or_else(|| {
        choose_taken_day(&distinct_days(rows.of("taken", key), "TAKENDATE", taken_day), &reg.raw).map(taken_text)
    });

    let test_runs = rows
        .of("tests", key)
        .iter()
        .copied()
        .map(|r| {
            let record = bytes(r, "TESTDATA_STATUS");
            let mut run = TestRun {
                datestamp: datetime(r, "DATESTAMP").map(|s| as_utc(&s)),
                lab_no: text(r, "LABNO"),
                test_code: text(r, "TESTCODE"),
                test_index: number(r, "TESTINDEX"),
                header: test_header(&record),
                items: Vec::new(),
            };
            run.items = slots(&record).iter().map(|s| result_item(s, &run, &texts, dict)).collect();
            run
        })
        .collect();

    let facility = facility(&reg, dict);
    let ward_clinic = non_empty(reg.ward.clone());
    let ward_resolved = ward_clinic.as_deref().and_then(|w| dict.ward(&facility.code, w)).map(str::to_string);

    Ok(Request {
        lab_number,
        inner_lab_number: non_empty(reg.inner_lab_number.clone()),
        reference_number: non_empty(reg.reference_number.clone()),
        unique_id: non_empty(reg.unique_id.clone()),
        nid: non_empty(reg.nid.clone()),
        facility,
        ward_clinic,
        folder_no: non_empty(reg.folder_number.clone()),
        last_name,
        middle_name,
        first_name,
        sex: non_empty(reg.sex.clone()),
        phone: t.phone,
        work: t.work,
        mobile: t.mobile,
        email: t.email,
        address: address(&t.postal),
        icd10: clinical.icd10,
        therapy: non_empty(reg.therapy.clone()),
        therapy_text: t.therapy,
        notes: non_empty(reg.notes.clone()),
        notes_text: t.notes,
        clinical_diagnosis: non_empty(reg.diagnosis.clone()),
        clinical_diagnosis_text: clinical.diagnosis_text,
        specimen: non_empty(reg.specimen.clone()),
        specimen_info: t.specimen,
        condition: non_empty(reg.condition.clone()),
        taken,
        taken_by: non_empty_opt(t.taken_by),
        collected: non_empty_opt(reg.collected.clone()),
        collected_by: non_empty_opt(t.collected_by),
        received_in_lab: non_empty_opt(reg.received_in_lab.clone()),
        received_in_lab_by: non_empty_opt(t.received_in_lab_by),
        registered: non_empty_opt(reg.registered.clone()),
        priority: non_empty(reg.priority.clone()),
        registered_by: non_empty(reg.received_by.clone()),
        registration_blob: reg.raw.clone(),
        doctor_code: non_empty(reg.doctor_code.clone()),
        doctor: non_empty(reg.doctor.clone()),
        doctor_phone: t.doctor_phone,
        doctor_fax: t.doctor_fax,
        doctor_mobile: t.doctor_mobile,
        doctor_email: t.doctor_email,
        receipt: non_empty(reg.receipt.clone()),
        paid_by: non_empty(reg.paid_by.clone()),
        dob_age,
        dob_from_age,
        birth_dates_disagree,
        test_orders: reg.ordered_panels.clone(),
        test_runs,
        ward_resolved,
        frame_11_clinical: clinical.frame_11_clinical,
        frame_12_clinical: clinical.frame_12_clinical,
    })
}

// ---- the toolchain's JSON ----

/// A number as `JSON.stringify` writes it: NaN and infinities become null.
pub(crate) fn js_number(f: f64) -> Value {
    if !f.is_finite() {
        Value::Null
    } else if f.fract() == 0.0 && f.abs() < 9_007_199_254_740_992.0 {
        Value::from(f as i64)
    } else {
        serde_json::Number::from_f64(f).map(Value::Number).unwrap_or(Value::Null)
    }
}

fn chars(c: &[char]) -> String {
    c.iter().collect()
}

impl ResultItem {
    fn to_toolchain_json(&self) -> Value {
        let value = match &self.value {
            ItemValue::Text(s) => Value::String(s.clone()),
            ItemValue::Number(f) => js_number(*f),
            ItemValue::NotFinite(_) => Value::Null,
        };
        json!({
            "Type": char::from_u32(self.type_byte).map(String::from).unwrap_or_default(),
            "Code": self.code,
            "Value": value,
            "RawValue": self.raw_value,
            "ResultType": self.type_byte,
            "Description": self.description,
            "IsResulted": self.resulted,
        })
    }
}

impl TestRun {
    fn to_toolchain_json(&self) -> Value {
        json!({
            "DATESTAMP": self.datestamp,
            "LABNO": self.lab_no,
            "TESTCODE": self.test_code,
            "TESTINDEX": js_number(self.test_index),
            "HEADER": { "raw": chars(&self.header) },
            "ORDER": {
                "CODE": self.test_code,
                "ORDERS": self.items.iter().map(ResultItem::to_toolchain_json).collect::<Vec<_>>(),
            },
        })
    }
}

impl Request {
    /// The same keys and values as `JSON.stringify` of the toolchain's `SpecimenRecpt`, plus
    /// `WardClinicResolved`.
    pub fn to_toolchain_json(&self) -> Value {
        let f = &self.facility;
        let s = |v: &Option<String>| json!(v);
        let fields: Vec<(&str, Value)> = vec![
            ("LabNumber", json!(self.lab_number)),
            ("InnerLabNumber", s(&self.inner_lab_number)),
            ("ReferenceNumber", s(&self.reference_number)),
            ("UniqueID", s(&self.unique_id)),
            ("NID", s(&self.nid)),
            ("Facility", json!({
                "Code": f.code, "FacilityName": f.name, "Region": f.region,
                "District": f.district, "PostalAddress": f.postal_address, "Street": f.street,
            })),
            ("WardClinic", s(&self.ward_clinic)),
            ("FolderNo", s(&self.folder_no)),
            ("LastName", s(&self.last_name)),
            ("MiddleName", s(&self.middle_name)),
            ("FirstName", s(&self.first_name)),
            ("Sex", s(&self.sex)),
            ("Phone", s(&self.phone)),
            ("Work", s(&self.work)),
            ("Mobile", s(&self.mobile)),
            ("Email", s(&self.email)),
            ("Address", s(&self.address)),
            ("ICD10", s(&self.icd10)),
            ("Therapy", s(&self.therapy)),
            ("TherapyText", s(&self.therapy_text)),
            ("Notes", s(&self.notes)),
            ("NotesText", s(&self.notes_text)),
            ("ClinicalDiagnosis", s(&self.clinical_diagnosis)),
            ("ClinicalDiagnosisText", s(&self.clinical_diagnosis_text)),
            ("Specimen", s(&self.specimen)),
            ("SpecimenInfo", s(&self.specimen_info)),
            ("Condition", s(&self.condition)),
            ("TakenDateTime", s(&self.taken)),
            ("TakenBy", s(&self.taken_by)),
            ("CollectedDateTime", s(&self.collected)),
            ("CollectedBy", s(&self.collected_by)),
            ("ReceivedInLabDateTime", s(&self.received_in_lab)),
            ("ReceivedInLabBy", s(&self.received_in_lab_by)),
            ("RegisteredDateTime", s(&self.registered)),
            ("Priority", s(&self.priority)),
            ("RegisteredBy", s(&self.registered_by)),
            ("RegistrationBlob", json!(chars(&self.registration_blob))),
            ("DoctorCode", s(&self.doctor_code)),
            ("Doctor", s(&self.doctor)),
            ("DoctorPhone", s(&self.doctor_phone)),
            ("DoctorFax", s(&self.doctor_fax)),
            ("DoctorMobile", s(&self.doctor_mobile)),
            ("DoctorEmail", s(&self.doctor_email)),
            ("Receipt", s(&self.receipt)),
            ("Amount", Value::Null),
            ("PaidBy", s(&self.paid_by)),
            ("DobAge", s(&self.dob_age)),
            ("TestOrders", json!(self.test_orders)),
            ("TestResults", Value::Array(self.test_runs.iter().map(TestRun::to_toolchain_json).collect())),
            ("WardClinicResolved", s(&self.ward_resolved)),
        ];
        Value::Object(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The `birth-row` fixture's request, decoded with its birth rows replaced by `births`.
    fn decoded_with_births(births: Value) -> Request {
        let f: Value = serde_json::from_str(include_str!("../tests/fixtures/birth-row.json")).unwrap();
        let input = &f["input"];
        let mut rows = input["rows"].clone();
        rows["births"] = births;
        let dict = Dictionaries::from_rows(&input["dictionaries"]).unwrap();
        decode_request(input["key"].as_str().unwrap(), &PageRows::new(&rows), &dict).unwrap()
    }

    /// The `registration-text-rows` fixture's request, decoded with the text of its frame 11 and
    /// frame 12 rows replaced. `None` removes that row. The text goes after the row's 16 bytes of
    /// key, padded with NUL to the frame's 96 bytes. Gives (ICD10, ClinicalDiagnosisText) as the
    /// request stage prints them, after checking the request holds the same.
    fn frames(frame_11: Option<&[u8]>, frame_12: Option<&[u8]>) -> (Value, Value) {
        let f: Value = serde_json::from_str(include_str!("../tests/fixtures/registration-text-rows.json")).unwrap();
        let input = &f["input"];
        let mut rows = input["rows"].clone();
        let texts: Vec<Value> = rows["texts"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|r| {
                let text = match (r["TESTCODE"].as_str(), r["FRAMEREF"].as_i64()) {
                    (Some("....."), Some(11)) => frame_11,
                    (Some("....."), Some(12)) => frame_12,
                    _ => return Some(r.clone()),
                };
                let mut b = bytes(r.as_object().unwrap(), "TXT1DATA_STATUS");
                b[16..].fill(0);
                b[16..16 + text?.len()].copy_from_slice(text?);
                let mut r = r.clone();
                r["TXT1DATA_STATUS"] = json!(b64(&b));
                Some(r)
            })
            .collect();
        rows["texts"] = Value::Array(texts);
        let dict = Dictionaries::from_rows(&input["dictionaries"]).unwrap();
        let req = decode_request(input["key"].as_str().unwrap(), &PageRows::new(&rows), &dict).unwrap();
        let j = req.to_toolchain_json();
        assert_eq!(j["ICD10"], json!(req.icd10));
        assert_eq!(j["ClinicalDiagnosisText"], json!(req.clinical_diagnosis_text));
        // Each frame's own text, kept for the check only where frame 11 is clinical information.
        let clinical = req.icd10.is_none() && frame_11.is_some_and(|t| !is_empty(&String::from_utf8_lossy(t)));
        let trimmed = |t: Option<&[u8]>| t.map(|b| js_trim(&String::from_utf8_lossy(b).replace('\0', " ")).to_string()).filter(|t| !t.is_empty());
        let want = if clinical { (trimmed(frame_11), trimmed(frame_12)) } else { (None, None) };
        assert_eq!((req.frame_11_clinical.clone(), req.frame_12_clinical.clone()), want);
        // The request stage prints exactly the keys it printed before.
        let keys = |v: &Value| v.as_object().unwrap().keys().cloned().collect::<Vec<_>>();
        assert_eq!(keys(&j), keys(&f["expected"]["request"]));
        (j["ICD10"].clone(), j["ClinicalDiagnosisText"].clone())
    }

    #[test]
    fn a_free_text_in_frame_11_is_clinical_information() {
        assert_eq!(frames(Some(b"Fever and cough"), None), (Value::Null, json!("Fever and cough")));
    }

    #[test]
    fn a_code_in_frame_11_stays_a_code() {
        assert_eq!(frames(Some(b"A09"), None), (json!("A09"), Value::Null));
    }

    #[test]
    fn a_code_with_a_decimal_stays_a_code() {
        assert_eq!(frames(Some(b"b20.1"), None), (json!("b20.1"), Value::Null));
    }

    #[test]
    fn two_codes_stay_codes() {
        assert_eq!(frames(Some(b"A09, B20.1"), None), (json!("A09, B20.1"), Value::Null));
    }

    #[test]
    fn a_code_and_a_word_are_clinical_information() {
        assert_eq!(frames(Some(b"A09 fever"), None), (Value::Null, json!("A09 fever")));
    }

    #[test]
    fn both_frames_keep_both_texts() {
        assert_eq!(frames(Some(b"Cough"), Some(b"Pneumonia")), (Value::Null, json!("Cough; Pneumonia")));
    }

    #[test]
    fn a_blank_frame_11_gives_nothing() {
        // No code and no clinical text. `ICD10` prints the empty text, as it did before the fix.
        assert_eq!(frames(Some(b"  \0 \0\0  "), None), (json!(""), Value::Null));
    }

    #[test]
    fn frame_12_alone_or_beside_a_code_is_as_before() {
        // A blank frame 12 row is the empty text it was; a frame 11 text then stands alone.
        assert_eq!(frames(Some(b"Cough"), Some(b"  \0 ")), (Value::Null, json!("Cough")));
        assert_eq!(frames(None, Some(b"  \0 ")), (Value::Null, json!("")));
        // Beside a code or a blank frame 11, frame 12 is the diagnosis text as before.
        assert_eq!(frames(Some(b"A09"), Some(b"Pneumonia")), (json!("A09"), json!("Pneumonia")));
        assert_eq!(frames(Some(b" \0 "), Some(b"Pneumonia")), (json!(""), json!("Pneumonia")));
        assert_eq!(frames(None, Some(b" Pneumonia ")), (Value::Null, json!("Pneumonia")));
    }

    fn birth(dob: Value) -> Value {
        json!([{ "__key": "ZZFIX00012", "DOBDATE": dob, "LABNO": "ZZFIX00012" }])
    }

    /// The `audit-corrected-name` fixture's request, decoded with the registration name set to
    /// `name` and its audit rows replaced by one name-correction row per entry of `audit`, oldest
    /// first. The result is (last, middle, first) as the request holds them.
    fn decoded_name(name: &str, audit: &[&str]) -> (Option<String>, Value, Option<String>) {
        let f: Value = serde_json::from_str(include_str!("../tests/fixtures/audit-corrected-name.json")).unwrap();
        let input = &f["input"];
        let mut rows = input["rows"].clone();
        let mut record = bytes(rows["registration"][0].as_object().unwrap(), "REGDAT4_STATUS");
        record[348..392].fill(0);
        record[348..348 + name.len()].copy_from_slice(name.as_bytes());
        rows["registration"][0]["REGDAT4_STATUS"] = json!(b64(&record));
        let template = rows["audit"][2].clone();
        let list: Vec<Value> = audit
            .iter()
            .enumerate()
            .map(|(i, data)| {
                let mut r = template.clone();
                let mut b = bytes(r.as_object().unwrap(), "AUDTDATA_STATUS");
                b[36..66].fill(0);
                b[36..36 + data.len()].copy_from_slice(data.as_bytes());
                r["AUDTDATA_STATUS"] = json!(b64(&b));
                r["DATESTAMP"] = json!(format!("2019-03-{:02}T08:00:00.000", i + 1));
                r
            })
            .collect();
        rows["audit"] = Value::Array(list);
        let dict = Dictionaries::from_rows(&input["dictionaries"]).unwrap();
        let req = decode_request(input["key"].as_str().unwrap(), &PageRows::new(&rows), &dict).unwrap();
        let j = req.to_toolchain_json();
        assert_eq!(j["MiddleName"], json!(req.middle_name));
        (req.last_name, j["MiddleName"].clone(), req.first_name)
    }

    #[test]
    fn the_middle_name_follows_the_same_rule_as_first_and_last() {
        let some = |s: &str| Some(s.to_string());
        // No audit row: all three come from the registration.
        assert_eq!(decoded_name("SMITH,MARY,JANE", &[]), (some("SMITH"), json!("MARY"), some("JANE")));
        // An audit row with all three parts replaces all three.
        assert_eq!(decoded_name("SMITH,MARY,JANE", &["SMITH,ANN,JANE"]), (some("SMITH"), json!("ANN"), some("JANE")));
        assert_eq!(decoded_name("SMITH,MARY,JANE", &["JONES,ANN,KATE"]), (some("JONES"), json!("ANN"), some("KATE")));
        // An audit row with no middle part leaves the middle name to the registration.
        assert_eq!(decoded_name("SMITH,MARY,JANE", &["SMITH,,JANE"]), (some("SMITH"), json!("MARY"), some("JANE")));
        assert_eq!(decoded_name("SMITH,MARY,JANE", &["JONES,,KATE"]), (some("JONES"), json!("MARY"), some("KATE")));
        // A middle part of spaces is no middle name, on either side.
        assert_eq!(decoded_name("SMITH,MARY,JANE", &["SMITH,  ,JANE"]), (some("SMITH"), json!("MARY"), some("JANE")));
        assert_eq!(decoded_name("SMITH,  ,JANE", &[]), (some("SMITH"), Value::Null, some("JANE")));
        assert_eq!(decoded_name("SMITH,,JANE", &["SMITH,  ,JANE"]), (some("SMITH"), Value::Null, some("JANE")));
        // The newest row wins.
        assert_eq!(decoded_name("SMITH,MARY,JANE", &["A,B,C", "D,E,F"]), (some("D"), json!("E"), some("F")));
        // Short and long names.
        assert_eq!(decoded_name("A", &[]), (some("A"), Value::Null, None));
        assert_eq!(decoded_name("A,B", &[]), (some("A"), json!("B"), None));
        assert_eq!(decoded_name("A,,C", &[]), (some("A"), Value::Null, some("C")));
        assert_eq!(decoded_name("A,B,C,D", &[]), (some("A"), json!("B"), some("C")));
        assert_eq!(decoded_name("X", &["A,B"]), (some("A"), json!("B"), None));
        assert_eq!(decoded_name("X", &["A,B,C,D"]), (some("A"), json!("B"), some("C")));
    }

    #[test]
    fn a_birth_row_date_reads_as_month_day_year() {
        let decoded = decoded_with_births(birth(json!("1990-05-06T00:00:00.000")));
        assert_eq!(decoded.dob_age.as_deref(), Some("05/06/1990"));
        assert_eq!(decoded.to_toolchain_json()["DobAge"], json!("05/06/1990"));
        // Two rows are no longer the first row: the fixture stores no days, so nothing confirms
        // either date and the earliest is taken (the tests on two birth dates below).
        let two = json!([
            { "__key": "ZZFIX00012", "DOBDATE": "1991-01-01T00:00:00.000" },
            { "__key": "ZZFIX00012", "DOBDATE": "1990-05-06T00:00:00.000" },
        ]);
        assert_eq!(decoded_with_births(two).dob_age.as_deref(), Some("05/06/1990"));
    }

    // ---- two birth dates and two taken dates ----

    /// Birth rows with these `DOBDATE` values, in this order.
    fn births(dates: &[Value]) -> Value {
        Value::Array(dates.iter().map(|d| json!({ "__key": "ZZFIX00012", "DOBDATE": d, "LABNO": "ZZFIX00012" })).collect())
    }

    fn noted(dates: &[&str], age_days: Option<u32>) -> Option<BirthDatesDisagree> {
        Some(BirthDatesDisagree { dates: dates.iter().map(|d| d.to_string()).collect(), age_days })
    }

    #[test]
    fn the_birth_date_the_stored_age_confirms_is_taken() {
        // Collected 4 March 2019, 300 days stored: 4 March 2019 less 300 days is 8 May 2018
        // (day 63 of 2019, 63 - 300 = -237, day 365 - 237 = 128 of 2018).
        let r = decoded_with_age(births(&[json!("2018-05-08T00:00:00.000"), json!("2017-01-01T00:00:00.000")]), 0, 300);
        assert_eq!(r.dob_age.as_deref(), Some("05/08/2018"));
        assert_eq!(r.birth_dates_disagree, None);
        assert!(!r.dob_from_age);
    }

    #[test]
    fn birth_rows_in_any_order_give_the_same_date() {
        let a = decoded_with_age(births(&[json!("2018-05-08T00:00:00.000"), json!("2017-01-01T00:00:00.000")]), 0, 300);
        let b = decoded_with_age(births(&[json!("2017-01-01T00:00:00.000"), json!("2018-05-08T00:00:00.000")]), 0, 300);
        assert_eq!(a, b);
        assert_eq!(b.dob_age.as_deref(), Some("05/08/2018"));
        // Unconfirmed, the earliest, in either order.
        let c = decoded_with_age(births(&[json!("2018-06-01T00:00:00.000"), json!("2017-01-01T00:00:00.000")]), 0, 300);
        let d = decoded_with_age(births(&[json!("2017-01-01T00:00:00.000"), json!("2018-06-01T00:00:00.000")]), 0, 300);
        assert_eq!(c, d);
    }

    #[test]
    fn with_no_birth_date_confirmed_the_earliest_is_taken() {
        let r = decoded_with_age(births(&[json!("2018-06-01T00:00:00.000"), json!("2017-01-01T00:00:00.000")]), 0, 300);
        assert_eq!(r.dob_age.as_deref(), Some("01/01/2017"));
        assert_eq!(r.birth_dates_disagree, noted(&["2017-01-01", "2018-06-01"], Some(300)));
        assert!(!r.dob_from_age);
        // Earliest by year, month and day: as MM/DD/YYYY text 01/01/2018 would come first.
        let r = decoded_with_age(births(&[json!("2018-01-01T00:00:00.000"), json!("2017-12-01T00:00:00.000")]), 0, 300);
        assert_eq!(r.dob_age.as_deref(), Some("12/01/2017"));
        assert_eq!(r.birth_dates_disagree, noted(&["2017-12-01", "2018-01-01"], Some(300)));
    }

    #[test]
    fn with_nothing_to_confirm_with_the_earliest_is_taken_and_it_is_noted() {
        // No days stored (0 at 417 and 418); the years at 414 do not confirm a date.
        for years in [0, 30] {
            let r = decoded_with_age(births(&[json!("1991-01-01T00:00:00.000"), json!("1990-05-06T00:00:00.000")]), years, 0);
            assert_eq!(r.dob_age.as_deref(), Some("05/06/1990"), "{years}");
            assert_eq!(r.birth_dates_disagree, noted(&["1990-05-06", "1991-01-01"], None), "{years}");
        }
        // Three dates, all listed, earliest first.
        let r = decoded_with_age(births(&[json!("1992-02-02T00:00:00.000"), json!("1990-05-06T00:00:00.000"), json!("1991-01-01T00:00:00.000")]), 0, 0);
        assert_eq!(r.birth_dates_disagree, noted(&["1990-05-06", "1991-01-01", "1992-02-02"], None));
    }

    #[test]
    fn two_birth_rows_on_one_day_are_one_date() {
        let r = decoded_with_age(births(&[json!("1990-05-06T08:00:00.000"), json!("1990-05-06T13:45:00.000")]), 0, 300);
        assert_eq!(r.dob_age.as_deref(), Some("05/06/1990"));
        assert_eq!(r.birth_dates_disagree, None);
    }

    #[test]
    fn a_damaged_first_birth_row_does_not_hide_a_good_one() {
        for bad in [json!(null), json!("x"), json!("1990-13-06T00:00:00.000")] {
            let r = decoded_with_age(births(&[bad.clone(), json!("1990-05-06T00:00:00.000")]), 0, 300);
            assert_eq!(r.dob_age.as_deref(), Some("05/06/1990"), "{bad}");
            assert_eq!(r.birth_dates_disagree, None, "{bad}");
            assert!(!r.dob_from_age, "{bad}");
        }
        // A damaged row is no date: one good row and one damaged row are one date, not two.
        let r = decoded_with_age(births(&[json!("1990-05-06T00:00:00.000"), json!("90-05-06")]), 0, 0);
        assert_eq!(r.birth_dates_disagree, None);
    }

    #[test]
    fn every_birth_row_damaged_falls_back_to_the_age() {
        let none = decoded_with_age(json!([]), 0, 300);
        let damaged = decoded_with_age(births(&[json!(null), json!("1990-00-06T00:00:00.000")]), 0, 300);
        assert_eq!(damaged, none);
        assert_eq!(damaged.dob_age.as_deref(), Some("05/08/2018"));
        assert!(damaged.dob_from_age);
        assert_eq!(damaged.birth_dates_disagree, None);
    }

    #[test]
    fn one_birth_date_is_taken_as_before() {
        // 300 days give 8 May 2018; the one row says otherwise and is taken, with nothing noted.
        let r = decoded_with_age(births(&[json!("1990-05-06T00:00:00.000")]), 0, 300);
        assert_eq!(r.dob_age.as_deref(), Some("05/06/1990"));
        assert_eq!(r.birth_dates_disagree, None);
    }

    #[test]
    fn a_collected_date_that_does_not_read_confirms_nothing() {
        let rows = births(&[json!("2018-05-08T00:00:00.000"), json!("2017-01-01T00:00:00.000")]);
        // The collected date and time all NUL: no collected date. The stored days are still noted.
        let r = decoded_with_record(rows, |rec| {
            rec[417..419].copy_from_slice(&300u16.to_le_bytes());
            rec[159..165].fill(0);
        });
        assert_eq!(r.collected, None);
        assert_eq!(r.dob_age.as_deref(), Some("01/01/2017"));
        assert_eq!(r.birth_dates_disagree, noted(&["2017-01-01", "2018-05-08"], Some(300)));
    }

    /// The `taken-from-index` fixture's request (collected 4 March 2019 07:05, no taken date of
    /// its own) with its taken rows replaced by rows with these `TAKENDATE` values, in this order,
    /// and its registration's taken bytes (615 to 618) set to `own` when given.
    fn decoded_with_taken(dates: &[Value], own: Option<[u8; 4]>) -> Request {
        let f: Value = serde_json::from_str(include_str!("../tests/fixtures/taken-from-index.json")).unwrap();
        let input = &f["input"];
        let mut rows = input["rows"].clone();
        rows["taken"] = Value::Array(dates.iter().map(|d| json!({ "__key": "ZZFIX00013", "TAKENDATE": d, "INVOICENO": "ZZFIX00013  " })).collect());
        let mut record = bytes(rows["registration"][0].as_object().unwrap(), "REGDAT4_STATUS");
        assert_eq!(&record[159..165], &[4, 3, 0xe3, 0x07, 5, 7], "collected 4 March 2019 07:05");
        assert_eq!(&record[615..619], &[0, 0, 0, 0], "no taken date of its own");
        if let Some(own) = own {
            record[615..619].copy_from_slice(&own);
        }
        rows["registration"][0]["REGDAT4_STATUS"] = json!(b64(&record));
        let dict = Dictionaries::from_rows(&input["dictionaries"]).unwrap();
        decode_request(input["key"].as_str().unwrap(), &PageRows::new(&rows), &dict).unwrap()
    }

    fn taken_of(dates: &[&str]) -> Option<String> {
        let rows: Vec<Value> = dates.iter().map(|d| json!(d)).collect();
        decoded_with_taken(&rows, None).taken
    }

    #[test]
    fn the_taken_row_on_the_collected_day_is_taken() {
        assert_eq!(taken_of(&["2019-03-09T00:00:00.000", "2019-03-04T00:00:00.000"]).as_deref(), Some("2019-03-04"));
        // On the collected day though not the earliest; a time of day on the row does not count.
        assert_eq!(taken_of(&["2019-03-01T00:00:00.000", "2019-03-04T23:30:00.000"]).as_deref(), Some("2019-03-04"));
    }

    #[test]
    fn with_no_taken_row_on_the_collected_day_the_earliest_is_taken() {
        assert_eq!(taken_of(&["2019-03-09T00:00:00.000", "2019-03-06T00:00:00.000"]).as_deref(), Some("2019-03-06"));
    }

    #[test]
    fn taken_rows_in_any_order_give_the_same_date() {
        for pair in [["2019-03-09T00:00:00.000", "2019-03-04T00:00:00.000"], ["2019-03-09T00:00:00.000", "2019-03-06T00:00:00.000"]] {
            assert_eq!(taken_of(&pair), taken_of(&[pair[1], pair[0]]), "{pair:?}");
        }
        assert_eq!(taken_of(&["2019-03-06T00:00:00.000", "2019-03-09T00:00:00.000"]).as_deref(), Some("2019-03-06"));
    }

    #[test]
    fn the_registrations_own_taken_date_still_wins() {
        // MS-DOS 6 March 2019 07:00:10: time 0x3805, date ((2019 - 1980) << 9) | (3 << 5) | 6 = 0x4E66.
        let own = [0x05, 0x38, 0x66, 0x4e];
        let r = decoded_with_taken(&[json!("2019-03-09T00:00:00.000"), json!("2019-03-04T00:00:00.000")], Some(own));
        assert_eq!(r.taken.as_deref(), Some("03/06/2019 07:00"));
    }

    #[test]
    fn a_damaged_taken_row_is_skipped() {
        for bad in [json!(null), json!("x"), json!("2019-3-04"), json!(20190304)] {
            assert_eq!(decoded_with_taken(&[bad.clone(), json!("2019-03-09T00:00:00.000")], None).taken.as_deref(), Some("2019-03-09"), "{bad}");
        }
        // Every row damaged: no taken date, as with no row.
        assert_eq!(decoded_with_taken(&[json!(null), json!("x")], None).taken, None);
        assert_eq!(decoded_with_taken(&[], None).taken, None);
    }

    #[test]
    fn dates_sort_by_number_not_by_text() {
        // As text, `2019-03-09` comes before `999-03-09`.
        assert_eq!(taken_of(&["2019-03-09T00:00:00.000", "0999-03-09T00:00:00.000"]).as_deref(), Some("999-03-09"));
        // Two rows on one day are one date.
        assert_eq!(taken_of(&["2019-03-09T08:00:00.000", "2019-03-09T09:00:00.000"]).as_deref(), Some("2019-03-09"));
    }

    #[test]
    fn a_birth_row_time_part_is_dropped_and_a_short_year_is_padded() {
        let late = decoded_with_births(birth(json!("1990-05-06T13:45:00.000")));
        assert_eq!(late.dob_age.as_deref(), Some("05/06/1990"));
        // The last second of a day stays on that day: no zone moves it.
        let last = decoded_with_births(birth(json!("1990-12-31T23:59:59.999")));
        assert_eq!(last.dob_age.as_deref(), Some("12/31/1990"));
        let short = decoded_with_births(birth(json!("0219-05-06T00:00:00.000")));
        assert_eq!(short.dob_age.as_deref(), Some("05/06/0219"));
    }

    #[test]
    fn a_birth_row_that_cannot_be_read_falls_back_to_the_registration() {
        let own = decoded_with_births(json!([])).dob_age;
        assert!(own.is_some(), "the fixture's registration has its own date of birth");
        for bad in [json!(null), json!("x"), json!(""), json!(19900506), json!("1990-13-06T00:00:00.000"),
                    json!("1990-05-32T00:00:00.000"), json!("1990-00-06"), json!("90-05-06"), json!("1990/05/06")] {
            assert_eq!(decoded_with_births(birth(bad.clone())).dob_age, own, "{bad}");
        }
        // A row with no DOBDATE at all falls back too, as it always did.
        let no_column = json!([{ "__key": "ZZFIX00012", "LABNO": "ZZFIX00012" }]);
        assert_eq!(decoded_with_births(no_column).dob_age, own);
    }

    /// The `birth-row` fixture's request with its birth rows replaced by `births` and the stored
    /// age set to `years` at byte 414 and `days` at bytes 417 and 418. The record's collected date
    /// is 4 March 2019 07:05.
    fn decoded_with_age(births: Value, years: u8, days: u16) -> Request {
        decoded_with_record(births, |record| {
            record[414] = years;
            record[417..419].copy_from_slice(&days.to_le_bytes());
        })
    }

    /// The `birth-row` fixture's request with its birth rows replaced by `births` and its
    /// registration record changed by `edit`.
    fn decoded_with_record(births: Value, edit: impl Fn(&mut [u8])) -> Request {
        let f: Value = serde_json::from_str(include_str!("../tests/fixtures/birth-row.json")).unwrap();
        let input = &f["input"];
        let mut rows = input["rows"].clone();
        rows["births"] = births;
        let mut record = bytes(rows["registration"][0].as_object().unwrap(), "REGDAT4_STATUS");
        assert_eq!(&record[159..165], &[4, 3, 0xe3, 0x07, 5, 7], "collected 4 March 2019 07:05");
        edit(&mut record);
        rows["registration"][0]["REGDAT4_STATUS"] = json!(b64(&record));
        let dict = Dictionaries::from_rows(&input["dictionaries"]).unwrap();
        decode_request(input["key"].as_str().unwrap(), &PageRows::new(&rows), &dict).unwrap()
    }

    #[test]
    fn a_date_of_birth_from_the_age_is_marked() {
        // Years only: 4 March 2019 less 30 years.
        let years = decoded_with_age(json!([]), 30, 0);
        assert_eq!(years.dob_age.as_deref(), Some("03/04/1989"));
        assert!(years.dob_from_age);
        // Days: 4 March 2019 is day 63 of its year, and 63 - 300 = -237 is day 365 - 237 = 128
        // of 2018, 8 May 2018. Days that are a round number of years (365 x 2 = 730, no 29
        // February between: 4 March 2017) are marked the same way.
        let days = decoded_with_age(json!([]), 0, 300);
        assert_eq!(days.dob_age.as_deref(), Some("05/08/2018"));
        assert!(days.dob_from_age);
        let typed = decoded_with_age(json!([]), 2, 730);
        assert_eq!(typed.dob_age.as_deref(), Some("03/04/2017"));
        assert!(typed.dob_from_age);
        // A birth row whose date cannot be read leaves the age's date, and so the mark.
        let unread = decoded_with_age(birth(json!("1990-13-06T00:00:00.000")), 0, 300);
        assert_eq!(unread.dob_age.as_deref(), Some("05/08/2018"));
        assert!(unread.dob_from_age);
        // The request stage prints exactly the old tool's keys: the mark is not one of them.
        let f: Value = serde_json::from_str(include_str!("../tests/fixtures/birth-row.json")).unwrap();
        let old: Vec<&String> = f["expected"]["request"].as_object().unwrap().keys().collect();
        let j = days.to_toolchain_json();
        let now: Vec<&String> = j.as_object().unwrap().keys().collect();
        assert_eq!(now, old);
    }

    #[test]
    fn a_date_of_birth_from_a_birth_row_is_not_marked() {
        // The stored age gives a date too, and the birth row wins.
        let row = decoded_with_age(birth(json!("1990-05-06T00:00:00.000")), 30, 300);
        assert_eq!(row.dob_age.as_deref(), Some("05/06/1990"));
        assert!(!row.dob_from_age);
        let no_age = decoded_with_age(birth(json!("1990-05-06T00:00:00.000")), 0, 0);
        assert_eq!(no_age.dob_age.as_deref(), Some("05/06/1990"));
        assert!(!no_age.dob_from_age);
    }

    #[test]
    fn no_date_of_birth_is_not_marked() {
        let none = decoded_with_age(json!([]), 0, 0);
        assert_eq!(none.dob_age, None);
        assert!(!none.dob_from_age);
        // An age with no collected date gives no date of birth either.
        let v = json!({ "registration": [{ "__key": "K", "REGDAT4_STATUS": null }] });
        let r = decode_request("K", &PageRows::new(&v), &Dictionaries::default()).unwrap();
        assert_eq!(r.dob_age, None);
        assert!(!r.dob_from_age);
    }

    #[test]
    fn date_only_does_not_pad_the_year_and_refuses_what_is_not_a_date() {
        assert_eq!(date_only("2019-03-04T00:00:00.000").as_deref(), Some("2019-03-04"));
        assert_eq!(date_only("0999-12-31T00:00:00.000").as_deref(), Some("999-12-31"));
        for bad in ["", "2019", "2019-03", "2019-3-04", "x-03-04", "2019-03-0"] {
            assert_eq!(date_only(bad), None, "{bad}");
        }
    }

    #[test]
    fn to_single_reads_four_bytes_and_pads_with_zero() {
        assert_eq!(to_single("\0\0\u{48}\u{41}"), 12.5);
        assert_eq!(to_single(""), 0.0);
        assert!(to_single("\0\0\u{c0}\u{7f}").is_nan());
        // A unit above 0xFF is cut to its low byte, as a Uint8Array does.
        assert_eq!(to_single("\0\0\u{148}\u{141}"), 12.5);
    }

    #[test]
    fn js_number_writes_whole_numbers_as_integers_and_nan_as_null() {
        assert_eq!(js_number(1.0), json!(1));
        assert_eq!(js_number(0.5), json!(0.5));
        assert_eq!(js_number(f64::NAN), Value::Null);
        assert_eq!(js_number(f64::INFINITY), Value::Null);
    }

    #[test]
    fn audit_ties_keep_the_order_they_arrived_in_and_null_dates_sort_last() {
        let row = |code: &str, data: &str| AuditRow { code: code.into(), user: String::new(), data: data.into() };
        let rows = vec![
            (None, row("WS203", "NULLDATE,,X")),
            (Some("2019-01-01T00:00:00.000".into()), row("WS203", "FIRST,,A")),
            (Some("2019-01-01T00:00:00.000".into()), row("WS203", "SECOND,,B")),
            (Some("2019-01-02T00:00:00.000".into()), row("WS203", "")),
            (Some("2019-01-03T00:00:00.000".into()), row("WS100", "OTHER,,C")),
        ];
        assert_eq!(audit_name(rows), (Some("FIRST".into()), Some("".into()), Some("A".into())));
        let only_null = vec![(None, row("WS203", "NULLDATE"))];
        assert_eq!(audit_name(only_null), (Some("NULLDATE".into()), None, None));
        assert_eq!(audit_name(Vec::new()), (None, None, None));
    }

    fn b64(bytes: &[u8]) -> String {
        const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::new();
        for chunk in bytes.chunks(3) {
            let n = (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
            out.push(A[(n >> 18) as usize & 63] as char);
            out.push(A[(n >> 12) as usize & 63] as char);
            out.push(if chunk.len() > 1 { A[(n >> 6) as usize & 63] as char } else { '=' });
            out.push(if chunk.len() > 2 { A[n as usize & 63] as char } else { '=' });
        }
        out
    }

    /// One coded result `raw` in a slot of parameter `FXCTX` at `context`, where the only
    /// comment rows are at context 10, codes `POS` and `1`.
    fn coded_item(context: u8, raw: &str) -> ResultItem {
        let mut record = vec![0u8; 300];
        record[4..9].copy_from_slice(b"FXCTX");
        record[121] = context;
        let dict = Dictionaries::from_rows(&json!({
            "parameters": [{ "__key": "FXCTX", "CODE": "FXCTX", "PARMDICT_STATUS": b64(&record) }],
            "comments": [
                { "CONTEXT": 10, "CODE": "POS", "DESCRIPTION": "Made up ten positive" },
                { "CONTEXT": 10, "CODE": "1", "DESCRIPTION": "Made up reactive" },
            ],
        }))
        .unwrap();
        let slot = Slot {
            code: "FXCTX".into(),
            lookup_code: "FXCTX".into(),
            type_byte: 3,
            entered: true,
            raw: raw.into(),
            frame: 0.0,
        };
        let run = TestRun {
            datestamp: None,
            lab_no: String::new(),
            test_code: "FXP01".into(),
            test_index: 1.0,
            header: Vec::new(),
            items: Vec::new(),
        };
        result_item(&slot, &run, &[], &dict)
    }

    #[test]
    fn a_coded_result_at_context_10_takes_its_comment_text() {
        let item = coded_item(10, "POS");
        assert_eq!(item.value, ItemValue::Text("Made up ten positive".into()));
        assert_eq!(item.raw_value, "POS");
    }

    #[test]
    fn a_coded_answer_whose_code_is_a_digit_takes_its_description_at_context_10() {
        // The slot's code is the digit 1 padded to five characters. The result is the description.
        let item = coded_item(10, "1    ");
        assert_eq!(item.value, ItemValue::Text("Made up reactive".into()));
        assert_eq!(item.raw_value, "1    ");
        // With no context the answer stays the code as text. The payload is what reads it as a number.
        let item = coded_item(0, "1    ");
        assert_eq!(item.value, ItemValue::Text("1".into()));
        assert_eq!(item.raw_value, "1    ");
    }

    #[test]
    fn a_coded_result_with_no_comment_row_keeps_its_raw_code() {
        // Context 10 has a row for POS only, so NEG finds none. Context 50 has no rows at all.
        for context in [10u8, 50] {
            let item = coded_item(context, "NEG");
            assert_eq!(item.value, ItemValue::Text("NEG".into()), "context {context}");
            assert_eq!(item.raw_value, "NEG");
        }
        // The same code at a context that has no row for it is not described.
        assert_eq!(coded_item(50, "POS").value, ItemValue::Text("POS".into()));
    }

    /// One result of type `ty` with raw bytes `raw`, in a slot of parameter `FXNUM` at comment
    /// context 2, where context 2 has one comment, code `zC`, text `Clumped`. `text` is the text
    /// row of the slot, if any.
    fn context_2_item(ty: u32, raw: &[u8], text: Option<&str>) -> ResultItem {
        let mut record = vec![0u8; 300];
        record[4..9].copy_from_slice(b"FXNUM");
        record[121] = 2;
        let dict = Dictionaries::from_rows(&json!({
            "parameters": [{ "__key": "FXNUM", "CODE": "FXNUM", "PARMDICT_STATUS": b64(&record) }],
            "comments": [{ "CONTEXT": 2, "CODE": "zC", "DESCRIPTION": "Clumped" }],
        }))
        .unwrap();
        let slot = Slot {
            code: "FXNUM".into(),
            lookup_code: "FXNUM".into(),
            type_byte: ty,
            entered: true,
            raw: raw.iter().map(|&b| b as char).collect(),
            frame: 2.0,
        };
        let run = TestRun {
            datestamp: None,
            lab_no: String::new(),
            test_code: "FXP02".into(),
            test_index: 1.0,
            header: Vec::new(),
            items: Vec::new(),
        };
        let texts: Vec<TextRow> = text
            .map(|v| TextRow { test_code: "FXP02".into(), test_index: 1.0, frame: 2.0, value: v.into() })
            .into_iter()
            .collect();
        result_item(&slot, &run, &texts, &dict)
    }

    /// 250 as a little-endian float32 is 00 00 7A 43; the slot's fifth byte is a NUL. With the
    /// NULs dropped the bytes spell `zC`, the code of the comment `Clumped`.
    const TWO_FIFTY: [u8; 5] = [0x00, 0x00, 0x7a, 0x43, 0x00];

    #[test]
    fn a_whole_number_is_not_looked_up_as_a_comment() {
        let item = context_2_item(1, &TWO_FIFTY, None);
        assert_eq!(item.value, ItemValue::Number(250.0));
        assert_eq!(item.raw_value, "zC");
        assert!(item.resulted);
    }

    #[test]
    fn an_accounting_number_is_not_looked_up_either() {
        let item = context_2_item(2, &TWO_FIFTY, None);
        assert_eq!(item.value, ItemValue::Number(250.0));
        assert_eq!(item.raw_value, "zC");
        assert!(item.resulted);
    }

    #[test]
    fn a_coded_result_is_still_looked_up() {
        let item = context_2_item(3, b"zC   ", None);
        assert_eq!(item.value, ItemValue::Text("Clumped".into()));
        assert_eq!(item.raw_value, "zC   ");
    }

    #[test]
    fn a_text_row_still_replaces_a_numeric_result() {
        // Pinned from today's output: the text row replaces the result and its first four
        // characters, `Haem` (48 61 65 6D), are read as a little-endian float32.
        let item = context_2_item(1, &TWO_FIFTY, Some("Haemolysed"));
        assert_eq!(item.value, ItemValue::Number(f32::from_le_bytes(*b"Haem") as f64));
        assert_eq!(item.raw_value, "zC");
        assert!(item.resulted);
    }

    #[test]
    fn a_number_with_no_comment_of_that_code_is_unchanged() {
        // 50 is 00 00 48 42; `HB` is no comment code in context 2.
        let item = context_2_item(1, &[0x00, 0x00, 0x48, 0x42, 0x00], None);
        assert_eq!(item.value, ItemValue::Number(50.0));
        assert_eq!(item.raw_value, "HB");
        assert!(item.resulted);
    }

    #[test]
    fn rows_that_are_not_objects_or_lists_are_skipped() {
        let v = json!({ "tests": [5, null, { "__key": "A" }, { "__key": "a " }, { "x": 1 }], "texts": "oops" });
        let rows = PageRows::new(&v);
        assert_eq!(rows.of("tests", "A").len(), 2);
        assert!(rows.of("texts", "A").is_empty());
        let not_object = json!([1, 2]);
        assert!(PageRows::new(&not_object).of("tests", "A").is_empty());
    }

    #[test]
    fn of_returns_rows_in_arrival_order_for_each_key() {
        let v = json!({ "tests": [
            { "__key": "A", "n": 0 }, { "__key": "B", "n": 1 }, { "__key": "A", "n": 2 } ] });
        let rows = PageRows::new(&v);
        let a: Vec<i64> = rows.of("tests", "A").iter().map(|r| r["n"].as_i64().unwrap()).collect();
        assert_eq!(a, vec![0, 2]);
        let b: Vec<i64> = rows.of("tests", "B").iter().map(|r| r["n"].as_i64().unwrap()).collect();
        assert_eq!(b, vec![1]);
    }

    #[test]
    fn of_matches_a_key_the_sql_server_way() {
        let v = json!({ "tests": [{ "__key": "zzfix1  ", "n": 7 }] });
        let rows = PageRows::new(&v);
        assert_eq!(rows.of("tests", "ZZFIX1").len(), 1);
        assert_eq!(rows.of("tests", "zzfix1").len(), 1);
    }

    #[test]
    fn a_page_of_500_requests_is_grouped_once() {
        let list: Vec<Value> = (0..500)
            .flat_map(|k| (0..20).map(move |n| json!({ "__key": format!("K{k:04}"), "n": n })))
            .collect();
        let v = json!({ "texts": list });
        let rows = PageRows::new(&v);
        let mut total = 0;
        for k in 0..500 {
            let got = rows.of("texts", &format!("K{k:04}"));
            assert_eq!(got.len(), 20);
            let ns: Vec<i64> = got.iter().map(|r| r["n"].as_i64().unwrap()).collect();
            assert_eq!(ns, (0..20).collect::<Vec<i64>>());
            total += got.len();
        }
        assert_eq!(total, 10_000);
    }

    #[test]
    fn of_an_unknown_detail_or_key_is_empty() {
        let v = json!({ "tests": [{ "__key": "A" }] });
        let rows = PageRows::new(&v);
        let none: &[&Map<String, Value>] = rows.of("nope", "A");
        assert!(none.is_empty());
        assert!(rows.of("tests", "Z").is_empty());
    }

    #[test]
    fn a_registration_row_with_no_record_decodes_and_does_not_panic() {
        let v = json!({ "registration": [{ "__key": "K", "REGDAT4_STATUS": null }],
                        "tests": [{ "__key": "K", "TESTDATA_STATUS": "!!", "TESTINDEX": "x" }] });
        let dict = Dictionaries::default();
        let r = decode_request("K", &PageRows::new(&v), &dict).unwrap();
        assert_eq!(r.lab_number, "K");
        assert!(r.registration_blob.is_empty());
        assert_eq!(r.test_runs.len(), 1);
        assert!(r.test_runs[0].items.is_empty());
        assert_eq!(r.to_toolchain_json()["TestResults"][0]["TESTINDEX"], Value::Null);
    }
}
