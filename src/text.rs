//! Bytes to text the way JavaScript does it.

pub type Chars = Vec<char>;

/// Decodes base64. Characters outside the alphabet, including `=`, are skipped.
pub fn base64_decode(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => continue,
        } as u32;
        acc = (acc << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    out
}

/// One character per byte, U+0000 to U+00FF. Lossless, unlike windows-1252.
pub fn latin1(bytes: &[u8]) -> Chars {
    bytes.iter().map(|&b| b as char).collect()
}

/// NUL becomes a space.
pub fn fix_bytes(s: &[char]) -> Chars {
    s.iter().map(|&c| if c == '\0' { ' ' } else { c }).collect()
}

/// JavaScript `String.prototype.substring`: bounds clamp to the length and swap when reversed.
pub fn substring(s: &[char], start: usize, end: usize) -> &[char] {
    let n = s.len();
    let (mut a, mut b) = (start.min(n), end.min(n));
    if a > b {
        std::mem::swap(&mut a, &mut b);
    }
    &s[a..b]
}

fn is_js_whitespace(c: char) -> bool {
    matches!(c, '\u{9}'..='\u{d}' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}'
        | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// JavaScript `String.prototype.trim`. It does not strip U+0085.
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_whitespace)
}

/// A text field: substring, controls (U+0000 to U+001F) and DEL to space, then trim.
pub fn fix_text(data: &[char], start: usize, end: usize) -> String {
    let v: String = substring(data, start, end)
        .iter()
        .map(|&c| if (c as u32) <= 0x1f || (c as u32) == 0x7f { ' ' } else { c })
        .collect();
    js_trim(&v).to_string()
}

/// True when `js_trim` leaves nothing.
pub fn is_empty(s: &str) -> bool {
    js_trim(s).is_empty()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test] fn trim_strips_what_javascript_strips() { assert_eq!(js_trim("\u{a0}\t a\u{85} \u{feff}"), "a\u{85}"); }
    #[test] fn substring_clamps_and_swaps() { let s: Chars = "abcdef".chars().collect(); assert_eq!(substring(&s, 4, 2), &['c', 'd']); assert_eq!(substring(&s, 4, 99), &['e', 'f']); assert_eq!(substring(&s, 9, 12), &[] as &[char]); }
    #[test] fn fix_text_turns_controls_into_spaces_then_trims() { let s = latin1(b"\x01AB\x00C\x7f "); assert_eq!(fix_text(&s, 0, 7), "AB C"); }
    #[test] fn latin1_keeps_every_byte() { let s = latin1(&[0x90, 0xff, 0x00]); assert_eq!(s, vec!['\u{90}', '\u{ff}', '\0']); }
    #[test] fn base64_round_trip() { assert_eq!(base64_decode("AAEC/w=="), vec![0, 1, 2, 255]); }
    #[test] fn substring_and_fix_text_on_empty_input() {
        let e: Chars = Vec::new();
        assert_eq!(substring(&e, 0, 5), &[] as &[char]);
        assert_eq!(substring(&e, 3, 0), &[] as &[char]);
        assert_eq!(fix_text(&e, 0, 5), "");
        assert_eq!(fix_text(&e, usize::MAX, 0), "");
    }
    #[test] fn fix_bytes_turns_nul_into_space() { assert_eq!(fix_bytes(&latin1(&[0, 65, 0])), vec![' ', 'A', ' ']); }
    #[test] fn is_empty_follows_js_trim() { assert!(is_empty("")); assert!(is_empty(" \t\u{a0}\u{feff}")); assert!(!is_empty("\u{85}")); assert!(!is_empty(" a ")); }
    #[test] fn base64_ignores_padding_and_unknown_characters() { assert_eq!(base64_decode(""), Vec::<u8>::new()); assert_eq!(base64_decode("QQ=="), vec![b'A']); assert_eq!(base64_decode("QU\nJD"), b"ABC".to_vec()); }
}
