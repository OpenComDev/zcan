# Zcan Launch

Launch a coin on Solana with its artwork inscribed on Zcash. This page covers how it works, how to check a
launch without trusting Zcan, and how to switch the feature on.

- [How a launch works](#how-a-launch-works)
- [Where the money goes](#where-the-money-goes)
- [The inscription format](#the-inscription-format)
- [Check a launch yourself](#check-a-launch-yourself)
- [Switch it on](#switch-it-on)
- [Limits and risks](#limits-and-risks)

## How a launch works

1. **Artwork.** The browser crops the picture to a square, shrinks it to 32×32 and reduces it to eight colours. Nothing is uploaded at this point.
2. **Inscription.** On "Launch", the browser makes a new token address and packs the artwork, name, ticker and that address into [512 bytes](#the-inscription-format). It sends those bytes to `POST /api/launch/draft`, which keeps them for a week and serves the token's metadata and image from them.
3. **Solana.** The creator signs one transaction. It
   - creates the token on Raydium LaunchLab's bonding curve, under Zcan's platform config;
   - pays the inscription fee to the treasury;
   - records `zcan-launch:1:<fingerprint>`, where the fingerprint is the SHA-256 of the 512 bytes.

   Before sending, the browser checks that the wallet returned the same launch it was given.
4. **Check.** `POST /api/launch/confirm` reads the finalized transaction from Solana. It queues the inscription only if the platform, name, ticker, supply, metadata link, payment and fingerprint are all exactly right. The browser's word is never taken for any of it.
5. **Zcash.** The [inscriber](../deploy/inscriber/README.md) takes the oldest job, writes the 512 bytes as the memo of a Zcash transaction signed with a post-quantum Bonsai key, waits for 6 confirmations and reports the transaction back.
6. **Proof.** `/launch/<mint>` shows both transactions and lets anyone recompute the fingerprint in their browser.

Zcan has no Solana program of its own and never holds anyone's coins or SOL. Raydium's program runs the curve,
the trading and the move to a pool.

## Where the money goes

All of it is set in [`src/lib/launch/fees.json`](../src/lib/launch/fees.json), which both the site and the setup script read.

| What | Amount | Goes to |
| --- | --- | --- |
| Inscription fee, once per launch | 0.003 SOL | Zcan treasury. Covers the ZEC network fee (0.00011 ZEC in tests). |
| Solana rent and network fees, once per launch | about 0.0155 SOL | Solana |
| Trading fee on the curve | 1% | Zcan treasury |
| | 0.5% | The coin's creator |
| | 0.25% | Raydium |
| Fees after a coin moves to a pool | Raydium's standard 0.25% pool, plus its 0.05% creator fee | Raydium's split; the locked liquidity's share goes to the Zcan treasury |

**Treasury (Solana mainnet):** `557WgW4e2CNXY1We5YKKVgytXD7eE9PUY598xqHMQZeY`

Zcan's trading fees collect inside Raydium's program until the treasury wallet claims them. Creators claim theirs
the same way, with the wallet that launched the coin.

**Every coin starts the same.** 1,000,000,000 supply, 793,100,000 of it sold on the curve, and the rest paired with the SOL
raised when the coin graduates at 85 SOL. No allocation, vesting or presale for Zcan or the creator.
The pool's liquidity is locked in Raydium's lock program, so nobody can withdraw it.

## The inscription format

Exactly 512 bytes: the size of a Zcash memo.

| Offset | Size | Field |
| ---: | ---: | --- |
| 0 | 1 | `0xFF`, "arbitrary data" in a Zcash memo ([ZIP 302](https://zips.z.cash/zip-0302)) |
| 1 | 4 | `ZCAN` |
| 5 | 1 | Format version: `1` |
| 6 | 1 | Solana cluster: `0` = mainnet |
| 7 | 32 | The token's mint address |
| 39 | 24 | Palette: 8 × RGB |
| 63 | 384 | Pixels: 1,024 palette indexes of 3 bits each, row by row, most significant bit first |
| 447 | 33 | Name: a length byte, then UTF-8 padded with zeros |
| 480 | 11 | Ticker: a length byte, then ASCII padded with zeros |
| 491 | 21 | Reserved: zeros |

The code is [`src/lib/launch/format.ts`](../src/lib/launch/format.ts). Decoding refuses anything that encoding can't
produce, so every inscription has exactly one valid form.

On Zcash, the memo sits in a zero-value shielded output to a *registry* address whose viewing key is public, so
anyone can read it. The transaction is paid for by a transparent post-quantum output
([ZIP 273](https://zips.z.cash/zip-0273)), and spending that output takes the Bonsai signature
([ZIP 274](https://zips.z.cash/zip-0274)). The signature covers the whole transaction, memo included.

## Check a launch yourself

- **In the browser:** open `/launch/<mint>` and press "Check". Then compare the fingerprint with the memo in the launch transaction on any Solana explorer.
- **Against Zcash itself,** with your own node:

  ```bash
  ZCASH_RPC_URL=http://127.0.0.1:8232 zcan-inscriber verify <zcash-txid> launch-keys.json
  ```

  This decrypts the memo, checks that Zcan's post-quantum key authorised the transaction and prints the fingerprint.
  `launch-keys.json` holds Zcan's public keys. It will be published in this folder when the feature is switched on.

## Switch it on

**Running your own copy?** First change the treasury in `src/lib/launch/fees.json` and `LAUNCH_SITE` in `src/lib/launch/store.ts`. As published, they're Zcan's.

The site works as a preview until all of this is in place.

1. **Create the Raydium platform config** (once, about 0.003 SOL). This is what sends Zcan's fees to the treasury. Check first; nothing is signed:

   ```bash
   node scripts/launch-platform.mjs --admin <your-wallet-address>
   ```

   Then create it with a Solana CLI key file. Use a key you can keep offline and guard it like the treasury itself: it can't claim fees, but it can change which wallet does.

   ```bash
   node scripts/launch-platform.mjs --keypair ~/zcan-admin.json --send
   ```

2. **Set up the inscriber** with its own ZEC: follow [`deploy/inscriber/README.md`](../deploy/inscriber/README.md). Publish its `public.json` as `docs/launch-keys.json`.
3. **Set the site's environment variables** and redeploy: `NEXT_PUBLIC_LAUNCH_PLATFORM`, `INSCRIBER_TOKEN`, `SOLANA_RPC_URL`, `NEXT_PUBLIC_REOWN_PROJECT_ID` and the Redis store. [`.env.example`](../.env.example) explains each.
4. **Do one small real launch yourself** and check its proof page before telling anyone about it.

To take a coin off the site, add its mint to `LAUNCH_HIDDEN_MINTS`. It stays on Solana and Zcash, where nobody can remove it.

Changing `fees.json` later also needs a matching update to the Raydium config by its admin key; the setup script only creates it.

## Limits and risks

- **Not used with real money yet.** The Solana transactions were simulated against mainnet and accepted. The inscriber was tested against a stand-in node, not a live Zcash node. Neither has had an outside audit.
- **New cryptography.** ZIP 274 is a draft and Bonsai hasn't been independently reviewed. The post-quantum signature protects the Zcash inscription only; Solana's own signatures aren't post-quantum.
- **Public and permanent.** Creators' wallets and trades are visible to everyone, and artwork can't be deleted from either chain.
- **The inscription comes after the launch.** If the inscriber is down or out of ZEC, coins still trade and their pages say "Waiting to be written to Zcash" until it catches up.
- **The metadata link points to zcan.dev.** If the site disappears, wallets lose the picture, but it can still be redrawn from the Zcash memo.
- **One inscription at a time.** Each waits for 6 confirmations, about 8 minutes, before the next is sent.
- **The law.** Running a token launchpad and charging fees on it is regulated in many countries. Get legal advice before switching it on.
