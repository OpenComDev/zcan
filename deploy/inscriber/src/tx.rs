//! Builds and checks inscription transactions.
//!
//! One inscription is one v7 Zcash transaction: a Bonsai-signed input pays the fee, a zero-value shielded
//! output to the registry carries the memo, and the change returns to the same post-quantum address.

use anyhow::{Context, Result, anyhow, bail, ensure};
use serde::{Deserialize, Serialize};
use std::convert::Infallible;
use transparent::builder::{PqInputInfo, PqSigner, PqSigningOutcome, PqSigningRequest, TransparentSigningSet};
use transparent::bundle::OutPoint;
use transparent::bundle::pq::bonsai::{PublicKey, SIGNATURE_BYTES, SigningKey};
use transparent::bundle::pq::{Output, Scheme};
use zcash_primitives::transaction::builder::{BuildConfig, Builder, BundlePadding};
use zcash_primitives::transaction::fees::zip317::FeeRule;
use zcash_primitives::transaction::{Transaction, TxVersion};
use zcash_protocol::consensus::{BlockHeight, Network, NetworkUpgrade, Parameters};
use zcash_protocol::memo::MemoBytes;
use zcash_protocol::value::Zatoshis;

use crate::keys;
use crate::memo::{self, LEN};

/// The post-quantum coin that pays for the next inscription.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Coin {
    /// As block explorers show it.
    pub txid: String,
    pub index: u32,
    pub zats: u64,
}

pub struct Built {
    pub txid: String,
    pub hex: String,
    pub expiry: u32,
    /// Printed when the inscription is sent.
    pub fee: u64,
    pub change: Coin,
}

struct Payer<'a>(&'a SigningKey);

impl PqSigner for Payer<'_> {
    type Error = Infallible;

    fn sign(&self, requests: &[PqSigningRequest]) -> Result<PqSigningOutcome, Infallible> {
        let ours = self.0.public_key();
        if let Some(i) = requests.iter().position(|r| *r.public_key() != ours) {
            return Ok(PqSigningOutcome::MissingKey(i));
        }
        Ok(PqSigningOutcome::Signed(requests.iter().map(|r| self.0.sign(r.signature_digest())).collect()))
    }
}

pub fn build(
    net: Network,
    key: &SigningKey,
    registry: &orchard::keys::FullViewingKey,
    coin: &Coin,
    memo: &[u8; LEN],
    height: u32,
) -> Result<Built> {
    let target = BlockHeight::from_u32(height);
    ensure!(net.is_nu_active(NetworkUpgrade::Nu8, target), "post-quantum spends need Zcash NU8, which isn't active at block {height}");

    // The fee depends on the shape of the transaction, not on the change value, so work it out first.
    let draft = assemble(net, key, registry, coin, memo, target, 0)?;
    let fee = u64::from(draft.get_fee(&FeeRule::standard()).map_err(|e| anyhow!("couldn't compute the fee: {e:?}"))?);
    let change = coin.zats.checked_sub(fee).filter(|c| *c > 0).with_context(|| format!("the payer has {} zats left, but the fee is {fee}. Send it more ZEC.", coin.zats))?;

    let builder = assemble(net, key, registry, coin, memo, target, change)?;
    let expiry = u32::from(builder.expiry_height());
    let result = builder
        .build(&TransparentSigningSet::new(), &Payer(key), &[], &[], keys::rng(), &NoSapling, &NoSapling, &FeeRule::standard())
        .map_err(|e| anyhow!("couldn't build the transaction: {e:?}"))?;
    let tx = result.transaction();
    let mut raw = Vec::new();
    tx.write(&mut raw)?;
    let txid = tx.txid().to_string();
    Ok(Built { hex: hex::encode(raw), expiry, fee, change: Coin { txid: txid.clone(), index: 0, zats: change }, txid })
}

fn assemble(
    net: Network,
    key: &SigningKey,
    registry: &orchard::keys::FullViewingKey,
    coin: &Coin,
    memo: &[u8; LEN],
    target: BlockHeight,
    change: u64,
) -> Result<Builder<Network, ()>> {
    let public = key.public_key();
    let to_self = |zats: u64| -> Result<Output<Zatoshis>> {
        Ok(Output::new(Zatoshis::from_u64(zats).map_err(|_| anyhow!("bad amount"))?, Scheme::BONSAI, keys::commitment(&public)))
    };
    let mut builder = Builder::new(
        net,
        target,
        BuildConfig::Standard {
            sapling_anchor: None,
            orchard_anchor: None,
            // Nothing shielded is spent, so the empty tree is a valid anchor.
            ironwood_anchor: Some(orchard::Anchor::empty_tree()),
            orchard_padding: BundlePadding::DEFAULT,
            // What this transaction is, is public anyway: no need to pay for a decoy action.
            ironwood_padding: BundlePadding::UNPADDED,
        },
    );
    builder.propose_version::<Infallible>(TxVersion::V7).map_err(|e| anyhow!("{e:?}"))?;

    let mut hash: [u8; 32] = hex::decode(&coin.txid)?.try_into().ok().context("a txid is 32 bytes")?;
    hash.reverse(); // explorers show txids byte-reversed
    let body = zcash_script::script::Code(public.single_key_body().to_vec());
    let input = PqInputInfo::from_parts(OutPoint::new(hash, coin.index), to_self(coin.zats)?, body).map_err(|e| anyhow!("bad payer coin: {e:?}"))?;
    builder.add_transparent_pq_input(input);
    builder.add_transparent_pq_output(to_self(change)?);

    let recipient = registry.address_at(0u32, orchard::keys::Scope::External);
    let memo = MemoBytes::from_bytes(memo).map_err(|e| anyhow!("bad memo: {e:?}"))?;
    builder.add_ironwood_output::<Infallible>(None, recipient, Zatoshis::ZERO, memo).map_err(|e| anyhow!("{e:?}"))?;
    Ok(builder)
}

/// What a checked inscription contains.
#[derive(Debug, Serialize)]
pub struct Inscription {
    pub txid: String,
    pub commitment: String,
    pub memo: String,
}

/// Confirms that `raw` is a genuine Zcan inscription: paid for by the inscriber's Bonsai key, with a memo the
/// registry viewing key can read. The signature itself was checked by every Zcash node when the transaction
/// was mined, so only pass transactions that are in the chain.
pub fn verify(net: Network, inscriber: &PublicKey, registry: &orchard::keys::FullViewingKey, raw: &[u8], height: u32) -> Result<Inscription> {
    let tx = Transaction::read_and_validate_v7_at(raw, &net, BlockHeight::from_u32(height)).map_err(|e| anyhow!("not a valid NU8 transaction: {e:?}"))?;
    let bundle = tx.transparent_bundle().context("no post-quantum input: this wasn't written by Zcan")?;
    let inputs = bundle.pq_inputs();
    ensure!(!inputs.is_empty() && inputs.iter().all(|i| is_single_key_spend(&i.script_sig().0.0, inscriber)), "not signed by Zcan's Bonsai key");

    let ivk = registry.to_ivk(orchard::keys::Scope::External);
    let shielded = tx.ironwood_bundle().context("no shielded output")?;
    let found: Vec<[u8; LEN]> = (0..shielded.actions().len()).filter_map(|i| shielded.decrypt_output_with_key(i, &ivk)).map(|(_, _, memo)| memo).collect();
    let [memo] = found[..] else { bail!("expected one inscription, found {}", found.len()) };
    ensure!(memo.starts_with(&memo::PREFIX), "the memo isn't a Zcan inscription");
    Ok(Inscription { txid: tx.txid().to_string(), commitment: memo::commitment(&memo), memo: hex::encode(memo) })
}

/// Whether an input script is exactly one signature followed by the body that only `key` can satisfy (ZIP 273).
/// Every byte outside the signature is checked: a script that merely ends with the key's bytes proves nothing.
fn is_single_key_spend(script: &[u8], key: &PublicKey) -> bool {
    const OP_PUSHDATA2: u8 = 0x4d;
    let [lo, hi] = (SIGNATURE_BYTES as u16).to_le_bytes();
    let body = key.single_key_body();
    script.len() == 3 + SIGNATURE_BYTES + 1 + body.len()
        && script.starts_with(&[OP_PUSHDATA2, lo, hi])
        && script[3 + SIGNATURE_BYTES] == body.len() as u8
        && script.ends_with(&body)
}

/// Inscriptions never touch the old Sapling pool, so its provers are never called.
struct NoSapling;

mod no_sapling {
    use super::NoSapling;
    use sapling::bundle::GrothProofBytes;
    use sapling::keys::EphemeralSecretKey;
    use sapling::prover::{OutputProver, SpendProver};
    use sapling::value::{NoteValue, ValueCommitTrapdoor};
    use sapling::{Diversifier, MerklePath, PaymentAddress, ProofGenerationKey, Rseed, circuit};

    const NEVER: &str = "inscriptions have no Sapling parts";

    impl SpendProver for NoSapling {
        type Proof = GrothProofBytes;
        fn prepare_circuit(_: ProofGenerationKey, _: Diversifier, _: Rseed, _: NoteValue, _: jubjub::Fr, _: ValueCommitTrapdoor, _: bls12_381::Scalar, _: MerklePath) -> Option<circuit::Spend> {
            unreachable!("{NEVER}")
        }
        fn create_proof<R: rand_core::Rng>(&self, _: circuit::Spend, _: &mut R) -> GrothProofBytes {
            unreachable!("{NEVER}")
        }
        fn encode_proof(proof: GrothProofBytes) -> GrothProofBytes {
            proof
        }
    }

    impl OutputProver for NoSapling {
        type Proof = GrothProofBytes;
        fn prepare_circuit(_: &EphemeralSecretKey, _: PaymentAddress, _: jubjub::Fr, _: NoteValue, _: ValueCommitTrapdoor) -> circuit::Output {
            unreachable!("{NEVER}")
        }
        fn create_proof<R: rand_core::Rng>(&self, _: circuit::Output, _: &mut R) -> GrothProofBytes {
            unreachable!("{NEVER}")
        }
        fn encode_proof(proof: GrothProofBytes) -> GrothProofBytes {
            proof
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEIGHT: u32 = 3_700_000;

    fn sample() -> [u8; LEN] {
        let mut m = [7u8; LEN];
        m[..6].copy_from_slice(&memo::PREFIX);
        m
    }

    fn coin(zats: u64) -> Coin {
        Coin { txid: "ab".repeat(32), index: 1, zats }
    }

    #[test]
    fn an_inscription_is_signed_readable_and_bound_to_its_memo() {
        let (secret, public) = keys::generate("main").unwrap();
        let (net, key, registry) = (keys::network("main").unwrap(), keys::signing_key(&secret).unwrap(), keys::registry_fvk(&public).unwrap());
        assert!(public.funding_address.starts_with("tu1"), "{}", public.funding_address);
        assert_eq!(public.inscriber_key, hex::encode(key.public_key().as_bytes()));

        let built = build(net, &key, &registry, &coin(1_000_000), &sample(), HEIGHT).unwrap();
        assert_eq!(built.change.zats + built.fee, 1_000_000);
        assert_eq!(built.change.txid, built.txid);
        assert!(built.fee < 50_000, "fee {}", built.fee);

        let raw = hex::decode(&built.hex).unwrap();
        let found = verify(net, &key.public_key(), &registry, &raw, HEIGHT).unwrap();
        assert_eq!((found.txid, found.memo), (built.txid, hex::encode(sample())));
        assert_eq!(found.commitment, memo::commitment(&sample()));

        // Someone else's key, or someone else's registry, doesn't pass.
        let (other_secret, other_public) = keys::generate("main").unwrap();
        let other = keys::signing_key(&other_secret).unwrap();
        assert!(verify(net, &other.public_key(), &registry, &raw, HEIGHT).unwrap_err().to_string().contains("not signed by"));
        assert!(verify(net, &key.public_key(), &keys::registry_fvk(&other_public).unwrap(), &raw, HEIGHT).is_err());
    }

    #[test]
    fn a_script_that_only_mentions_the_key_is_not_a_signature() {
        let key = keys::signing_key(&keys::generate("main").unwrap().0).unwrap().public_key();
        let body = key.single_key_body();
        let real = [&[0x4d, 0x84, 0x1e][..], &[0; SIGNATURE_BYTES], &[42], &body].concat();
        assert!(is_single_key_spend(&real, &key));
        // A body that just pushes the key's body as data can be spent by anyone.
        let anyone = [&[43, 42][..], &body].concat();
        assert!(!is_single_key_spend(&anyone, &key));
        let padded = [&vec![0x51; real.len() - anyone.len()][..], &anyone].concat();
        assert!(!is_single_key_spend(&padded, &key));
    }

    #[test]
    fn refuses_to_build_without_enough_zec_or_before_nu8() {
        let (secret, public) = keys::generate("main").unwrap();
        let (net, key, registry) = (keys::network("main").unwrap(), keys::signing_key(&secret).unwrap(), keys::registry_fvk(&public).unwrap());
        assert!(build(net, &key, &registry, &coin(1_000), &sample(), HEIGHT).err().unwrap().to_string().contains("Send it more ZEC"));
        assert!(build(net, &key, &registry, &coin(1_000_000), &sample(), 3_684_999).err().unwrap().to_string().contains("NU8"));
    }
}
