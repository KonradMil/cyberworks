import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Noc text field (docs/design/noc.html `.input`): sunk into the page ground (`bg-canvas`) with a strong hairline,
 * 44 px tall, 12 px corners. Focus tints the edge and adds a soft ring in the signal colour; an invalid field
 * (`aria-invalid`) takes the error colour.
 */
export const fieldClasses =
  "bg-canvas border-line-2 text-fg placeholder:text-fg-3 w-full min-w-0 rounded-lg border px-3.5 text-base font-medium transition-[border-color,box-shadow] duration-150 outline-none focus-visible:border-[color-mix(in_srgb,var(--signal),transparent_30%)] focus-visible:shadow-[0_0_0_4px_color-mix(in_srgb,var(--signal),transparent_88%)] disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-err aria-invalid:focus-visible:shadow-[0_0_0_4px_color-mix(in_srgb,var(--err),transparent_85%)]";

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return <input type={type} data-slot="input" className={cn(fieldClasses, "flex h-11 py-1 file:text-fg file:border-0 file:bg-transparent file:font-semibold", className)} {...props} />;
}

export { Input };
