"use client";

import * as React from "react";
import { CheckIcon } from "lucide-react";
import { Checkbox as CheckboxPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

/** Noc checkbox: sunk into the ground with a strong hairline; checked = the signal fill with an ink tick. */
function Checkbox({ className, ...props }: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "peer bg-canvas border-line-2 size-[1.125rem] shrink-0 cursor-pointer rounded-[5px] border transition-[background-color,border-color] duration-150 outline-none hover:border-[color-mix(in_srgb,var(--text),transparent_70%)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-err data-[state=checked]:border-signal data-[state=checked]:bg-signal data-[state=checked]:text-on-signal",
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator data-slot="checkbox-indicator" className="grid place-content-center text-current transition-none">
        <CheckIcon className="size-3.5" strokeWidth={3} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
