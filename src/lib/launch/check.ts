/**
 * Decides whether a Solana transaction is a genuine, paid Zcan launch of one particular inscription. The
 * browser's word is never taken for it: the server reads the transaction from Solana and runs this. Pure.
 */
import { PublicKey, SystemProgram, type Transaction } from "@solana/web3.js";
import { INSCRIPTION_FEE_LAMPORTS, TREASURY } from "./config";
import { launchNote, type Inscription } from "./format";
import { INIT_ACCOUNTS, LAUNCHLAB, MEMO_PROGRAM, WSOL, initializeData } from "./solana";

export type ChainInstruction = { programId: string; accounts: string[]; data: Uint8Array };
export type ChainTransaction = { failed: boolean; signers: string[]; instructions: ChainInstruction[] };

export type LaunchProblem = "failed" | "notLaunch" | "wrongPlatform" | "mismatch" | "unpaid" | "unlinked";

/** The same shape from a transaction in the browser, to check what the wallet signed before sending it. */
export const fromTransaction = (tx: Transaction): ChainTransaction => ({
  failed: false,
  signers: tx.signatures.map((s) => s.publicKey.toBase58()),
  instructions: tx.instructions.map((ix) => ({ programId: ix.programId.toBase58(), accounts: ix.keys.map((k) => k.pubkey.toBase58()), data: Uint8Array.from(ix.data) })),
});

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Reads a System Program transfer (instruction 2) as [from, to, lamports]. */
function transfer(ix: ChainInstruction): [string, string, bigint] | null {
  if (ix.programId !== SystemProgram.programId.toBase58() || ix.data.length !== 12) return null;
  const view = new DataView(ix.data.buffer, ix.data.byteOffset, 12);
  return view.getUint32(0, true) === 2 ? [ix.accounts[0], ix.accounts[1], view.getBigUint64(4, true)] : null;
}

export function checkLaunch(tx: ChainTransaction, inscription: Inscription, hash: string, uri: string, platform: string): { ok: true; creator: string } | { ok: false; problem: LaunchProblem } {
  const no = (problem: LaunchProblem) => ({ ok: false, problem }) as const;
  if (tx.failed) return no("failed");
  const mint = new PublicKey(inscription.mint).toBase58();
  const launch = tx.instructions.find((ix) => ix.programId === LAUNCHLAB.toBase58() && ix.accounts[INIT_ACCOUNTS.mint] === mint);
  if (!launch) return no("notLaunch");
  if (launch.accounts[INIT_ACCOUNTS.platform] !== platform || launch.accounts[INIT_ACCOUNTS.quote] !== WSOL.toBase58()) return no("wrongPlatform");
  // Same name, ticker, artwork link, supply and curve as Zcan builds: a hand-made variant isn't inscribed.
  if (!same(launch.data, initializeData({ name: inscription.name, ticker: inscription.ticker, uri }))) return no("mismatch");

  const creator = launch.accounts[INIT_ACCOUNTS.creator];
  if (!tx.signers.includes(creator)) return no("unlinked");
  const note = new TextEncoder().encode(launchNote(hash));
  if (!tx.instructions.some((ix) => ix.programId === MEMO_PROGRAM.toBase58() && ix.accounts.includes(creator) && same(ix.data, note))) return no("unlinked");

  const paid = tx.instructions.reduce((sum, ix) => {
    const t = transfer(ix);
    return t && t[0] === creator && t[1] === TREASURY ? sum + t[2] : sum;
  }, BigInt(0));
  if (paid < BigInt(INSCRIPTION_FEE_LAMPORTS)) return no("unpaid");
  return { ok: true, creator };
}
