"use client";
/**
 * The signed-in frame (docs/design/noc.html, screen "W aplikacji"; the portal's RailShell with WatchWorks' content).
 * From the `rail` breakpoint (900 px): a sticky translucent rail on the left – the app's brand, the panel's screens,
 * and the operator at the foot. Below it: a top bar (menu, brand, avatar) and the same rail content in a left drawer
 * (Sheet: focus trapped, Esc and the scrim close it, closes on navigation).
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Menu } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { Brand } from "./brand";
import { activeNavKey, SHELL_NAV } from "./nav";
import { UserMenu, type ShellOperator } from "./user-menu";

const ROW =
  "text-fg-2 hover:bg-surface-2 hover:text-fg flex min-h-10 w-full cursor-pointer items-center gap-3 rounded-md px-2.5 py-[9px] text-left font-semibold no-underline transition-colors duration-150 aria-[current=page]:text-signal aria-[current=page]:bg-[color-mix(in_srgb,var(--signal),transparent_89%)] aria-[current=page]:shadow-[inset_2px_0_0_var(--signal)]";

export function RailShell({ operator, portalAccount, children }: { operator: ShellOperator; portalAccount: string; children: React.ReactNode }) {
  const pathname = usePathname() ?? "/";
  const [drawerOpen, setDrawerOpen] = useState(false);
  useEffect(() => setDrawerOpen(false), [pathname]);

  return (
    <>
      <a
        href="#tresc"
        className="bg-signal text-on-signal fixed top-2 left-2 z-[70] -translate-y-[200%] rounded-md px-3 py-2 font-semibold focus-visible:translate-y-0"
      >
        {t.shellUi.rail.skip}
      </a>
      <div className="rail:grid rail:grid-cols-[256px_minmax(0,1fr)] min-h-svh">
        <aside
          aria-label={t.shellUi.rail.label}
          className="rail:flex bg-glass border-line sticky top-0 z-30 hidden h-svh flex-col gap-1 overflow-y-auto border-r px-3 py-4 backdrop-blur-[20px]"
        >
          <RailContent operator={operator} portalAccount={portalAccount} pathname={pathname} />
        </aside>

        <header className="rail:hidden bg-glass-strong border-line sticky top-0 z-30 flex h-14 items-center gap-2 border-b px-3 backdrop-blur-[16px]">
          <Button variant="ghost" size="icon" aria-label={t.shellUi.rail.open} aria-expanded={drawerOpen} onClick={() => setDrawerOpen(true)} className="-ml-1">
            <Menu className="size-5" />
          </Button>
          <Brand compact />
          <span className="ml-auto inline-flex">
            <UserMenu operator={operator} portalAccount={portalAccount} variant="avatar" />
          </span>
        </header>
        <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
          <SheetContent side="left" className="gap-1 overflow-y-auto px-3 py-4">
            <SheetTitle className="sr-only">{t.shellUi.rail.menu}</SheetTitle>
            <SheetDescription className="sr-only">{t.shellUi.rail.label}</SheetDescription>
            <RailContent operator={operator} portalAccount={portalAccount} pathname={pathname} inDrawer onNavigate={() => setDrawerOpen(false)} />
          </SheetContent>
        </Sheet>

        <main id="tresc" tabIndex={-1} className="flex min-w-0 flex-col outline-none">
          {children}
        </main>
      </div>
    </>
  );
}

function RailContent({
  operator,
  portalAccount,
  pathname,
  inDrawer = false,
  onNavigate,
}: {
  operator: ShellOperator;
  portalAccount: string;
  pathname: string;
  inDrawer?: boolean;
  onNavigate?: () => void;
}) {
  const current = activeNavKey(pathname);
  return (
    <>
      <Brand className={cn("px-2 pt-0.5 pb-3.5", inDrawer && "pr-12")} />
      <nav aria-label={t.shellUi.rail.label} className="flex flex-col gap-0.5">
        {SHELL_NAV.map(({ key, href, icon: Icon }) => (
          <Link key={key} href={href} onClick={onNavigate} aria-current={key === current ? "page" : undefined} className={ROW}>
            <Icon className="size-[18px] flex-none" aria-hidden />
            <span className="min-w-0 truncate">{t.shellUi.rail.nav[key]}</span>
          </Link>
        ))}
      </nav>
      <div className="border-line mt-auto flex flex-col gap-2 border-t pt-3.5">
        <UserMenu operator={operator} portalAccount={portalAccount} variant="row" />
        <p className="text-fg-3 px-2.5 text-xs leading-snug">
          {t.shellUi.geoAttribution.lead}{" "}
          <a href={t.shellUi.geoAttribution.href} className="text-fg-2 hover:text-fg underline underline-offset-2" target="_blank" rel="noopener">
            {t.shellUi.geoAttribution.link}
          </a>{" "}
          {t.shellUi.geoAttribution.license}
        </p>
      </div>
    </>
  );
}
