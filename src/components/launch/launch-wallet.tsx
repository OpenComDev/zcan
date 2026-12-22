"use client";

/** The heavy half of a launch: connect a Solana wallet, build, check, sign, send. Loaded on demand. */
import { useAppKit, useAppKitAccount, useAppKitProvider, useDisconnect } from "@reown/appkit/react";
import { useAppKitConnection } from "@reown/appkit-adapter-solana/react";
import { Keypair, PublicKey, SendTransactionError, type Connection, type Transaction } from "@solana/web3.js";
import bs58 from "bs58";
import { LoaderCircle, Rocket, TriangleAlert, Wallet } from "lucide-react";
import { useRef, useState } from "react";
import { shortAddress } from "@/components/wallet/chains";
import { WalletProvider } from "@/components/wallet/wallet-provider";
import { useT } from "@/lib/i18n";
import { checkLaunch, fromTransaction } from "@/lib/launch/check";
import { LAUNCH_PLATFORM } from "@/lib/launch/config";
import { encode, fingerprint, toHex, type Art } from "@/lib/launch/format";
import { writePending } from "@/lib/launch/pending";
import { launchTransaction } from "@/lib/launch/solana";

type SolanaWallet = { signTransaction: (tx: Transaction) => Promise<Transaction> };
export type LaunchWalletProps = { art: Art; name: string; ticker: string };

/** What a launch costs in all (rent, fees and the inscription), with a little room. */
const NEEDED_LAMPORTS = 20_000_000;

class LaunchError extends Error {}

export function LaunchWallet(props: LaunchWalletProps) {
  return (
    <WalletProvider>
      <Inner {...props} />
    </WalletProvider>
  );
}

function Inner({ art, name, ticker }: LaunchWalletProps) {
  const t = useT();
  const { open } = useAppKit();
  const { disconnect } = useDisconnect();
  const account = useAppKitAccount({ namespace: "solana" });
  const { walletProvider } = useAppKitProvider<SolanaWallet | undefined>("solana");
  const { connection } = useAppKitConnection();
  const [step, setStep] = useState<"idle" | "preparing" | "signing" | "sending">("idle");
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const connected = account.isConnected && !!account.address;

  const launch = async () => {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    setStep("preparing");
    try {
      if (!walletProvider || !connection || !account.address) throw new LaunchError("launch.err.wallet");
      const conn = connection as unknown as Connection;
      const creator = new PublicKey(account.address);
      if ((await conn.getBalance(creator)) < NEEDED_LAMPORTS) throw new LaunchError("launch.err.balance");

      // The mint's key is only needed to sign its own creation; after that it controls nothing.
      const mintKey = Keypair.generate();
      const inscription = { ...art, name, ticker, mint: mintKey.publicKey.toBytes() };
      const memo = encode(inscription);
      const hash = await fingerprint(memo);
      const res = await fetch("/api/launch/draft", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ memo: toHex(memo) }) });
      const draft = await res.json().catch(() => null);
      if (!res.ok) throw new LaunchError(res.status === 429 ? "launch.err.limited" : "launch.err.server");
      if (draft?.hash !== hash || typeof draft.uri !== "string") throw new LaunchError("launch.err.server");

      const { blockhash } = await conn.getLatestBlockhash("confirmed");
      const tx = launchTransaction({ creator, mint: mintKey.publicKey, platform: new PublicKey(LAUNCH_PLATFORM), name, ticker, uri: draft.uri, hash, blockhash });
      setStep("signing");
      // The wallet signs first because some wallets add their own safety checks; the mint signs the result.
      const signed = await walletProvider.signTransaction(tx);
      signed.partialSign(mintKey);
      if (!checkLaunch(fromTransaction(signed), inscription, hash, draft.uri, LAUNCH_PLATFORM).ok || !signed.signature) throw new LaunchError("launch.err.changed");

      setStep("sending");
      const pending = { hash, signature: bs58.encode(signed.signature), name };
      try {
        await conn.sendRawTransaction(signed.serialize(), { preflightCommitment: "confirmed", maxRetries: 5 });
      } catch (err) {
        // Solana refused it, so nothing was charged. Any other error (say, a dropped connection) might
        // still have gone through: keep it and let the server look.
        if (err instanceof SendTransactionError) throw new LaunchError("launch.err.refused");
      }
      writePending(pending);
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      const code = (err as { code?: number } | null)?.code;
      setError(err instanceof LaunchError ? message : code === 4001 || /reject|denied|cancel/i.test(message) ? "launch.err.cancelled" : "launch.err.unknown");
      setStep("idle");
    } finally {
      busy.current = false;
    }
  };

  const working = step !== "idle";
  return (
    <div className="mt-4 grid gap-3">
      {connected ? (
        <>
          <div className="flex min-w-0 items-center justify-between gap-2 border border-line bg-bg-2 px-3 py-2 text-[12px]">
            <span className="flex min-w-0 items-center gap-2">
              <span className="size-1.5 shrink-0 rounded-full bg-green" aria-hidden />
              <span className="sr-only">{t("order.wallet.connected")}</span>
              <span className="truncate font-mono text-fg" title={account.address} translate="no">
                {shortAddress(account.address ?? "")}
              </span>
            </span>
            <button type="button" onClick={() => disconnect({ namespace: "solana" })} disabled={working} className="h-8 shrink-0 px-2 uppercase tracking-wider text-muted hover:text-fg disabled:opacity-50">
              {t("order.wallet.disconnect")}
            </button>
          </div>
          <button type="button" onClick={launch} disabled={working} className="btn-accent inline-flex min-h-11 items-center justify-center gap-2 px-5 text-[12px] disabled:opacity-80">
            {working ? <LoaderCircle size={15} className="animate-spin-slow" aria-hidden /> : <Rocket size={15} aria-hidden />}
            {t("launch.go", { ticker })}
          </button>
        </>
      ) : (
        <button type="button" onClick={() => open({ view: "Connect", namespace: "solana" })} className="btn-accent inline-flex min-h-11 items-center justify-center gap-2 px-5 text-[12px]">
          <Wallet size={15} aria-hidden /> {t("order.wallet.connect", { kind: "Solana" })}
        </button>
      )}
      <p aria-live="polite" className="text-[13px] text-muted empty:hidden">
        {working ? t(`launch.step.${step}`) : ""}
      </p>
      {error && (
        <p role="alert" className="flex items-start gap-2 border border-red/30 bg-red/10 px-3 py-2.5 text-[13px] text-red">
          <TriangleAlert size={15} className="mt-0.5 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">{t(error)}</span>
        </p>
      )}
    </div>
  );
}
