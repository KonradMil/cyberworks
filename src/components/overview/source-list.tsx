/** Every external source with its status (worst first) and when it last reported. */
import Link from "next/link";
import { SourceStatusBadge } from "@/components/panel/badges";
import { Time } from "@/components/panel/time";
import { PanelRow, PanelRows } from "@/components/world/panel";
import { t } from "@/i18n";
import type { SourceSummary } from "@/server/queries/sources";

export function SourceList({ sources }: { sources: SourceSummary[] }) {
  if (sources.length === 0) return <p className="text-fg-2 m-0 px-[18px] py-4">{t.overview.noSources}</p>;
  return (
    <PanelRows>
      {sources.map((s) => (
        <PanelRow key={s.id} className="flex items-center gap-3">
          <span className="min-w-0 flex-1">
            <Link href={`/zrodla/${s.id}`} className="text-fg block truncate font-semibold no-underline hover:underline">
              {s.name}
            </Link>
            <span className="text-fg-3 block text-sm">
              {s.environment} · <Time at={s.lastSeenAt} short />
            </span>
          </span>
          <SourceStatusBadge status={s.status} />
        </PanelRow>
      ))}
    </PanelRows>
  );
}
