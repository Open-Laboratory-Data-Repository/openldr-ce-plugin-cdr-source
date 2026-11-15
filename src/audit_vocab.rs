//! The audit's word lists and result-format checks.
//!
//! Ported from cdr-toolchain `apps/cli/src/audit/specimen-vocab.ts`,
//! `apps/cli/src/audit/result-formats.ts` and the panel pattern at `apps/cli/src/audit/detector.ts:64`.
//! The patterns are hand-coded. JavaScript's `\d` and `\w` are ASCII, `\s` is the set `js_trim`
//! strips, and the `i` flag folds ASCII letters only, plus the micro sign's two Greek mu forms.

use crate::text::js_trim;

/// The specimen kinds, in the order `KIND_TOKENS` lists them, each with its tokens.
/// From `specimen-vocab.ts:25-47`. The order reaches the output.
const KIND_TOKENS: [(&str, &[&str]); 11] = [
    ("urine", &["urine", "ua", "msu", "cscu"]),
    ("stool", &["stool", "faec", "feces", "rectal"]),
    ("blood", &["blood", "bcs", "bldcs", "bact", "bld", "plasma", "serum"]),
    ("csf", &["csf", "cerebrospinal", "spinal"]),
    ("sputum", &["sputum", "aspirate", "bal", "ett", "ngt", "bronchial"]),
    ("swab", &["swab", "wound"]),
    ("pus", &["pus", "abscess"]),
    ("tissue", &["tissue", "biopsy", "bx"]),
    ("genital", &["vaginal", "cervical", "urethral", "semen", "hvs", "evs", "vulval", "penile", "prepuce", "scrotal"]),
    ("body_fluid", &["pleural", "pericardial", "peritoneal", "synovial", "ascitic", "ascites", "amniotic", "fluid", "effusion"]),
    ("skin_hair_nail", &["skin", "nail", "hair"]),
];

/// Kind pairs that count as compatible, both ways round. From `specimen-vocab.ts:52-58`.
const KIND_COMPATIBLE: [(&str, &str); 3] = [("swab", "pus"), ("swab", "tissue"), ("swab", "genital")];

// ---- pattern pieces ----

/// JavaScript's `\w`: ASCII letters, digits and `_`.
fn is_word(c: Option<&char>) -> bool {
    matches!(c, Some(c) if c.is_ascii_alphanumeric() || *c == '_')
}

/// JavaScript's `\b` before position `at`.
fn boundary(d: &[char], at: usize) -> bool {
    let before = if at == 0 { None } else { d.get(at - 1) };
    is_word(before) != is_word(d.get(at))
}

/// JavaScript's `\s`: the set `js_trim` strips.
fn is_space(c: char) -> bool {
    let mut buf = [0u8; 4];
    js_trim(c.encode_utf8(&mut buf)).is_empty()
}

/// One pattern character against one text character under the `i` flag without `u`. ASCII
/// letters fold; the micro sign also matches the two Greek mu letters, as both upper-case to U+039C.
fn same(pattern: char, c: char) -> bool {
    if pattern == '\u{b5}' {
        return matches!(c, '\u{b5}' | '\u{39c}' | '\u{3bc}');
    }
    pattern.eq_ignore_ascii_case(&c)
}

/// The end of `word` matched at `at`, under the `i` flag.
fn word_at(d: &[char], at: usize, word: &str) -> Option<usize> {
    let mut i = at;
    for w in word.chars() {
        match d.get(i) {
            Some(&c) if same(w, c) => i += 1,
            _ => return None,
        }
    }
    Some(i)
}

/// `x\.?y\.?z` at `at`: three letters, each of the first two followed by an optional dot.
fn dotted_at(d: &[char], at: usize, letters: [char; 3]) -> bool {
    let mut i = at;
    for (n, l) in letters.iter().enumerate() {
        match d.get(i) {
            Some(&c) if same(*l, c) => i += 1,
            _ => return false,
        }
        if n < 2 && d.get(i) == Some(&'.') {
            i += 1;
        }
    }
    true
}

/// True when `at` matches at some position, as `RegExp.test` searches.
fn somewhere(d: &[char], at: impl Fn(usize) -> bool) -> bool {
    (0..=d.len()).any(at)
}

// ---- specimen kinds ----

/// `extractKinds` at `specimen-vocab.ts:76-97`. Lower-cases the text, then walks the token table
/// in order: a token of two letters or fewer must sit between word edges, a longer one may sit
/// inside a word. Each kind appears once, in the order first found.
pub fn extract_kinds(text: &str) -> Vec<&'static str> {
    let mut out: Vec<&'static str> = Vec::new();
    let lower = text.to_lowercase();
    if lower.is_empty() {
        return out;
    }
    let d: Vec<char> = lower.chars().collect();
    for (kind, tokens) in KIND_TOKENS {
        for token in tokens {
            let hit = if token.chars().count() <= 2 {
                somewhere(&d, |i| boundary(&d, i) && word_at(&d, i, token).is_some_and(|end| boundary(&d, end)))
            } else {
                lower.contains(token)
            };
            if hit && !out.contains(&kind) {
                out.push(kind);
            }
        }
    }
    out
}

/// `kindsCompatible` at `specimen-vocab.ts:101-114`: a shared kind, or a listed pair either way.
pub fn kinds_compatible(a: &[&str], b: &[&str]) -> bool {
    if a.iter().any(|k| b.contains(k)) {
        return true;
    }
    a.iter().any(|x| b.iter().any(|y| KIND_COMPATIBLE.iter().any(|(p, q)| (p == x && q == y) || (q == x && p == y))))
}

// ---- result formats ----

/// `MICROSCOPY_PANEL_RE` at `detector.ts:64`: `/microscop|w\.?b\.?c|r\.?b\.?c/i`.
pub fn is_microscopy_panel(description: &str) -> bool {
    let d: Vec<char> = description.chars().collect();
    somewhere(&d, |i| {
        word_at(&d, i, "microscop").is_some() || dotted_at(&d, i, ['w', 'b', 'c']) || dotted_at(&d, i, ['r', 'b', 'c'])
    })
}

/// `isMicroscopyCountParam` at `result-formats.ts:17-20`, with `MICROSCOPY_PARAM_RE` at `:4`:
/// `/\bw\.?b\.?c|leuc|leuk|r\.?b\.?c|erythr|epith/i`. Only the first branch has a word edge.
pub fn is_microscopy_count_param(description: &str) -> bool {
    let d: Vec<char> = description.chars().collect();
    somewhere(&d, |i| {
        (boundary(&d, i) && dotted_at(&d, i, ['w', 'b', 'c']))
            || dotted_at(&d, i, ['r', 'b', 'c'])
            || ["leuc", "leuk", "erythr", "epith"].iter().any(|w| word_at(&d, i, w).is_some())
    })
}

/// The ends reached from `starts` by a run of zero or more characters that pass `ok`, in order.
/// A start inside a run already scanned adds nothing new, so it is skipped. That keeps the work
/// linear in the text, however many starts sit in one run.
fn star(d: &[char], starts: &[usize], ok: impl Fn(char) -> bool) -> Vec<usize> {
    let mut starts = starts.to_vec();
    starts.sort_unstable();
    starts.dedup();
    let mut out = Vec::new();
    let mut scanned_to: Option<usize> = None;
    for s in starts {
        if scanned_to.is_some_and(|end| s <= end) {
            continue;
        }
        let mut i = s;
        out.push(i);
        while d.get(i).is_some_and(|&c| ok(c)) {
            i += 1;
            out.push(i);
        }
        scanned_to = Some(i);
    }
    out
}

/// The same with one or more.
fn plus(d: &[char], starts: &[usize], ok: impl Fn(char) -> bool) -> Vec<usize> {
    let firsts: Vec<usize> = starts.iter().filter(|&&s| d.get(s).is_some_and(|&c| ok(c))).map(|s| s + 1).collect();
    star(d, &firsts, ok)
}

/// The ends reached from `starts` by one of `words`.
fn words(d: &[char], starts: &[usize], list: &[&str]) -> Vec<usize> {
    let mut out: Vec<usize> = starts.iter().flat_map(|&s| list.iter().filter_map(move |w| word_at(d, s, w))).collect();
    out.sort_unstable();
    out.dedup();
    out
}

/// `starts` together with the ends `f` reaches from them: an optional part.
fn opt(starts: Vec<usize>, f: impl Fn(&[usize]) -> Vec<usize>) -> Vec<usize> {
    let mut out = f(&starts);
    out.extend(starts);
    out.sort_unstable();
    out.dedup();
    out
}

fn digit(c: char) -> bool {
    c.is_ascii_digit()
}

/// `\d+(?:\.\d+)?`
fn decimal(d: &[char], starts: &[usize]) -> Vec<usize> {
    let int = plus(d, starts, digit);
    opt(int, |s| plus(d, &words(d, s, &["."]), digit))
}

/// `isValidMicroscopyCount` at `result-formats.ts:25-27`, with `MICROSCOPY_COUNT_RE` at `:12-13`.
/// The range dash may be a hyphen or U+2013, and the unit `µl` holds the micro sign U+00B5.
pub fn is_valid_microscopy_count(value: &str) -> bool {
    let d: Vec<char> = value.chars().collect();
    let d = d.as_slice();
    let lead = star(d, &[0], is_space);
    let mut ends = Vec::new();

    // \d+(?:\.\d+)?(?:\s*[-\u{2013}]\s*\d+(?:\.\d+)?)?\s*\/?\s*(?:hpf|lpf|mm3|µl|ul)?
    let count = decimal(d, &lead);
    let count = opt(count, |s| decimal(d, &star(d, &words(d, &star(d, s, is_space), &["-", "\u{2013}"]), is_space)));
    let count = star(d, &opt(star(d, &count, is_space), |s| words(d, s, &["/"])), is_space);
    ends.extend(opt(count, |s| words(d, s, &["hpf", "lpf", "mm3", "\u{b5}l", "ul"])));

    // \+{1,4}
    for &s in &lead {
        let run = d[s.min(d.len())..].iter().take_while(|&&c| c == '+').count();
        ends.extend((1..=run.min(4)).map(|n| s + n));
    }

    // <\s*\d+ and >\s*\d+
    for sign in ["<", ">"] {
        ends.extend(plus(d, &star(d, &words(d, &lead, &[sign]), is_space), digit));
    }

    // (?:nil|none|occ(?:asional)?|few|many|moderate|plenty|scanty|rare|abundant|positive|negative|seen|not\s+seen)(?:\s+\w+)*
    let mut word_ends = words(
        d,
        &lead,
        &["nil", "none", "occ", "occasional", "few", "many", "moderate", "plenty", "scanty", "rare", "abundant", "positive", "negative", "seen"],
    );
    word_ends.extend(words(d, &plus(d, &words(d, &lead, &["not"]), is_space), &["seen"]));
    // One flag a position, so a long text does not rescan a growing list.
    let mut seen = vec![false; d.len() + 1];
    for &e in &word_ends {
        seen[e] = true;
    }
    let mut frontier = word_ends;
    while !frontier.is_empty() {
        ends.extend(frontier.iter().copied());
        let next = plus(d, &plus(d, &frontier, is_space), |c| is_word(Some(&c)));
        frontier = next.into_iter().filter(|&e| !std::mem::replace(&mut seen[e], true)).collect();
    }

    // \s*$
    star(d, &ends, is_space).contains(&d.len())
}

/// `isCodedTypeChar` at `result-formats.ts:32-36`.
pub fn is_coded_type_char(t: char) -> bool {
    matches!(t as u32, 0 | 3 | 4 | 11 | 12)
}

/// `isNumericTypeChar` at `result-formats.ts:39-43`.
pub fn is_numeric_type_char(t: char) -> bool {
    matches!(t as u32, 1 | 2)
}

/// `hasInlineUnits` at `result-formats.ts:49-55`: remove one leading `^[+-]?\d+(\.\d+)?(e[+-]?\d+)?`,
/// then look for an ASCII letter or `%`.
pub fn has_inline_units(value: &str) -> bool {
    let d: Vec<char> = value.chars().collect();
    let digits_from = |i: usize| d[i.min(d.len())..].iter().take_while(|c| c.is_ascii_digit()).count();
    let mut i = if matches!(d.first(), Some('+' | '-')) { 1 } else { 0 };
    let int = digits_from(i);
    let rest = if int == 0 {
        0
    } else {
        i += int;
        if d.get(i) == Some(&'.') && digits_from(i + 1) > 0 {
            i += 1 + digits_from(i + 1);
        }
        if matches!(d.get(i), Some('e' | 'E')) {
            let sign = usize::from(matches!(d.get(i + 1), Some('+' | '-')));
            let exp = digits_from(i + 1 + sign);
            if exp > 0 {
                i += 1 + sign + exp;
            }
        }
        i
    };
    d[rest..].iter().any(|c| c.is_ascii_alphabetic() || *c == '%')
}

/// `isUnrealisticNumeric` at `result-formats.ts:61-69`. The caller gives JavaScript's `Number()`
/// of the value; none stands for a value that is not a finite number.
pub fn is_unrealistic_numeric(n: Option<f64>) -> bool {
    match n {
        Some(n) if n.is_finite() && n != 0.0 => n.abs() > 1e12 || n.abs() < 1e-6,
        _ => false,
    }
}

/// `isInvalidDecodedSentinel` at `result-formats.ts:73-75`: `/^\s*invalid\s*$/i`.
pub fn is_invalid_decoded_sentinel(value: &str) -> bool {
    js_trim(value).eq_ignore_ascii_case("invalid")
}

/// A control character for `containsControlChars`: below 32 other than tab, LF and CR, or DEL.
fn is_control(c: u32) -> bool {
    (c < 32 && c != 9 && c != 10 && c != 13) || c == 0x7f
}

/// `containsControlChars` at `result-formats.ts:80-88`.
pub fn contains_control_chars(value: &str) -> bool {
    value.chars().any(|c| is_control(c as u32))
}

/// `listControlChars` at `result-formats.ts:91-100`: each control character's index, counted in
/// UTF-16 units as JavaScript counts, and its code.
pub fn list_control_chars(value: &str) -> Vec<(usize, u32)> {
    let mut out = Vec::new();
    let mut index = 0;
    for c in value.chars() {
        if is_control(c as u32) {
            out.push((index, c as u32));
        }
        index += c.len_utf16();
    }
    out
}

/// `escapeControlBytesForDisplay` at `result-formats.ts:106-119`: C0 controls other than tab, LF
/// and CR, DEL, and C1 controls become `\xHH`.
pub fn escape_control_bytes_for_display(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        let n = c as u32;
        let c0 = n < 32 && n != 9 && n != 10 && n != 13;
        if c0 || n == 0x7f || (0x80..=0x9f).contains(&n) {
            out.push_str(&format!("\\x{n:02x}"));
        } else {
            out.push(c);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_long_run_of_spaces_is_not_quadratic() {
        // A digit, 32,000 spaces, then a letter: the shape a NUL-padded text record gives.
        let value = format!("5{}x", " ".repeat(32_000));
        let started = std::time::Instant::now();
        assert!(!is_valid_microscopy_count(&value));
        // Loose: the old code took 13 s natively. Linear work takes milliseconds.
        assert!(started.elapsed().as_secs() < 2, "{:?}", started.elapsed());
        assert!(is_valid_microscopy_count(&format!("5{}", " ".repeat(32_000))));
    }

    #[test]
    fn kinds_come_out_in_the_tables_order_not_the_texts() {
        assert_eq!(extract_kinds("Blood and urine"), vec!["urine", "blood"]);
        assert_eq!(extract_kinds("MICROSCOPY : Urine"), vec!["urine"]);
        assert_eq!(extract_kinds("MICROBIOLOGY: PERICARDIAL FLUID"), vec!["body_fluid"]);
        assert_eq!(extract_kinds("RECTAL SWAB"), vec!["stool", "swab"]);
        assert!(extract_kinds("").is_empty());
        assert!(extract_kinds("Made up container").is_empty());
    }

    #[test]
    fn short_tokens_need_word_edges_and_long_ones_match_inside_words() {
        assert_eq!(extract_kinds("UA dipstick"), vec!["urine"]);
        assert!(extract_kinds("vacuum").is_empty());
        assert!(extract_kinds("ua_x").is_empty()); // `_` is a word character
        assert_eq!(extract_kinds("ua-x"), vec!["urine"]);
        assert_eq!(extract_kinds("Skin BX"), vec!["tissue", "skin_hair_nail"]);
        // "bact" inside "bacteria" counts as blood. A known fault, kept.
        assert_eq!(extract_kinds("Bacteria"), vec!["blood"]);
        // The Kelvin sign lower-cases to an ASCII k, as in JavaScript.
        assert_eq!(extract_kinds("S\u{212a}IN"), vec!["skin_hair_nail"]);
    }

    #[test]
    fn compatible_kinds_overlap_or_are_a_listed_pair_either_way() {
        assert!(kinds_compatible(&["urine", "blood"], &["blood"]));
        assert!(kinds_compatible(&["swab"], &["pus"]));
        assert!(kinds_compatible(&["genital"], &["swab"]));
        assert!(!kinds_compatible(&["urine"], &["blood"]));
        assert!(!kinds_compatible(&["pus"], &["tissue"]));
        assert!(!kinds_compatible(&[], &["blood"]));
    }

    #[test]
    fn the_microscopy_panel_pattern() {
        for d in ["Made up microscopy", "URINE W.B.C", "rbc count", "xwbcx"] {
            assert!(is_microscopy_panel(d), "{d}");
        }
        for d in ["", "Blood culture", "w..bc"] {
            assert!(!is_microscopy_panel(d), "{d}");
        }
    }

    #[test]
    fn the_microscopy_param_pattern_has_a_word_edge_on_its_first_branch_only() {
        for d in ["WBC", "w.b.c count", "Made up leucocytes", "Leukocytes", "arbc", "Erythromycin", "Epithelial"] {
            assert!(is_microscopy_count_param(d), "{d}");
        }
        for d in ["", "awbc", "Glucose", "_wbc"] {
            assert!(!is_microscopy_count_param(d), "{d}");
        }
    }

    #[test]
    fn microscopy_counts_that_pass() {
        for v in [
            "5", " 5 ", "5.5", "5-10", "5 \u{2013} 10", "2.5 - 3.5", "20/hpf", "20 / HPF", "5 mm3", "5 \u{b5}l",
            "5 \u{39c}L", "5\u{3bc}l", "5ul", "5/", "+", "++++", "<5", "< 5", ">100", "None Seen", "nil", "Occ",
            "occasional cells", "not  seen", "NOT SEEN TODAY", "few ok_1", "moderate",
        ] {
            assert!(is_valid_microscopy_count(v), "{v:?}");
        }
    }

    #[test]
    fn microscopy_counts_that_fail() {
        for v in ["lots", "+++++", "5-", "5 mg", "abc", "<", "> x", "few, many", "5.", ".5", "notseen", "5 \u{2014} 10", "", "/", "few_ ok"] {
            assert!(!is_valid_microscopy_count(v), "{v:?}");
        }
    }

    #[test]
    fn type_bytes() {
        for c in ['\0', '\u{3}', '\u{4}', '\u{b}', '\u{c}'] {
            assert!(is_coded_type_char(c));
            assert!(!is_numeric_type_char(c));
        }
        assert!(is_numeric_type_char('\u{1}') && is_numeric_type_char('\u{2}'));
        assert!(!is_coded_type_char('\u{1}') && !is_coded_type_char('\u{5}'));
        assert!(!is_numeric_type_char('\u{5}'));
    }

    #[test]
    fn inline_units_ignore_one_leading_number_with_its_exponent() {
        for v in ["5 mg/dL", "5%", "1e", "x", "5.2 g/L", "+5 mmol"] {
            assert!(has_inline_units(v), "{v}");
        }
        for v in ["5", "7.15e+22", "-3.2E-4", "5.", "", "5 / 6"] {
            assert!(!has_inline_units(v), "{v}");
        }
    }

    #[test]
    fn unrealistic_numbers_are_beyond_1e12_or_below_1e_6_but_not_zero() {
        for n in [1e13, -1e13, 1e-7, -1e-7, 1.5092475085291999e-19] {
            assert!(is_unrealistic_numeric(Some(n)), "{n}");
        }
        for n in [0.0, 1e12, 1e-6, 5.0] {
            assert!(!is_unrealistic_numeric(Some(n)), "{n}");
        }
        assert!(!is_unrealistic_numeric(None));
    }

    #[test]
    fn the_invalid_sentinel_is_the_whole_value() {
        assert!(is_invalid_decoded_sentinel("Invalid"));
        assert!(is_invalid_decoded_sentinel(" INVALID\n"));
        assert!(!is_invalid_decoded_sentinel("invalidx"));
        assert!(!is_invalid_decoded_sentinel("\u{131}nvalid"));
    }

    #[test]
    fn control_characters_count_del_and_skip_tab_lf_cr() {
        assert!(contains_control_chars("Z\u{1}Z"));
        assert!(contains_control_chars("a\u{7f}"));
        assert!(!contains_control_chars("a\tb\nc\rd"));
        assert!(!contains_control_chars("\u{85}"));
        assert_eq!(list_control_chars("Z\u{1}Z\u{1f}"), vec![(1, 1), (3, 0x1f)]);
        // Indices count UTF-16 units.
        assert_eq!(list_control_chars("\u{1f600}\u{1}"), vec![(2, 1)]);
    }

    #[test]
    fn display_escapes_c0_del_and_c1() {
        assert_eq!(escape_control_bytes_for_display("Z\u{1}Z"), "Z\\x01Z");
        assert_eq!(escape_control_bytes_for_display("a\u{7f}\u{85}\u{9f}\u{a0}"), "a\\x7f\\x85\\x9f\u{a0}");
        assert_eq!(escape_control_bytes_for_display("a\tb\n\r\u{1f600}"), "a\tb\n\r\u{1f600}");
    }
}
