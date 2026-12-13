/** Open alerts per severity as stat tiles (docs/design/noc.html `.stat`), each linking to the filtered list. */
import Link from "next/link";
import type { Severity } from "@/db/schema";
import { t } from "@/i18n";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

const ORDER: Severity[] = ["critical", "warning", "notice", "info"];
const DOT = { critical: "bg-err", warning: "bg-warn", notice: "bg-fg-3", info: "bg-info" } as const;

export function SeverityTiles({ counts }: { counts: Record<Severity, number> }) {
  return (
    <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0 md:grid-cols-4">
      {ORDER.map((s) => (
        <li key={s}>
          <Link
            href={`/alarmy?stan=open&waga=${s}`}
            className="bg-surface border-line hover:border-line-2 focus-visible:outline-signal block rounded-xl border p-[18px] no-underline transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            <span className="text-fg-2 flex items-center gap-2 text-sm font-semibold">
              <i aria-hidden className={cn("size-2 rounded-full", DOT[s])} />
              {t.panel.severity[s]}
            </span>
            <span className={cn("mt-2 block text-[2.25rem] leading-none font-bold tracking-[-0.04em] tabular-nums", counts[s] === 0 ? "text-fg-3" : "text-fg")}>
              {formatNumber(counts[s])}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
