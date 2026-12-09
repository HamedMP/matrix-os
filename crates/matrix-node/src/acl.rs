//! Access control lists on macOS. Ownership and mode bits are not the
//! whole story there: a rule on a directory can let another account
//! delete or replace what is inside a directory that looks closed. Only
//! rules that *allow* something matter here; macOS puts "everyone deny
//! delete" on home directories itself, and that takes nothing away from
//! what the mode bits promise.

use std::path::Path;
use std::time::Duration;

const LS_TIMEOUT: Duration = Duration::from_secs(5);

/// True when a rule on any of `paths` allows someone something beyond the
/// mode bits, or when that cannot be ruled out. Always false off macOS,
/// where the mode bits already show the widest access a list can give.
pub fn grants_access(paths: &[&Path]) -> bool {
    if !cfg!(target_os = "macos") || paths.is_empty() {
        return false;
    }
    let mut ls = std::process::Command::new("/bin/ls");
    ls.arg("-lde").arg("--").args(paths);
    match crate::exec::run_with_timeout(&mut ls, LS_TIMEOUT) {
        Ok(output) if output.success => listing_grants_access(&output.stdout, paths.len()),
        // Could not look: fail closed.
        _ => true,
    }
}

/// Reads what `ls -lde` printed for `entries` paths: one line per entry,
/// and under each the rules of its list, numbered
/// (` 0: user:ada allow delete_child`). Anything unexpected counts as access
/// granted.
pub fn listing_grants_access(listing: &str, entries: usize) -> bool {
    let mut seen = 0;
    for line in listing.lines() {
        match rule_of(line) {
            Some(rule) => {
                // `deny` rules only take away. Everything else, a form
                // this code does not know included, is treated as a grant.
                let denies = rule.split_whitespace().any(|word| word == "deny");
                let allows = rule.split_whitespace().any(|word| word == "allow");
                if allows || !denies {
                    return true;
                }
            }
            None if line.trim().is_empty() => {}
            None => seen += 1,
        }
    }
    seen != entries
}

/// The text after the number of a rule line, or `None` for any other line.
fn rule_of(line: &str) -> Option<&str> {
    let line = line.trim_start();
    let digits = line.bytes().take_while(u8::is_ascii_digit).count();
    (digits > 0).then(|| line[digits..].strip_prefix(':')).flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLAIN: &str = "drwxr-xr-x  65 root  wheel  2080 Dec  1 10:00 /Library\n";

    #[test]
    fn entries_without_rules_grant_nothing() {
        assert!(!listing_grants_access(PLAIN, 1));
        let two =
            format!("{PLAIN}drwxr-xr-x@ 9 root  admin  288 Dec  1 10:00 /Library/Application Support\n");
        assert!(!listing_grants_access(&two, 2));
    }

    #[test]
    fn the_deny_rule_macos_puts_on_home_directories_grants_nothing() {
        let home =
            "drwxr-x---+ 40 ada  staff  1280 Dec  1 10:00 /Users/ada\n 0: group:everyone deny delete\n";
        assert!(!listing_grants_access(home, 1));
        let inherited = "drwx------+ 3 ada  staff  96 Dec  1 10:00 /Users/ada/Library\n 0: group:everyone inherited deny delete\n";
        assert!(!listing_grants_access(inherited, 1));
    }

    #[test]
    fn an_allow_rule_is_access_even_behind_an_extended_attribute_mark() {
        let listing = "drwxr-xr-x@ 4 root  wheel  128 Dec  1 10:00 /Library/Application Support/Matrix\n \
                       0: group:everyone deny delete\n 1: user:mallory allow delete_child,add_file\n";
        assert!(listing_grants_access(listing, 1));
    }

    #[test]
    fn anything_unexpected_counts_as_access() {
        // Fewer entries listed than asked about.
        assert!(listing_grants_access(PLAIN, 2));
        assert!(listing_grants_access("", 1));
        // A rule in a form this code does not know.
        assert!(listing_grants_access(&format!("{PLAIN} 0: user:mallory something new\n"), 1));
    }

    #[test]
    fn other_systems_are_not_asked() {
        if !cfg!(target_os = "macos") {
            assert!(!grants_access(&[Path::new("/definitely/not/there")]));
        }
    }
}
