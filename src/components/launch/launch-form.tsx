"use client";

import { ImageUp, LoaderCircle } from "lucide-react";
import dynamic from "next/dynamic";
import { useId, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { useLocale, useT } from "@/lib/i18n";
import { reduceColours } from "@/lib/launch/art";
import { FEES, INSCRIPTION_FEE_LAMPORTS, LAUNCH_ON, TREASURY, treasuryUrl } from "@/lib/launch/config";
import { SIZE, cleanName, cleanTicker, type Art } from "@/lib/launch/format";
import { readPending, subscribePending } from "@/lib/launch/pending";
import { FinishLaunch } from "./finish-launch";
import { PixelArt } from "./pixel-art";

function Loading() {
  const t = useT();
  return (
    <p className="mt-4 flex items-center gap-2 text-[13px] text-muted" role="status">
      <LoaderCircle size={14} className="animate-spin-slow" aria-hidden /> {t("order.wallet.loading")}
    </p>
  );
}
const LaunchWallet = dynamic(() => import("./launch-wallet").then((m) => m.LaunchWallet), { ssr: false, loading: Loading });

const MAX_FILE = 20 * 1024 * 1024;
/** Solana's own cost of a launch: account rent and network fees, measured by simulating one on mainnet. */
const NETWORK_SOL = 0.0155;

/** Crops to a centred square and shrinks to 32×32, on this device. */
async function readArt(file: File): Promise<Art> {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIZE;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("no canvas");
    const side = Math.min(bitmap.width, bitmap.height);
    ctx.imageSmoothingQuality = "high";
    ctx.imageSmoothingEnabled = side > SIZE;
    ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, SIZE, SIZE);
    return reduceColours(ctx.getImageData(0, 0, SIZE, SIZE).data);
  } finally {
    bitmap.close();
  }
}

const ok = (fn: () => unknown) => {
  try {
    fn();
    return true;
  } catch {
    return false;
  }
};

type Field = "art" | "name" | "ticker" | "agree";

export function LaunchForm() {
  const t = useT();
  const locale = useLocale();
  const id = useId();
  const [art, setArt] = useState<Art | null>(null);
  const [name, setName] = useState("");
  const [ticker, setTicker] = useState("");
  const [agree, setAgree] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [reviewing, setReviewing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const pending = useSyncExternalStore(subscribePending, readPending, () => null);

  if (pending) return <FinishLaunch key={pending.signature} pending={pending} />;

  const edit = (field: Field) => {
    setReviewing(false);
    setErrors((e) => ({ ...e, [field]: undefined }));
  };

  const load = async (file: File | undefined) => {
    if (!file) return;
    edit("art");
    if (file.size > MAX_FILE) return setErrors((e) => ({ ...e, art: "launch.err.artSize" }));
    try {
      setArt(await readArt(file));
    } catch {
      setErrors((e) => ({ ...e, art: "launch.err.artRead" }));
    }
  };

  const review = (e: FormEvent) => {
    e.preventDefault();
    const next: Partial<Record<Field, string>> = {};
    if (!art) next.art = errors.art ?? "launch.err.art";
    if (!ok(() => cleanName(name))) next.name = "launch.err.name";
    if (!ok(() => cleanTicker(ticker))) next.ticker = "launch.err.ticker";
    if (!agree) next.agree = "launch.err.agree";
    setErrors(next);
    const first = (["art", "name", "ticker", "agree"] as const).find((f) => next[f]);
    if (first) form.current?.querySelector<HTMLElement>(`[name="launch-${first}"]`)?.focus();
    else setReviewing(true);
  };

  const attrs = (field: Field) => ({
    name: `launch-${field}`,
    "aria-invalid": errors[field] ? (true as const) : undefined,
    "aria-describedby": errors[field] ? `${id}-${field}-err` : undefined,
  });
  const problem = (field: Field): ReactNode =>
    errors[field] && (
      <p id={`${id}-${field}-err`} role="alert" className="mt-2 text-[13px] text-red">
        {t(errors[field])}
      </p>
    );
  const input = (field: Field) => `mt-2 h-12 w-full min-w-0 border bg-bg-2 px-3 text-base text-fg outline-none placeholder:text-subtle focus:border-accent/70 sm:text-[14px] ${errors[field] ? "border-red" : "border-line"}`;

  const sol = (n: number) => `${new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(n)}\u00a0SOL`;
  const pct = (bps: number) => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 }).format(bps / 10_000);
  const costs: [string, string][] = [
    [t("launch.cost.inscription"), sol(INSCRIPTION_FEE_LAMPORTS / 1e9)],
    [t("launch.cost.network"), `≈ ${sol(NETWORK_SOL)}`],
    [t("launch.cost.trade"), pct(FEES.zcanTradeFeeBps + FEES.creatorTradeFeeBps + FEES.raydiumTradeFeeBps)],
  ];

  return (
    <form ref={form} onSubmit={review} noValidate>
      <div className="grid gap-5 sm:grid-cols-[176px_minmax(0,1fr)]">
        <div>
          <input id={`${id}-art`} type="file" accept="image/*" className="peer sr-only" onChange={(e) => load(e.target.files?.[0])} {...attrs("art")} />
          <label
            htmlFor={`${id}-art`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              void load(e.dataTransfer.files?.[0]);
            }}
            className={`flex aspect-square w-44 cursor-pointer flex-col items-center justify-center gap-2 border text-center transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent ${
              art ? "border-line" : `border-dashed ${dragging ? "border-accent bg-accent/[0.06]" : errors.art ? "border-red" : "border-line-strong hover:border-accent/60"}`
            }`}
          >
            {art ? (
              <>
                <PixelArt art={art} label={t("launch.art.preview")} className="w-full" />
                <span className="sr-only">{t("launch.art.change")}</span>
              </>
            ) : (
              <>
                <ImageUp className="text-accent" aria-hidden />
                <span className="px-3 text-[13px] font-medium text-fg">{t("launch.art.choose")}</span>
              </>
            )}
          </label>
          <p className="mt-2 text-[12px] leading-relaxed text-subtle">{t("launch.art.hint")}</p>
          {problem("art")}
        </div>
        <div className="grid min-w-0 content-start gap-4">
          <div>
            <label htmlFor={`${id}-name`} className="label">
              {t("launch.name")}
            </label>
            <input
              id={`${id}-name`}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                edit("name");
              }}
              placeholder={t("launch.name.placeholder")}
              autoComplete="off"
              className={input("name")}
              {...attrs("name")}
            />
            {problem("name")}
          </div>
          <div>
            <label htmlFor={`${id}-ticker`} className="label">
              {t("launch.ticker")}
            </label>
            <input
              id={`${id}-ticker`}
              value={ticker}
              onChange={(e) => {
                setTicker(e.target.value);
                edit("ticker");
              }}
              placeholder={t("launch.ticker.placeholder")}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              translate="no"
              className={`${input("ticker")} font-mono uppercase`}
              {...attrs("ticker")}
            />
            {problem("ticker")}
          </div>
        </div>
      </div>

      <dl className="mt-6 divide-y divide-line border-y border-line text-[13px]">
        {costs.map(([k, v]) => (
          <div key={k} className="flex items-baseline justify-between gap-4 py-2.5">
            <dt className="min-w-0 text-muted">{k}</dt>
            <dd className="tabular shrink-0 text-fg">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-[12px] leading-relaxed text-subtle">
        {t("launch.cost.split", { zcan: pct(FEES.zcanTradeFeeBps), creator: pct(FEES.creatorTradeFeeBps), raydium: pct(FEES.raydiumTradeFeeBps) })}{" "}
        {t("launch.treasury")}{" "}
        <a href={treasuryUrl} target="_blank" rel="noreferrer" translate="no" className="break-all font-mono text-text underline decoration-line underline-offset-4 hover:decoration-accent">
          {TREASURY}
        </a>
      </p>

      <label className="mt-5 flex cursor-pointer items-start gap-3 text-[13px] leading-relaxed text-text">
        <input
          type="checkbox"
          checked={agree}
          onChange={(e) => {
            setAgree(e.target.checked);
            edit("agree");
          }}
          className="mt-0.5 size-5 shrink-0 accent-[var(--accent)]"
          {...attrs("agree")}
        />
        <span>{t("launch.agree")}</span>
      </label>
      {problem("agree")}

      {!LAUNCH_ON ? (
        <div className="mt-5 border border-warn/40 bg-warn/[0.06] p-4">
          <p className="text-[13px] font-medium text-fg">{t("launch.off.title")}</p>
          <p className="mt-1 text-[13px] leading-relaxed text-muted">{t("launch.off.body")}</p>
        </div>
      ) : reviewing && art ? (
        <LaunchWallet art={art} name={cleanName(name)} ticker={cleanTicker(ticker)} />
      ) : (
        <button type="submit" className="btn-accent mt-5 h-11 px-5 text-[12px]">
          {t("launch.continue")}
        </button>
      )}
    </form>
  );
}
