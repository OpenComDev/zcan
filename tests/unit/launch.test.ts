import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import { reduceColours, toRgba } from "@/lib/launch/art";
import { checkLaunch, type ChainTransaction } from "@/lib/launch/check";
import { INSCRIPTION_FEE_LAMPORTS, TREASURY } from "@/lib/launch/config";
import { MEMO_BYTES, SIZE, cleanName, cleanTicker, decode, encode, fingerprint, fromHex, launchNote, parseLaunchNote, toHex, type Inscription } from "@/lib/launch/format";
import { launchTransaction } from "@/lib/launch/solana";

vi.mock("server-only", () => ({}));
const { artPng } = await import("@/lib/launch/png");
const { hashOf, metadataUri, readTransaction } = await import("@/lib/launch/store");

const mint = Keypair.fromSeed(new Uint8Array(32).fill(7)).publicKey;
const creator = Keypair.fromSeed(new Uint8Array(32).fill(8)).publicKey;
const platform = Keypair.fromSeed(new Uint8Array(32).fill(9)).publicKey;
const sample: Inscription = {
  name: "Zcash Caf\u00e9",
  ticker: "ZCAFE",
  mint: mint.toBytes(),
  palette: Uint8Array.from({ length: 24 }, (_, i) => i * 10),
  pixels: Uint8Array.from({ length: SIZE * SIZE }, (_, i) => (i * 5) % 8),
};

describe("inscription format", () => {
  it("round-trips in exactly 512 bytes with the prefix the inscriber checks", () => {
    const memo = encode(sample);
    expect(memo.length).toBe(MEMO_BYTES);
    expect(toHex(memo.subarray(0, 6))).toBe("ff5a43414e01");
    expect(decode(memo)).toEqual(sample);
    expect(fromHex(toHex(memo))).toEqual(memo);
  });

  it("has one valid form: any changed padding, version or pixel count is refused or changes the hash", async () => {
    const memo = encode(sample);
    for (const at of [0, 5, 6, 470, 489, 511]) {
      const bad = memo.slice();
      bad[at] ^= 1;
      expect(() => decode(bad), `byte ${at}`).toThrow();
    }
    expect(() => decode(memo.subarray(1))).toThrow();
    const hash = await fingerprint(memo);
    expect(hash).toBe(createHash("sha256").update(memo).digest("hex"));
    expect(hash).toBe(hashOf(memo));
    expect(parseLaunchNote(launchNote(hash))).toBe(hash);
    expect(parseLaunchNote(`${launchNote(hash)}0`)).toBeNull();
  });

  it("refuses names that can hide or reorder text", () => {
    expect(cleanName("  Zcan  ")).toBe("Zcan");
    for (const bad of ["", " ", "a".repeat(33), "\u{1F6E1}".repeat(9), "Z\u200bcan", "abc\u202egnp", "a\nb"]) expect(() => cleanName(bad)).toThrow();
    expect(cleanTicker(" $zcan ")).toBe("ZCAN");
    for (const bad of ["", "TOO-LONG", "ABCDEFGHIJK", "\u0405OL"]) expect(() => cleanTicker(bad)).toThrow();
  });
});

describe("artwork", () => {
  it("keeps eight or fewer colours exactly", () => {
    const rgba = toRgba(sample);
    expect(toRgba(reduceColours(rgba))).toEqual(rgba);
  });

  it("handles one flat colour and full transparency", () => {
    expect(toRgba(reduceColours(new Uint8ClampedArray(SIZE * SIZE * 4).fill(255))).every((v) => v === 255)).toBe(true);
    expect([...toRgba(reduceColours(new Uint8ClampedArray(SIZE * SIZE * 4))).slice(0, 4)]).toEqual([0, 0, 0, 255]);
  });

  it("draws a PNG that matches the inscription", () => {
    const png = artPng(sample, 2);
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(png.readUInt32BE(16)).toBe(SIZE * 2);
    const at = png.indexOf("IDAT");
    const rows = inflateSync(png.subarray(at + 4, at + 4 + png.readUInt32BE(at - 4)));
    expect(rows.length).toBe((SIZE * 2 + 1) * SIZE * 2);
    expect(rows[1 + 2 * 3]).toBe(sample.pixels[3]);
  });
});

describe("launch check", () => {
  const hash = hashOf(encode(sample));
  const uri = metadataUri(hash);

  /** What the server sees after the browser's own transaction lands on Solana. */
  async function onChain(change: Partial<Parameters<typeof launchTransaction>[0]> = {}): Promise<ChainTransaction> {
    const tx = launchTransaction({ creator, mint, platform, name: sample.name, ticker: sample.ticker, uri, hash, blockhash: PublicKey.default.toBase58(), ...change });
    const m = tx.compileMessage();
    return readTransaction({ meta: { err: null }, transaction: { message: { accountKeys: m.accountKeys.map(String), header: m.header, instructions: m.instructions } } });
  }
  const check = (tx: ChainTransaction) => checkLaunch(tx, sample, hash, uri, platform.toBase58());

  it("accepts the transaction the site builds", async () => {
    expect(check(await onChain())).toEqual({ ok: true, creator: creator.toBase58() });
  });

  it("pays the treasury", async () => {
    const pay = (await onChain()).instructions.find((ix) => ix.programId === SystemProgram.programId.toBase58());
    expect(TREASURY).toBe("557WgW4e2CNXY1We5YKKVgytXD7eE9PUY598xqHMQZeY");
    expect(pay?.accounts).toEqual([creator.toBase58(), TREASURY]);
    expect(Buffer.from(pay!.data).readBigUInt64LE(4)).toBe(BigInt(INSCRIPTION_FEE_LAMPORTS));
  });

  it("refuses anything else", async () => {
    const good = await onChain();
    const problem = (tx: ChainTransaction) => {
      const r = check(tx);
      return r.ok ? null : r.problem;
    };
    const without = (program: string) => ({ ...good, instructions: good.instructions.filter((ix) => ix.programId !== program) });
    expect(problem({ ...good, failed: true })).toBe("failed");
    expect(problem(await onChain({ mint: creator, creator: mint }))).toBe("notLaunch");
    expect(problem(await onChain({ platform: creator }))).toBe("wrongPlatform");
    expect(problem(await onChain({ name: "Other" }))).toBe("mismatch");
    expect(problem(await onChain({ uri: "https://example.com" }))).toBe("mismatch");
    expect(problem(await onChain({ hash: "0".repeat(64) }))).toBe("unlinked");
    expect(problem({ ...good, signers: [mint.toBase58()] })).toBe("unlinked");
    expect(problem(without(SystemProgram.programId.toBase58()))).toBe("unpaid");
  });
});
