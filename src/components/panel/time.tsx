/** A point in time shown in Warsaw time, with the UTC instant in `dateTime` (and as the hover title). */
import { formatDateTime, formatDateTimeShort } from "@/lib/format";
import { t } from "@/i18n";

export function Time({ at, short = false, className }: { at: Date | null | undefined; short?: boolean; className?: string }) {
  if (!at) return <span className={className}>{t.panel.never}</span>;
  return (
    <time dateTime={at.toISOString()} title={at.toISOString()} className={className}>
      {short ? formatDateTimeShort(at) : formatDateTime(at)}
    </time>
  );
}
