import { PageHeader, type Crumb } from "./page-header";
import { RailShell } from "./rail-shell";
import type { ShellOperator } from "./user-menu";

/**
 * Application frame (the shared mikroapps "Noc" shell): the rail on the left (`RailShell`: brand, the panel's screens,
 * the operator) and the content beside it. Pages wrap themselves in `<PageContainer>`.
 * `operator` is the signed-in operator (`requireOperator()` in src/app/(app)/layout.tsx).
 */
export function AppShell({ operator, portalAccount, children }: { operator: ShellOperator; portalAccount: string; children: React.ReactNode }) {
  return (
    <RailShell operator={operator} portalAccount={portalAccount}>
      {children}
    </RailShell>
  );
}

/**
 * Centered, padded content column (docs/design/noc.html `.page`): the Noc page head (crumbs, title, lead, actions) and
 * the content under it.
 */
export function PageContainer({
  title,
  description,
  crumbs,
  actions,
  children,
}: {
  title: string;
  description?: React.ReactNode;
  crumbs?: Crumb[];
  actions?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="rail:px-10 rail:pt-9 mx-auto w-full max-w-[1240px] px-4 pt-6 pb-16">
      <PageHeader title={title} description={description} crumbs={crumbs} actions={actions} />
      {children}
    </div>
  );
}
