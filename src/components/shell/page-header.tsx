import { Fragment } from "react";
import Link from "next/link";
import { Count } from "@/components/ui/badge";
import { Panel } from "@/components/world/panel";
import { cn } from "@/lib/utils";

export interface Crumb {
  label: string;
  href?: string;
}

/**
 * Page head (docs/design/noc.html `.head`): crumbs (a trail of links, or any line such as the date), the 44 px title
 * (34 px on phones), a lead under it, and the actions at the bottom right (full width on phones). `title` may carry
 * markup (e.g. an `<em>`); `gradient` paints it with the white-to-grey sheen of the start screen.
 */
export function PageHeader({
  title,
  description,
  actions,
  crumbs,
  gradient = false,
  className,
}: {
  title: React.ReactNode;
  /** The lead under the title. */
  description?: React.ReactNode;
  actions?: React.ReactNode;
  crumbs?: Crumb[] | React.ReactNode;
  gradient?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("mb-7 flex flex-wrap items-end gap-5", className)}>
      <div className="min-w-[260px] flex-1">
        {crumbs ? (
          <div className="text-fg-3 mb-2 flex flex-wrap items-center gap-2 text-sm font-semibold">
            {Array.isArray(crumbs)
              ? (crumbs as Crumb[]).map((c, i) => (
                  <Fragment key={`${c.label}-${i}`}>
                    {i > 0 ? <span aria-hidden>/</span> : null}
                    {c.href ? (
                      <Link href={c.href} className="hover:text-fg no-underline">
                        {c.label}
                      </Link>
                    ) : (
                      <span>{c.label}</span>
                    )}
                  </Fragment>
                ))
              : crumbs}
          </div>
        ) : null}
        <h1
          className={cn(
            "rail:text-[2.75rem] m-0 text-[2.125rem] leading-[1.05] font-bold tracking-[-0.035em] break-words [&_em]:font-semibold [&_em]:italic",
            gradient && "bg-[linear-gradient(90deg,var(--text)_35%,var(--text-2))] bg-clip-text text-transparent [&_em]:pr-[0.08em]",
          )}
        >
          {title}
        </h1>
        {description ? <p className="text-fg-2 mt-2 mb-0 text-[1.0625rem]">{description}</p> : null}
      </div>
      {actions ? <div className="rail:w-auto rail:[&>*]:flex-none flex w-full flex-wrap gap-2.5 [&>*]:flex-1">{actions}</div> : null}
    </div>
  );
}

/**
 * A page section without a box (docs/design/noc.html `.sec`): a quiet 15 px heading with an optional count and a
 * link or controls at the right (`end`), then the content. 44 px between sections.
 */
export function PageSection({
  id,
  title,
  count,
  end,
  className,
  children,
}: {
  id: string;
  title: string;
  count?: number;
  end?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className={cn("mb-11", className)}>
      <div className="mb-3.5 flex min-h-10 flex-wrap items-center gap-2.5">
        <h2 id={`${id}-title`} className="text-fg-2 m-0 text-[0.9375rem] font-semibold">
          {title}
        </h2>
        {count !== undefined ? <Count>{count}</Count> : null}
        {end ? <span className="ml-auto flex items-center gap-2">{end}</span> : null}
      </div>
      {children}
    </section>
  );
}

/** A page section as a titled box (`Panel`): head with the name and count, the body under a hairline. */
export function Section({
  title,
  description,
  children,
  id,
  count,
  aside,
  flush,
  className,
}: {
  title: string;
  description?: React.ReactNode;
  children: React.ReactNode;
  id?: string;
  count?: React.ReactNode;
  aside?: React.ReactNode;
  flush?: boolean;
  className?: string;
}) {
  return (
    <Panel id={id} title={title} description={description} count={count} aside={aside} flush={flush} className={className}>
      {children}
    </Panel>
  );
}
