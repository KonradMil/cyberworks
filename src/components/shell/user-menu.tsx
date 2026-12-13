"use client";

import { useRef } from "react";
import { ExternalLink, LogOut, MoreHorizontal, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { t } from "@/i18n";
import { Avatar } from "./avatar";

/** The signed-in operator as the shell shows them (`id` = mikroapps `sub`, the avatar's colour seed). */
export interface ShellOperator {
  id: string;
  name: string;
}

/**
 * The operator's menu (the portal's account menu, KanbanWorks pattern): the mikroapps account and sign out. Protocol
 * endpoints are plain `<a>` (no prefetch); "Wyloguj" is a POST form (RP-initiated logout at mikroapps).
 * `row`: the rail's foot – avatar, name and role with a "…" button (docs/design/noc.html `.rail-foot`); `avatar`: just
 * the avatar as the trigger (mobile top bar).
 */
export function UserMenu({
  operator,
  portalAccount,
  variant = "avatar",
}: {
  operator: ShellOperator;
  portalAccount: string;
  variant?: "avatar" | "row";
}) {
  const logoutForm = useRef<HTMLFormElement>(null);
  const role = t.shellUi.operator.role;
  const label = `${t.auth.userMenu}: ${operator.name}`;
  const menu = (
    <DropdownMenuContent align={variant === "row" ? "start" : "end"} side={variant === "row" ? "top" : "bottom"} collisionPadding={8} className="w-64">
      <DropdownMenuLabel className="text-fg font-normal tracking-normal normal-case">
        <span className="block truncate text-base font-semibold">{operator.name}</span>
        <span className="text-fg-3 block truncate text-xs">{role}</span>
      </DropdownMenuLabel>
      <DropdownMenuSeparator />
      <DropdownMenuItem asChild>
        <a href={portalAccount}>
          <UserRound />
          {t.auth.portalAccount}
          <ExternalLink className="ml-auto size-3.5" />
        </a>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => logoutForm.current?.requestSubmit()}>
        <LogOut />
        {t.auth.logout}
      </DropdownMenuItem>
    </DropdownMenuContent>
  );
  return (
    <>
      {variant === "row" ? (
        <div className="flex min-w-0 items-center gap-2.5 px-1">
          <Avatar name={operator.name} seed={operator.id} className="size-[34px]" />
          <span className="min-w-0 flex-1 leading-tight">
            <b className="block truncate font-semibold">{operator.name}</b>
            <span className="text-fg-3 block truncate text-xs">{role}</span>
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label={label}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            {menu}
          </DropdownMenu>
        </div>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className="inline-grid cursor-pointer place-items-center rounded-full" aria-label={label}>
              <Avatar name={operator.name} seed={operator.id} />
            </button>
          </DropdownMenuTrigger>
          {menu}
        </DropdownMenu>
      )}
      <form ref={logoutForm} action="/api/auth/logout" method="post" className="hidden" aria-hidden />
    </>
  );
}
