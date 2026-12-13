import { Activity, BellRing, LayoutDashboard, ListFilter, Server, Settings, type LucideIcon } from "lucide-react";
import { t } from "@/i18n";

export type NavKey = keyof typeof t.shellUi.rail.nav;

export interface NavItem {
  key: NavKey;
  href: string;
  icon: LucideIcon;
  exact?: boolean;
}

/** The rail's entries in order: the panel's screens (spec §10). */
export const SHELL_NAV: ReadonlyArray<NavItem> = [
  { key: "overview", href: "/", icon: LayoutDashboard, exact: true },
  { key: "alerts", href: "/alarmy", icon: BellRing },
  { key: "events", href: "/zdarzenia", icon: Activity },
  { key: "sources", href: "/zrodla", icon: Server },
  { key: "rules", href: "/reguly", icon: ListFilter },
  { key: "settings", href: "/ustawienia", icon: Settings },
];

export function isActive(pathname: string, href: string, exact?: boolean) {
  return exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
}

/** The one rail entry to highlight for a path, or null. */
export function activeNavKey(pathname: string): NavKey | null {
  for (const item of SHELL_NAV) {
    if (isActive(pathname, item.href, item.exact)) return item.key;
  }
  return null;
}
