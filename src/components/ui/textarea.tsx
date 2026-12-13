import * as React from "react";
import { cn } from "@/lib/utils";
import { fieldClasses } from "./input";

/** Multi-line Noc field: the same face as `Input`, growing with its content. */
function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return <textarea data-slot="textarea" className={cn(fieldClasses, "field-sizing-content flex min-h-24 py-2.5 leading-6", className)} {...props} />;
}

export { Textarea };
