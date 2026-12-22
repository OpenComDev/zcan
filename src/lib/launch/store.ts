import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { kv, kvConfigured, type KvCommand } from "@/lib/kv";
import { decode, fromHex, toHex, type Inscription } from "./format";
import type { ChainTransaction } from "./check";

/**
 * Launches, kept in the site's Redis store. Everything here is public on Solana or Zcash anyway, except drafts
 * that were never launched, which expire.
 *
 *   zcan:launch:draft:<hash>   the 512-byte memo (hex), for DRAFT_DAYS
 *   zcan:launch:memo:<hash>    the same, kept once the launch is confirmed on Solana
 *   zcan:launch:mint:<mint>    the launch record (JSON)
 *   zcan:launch:recent         mints by launch time
 *   zcan:launch:queue          hashes that still need a Zcash inscription, oldest first
 */
const K = "zcan:launch";
const DRAFT_DAYS = 7;
export const HASH = /^[0-9a-f]{64}$/;
export const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;

export type Launch = { hash: string; mint: string; name: string; ticker: string; creator: string; signature: string; at: string; zcashTx?: string };

/** The site's origin for metadata links stored on Solana forever, so never taken from a request. */
export const LAUNCH_SITE = "https://www.zcan.dev";
export const metadataUri = (hash: string) => `${LAUNCH_SITE}/api/launch/${hash}`;

/** Mints taken off the site, comma-separated: scams, stolen art, abuse. They stay on Solana and Zcash. */
const HIDDEN = new Set((process.env.LAUNCH_HIDDEN_MINTS ?? "").split(",").map((s) => s.trim()).filter(Boolean));

const TOKEN = process.env.INSCRIBER_TOKEN?.trim() ?? "";
export const launchReady = () => kvConfigured() && TOKEN.length >= 24;

export function isInscriber(req: Request): boolean {
  if (TOKEN.length < 24) return false;
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(req.headers.get("authorization") ?? ""), digest(`Bearer ${TOKEN}`));
}

export const hashOf = (memo: Uint8Array) => createHash("sha256").update(memo).digest("hex");

export async function saveDraft(memo: Uint8Array): Promise<string> {
  const hash = hashOf(memo);
  await kv([["SET", `${K}:draft:${hash}`, toHex(memo), "EX", DRAFT_DAYS * 86_400]]);
  return hash;
}

export async function readMemo(hash: string): Promise<{ memo: Uint8Array; inscription: Inscription } | null> {
  if (!HASH.test(hash) || !kvConfigured()) return null;
  const [kept, draft] = await kv<string | null>([["GET", `${K}:memo:${hash}`], ["GET", `${K}:draft:${hash}`]]);
  const hex = kept ?? draft;
  if (!hex) return null;
  const memo = fromHex(hex);
  return { memo, inscription: decode(memo) };
}

/** Records a launch and queues its inscription. Safe to repeat: the first record of a mint wins. */
export async function confirmLaunch(launch: Launch, memo: Uint8Array): Promise<void> {
  const [created] = await kv<string | null>([["SET", `${K}:mint:${launch.mint}`, JSON.stringify(launch), "NX"]]);
  const score = Date.parse(launch.at);
  const commands: KvCommand[] = [
    ["SET", `${K}:memo:${launch.hash}`, toHex(memo)],
    ["ZADD", `${K}:recent`, "NX", score, launch.mint],
  ];
  // If an earlier try stopped halfway, the record exists without an inscription: queue it again.
  if (created || !(await readLaunch(launch.mint, true))?.zcashTx) commands.push(["ZADD", `${K}:queue`, "NX", score, `${launch.hash}:${launch.mint}`]);
  await kv(commands);
}

export async function readLaunch(mint: string, evenHidden = false): Promise<Launch | null> {
  if (!MINT.test(mint) || !kvConfigured() || (!evenHidden && HIDDEN.has(mint))) return null;
  const [json] = await kv<string | null>([["GET", `${K}:mint:${mint}`]]);
  return json ? (JSON.parse(json) as Launch) : null;
}

export async function recentLaunches(limit = 24): Promise<Launch[]> {
  if (!kvConfigured()) return [];
  const [mints] = await kv<string[]>([["ZRANGE", `${K}:recent`, 0, limit + HIDDEN.size - 1, "REV"]]);
  const shown = (mints ?? []).filter((m) => !HIDDEN.has(m)).slice(0, limit);
  if (!shown.length) return [];
  const [rows] = await kv<(string | null)[]>([["MGET", ...shown.map((m) => `${K}:mint:${m}`)]]);
  return rows.flatMap((r) => (r ? [JSON.parse(r) as Launch] : []));
}

export async function nextJobs(): Promise<{ commitment: string; memo: string }[]> {
  const [entries] = await kv<string[]>([["ZRANGE", `${K}:queue`, 0, 0]]);
  const hash = entries?.[0]?.split(":")[0];
  if (!hash) return [];
  const [memo] = await kv<string | null>([["GET", `${K}:memo:${hash}`]]);
  return memo ? [{ commitment: hash, memo }] : [];
}

/** Stores the Zcash transaction of an inscription. Returns false if there's no such launch. */
export async function finishJob(hash: string, txid: string): Promise<boolean> {
  const found = await readMemo(hash);
  if (!found) return false;
  const { PublicKey } = await import("@solana/web3.js");
  const mint = new PublicKey(found.inscription.mint).toBase58();
  const launch = await readLaunch(mint, true);
  if (!launch) return false;
  await kv([
    ["SET", `${K}:mint:${mint}`, JSON.stringify({ ...launch, zcashTx: launch.zcashTx ?? txid })],
    ["ZREM", `${K}:queue`, `${hash}:${mint}`],
  ]);
  return true;
}

const LIMIT_PER_HOUR = 20;

/** Per-visitor hourly limit on drafts and confirmations. IPs are kept only as salted hashes, for an hour. */
export async function launchLimited(req: Request): Promise<boolean> {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "local";
  const key = `${K}:limit:${createHash("sha256").update(`${TOKEN}:${ip}`).digest("hex").slice(0, 32)}`;
  const [, count] = await kv<number>([["SET", key, 0, "EX", 3600, "NX"], ["INCR", key]]);
  return count > LIMIT_PER_HOUR;
}

/** Reads a finished transaction from Solana, or null while it isn't confirmed yet. */
export async function fetchTransaction(signature: string): Promise<ChainTransaction | null> {
  const res = await fetch(process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTransaction", params: [signature, { encoding: "json", commitment: "finalized", maxSupportedTransactionVersion: 0 }] }),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Solana RPC error ${res.status}`);
  const { result, error } = await res.json();
  if (error) throw new Error(`Solana RPC error: ${error.message}`);
  return result ? readTransaction(result) : null;
}

type RpcTransaction = {
  meta: { err: unknown; loadedAddresses?: { writable: string[]; readonly: string[] } } | null;
  transaction: { message: { accountKeys: string[]; header: { numRequiredSignatures: number }; instructions: { programIdIndex: number; accounts: number[]; data: string }[] } };
};

export async function readTransaction({ meta, transaction: { message } }: RpcTransaction): Promise<ChainTransaction> {
  const { default: bs58 } = await import("bs58");
  const keys = [...message.accountKeys, ...(meta?.loadedAddresses?.writable ?? []), ...(meta?.loadedAddresses?.readonly ?? [])];
  return {
    failed: !meta || meta.err != null,
    signers: message.accountKeys.slice(0, message.header.numRequiredSignatures),
    instructions: message.instructions.map((ix) => ({ programId: keys[ix.programIdIndex], accounts: ix.accounts.map((a) => keys[a]), data: bs58.decode(ix.data) })),
  };
}
