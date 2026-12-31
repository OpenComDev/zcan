/**
 * The 512 bytes Zcan writes to Zcash for each launch: a 32×32 picture in eight colours, the coin's name and
 * ticker, and its Solana mint address. Nothing else is needed to redraw the picture, so an inscription stands
 * on its own even if Zcan disappears.
 *
 *   offset  size  field
 *        0     1  0xFF: "arbitrary data" in a Zcash memo (ZIP 302)
 *        1     4  "ZCAN"
 *        5     1  format version, 1
 *        6     1  Solana cluster, 0 = mainnet
 *        7    32  the token's mint address
 *       39    24  palette: 8 × RGB
 *       63   384  pixels: 1,024 × 3-bit palette indexes, row by row, most significant bit first
 *      447    33  name: length byte, then UTF-8 padded with zeros
 *      480    11  ticker: length byte, then ASCII padded with zeros
 *      491    21  zeros, reserved
 *
 * The fingerprint (SHA-256 of the 512 bytes) goes into the token's launch transaction on Solana. The memo names
 * the mint and the launch names the memo, so neither can be swapped for another. No secrets and no browser
 * APIs here: the site, the API and the tests all use this file. deploy/inscriber checks the same prefix.
 */

export const SIZE = 32;
export const COLOURS = 8;
export const MEMO_BYTES = 512;
export const NAME_MAX = 32;
export const TICKER_MAX = 10;
export const PREFIX = [0xff, 0x5a, 0x43, 0x41, 0x4e, 1] as const;

const AT = { cluster: 6, mint: 7, palette: 39, pixels: 63, name: 447, ticker: 480, reserved: 491 } as const;

export type Art = {
  /** COLOURS × RGB. */
  palette: Uint8Array;
  /** SIZE × SIZE palette indexes. */
  pixels: Uint8Array;
};
export type Inscription = Art & { name: string; ticker: string; mint: Uint8Array };

export type FormatError = "name" | "ticker" | "art" | "memo";
export class LaunchFormatError extends Error {
  constructor(readonly code: FormatError) {
    super(code);
  }
}

/** Trimmed, with control, bidirectional and zero-width characters refused: they make lookalike names possible. */
export function cleanName(raw: string): string {
  const name = raw.normalize("NFC").trim();
  if (!name || new TextEncoder().encode(name).length > NAME_MAX || /[\p{C}\p{Zl}\p{Zp}]/u.test(name)) throw new LaunchFormatError("name");
  return name;
}

export function cleanTicker(raw: string): string {
  const ticker = raw.trim().replace(/^\$/, "").toUpperCase();
  if (!/^[A-Z0-9]{1,10}$/.test(ticker)) throw new LaunchFormatError("ticker");
  return ticker;
}

export function encode(input: Inscription): Uint8Array {
  const { palette, pixels, mint } = input;
  if (palette.length !== COLOURS * 3 || pixels.length !== SIZE * SIZE || pixels.some((p) => p >= COLOURS) || mint.length !== 32) throw new LaunchFormatError("art");
  const name = new TextEncoder().encode(cleanName(input.name));
  const ticker = new TextEncoder().encode(cleanTicker(input.ticker));

  const memo = new Uint8Array(MEMO_BYTES);
  memo.set(PREFIX, 0);
  memo[AT.cluster] = 0;
  memo.set(mint, AT.mint);
  memo.set(palette, AT.palette);
  pixels.forEach((p, i) => {
    for (let b = 0; b < 3; b++) if (p & (4 >> b)) memo[AT.pixels + ((i * 3 + b) >> 3)] |= 0x80 >> ((i * 3 + b) & 7);
  });
  memo[AT.name] = name.length;
  memo.set(name, AT.name + 1);
  memo[AT.ticker] = ticker.length;
  memo.set(ticker, AT.ticker + 1);
  return memo;
}

/** The inverse of `encode`. Accepts only bytes that `encode` can produce, so each inscription has one form. */
export function decode(memo: Uint8Array): Inscription {
  if (memo.length !== MEMO_BYTES || PREFIX.some((b, i) => memo[i] !== b)) throw new LaunchFormatError("memo");
  const pixels = new Uint8Array(SIZE * SIZE);
  for (let i = 0; i < pixels.length * 3; i++) if (memo[AT.pixels + (i >> 3)] & (0x80 >> (i & 7))) pixels[(i / 3) | 0] |= 4 >> (i % 3);
  const text = (at: number, max: number) => {
    if (memo[at] > max) throw new LaunchFormatError("memo");
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(memo.subarray(at + 1, at + 1 + memo[at]));
    } catch {
      throw new LaunchFormatError("memo");
    }
  };
  const out: Inscription = {
    palette: memo.slice(AT.palette, AT.pixels),
    pixels,
    mint: memo.slice(AT.mint, AT.palette),
    name: text(AT.name, NAME_MAX),
    ticker: text(AT.ticker, TICKER_MAX),
  };
  const again = encode(out);
  if (memo.some((b, i) => b !== again[i])) throw new LaunchFormatError("memo");
  return out;
}

export const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export function fromHex(hex: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})*$/.test(hex)) throw new LaunchFormatError("memo");
  return Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));
}

/** The fingerprint: SHA-256 of the memo, in hex. Works in browsers and in Node. */
export async function fingerprint(memo: Uint8Array): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(memo))));
}

/** What the creator signs next to the launch, as a Solana memo. */
export const launchNote = (hash: string) => `zcan-launch:1:${hash}`;
export const parseLaunchNote = (note: string) => note.match(/^zcan-launch:1:([0-9a-f]{64})$/)?.[1] ?? null;
