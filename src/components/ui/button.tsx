import * as React from "react";
import { Slot } from "radix-ui";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

/**
 * Noc buttons (docs/design/noc.html `.btn`). `default` is the one primary action of a view: the signal fill with ink
 * text and a soft glow in the signal colour. `secondary` / `outline` are the raised graphite face with a hairline;
 * `ghost` has no face until hover; `destructive` is the red wash (`.btn.danger`) for actions that remove something.
 * Press steps the button down 1 px; focus is the signal ring from globals.css.
 */
const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg border font-semibold whitespace-nowrap transition-[background-color,border-color,color,transform,box-shadow,filter] duration-150 ease-noc active:translate-y-px disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "border-transparent bg-signal text-on-signal shadow-[0_0_0_1px_color-mix(in_srgb,var(--signal),transparent_50%),0_8px_28px_-8px_color-mix(in_srgb,var(--signal),transparent_40%)] hover:brightness-107",
        secondary: "border-line bg-surface-2 text-fg hover:border-line-2 hover:bg-surface-3",
        outline: "border-line bg-surface-2 text-fg hover:border-line-2 hover:bg-surface-3",
        ghost: "border-transparent bg-transparent text-fg-2 hover:bg-surface-2 hover:text-fg",
        destructive:
          "border-[color-mix(in_srgb,var(--err),transparent_70%)] bg-[color-mix(in_srgb,var(--err),transparent_86%)] text-err-text hover:bg-[color-mix(in_srgb,var(--err),transparent_78%)]",
        link: "border-transparent text-fg-2 underline-offset-4 hover:text-fg hover:underline active:translate-y-0",
      },
      size: {
        default: "h-10 px-4 text-base",
        sm: "h-8 rounded-md px-3 text-sm",
        lg: "h-12 px-5 text-[1.0625rem]",
        icon: "size-9 p-0",
        "icon-sm": "size-8 rounded-md p-0",
      },
    },
    compoundVariants: [{ variant: "link", className: "h-auto px-0" }],
    defaultVariants: { variant: "default", size: "default" },
  },
);

function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: React.ComponentProps<"button"> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "button";
  return <Comp data-slot="button" data-variant={variant ?? "default"} className={cn(buttonVariants({ variant, size, className }))} {...props} />;
}

export { Button, buttonVariants };
