/**
 * A launch that was sent but not yet confirmed to Zcan, kept in this browser so that closing the tab can't lose
 * a paid inscription. Only the fingerprint, the public transaction signature and the name are stored.
 */
const KEY = "zcan:launch:pending:v1";
const EVENT = "zcan:launch:pending";

export type Pending = { hash: string; signature: string; name: string };

let cache: { raw: string | null; value: Pending | null } = { raw: null, value: null };

export function readPending(): Pending | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw !== cache.raw) cache = { raw, value: raw ? (JSON.parse(raw) as Pending) : null };
    return cache.value;
  } catch {
    return null;
  }
}

export function writePending(p: Pending | null) {
  try {
    if (p) localStorage.setItem(KEY, JSON.stringify(p));
    else localStorage.removeItem(KEY);
  } catch {
    // Storage blocked: the open page still finishes the launch.
  }
  window.dispatchEvent(new Event(EVENT));
}

export function subscribePending(fn: () => void) {
  window.addEventListener(EVENT, fn);
  window.addEventListener("storage", fn);
  window.addEventListener("zcan:local", fn);
  return () => {
    window.removeEventListener(EVENT, fn);
    window.removeEventListener("storage", fn);
    window.removeEventListener("zcan:local", fn);
  };
}
