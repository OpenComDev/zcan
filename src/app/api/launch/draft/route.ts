import { LAUNCH_ON } from "@/lib/launch/config";
import { decode, fromHex } from "@/lib/launch/format";
import { launchLimited, launchReady, metadataUri, saveDraft } from "@/lib/launch/store";

/** Keeps an inscription's 512 bytes for a week, so its artwork link works the moment the token exists. */
export async function POST(req: Request) {
  if (!LAUNCH_ON || !launchReady()) return Response.json({ code: "off" }, { status: 503 });
  const body = await req.json().catch(() => null);
  let memo: Uint8Array;
  try {
    memo = fromHex(typeof body?.memo === "string" ? body.memo : "");
    decode(memo);
  } catch {
    return Response.json({ code: "invalid" }, { status: 400 });
  }
  try {
    if (await launchLimited(req)) return Response.json({ code: "limited" }, { status: 429 });
    const hash = await saveDraft(memo);
    return Response.json({ hash, uri: metadataUri(hash) });
  } catch {
    return Response.json({ code: "unavailable" }, { status: 502 });
  }
}
