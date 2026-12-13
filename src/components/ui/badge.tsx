import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import { cn } from "@/lib/utils";

/**
 * Noc status pill (docs/design/noc.html `.pill`): 26 px, fully rounded. `default` is the neutral graphite pill (a
 * role, a date); `ok` / `warn` / `info` / `err` are status washes in their colour; `signal` uses the app's colour.
 * `dot` puts the small status dot before the text. `secondary` / `outline` (neutral) and `destructive` (err) keep the
 * old shadcn names working.
 */
const badgeVariants = cva(
  "inline-flex h-[26px] w-fit shrink-0 items-center gap-1.5 overflow-hidden rounded-full border px-2.5 text-[0.8125rem] leading-none font-semibold whitespace-nowrap [&>svg]:pointer-events-none [&>svg]:size-3.5",
  {
    variants: {
      variant: {
        default: "border-line bg-surface-2 text-fg-2",
        secondary: "border-line bg-surface-2 text-fg-2",
        outline: "border-line-2 bg-transparent text-fg-2",
        ok: "border-[color-mix(in_srgb,var(--ok),transparent_78%)] bg-[color-mix(in_srgb,var(--ok),transparent_90%)] text-ok",
        warn: "border-[color-mix(in_srgb,var(--warn),transparent_78%)] bg-[color-mix(in_srgb,var(--warn),transparent_90%)] text-warn",
        info: "border-[color-mix(in_srgb,var(--info),transparent_74%)] bg-[color-mix(in_srgb,var(--info),transparent_88%)] text-info-text",
        err: "border-[color-mix(in_srgb,var(--err),transparent_76%)] bg-[color-mix(in_srgb,var(--err),transparent_90%)] text-err",
        destructive: "border-[color-mix(in_srgb,var(--err),transparent_76%)] bg-[color-mix(in_srgb,var(--err),transparent_90%)] text-err",
        signal: "border-[color-mix(in_srgb,var(--signal),transparent_74%)] bg-[color-mix(in_srgb,var(--signal),transparent_89%)] text-signal",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

type BadgeProps = React.ComponentProps<"span"> & VariantProps<typeof badgeVariants> & { asChild?: boolean; dot?: boolean };

function Badge({ className, variant = "default", asChild = false, dot = false, children, ...props }: BadgeProps) {
  const Comp = asChild ? Slot.Root : "span";
  return (
    <Comp data-slot="badge" data-variant={variant} className={cn(badgeVariants({ variant }), className)} {...props}>
      {dot ? <i aria-hidden className="size-[7px] flex-none rounded-full bg-current" /> : null}
      {children}
    </Comp>
  );
}

/** A count next to a section title or in a card head (`.count`): small, bold, tabular, in a graphite capsule. */
function Count({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="count"
      className={cn("border-line bg-surface-2 text-fg rounded-full border px-2 py-px text-xs leading-[1.125rem] font-bold tabular-nums", className)}
      {...props}
    />
  );
}

export { Badge, Count, badgeVariants };
