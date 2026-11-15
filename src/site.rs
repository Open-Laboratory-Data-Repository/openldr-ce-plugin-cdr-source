//! Site profiles: the measured byte positions and code lists for one laboratory deployment.
//!
//! The decode reads these instead of a settings file. A site with no profile is not decoded.

/// A byte range inside a blob. `end` is exclusive.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Slot {
    pub start: usize,
    pub end: usize,
}

/// A date in a blob header, given by the byte it starts at.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HeaderDate {
    /// `long-datetime` in the toolchain's settings.
    Long(usize),
    /// `short-datetime` in the toolchain's settings.
    Short(usize),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SiteProfile {
    pub name: &'static str,
    pub doc_panels: &'static [&'static str],
    pub doc_params: &'static [&'static str],
    /// Panel code to questionnaire form code, in the settings file's order.
    pub forms: &'static [(&'static str, &'static str)],
    pub reviewer_initials: Option<Slot>,
    pub reviewed_at: Option<HeaderDate>,
    pub analysis_at: Option<HeaderDate>,
    pub analyzer_code: Option<Slot>,
    pub tester_initials: Option<Slot>,
    /// The byte offset, and the pairs of (byte value, request type text).
    pub request_type: Option<(usize, &'static [(u8, &'static str)])>,
    pub age_years: Option<usize>,
    pub age_days: Option<usize>,
    /// The byte offset and the bit mask.
    pub newborn: Option<(usize, u8)>,
    /// Byte offsets of the (high limit, low limit) in PARMDICT_STATUS.
    pub limits: Option<(usize, usize)>,
    /// Section letters to section codes, in the settings file's order. The empty text is a blank section.
    pub section_codes: &'static [(&'static str, &'static str)],
}

/// A site with no settings: every optional field empty. The toolchain uses this for a site with no file.
pub const BLANK: SiteProfile = SiteProfile {
    name: "blank",
    doc_panels: &[],
    doc_params: &[],
    forms: &[],
    reviewer_initials: None,
    reviewed_at: None,
    analysis_at: None,
    analyzer_code: None,
    tester_initials: None,
    request_type: None,
    age_years: None,
    age_days: None,
    newborn: None,
    limits: None,
    section_codes: &[],
};

/// Request attribute codes in urn:openldr:cs:request-attribute. Same for every site.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RequestAttributes {
    pub therapy: Option<&'static str>,
    pub folder_number: Option<&'static str>,
    pub reference_numbers: Option<&'static str>,
    pub unique_id: Option<&'static str>,
    pub newborn: Option<&'static str>,
}

// Copied on 2026-11-15 from cdr-toolchain config/request-attributes.yaml.
pub const REQUEST_ATTRIBUTES: RequestAttributes = RequestAttributes {
    therapy: Some("therapy"),
    folder_number: Some("ordering-notes"),
    reference_numbers: Some("reference-numbers"),
    unique_id: Some("unique-id"),
    newborn: Some("newborn"),
};

// Copied on 2026-11-15 from cdr-toolchain config/tanzania.yaml.
static TANZANIA: SiteProfile = SiteProfile {
    name: "tanzania",
    // Non-test panels: these results are documentation, not lab results.
    doc_panels: &["ARTID", "EIDID", "VLID"],
    doc_params: &[],
    forms: &[("ARTID", "hiv_art_documentation"), ("EIDID", "eid_documentation"), ("VLID", "hiv_vl_documentation")],
    // TESTDATA_STATUS blob header, bytes 0 to 79; `end` is exclusive. Measured 2026-08-02 on 176,287
    // labelled panels: initials rule 98.91%, long date at 21 matches to the minute on 99.36%.
    reviewer_initials: Some(Slot { start: 77, end: 80 }),
    reviewed_at: Some(HeaderDate::Long(21)),
    // Measured 2026-09-29 against the v1 requests: analysis date 169,844 match, 0 mismatch;
    // analyzer code 170,465 agree, 0 mismatch; tester initials match (4% of names differ).
    analysis_at: Some(HeaderDate::Long(15)),
    analyzer_code: Some(Slot { start: 56, end: 61 }),
    tester_initials: Some(Slot { start: 74, end: 77 }),
    // Registration blob. Measured 2026-09-29 against the v1 requests. Request type: 93,161 D and
    // 5,098 E, no exceptions.
    request_type: Some((333, &[(0, "D"), (8, "E")])),
    // Age in years equals the v1 value on every row.
    age_years: Some(414),
    // Two bytes, little-endian (417 and 418); equals the v1 value.
    age_days: Some(417),
    // 3 of 3 v1 newborns; a thin base.
    newborn: Some((409, 2)),
    // PARMDICT_STATUS reporting limits, float32 little-endian; 0 means no limit. Measured
    // 2026-09-30 on the Tanzania PARMDICT.
    limits: Some((103, 107)),
    // TESTDICT.SECTION letter to section code. The empty text is a blank section.
    section_codes: &[
        ("V", "VR"),
        ("S", "SR"),
        ("C", "CH"),
        ("M", "MB"),
        ("H", "HM"),
        ("P", "PAR"),
        ("B", "BLB"),
        ("L", "OTH"),
        ("G", "OTH"),
        ("HT", "OTH"),
        ("TB", "OTH"),
        ("", "OTH"),
    ],
};

/// Finds a profile by exact, case-sensitive name.
pub fn site(name: &str) -> Option<&'static SiteProfile> {
    match name {
        "tanzania" => Some(&TANZANIA),
        _ => None,
    }
}

