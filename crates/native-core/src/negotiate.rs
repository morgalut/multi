//! Version negotiation (validate.ts `negotiateVersion`).

use crate::protocol::MAX_SAFE_INTEGER;

/// Highest version present in both lists (positive safe integers only), else `None` (reject).
pub fn negotiate_version(offered: &[u64], supported: &[u64]) -> Option<u64> {
    let ok = |v: u64| (1..=MAX_SAFE_INTEGER).contains(&v);
    offered
        .iter()
        .copied()
        .filter(|&v| ok(v) && supported.contains(&v))
        .max()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn basics() {
        assert_eq!(negotiate_version(&[1, 2, 3], &[2, 1]), Some(2));
        assert_eq!(negotiate_version(&[0], &[0]), None);
        assert_eq!(negotiate_version(&[], &[1]), None);
        assert_eq!(negotiate_version(&[u64::MAX], &[u64::MAX]), None);
    }
}
