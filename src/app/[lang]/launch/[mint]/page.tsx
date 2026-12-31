import { ArrowUpRight } from "lucide-react";
import { notFound } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { Panel } from "@/components/hud/panel";
import { CheckInscription } from "@/components/launch/check-inscription";
import { T } from "@/lib/i18n";
import { raydiumUrl, solanaTxUrl, zcashTxUrl } from "@/lib/launch/config";
import { toHex } from "@/lib/launch/format";
import { readLaunch, readMemo } from "@/lib/launch/store";
import { privatePageMeta } from "@/lib/page-meta";

type Props = { params: Promise<{ lang: string; mint: string }> };

/** Not indexed: names and artwork here are made by users. */
export function generateMetadata({ params }: Props) {
  return privatePageMeta(params, "launchProof");
}

function Out({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-start gap-1 text-fg underline decoration-line underline-offset-4 hover:decoration-accent">
      <span className="min-w-0 break-all">{children}</span>
      <ArrowUpRight size={13} className="mt-1 shrink-0" aria-hidden />
    </a>
  );
}

async function Proof({ params }: Props) {
  const { mint } = await params;
  const launch = await readLaunch(mint);
  const found = launch && (await readMemo(launch.hash));
  if (!launch || !found) notFound();

  const rows: [string, ReactNode][] = [
    ["launch.proof.mint", <Out key="m" href={`https://solscan.io/token/${mint}`}>{mint}</Out>],
    ["launch.proof.creator", <Out key="c" href={`https://solscan.io/account/${launch.creator}`}>{launch.creator}</Out>],
    ["launch.proof.solana", <Out key="s" href={solanaTxUrl(launch.signature)}>{launch.signature}</Out>],
    ["launch.proof.hash", <span key="h" className="break-all">{launch.hash}</span>],
    [
      "launch.proof.zcash",
      launch.zcashTx ? (
        <Out key="z" href={zcashTxUrl(launch.zcashTx)}>{launch.zcashTx}</Out>
      ) : (
        <span key="z" className="font-sans text-warn">
          <T k="launch.proof.waiting" />
        </span>
      ),
    ],
  ];

  return (
    <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <Panel title={<T k="launch.proof.title" />} marks bodyClassName="p-5 sm:p-7">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
          {/* eslint-disable-next-line @next/next/no-img-element -- tiny pixel art, already the right size */}
          <img src={`/api/launch/${launch.hash}/image`} alt="" width={512} height={512} className="size-32 shrink-0 border border-line [image-rendering:pixelated]" />
          <div className="min-w-0">
            <h1 className="display break-words text-[28px] text-fg sm:text-[38px]" translate="no">
              {launch.name}
            </h1>
            <p className="mt-1 font-mono text-[14px] text-muted" translate="no">
              ${launch.ticker}
            </p>
            <a href={raydiumUrl(mint)} target="_blank" rel="noreferrer" className="btn-accent mt-4 inline-flex h-10 items-center gap-2 px-4 text-[12px]">
              <T k="launch.proof.trade" /> <ArrowUpRight size={14} aria-hidden />
            </a>
          </div>
        </div>
        <dl className="mt-6 divide-y divide-line border-t border-line text-[13px]">
          {rows.map(([k, v]) => (
            <div key={k} className="grid gap-1 py-3">
              <dt className="micro">
                <T k={k} />
              </dt>
              <dd className="min-w-0 font-mono text-text" translate={k === "launch.proof.zcash" ? undefined : "no"}>
                {v}
              </dd>
            </div>
          ))}
        </dl>
        <p className="mt-4 text-[13px] leading-relaxed text-muted">
          <T k="launch.proof.risk" />
        </p>
      </Panel>
      <Panel title={<T k="launch.check.title" />} bodyClassName="p-5 sm:p-6">
        <p className="mb-5 text-[13px] leading-relaxed text-muted">
          <T k="launch.check.body" />
        </p>
        <CheckInscription memo={toHex(found.memo)} hash={launch.hash} mint={mint} />
      </Panel>
    </div>
  );
}

export default function LaunchProofPage(props: Props) {
  return (
    <Suspense
      fallback={
        <Panel title={<T k="launch.proof.title" />} bodyClassName="p-5">
          <p className="text-[13px] text-muted">
            <T k="launch.recent.loading" />
          </p>
        </Panel>
      }
    >
      <Proof {...props} />
    </Suspense>
  );
}
