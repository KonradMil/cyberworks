import { AppShell } from "@/components/shell/app-shell";
import { portalLink } from "@/server/auth/config";
import { requireOperator } from "@/server/auth/session";

/**
 * Every panel page: only signed-in operators (mikroapps sign-in + operator list); the shell shows who it is.
 * The layout's check is NOT enough on its own (layouts are not re-executed on client-side navigation): every page and
 * every server action calls `requireOperator()` itself as well.
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await requireOperator();
  return (
    <AppShell operator={{ id: session.operator.subject, name: session.operator.name }} portalAccount={portalLink("account")}>
      {children}
    </AppShell>
  );
}
