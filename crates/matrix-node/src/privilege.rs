//! matrix-node runs as the invoking unprivileged user (spec 2798 §6.5).

use crate::error::{Error, Result};

pub fn current_uid() -> u32 {
    // SAFETY: geteuid has no preconditions and cannot fail.
    unsafe { libc::geteuid() }
}

/// Root is refused unless explicitly allowed (root-only containers).
pub fn check_not_root(uid: u32, allow_root: bool) -> Result<()> {
    if uid == 0 && !allow_root {
        return Err(Error::local(
            "matrix-node runs as your normal user and needs no root. Run it without sudo, \
             or pass --allow-root inside a root-only container.",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn root_is_refused_unless_allowed() {
        assert!(check_not_root(0, false).unwrap_err().to_string().contains("--allow-root"));
        assert!(check_not_root(0, true).is_ok());
        assert!(check_not_root(1000, false).is_ok());
    }
}
