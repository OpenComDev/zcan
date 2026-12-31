import { artPng } from "@/lib/launch/png";
import { readMemo } from "@/lib/launch/store";

export async function GET(_: Request, { params }: { params: Promise<{ hash: string }> }) {
  const found = await readMemo((await params).hash).catch(() => null);
  if (!found) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(artPng(found.inscription)), {
    headers: { "content-type": "image/png", "cache-control": "public, max-age=31536000, immutable", "access-control-allow-origin": "*" },
  });
}
