import { PublicKey } from "@solana/web3.js";
import { checkLaunch } from "@/lib/launch/check";
import { LAUNCH_ON, LAUNCH_PLATFORM } from "@/lib/launch/config";
import { HASH, SIGNATURE, confirmLaunch, fetchTransaction, launchLimited, launchReady, metadataUri, readMemo } from "@/lib/launch/store";

/**
 * Called after the wallet sends a launch. Reads the transaction from Solana, and queues the inscription only if
 * it's finalized, on Zcan's platform, paid for, and carries this exact inscription's fingerprint. 202 = not
 * finalized yet, ask again.
 */
export async function POST(req: Request) {
  if (!LAUNCH_ON || !launchReady()) return Response.json({ code: "off" }, { status: 503 });
  const body = await req.json().catch(() => null);
  const { hash, signature } = body ?? {};
  if (typeof hash !== "string" || !HASH.test(hash) || typeof signature !== "string" || !SIGNATURE.test(signature)) return Response.json({ code: "invalid" }, { status: 400 });
  try {
    const found = await readMemo(hash);
    if (!found) return Response.json({ code: "unknown" }, { status: 404 });
    const tx = await fetchTransaction(signature);
    if (!tx) return Response.json({ code: "pending" }, { status: 202 });
    const result = checkLaunch(tx, found.inscription, hash, metadataUri(hash), LAUNCH_PLATFORM);
    if (!result.ok) {
      if (await launchLimited(req)) return Response.json({ code: "limited" }, { status: 429 });
      return Response.json({ code: result.problem }, { status: 422 });
    }
    const mint = new PublicKey(found.inscription.mint).toBase58();
    const { name, ticker } = found.inscription;
    await confirmLaunch({ hash, mint, name, ticker, creator: result.creator, signature, at: new Date().toISOString() }, found.memo);
    return Response.json({ mint });
  } catch {
    return Response.json({ code: "unavailable" }, { status: 502 });
  }
}
