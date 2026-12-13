import Link from "next/link";
import { AppMark } from "@/components/world/app-mark";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

/**
 * WatchWorks' mark on the app's signal colour, with its glow (docs/design/noc.html `.brand .mark`). The shared icon
 * set has no `watchworks` glyph yet, so AppMark draws its generic fallback until the portal adds one.
 */
export function BrandMark({ className }: { className?: string }) {
  return <AppMark appKey="watchworks" accent="var(--signal)" size="md" glow className={cn("size-[34px] rounded-[10px]", className)} />;
}

/** Mark + "WatchWorks" (+ a line under it, `subtitle`) as the link home. `compact`: the mobile top bar, no subtitle. */
export function Brand({ subtitle, compact = false, className }: { subtitle?: string; compact?: boolean; className?: string }) {
  return (
    <Link href="/" aria-label={t.shell.home} className={cn("flex min-w-0 items-center gap-2.5 rounded-md no-underline", className)}>
      <BrandMark className={compact ? "size-[30px] rounded-[9px]" : undefined} />
      <span className="min-w-0 leading-tight">
        <b className={cn("block truncate font-bold tracking-[-0.02em]", compact ? "text-lg" : "text-xl")}>{t.app.name}</b>
        {subtitle && !compact ? <small className="text-fg-3 -mt-0.5 block truncate text-[0.75rem] font-semibold">{subtitle}</small> : null}
      </span>
    </Link>
  );
}
