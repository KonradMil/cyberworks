"use client";

import * as React from "react";
import { Command as CommandPrimitive } from "cmdk";
import { SearchIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";
import { DialogOverlay, DialogPortal } from "./dialog";

/**
 * Noc command list (cmdk, shadcn/ui API) and its dialog (docs/design/noc.html `.palette`): a 620 px panel near the
 * top of the screen, a large search field, grouped items (uppercase group heads) with the selected item on
 * `surface-3`, and a quiet footer with the keyboard hints. Used by the ⌘K palette (src/components/shell/command-palette.tsx).
 */
function Command({ className, ...props }: React.ComponentProps<typeof CommandPrimitive>) {
  return <CommandPrimitive data-slot="command" className={cn("text-fg flex h-full w-full flex-col overflow-hidden", className)} {...props} />;
}

function CommandDialog({
  title,
  description,
  children,
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root> & { title: string; description?: string; className?: string }) {
  return (
    <DialogPrimitive.Root {...props}>
      <DialogPortal>
        <DialogOverlay />
        <DialogPrimitive.Content
          data-slot="command-dialog"
          className={cn(
            "bg-surface border-line-2 shadow-dialog data-[state=open]:animate-noc-rise data-[state=closed]:animate-out data-[state=closed]:fade-out-0 fixed top-[10vh] left-1/2 z-50 w-[min(620px,calc(100%-2rem))] -translate-x-1/2 overflow-hidden rounded-xl border outline-none",
            className,
          )}
        >
          <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
          {description ? <DialogPrimitive.Description className="sr-only">{description}</DialogPrimitive.Description> : null}
          {children}
        </DialogPrimitive.Content>
      </DialogPortal>
    </DialogPrimitive.Root>
  );
}

function CommandInput({ className, end, ...props }: React.ComponentProps<typeof CommandPrimitive.Input> & { end?: React.ReactNode }) {
  return (
    <div data-slot="command-input-wrapper" className="border-line flex items-center gap-2.5 border-b px-4">
      <SearchIcon className="text-fg-3 size-[18px] shrink-0" aria-hidden />
      <CommandPrimitive.Input
        data-slot="command-input"
        className={cn("placeholder:text-fg-3 h-14 min-w-0 flex-1 bg-transparent text-[1.0625rem] outline-none focus-visible:outline-none disabled:opacity-50", className)}
        {...props}
      />
      {end}
    </div>
  );
}

function CommandList({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.List>) {
  return <CommandPrimitive.List data-slot="command-list" className={cn("max-h-[52vh] scroll-py-1.5 overflow-x-hidden overflow-y-auto p-1.5", className)} {...props} />;
}

function CommandEmpty({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.Empty>) {
  return <CommandPrimitive.Empty data-slot="command-empty" className={cn("text-fg-3 px-2.5 py-5 text-sm", className)} {...props} />;
}

function CommandGroup({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.Group>) {
  return (
    <CommandPrimitive.Group
      data-slot="command-group"
      className={cn(
        "[&_[cmdk-group-heading]]:text-fg-3 [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:pb-1.5 [&_[cmdk-group-heading]]:text-[0.6875rem] [&_[cmdk-group-heading]]:font-bold [&_[cmdk-group-heading]]:tracking-[0.12em] [&_[cmdk-group-heading]]:uppercase",
        className,
      )}
      {...props}
    />
  );
}

function CommandSeparator({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.Separator>) {
  return <CommandPrimitive.Separator data-slot="command-separator" className={cn("bg-line mx-1 my-1.5 h-px", className)} {...props} />;
}

function CommandItem({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      className={cn(
        "data-[selected=true]:bg-surface-3 flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2.5 py-2 text-base font-medium outline-none select-none data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

/** The quiet text at the right end of an item ("aplikacja", "narzędzie" …). */
function CommandHint({ className, ...props }: React.ComponentProps<"span">) {
  return <span data-slot="command-hint" className={cn("text-fg-3 ml-auto shrink-0 text-sm", className)} {...props} />;
}

/** An item's icon in a small graphite square (items without an app mark). */
function CommandIcon({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="command-icon"
      aria-hidden
      className={cn("bg-surface-2 border-line text-fg-2 grid size-7 shrink-0 place-items-center rounded-sm border [&_svg]:size-[15px]", className)}
      {...props}
    />
  );
}

function CommandFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="command-footer" className={cn("border-line text-fg-3 flex gap-3.5 border-t px-4 py-2.5 text-xs", className)} {...props} />;
}

/** A key cap (`⌘K`, `Esc`). */
function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return <kbd data-slot="kbd" className={cn("text-fg-3 border-line-2 rounded-[5px] border px-1.5 py-[3px] font-sans text-[0.6875rem] leading-none font-semibold", className)} {...props} />;
}

export { Command, CommandDialog, CommandEmpty, CommandFooter, CommandGroup, CommandHint, CommandIcon, CommandInput, CommandItem, CommandList, CommandSeparator, Kbd };
