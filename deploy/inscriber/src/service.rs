//! The inscriber's loop: one inscription at a time, never paid for twice.
//!
//! Each step is safe to repeat after a crash. A signed transaction is saved before it's sent, so a restart
//! sends the same one again. The payer coin only moves on once the transaction is buried, so there's always
//! exactly one coin to spend and two inscriptions can never race for it.

use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use transparent::bundle::pq::bonsai::SigningKey;
use zcash_protocol::consensus::Network;

use crate::memo;
use crate::net::{Chain, Queue};
use crate::tx::{self, Coin};

/// Blocks on top of an inscription before it counts as final.
pub const CONFIRMATIONS: u32 = 6;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct State {
    /// The coin that pays for the next inscription. Empty until the payer is funded.
    pub coin: Option<Coin>,
    pub pending: Option<Pending>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pending {
    pub commitment: String,
    pub txid: String,
    pub hex: String,
    pub expiry: u32,
    pub change: Coin,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Step {
    NotFunded,
    Idle,
    Sent { txid: String, fee: u64 },
    Waiting { txid: String, confirmations: u32 },
    Inscribed { commitment: String, txid: String },
    Expired { txid: String },
}

pub struct Service<'a, C, Q> {
    pub net: Network,
    pub key: &'a SigningKey,
    pub registry: &'a orchard::keys::FullViewingKey,
    pub chain: C,
    pub queue: Q,
    pub state_path: PathBuf,
}

impl<C: Chain, Q: Queue> Service<'_, C, Q> {
    pub fn step(&self) -> Result<Step> {
        let mut state = load(&self.state_path)?;
        let height = self.chain.height()?;

        if let Some(p) = state.pending.clone() {
            return match self.chain.confirmations(&p.txid)? {
                Some(n) if n >= CONFIRMATIONS => {
                    // Tell the site first: if that fails, this step simply runs again.
                    self.queue.done(&p.commitment, &p.txid)?;
                    state.coin = Some(p.change);
                    state.pending = None;
                    save(&self.state_path, &state)?;
                    Ok(Step::Inscribed { commitment: p.commitment, txid: p.txid })
                }
                Some(n) => Ok(Step::Waiting { txid: p.txid, confirmations: n }),
                // Past its expiry height by the same margin, it can never be mined: the coin is free again.
                None if height > p.expiry + CONFIRMATIONS => {
                    state.pending = None;
                    save(&self.state_path, &state)?;
                    Ok(Step::Expired { txid: p.txid })
                }
                None => {
                    // Dropped from the mempool, or never sent because of a crash. Sending it again is harmless.
                    if height < p.expiry {
                        self.chain.broadcast(&p.hex).context("the node refused the inscription")?;
                    }
                    Ok(Step::Waiting { txid: p.txid, confirmations: 0 })
                }
            };
        }

        let Some(coin) = &state.coin else { return Ok(Step::NotFunded) };
        let Some(job) = self.queue.next()? else { return Ok(Step::Idle) };
        let memo = memo::parse(&job.memo)?;
        ensure!(memo::commitment(&memo) == job.commitment, "the queued memo doesn't match its commitment");

        let built = tx::build(self.net, self.key, self.registry, coin, &memo, height + 1)?;
        state.pending = Some(Pending { commitment: job.commitment, txid: built.txid.clone(), hex: built.hex.clone(), expiry: built.expiry, change: built.change });
        save(&self.state_path, &state)?;
        self.chain.broadcast(&built.hex).context("the node refused the inscription")?;
        Ok(Step::Sent { txid: built.txid, fee: built.fee })
    }
}

pub fn load(path: &Path) -> Result<State> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).with_context(|| format!("{} is damaged", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(State::default()),
        Err(e) => Err(e).with_context(|| format!("couldn't read {}", path.display())),
    }
}

/// Replaces the state file in one step, so a crash leaves either the old state or the new one.
pub fn save(path: &Path, state: &State) -> Result<()> {
    let tmp = path.with_extension("tmp");
    let mut f = fs::File::create(&tmp).with_context(|| format!("couldn't write {}", tmp.display()))?;
    f.write_all(&serde_json::to_vec_pretty(state)?)?;
    f.sync_all()?;
    fs::rename(&tmp, path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys;
    use crate::net::Job;
    use std::cell::{Cell, RefCell};

    const HEIGHT: u32 = 3_700_000;

    #[derive(Default)]
    struct FakeChain {
        height: Cell<u32>,
        confirmations: Cell<Option<u32>>,
        sent: RefCell<Vec<String>>,
        refuse: Cell<bool>,
    }
    impl Chain for &FakeChain {
        fn height(&self) -> Result<u32> {
            Ok(self.height.get())
        }
        fn confirmations(&self, _: &str) -> Result<Option<u32>> {
            Ok(self.confirmations.get())
        }
        fn broadcast(&self, hex: &str) -> Result<()> {
            ensure!(!self.refuse.get(), "refused");
            self.sent.borrow_mut().push(hex.into());
            Ok(())
        }
    }

    struct FakeQueue {
        job: Job,
        done: RefCell<Vec<(String, String)>>,
    }
    impl Queue for &FakeQueue {
        fn next(&self) -> Result<Option<Job>> {
            Ok(Some(self.job.clone()).filter(|_| self.done.borrow().is_empty()))
        }
        fn done(&self, c: &str, t: &str) -> Result<()> {
            self.done.borrow_mut().push((c.into(), t.into()));
            Ok(())
        }
    }

    fn job() -> Job {
        let mut m = [0u8; memo::LEN];
        m[..6].copy_from_slice(&memo::PREFIX);
        Job { commitment: memo::commitment(&m), memo: hex::encode(m) }
    }

    fn state_file(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("zcan-inscriber-{}-{name}.json", std::process::id()));
        let _ = fs::remove_file(&p);
        p
    }

    #[test]
    fn survives_crashes_without_paying_twice() {
        let (secret, public) = keys::generate("main").unwrap();
        let (key, registry) = (keys::signing_key(&secret).unwrap(), keys::registry_fvk(&public).unwrap());
        let (chain, queue) = (FakeChain::default(), FakeQueue { job: job(), done: RefCell::default() });
        chain.height.set(HEIGHT);
        let path = state_file("crash");
        let s = Service { net: keys::network("main").unwrap(), key: &key, registry: &registry, chain: &chain, queue: &queue, state_path: path.clone() };

        assert_eq!(s.step().unwrap(), Step::NotFunded);
        let coin = Coin { txid: "cd".repeat(32), index: 0, zats: 500_000 };
        save(&path, &State { coin: Some(coin.clone()), pending: None }).unwrap();

        // The node is down right after signing: the signed transaction is already saved…
        chain.refuse.set(true);
        assert!(s.step().is_err());
        let saved = load(&path).unwrap().pending.unwrap();
        // …and the next try sends that same one instead of signing another.
        chain.refuse.set(false);
        assert_eq!(s.step().unwrap(), Step::Waiting { txid: saved.txid.clone(), confirmations: 0 });
        assert_eq!(*chain.sent.borrow(), [saved.hex.clone()]);

        chain.confirmations.set(Some(CONFIRMATIONS - 1));
        assert!(matches!(s.step().unwrap(), Step::Waiting { .. }));
        assert_eq!(load(&path).unwrap().coin, Some(coin), "the coin only moves on once the inscription is final");

        chain.confirmations.set(Some(CONFIRMATIONS));
        assert_eq!(s.step().unwrap(), Step::Inscribed { commitment: job().commitment, txid: saved.txid.clone() });
        assert_eq!(*queue.done.borrow(), [(job().commitment, saved.txid)]);
        assert_eq!(load(&path).unwrap(), State { coin: Some(saved.change), pending: None });
        assert_eq!(s.step().unwrap(), Step::Idle);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn an_expired_transaction_frees_the_coin_and_a_bad_job_is_refused() {
        let (secret, public) = keys::generate("main").unwrap();
        let (key, registry) = (keys::signing_key(&secret).unwrap(), keys::registry_fvk(&public).unwrap());
        let chain = FakeChain::default();
        chain.height.set(HEIGHT);
        let path = state_file("expiry");
        let coin = Coin { txid: "cd".repeat(32), index: 0, zats: 500_000 };
        save(&path, &State { coin: Some(coin.clone()), pending: None }).unwrap();
        let net = keys::network("main").unwrap();

        let bad = FakeQueue { job: Job { commitment: "00".repeat(32), ..job() }, done: RefCell::default() };
        let s = Service { net, key: &key, registry: &registry, chain: &chain, queue: &bad, state_path: path.clone() };
        assert!(s.step().unwrap_err().to_string().contains("doesn't match"));

        let queue = FakeQueue { job: job(), done: RefCell::default() };
        let s = Service { net, key: &key, registry: &registry, chain: &chain, queue: &queue, state_path: path.clone() };
        assert!(matches!(s.step().unwrap(), Step::Sent { .. }));
        let expiry = load(&path).unwrap().pending.unwrap().expiry;
        chain.height.set(expiry + CONFIRMATIONS);
        assert!(matches!(s.step().unwrap(), Step::Waiting { .. }));
        chain.height.set(expiry + CONFIRMATIONS + 1);
        assert!(matches!(s.step().unwrap(), Step::Expired { .. }));
        assert_eq!(load(&path).unwrap(), State { coin: Some(coin), pending: None });
        fs::remove_file(path).unwrap();
    }
}
