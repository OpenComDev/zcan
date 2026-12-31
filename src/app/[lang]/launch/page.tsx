import { Rocket } from "lucide-react";
import { Suspense } from "react";
import { Panel } from "@/components/hud/panel";
import { LaunchForm } from "@/components/launch/launch-form";
import { RecentLaunches } from "@/components/launch/recent-launches";
import { T } from "@/lib/i18n";
import { pageMeta } from "@/lib/page-meta";

export function generateMetadata({ params }: { params: Promise<{ lang: string }> }) {
  return pageMeta(params, "/launch", "launch");
}

export default function LaunchPage() {
  return (
    <div className="grid gap-3">
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Panel title={<T k="launch.eyebrow" />} marks bodyClassName="p-5 sm:p-7">
          <Rocket size={26} className="text-accent" aria-hidden />
          <h1 className="display mt-4 text-[28px] text-fg text-balance sm:text-[38px]">
            <T k="launch.h1" />
          </h1>
          <p className="mt-4 max-w-xl text-[14px] leading-relaxed text-muted">
            <T k="launch.lead" />
          </p>
          <ol className="mt-6 grid gap-3">
            {[1, 2, 3].map((n) => (
              <li key={n} className="flex gap-3 text-[14px] leading-relaxed text-text">
                <span className="tabular mt-0.5 inline-flex size-6 shrink-0 items-center justify-center border border-line text-[11px] text-accent">{n}</span>
                <span className="min-w-0">
                  <T k={`launch.how.${n}`} />
                </span>
              </li>
            ))}
          </ol>
          <h2 className="label mt-8 text-warn">
            <T k="launch.know.title" />
          </h2>
          <ul className="mt-3 grid list-disc gap-2 pl-4 text-[13px] leading-relaxed text-muted marker:text-warn">
            {["public", "risk", "experimental", "zec"].map((k) => (
              <li key={k}>
                <T k={`launch.know.${k}`} />
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title={<T k="launch.make" />} bodyClassName="p-5 sm:p-6">
          <LaunchForm />
        </Panel>
      </div>
      <Panel title={<T k="launch.recent" />} bodyClassName="p-0">
        <Suspense
          fallback={
            <p className="p-5 text-[13px] text-muted">
              <T k="launch.recent.loading" />
            </p>
          }
        >
          <RecentLaunches />
        </Suspense>
      </Panel>
    </div>
  );
}
