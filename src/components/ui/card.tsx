import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Noc card (docs/design/noc.html `.card`): the raised graphite surface, a hairline edge, 18 px corners. A head
 * (`CardHeader`: title, an optional quiet subline, controls pushed right with `ml-auto`) sits on a hairline over the
 * body (`CardContent`, 18 px padding). Tables and row lists go straight into the card, without CardContent.
 */
function Card({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card" className={cn("bg-surface text-fg border-line flex min-w-0 flex-col overflow-hidden rounded-xl border", className)} {...props} />;
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card-header" className={cn("border-line flex min-h-14 flex-wrap items-center gap-x-2.5 gap-y-1 border-b px-[18px] py-3", className)} {...props} />;
}

function CardTitle({ className, ...props }: React.ComponentProps<"h3">) {
  return <h3 data-slot="card-title" className={cn("m-0 text-base leading-6 font-semibold", className)} {...props} />;
}

function CardDescription({ className, ...props }: React.ComponentProps<"p">) {
  return <p data-slot="card-description" className={cn("text-fg-3 m-0 text-sm", className)} {...props} />;
}

/** Controls at the right end of a card head. */
function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card-action" className={cn("ml-auto flex items-center gap-2", className)} {...props} />;
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card-content" className={cn("p-[18px]", className)} {...props} />;
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn("border-line flex items-center justify-end gap-2.5 border-t bg-wash px-[18px] py-3.5", className)}
      {...props}
    />
  );
}

export { Card, CardHeader, CardTitle, CardDescription, CardAction, CardContent, CardFooter };
