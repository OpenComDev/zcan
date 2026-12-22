import { connection } from "next/server";
import Link from "@/components/locale-link";
import { T } from "@/lib/i18n";
import { recentLaunches } from "@/lib/launch/store";

export async function RecentLaunches() {
  await connection();
  const launches = await recentLaunches().catch(() => null);
  if (!launches?.length)
    return (
      <p className="p-5 text-[13px] text-muted">
        <T k={launches ? "launch.recent.empty" : "launch.recent.error"} />
      </p>
    );
  return (
    <ul className="grid grid-cols-2 gap-px bg-line sm:grid-cols-4 xl:grid-cols-6">
      {launches.map((l) => (
        <li key={l.mint} className="min-w-0 bg-surface">
          <Link href={`/launch/${l.mint}`} className="group block p-3">
            {/* eslint-disable-next-line @next/next/no-img-element -- tiny pixel art, already the right size */}
            <img src={`/api/launch/${l.hash}/image`} alt="" width={512} height={512} loading="lazy" className="w-full [image-rendering:pixelated]" />
            <span className="mt-2 block truncate text-[13px] text-fg group-hover:text-accent" translate="no">
              {l.name}
            </span>
            <span className="micro block truncate" translate="no">
              {l.ticker}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
