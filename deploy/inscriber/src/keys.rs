//! The two keys behind Zcan's inscriptions.
//!
//! - The **payer key** is a post-quantum Bonsai key (ZIP 274). It holds a little ZEC for fees and signs every
//!   inscription. Its secret lives only on the machine that runs this service.
//! - The **registry** is a shielded address that receives every inscription with a value of zero. Its viewing
//!   key is public, so anyone can read inscriptions. Its spending key is thrown away at creation.

use anyhow::{Context, Result, bail};
use getrandom::rand_core::UnwrapErr;
use getrandom::{SysRng, fill};
use serde::{Deserialize, Serialize};
use transparent::bundle::pq::bonsai::{KeyMode, PublicKey, SigningKey, SigningSecret};
use transparent::bundle::pq::{Commitment, Format, Scheme};
use zcash_address::unified::{PqP2shReceiver, PqScheme};
use zcash_keys::address::UnifiedAddress;
use zcash_keys::keys::{UnifiedFullViewingKey, UnifiedSpendingKey};
use zcash_protocol::consensus::Network;

/// Secret half. Written once by `keygen`, with owner-only file permissions.
#[derive(Serialize, Deserialize)]
pub struct SecretFile {
    pub network: String,
    /// `K` and `S` of ZIP 274, hex.
    pub bonsai_secret: String,
    pub bonsai_public_seed: String,
}

/// Public half: safe to publish, and what anyone needs to check an inscription.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicKeys {
    pub network: String,
    /// The Bonsai key that must sign every genuine Zcan inscription.
    pub inscriber_key: String,
    /// Send ZEC here to fund inscriptions.
    pub funding_address: String,
    /// Reads every inscription. Can't spend anything.
    pub registry_viewing_key: String,
}

pub fn network(name: &str) -> Result<Network> {
    Ok(match name {
        "main" => Network::MainNetwork,
        "test" => Network::TestNetwork,
        _ => bail!("network must be \"main\" or \"test\""),
    })
}

pub fn rng() -> UnwrapErr<SysRng> {
    UnwrapErr(SysRng)
}

pub fn generate(name: &str) -> Result<(SecretFile, PublicKeys)> {
    let net = network(name)?;
    let (mut secret, mut public_seed, mut registry_seed) = ([0u8; 40], [0u8; 20], [0u8; 32]);
    fill(&mut secret).context("no system randomness")?;
    fill(&mut public_seed).context("no system randomness")?;
    fill(&mut registry_seed).context("no system randomness")?;

    let file = SecretFile { network: name.into(), bonsai_secret: hex::encode(secret), bonsai_public_seed: hex::encode(public_seed) };
    let public = signing_key(&file)?.public_key();

    // Only the viewing key is kept: `registry_seed` goes out of scope here and is never written anywhere.
    let registry = UnifiedSpendingKey::from_seed(&net, &registry_seed, zip32::AccountId::ZERO)
        .map_err(|e| anyhow::anyhow!("couldn't derive the registry key: {e:?}"))?
        .to_unified_full_viewing_key();

    let keys = PublicKeys {
        network: name.into(),
        inscriber_key: hex::encode(public.as_bytes()),
        funding_address: funding_address(&net, &public),
        registry_viewing_key: registry.encode(&net).map_err(|e| anyhow::anyhow!("couldn't encode the viewing key: {e:?}"))?,
    };
    Ok((file, keys))
}

pub fn signing_key(file: &SecretFile) -> Result<SigningKey> {
    let secret: [u8; 40] = hex::decode(&file.bonsai_secret)?.try_into().ok().context("the Bonsai secret must be 40 bytes")?;
    let seed: [u8; 20] = hex::decode(&file.bonsai_public_seed)?.try_into().ok().context("the public seed must be 20 bytes")?;
    Ok(SigningKey::from_seed(KeyMode::Regular, &SigningSecret::from_bytes(secret), &seed))
}

/// The commitment that only `key` can spend from.
pub fn commitment(key: &PublicKey) -> Commitment {
    Commitment::from_body(&key.single_key_body())
}

fn funding_address(net: &Network, key: &PublicKey) -> String {
    debug_assert_eq!((Format::V0.to_byte(), Scheme::BONSAI.to_byte()), (0, PqScheme::BONSAI.to_u8()));
    let receiver = PqP2shReceiver::from_parts(PqScheme::BONSAI, *commitment(key).as_bytes());
    UnifiedAddress::from_pq_p2sh_receiver(None, receiver, None, None).encode(net)
}

pub fn registry_fvk(keys: &PublicKeys) -> Result<orchard::keys::FullViewingKey> {
    let ufvk = UnifiedFullViewingKey::decode(&network(&keys.network)?, &keys.registry_viewing_key)
        .map_err(|e| anyhow::anyhow!("bad registry viewing key: {e:?}"))?;
    ufvk.orchard().cloned().context("the registry viewing key has no shielded part")
}
