//! The two things this service talks to: a Zcash node and the Zcan site.

use anyhow::{Context, Result, anyhow, bail};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Duration;

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(30))).http_status_as_error(false).build().into()
}

/// What the inscriber needs from a Zcash node. A trait so the queue logic can be tested without one.
pub trait Chain {
    fn height(&self) -> Result<u32>;
    /// Confirmations of a transaction, or `None` if the node doesn't know it.
    fn confirmations(&self, txid: &str) -> Result<Option<u32>>;
    fn broadcast(&self, hex: &str) -> Result<()>;
}

/// JSON-RPC of Zebra (or any node with the same methods).
pub struct Node {
    pub url: String,
    pub auth: Option<String>,
}

const NOT_FOUND: i64 = -5;

impl Node {
    fn call(&self, method: &str, params: Value) -> Result<std::result::Result<Value, (i64, String)>> {
        let mut req = agent().post(&self.url);
        if let Some(auth) = &self.auth {
            req = req.header("authorization", auth);
        }
        let mut res = req.send_json(json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params })).with_context(|| format!("Zcash node unreachable ({method})"))?;
        let status = res.status();
        let body: Value = res.body_mut().read_json().with_context(|| format!("the Zcash node answered {method} with HTTP {status} and no JSON"))?;
        if let Some(e) = body.get("error").filter(|e| !e.is_null()) {
            return Ok(Err((e["code"].as_i64().unwrap_or(0), e["message"].as_str().unwrap_or("unknown error").to_owned())));
        }
        Ok(Ok(body["result"].clone()))
    }

    /// The raw transaction and the height of its block (`None` while unconfirmed).
    pub fn transaction(&self, txid: &str) -> Result<(Vec<u8>, Option<u32>)> {
        let tx = self.call("getrawtransaction", json!([txid, 1]))?.map_err(|(_, m)| anyhow!("{m}"))?;
        let raw = hex::decode(tx["hex"].as_str().context("the node returned no transaction data")?)?;
        Ok((raw, tx["height"].as_u64().filter(|h| *h > 0).map(|h| h as u32)))
    }
}

impl Chain for Node {
    fn height(&self) -> Result<u32> {
        let h = self.call("getblockcount", json!([]))?.map_err(|(_, m)| anyhow!("{m}"))?;
        Ok(u32::try_from(h.as_u64().context("bad block height")?)?)
    }

    fn confirmations(&self, txid: &str) -> Result<Option<u32>> {
        match self.call("getrawtransaction", json!([txid, 1]))? {
            Ok(tx) => Ok(Some(tx["confirmations"].as_u64().unwrap_or(0) as u32)),
            Err((NOT_FOUND, _)) => Ok(None),
            // Anything else is a problem with the node, not proof that the transaction is missing.
            Err((code, m)) => bail!("getrawtransaction failed ({code}): {m}"),
        }
    }

    fn broadcast(&self, hex: &str) -> Result<()> {
        self.call("sendrawtransaction", json!([hex]))?.map(|_| ()).map_err(|(code, m)| anyhow!("{m} ({code})"))
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct Job {
    pub commitment: String,
    pub memo: String,
}

/// The site's queue of paid launches that still need an inscription.
pub trait Queue {
    fn next(&self) -> Result<Option<Job>>;
    fn done(&self, commitment: &str, txid: &str) -> Result<()>;
}

pub struct Site {
    pub url: String,
    pub token: String,
}

impl Queue for Site {
    fn next(&self) -> Result<Option<Job>> {
        #[derive(Deserialize)]
        struct Reply {
            jobs: Vec<Job>,
        }
        let mut res = agent().get(format!("{}/api/launch/queue", self.url)).header("authorization", format!("Bearer {}", self.token)).call().context("the Zcan site is unreachable")?;
        if !res.status().is_success() {
            bail!("the Zcan site refused the queue request: HTTP {}", res.status());
        }
        Ok(res.body_mut().read_json::<Reply>()?.jobs.into_iter().next())
    }

    fn done(&self, commitment: &str, txid: &str) -> Result<()> {
        let res = agent()
            .post(format!("{}/api/launch/queue", self.url))
            .header("authorization", format!("Bearer {}", self.token))
            .send_json(json!({ "commitment": commitment, "txid": txid }))
            .context("the Zcan site is unreachable")?;
        if !res.status().is_success() {
            bail!("the Zcan site refused the result: HTTP {}", res.status());
        }
        Ok(())
    }
}
