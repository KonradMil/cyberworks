import { AppShell } from "@/components/shell/app-shell";
import { portalLink } from "@/server/auth/config";
import { requireOperator } from "@/server/auth/session";

/** Every panel page: only signed-in operators (mikroapps sign-in + operator list); the shell shows who it is. */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await requireOperator();
  return (
    <AppShell operator={{ id: session.operator.subject, name: session.operator.name }} portalAccount={portalLink("account")}>
      {children}
    </AppShell>
  );
}
