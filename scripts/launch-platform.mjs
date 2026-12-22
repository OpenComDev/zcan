/**
 * One-time setup for Zcan Launch: creates Zcan's platform config on Raydium LaunchLab, which is what sends
 * Zcan's share of trading fees to the treasury. Fees and the treasury address come from src/lib/launch/fees.json.
 *
 *   node scripts/launch-platform.mjs --admin <address>            check only: simulates, signs nothing
 *   node scripts/launch-platform.mjs --keypair ~/admin.json       same check, using a Solana CLI key file
 *   node scripts/launch-platform.mjs --keypair ~/admin.json --send   really creates it (costs a little SOL)
 *
 * Keep the admin key offline and guard it like the treasury itself: it can't claim fees, but it can change which
 * wallet does. Set SOLANA_RPC_URL to use your own node.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import web3 from "@solana/web3.js";

const { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, VersionedTransaction, sendAndConfirmTransaction } = web3;
const { values: args } = parseArgs({ options: { admin: { type: "string" }, keypair: { type: "string" }, send: { type: "boolean", default: false } } });
if (!args.admin && !args.keypair) {
  console.error("Pass --admin <address> to check, or --keypair <file> [--send] to create. See the comment at the top of this script.");
  process.exit(1);
}

const fees = JSON.parse(readFileSync(new URL("../src/lib/launch/fees.json", import.meta.url), "utf8"));
const LAUNCHLAB = new PublicKey("LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj");
/** Raydium's standard 0.25% pool, where tokens go when they graduate. */
const POOL_CONFIG = new PublicKey("D4FPEruKEHrG5TenZ2mpDGEfu1iUvTiqBxvpU8HLBvC2");
const CREATE_PLATFORM = [176, 90, 196, 175, 253, 113, 220, 20];

const signer = args.keypair ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(args.keypair, "utf8")))) : null;
const admin = signer?.publicKey ?? new PublicKey(args.admin);
const treasury = new PublicKey(fees.treasury);
const [platform] = PublicKey.findProgramAddressSync([Buffer.from("platform_config"), admin.toBuffer()], LAUNCHLAB);

const ppm = (bps) => BigInt(bps) * 100n; // Raydium counts in millionths
const u64 = (v) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v);
  return b;
};
const str = (s) => {
  const len = Buffer.alloc(4);
  len.writeUInt32LE(Buffer.byteLength(s));
  return Buffer.concat([len, Buffer.from(s)]);
};
const burned = 10_000 - fees.zcanLockedLiquidityBps;
if (burned < 0) throw new Error("zcanLockedLiquidityBps can't be more than 10000 (100%).");

const key = (pubkey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
const instruction = new TransactionInstruction({
  programId: LAUNCHLAB,
  keys: [key(admin, true, true), key(treasury), key(treasury), key(platform, true), key(POOL_CONFIG), key(SystemProgram.programId), key(treasury), key(treasury)],
  data: Buffer.concat([
    Buffer.from(CREATE_PLATFORM),
    u64(ppm(fees.zcanLockedLiquidityBps)),
    u64(0n), // Raydium pays creators through the pool's own creator fee instead
    u64(ppm(burned)),
    u64(ppm(fees.zcanTradeFeeBps)),
    str("Zcan"),
    str("https://www.zcan.dev/launch"),
    str("https://www.zcan.dev/icon.png"),
    u64(ppm(fees.creatorTradeFeeBps)),
    u64(0n), // no token allocation for the platform
  ]),
});

const connection = new Connection(process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com", "confirmed");
console.log(`Admin            ${admin.toBase58()}
Platform config  ${platform.toBase58()}
Treasury         ${treasury.toBase58()}
Zcan's fee       ${fees.zcanTradeFeeBps / 100}% of each trade
Creator's fee    ${fees.creatorTradeFeeBps / 100}% of each trade
Liquidity        locked forever: ${fees.zcanLockedLiquidityBps / 100}% earns pool fees for Zcan, ${burned / 100}% burned
`);

if (await connection.getAccountInfo(platform)) {
  console.log(`This config already exists. Set NEXT_PUBLIC_LAUNCH_PLATFORM=${platform.toBase58()}`);
  process.exit(0);
}
const { blockhash } = await connection.getLatestBlockhash();
const tx = new Transaction({ feePayer: admin, recentBlockhash: blockhash }).add(instruction);
const check = await connection.simulateTransaction(new VersionedTransaction(tx.compileMessage()), { sigVerify: false });
if (check.value.err) {
  console.error("Solana would refuse this:", JSON.stringify(check.value.err), "\n" + (check.value.logs ?? []).join("\n"));
  process.exit(1);
}
console.log(`Checked: Solana accepts it. Cost: about ${(await connection.getMinimumBalanceForRentExemption(944)) / 1e9} SOL.`);
if (!signer || !args.send) {
  console.log("Nothing was signed or sent. Run again with --keypair <file> --send to create it.");
  process.exit(0);
}
const signature = await sendAndConfirmTransaction(connection, tx, [signer]);
console.log(`Created: https://solscan.io/tx/${signature}\nSet NEXT_PUBLIC_LAUNCH_PLATFORM=${platform.toBase58()} and redeploy.`);
