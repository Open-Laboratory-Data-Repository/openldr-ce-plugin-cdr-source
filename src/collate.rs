//! The order Node gives two texts with `a.localeCompare(b)`, for ASCII.

use std::cmp::Ordering;

/// Printable ASCII in the order Node 24 sorts it with `localeCompare`, printed on this machine on
/// 2026-11-15, for the sort at cdr-toolchain `apps/cli/src/compare/result-mapping.ts:548`. The
/// first character is a space. A letter's two cases sit side by side, lower first.
const ORDER: &str =
    " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789aAbBcCdDeEfFgGhHiIjJkKlLmMnNoOpPqQrRsStTuUvVwWxXyYzZ";

/// The first-pass rank: a letter's two cases share one. A character outside printable ASCII ranks
/// after `z`, by code point. Node does not do that: it puts `é` beside `e` and ignores control
/// characters. Panel codes are expected to be ASCII; a code that is not may sort differently.
fn rank(c: char) -> u32 {
    match ORDER.find(c.to_ascii_lowercase()) {
        Some(at) => at as u32,
        None => ORDER.len() as u32 + c as u32,
    }
}

/// `a.localeCompare(b)` as Node 24 orders ASCII text.
///
/// First pass: each character by rank, ignoring case. A text that is a prefix of the other sorts
/// first. Second pass, only when the first ties: the first position where the case differs
/// decides, lower case first.
pub fn js_locale_compare(a: &str, b: &str) -> Ordering {
    let first = a.chars().map(rank).cmp(b.chars().map(rank));
    if first != Ordering::Equal {
        return first;
    }
    for (x, y) in a.chars().zip(b.chars()) {
        if x != y {
            // Only a letter's two cases share a rank, so x and y are one letter in two cases.
            return if x.is_ascii_lowercase() { Ordering::Less } else { Ordering::Greater };
        }
    }
    Ordering::Equal
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cmp::Ordering::Less;

    const NODE_ORDER: &str =
        " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789aAbBcCdDeEfFgGhHiIjJkKlLmMnNoOpPqQrRsStTuUvVwWxXyYzZ";

    #[test]
    fn the_ascii_order_is_nodes() {
        let mut all: Vec<String> = (0x20u8..=0x7e).map(|b| (b as char).to_string()).collect();
        assert_eq!(all.len(), 95);
        all.sort_by(|a, b| js_locale_compare(a, b));
        assert_eq!(all.concat(), NODE_ORDER);
    }

    #[test]
    fn case_breaks_a_tie_only_after_every_letter_agrees() {
        assert_eq!(js_locale_compare("aB", "Ab"), Less);
        assert_eq!(js_locale_compare("ab", "AC"), Less);
    }

    #[test]
    fn punctuation_sorts_before_digits_and_digits_before_letters() {
        assert_eq!(js_locale_compare("A-1", "A1"), Less);
        assert_eq!(js_locale_compare("9", "A"), Less);
    }

    #[test]
    fn a_prefix_sorts_first() {
        assert_eq!(js_locale_compare("HIV", "HIVVL"), Less);
        assert_eq!(js_locale_compare("HIVVL", "HIV"), Ordering::Greater);
        assert_eq!(js_locale_compare("hiv", "HIVVL"), Less);
    }

    #[test]
    fn equal_texts_are_equal() {
        assert_eq!(js_locale_compare("FXP01", "FXP01"), Ordering::Equal);
        assert_eq!(js_locale_compare("", ""), Ordering::Equal);
        assert_eq!(js_locale_compare("", "a"), Less);
        // Text outside printable ASCII is not pinned here. Node puts `é` beside `e` and ignores
        // DEL, which the rule above does not do.
    }
}
