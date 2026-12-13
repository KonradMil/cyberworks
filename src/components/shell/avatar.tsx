import { seedGradient } from "@/lib/app-accents";
import { cn } from "@/lib/utils";

/** Initials (the portal provides no pictures). */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? "?";
  const last = parts.length > 1 ? parts[parts.length - 1]![0]! : "";
  return (first + last).toUpperCase();
}

/**
 * A person (docs/design/noc.html `.avatar`, same as the portal's): initials in ink on a gradient disc, stable per `seed`
 * (default: the name). A former member is a quiet graphite disc.
 */
export function Avatar({ name, seed, former = false, className }: { name: string; seed?: string; former?: boolean; className?: string }) {
  return (
    <span
      aria-hidden
      title={name}
      className={cn(
        "inline-grid size-8 flex-none place-items-center rounded-full text-xs font-bold select-none",
        former ? "bg-surface-3 text-fg-3" : "text-mark-ink",
        className,
      )}
      style={former ? undefined : { backgroundImage: seedGradient(seed ?? name) }}
    >
      {initials(name)}
    </span>
  );
}
