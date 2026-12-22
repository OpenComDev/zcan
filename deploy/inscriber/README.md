# Zcan inscriber

Writes [Zcan Launch](../../docs/launch.md) inscriptions to Zcash. It takes paid launches from the site, puts each one's
512 bytes in a Zcash memo, and signs the transaction with a post-quantum Bonsai key.

```
site queue ──▶ build v7 transaction ──▶ save it ──▶ send ──▶ wait for 6 confirmations ──▶ tell the site
```

- **One coin, one inscription at a time.** The change from each inscription pays for the next, so two can't race for the same coin.
- **Safe to restart at any moment.** The signed transaction is saved before it's sent, so a restart sends the same one again and never pays twice.
- **Needs little money.** Each inscription cost 11,000 zatoshis (0.00011 ZEC) in tests. Keep only a small balance here.

## Set it up

You need Rust 1.91 or newer and a Zcash node with NU8 ([Zebra](https://github.com/ZcashFoundation/zebra)) that has its RPC port open to this machine only.

1. Build it. The program ends up at `target/release/zcan-inscriber`.

   ```bash
   cargo build --release --locked
   ```

2. Make the keys, in a private folder:

   ```bash
   INSCRIBER_DIR=~/zcan-inscriber ./target/release/zcan-inscriber keygen main
   ```

   | File | What it is |
   | --- | --- |
   | `secret.json` | The signing key. **Back it up offline and never share it.** Losing it loses the ZEC it holds. |
   | `public.json` | The public keys. Publish it as `docs/launch-keys.json` so anyone can verify inscriptions. |

3. Send a little ZEC to the `fundingAddress` it printed, in one payment. It's a new `tu1…` address, so the wallet must support NU8. After 6 confirmations, tell the inscriber which output it was (1 ZEC = 100,000,000 zats):

   ```bash
   INSCRIBER_DIR=~/zcan-inscriber ./target/release/zcan-inscriber fund <txid> <output-index> <zats>
   ```

4. Run it under a service manager that restarts it, with these variables:

   | Variable | Value |
   | --- | --- |
   | `INSCRIBER_DIR` | The private folder from step 2 |
   | `ZCASH_RPC_URL` | Your node, e.g. `http://127.0.0.1:8232` |
   | `ZCASH_RPC_AUTH` | Optional `Authorization` header for the node |
   | `ZCAN_URL` | `https://www.zcan.dev` |
   | `INSCRIBER_TOKEN` | The same secret as on the site, at least 24 characters |

   ```bash
   ./target/release/zcan-inscriber run
   ```

Run only one copy per key. To top it up, stop it while nothing is confirming, send ZEC to the same address, and run
`fund` with the new output. The old output stays in the wallet, but the inscriber only spends the one it was told about.

## Check an inscription

Anyone with a node can do this. No secrets are needed:

```bash
ZCASH_RPC_URL=http://127.0.0.1:8232 ./target/release/zcan-inscriber verify <txid> launch-keys.json
```

It fails unless the transaction was authorised by that exact post-quantum key.

## Tests

```bash
cargo test --release --locked
```

They build, sign, decrypt and verify a real v7 transaction, and cover forged signatures, crashes, expiry and running out of ZEC.

## Limits

- Tested against a stand-in node only. Try it on testnet (`keygen test`) before using real ZEC.
- ZIP 274 is a draft, and Bonsai signatures haven't been independently reviewed.
- One key can safely make about 2 million signatures (2²¹). Make a new key long before that.
