//! The code book: the toolchain's dictionary lookups (`apps/cli/src/export/codebook.ts`).
//!
//! It keeps its own maps, keyed the way the toolchain keys them: exact and case-sensitive.
//! `Dictionaries`, which the decoder uses, keys by the SQL column instead. Both stay.

use crate::dict::{bytes_column, column, parameter_from_bytes, rows};
use crate::text::js_trim;
use serde_json::Value;
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq)]
pub struct ParmEntry {
    pub code: String,
    pub description: String,
    pub abbreviation: String,
    pub units: String,
    pub reference: String,
    pub context: i64,
    pub low_limit: Option<f64>,
    pub high_limit: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PanelEntry {
    pub code: String,
    pub description: String,
    pub abbreviation: String,
    pub section: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CommEntry {
    pub context: i64,
    pub code: String,
    pub description: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct UserEntry {
    pub code: String,
    pub description: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OrganismCategory {
    Bacteria,
    Fungus,
    Parasite,
    None,
}

impl OrganismCategory {
    /// The toolchain's name: `bacteria`, `fungus`, `parasite` or `none`.
    pub fn as_str(self) -> &'static str {
        match self {
            OrganismCategory::Bacteria => "bacteria",
            OrganismCategory::Fungus => "fungus",
            OrganismCategory::Parasite => "parasite",
            OrganismCategory::None => "none",
        }
    }
}

// PARMDICT contexts, from cdr-toolchain `apps/cli/src/export/codebook.ts:11-17`.
const CTX_GENERIC_ANTIBIOTIC: i64 = 79;
const CTX_TB_ANTIBIOTIC: i64 = 60;
const CTX_PATHOGEN_ID_PARAM: i64 = 50;
const CTX_SPECIMEN: i64 = 97;

/// Questionnaire contexts, from `codebook.ts:22-33`.
const QUESTIONNAIRE_CONTEXTS: [i64; 16] = [77, 88, 101, 102, 108, 110, 112, 131, 132, 133, 134, 135, 136, 137, 150, 155];

/// Organism codes that mean no growth, from `codebook.ts:299`.
const NO_GROWTH_CODES: [&str; 6] = ["NBG", "NF", "NG", "NFLO", "NORGS", "NOR"];

/// The stems of `FUNGUS_RE`, from `codebook.ts:67`.
const FUNGUS_WORDS: [&str; 28] = [
    "candida", "cryptoc", "aspergillus", "fusarium", "trichoph", "microsporum", "histoplasm", "mucor", "yeast", "fungi",
    "mould", "mold", "absidia", "acremonium", "alternaria", "bipolaris", "curvularia", "exophiala", "geotrichum",
    "hansenula", "madurella", "malassezia", "phialophora", "pichia", "rhizopus", "rhodotorula", "sporothrix", "torulopsis",
];

/// The stems of `PARASITE_RE`, from `codebook.ts:69`.
const PARASITE_WORDS: [&str; 17] = [
    "plasmodi", "trypanos", "leishman", "schistos", "filari", "giardia", "entamoeba", "cryptosporid", "toxoplasm",
    "trichomon", "ascaris", "strongyl", "hookworm", "hymenolep", "taenia", "necator", "enterobi",
];

/// JavaScript's `\w`: ASCII letters, digits and `_`.
fn is_word(c: Option<&char>) -> bool {
    matches!(c, Some(c) if c.is_ascii_alphanumeric() || *c == '_')
}

/// JavaScript's `\b` before position `at`.
fn boundary(d: &[char], at: usize) -> bool {
    let before = if at == 0 { Option::None } else { d.get(at - 1) };
    is_word(before) != is_word(d.get(at))
}

/// JavaScript's `\s`, the set `js_trim` strips.
fn is_space(c: char) -> bool {
    let mut buf = [0u8; 4];
    js_trim(c.encode_utf8(&mut buf)).is_empty()
}

/// Matches the lower-case ASCII `word` at `at`, ignoring ASCII case. Gives the end.
fn word_at(d: &[char], at: usize, word: &str) -> Option<usize> {
    let mut i = at;
    for w in word.chars() {
        match d.get(i) {
            Some(c) if c.to_ascii_lowercase() == w => i += 1,
            _ => return Option::None,
        }
    }
    Some(i)
}

/// `word` at `at`, then any run of `\s`. Gives the end.
fn word_then_spaces(d: &[char], at: usize, word: &str) -> Option<usize> {
    let mut i = word_at(d, at, word)?;
    while d.get(i).is_some_and(|&c| is_space(c)) {
        i += 1;
    }
    Some(i)
}

/// `\b(w1|w2|...)\b` at `at`: one of the alternatives, ending on a boundary.
fn any_word_at(d: &[char], at: usize, words: &[&str]) -> bool {
    boundary(d, at) && words.iter().any(|w| word_at(d, at, w).is_some_and(|end| boundary(d, end)))
}

/// `\b(w1|w2|...)` at `at`: one of the stems, starting on a boundary. Nothing is needed after it.
fn any_stem_at(d: &[char], at: usize, stems: &[&str]) -> bool {
    boundary(d, at) && stems.iter().any(|w| word_at(d, at, w).is_some())
}

/// True when the pattern matches at some position, as `RegExp.test` searches.
fn somewhere(d: &[char], at: impl Fn(usize) -> bool) -> bool {
    (0..=d.len()).any(at)
}

/// Bucket an organism description, as `classify` at `codebook.ts:82-91` does. The seven patterns
/// of `codebook.ts:46-69` are hand-coded. The fungus and parasite stems match at the start of a
/// word, with no boundary after them, so `plasmodi` matches `Plasmodium`. The toolchain wrote
/// `\b` after them and missed such words. That fault is fixed here on purpose.
pub fn classify(description: &str) -> OrganismCategory {
    let d: Vec<char> = js_trim(description).chars().collect();
    let d = d.as_slice();
    if d.is_empty() {
        return OrganismCategory::Bacteria;
    }
    // NO_FINDING_RE /^no\b/i, NOGROWTH_RE /^nogrowth\b/i.
    let at_start = |w: &str| word_at(d, 0, w).is_some_and(|end| boundary(d, end));
    // NO_GROWTH_RE /\b(normal\s*flora|sterile)\b/i.
    let no_growth = somewhere(d, |i| {
        boundary(d, i)
            && (word_then_spaces(d, i, "normal").and_then(|j| word_at(d, j, "flora")).is_some_and(|end| boundary(d, end))
                || word_at(d, i, "sterile").is_some_and(|end| boundary(d, end)))
    });
    if at_start("no") || at_start("nogrowth") || no_growth {
        return OrganismCategory::None;
    }
    // GRAM_STAIN_RE /\bgram\s*(positive|negative)\b/i.
    let gram = somewhere(d, |i| {
        boundary(d, i)
            && word_then_spaces(d, i, "gram").is_some_and(|j| ["positive", "negative"].iter().any(|w| word_at(d, j, w).is_some_and(|end| boundary(d, end))))
    });
    if gram {
        return OrganismCategory::Bacteria;
    }
    // NEGATIVE_RE /\bnegative\b/i.
    if somewhere(d, |i| any_word_at(d, i, &["negative"])) {
        return OrganismCategory::None;
    }
    if somewhere(d, |i| any_stem_at(d, i, &FUNGUS_WORDS)) {
        return OrganismCategory::Fungus;
    }
    if somewhere(d, |i| any_stem_at(d, i, &PARASITE_WORDS)) {
        return OrganismCategory::Parasite;
    }
    OrganismCategory::Bacteria
}

/// `readFloat32Limit` at `codebook.ts:150-156`: four bytes of the record, NUL kept, as a
/// little-endian float. None past the end, at zero, or when not finite.
fn read_limit(raw: &[char], offset: usize) -> Option<f64> {
    let bytes = raw.get(offset..offset.checked_add(4)?)?;
    let mut b = [0u8; 4];
    for (i, c) in bytes.iter().enumerate() {
        b[i] = (*c as u32 & 0xff) as u8;
    }
    let v = f32::from_le_bytes(b) as f64;
    if v.is_finite() && v != 0.0 {
        Some(v)
    } else {
        Option::None
    }
}

/// The toolchain's code book. Every lookup is exact and case-sensitive, except `user_entry`,
/// which trims its argument. When two rows give one key, the first wins.
#[derive(Debug, Default)]
pub struct Codebook {
    params: HashMap<String, ParmEntry>,
    panels: HashMap<String, PanelEntry>,
    organisms: HashMap<String, CommEntry>,
    specimens: HashMap<String, CommEntry>,
    users: HashMap<String, UserEntry>,
}

impl Codebook {
    /// `loadCodebook` at `codebook.ts:173-310`, from the rows `Dictionaries::from_rows` takes.
    /// `limits` is the site's (high, low) byte offsets of the reporting limits in the record.
    pub fn from_rows(dictionaries: &Value, limits: Option<(usize, usize)>) -> Result<Codebook, String> {
        let mut b = Codebook::default();

        // PARMDICT: every field from the record, keyed by the record's code (`:178-197`).
        for row in rows(dictionaries, "parameters")? {
            let p = parameter_from_bytes(&bytes_column(row, "PARMDICT_STATUS"));
            let code = js_trim(&p.code).to_string();
            if code.is_empty() || b.params.contains_key(&code) {
                continue;
            }
            let (high_limit, low_limit) = match limits {
                Some((high, low)) => (read_limit(&p.raw, high), read_limit(&p.raw, low)),
                Option::None => (Option::None, Option::None),
            };
            let entry = ParmEntry {
                code: code.clone(),
                description: js_trim(&p.description).to_string(),
                abbreviation: js_trim(&p.abbreviation).to_string(),
                units: js_trim(&p.units).to_string(),
                reference: js_trim(&p.reference).to_string(),
                context: p.context,
                low_limit,
                high_limit,
            };
            b.params.insert(code, entry);
        }

        // TESTDICT, from the columns (`:202-215`). A blank section is none.
        for row in rows(dictionaries, "panels")? {
            let code = js_trim(&column(row, "CODE")).to_string();
            if code.is_empty() || b.panels.contains_key(&code) {
                continue;
            }
            let section = js_trim(&column(row, "SECTION")).to_string();
            let entry = PanelEntry {
                code: code.clone(),
                description: js_trim(&column(row, "DESCRIPTION")).to_string(),
                abbreviation: js_trim(&column(row, "ABBREV")).to_string(),
                section: if section.is_empty() { Option::None } else { Some(section) },
            };
            b.panels.insert(code, entry);
        }

        // COMMDICT, contexts 50 and 97 only, as the toolchain's `WHERE [CONTEXT] IN (50, 97)` (`:220-239`).
        for row in rows(dictionaries, "comments")? {
            let context = match row.get("CONTEXT").and_then(Value::as_f64) {
                Some(c) if c == CTX_PATHOGEN_ID_PARAM as f64 => CTX_PATHOGEN_ID_PARAM,
                Some(c) if c == CTX_SPECIMEN as f64 => CTX_SPECIMEN,
                _ => continue,
            };
            let code = js_trim(&column(row, "CODE")).to_string();
            if code.is_empty() {
                continue;
            }
            let entry = CommEntry { context, code: code.clone(), description: js_trim(&column(row, "DESCRIPTION")).to_string() };
            let map = if context == CTX_PATHOGEN_ID_PARAM { &mut b.organisms } else { &mut b.specimens };
            map.entry(code).or_insert(entry);
        }

        // USERDIC6 (`:244-258`). A blank description falls back to the code.
        for row in rows(dictionaries, "users")? {
            let code = js_trim(&column(row, "CODE")).to_string();
            if code.is_empty() || b.users.contains_key(&code) {
                continue;
            }
            let description = js_trim(&column(row, "DESCRIPTION")).to_string();
            let description = if description.is_empty() { code.clone() } else { description };
            b.users.insert(code.clone(), UserEntry { code, description });
        }

        Ok(b)
    }

    fn context(&self, param_code: &str) -> Option<i64> {
        self.params.get(param_code).map(|p| p.context)
    }

    pub fn is_antibiotic(&self, param_code: &str) -> bool {
        matches!(self.context(param_code), Some(CTX_GENERIC_ANTIBIOTIC | CTX_TB_ANTIBIOTIC))
    }

    pub fn is_tb_antibiotic(&self, param_code: &str) -> bool {
        self.context(param_code) == Some(CTX_TB_ANTIBIOTIC)
    }

    pub fn is_pathogen_id_param(&self, param_code: &str) -> bool {
        self.context(param_code) == Some(CTX_PATHOGEN_ID_PARAM)
    }

    pub fn is_questionnaire_param(&self, param_code: &str) -> bool {
        self.context(param_code).is_some_and(|c| QUESTIONNAIRE_CONTEXTS.contains(&c))
    }

    pub fn param_entry(&self, param_code: &str) -> Option<&ParmEntry> {
        self.params.get(param_code)
    }

    pub fn panel_entry(&self, panel_code: &str) -> Option<&PanelEntry> {
        self.panels.get(panel_code)
    }

    /// Every specimen of the source's list (COMMDICT context 97), sorted by code. The list a person
    /// picks a corrected specimen from (demo.4 item 11).
    pub fn specimens_sorted(&self) -> Vec<&CommEntry> {
        let mut out: Vec<&CommEntry> = self.specimens.values().collect();
        out.sort_by(|a, b| a.code.cmp(&b.code));
        out
    }

    pub fn specimen_entry(&self, specimen_code: &str) -> Option<&CommEntry> {
        self.specimens.get(specimen_code)
    }

    pub fn organism_entry(&self, coded_value: &str) -> Option<&CommEntry> {
        self.organisms.get(coded_value)
    }

    pub fn user_entry(&self, user_code: &str) -> Option<&UserEntry> {
        self.users.get(js_trim(user_code))
    }

    /// The description's class; a bacteria answer then yields to the no-growth code list, which
    /// is checked against the code untrimmed (`codebook.ts:290-301`).
    pub fn organism_category(&self, coded_value: &str) -> OrganismCategory {
        let description = self.organisms.get(coded_value).map_or("", |e| e.description.as_str());
        let from_description = classify(description);
        if from_description != OrganismCategory::Bacteria {
            return from_description;
        }
        if NO_GROWTH_CODES.iter().any(|c| c.eq_ignore_ascii_case(coded_value)) {
            return OrganismCategory::None;
        }
        from_description
    }
}

#[cfg(test)]
mod tests {
    use super::OrganismCategory::*;
    use super::*;
    use serde_json::json;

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

    /// A PARMDICT record: code at 4, description at 12, abbreviation at 43, context at 121,
    /// units at 126, reference at 214.
    fn parm_record(code: &[u8], context: u8, extra: &[(usize, &[u8])]) -> Vec<u8> {
        let mut b = vec![0u8; 300];
        let mut put = |at: usize, bytes: &[u8]| b[at..at + bytes.len()].copy_from_slice(bytes);
        put(4, code);
        put(12, b"HIV viral load");
        put(43, b"VL");
        put(121, &[context]);
        put(126, b"copies/mL");
        put(214, b"< 20 copies");
        for (at, bytes) in extra {
            put(*at, bytes);
        }
        b
    }

    fn parm_row(sql_code: &str, record: &[u8]) -> Value {
        json!({ "CODE": sql_code, "DESCRIPTION": "DAMAGED", "ABBREV": "DAMAGED", "ACTIVE": " ", "PARMDICT_STATUS": b64(record) })
    }

    fn book(v: Value) -> Codebook {
        Codebook::from_rows(&v, Option::None).unwrap()
    }

    #[test]
    fn the_classifier_follows_its_order_of_rules() {
        for (d, want) in [
            ("", Bacteria),
            ("No growth", None),
            ("NOGROWTH after 48h", None),
            ("Normal flora", None),
            ("Gram negative bacilli", Bacteria),
            ("HIV negative", None),
            ("Candida albicans", Fungus),
            ("yeast cells", Fungus),
            ("Giardia lamblia", Parasite),
            ("sterile", None),
            ("Escherichia coli", Bacteria),
            ("Nocardia", Bacteria),
            ("Plasmodium falciparum", Parasite),
        ] {
            assert_eq!(classify(d), want, "{d}");
        }
    }

    #[test]
    fn the_classifier_reads_boundaries_and_spaces_as_javascript_does() {
        for (d, want) in [
            ("  no  ", None),
            ("no_growth", Bacteria),     // `_` is a word character, so `no` does not end there
            ("no-growth", None),         // `-` is not
            ("Normalflora", None),       // `\s*` allows no space
            ("normal\u{a0}\tflora", None), // a no-break space is JavaScript whitespace
            ("normal\u{85}flora", Bacteria), // U+0085 is not
            ("Non-sterile site", None),
            ("sterile2", Bacteria),
            ("gram  POSITIVE cocci", Bacteria),
            ("Grampositive", Bacteria),
            ("negatives", Bacteria),
            ("culture: negative.", None),
            ("Candida_albicans", Fungus), // a stem needs no boundary after it
            ("\u{e9}candida", Fungus), // a non-ASCII letter is not a word character
            ("Mould", Fungus),
            ("mold and giardia", Fungus), // fungus is checked before parasite
            ("Trichomonas", Parasite),
            ("trichomon", Parasite),
        ] {
            assert_eq!(classify(d), want, "{d:?}");
        }
    }

    #[test]
    fn a_stem_matches_at_the_start_of_a_word_only() {
        assert_eq!(classify("Plasmodium vivax"), Parasite);
        assert_eq!(classify("Cryptococcus neoformans"), Fungus);
        assert_eq!(classify("Xplasmodium"), Bacteria);
        assert_eq!(classify("Yeasts"), Fungus);
    }

    /// Compares `classify` to the golden answers, with the overrides applied. Gives the number of
    /// overridden descriptions, or every problem found. An override needs a description the golden
    /// file has and a `was` equal to the golden answer. A description whose answer differs from
    /// the golden answer needs an override, and that override's `now` must be the answer.
    fn check_against_golden(golden: &Value, overrides: &Value) -> Result<usize, Vec<String>> {
        let mut problems = Vec::new();
        let mut known: HashMap<&str, &str> = HashMap::new();
        for c in golden.as_array().unwrap() {
            known.insert(c["description"].as_str().unwrap(), c["category"].as_str().unwrap());
        }
        let mut now: HashMap<&str, &str> = HashMap::new();
        for o in overrides.as_array().unwrap() {
            let d = o["description"].as_str().unwrap();
            match known.get(d) {
                Option::None => problems.push(format!("override {d:?}: the golden file lacks it")),
                Some(was) if *was != o["was"].as_str().unwrap() => {
                    problems.push(format!("override {d:?}: was {}, the golden file says {was}", o["was"]))
                }
                Some(_) => {
                    if now.insert(d, o["now"].as_str().unwrap()).is_some() {
                        problems.push(format!("override {d:?}: listed twice"));
                    }
                }
            }
        }
        for c in golden.as_array().unwrap() {
            let d = c["description"].as_str().unwrap();
            let got = classify(d).as_str();
            let want = now.get(d).copied().unwrap_or_else(|| c["category"].as_str().unwrap());
            if got != want {
                problems.push(format!("{d:?}: want {want}, got {got}"));
            }
        }
        if problems.is_empty() {
            Ok(now.len())
        } else {
            Err(problems)
        }
    }

    #[test]
    fn the_classifier_agrees_with_the_toolchains_golden_file() {
        // Made by tests/generate-fixtures.mts from the toolchain's own classify over its
        // commdict-context50 fixture. The overrides list the 16 answers the stem fix moves.
        let golden: Value = serde_json::from_str(include_str!("../tests/data/classify-golden.json")).unwrap();
        let overrides: Value = serde_json::from_str(include_str!("../tests/data/classify-overrides.json")).unwrap();
        assert!(golden.as_array().unwrap().len() > 600);
        assert_eq!(check_against_golden(&golden, &overrides).map_err(|p| p.join("\n")), Ok(16));
    }

    #[test]
    fn the_golden_check_fails_on_a_bad_override_or_an_unlisted_change() {
        let golden = json!([
            { "description": "Plasmodium falciparum", "category": "bacteria" },
            { "description": "Escherichia coli", "category": "bacteria" },
            { "description": "Candida albicans", "category": "bacteria" },
        ]);
        // An override whose description the golden file lacks.
        let o = json!([{ "description": "Giardia lamblia", "was": "bacteria", "now": "parasite" }]);
        let e = check_against_golden(&golden, &o).unwrap_err().join("\n");
        assert!(e.contains("the golden file lacks it"), "{e}");
        // An override whose `was` is not the golden answer.
        let o = json!([
            { "description": "Plasmodium falciparum", "was": "fungus", "now": "parasite" },
            { "description": "Candida albicans", "was": "bacteria", "now": "fungus" },
        ]);
        let e = check_against_golden(&golden, &o).unwrap_err().join("\n");
        assert!(e.contains("the golden file says bacteria"), "{e}");
        // A description that changes category without an override.
        let o = json!([{ "description": "Plasmodium falciparum", "was": "bacteria", "now": "parasite" }]);
        let e = check_against_golden(&golden, &o).unwrap_err().join("\n");
        assert!(e.contains("\"Candida albicans\": want bacteria, got fungus"), "{e}");
        // Both overrides right: it passes and counts them.
        let o = json!([
            { "description": "Plasmodium falciparum", "was": "bacteria", "now": "parasite" },
            { "description": "Candida albicans", "was": "bacteria", "now": "fungus" },
        ]);
        assert_eq!(check_against_golden(&golden, &o), Ok(2));
    }

    #[test]
    fn a_parameter_is_found_by_the_code_in_its_record_exactly() {
        let b = book(json!({ "parameters": [parm_row("SQLCODE", &parm_record(b"HIVVQ  ", 50, &[]))] }));
        let p = b.param_entry("HIVVQ").expect("found by the record's code");
        assert_eq!(
            p,
            &ParmEntry {
                code: "HIVVQ".into(),
                description: "HIV viral load".into(),
                abbreviation: "VL".into(),
                units: "copies/mL".into(),
                reference: "< 20 copies".into(),
                context: 50,
                low_limit: Option::None,
                high_limit: Option::None,
            }
        );
        assert!(b.param_entry("hivvq").is_none());
        assert!(b.param_entry("HIVVQ ").is_none());
        assert!(b.param_entry("SQLCODE").is_none());
        assert!(b.is_pathogen_id_param("HIVVQ"));
        assert!(!b.is_pathogen_id_param("hivvq"));
    }

    #[test]
    fn a_parameter_with_a_blank_record_code_is_skipped_and_the_first_row_wins() {
        let b = book(json!({ "parameters": [
            parm_row("A", &parm_record(b"     ", 50, &[])),
            parm_row("B", &parm_record(b"ABC", 79, &[])),
            parm_row("C", &parm_record(b"ABC", 60, &[])),
        ] }));
        assert!(b.param_entry("").is_none());
        assert_eq!(b.param_entry("ABC").unwrap().context, 79);
    }

    #[test]
    fn contexts_give_antibiotic_tb_pathogen_and_questionnaire() {
        let rows: Vec<Value> = [(b"ABX".as_slice(), 79u8), (b"TBX", 60), (b"ORG", 50), (b"QST", 155), (b"Q77", 77), (b"OTH", 51)]
            .iter()
            .map(|(c, ctx)| parm_row("x", &parm_record(c, *ctx, &[])))
            .collect();
        let b = book(json!({ "parameters": rows }));
        assert!(b.is_antibiotic("ABX") && b.is_antibiotic("TBX"));
        assert!(!b.is_antibiotic("ORG") && !b.is_antibiotic("missing"));
        assert!(b.is_tb_antibiotic("TBX") && !b.is_tb_antibiotic("ABX"));
        assert!(b.is_pathogen_id_param("ORG") && !b.is_pathogen_id_param("ABX"));
        assert!(b.is_questionnaire_param("QST") && b.is_questionnaire_param("Q77"));
        assert!(!b.is_questionnaire_param("OTH") && !b.is_questionnaire_param("missing"));
    }

    #[test]
    fn limits_are_read_at_the_given_offsets_and_zero_means_none() {
        // The site's offsets: high at 103, low at 107. 0x41480000 is 12.5; 0x3F000000 is 0.5.
        let high = 12.5f32.to_le_bytes();
        let low = 0.5f32.to_le_bytes();
        let rows = json!({ "parameters": [
            parm_row("x", &parm_record(b"BOTH", 1, &[(103, &high), (107, &low)])),
            parm_row("x", &parm_record(b"ZERO", 1, &[])),
            parm_row("x", &parm_record(b"NAN", 1, &[(103, &f32::NAN.to_le_bytes()), (107, &f32::INFINITY.to_le_bytes())])),
        ] });
        let b = Codebook::from_rows(&rows, Some((103, 107))).unwrap();
        let both = b.param_entry("BOTH").unwrap();
        assert_eq!((both.high_limit, both.low_limit), (Some(12.5), Some(0.5)));
        let zero = b.param_entry("ZERO").unwrap();
        assert_eq!((zero.high_limit, zero.low_limit), (Option::None, Option::None));
        let nan = b.param_entry("NAN").unwrap();
        assert_eq!((nan.high_limit, nan.low_limit), (Option::None, Option::None));

        // With no offsets, both are none even when the bytes hold a value.
        let b = Codebook::from_rows(&rows, Option::None).unwrap();
        let both = b.param_entry("BOTH").unwrap();
        assert_eq!((both.high_limit, both.low_limit), (Option::None, Option::None));

        // An offset whose four bytes pass the end gives none. The record is 300 bytes.
        let b = Codebook::from_rows(&rows, Some((296, 297))).unwrap();
        let both = b.param_entry("BOTH").unwrap();
        assert_eq!(both.low_limit, Option::None);
        assert_eq!(both.high_limit, Option::None); // 296 + 4 = 300 fits, but the bytes are zero

        // The limits come from the record with NUL kept: a NUL byte inside a float stays zero.
        let tiny = [0x01u8, 0x00, 0x00, 0x00]; // the smallest subnormal float
        let rows = json!({ "parameters": [parm_row("x", &parm_record(b"TINY", 1, &[(103, &tiny)]))] });
        let b = Codebook::from_rows(&rows, Some((103, 107))).unwrap();
        assert_eq!(b.param_entry("TINY").unwrap().high_limit, Some(f32::from_le_bytes(tiny) as f64));
    }

    #[test]
    fn only_contexts_50_and_97_enter_the_code_book() {
        let b = book(json!({ "comments": [
            { "CONTEXT": 50, "CODE": " ECOLI ", "DESCRIPTION": " Escherichia coli ", "ACTIVE": " " },
            { "CONTEXT": 97, "CODE": "BLOOD", "DESCRIPTION": "Blood" },
            { "CONTEXT": 51, "CODE": "OTHER", "DESCRIPTION": "Other" },
            { "CONTEXT": 97, "CODE": "OTHER", "DESCRIPTION": "Other specimen" },
            { "CONTEXT": 50, "CODE": "ECOLI", "DESCRIPTION": "second row" },
            { "CONTEXT": 50, "CODE": "  ", "DESCRIPTION": "blank code" },
            { "CODE": "NOCTX", "DESCRIPTION": "no context" },
        ] }));
        assert_eq!(b.organism_entry("ECOLI"), Some(&CommEntry { context: 50, code: "ECOLI".into(), description: "Escherichia coli".into() }));
        assert!(b.organism_entry(" ECOLI ").is_none());
        assert!(b.organism_entry("ecoli").is_none());
        assert_eq!(b.specimen_entry("BLOOD").unwrap().description, "Blood");
        assert!(b.organism_entry("BLOOD").is_none());
        assert_eq!(b.specimen_entry("OTHER").unwrap().context, 97);
        assert!(b.organism_entry("OTHER").is_none());
        assert!(b.organism_entry("").is_none() && b.specimen_entry("").is_none());
        assert!(b.organism_entry("NOCTX").is_none() && b.specimen_entry("NOCTX").is_none());
    }

    #[test]
    fn a_user_with_no_description_is_named_by_its_code() {
        let b = book(json!({ "users": [
            { "CODE": " NSN ", "LOGIN": "nsn", "DESCRIPTION": " Made Up Name " },
            { "CODE": "SKN", "LOGIN": "skn", "DESCRIPTION": "   " },
            { "CODE": "ABC", "LOGIN": "abc", "DESCRIPTION": null },
            { "CODE": "NSN", "DESCRIPTION": "second" },
        ] }));
        assert_eq!(b.user_entry("NSN"), Some(&UserEntry { code: "NSN".into(), description: "Made Up Name".into() }));
        // The lookup trims its argument, unlike the others.
        assert_eq!(b.user_entry("  NSN\t").unwrap().description, "Made Up Name");
        assert_eq!(b.user_entry("SKN").unwrap().description, "SKN");
        assert_eq!(b.user_entry("ABC").unwrap().description, "ABC");
        assert!(b.user_entry("nsn").is_none());
    }

    #[test]
    fn a_panel_section_is_trimmed_and_blank_is_none() {
        let b = book(json!({ "panels": [
            { "CODE": " HIVVL ", "DESCRIPTION": " HIV viral load ", "ABBREV": " VL ", "SECTION": " M ", "TESTDICT_STATUS": "" },
            { "CODE": "CD4", "DESCRIPTION": "CD4", "ABBREV": null, "SECTION": "  " },
            { "CODE": "FBC", "DESCRIPTION": null, "SECTION": null },
            { "CODE": "HIVVL", "DESCRIPTION": "second" },
        ] }));
        assert_eq!(
            b.panel_entry("HIVVL"),
            Some(&PanelEntry { code: "HIVVL".into(), description: "HIV viral load".into(), abbreviation: "VL".into(), section: Some("M".into()) })
        );
        assert_eq!(b.panel_entry("CD4").unwrap().section, Option::None);
        assert_eq!(b.panel_entry("CD4").unwrap().abbreviation, "");
        assert_eq!(b.panel_entry("FBC").unwrap().description, "");
        assert!(b.panel_entry(" HIVVL ").is_none());
    }

    #[test]
    fn a_no_growth_code_is_none_whatever_its_description() {
        let b = book(json!({ "comments": [
            { "CONTEXT": 50, "CODE": "NBG", "DESCRIPTION": "Bacteria seen" },
            { "CONTEXT": 50, "CODE": "ECOLI", "DESCRIPTION": "Escherichia coli" },
            { "CONTEXT": 50, "CODE": "CAND", "DESCRIPTION": "Candida albicans" },
            { "CONTEXT": 50, "CODE": "NG", "DESCRIPTION": "Candida albicans" },
        ] }));
        assert_eq!(b.organism_category("NBG"), None);
        assert_eq!(b.organism_category("ECOLI"), Bacteria);
        assert_eq!(b.organism_category("CAND"), Fungus);
        // The description is classified first, so a fungus description wins over the code list.
        assert_eq!(b.organism_category("NG"), Fungus);
        // A code with no entry classifies the empty text, which is bacteria, then the code list.
        assert_eq!(b.organism_category("nforgs"), Bacteria);
        for code in ["nflo", "NORGS", "Nor", "NF"] {
            assert_eq!(b.organism_category(code), None, "{code}");
        }
        // The code is not trimmed.
        assert_eq!(b.organism_category(" NBG"), Bacteria);
        assert_eq!(b.organism_category("XYZ"), Bacteria);
    }

    #[test]
    fn bad_input_is_an_error_and_odd_rows_do_not_panic() {
        assert!(Codebook::from_rows(&json!({ "parameters": "oops" }), Option::None).is_err());
        assert!(Codebook::from_rows(&json!({ "users": [5] }), Option::None).is_err());
        let b = Codebook::from_rows(
            &json!({ "parameters": [{}, { "PARMDICT_STATUS": "!!" }], "comments": [{}, { "CONTEXT": "50", "CODE": "X" }], "panels": [{}], "users": [{}] }),
            Some((usize::MAX, usize::MAX)),
        )
        .unwrap();
        assert!(b.param_entry("").is_none());
        assert!(Codebook::from_rows(&Value::Null, Option::None).is_ok());
    }
}
