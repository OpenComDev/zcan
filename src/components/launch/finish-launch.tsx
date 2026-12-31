"use client";

import { ExternalLink, LoaderCircle, TriangleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useLocalePath, useT } from "@/lib/i18n";
import { solanaTxUrl } from "@/lib/launch/config";
import { writePending, type Pending } from "@/lib/launch/pending";

const EVERY_MS = 4_000;
const TRIES = 45; // about three minutes; a Solana transaction that hasn't landed by then has expired

/** Waits for Solana to finalize a launch, has the server check it, then opens its page. */
export function FinishLaunch({ pending }: { pending: Pending }) {
  const t = useT();
  const lp = useLocalePath();
  const router = useRouter();
  const [round, setRound] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const attempt = async (n: number) => {
      try {
        const res = await fetch("/api/launch/confirm", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ hash: pending.hash, signature: pending.signature }),
        });
        const body = await res.json();
        if (stop) return;
        if (res.ok && body.mint) {
          writePending(null);
          router.push(lp(`/launch/${body.mint}`));
          return;
        }
        if (res.status !== 202 && res.status < 500) return setProblem(body.code === "failed" ? "launch.finish.failed" : "launch.finish.refused");
      } catch {
        // Offline or a hiccup: keep trying.
      }
      if (stop) return;
      if (n >= TRIES) return setProblem("launch.finish.slow");
      timer = setTimeout(() => attempt(n + 1), EVERY_MS);
    };
    void attempt(1);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [pending, round, router, lp]);

  return (
    <div className="border border-accent/40 bg-bg-2 p-4" role="status">
      <p className="flex items-start gap-2 text-[14px] text-fg">
        {problem ? <TriangleAlert size={16} className="mt-0.5 shrink-0 text-warn" aria-hidden /> : <LoaderCircle size={16} className="mt-0.5 shrink-0 animate-spin-slow text-accent" aria-hidden />}
        <span className="min-w-0 break-words">{t(problem ?? "launch.finish.waiting", { name: pending.name })}</span>
      </p>
      <a href={solanaTxUrl(pending.signature)} target="_blank" rel="noreferrer" className="mt-3 inline-flex min-h-6 items-center gap-1.5 text-[13px] text-text underline decoration-line underline-offset-4 hover:decoration-accent">
        {t("launch.finish.view")} <ExternalLink size={13} aria-hidden />
      </a>
      {problem && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              setProblem(null);
              setRound(round + 1);
            }}
            className="btn-accent h-10 px-4 text-[12px]"
          >
            {t("launch.finish.again")}
          </button>
          <button type="button" onClick={() => writePending(null)} className="h-10 border border-line px-3 text-[12px] uppercase tracking-wider text-muted transition-colors hover:border-line-strong hover:text-fg">
            {t("launch.finish.dismiss")}
          </button>
        </div>
      )}
    </div>
  );
}
