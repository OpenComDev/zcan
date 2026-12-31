/**
 * The Solana side of a launch: one transaction that creates the token on Raydium LaunchLab's bonding curve,
 * pays the inscription fee to the treasury, and records the inscription's fingerprint.
 *
 * Raydium runs the curve, trading and the move to a liquidity pool. Zcan has no program of its own and never
 * holds anyone's tokens or SOL.
 */
import { ComputeBudgetProgram, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { INSCRIPTION_FEE_LAMPORTS, TREASURY } from "./config";
import { launchNote } from "./format";

export const LAUNCHLAB = new PublicKey("LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj");
export const MEMO_PROGRAM = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const METADATA_PROGRAM = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const RENT = new PublicKey("SysvarRent111111111111111111111111111111111");
export const WSOL = new PublicKey("So11111111111111111111111111111111111111112");

/** Every Zcan token starts the same way: Raydium's standard curve, with nothing held back for anyone. */
export const DECIMALS = 6;
export const SUPPLY = BigInt(1_000_000_000) * BigInt(10 ** DECIMALS);
export const SOLD_ON_CURVE = BigInt(793_100_000) * BigInt(10 ** DECIMALS);
export const GRADUATION_LAMPORTS = BigInt(85_000_000_000);
const ZERO = BigInt(0);

/** Anchor discriminator of LaunchLab's `initialize_v2`. */
export const INITIALIZE_V2 = Uint8Array.from([67, 153, 175, 39, 218, 16, 38, 32]);

const text = (s: string) => new TextEncoder().encode(s);
const pda = (program: PublicKey, ...seeds: Uint8Array[]) => PublicKey.findProgramAddressSync(seeds, program)[0];

export const launchConfig = () => pda(LAUNCHLAB, text("global_config"), WSOL.toBytes(), Uint8Array.of(0), Uint8Array.of(0, 0));
export const poolOf = (mint: PublicKey) => pda(LAUNCHLAB, text("pool"), mint.toBytes(), WSOL.toBytes());

const u64 = (v: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v, true);
  return b;
};
const str = (s: string) => {
  const bytes = text(s);
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, bytes.length, true);
  return Uint8Array.of(...len, ...bytes);
};

export type LaunchParams = { creator: PublicKey; mint: PublicKey; platform: PublicKey; name: string; ticker: string; uri: string };

export function initializeData({ name, ticker, uri }: Pick<LaunchParams, "name" | "ticker" | "uri">): Uint8Array {
  return Uint8Array.of(
    ...INITIALIZE_V2,
    DECIMALS,
    ...str(name),
    ...str(ticker),
    ...str(uri),
    0, // constant-product curve
    ...u64(SUPPLY),
    ...u64(SOLD_ON_CURVE),
    ...u64(GRADUATION_LAMPORTS),
    1, // graduates to a Raydium CPMM pool
    ...u64(ZERO), // no locked allocation: no team or insider tokens
    ...u64(ZERO),
    ...u64(ZERO),
    0, // creator fees after graduation are paid in SOL
  );
}

/** Positions in `initialize_v2` that the server checks (check.ts). */
export const INIT_ACCOUNTS = { creator: 1, platform: 3, mint: 6, quote: 7 } as const;

export function initializeInstruction(p: LaunchParams): TransactionInstruction {
  const pool = poolOf(p.mint);
  const vault = (mint: PublicKey) => pda(LAUNCHLAB, text("pool_vault"), pool.toBytes(), mint.toBytes());
  const key = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
  return new TransactionInstruction({
    programId: LAUNCHLAB,
    keys: [
      key(p.creator, true, true),
      key(p.creator),
      key(launchConfig()),
      key(p.platform),
      key(pda(LAUNCHLAB, text("vault_auth_seed"))),
      key(pool, true),
      key(p.mint, true, true),
      key(WSOL),
      key(vault(p.mint), true),
      key(vault(WSOL), true),
      key(pda(METADATA_PROGRAM, text("metadata"), METADATA_PROGRAM.toBytes(), p.mint.toBytes()), true),
      key(TOKEN_PROGRAM),
      key(TOKEN_PROGRAM),
      key(METADATA_PROGRAM),
      key(SystemProgram.programId),
      key(RENT),
      key(pda(LAUNCHLAB, text("__event_authority"))),
      key(LAUNCHLAB),
    ],
    data: Buffer.from(initializeData(p)),
  });
}

/** Unsigned: needs the creator's wallet and the mint's own key. */
export function launchTransaction(p: LaunchParams & { hash: string; blockhash: string; priorityMicroLamports?: number }): Transaction {
  const tx = new Transaction({ feePayer: p.creator, recentBlockhash: p.blockhash });
  return tx.add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 250_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: p.priorityMicroLamports ?? 100_000 }),
    initializeInstruction(p),
    SystemProgram.transfer({ fromPubkey: p.creator, toPubkey: new PublicKey(TREASURY), lamports: INSCRIPTION_FEE_LAMPORTS }),
    new TransactionInstruction({ programId: MEMO_PROGRAM, keys: [{ pubkey: p.creator, isSigner: true, isWritable: false }], data: Buffer.from(launchNote(p.hash)) }),
  );
}
