import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/** tailwind-merge that knows the Noc theme additions (src/app/globals.css), so `cn()` resolves their conflicts. */
const twMerge = extendTailwindMerge({
  extend: {
    theme: { shadow: ["pop", "dialog"], ease: ["noc"], breakpoint: ["rail"] },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * A selected control (active segment, toggled filter chip, chosen zoom): raised on `surface-3` with a strong inner
 * hairline, like the active option of the Noc segmented control (docs/design/noc.html `.seg`).
 */
export const SELECTED_CONTROL = "bg-surface-3 text-fg font-semibold shadow-[inset_0_0_0_1px_var(--line-2)] hover:bg-surface-3 hover:text-fg";

/** The segmented control's track (docs/design/noc.html `.seg`) and one segment in it; the chosen one adds SELECTED_CONTROL. */
export const SEGMENTED = "bg-canvas border-line-2 inline-flex items-center gap-0.5 rounded-lg border p-[3px]";
export const SEGMENT =
  "text-fg-2 hover:text-fg inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-[9px] px-3 text-sm font-semibold whitespace-nowrap no-underline transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-signal";
