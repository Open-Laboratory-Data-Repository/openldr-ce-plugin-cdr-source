//! SQL Server's rule for when two texts are equal.

/// Two texts SQL Server calls equal give one key: trailing spaces (U+0020 only) dropped, then
/// upper case. This assumes a case-insensitive collation, which is what the source uses.
pub fn sql_key(s: &str) -> String {
    s.trim_end_matches(' ').to_uppercase()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn equal_in_sql_server_means_equal_keys() { assert_eq!(sql_key("abc  "), sql_key("ABC")); assert_ne!(sql_key(" abc"), sql_key("abc")); assert_ne!(sql_key("abc"), sql_key("abd")); }
    #[test] fn only_trailing_spaces_are_dropped() { assert_eq!(sql_key("a\t "), "A\t"); assert_eq!(sql_key("   "), ""); assert_eq!(sql_key(""), ""); }
}
