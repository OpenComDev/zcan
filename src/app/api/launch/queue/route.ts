import { HASH, finishJob, isInscriber, nextJobs } from "@/lib/launch/store";

/** The inscriber service's work list (deploy/inscriber). Hidden from everyone without its token. */
const hidden = () => new Response("Not found", { status: 404 });
const headers = { "cache-control": "no-store" };

export async function GET(req: Request) {
  if (!isInscriber(req)) return hidden();
  try {
    return Response.json({ jobs: await nextJobs() }, { headers });
  } catch {
    return Response.json({ code: "unavailable" }, { status: 502, headers });
  }
}

export async function POST(req: Request) {
  if (!isInscriber(req)) return hidden();
  const body = await req.json().catch(() => null);
  const { commitment, txid } = body ?? {};
  if (typeof commitment !== "string" || !HASH.test(commitment) || typeof txid !== "string" || !HASH.test(txid)) return Response.json({ code: "invalid" }, { status: 400 });
  try {
    return (await finishJob(commitment, txid)) ? Response.json({ ok: true }, { headers }) : Response.json({ code: "unknown" }, { status: 404 });
  } catch {
    return Response.json({ code: "unavailable" }, { status: 502, headers });
  }
}
