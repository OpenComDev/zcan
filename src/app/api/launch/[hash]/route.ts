import { PublicKey } from "@solana/web3.js";
import { toHex } from "@/lib/launch/format";
import { LAUNCH_SITE, metadataUri, readMemo } from "@/lib/launch/store";

/** Token metadata (the Metaplex format wallets and exchanges read), built from the inscription itself. */
export async function GET(_: Request, { params }: { params: Promise<{ hash: string }> }) {
  const { hash } = await params;
  const found = await readMemo(hash).catch(() => null);
  if (!found) return Response.json({ code: "unknown" }, { status: 404 });
  const { name, ticker, mint } = found.inscription;
  const address = new PublicKey(mint).toBase58();
  return Response.json(
    {
      name,
      symbol: ticker,
      description: "Launched with Zcan. The artwork is inscribed on Zcash and signed with a post-quantum key.",
      image: `${metadataUri(hash)}/image`,
      external_url: `${LAUNCH_SITE}/launch/${address}`,
      zcash: { fingerprint: hash, memo: toHex(found.memo) },
    },
    // The hash names the content, so it can never change.
    { headers: { "cache-control": "public, max-age=31536000, immutable", "access-control-allow-origin": "*" } },
  );
}
