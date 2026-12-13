/**
 * A titled section box in Noc (docs/design/noc.html `.card` with `.card-head`): the raised surface with a hairline
 * edge and 18 px corners; the head carries the title, an optional count capsule and controls on the right, over a
 * hairline. Lists inside a panel are rows separated by one hairline (`PanelRow`), never floating cards.
 */
import { Count } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export function Panel({
  id,
  title,
  count,
  aside,
  description,
  flush = false,
  level = 2,
  className,
  children,
}: {
  /** Heading level of the title (a page whose only panel is the page, e.g. sign-in, uses 1). */
  level?: 1 | 2 | 3;
  id?: string;
  title: React.ReactNode;
  /** A figure next to the title (tabular, in a capsule). */
  count?: React.ReactNode;
  /** Controls or facts at the right end of the head. */
  aside?: React.ReactNode;
  description?: React.ReactNode;
  /** Rows go edge to edge (no body padding); the description becomes a strip above them. */
  flush?: boolean;
  className?: string;
  children?: React.ReactNode;
}) {
  const titleId = id ? `${id}-title` : undefined;
  const Heading = `h${level}` as const;
  return (
    <section id={id} aria-labelledby={titleId} className={cn("bg-surface text-fg border-line min-w-0 overflow-hidden rounded-xl border", className)}>
      <header className="border-line flex min-h-14 items-center gap-2.5 border-b px-[18px] py-3">
        <Heading id={titleId} className="m-0 min-w-0 truncate text-base leading-6 font-semibold">
          {title}
        </Heading>
        {count !== undefined && count !== null ? <Count>{count}</Count> : null}
        {aside ? <span className="ml-auto flex min-w-0 items-center gap-2">{aside}</span> : null}
      </header>
      {flush ? (
        <>
          {description ? <p className="border-line text-fg-2 m-0 border-b px-[18px] py-2.5 text-sm">{description}</p> : null}
          {children}
        </>
      ) : (
        <div className="p-[18px]">
          {description ? <p className="text-fg-2 m-0 mb-3 text-sm">{description}</p> : null}
          {children}
        </div>
      )}
    </section>
  );
}

/** A list of hairline-separated rows inside a flush panel. */
export function PanelRows({ className, children, ...rest }: React.ComponentProps<"ul">) {
  return (
    <ul className={cn("m-0 list-none p-0", className)} {...rest}>
      {children}
    </ul>
  );
}

/** One row: 14 × 18 px padding, a hairline on its top edge (none on the first), a faint wash on hover. */
export function PanelRow({ className, children, ...rest }: React.ComponentProps<"li">) {
  return (
    <li className={cn("border-line min-h-11 border-t px-[18px] py-3 transition-colors duration-150 first:border-t-0 hover:bg-row-hover", className)} {...rest}>
      {children}
    </li>
  );
}

/** A label/value row (a fact) in a flush panel: quiet label on the left, the value in bold on the right. */
export function PanelFact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <PanelRow className="flex items-baseline justify-between gap-3">
      <span className="text-fg-3 text-sm font-semibold">{label}</span>
      <span className="min-w-0 text-right text-base font-semibold break-words tabular-nums">{value}</span>
    </PanelRow>
  );
}

/** Quiet strip at the bottom of a flush panel (a link or a note), above a hairline. */
export function PanelFoot({ className, children }: { className?: string; children: React.ReactNode }) {
  return <div className={cn("border-line text-fg-2 border-t bg-wash px-[18px] py-3 text-sm font-semibold", className)}>{children}</div>;
}
