"use client";

import { Check, X } from "lucide-react";
import { useState } from "react";
import { useT } from "@/lib/i18n";
import { decode, fingerprint, fromHex, type Art } from "@/lib/launch/format";
import { PixelArt } from "./pixel-art";

type Result = { hash: boolean; mint: boolean; art: Art | null };

/** Recomputes the fingerprint and redraws the artwork from the raw 512 bytes, in the reader's own browser. */
export function CheckInscription({ memo, hash, mint }: { memo: string; hash: string; mint: string }) {
  const t = useT();
  const [value, setValue] = useState(memo);
  const [result, setResult] = useState<Result | null>(null);

  const run = async () => {
    try {
      const bytes = fromHex(value.replace(/\s/g, "").toLowerCase());
      const found = decode(bytes);
      const { default: bs58 } = await import("bs58");
      setResult({ hash: (await fingerprint(bytes)) === hash, mint: bs58.encode(found.mint) === mint, art: found });
    } catch {
      setResult({ hash: false, mint: false, art: null });
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void run();
      }}
    >
      <label htmlFor="inscription-bytes" className="label">
        {t("launch.check.label")}
      </label>
      <textarea
        id="inscription-bytes"
        name="inscription-bytes"
        rows={4}
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setResult(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void run();
          }
        }}
        spellCheck={false}
        autoComplete="off"
        translate="no"
        className="mt-2 w-full break-all border border-line bg-bg-2 p-3 font-mono text-base text-text outline-none focus:border-accent/70 sm:text-[12px]"
      />
      <button type="submit" className="btn-accent mt-3 h-10 px-4 text-[12px]">
        {t("launch.check.go")}
      </button>
      <div aria-live="polite">
        {result && (
          <div className="fade-up mt-4 flex gap-4">
            {result.art && <PixelArt art={result.art} label={t("launch.check.art")} className="w-20 shrink-0" />}
            <ul className="grid min-w-0 content-start gap-2 text-[13px]">
              {(["hash", "mint"] as const).map((k) => (
                <li key={k} className={`flex items-start gap-2 ${result[k] ? "text-green" : "text-red"}`}>
                  {result[k] ? <Check size={15} className="mt-0.5 shrink-0" aria-hidden /> : <X size={15} className="mt-0.5 shrink-0" aria-hidden />}
                  {t(`launch.check.${k}.${result[k] ? "ok" : "bad"}`)}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </form>
  );
}
