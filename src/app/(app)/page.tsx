import Link from "next/link";
import { NotifyBanner } from "@/components/overview/notify-banner";
import { SeverityTiles } from "@/components/overview/severity-tiles";
import { SourceList } from "@/components/overview/source-list";
import { TopIps } from "@/components/overview/top-ips";
import { TrafficChart } from "@/components/overview/traffic-chart";
import { PageContainer } from "@/components/shell/app-shell";
import { PageSection } from "@/components/shell/page-header";
import { Panel } from "@/components/world/panel";
import { t } from "@/i18n";
import { requireOperator } from "@/server/auth/session";
import { loadNotifyState } from "@/server/ops/notify-state";
import { openAlertsBySeverity } from "@/server/queries/alerts";
import { topIps, trafficByHour } from "@/server/queries/overview";
import { listSources } from "@/server/queries/sources";

export const metadata = { title: t.overview.title };

/** `/` – „Przegląd”: a banner when notification fails, open alerts by severity, source status, 24 h traffic, most active addresses. */
export default async function OverviewPage() {
  // Every panel page and server action checks itself: layouts do not re-run on client-side navigation.
  await requireOperator();
  const now = new Date();
  const [counts, sources, hours, ips, notify] = await Promise.all([
    openAlertsBySeverity(),
    listSources(now),
    trafficByHour(now),
    topIps(now),
    loadNotifyState(now),
  ]);
  const external = sources.filter((s) => s.status !== "internal");
  const linkClass = "text-fg-2 hover:text-fg text-sm font-semibold no-underline hover:underline";
  return (
    <PageContainer title={t.overview.title} description={t.overview.lead}>
      <NotifyBanner state={notify} />
      <PageSection
        id="open-alerts"
        title={t.overview.openAlerts}
        end={
          <Link href="/alarmy" className={linkClass}>
            {t.overview.openAlertsLink}
          </Link>
        }
      >
        <SeverityTiles counts={counts} />
      </PageSection>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Panel title={t.overview.traffic.title} description={t.overview.traffic.description}>
          <TrafficChart hours={hours} />
        </Panel>
        <Panel
          title={t.overview.sources}
          count={external.length}
          flush
          aside={
            <Link href="/zrodla" className={linkClass}>
              {t.overview.sourcesLink}
            </Link>
          }
        >
          <SourceList sources={external} />
        </Panel>
      </div>
      <Panel title={t.overview.topIps.title} flush className="mt-5">
        <TopIps rows={ips} />
      </Panel>
    </PageContainer>
  );
}
