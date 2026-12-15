// Shared Noc building block – copied from the portal (microapps src/components/world/app-mark.tsx); change there first.
/**
 * An app's mark (docs/design/noc.html `.mark`): a rounded square filled with the app's signal colour, its glyph from
 * the shared icon set (./app-glyphs.tsx) in ink on top, and – at tile sizes – a soft glow in the same colour. Apps
 * outside the set (e.g. the dev example app) keep their lucide icon; without a registered colour the fill is the
 * light text colour. The colour arrives as the `--a` custom property, so a parent can reuse it (tile glows).
 */
import { Briefcase, Calendar, CalendarCheck, ChartNoAxesCombined, ClipboardList, FileSpreadsheet, FileText, Image, LayoutGrid, MessageSquareText, Signature, SquareKanban, Table2, Wallet, type LucideIcon } from "lucide-react";
import { appAccent } from "@/lib/app-accents";
import { cn } from "@/lib/utils";
import { AppGlyph, hasAppGlyph } from "./app-glyphs";

/** lucide icon names stored in `apps.icon`. */
const ICONS: Record<string, LucideIcon> = {
  briefcase: Briefcase,
  calendar: Calendar,
  "calendar-check": CalendarCheck,
  "layout-grid": LayoutGrid,
  "square-kanban": SquareKanban,
  signature: Signature,
  table: Table2,
  "clipboard-list": ClipboardList,
  "chart-no-axes-combined": ChartNoAxesCombined,
  "message-square-text": MessageSquareText,
  wallet: Wallet,
  "file-text": FileText,
  "file-spreadsheet": FileSpreadsheet,
  image: Image,
};

/** Icon of a known app when the caller has no `apps.icon` at hand (e.g. the sign-in pages). */
const KEY_ICONS: Record<string, string> = {
  bookworks: "calendar-check",
  kanbanworks: "square-kanban",
  signworks: "signature",
  salesworks: "chart-no-axes-combined",
  formworks: "clipboard-list",
  tableworks: "table",
  calendarworks: "calendar",
  smsworks: "message-square-text",
  payworks: "wallet",
  offerworks: "file-text",
  importworks: "file-spreadsheet",
  imageworks: "image",
  linkedworks: "briefcase",
};

export type AppMarkSize = "xs" | "sm" | "md" | "lg" | "xl";

/** Box and corner radius per size (px): xs 16/5 · sm 22/6 · md 28/8 · lg 40/10 · xl 52/14. */
const SIZES: Record<AppMarkSize, string> = {
  xs: "size-4 rounded-[5px]",
  sm: "size-[22px] rounded-[6px]",
  md: "size-7 rounded-sm",
  lg: "size-10 rounded-md",
  xl: "size-[52px] rounded-[14px]",
};

/**
 * `icon` / `accent` override the app's own (e.g. `accent="var(--signal)"` for our own brand mark). `glow` defaults to on
 * for `lg` / `xl`.
 * `className` may override the box (e.g. `size-[38px] rounded-[10px]`).
 */
export function AppMark({
  appKey,
  icon,
  accent: accentOverride,
  size = "md",
  glow,
  className,
}: {
  appKey: string;
  icon?: string;
  accent?: string;
  size?: AppMarkSize;
  glow?: boolean;
  className?: string;
}) {
  // A stored icon name this map does not know falls back to the app's own icon before the generic grid.
  const Icon = ICONS[icon ?? ""] ?? ICONS[KEY_ICONS[appKey] ?? ""] ?? LayoutGrid;
  const accent = accentOverride ?? appAccent(appKey);
  const withGlow = glow ?? (size === "lg" || size === "xl");
  return (
    <span
      aria-hidden
      data-slot="app-mark"
      className={cn(
        "text-mark-ink grid flex-none place-items-center overflow-hidden bg-[var(--a,var(--text))]",
        withGlow && "shadow-[0_0_26px_-6px_color-mix(in_srgb,var(--a,var(--text)),transparent_35%)]",
        SIZES[size],
        className,
      )}
      style={accent ? ({ "--a": accent } as React.CSSProperties) : undefined}
    >
      {hasAppGlyph(appKey) ? (
        <span className="size-[70%]">
          <AppGlyph appKey={appKey} />
        </span>
      ) : (
        <Icon className="size-[58%]" strokeWidth={2.25} />
      )}
    </span>
  );
}
