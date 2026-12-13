import { PageHeader, type Crumb } from "./page-header";
import { PLACEHOLDER_OPERATOR } from "./placeholder-operator";
import { RailShell } from "./rail-shell";

/**
 * Application frame (the shared mikroapps "Noc" shell): the rail on the left (`RailShell`: brand, the panel's screens,
 * the operator) and the content beside it. Pages wrap themselves in `<PageContainer>`.
 * The operator is a placeholder until sign-in exists (plan Task 5 passes the session's operator here).
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  return <RailShell operator={PLACEHOLDER_OPERATOR}>{children}</RailShell>;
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
