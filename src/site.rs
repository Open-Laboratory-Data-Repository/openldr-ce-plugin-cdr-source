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
    /// Collection information panels. These panels hold information typed in, not a laboratory
    /// step, and the document can be written before the laboratory registers the sample. Only the
    /// dates rule reads this list: an order row on one of these panels gives it no pair. The panels
    /// still leave as lab results.
    pub info_panels: &'static [&'static str],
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
    /// How many leading characters of the lab number are the laboratory's code. 0 names none.
    pub lab_code_len: usize,
}

/// A site with no settings: every optional field empty. The toolchain uses this for a site with no file.
pub const BLANK: SiteProfile = SiteProfile {
    name: "blank",
    doc_panels: &[],
    info_panels: &[],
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
    lab_code_len: 0,
};

/// Request attribute codes in urn:openldr:cs:request-attribute. Same for every site.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RequestAttributes {
    pub therapy: Option<&'static str>,
    pub folder_number: Option<&'static str>,
    pub reference_numbers: Option<&'static str>,
    pub unique_id: Option<&'static str>,
    pub newborn: Option<&'static str>,
    /// A date of birth worked out from the stored age, not read from a birth row. Last in the
    /// fixed order, and sent only when set, as `newborn` is.
    pub birth_date_estimated: Option<&'static str>,
}

// Copied on 2026-11-15 from cdr-toolchain config/request-attributes.yaml, except
// `birth_date_estimated`: the toolchain has no such attribute (fault `birth-date-estimated`,
// docs/fault-catalogue.md A9).
pub const REQUEST_ATTRIBUTES: RequestAttributes = RequestAttributes {
    therapy: Some("therapy"),
    folder_number: Some("ordering-notes"),
    reference_numbers: Some("reference-numbers"),
    unique_id: Some("unique-id"),
    newborn: Some("newborn"),
    birth_date_estimated: Some("birth-date-estimated"),
};

// Copied on 2026-11-15 from cdr-toolchain config/tanzania.yaml.
static TANZANIA: SiteProfile = SiteProfile {
    name: "tanzania",
    // Non-test panels: these results are documentation, not lab results.
    doc_panels: &["ARTID", "EIDID", "VLID"],
    // Decided on 2026-11-16: TB Collection Info and Specimen Collection hold information typed
    // in, so the dates rule gives them no pair.
    info_panels: &["TBCOL", "COL"],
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
    // Counted 2026-11-16 on the restored databases: the first three characters of the lab number
    // equal v1's receiving laboratory code on 3,437,966 of 3,437,966 order rows.
    lab_code_len: 3,
};

/// Finds a profile by exact, case-sensitive name.
pub fn site(name: &str) -> Option<&'static SiteProfile> {
    match name {
        "tanzania" => Some(&TANZANIA),
        _ => None,
    }
}


#[cfg(test)]
mod tests {
    use super::*;

    fn tz() -> &'static SiteProfile {
        site("tanzania").unwrap()
    }

    #[test]
    fn lookup_is_exact_and_case_sensitive() {
        assert!(site("tanzania").is_some());
        assert!(site("Tanzania").is_none());
        assert!(site("zambia").is_none());
        assert!(site("").is_none());
    }
    #[test]
    fn name() {
        assert_eq!(tz().name, "tanzania");
    }
    #[test]
    fn doc_panels() {
        assert_eq!(tz().doc_panels, &["ARTID", "EIDID", "VLID"]);
    }
    #[test]
    fn info_panels() {
        assert_eq!(tz().info_panels, &["TBCOL", "COL"]);
        assert!(BLANK.info_panels.is_empty());
    }
    #[test]
    fn doc_params() {
        assert!(tz().doc_params.is_empty());
    }
    #[test]
    fn forms() {
        assert_eq!(
            tz().forms,
            &[("ARTID", "hiv_art_documentation"), ("EIDID", "eid_documentation"), ("VLID", "hiv_vl_documentation")]
        );
    }
    #[test]
    fn reviewer_initials() {
        assert_eq!(tz().reviewer_initials, Some(Slot { start: 77, end: 80 }));
    }
    #[test]
    fn reviewed_at() {
        assert_eq!(tz().reviewed_at, Some(HeaderDate::Long(21)));
    }
    #[test]
    fn analysis_at() {
        assert_eq!(tz().analysis_at, Some(HeaderDate::Long(15)));
    }
    #[test]
    fn analyzer_code() {
        assert_eq!(tz().analyzer_code, Some(Slot { start: 56, end: 61 }));
    }
    #[test]
    fn tester_initials() {
        assert_eq!(tz().tester_initials, Some(Slot { start: 74, end: 77 }));
    }
    #[test]
    fn request_type() {
        assert_eq!(tz().request_type, Some((333, &[(0u8, "D"), (8u8, "E")][..])));
    }
    #[test]
    fn age_years() {
        assert_eq!(tz().age_years, Some(414));
    }
    #[test]
    fn age_days() {
        assert_eq!(tz().age_days, Some(417));
    }
    #[test]
    fn the_age_decoder_and_the_site_profile_read_the_same_bytes() {
        use crate::records::{AGE_DAYS_AT, AGE_YEARS_AT};
        assert_eq!((AGE_YEARS_AT, AGE_DAYS_AT), (414, 417));
        assert_eq!(tz().age_years, Some(AGE_YEARS_AT));
        assert_eq!(tz().age_days, Some(AGE_DAYS_AT));
    }
    #[test]
    fn newborn() {
        assert_eq!(tz().newborn, Some((409, 2)));
    }
    #[test]
    fn limits() {
        assert_eq!(tz().limits, Some((103, 107)));
    }
    #[test]
    fn section_codes() {
        assert_eq!(
            tz().section_codes,
            &[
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
            ]
        );
    }
    #[test]
    fn request_attributes() {
        assert_eq!(REQUEST_ATTRIBUTES.therapy, Some("therapy"));
        assert_eq!(REQUEST_ATTRIBUTES.folder_number, Some("ordering-notes"));
        assert_eq!(REQUEST_ATTRIBUTES.reference_numbers, Some("reference-numbers"));
        assert_eq!(REQUEST_ATTRIBUTES.unique_id, Some("unique-id"));
        assert_eq!(REQUEST_ATTRIBUTES.newborn, Some("newborn"));
        assert_eq!(REQUEST_ATTRIBUTES.birth_date_estimated, Some("birth-date-estimated"));
    }
    #[test]
    fn lab_code_len() {
        assert_eq!(tz().lab_code_len, 3);
        assert_eq!(BLANK.lab_code_len, 0);
    }
    #[test]
    fn blank_has_nothing() {
        assert_eq!(BLANK.name, "blank");
        assert!(BLANK.doc_panels.is_empty() && BLANK.doc_params.is_empty() && BLANK.forms.is_empty());
        assert!(BLANK.section_codes.is_empty());
        assert!(BLANK.reviewer_initials.is_none() && BLANK.reviewed_at.is_none() && BLANK.analysis_at.is_none());
        assert!(BLANK.analyzer_code.is_none() && BLANK.tester_initials.is_none() && BLANK.request_type.is_none());
        assert!(BLANK.age_years.is_none() && BLANK.age_days.is_none() && BLANK.newborn.is_none() && BLANK.limits.is_none());
    }
}
