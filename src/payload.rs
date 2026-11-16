//! The payload's lab requests and patient: steps 3 to 12 of the toolchain's `toV2`
//! (`apps/cli/src/export/v2-transform.ts:758-877`), with `obr-sets.ts`, `review-status.ts` and
//! `registration-facts.ts` inside it. Task 7 builds the rest of the payload on top of this.
//!
//! The toolchain runs with `TZ=UTC`, so its local `Date`s are plain calendar fields here.

use crate::audit::AuditReport;
use crate::codebook::Codebook;
use crate::dates::{civil_of, date_parse, js_date, long_date, short_datetime, Civil, DAY_MS};
use crate::observations::{flatten, js_string, Obs, ObsValue};
use crate::options::DecodeOptions;
use crate::request::{Request, TestRun};
use crate::site::{HeaderDate, SiteProfile, Slot, REQUEST_ATTRIBUTES};
use crate::text::{js_trim, substring};
use serde_json::{Map, Value};

// The toolchain's `DEFAULT_SITE` and `LAB_SYSTEM_ID`, copied from cdr-toolchain
// `packages/ce-fhir/src/site-config.ts:12` and `:47-58`. Its tenth field, `testing_facility`, is
// the lab in `DecodeOptions` (`siteWithLab`, `:60-62`).
pub const FACILITY_SYSTEM_ID: &str = "DEFAULT_FAC";
pub const PANEL_SYSTEM_ID: &str = "DEFAULT_TEST";
pub const SPECIMEN_SYSTEM_ID: &str = "DEFAULT_SPEC";
pub const SPECIMEN_ANOMALY_SYSTEM_ID: &str = "DEFAULT_SPEC_ANOMALY";
pub const OBSERVATION_SYSTEM_ID: &str = "DEFAULT_RESULT";
pub const ORGANISM_SYSTEM_ID: &str = "DEFAULT_ORG";
pub const ANTIBIOTIC_SYSTEM_ID: &str = "DEFAULT_ABX";
pub const DEFAULT_GUIDELINE: &str = "CLSI";
pub const LAB_SYSTEM_ID: &str = "DEFAULT_LAB";

/// The coded rejection reason, from `v2-transform.ts:828`.
const REJECTION_REASON: &str = "RJREA";

/// What every payload step reads besides the request.
pub struct PayloadCtx<'a> {
    pub opts: &'a DecodeOptions,
    pub cb: &'a Codebook,
    pub audit: Option<&'a AuditReport>,
    /// The pinned clock, `YYYY-MM-DDTHH:MM:SS.sssZ`. Task 7 stamps the data quality block with it.
    pub now_iso: &'a str,
}

/// `nz` at `v2-transform.ts:34-42`: JavaScript trim, and empty text is none.
pub(crate) fn nz(s: Option<&str>) -> Option<String> {
    let t = js_trim(s?);
    if t.is_empty() {
        None
    } else {
        Some(t.to_string())
    }
}

// ---- ordered panels and the linker ----

/// One ordered panel: one OBR, one lab request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ObrSet {
    pub id: u32,
    pub panel_code: String,
}

/// `deriveObrSets` at `obr-sets.ts:56-64`: every non-blank trimmed order, repeats kept, numbered
/// from 1 among the non-blank ones.
pub fn obr_sets(test_orders: &[String]) -> Vec<ObrSet> {
    let mut out: Vec<ObrSet> = Vec::new();
    for raw in test_orders {
        let panel_code = js_trim(raw);
        if panel_code.is_empty() {
            continue;
        }
        out.push(ObrSet { id: out.len() as u32 + 1, panel_code: panel_code.to_string() });
    }
    out
}

/// `baseIndex` at `obr-sets.ts:42-44`: a second slot is stored at the index plus 100.
pub(crate) fn base_index(i: f64) -> f64 {
    if i > 100.0 {
        i - 100.0
    } else {
        i
    }
}

/// JavaScript's `SameValueZero`, which `includes` and a `Map` key built with `String(n)` use:
/// NaN equals NaN, and minus zero equals zero.
fn same_value_zero(a: f64, b: f64) -> bool {
    a == b || (a.is_nan() && b.is_nan())
}

/// `(a, b) => a - b` as `Array.prototype.sort` reads it: NaN counts as equal.
fn js_minus(a: f64, b: f64) -> f64 {
    let d = a - b;
    if d.is_nan() {
        0.0
    } else {
        d
    }
}

/// `bases.sort((a, b) => a - b)` for distinct numbers. Without NaN every sort gives the one
/// ascending order. With NaN the comparator is not an order, so this follows V8's TimSort for an
/// array under 64 items: the first run, then binary insertion. HONEST NON-PROOF: with NaN and 64
/// or more bases V8 merges runs, which this does not model.
fn sort_bases(v: &mut [f64]) {
    if !v.iter().any(|b| b.is_nan()) {
        v.sort_by(|a, b| a.total_cmp(b));
        return;
    }
    let n = v.len();
    if n < 2 {
        return;
    }
    // CountAndMakeRun.
    let descending = js_minus(v[1], v[0]) < 0.0;
    let mut run = 2;
    while run < n {
        let order = js_minus(v[run], v[run - 1]);
        if (descending && order >= 0.0) || (!descending && order < 0.0) {
            break;
        }
        run += 1;
    }
    if descending {
        v[..run].reverse();
    }
    // BinaryInsertionSort.
    for start in run..n {
        let pivot = v[start];
        let (mut left, mut right) = (0, start);
        while left < right {
            let mid = left + ((right - left) >> 1);
            if js_minus(pivot, v[mid]) < 0.0 {
                right = mid;
            } else {
                left = mid + 1;
            }
        }
        v.copy_within(left..start, left + 1);
        v[left] = pivot;
    }
}

/// Each test code's distinct order numbers (`base_index` of its runs' indexes), sorted as the order
/// rows sort them (`sort_bases`), codes in first-seen order. `runs` is every run of the request,
/// as `run_keys` gives them, also a run with no result.
pub(crate) fn code_bases(runs: &[(String, f64)]) -> Vec<(&str, Vec<f64>)> {
    let mut bases: Vec<(&str, Vec<f64>)> = Vec::new();
    for (code, index) in runs {
        let b = base_index(*index);
        let pos = match bases.iter().position(|(c, _)| c == code) {
            Some(p) => p,
            None => {
                bases.push((code.as_str(), Vec::new()));
                bases.len() - 1
            }
        };
        let list = &mut bases[pos].1;
        if !list.iter().any(|&x| same_value_zero(x, b)) {
            list.push(b);
        }
    }
    for (_, list) in &mut bases {
        sort_bases(list);
    }
    bases
}

/// Which order of its test code a run belongs to (fault `runs-per-order`, catalogue A12): the
/// position of `base` in the code's sorted order numbers `bases`, among the code's `orders`
/// orders on the registration. A position past the last order is the last order, so a spare run
/// joins the last order of its test. None when the code has no order, or `base` is not one of
/// `bases`. `supersede` and `Linker::new` both decide by this, so they cannot disagree.
pub fn order_of_base(bases: &[f64], orders: usize, base: f64) -> Option<usize> {
    let last = orders.checked_sub(1)?;
    let pos = bases.iter().position(|&b| same_value_zero(b, base))?;
    Some(pos.min(last))
}

/// How many orders of `code` the registration holds, counted as `obr_sets` counts them: trimmed,
/// blanks skipped, repeats kept.
pub(crate) fn order_count(sets: &[ObrSet], code: &str) -> usize {
    sets.iter().filter(|s| s.panel_code == code).count()
}

/// `linkObsToObr` at `obr-sets.ts:89-123`, with fault `runs-per-order` fixed: per panel code, each
/// distinct base index goes to the order `order_of_base` gives. An unknown code links to nothing.
pub struct Linker {
    /// (panel code, base index, OBR id). Only looked up, so its order never reaches the output.
    links: Vec<(String, f64, u32)>,
}

impl Linker {
    pub fn new(sets: &[ObrSet], runs: &[(String, f64)]) -> Linker {
        let mut links = Vec::new();
        for (code, list) in code_bases(runs) {
            let ids: Vec<u32> = sets.iter().filter(|s| s.panel_code == code).map(|s| s.id).collect();
            for &b in &list {
                if let Some(id) = order_of_base(&list, ids.len(), b).and_then(|pos| ids.get(pos)) {
                    links.push((code.to_string(), b, *id));
                }
            }
        }
        Linker { links }
    }

    /// The OBR of a run or an observation, by its panel code and index.
    pub fn obr(&self, panel_code: &str, panel_index: f64) -> Option<u32> {
        let b = base_index(panel_index);
        self.links.iter().find(|(c, x, _)| c == panel_code && same_value_zero(*x, b)).map(|l| l.2)
    }
}

/// The linker `lab_requests` builds, from the same inputs, for the steps after it
/// (`v2-transform.ts:771-785`).
pub(crate) fn request_linker(req: &Request) -> Linker {
    Linker::new(&obr_sets(&req.test_orders), &run_keys(req))
}

/// Every run of the request as `(test code, index)`, by `run_key`: the list `Linker::new` and
/// `supersede` take, so both see the same runs, also those with no result.
pub fn run_keys(req: &Request) -> Vec<(String, f64)> {
    req.test_runs.iter().map(run_key).collect()
}

/// A run's panel code and index as `toV2` reads them (`v2-transform.ts:781-784`, `:841-846`):
/// `String(TESTCODE ?? "").trim()` and `Number(TESTINDEX ?? 0)`. A missing index is NaN in the
/// decoded request and 0 here, as `?? 0` makes a null 0.
fn run_key(r: &TestRun) -> (String, f64) {
    let index = if r.test_index.is_nan() { 0.0 } else { r.test_index };
    (js_trim(&r.test_code).to_string(), index)
}

// ---- registration facts ----

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegistrationFacts {
    pub request_type: Option<String>,
    pub age_years: Option<i64>,
    pub age_days: Option<i64>,
    pub newborn: bool,
}

/// `readRegistrationFacts` at `registration-facts.ts:13-28`: single bytes of the registration
/// record, at the site's offsets. A zero age is none.
pub fn registration_facts(blob: &[char], site: &SiteProfile) -> RegistrationFacts {
    let at = |i: usize| blob.get(i).map(|&c| (c as u32 & 0xff) as i64);
    let request_type = site.request_type.and_then(|(offset, values)| {
        let byte = at(offset)?;
        values.iter().find(|(v, _)| *v as i64 == byte).map(|(_, t)| t.to_string())
    });
    let age_years = site.age_years.and_then(at).filter(|&y| y != 0);
    let age_days = site
        .age_days
        .and_then(|o| Some(at(o)? + 256 * at(o.checked_add(1)?)?))
        .filter(|&d| d != 0);
    let newborn = site.newborn.is_some_and(|(o, mask)| at(o).is_some_and(|b| b & mask as i64 != 0));
    RegistrationFacts { request_type, age_years, age_days, newborn }
}

// ---- header dates ----

/// `decodeLongDatetime(data, offset, 2000, 2100)` at `disa-datetime-candidates.ts:35-49`.
pub fn header_long_datetime(header: &[char], at: usize) -> Option<Civil> {
    let end = at.checked_add(4)?;
    if end > header.len() {
        return None;
    }
    let date = long_date(&header[at..end])?;
    if !(2000..=2100).contains(&date.year) {
        return None;
    }
    if at.checked_add(6)? > header.len() {
        return None;
    }
    // `decodeLongTime` (`:23-33`): minutes then hours, no wrap, and 00:00 is noise.
    let (mins, hours) = (header[at + 4] as i64, header[at + 5] as i64);
    if hours > 23 || mins > 59 || (hours == 0 && mins == 0) {
        return None;
    }
    Some(js_date(date.year, date.month0, date.day, hours, mins, 0))
}

/// `decodeShortDatetime(data, offset, 2000, 2100)` at `disa-datetime-candidates.ts:59-66`.
pub fn header_short_datetime(header: &[char], at: usize) -> Option<Civil> {
    let end = at.checked_add(4)?;
    if end > header.len() {
        return None;
    }
    short_datetime(&header[at..end]).filter(|d| (2000..=2100).contains(&d.year))
}

fn header_date(header: &[char], d: HeaderDate) -> Option<Civil> {
    match d {
        HeaderDate::Long(at) => header_long_datetime(header, at),
        HeaderDate::Short(at) => header_short_datetime(header, at),
    }
}

/// `TestDataHeader.initialsAt` (`packages/disalab/src/lib/DisalabData/testdata-header.ts:24-35`):
/// the slot's bytes with NUL dropped, then JavaScript trim. Empty is none.
fn initials_at(header: &[char], slot: Slot) -> Option<String> {
    let out: String = substring(header, slot.start, slot.end)
        .iter()
        .map(|&c| c as u32 & 0xff)
        .filter(|&b| b != 0)
        .map(|b| char::from(b as u8))
        .collect();
    nz(Some(&out))
}

/// `dateToLocalIso` at `v2-transform.ts:71-75`. The year is not padded.
fn local_iso(c: &Civil) -> String {
    format!("{}-{:02}-{:02}T{:02}:{:02}:{:02}", c.year, c.month0 + 1, c.day, c.hour, c.minute, c.second)
}

// ---- status per OBR ----

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ObrStatus {
    pub status: Option<char>,
    pub authorised_at: Option<Civil>,
    pub analysis_at: Option<Civil>,
    pub analyzer_code: Option<String>,
    pub tester_initials: Option<String>,
    pub reviewer_initials: Option<String>,
}

/// One run as `buildStatusByObr` sees it.
struct Iteration<'r> {
    code: String,
    index: f64,
    /// Present when the toolchain's `DATESTAMP` is a `Date`. One shape, so text order is time order.
    datestamp: Option<&'r str>,
    header: &'r [char],
}

/// `isLater` at `review-status.ts:46-51`: the later datestamp (none is earliest), then the higher index.
fn is_later(a: &Iteration, b: &Iteration) -> bool {
    if a.datestamp != b.datestamp {
        return a.datestamp > b.datestamp;
    }
    a.index > b.index
}

/// `isFirstRun` at `review-status.ts:54-59`: the lower index, then the earlier datestamp (none is latest).
fn is_first_run(a: &Iteration, b: &Iteration) -> bool {
    if a.index != b.index {
        return a.index < b.index;
    }
    match (a.datestamp, b.datestamp) {
        (Some(x), Some(y)) => x < y,
        (Some(_), None) => true,
        _ => false,
    }
}

/// The header of the run chosen for `obr`.
fn chosen<'r>(list: &[(u32, &Iteration<'r>)], obr: u32) -> Option<&'r [char]> {
    list.iter().find(|(id, _)| *id == obr).map(|(_, it)| it.header)
}

/// `buildStatusByObr` at `review-status.ts:100-171`, in OBR order. `counts` are the observations
/// per OBR before the documentation split; `rejected` are the OBRs with a coded rejection.
pub fn status_by_obr(
    req: &Request,
    linker: &Linker,
    counts: &[(u32, usize)],
    rejected: &[u32],
    site: &SiteProfile,
) -> Vec<(u32, ObrStatus)> {
    let iterations: Vec<Iteration> = req
        .test_runs
        .iter()
        .map(|r| {
            let (code, index) = run_key(r);
            Iteration { code, index, datestamp: r.datestamp.as_deref(), header: &r.header }
        })
        .collect();
    // The toolchain calls `obrOf(code, baseIndex(index))`, and `obrOf` takes the base again
    // (`:108`). Its comment calls that harmless; above 200 it is not. Kept.
    let obr_of = |it: &Iteration| linker.obr(&it.code, base_index(it.index));

    let mut winner: Vec<(u32, &Iteration)> = Vec::new();
    let mut first: Vec<(u32, &Iteration)> = Vec::new();
    for it in &iterations {
        let Some(obr) = obr_of(it) else { continue };
        match winner.iter_mut().find(|(id, _)| *id == obr) {
            Some(slot) => {
                if is_later(it, slot.1) {
                    slot.1 = it;
                }
            }
            None => winner.push((obr, it)),
        }
        match first.iter_mut().find(|(id, _)| *id == obr) {
            Some(slot) => {
                if is_first_run(it, slot.1) {
                    slot.1 = it;
                }
            }
            None => first.push((obr, it)),
        }
    }

    let mut ids: Vec<u32> = winner.iter().map(|(id, _)| *id).chain(counts.iter().map(|(id, _)| *id)).collect();
    ids.extend_from_slice(rejected);
    ids.sort_unstable();
    ids.dedup();

    let mut out = Vec::new();
    for obr in ids {
        let w = chosen(&winner, obr);
        let f = chosen(&first, obr);
        // `headerFacts` at `:80-88`: analysis time from the first run, the rest from the winner.
        let analysis_at = f.zip(site.analysis_at).and_then(|(h, d)| header_date(h, d));
        let analyzer_code = w.zip(site.analyzer_code).and_then(|(h, s)| initials_at(h, s));
        let tester_initials = w.zip(site.tester_initials).and_then(|(h, s)| initials_at(h, s));
        let reviewer_initials = w.zip(site.reviewer_initials).and_then(|(h, s)| initials_at(h, s));
        let count = counts.iter().find(|(id, _)| *id == obr).map_or(0, |(_, n)| *n);
        let (status, authorised_at) = if rejected.contains(&obr) {
            (Some('X'), None)
        } else if count == 0 {
            (Some('I'), None)
        } else if let Some(slot) = site.reviewer_initials {
            let reviewed = w.and_then(|h| initials_at(h, slot)).is_some();
            if reviewed {
                (Some('F'), w.zip(site.reviewed_at).and_then(|(h, d)| header_date(h, d)))
            } else {
                (Some('R'), None)
            }
        } else {
            (None, None)
        };
        out.push((obr, ObrStatus { status, authorised_at, analysis_at, analyzer_code, tester_initials, reviewer_initials }));
    }
    out
}

// ---- text dates and ages ----

/// `\s` in a JavaScript pattern: the same set as `trim` strips.
fn is_js_space(c: char) -> bool {
    js_trim(c.encode_utf8(&mut [0; 4])).is_empty()
}

fn digits(s: &[char], n: usize) -> Option<String> {
    let d = s.get(..n)?;
    d.iter().all(char::is_ascii_digit).then(|| d.iter().collect())
}

/// `disaToIso` at `v2-transform.ts:50-58`. `MM/DD/YYYY[ HH:MM[:SS]]` becomes
/// `YYYY-MM-DD[THH:MM:SS]`; any other text passes through trimmed.
pub fn disa_to_iso(s: Option<&str>) -> Option<String> {
    let t = nz(s)?;
    let c: Vec<char> = t.chars().collect();
    let date = (|| {
        let (mm, dd, yyyy) = (digits(&c, 2)?, digits(c.get(3..)?, 2)?, digits(c.get(6..)?, 4)?);
        if c[2] != '/' || c[5] != '/' {
            return None;
        }
        let rest = &c[10..];
        if rest.is_empty() {
            return Some(format!("{yyyy}-{mm}-{dd}"));
        }
        let spaces = rest.iter().take_while(|&&ch| is_js_space(ch)).count();
        if spaces == 0 {
            return None;
        }
        let time = &rest[spaces..];
        let (hh, mi) = (digits(time, 2)?, digits(time.get(3..)?, 2)?);
        if time[2] != ':' {
            return None;
        }
        let ss = match time.len() {
            5 => "00".to_string(),
            8 if time[5] == ':' => digits(&time[6..], 2)?,
            _ => return None,
        };
        Some(format!("{yyyy}-{mm}-{dd}T{hh}:{mi}:{ss}"))
    })();
    Some(date.unwrap_or(t))
}

/// `dobToIso` at `v2-transform.ts:114-120`: only `MM/DD/YYYY`, with no calendar check.
pub fn dob_to_iso(s: Option<&str>) -> Option<String> {
    let t = nz(s)?;
    let c: Vec<char> = t.chars().collect();
    if c.len() != 10 || c[2] != '/' || c[5] != '/' {
        return None;
    }
    let (mm, dd, yyyy) = (digits(&c, 2)?, digits(&c[3..], 2)?, digits(&c[6..], 4)?);
    Some(format!("{yyyy}-{mm}-{dd}"))
}

/// `ageYearsBetween` at `v2-transform.ts:123-132`: calendar years, none when negative or unparseable.
pub fn age_years_between(birth_iso: &str, ref_iso: &str) -> Option<i64> {
    let b = civil_of(date_parse(birth_iso)?);
    let r = civil_of(date_parse(ref_iso)?);
    let mut years = r.year - b.year;
    let month_delta = r.month0 - b.month0;
    if month_delta < 0 || (month_delta == 0 && r.day < b.day) {
        years -= 1;
    }
    (years >= 0).then_some(years)
}

/// `ageDaysBetween` at `v2-transform.ts:134-140`: whole days, none when negative or unparseable.
pub fn age_days_between(birth_iso: &str, ref_iso: &str) -> Option<i64> {
    let b = date_parse(birth_iso)? as i128;
    let r = date_parse(ref_iso)? as i128;
    (r >= b).then(|| ((r - b) / DAY_MS as i128) as i64)
}

// ---- documentation ----

/// `isDocumentationObs` at `apps/cli/src/export/non-test.ts:26-30`: the panel or the parameter is
/// listed for the site, or the parameter's context is a questionnaire context.
pub fn is_documentation(o: &Obs, ctx: &PayloadCtx) -> bool {
    let site = ctx.opts.site;
    site.doc_panels.contains(&o.panel_code.as_str())
        || site.doc_params.contains(&o.param_code.as_str())
        || ctx.cb.is_questionnaire_param(&o.param_code)
}

// ---- lab requests ----

pub(crate) fn concept(system_id: &str, code: &str, display: Option<&str>, class: &str) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("system_id".into(), Value::from(system_id));
    m.insert("concept_code".into(), Value::from(code));
    m.insert("display_name".into(), display.map_or(Value::Null, Value::from));
    m.insert("concept_class".into(), Value::from(class));
    m.insert("datatype".into(), Value::from("coded"));
    m
}

/// `buildFacilityConcept` at `v2-transform.ts:198-212`, with `facilityProperties` (`:173-184`).
fn facility_concept(req: &Request) -> Value {
    let f = &req.facility;
    let Some(code) = nz(Some(&f.code)) else { return Value::Null };
    let name = nz(Some(&f.name));
    let mut m = concept(FACILITY_SYSTEM_ID, &code, Some(name.as_deref().unwrap_or(&code)), "facility");
    let mut props = Map::new();
    for (key, v) in [("region", &f.region), ("district", &f.district), ("postal_address", &f.postal_address), ("street", &f.street)] {
        if let Some(v) = nz(Some(v)) {
            props.insert(key.into(), Value::from(v));
        }
    }
    if !props.is_empty() {
        m.insert("properties".into(), Value::Object(props));
    }
    Value::Object(m)
}

/// `buildLabConcept` at `site-config.ts:64-74`. The lab code is always set in `DecodeOptions`.
fn lab_concept(opts: &DecodeOptions) -> Value {
    let display = opts.lab_name.as_deref().unwrap_or(&opts.lab_code);
    Value::Object(concept(LAB_SYSTEM_ID, &opts.lab_code, Some(display), "facility"))
}

pub(crate) fn text_or_null(v: Option<String>) -> Value {
    v.map_or(Value::Null, Value::from)
}

/// The code and reason of each rejected OBR, first per OBR (`v2-transform.ts:824-838`).
fn rejections(req: &Request, linker: &Linker) -> Vec<(u32, String, String)> {
    let mut out: Vec<(u32, String, String)> = Vec::new();
    for o in flatten(req, true) {
        if o.param_code != REJECTION_REASON {
            continue;
        }
        if js_trim(&o.raw_value).is_empty() && js_trim(&o.value_str).is_empty() {
            continue;
        }
        let Some(id) = linker.obr(&o.panel_code, o.panel_index) else { continue };
        if out.iter().any(|(x, _, _)| *x == id) {
            continue;
        }
        let reason = match &o.value {
            ObsValue::Text(s) => js_trim(s).to_string(),
            ObsValue::Number(n) => js_string(*n),
        };
        out.push((id, js_trim(&o.raw_value).to_string(), reason));
    }
    out
}

/// The ordered panels of a request, the coded rejection of each rejected one, and the status of
/// each, as `lab_requests` works them out: steps 4 to 10 of `toV2` (`v2-transform.ts:765-846`).
struct OrderRows {
    sets: Vec<ObrSet>,
    rejected: Vec<(u32, String, String)>,
    status: Vec<(u32, ObrStatus)>,
}

/// `kept_all` is the kept observation set before the documentation split, which the count per
/// OBR needs.
fn order_rows(req: &Request, kept_all: &[Obs], site: &SiteProfile) -> OrderRows {
    let sets = obr_sets(&req.test_orders);
    let linker = Linker::new(&sets, &run_keys(req));

    let mut counts: Vec<(u32, usize)> = sets.iter().map(|s| (s.id, 0)).collect();
    for o in kept_all {
        let Some(id) = linker.obr(&o.panel_code, o.panel_index) else { continue };
        if let Some(c) = counts.iter_mut().find(|(x, _)| *x == id) {
            c.1 += 1;
        }
    }
    let rejected = rejections(req, &linker);
    let rejected_ids: Vec<u32> = rejected.iter().map(|r| r.0).collect();
    let status = status_by_obr(req, &linker, &counts, &rejected_ids, site);
    OrderRows { sets, rejected, status }
}

/// One order row's test code with its analysis and authorisation times, as the payload's lab
/// request for that row holds them (`analysis_at`, `authorised_at`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OrderRowTimes {
    pub test_code: String,
    pub analysed: Option<Civil>,
    pub authorised: Option<Civil>,
}

/// The order rows in order, each with its two times, read from the same header bytes and by the
/// same steps as `lab_requests`. `kept_all` is as for `lab_requests`.
pub fn order_row_times(req: &Request, kept_all: &[Obs], site: &SiteProfile) -> Vec<OrderRowTimes> {
    let rows = order_rows(req, kept_all, site);
    rows.sets
        .iter()
        .map(|obr| {
            let st = rows.status.iter().find(|(id, _)| *id == obr.id).map(|(_, s)| s);
            OrderRowTimes {
                test_code: obr.panel_code.clone(),
                analysed: st.and_then(|s| s.analysis_at),
                authorised: st.and_then(|s| s.authorised_at),
            }
        })
        .collect()
}

/// A time as the payload prints `analysis_at` and `authorised_at`.
pub fn payload_time(c: &Civil) -> String {
    local_iso(c)
}

/// One lab request per ordered panel: steps 3 to 11 of `toV2` (`v2-transform.ts:765-861`) and
/// `buildLabRequest` (`:259-418`). `kept_all` is the kept observation set before the
/// documentation split, which the count per OBR needs. The age fallback (step 16) is Task 7's.
pub fn lab_requests(req: &Request, ctx: &PayloadCtx, kept_all: &[Obs]) -> Vec<Value> {
    let opts = ctx.opts;
    let site = opts.site;
    let cb = ctx.cb;
    let specimen_anomalous = ctx.audit.is_some_and(AuditReport::specimen_mismatch_with_results);

    let OrderRows { sets, rejected, status } = order_rows(req, kept_all, site);
    let registration = registration_facts(&req.registration_blob, site);

    // Fields that are the same on every OBR.
    let request_id = format!("{}{}", opts.prefix, js_trim(&req.lab_number));
    let facility = facility_concept(req);
    let specimen = nz(req.specimen.as_deref()).map(|code| {
        let system = if specimen_anomalous { SPECIMEN_ANOMALY_SYSTEM_ID } else { SPECIMEN_SYSTEM_ID };
        let display = cb.specimen_entry(&code).map(|e| e.description.as_str());
        Value::Object(concept(system, &code, display, "specimen"))
    });
    let person = |initials: Option<&str>| -> Option<String> {
        let i = initials?;
        Some(cb.user_entry(i).map_or(i, |u| u.description.as_str()).to_string())
    };
    let therapy = nz(req.therapy_text.as_deref()).or_else(|| nz(req.therapy.as_deref()));
    let codes = REQUEST_ATTRIBUTES;
    let mut attributes = Vec::new();
    let mut attribute = |code: Option<&str>, value: Option<String>| {
        if let (Some(code), Some(v)) = (code, value) {
            attributes.push(serde_json::json!({ "code": code, "valueString": v }));
        }
    };
    attribute(codes.therapy, therapy.clone());
    attribute(codes.folder_number, nz(req.folder_no.as_deref()));
    attribute(codes.reference_numbers, nz(req.reference_number.as_deref()));
    attribute(codes.unique_id, nz(req.unique_id.as_deref()));
    if let (Some(code), true) = (codes.newborn, registration.newborn) {
        attributes.push(serde_json::json!({ "code": code, "valueBoolean": true }));
    }
    if let (Some(code), true) = (codes.birth_date_estimated, req.dob_from_age) {
        attributes.push(serde_json::json!({ "code": code, "valueBoolean": true }));
    }
    let registered_by = person(nz(req.registered_by.as_deref()).as_deref());
    let point_of_care = req.ward_resolved.clone().or_else(|| nz(req.ward_clinic.as_deref()));
    let test_orders: Vec<Value> =
        req.test_orders.iter().map(|t| js_trim(t)).filter(|t| !t.is_empty()).map(Value::from).collect();

    let mut out = Vec::new();
    for obr in &sets {
        let st = status.iter().find(|(id, _)| *id == obr.id).map(|(_, s)| s);
        let rejection = rejected.iter().find(|(id, _, _)| *id == obr.id);
        let panel = cb.panel_entry(&obr.panel_code);
        let section = panel.and_then(|p| p.section.as_deref()).unwrap_or("");
        let section_code = site.section_codes.iter().find(|(k, _)| *k == section).map(|(_, v)| v.to_string());

        let mut facts = Map::new();
        let mut fact = |key: &str, v: Option<String>| {
            if let Some(v) = v {
                facts.insert(key.into(), Value::from(v));
            }
        };
        fact("registered_by", registered_by.clone());
        fact("request_type", registration.request_type.clone());
        fact("analyzer_code", nz(st.and_then(|s| s.analyzer_code.as_deref())));
        fact("rejection_code", rejection.map(|r| r.1.clone()).filter(|c| !c.is_empty()));
        fact("rejection_reason", rejection.map(|r| r.2.clone()).filter(|c| !c.is_empty()));
        fact("point_of_care", point_of_care.clone());
        if !attributes.is_empty() {
            facts.insert("attributes".into(), Value::Array(attributes.clone()));
        }

        let mut source = Map::new();
        source.insert("ward_clinic_raw".into(), text_or_null(nz(req.ward_clinic.as_deref())));
        if let Some(w) = &req.ward_resolved {
            source.insert("ward".into(), Value::from(w.as_str()));
        }
        source.insert("test_orders".into(), Value::Array(test_orders.clone()));
        source.insert("request_facts".into(), Value::Object(facts));

        let panel_code = (!obr.panel_code.is_empty()).then(|| {
            Value::Object(concept(PANEL_SYSTEM_ID, &obr.panel_code, panel.map(|p| p.description.as_str()), "panel"))
        });
        let date = |c: Option<&Civil>| text_or_null(c.map(local_iso));
        let registered_at = disa_to_iso(req.registered.as_deref());
        let fields: Vec<(&str, Value)> = vec![
            ("request_id", Value::from(request_id.as_str())),
            ("obr_set_id", Value::from(obr.id)),
            ("facility_code", facility.clone()),
            ("panel_code", panel_code.unwrap_or(Value::Null)),
            ("specimen_code", specimen.clone().unwrap_or(Value::Null)),
            ("taken_datetime", text_or_null(disa_to_iso(req.taken.as_deref()))),
            ("collected_datetime", text_or_null(disa_to_iso(req.collected.as_deref()))),
            ("received_at", text_or_null(disa_to_iso(req.received_in_lab.as_deref()).or(registered_at.clone()))),
            ("registered_at", text_or_null(registered_at)),
            ("analysis_at", date(st.and_then(|s| s.analysis_at.as_ref()))),
            ("authorised_at", date(st.and_then(|s| s.authorised_at.as_ref()))),
            (
                "clinical_info",
                text_or_null(nz(req.clinical_diagnosis_text.as_deref()).or_else(|| nz(req.clinical_diagnosis.as_deref()))),
            ),
            ("icd10_codes", text_or_null(nz(req.icd10.as_deref()))),
            ("therapy", text_or_null(therapy.clone())),
            ("priority", text_or_null(nz(req.priority.as_deref()))),
            ("age_years", registration.age_years.map_or(Value::Null, Value::from)),
            ("age_days", registration.age_days.map_or(Value::Null, Value::from)),
            ("sex", text_or_null(nz(req.sex.as_deref()))),
            ("patient_class", Value::Null),
            ("section_code", text_or_null(section_code)),
            ("result_status", text_or_null(st.and_then(|s| s.status).map(String::from))),
            ("requesting_facility_code", facility.clone()),
            ("testing_facility_code", lab_concept(opts)),
            ("requesting_doctor", text_or_null(nz(req.doctor.as_deref()).or_else(|| nz(req.doctor_code.as_deref())))),
            ("tested_by", text_or_null(person(st.and_then(|s| s.tester_initials.as_deref())))),
            ("authorised_by", text_or_null(person(st.and_then(|s| s.reviewer_initials.as_deref())))),
            ("source_payload", Value::Object(source)),
        ];
        out.push(Value::Object(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect()));
    }
    out
}

// ---- patient ----

/// `buildPatient` at `v2-transform.ts:216-243`, with the reference date of step 12 (`:870-877`):
/// the first request's received, collected or taken time, else the request's own received or
/// registered time.
pub fn patient(req: &Request, ctx: &PayloadCtx, first_request: Option<&Value>) -> Value {
    let from_first = |key: &str| first_request.and_then(|r| r.get(key)).and_then(Value::as_str).map(str::to_string);
    let ref_iso = from_first("received_at")
        .or_else(|| from_first("collected_datetime"))
        .or_else(|| from_first("taken_datetime"))
        .or_else(|| disa_to_iso(req.received_in_lab.as_deref()))
        .or_else(|| disa_to_iso(req.registered.as_deref()));
    let dob_age = req.dob_age.as_deref();
    let dob = dob_to_iso(dob_age);

    let mut data = Map::new();
    if dob.is_none() {
        if let Some(raw) = nz(dob_age) {
            data.insert("dob_or_age_raw".into(), Value::from(raw));
        }
    }
    if let Some(w) = nz(req.work.as_deref()) {
        data.insert("work_phone".into(), Value::from(w));
    }
    if let Some(a) = nz(req.address.as_deref()) {
        data.insert("address".into(), Value::from(a));
    }
    if let (Some(r), Some(b)) = (&ref_iso, &dob) {
        data.insert("age_years_at_received".into(), age_years_between(b, r).map_or(Value::Null, Value::from));
    }

    let fields: Vec<(&str, Value)> = vec![
        ("patient_guid", Value::from(format!("{}{}", ctx.opts.prefix, js_trim(&req.lab_number)))),
        ("firstname", text_or_null(nz(req.first_name.as_deref()))),
        ("middlename", text_or_null(nz(req.middle_name.as_deref()))),
        ("surname", text_or_null(nz(req.last_name.as_deref()))),
        ("sex", text_or_null(nz(req.sex.as_deref()))),
        ("folder_no", text_or_null(nz(req.folder_no.as_deref()))),
        ("date_of_birth", text_or_null(dob)),
        ("phone", text_or_null(nz(req.phone.as_deref()).or_else(|| nz(req.mobile.as_deref())))),
        ("email", text_or_null(nz(req.email.as_deref()))),
        ("national_id", text_or_null(nz(req.nid.as_deref()))),
        ("patient_data", Value::Object(data)),
    ];
    Value::Object(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audit::{audit, Anomaly, Severity};
    use crate::dict::Dictionaries;
    use crate::observations::{flatten, supersede};
    use crate::options::parse_decode_options;
    use crate::request::{decode_request, PageRows};
    use crate::site::{site, BLANK};
    use crate::text::latin1;
    use serde_json::json;
    use std::fs;
    use std::path::PathBuf;

    // ---- fixtures ----

    fn fixtures() -> Vec<(String, Value)> {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests").join("fixtures");
        let mut out = Vec::new();
        for entry in fs::read_dir(&dir).expect("tests/fixtures exists") {
            let path = entry.unwrap().path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let name = path.file_stem().unwrap().to_string_lossy().to_string();
            let value: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
            out.push((name, value));
        }
        out.sort_by(|a, b| a.0.cmp(&b.0));
        out
    }

    /// First difference between two JSON values, as a path. Copied from `tests/golden.rs`.
    fn diff(path: &str, expected: &Value, actual: &Value) -> Option<String> {
        match (expected, actual) {
            (Value::Number(a), Value::Number(b)) => {
                if a.as_f64() == b.as_f64() {
                    None
                } else {
                    Some(format!("{path}: expected {a}, got {b}"))
                }
            }
            (Value::Object(a), Value::Object(b)) => {
                for (k, v) in a {
                    match b.get(k) {
                        None => return Some(format!("{path}.{k}: missing, expected {v}")),
                        Some(w) => {
                            if let Some(d) = diff(&format!("{path}.{k}"), v, w) {
                                return Some(d);
                            }
                        }
                    }
                }
                for (k, w) in b {
                    if !a.contains_key(k) {
                        return Some(format!("{path}.{k}: unexpected {w}"));
                    }
                }
                None
            }
            (Value::Array(a), Value::Array(b)) => {
                if a.len() != b.len() {
                    return Some(format!("{path}: expected {} items, got {}", a.len(), b.len()));
                }
                for (i, (v, w)) in a.iter().zip(b).enumerate() {
                    if let Some(d) = diff(&format!("{path}[{i}]"), v, w) {
                        return Some(d);
                    }
                }
                None
            }
            (a, b) => {
                if a == b {
                    None
                } else {
                    Some(format!("{path}: expected {a}, got {b}"))
                }
            }
        }
    }

    /// Milliseconds since 1970 of `YYYY-MM-DDTHH:MM:SS.sssZ`. Copied from `tests/golden.rs`.
    fn iso_ms(s: &str) -> Option<i64> {
        let b = s.as_bytes();
        if b.len() != 24 || b[23] != b'Z' {
            return None;
        }
        let n = |from: usize, to: usize| s.get(from..to)?.parse::<i64>().ok();
        let (y, m, d) = (n(0, 4)?, n(5, 7)?, n(8, 10)?);
        let (h, mi, sec, ms) = (n(11, 13)?, n(14, 16)?, n(17, 19)?, n(20, 23)?);
        let (y, m) = if m <= 2 { (y - 1, m + 9) } else { (y, m - 3) };
        let era = y.div_euclid(400);
        let yoe = y - era * 400;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + (153 * m + 2) / 5 + d - 1;
        let days = era * 146_097 + doe - 719_468;
        Some(((days * 24 + h) * 60 + mi) * 60_000 + sec * 1000 + ms)
    }

    struct Decoded {
        opts: DecodeOptions,
        cb: Codebook,
        req: Request,
        report: AuditReport,
        now: String,
    }

    fn decode(input: &Value) -> Decoded {
        let opts = parse_decode_options(&input["options"]).unwrap();
        let dict = Dictionaries::from_rows(&input["dictionaries"]).unwrap();
        let cb = Codebook::from_rows(&input["dictionaries"], opts.site.limits).unwrap();
        let key = input["key"].as_str().unwrap();
        let req = decode_request(key, &PageRows::new(&input["rows"]), &dict).unwrap();
        let now = input["now"].as_str().unwrap().to_string();
        let report = audit(&req, &opts.prefix, &cb, opts.site, iso_ms(&now).unwrap());
        Decoded { opts, cb, req, report, now }
    }

    fn fixture(name: &str) -> Decoded {
        let f = fixtures().into_iter().find(|(n, _)| n == name).unwrap_or_else(|| panic!("no fixture {name}")).1;
        decode(&f["input"])
    }

    fn ctx<'a>(d: &'a Decoded, report: Option<&'a AuditReport>) -> PayloadCtx<'a> {
        PayloadCtx { opts: &d.opts, cb: &d.cb, audit: report, now_iso: &d.now }
    }

    fn kept(req: &Request) -> Vec<Obs> {
        supersede(flatten(req, false), &req.test_orders, &run_keys(req)).0
    }

    #[test]
    fn requests_and_patient_match_the_toolchain_on_every_fixture() {
        let mut failures = Vec::new();
        let mut cases = 0;
        for (name, f) in fixtures() {
            cases += 1;
            let d = decode(&f["input"]);
            // The toolchain's step 16, the age fallback, does nothing for a site with age bytes.
            // Every fixture site has them, so the expected requests are the step 11 value as it is.
            assert!(d.opts.site.age_years.is_some() || d.opts.site.age_days.is_some(), "{name}: site has no age bytes");
            let c = ctx(&d, Some(&d.report));
            let requests = lab_requests(&d.req, &c, &kept(&d.req));
            let p = patient(&d.req, &c, requests.first());
            let expected = &crate::fixture_overrides::expected(&name, "payload", &f);
            if let Some(e) = diff(&format!("{name}.lab_requests"), &expected["lab_requests"], &Value::Array(requests)) {
                failures.push(e);
            }
            if let Some(e) = diff(&format!("{name}.patient"), &expected["patient"], &p) {
                failures.push(e);
            }
        }
        assert!(cases >= 42, "expected at least 42 fixtures, found {cases}");
        assert!(failures.is_empty(), "{} problems over {cases} fixtures:\n{}", failures.len(), failures.join("\n"));
    }

    // ---- ordered panels and the linker ----

    fn orders(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    fn runs(list: &[(&str, f64)]) -> Vec<(String, f64)> {
        list.iter().map(|(c, i)| (c.to_string(), *i)).collect()
    }

    #[test]
    fn ordered_panels_keep_duplicates_and_number_from_one() {
        let sets = obr_sets(&orders(&["HIVVL", "", "CD4", " HIVVL ", "  "]));
        let got: Vec<(u32, &str)> = sets.iter().map(|s| (s.id, s.panel_code.as_str())).collect();
        assert_eq!(got, vec![(1, "HIVVL"), (2, "CD4"), (3, "HIVVL")]);
        assert!(obr_sets(&[]).is_empty());
    }

    #[test]
    fn the_second_run_of_a_panel_goes_to_its_second_order() {
        let sets = obr_sets(&orders(&["HIVVL", "CD4", "HIVVL"]));
        let l = Linker::new(&sets, &runs(&[("HIVVL", 1.0), ("HIVVL", 2.0), ("CD4", 1.0)]));
        assert_eq!(l.obr("HIVVL", 1.0), Some(1));
        assert_eq!(l.obr("HIVVL", 2.0), Some(3));
        assert_eq!(l.obr("CD4", 1.0), Some(2));
        // The rank is by index, not by the order the runs arrive in.
        let l = Linker::new(&sets, &runs(&[("HIVVL", 5.0), ("HIVVL", 2.0), ("HIVVL", 5.0)]));
        assert_eq!(l.obr("HIVVL", 2.0), Some(1));
        assert_eq!(l.obr("HIVVL", 5.0), Some(3));
    }

    #[test]
    fn an_index_above_100_counts_as_that_index_less_100() {
        let sets = obr_sets(&orders(&["COL"]));
        let l = Linker::new(&sets, &runs(&[("COL", 1.0), ("COL", 101.0)]));
        assert_eq!(l.obr("COL", 101.0), Some(1));
        assert_eq!(l.obr("COL", 1.0), Some(1));
        let l = Linker::new(&sets, &runs(&[("COL", 101.0)]));
        assert_eq!(l.obr("COL", 1.0), Some(1));
        // 100 itself is kept, so it is a second base.
        let sets = obr_sets(&orders(&["COL", "COL"]));
        let l = Linker::new(&sets, &runs(&[("COL", 100.0), ("COL", 200.0)]));
        assert_eq!(l.obr("COL", 100.0), Some(1));
        assert_eq!(l.obr("COL", 200.0), Some(1));
    }

    #[test]
    fn a_spare_runs_result_links_to_the_last_order() {
        let sets = obr_sets(&orders(&["P"]));
        let l = Linker::new(&sets, &runs(&[("P", 1.0), ("P", 2.0)]));
        assert_eq!(l.obr("P", 1.0), Some(1));
        assert_eq!(l.obr("P", 2.0), Some(1));
        // With two orders, a third order number joins the second order, not the first.
        let sets = obr_sets(&orders(&["P", "Q", "P"]));
        let l = Linker::new(&sets, &runs(&[("P", 3.0), ("P", 1.0), ("P", 2.0)]));
        assert_eq!((l.obr("P", 1.0), l.obr("P", 2.0), l.obr("P", 3.0)), (Some(1), Some(3), Some(3)));
    }

    #[test]
    fn order_of_base_puts_a_spare_number_in_the_last_order() {
        let bases = [1.0, 2.0, 3.0];
        let got: Vec<Option<usize>> = bases.iter().map(|&b| order_of_base(&bases, 2, b)).collect();
        assert_eq!(got, vec![Some(0), Some(1), Some(1)]);
        assert!(bases.iter().all(|&b| order_of_base(&bases, 0, b).is_none()));
        // A number that is not one of the code's is in no order.
        assert_eq!(order_of_base(&bases, 2, 4.0), None);
        // NaN is found as `includes` finds it, and minus zero is zero.
        assert_eq!(order_of_base(&[f64::NAN, 0.0], 2, f64::NAN), Some(0));
        assert_eq!(order_of_base(&[f64::NAN, 0.0], 2, -0.0), Some(1));
    }

    #[test]
    fn a_code_with_no_order_links_to_nothing() {
        let sets = obr_sets(&orders(&["A"]));
        let l = Linker::new(&sets, &runs(&[("A", 1.0), ("A", 2.0), ("B", 1.0)]));
        assert_eq!(l.obr("A", 1.0), Some(1));
        assert_eq!(l.obr("B", 1.0), None);
        assert_eq!(l.obr("A", 3.0), None);
        // Codes are exact: no trim, no case folding.
        assert_eq!(l.obr("a", 1.0), None);
    }

    #[test]
    fn a_panel_index_that_is_not_a_number_ranks_where_v8_sorts_it() {
        // `[3, NaN, 1].sort((a, b) => a - b)` is `[3, NaN, 1]` in Node 24, and
        // `[5, 3, NaN, 1, 2]` sorts to `[1, 2, 3, 5, NaN]`.
        let sets = obr_sets(&orders(&["A", "A", "A"]));
        let l = Linker::new(&sets, &runs(&[("A", 3.0), ("A", f64::NAN), ("A", 1.0)]));
        assert_eq!((l.obr("A", 3.0), l.obr("A", f64::NAN), l.obr("A", 1.0)), (Some(1), Some(2), Some(3)));
        let sets = obr_sets(&orders(&["A", "A", "A", "A", "A"]));
        let l = Linker::new(&sets, &runs(&[("A", 5.0), ("A", 3.0), ("A", f64::NAN), ("A", 1.0), ("A", 2.0)]));
        let got: Vec<Option<u32>> = [1.0, 2.0, 3.0, 5.0, f64::NAN].iter().map(|&i| l.obr("A", i)).collect();
        assert_eq!(got, vec![Some(1), Some(2), Some(3), Some(4), Some(5)]);
        // Two runs that are not numbers are one base, as `includes` finds NaN.
        let sets = obr_sets(&orders(&["A", "A"]));
        let l = Linker::new(&sets, &runs(&[("A", f64::NAN), ("A", f64::NAN), ("A", 1.0)]));
        assert_eq!((l.obr("A", f64::NAN), l.obr("A", 1.0)), (Some(1), Some(2)));
        // Minus zero is zero.
        let l = Linker::new(&sets, &runs(&[("A", -0.0)]));
        assert_eq!(l.obr("A", 0.0), Some(1));
    }

    // ---- registration facts ----

    #[test]
    fn registration_facts_read_single_bytes_and_zero_is_none() {
        let tz = site("tanzania").unwrap();
        let mut b = vec![0u8; 420];
        b[333] = 8;
        b[414] = 0;
        b[417] = 44;
        b[418] = 1;
        b[409] = 2;
        let f = registration_facts(&latin1(&b), tz);
        assert_eq!(f, RegistrationFacts { request_type: Some("E".into()), age_years: None, age_days: Some(300), newborn: true });
        b[333] = 0;
        b[414] = 37;
        b[417] = 0;
        b[418] = 0;
        b[409] = 1;
        let f = registration_facts(&latin1(&b), tz);
        assert_eq!(f, RegistrationFacts { request_type: Some("D".into()), age_years: Some(37), age_days: None, newborn: false });
        // A byte with no request type is none.
        b[333] = 3;
        assert_eq!(registration_facts(&latin1(&b), tz).request_type, None);
        // Past the end of the blob, or a site with no offsets, nothing is read.
        let short = registration_facts(&latin1(&b[..418]), tz);
        assert_eq!((short.age_days, short.age_years), (None, Some(37)));
        let none = RegistrationFacts { request_type: None, age_years: None, age_days: None, newborn: false };
        assert_eq!(registration_facts(&[], tz), none);
        assert_eq!(registration_facts(&latin1(&b), &BLANK), none);
    }

    // ---- status per OBR ----

    /// An 80-byte header with `bytes` placed at their offsets.
    fn header(parts: &[(usize, &[u8])]) -> Vec<char> {
        let mut h = vec![0u8; 80];
        for (at, bytes) in parts {
            h[*at..*at + bytes.len()].copy_from_slice(bytes);
        }
        latin1(&h)
    }

    /// The plain-numeric request with its runs replaced by one run per code, index 1.
    fn request_with_runs(runs: Vec<(&str, f64, Option<&str>, Vec<char>)>) -> Request {
        let mut req = fixture("plain-numeric").req;
        let template = req.test_runs[0].clone();
        req.test_runs = runs
            .into_iter()
            .map(|(code, index, datestamp, header)| {
                let mut r = template.clone();
                r.test_code = code.to_string();
                r.test_index = index;
                r.datestamp = datestamp.map(str::to_string);
                r.header = header;
                r
            })
            .collect();
        req
    }

    const REVIEWED_AT: &[u8] = &[13, 9, 0xE2, 0x07, 30, 14]; // 2018-09-13 14:30
    const ANALYSED_AT: &[u8] = &[12, 9, 0xE2, 0x07, 5, 8]; // 2018-09-12 08:05

    #[test]
    fn status_is_x_when_rejected_i_when_empty_f_when_reviewed_else_r() {
        let tz = site("tanzania").unwrap();
        let reviewed = header(&[(77, b"ZZT"), (21, REVIEWED_AT), (15, ANALYSED_AT), (56, b"AN01"), (74, b"TT")]);
        let req = request_with_runs(vec![
            ("A", 1.0, None, reviewed.clone()),
            ("B", 1.0, None, reviewed.clone()),
            ("C", 1.0, None, reviewed.clone()),
            ("D", 1.0, None, header(&[(77, b"\0 \0"), (21, REVIEWED_AT)])),
        ]);
        let sets = obr_sets(&orders(&["A", "B", "C", "D"]));
        let l = Linker::new(&sets, &runs(&[("A", 1.0), ("B", 1.0), ("C", 1.0), ("D", 1.0)]));
        let got = status_by_obr(&req, &l, &[(1, 3), (2, 0), (3, 2), (4, 1)], &[1], tz);
        let ids: Vec<u32> = got.iter().map(|(id, _)| *id).collect();
        assert_eq!(ids, vec![1, 2, 3, 4]);
        let status: Vec<Option<char>> = got.iter().map(|(_, s)| s.status).collect();
        assert_eq!(status, vec![Some('X'), Some('I'), Some('F'), Some('R')]);
        let c = got[2].1.clone();
        let at = c.authorised_at.unwrap();
        assert_eq!((at.year, at.month0, at.day, at.hour, at.minute), (2018, 8, 13, 14, 30));
        let an = c.analysis_at.unwrap();
        assert_eq!((an.day, an.hour, an.minute), (12, 8, 5));
        assert_eq!(c.analyzer_code.as_deref(), Some("AN01"));
        assert_eq!(c.tester_initials.as_deref(), Some("TT"));
        assert_eq!(c.reviewer_initials.as_deref(), Some("ZZT"));
        // Only F carries the authorised time. X and I keep the header's other facts.
        assert_eq!(got[0].1.authorised_at, None);
        assert_eq!(got[0].1.reviewer_initials.as_deref(), Some("ZZT"));
        assert_eq!(got[1].1.authorised_at, None);
        assert_eq!(got[3].1.authorised_at, None);
        assert_eq!(got[3].1.reviewer_initials, None);
    }

    #[test]
    fn the_latest_run_decides_and_the_first_run_gives_the_analysis_time() {
        let tz = site("tanzania").unwrap();
        let early = header(&[(15, ANALYSED_AT), (77, b"OLD")]);
        let late = header(&[(15, REVIEWED_AT)]);
        // Both runs are one OBR (101 is the second slot of 1). Index 101 is later by datestamp, so
        // it decides status (R, no initials); index 1 is the first run.
        let req = request_with_runs(vec![
            ("A", 101.0, Some("2019-03-07T00:00:00.000Z"), late),
            ("A", 1.0, Some("2019-03-06T00:00:00.000Z"), early),
        ]);
        let sets = obr_sets(&orders(&["A"]));
        let l = Linker::new(&sets, &runs(&[("A", 101.0), ("A", 1.0)]));
        let got = status_by_obr(&req, &l, &[(1, 1)], &[], tz);
        let s = &got[0].1;
        assert_eq!(s.status, Some('R'));
        assert_eq!(s.reviewer_initials, None);
        assert_eq!(s.analysis_at.map(|c| c.day), Some(12));
    }

    #[test]
    fn a_site_with_no_reviewer_slot_gives_no_status() {
        let req = request_with_runs(vec![
            ("A", 1.0, None, header(&[(77, b"ZZT")])),
            ("B", 1.0, None, header(&[(77, b"ZZT")])),
            ("C", 1.0, None, header(&[(77, b"ZZT")])),
        ]);
        let sets = obr_sets(&orders(&["A", "B", "C"]));
        let l = Linker::new(&sets, &runs(&[("A", 1.0), ("B", 1.0), ("C", 1.0)]));
        let got = status_by_obr(&req, &l, &[(1, 2), (2, 0), (3, 1)], &[3], &BLANK);
        let status: Vec<Option<char>> = got.iter().map(|(_, s)| s.status).collect();
        assert_eq!(status, vec![None, Some('I'), Some('X')]);
        assert!(got.iter().all(|(_, s)| s.reviewer_initials.is_none() && s.analysis_at.is_none()));
    }

    // ---- header dates ----

    #[test]
    fn a_header_date_outside_2000_to_2100_or_at_midnight_is_none() {
        let long = |bytes: &[u8]| header_long_datetime(&header(&[(21, bytes)]), 21);
        let c = long(&[1, 1, 0xD0, 0x07, 1, 0]).unwrap(); // 2000-01-01 00:01
        assert_eq!((c.year, c.month0, c.day, c.hour, c.minute, c.second), (2000, 0, 1, 0, 1, 0));
        assert!(long(&[31, 12, 0xCF, 0x07, 0, 10]).is_none()); // 1999
        assert!(long(&[1, 1, 0x35, 0x08, 0, 10]).is_none()); // 2101
        assert!(long(&[31, 12, 0x34, 0x08, 59, 23]).is_some()); // 2100-12-31 23:59
        assert!(long(&[1, 1, 0xE2, 0x07, 0, 0]).is_none()); // midnight
        assert!(long(&[1, 1, 0xE2, 0x07, 0, 24]).is_none()); // hour 24
        assert!(long(&[1, 1, 0xE2, 0x07, 60, 1]).is_none()); // minute 60
        // A date that rolls over is checked after the roll: 2100-12-32 is 2101-01-01.
        assert!(long(&[32, 12, 0x34, 0x08, 0, 10]).is_none());
        // Too near the end of the header.
        assert!(header_long_datetime(&header(&[(76, &[1, 1, 0xE2, 0x07])]), 76).is_none());
        assert!(header_long_datetime(&header(&[]), usize::MAX).is_none());
        // Short: 2019-01-23 15:42:52, then 1980.
        let c = header_short_datetime(&header(&[(10, &[0x5A, 0x7D, 0x37, 0x4E])]), 10).unwrap();
        assert_eq!((c.year, c.month0, c.day, c.hour, c.minute, c.second), (2019, 0, 23, 15, 42, 52));
        assert!(header_short_datetime(&header(&[(10, &[0x5A, 0x7D, 0x21, 0x00])]), 10).is_none());
        assert!(header_short_datetime(&header(&[]), 77).is_none());
        assert!(header_short_datetime(&header(&[]), usize::MAX).is_none());
    }

    // ---- text dates and ages ----

    #[test]
    fn disa_to_iso_turns_month_day_year_round_and_passes_other_text() {
        assert_eq!(disa_to_iso(Some("01/23/2019 15:42")), Some("2019-01-23T15:42:00".into()));
        assert_eq!(disa_to_iso(Some(" 01/23/2019  15:42:07 ")), Some("2019-01-23T15:42:07".into()));
        assert_eq!(disa_to_iso(Some("01/23/2019")), Some("2019-01-23".into()));
        assert_eq!(disa_to_iso(Some("2019-01-23")), Some("2019-01-23".into()));
        assert_eq!(disa_to_iso(Some("01/23/2019 15")), Some("01/23/2019 15".into()));
        assert_eq!(disa_to_iso(Some("1/23/2019 15:42")), Some("1/23/2019 15:42".into()));
        assert_eq!(disa_to_iso(Some("  ")), None);
        assert_eq!(disa_to_iso(None), None);
    }

    #[test]
    fn dob_to_iso_takes_only_a_month_day_year_date() {
        assert_eq!(dob_to_iso(Some(" 03/04/2019 ")), Some("2019-03-04".into()));
        // No calendar check, as the toolchain does none.
        assert_eq!(dob_to_iso(Some("13/45/2019")), Some("2019-13-45".into()));
        assert_eq!(dob_to_iso(Some("03/04/2019 10:00")), None);
        assert_eq!(dob_to_iso(None), None);
    }

    #[test]
    fn ages_follow_the_calendar_and_a_birth_after_the_reference_is_none() {
        assert_eq!(age_years_between("2000-03-01", "2020-02-29T10:00:00"), Some(19));
        assert_eq!(age_years_between("2000-03-01", "2020-03-01"), Some(20));
        assert_eq!(age_years_between("2020-03-01", "2020-02-29"), None);
        assert_eq!(age_days_between("2020-01-01", "2020-01-02T00:00:00"), Some(1));
        assert_eq!(age_days_between("2020-01-01", "2020-01-01T23:59:59"), Some(0));
        assert_eq!(age_days_between("2020-01-02", "2020-01-01T23:00:00"), None);
        // V8 refuses month 13 and day 0, and rolls 30 February into March.
        assert_eq!(age_days_between("2020-13-01", "2021-01-01"), None);
        assert_eq!(age_days_between("2020-01-00", "2021-01-01"), None);
        assert_eq!(age_days_between("2020-02-30", "2020-03-02"), Some(1));
        assert_eq!(age_years_between("2020-02-30", "2021-03-01"), Some(1));
        assert_eq!(age_days_between("2020-01-01", "not a date"), None);
        // Hour 24 is the next midnight; hour 25 is refused.
        assert_eq!(age_days_between("2020-01-01", "2020-01-01T24:00:00"), Some(1));
        assert_eq!(age_days_between("2020-01-01", "2020-01-01T25:00:00"), None);
    }

    #[test]
    fn a_reference_date_with_a_year_that_is_not_four_digits_gives_an_age() {
        // `new Date(refIso)` and `Date.parse` in Node 24 with TZ=UTC.
        let cases = [
            ("2000-03-01", "01/01/20190", 18_189, 6_643_702),
            ("2000-03-01", "12/31/10000 23:59", 8_000, 2_922_245),
            ("2000-03-01", "03/12/65556 15:15", 63_556, 23_213_363),
            ("2020-01-01", "01/01/20190 08:15", 18_170, 6_636_457),
        ];
        for (birth, reference, years, days) in cases {
            assert_eq!(age_years_between(birth, reference), Some(years), "{reference}");
            assert_eq!(age_days_between(birth, reference), Some(days), "{reference}");
        }
    }

    #[test]
    fn a_reference_date_with_no_time_gives_the_age_its_midnight_gave() {
        // The payload's texts for a zero-time date, beside the ones it wrote at 00:00 before.
        for (date, at_midnight) in [("2019-03-05", "2019-03-05T00:00:00"), ("06/15/219", "06/15/219 00:00"), ("11/10/65556", "11/10/65556 00:00")] {
            assert!(age_days_between("0100-01-01", date).is_some(), "{date}");
            assert_eq!(age_years_between("0100-01-01", date), age_years_between("0100-01-01", at_midnight), "{date}");
            assert_eq!(age_days_between("0100-01-01", date), age_days_between("0100-01-01", at_midnight), "{date}");
        }
        // Born 4 March 1989, received 5 March 2019: 30 years, and 30 * 365 + 7 leap days + 1 days.
        assert_eq!(age_years_between("1989-03-04", "2019-03-05"), Some(30));
        assert_eq!(age_days_between("1989-03-04", "2019-03-05"), Some(10_958));
    }

    #[test]
    fn a_date_and_time_with_a_space_or_a_lower_case_t_gives_an_age() {
        // Shapes the audit's reader read and this one did not. V8 reads both.
        assert_eq!(age_days_between("2019-03-03", "2019-03-04 07:00"), Some(1));
        assert_eq!(age_days_between("2019-03-03", "2019-03-04t07:00"), Some(1));
    }

    // ---- documentation ----

    #[test]
    fn documentation_is_a_listed_panel_or_parameter_or_a_questionnaire_context() {
        let d = fixture("documentation-panel-beside-real-panel");
        let c = ctx(&d, None);
        let all = kept(&d.req);
        let doc: Vec<(&str, &str)> =
            all.iter().filter(|o| is_documentation(o, &c)).map(|o| (o.panel_code.as_str(), o.param_code.as_str())).collect();
        // ARTID is a listed panel; FXQ01 sits on a real panel but has a questionnaire context.
        assert_eq!(doc, vec![("ARTID", "FXT01"), ("FXP01", "FXQ01")]);
        assert!(d.cb.is_questionnaire_param("FXQ01") && !d.cb.is_questionnaire_param("FXN01"));
        let mut o = all[0].clone();
        o.panel_code = "VLID".into();
        assert!(is_documentation(&o, &c));
        o.panel_code = "vlid".into();
        o.param_code = "NOT-A-PARAM".into();
        assert!(!is_documentation(&o, &c));
    }

    // ---- lab requests ----

    #[test]
    fn received_at_falls_back_to_registered() {
        let mut d = fixture("plain-numeric");
        d.req.received_in_lab = None;
        d.req.registered = Some("03/05/2019 08:15".into());
        let all = kept(&d.req);
        let c = ctx(&d, None);
        let r = &lab_requests(&d.req, &c, &all)[0];
        assert_eq!(r["received_at"], json!("2019-03-05T08:15:00"));
        assert_eq!(r["registered_at"], json!("2019-03-05T08:15:00"));
        d.req.registered = None;
        let c = ctx(&d, None);
        let r = &lab_requests(&d.req, &c, &all)[0];
        assert_eq!((r["received_at"].clone(), r["registered_at"].clone()), (Value::Null, Value::Null));
    }

    /// The fixture's registration record with the collected date set to 4 March 2019 and its two
    /// time bytes (163 and 164) set to `time`, read by the record decoder.
    fn collected_from_record(input: &Value, time: [u8; 2]) -> Option<String> {
        let mut bytes = crate::text::base64_decode(input["rows"]["registration"][0]["REGDAT4_STATUS"].as_str().unwrap());
        bytes[159..163].copy_from_slice(&[4, 3, 0xE3, 0x07]);
        bytes[163..165].copy_from_slice(&time);
        crate::records::registration(&bytes).collected
    }

    #[test]
    fn a_collected_date_with_no_time_reaches_the_payload_as_a_date_only() {
        let input = fixtures().into_iter().find(|(n, _)| n == "plain-numeric").unwrap().1["input"].clone();
        let mut d = decode(&input);
        d.req.collected = collected_from_record(&input, [0, 0]);
        let all = kept(&d.req);
        let c = ctx(&d, None);
        assert_eq!(lab_requests(&d.req, &c, &all)[0]["collected_datetime"], json!("2019-03-04"));
        // With the time 10:05 it keeps the time.
        d.req.collected = collected_from_record(&input, [5, 10]);
        let c = ctx(&d, None);
        assert_eq!(lab_requests(&d.req, &c, &all)[0]["collected_datetime"], json!("2019-03-04T10:05:00"));
    }

    fn report_with(severity: Severity) -> AuditReport {
        AuditReport {
            lab_number: String::new(),
            request_id: String::new(),
            scanned_panels: 0,
            scanned_observations: 0,
            anomalies: vec![Anomaly {
                class: "panel_specimen_mismatch",
                severity,
                message: String::new(),
                panel_code: None,
                panel_index: None,
                observation_code: None,
                details: serde_json::Map::new(),
            }],
            max_severity: Some(severity),
        }
    }

    #[test]
    fn the_specimen_system_changes_only_for_a_mismatch_with_results() {
        let d = fixture("plain-numeric");
        let all = kept(&d.req);
        let system = |report: Option<&AuditReport>| {
            let c = ctx(&d, report);
            lab_requests(&d.req, &c, &all)[0]["specimen_code"]["system_id"].clone()
        };
        assert_eq!(system(None), json!("DEFAULT_SPEC"));
        assert_eq!(system(Some(&report_with(Severity::Error))), json!("DEFAULT_SPEC"));
        assert_eq!(system(Some(&report_with(Severity::Info))), json!("DEFAULT_SPEC"));
        assert_eq!(system(Some(&report_with(Severity::Warn))), json!("DEFAULT_SPEC_ANOMALY"));
        // The code and its description stay as recorded.
        let c = ctx(&d, None);
        let spec = lab_requests(&d.req, &c, &all)[0]["specimen_code"].clone();
        assert_eq!(spec["concept_code"], json!("FXS01"));
    }

    #[test]
    fn request_attributes_come_in_the_fixed_order_and_only_with_a_value() {
        let mut d = fixture("plain-numeric");
        d.req.therapy_text = None;
        d.req.therapy = Some(" T ".into());
        d.req.folder_no = None;
        d.req.reference_number = Some("R".into());
        d.req.unique_id = Some("   ".into());
        let mut blob = vec![0u8; 420];
        blob[409] = 2;
        d.req.registration_blob = latin1(&blob);
        let all = kept(&d.req);
        let c = ctx(&d, None);
        let r = &lab_requests(&d.req, &c, &all)[0];
        assert_eq!(
            r["source_payload"]["request_facts"]["attributes"],
            json!([
                { "code": "therapy", "valueString": "T" },
                { "code": "reference-numbers", "valueString": "R" },
                { "code": "newborn", "valueBoolean": true },
            ])
        );
        assert_eq!(r["therapy"], json!("T"));
        d.req.therapy = None;
        d.req.reference_number = None;
        d.req.registration_blob = Vec::new();
        let c = ctx(&d, None);
        let facts = lab_requests(&d.req, &c, &all)[0]["source_payload"]["request_facts"].clone();
        assert!(facts.get("attributes").is_none(), "{facts}");
        assert!(facts.get("request_type").is_none(), "{facts}");
    }

    #[test]
    fn a_date_of_birth_from_the_age_is_the_last_attribute_and_only_when_set() {
        let mut d = fixture("plain-numeric");
        d.req.therapy_text = None;
        d.req.therapy = Some("T".into());
        d.req.folder_no = None;
        d.req.reference_number = None;
        d.req.unique_id = None;
        let mut blob = vec![0u8; 420];
        blob[409] = 2;
        d.req.registration_blob = latin1(&blob);
        d.req.dob_from_age = true;
        let all = kept(&d.req);
        let attributes = |d: &Decoded| lab_requests(&d.req, &ctx(d, None), &all)[0]["source_payload"]["request_facts"].get("attributes").cloned();
        assert_eq!(
            attributes(&d),
            Some(json!([
                { "code": "therapy", "valueString": "T" },
                { "code": "newborn", "valueBoolean": true },
                { "code": "birth-date-estimated", "valueBoolean": true },
            ]))
        );
        // The only attribute.
        d.req.therapy = None;
        d.req.registration_blob = Vec::new();
        assert_eq!(attributes(&d), Some(json!([{ "code": "birth-date-estimated", "valueBoolean": true }])));
        // Not set: not sent, and no `false` either.
        d.req.dob_from_age = false;
        assert_eq!(attributes(&d), None);
        d.req.therapy = Some("T".into());
        assert_eq!(attributes(&d), Some(json!([{ "code": "therapy", "valueString": "T" }])));
        // Every lab request of the request carries it.
        let mut two = fixture("documentation-panel-beside-real-panel");
        two.req.dob_from_age = true;
        let all = kept(&two.req);
        let requests = lab_requests(&two.req, &ctx(&two, None), &all);
        assert!(requests.len() >= 2, "{}", requests.len());
        for r in &requests {
            let list = r["source_payload"]["request_facts"]["attributes"].as_array().unwrap();
            assert_eq!(list.last(), Some(&json!({ "code": "birth-date-estimated", "valueBoolean": true })));
        }
    }

    #[test]
    fn a_request_with_no_ordered_panel_has_no_lab_request_and_still_a_patient() {
        let d = fixture("no-ordered-panels");
        let c = ctx(&d, Some(&d.report));
        let all = kept(&d.req);
        assert!(lab_requests(&d.req, &c, &all).is_empty());
        let p = patient(&d.req, &c, None);
        assert_eq!(p["patient_guid"], json!(format!("TZDISA{}", d.req.lab_number.trim())));
    }

    #[test]
    fn a_middle_name_reaches_the_patient_and_none_is_null() {
        let d = fixture("plain-numeric");
        let c = ctx(&d, Some(&d.report));
        for (middle, want) in [(Some("MARY"), json!("MARY")), (None, Value::Null), (Some("  "), Value::Null)] {
            let mut req = d.req.clone();
            req.middle_name = middle.map(str::to_string);
            assert_eq!(patient(&req, &c, None)["middlename"], want, "{middle:?}");
        }
    }

    #[test]
    fn a_birth_row_date_reaches_the_patient_as_a_registration_date_does() {
        // The fixture's first birth row is 1990-05-06T00:00:00.000, decoded through the rows.
        let d = fixture("birth-row");
        let c = ctx(&d, Some(&d.report));
        let requests = lab_requests(&d.req, &c, &kept(&d.req));
        let p = patient(&d.req, &c, requests.first());
        assert_eq!(p["date_of_birth"], json!("1990-05-06"));
        assert!(p["patient_data"].get("dob_or_age_raw").is_none(), "{}", p["patient_data"]);
        // Received 2019-03-05, born 1990-05-06: 2019 - 1990 = 29, less 1 as May is not reached.
        assert_eq!(p["patient_data"]["age_years_at_received"], json!(28));

        let mut registered = fixture("birth-row");
        registered.req.dob_age = Some("05/06/1990".into());
        let c = ctx(&registered, Some(&registered.report));
        let requests = lab_requests(&registered.req, &c, &kept(&registered.req));
        assert_eq!(patient(&registered.req, &c, requests.first()), p);
    }
}
