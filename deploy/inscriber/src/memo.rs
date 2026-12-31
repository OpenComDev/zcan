//! The parts of the 512-byte inscription format this service relies on. The full format is documented in
//! docs/launch.md and implemented in src/lib/launch/format.ts.

use anyhow::{Result, ensure};
use sha2::{Digest, Sha256};

pub const LEN: usize = 512;
/// 0xFF marks "arbitrary data" in a Zcash memo (ZIP 302), followed by Zcan's own tag and format version 1.
pub const PREFIX: [u8; 6] = [0xff, b'Z', b'C', b'A', b'N', 1];

/// The fingerprint that the token's Solana launch transaction carries.
pub fn commitment(memo: &[u8; LEN]) -> String {
    hex::encode(Sha256::digest(memo))
}

pub fn parse(hex_memo: &str) -> Result<[u8; LEN]> {
    let bytes = hex::decode(hex_memo.trim())?;
    ensure!(bytes.len() == LEN, "a memo is exactly {LEN} bytes, got {}", bytes.len());
    let memo: [u8; LEN] = bytes.try_into().expect("length checked");
    ensure!(memo.starts_with(&PREFIX), "not a Zcan inscription");
    Ok(memo)
}
