//! Checks for values that arrive from the platform or the command line.
//! The platform is not trusted to send text that is safe to print.

/// Printable ASCII without spaces (`!`..`~`), 1..=`max` bytes.
pub fn is_token(value: &str, max: usize) -> bool {
    !value.is_empty() && value.len() <= max && value.bytes().all(|b| (0x21..=0x7e).contains(&b))
}

/// Text that is safe to print: no control or invisible direction-changing
/// characters, no leading or trailing space, 1..=`max_chars` characters.
pub fn is_display_text(value: &str, max_chars: usize) -> bool {
    let count = value.chars().count();
    count >= 1
        && count <= max_chars
        && value.trim() == value
        && value.chars().all(|c| {
            !c.is_control() && !matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}')
        })
}

/// A lowercase or uppercase RFC 4122 style UUID.
pub fn is_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => *b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

/// IDs the platform assigns to owners (`user_...`): letters, digits, `_`, `-`.
pub fn is_owner_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// The 8-character code people type, shown as `XXXX-XXXX`.
pub fn is_user_code(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 9
        && bytes.iter().enumerate().all(|(i, b)| match i {
            4 => *b == b'-',
            _ => b.is_ascii_uppercase() || b.is_ascii_digit(),
        })
}

/// Accepts what a person types (`k7m4p9q2`, `K7M4-P9Q2`, with spaces) and
/// returns the canonical `XXXX-XXXX`, or `None` if it cannot be a code.
pub fn normalize_user_code(input: &str) -> Option<String> {
    let compact: String =
        input.chars().filter(|c| !c.is_whitespace() && *c != '-').map(|c| c.to_ascii_uppercase()).collect();
    if compact.len() != 8 || !compact.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit()) {
        return None;
    }
    Some(format!("{}-{}", &compact[..4], &compact[4..]))
}

/// The opaque secret the node polls with: 43 URL-safe base64 characters.
pub fn is_device_code(value: &str) -> bool {
    value.len() == 43 && value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_and_display_text() {
        assert!(is_token("https://a.example/x?y=1", 64));
        assert!(!is_token("has space", 64));
        assert!(!is_token("", 64));
        assert!(!is_token("esc\u{1b}", 64));
        assert!(!is_token("toolong", 3));
        assert!(is_display_text("Hamed's MacBook Pro", 64));
        assert!(is_display_text("büro-pi", 64));
        for bad in ["", " lead", "trail ", "a\nb", "a\u{1b}[2J", "rtl\u{202e}", "zero\u{200b}width"] {
            assert!(!is_display_text(bad, 64), "{bad:?}");
        }
        assert!(!is_display_text(&"x".repeat(65), 64));
    }

    #[test]
    fn ids_and_codes() {
        assert!(is_uuid("0b9f3c1e-7a52-4d6f-9c3a-5e8b1f2a4d77"));
        assert!(!is_uuid("0b9f3c1e7a524d6f9c3a5e8b1f2a4d77"));
        assert!(!is_uuid("0b9f3c1e-7a52-4d6f-9c3a-5e8b1f2a4d7z"));
        assert!(is_owner_id("user_2abcDEF"));
        assert!(!is_owner_id("user 2"));
        assert!(!is_owner_id(""));
        assert!(is_user_code("K7M4-P9Q2"));
        assert!(!is_user_code("K7M4P9Q2"));
        assert!(!is_user_code("k7m4-p9q2"));
        assert_eq!(normalize_user_code(" k7m4 p9q2 ").as_deref(), Some("K7M4-P9Q2"));
        assert_eq!(normalize_user_code("K7M4-P9Q2").as_deref(), Some("K7M4-P9Q2"));
        assert_eq!(normalize_user_code("nope"), None);
        assert_eq!(normalize_user_code("K7M4-P9Q!"), None);
        assert_eq!(normalize_user_code("ÄÄÄÄÄÄÄÄ"), None);
        assert!(is_device_code(&"a".repeat(43)));
        assert!(!is_device_code(&"a".repeat(42)));
        assert!(!is_device_code(&format!("{}+", "a".repeat(42))));
    }
}
