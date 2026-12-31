//! zcan-inscriber: writes Zcan Launch inscriptions to Zcash. See README.md.

mod keys;
mod memo;
mod net;
mod service;
mod tx;

use anyhow::{Context, Result, bail, ensure};
use std::path::{Path, PathBuf};
use std::time::Duration;
use std::{env, fs, thread};
use transparent::bundle::pq::bonsai::PublicKey;

use keys::{PublicKeys, SecretFile};
use net::{Node, Site};
use service::{Service, State, Step};
use tx::Coin;

const USAGE: &str = "\
zcan-inscriber: writes Zcan Launch inscriptions to Zcash

  keygen <main|test>          make the keys (once), in INSCRIBER_DIR
  fund <txid> <index> <zats>  tell the service which coin pays, after sending ZEC to the funding address
  run                         inscribe paid launches as they come in
  verify <txid> [keys.json]   check an inscription and print its memo

Environment:
  INSCRIBER_DIR    where the keys and state live (default: the current directory)
  ZCASH_RPC_URL    a Zebra node with NU8, e.g. http://127.0.0.1:8232
  ZCASH_RPC_AUTH   optional Authorization header for it, e.g. \"Basic …\"
  ZCAN_URL         the site, e.g. https://www.zcan.dev   (run only)
  INSCRIBER_TOKEN  the same secret as on the site        (run only)";

fn main() -> Result<()> {
    let args: Vec<String> = env::args().skip(1).collect();
    let dir = PathBuf::from(env::var("INSCRIBER_DIR").unwrap_or_else(|_| ".".into()));
    match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["keygen", network] => keygen(&dir, network),
        ["fund", txid, index, zats] => fund(&dir, txid, index.parse()?, zats.parse()?),
        ["run"] => run(&dir),
        ["verify", txid] => verify(&dir.join("public.json"), txid),
        ["verify", txid, public] => verify(Path::new(public), txid),
        _ => {
            println!("{USAGE}");
            Ok(())
        }
    }
}

fn keygen(dir: &Path, network: &str) -> Result<()> {
    let secret_path = dir.join("secret.json");
    ensure!(!secret_path.exists(), "{} already exists. Replacing it would lose the ZEC it holds.", secret_path.display());
    let (secret, public) = keys::generate(network)?;
    write_private(&secret_path, &serde_json::to_vec_pretty(&secret)?)?;
    let public = serde_json::to_string_pretty(&public)?;
    fs::write(dir.join("public.json"), &public)?;
    println!("{public}\n\nSecret key saved to {}. Back it up offline and never share it.", secret_path.display());
    Ok(())
}

fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    use std::io::Write;
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut f = options.open(path).with_context(|| format!("couldn't create {}", path.display()))?;
    f.write_all(bytes)?;
    f.sync_all()?;
    Ok(())
}

fn fund(dir: &Path, txid: &str, index: u32, zats: u64) -> Result<()> {
    ensure!(hex::decode(txid).is_ok_and(|b| b.len() == 32), "a txid is 64 hex characters");
    let path = dir.join("state.json");
    let state = service::load(&path)?;
    ensure!(state.pending.is_none(), "an inscription is still confirming. Try again once it's done.");
    if let Some(old) = &state.coin {
        println!("Replacing the current payer coin ({} zats in {}:{}).", old.zats, old.txid, old.index);
    }
    service::save(&path, &State { coin: Some(Coin { txid: txid.into(), index, zats }), pending: None })?;
    println!("Ready: {zats} zats to spend on inscriptions.");
    Ok(())
}

fn node() -> Result<Node> {
    Ok(Node { url: env::var("ZCASH_RPC_URL").context("set ZCASH_RPC_URL")?, auth: env::var("ZCASH_RPC_AUTH").ok().filter(|a| !a.is_empty()) })
}

fn run(dir: &Path) -> Result<()> {
    let secret: SecretFile = serde_json::from_slice(&fs::read(dir.join("secret.json")).context("no secret.json: run keygen first")?)?;
    let public: PublicKeys = serde_json::from_slice(&fs::read(dir.join("public.json"))?)?;
    let key = keys::signing_key(&secret)?;
    ensure!(hex::encode(key.public_key().as_bytes()) == public.inscriber_key, "secret.json and public.json don't belong together");
    let token = env::var("INSCRIBER_TOKEN").context("set INSCRIBER_TOKEN")?;
    ensure!(token.len() >= 24, "INSCRIBER_TOKEN is too short: use at least 24 random characters");
    let url = env::var("ZCAN_URL").context("set ZCAN_URL")?.trim_end_matches('/').to_owned();
    ensure!(url.starts_with("https://") || url.starts_with("http://localhost") || url.starts_with("http://127.0.0.1"), "ZCAN_URL must use https");

    let registry = keys::registry_fvk(&public)?;
    let service = Service { net: keys::network(&public.network)?, key: &key, registry: &registry, chain: node()?, queue: Site { url, token }, state_path: dir.join("state.json") };
    println!("Inscribing on Zcash {}. Funding address: {}", public.network, public.funding_address);
    loop {
        let wait = match service.step() {
            Ok(Step::NotFunded) => bail!("no ZEC to spend yet. Send some to {} and run `fund`.", public.funding_address),
            Ok(Step::Idle | Step::Waiting { .. }) => 15,
            Ok(step) => {
                println!("{step:?}");
                1
            }
            Err(e) => {
                eprintln!("{e:#}");
                60
            }
        };
        thread::sleep(Duration::from_secs(wait));
    }
}

fn verify(public: &Path, txid: &str) -> Result<()> {
    let public: PublicKeys = serde_json::from_slice(&fs::read(public).with_context(|| format!("couldn't read {}", public.display()))?)?;
    let key = PublicKey::from_bytes(&hex::decode(&public.inscriber_key)?).map_err(|e| anyhow::anyhow!("bad inscriber key: {e}"))?;
    let (raw, height) = node()?.transaction(txid)?;
    let height = height.context("that transaction isn't in a block yet")?;
    let found = tx::verify(keys::network(&public.network)?, &key, &keys::registry_fvk(&public)?, &raw, height)?;
    ensure!(found.txid == txid.to_lowercase(), "the node returned a different transaction");
    println!("{}", serde_json::to_string_pretty(&found)?);
    Ok(())
}
