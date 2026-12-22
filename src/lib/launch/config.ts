/**
 * Zcan Launch settings shared by the browser and the server. See docs/launch.md.
 *
 * The feature is off until every piece it needs exists: a Raydium platform config that pays the treasury,
 * wallet connect, a store and the inscriber. Until then the page still works as a preview.
 */

import fees from "./fees.json";

/** Who gets what. scripts/launch-platform.mjs writes the same numbers to Raydium, so the site can't drift from them. */
export const FEES = fees;

/** Zcan's Solana treasury. It receives the inscription fee and Zcan's share of trading fees. */
export const TREASURY = fees.treasury;

/** Zcan's Raydium LaunchLab platform config, made once with `scripts/launch-platform.mjs`. */
export const LAUNCH_PLATFORM = process.env.NEXT_PUBLIC_LAUNCH_PLATFORM?.trim() ?? "";
export const LAUNCH_ON = Boolean(LAUNCH_PLATFORM && process.env.NEXT_PUBLIC_REOWN_PROJECT_ID);

/**
 * Paid in SOL by the creator, to the treasury, inside the launch transaction. Covers the ZEC that writing the
 * inscription costs. Also above 890,880 lamports, the least a new Solana account can hold.
 */
export const INSCRIPTION_FEE_LAMPORTS = fees.inscriptionFeeLamports;

export const raydiumUrl = (mint: string) => `https://raydium.io/launchpad/token/?mint=${mint}`;
export const solanaTxUrl = (sig: string) => `https://solscan.io/tx/${sig}`;
export const treasuryUrl = `https://solscan.io/account/${TREASURY}`;
export const zcashTxUrl = (txid: string) => `https://mainnet.zcashexplorer.app/transactions/${txid}`;
