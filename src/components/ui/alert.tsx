import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Noc notice (shadcn `Alert` API): a status wash with a hairline in the status colour, the icon in that colour and the
 * text in ink (`info` / `warn` / `err` / `ok`, the Badge washes at a larger size). `neutral` is the graphite surface.
 * Not in the portal yet – an app addition built from the shared tokens.
 */
const alertVariants = cva("flex w-full items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-sm font-medium [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:flex-none", {
  variants: {
    variant: {
      neutral: "border-line bg-surface text-fg-2 [&>svg]:text-fg-3",
      info: "text-fg border-[color-mix(in_srgb,var(--info),transparent_74%)] bg-[color-mix(in_srgb,var(--info),transparent_90%)] [&>svg]:text-info-text",
      warn: "text-fg border-[color-mix(in_srgb,var(--warn),transparent_74%)] bg-[color-mix(in_srgb,var(--warn),transparent_91%)] [&>svg]:text-warn",
      err: "text-fg border-[color-mix(in_srgb,var(--err),transparent_72%)] bg-[color-mix(in_srgb,var(--err),transparent_90%)] [&>svg]:text-err",
      ok: "text-fg border-[color-mix(in_srgb,var(--ok),transparent_74%)] bg-[color-mix(in_srgb,var(--ok),transparent_91%)] [&>svg]:text-ok",
    },
  },
  defaultVariants: { variant: "neutral" },
});

const ICONS = { neutral: Info, info: Info, warn: TriangleAlert, err: CircleAlert, ok: CircleCheck } as const;

function Alert({
  className,
  variant = "neutral",
  icon = true,
  children,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof alertVariants> & { icon?: boolean }) {
  const Icon = ICONS[variant ?? "neutral"];
  return (
    <div data-slot="alert" role={variant === "err" ? "alert" : undefined} className={cn(alertVariants({ variant }), className)} {...props}>
      {icon ? <Icon aria-hidden /> : null}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export { Alert, alertVariants };
