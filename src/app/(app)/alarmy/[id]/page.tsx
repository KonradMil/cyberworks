import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertActions } from "@/components/alerts/alert-actions";
import { EventTable } from "@/components/events/event-table";
import { IpLink } from "@/components/events/ip-link";
import { AlertStateBadge, SeverityBadge } from "@/components/panel/badges";
import { ruleName } from "@/components/panel/rule-name";
import { Time } from "@/components/panel/time";
import { PageContainer } from "@/components/shell/app-shell";
import { Alert } from "@/components/ui/alert";
import { Panel, PanelFact, PanelRow, PanelRows } from "@/components/world/panel";
import { t } from "@/i18n";
import { formatDateTime, formatNumber } from "@/lib/format";
import { requireOperator } from "@/server/auth/session";
import { getAlert } from "@/server/queries/alerts";

const text = t.alerts.detail;

export async function generateMetadata() {
  return { title: t.alerts.list.title };
}

/** `/alarmy/<id>` – reason, facts, event timeline (or its 90-day summary), Potwierdź / Zamknij / Wycisz. */
export default async function AlertPage({ params }: { params: Promise<{ id: string }> }) {
  await requireOperator();
  const { id } = await params;
  const detail = await getAlert(id);
  if (!detail) notFound();
  const { alert, events, linkedCount, summary, sourceNames, mutes, operatorNames } = detail;
  const who = (sub: string | null) => (sub ? (operatorNames[sub] ?? sub) : t.panel.empty);
  const summaryDate = (iso: string | null) => (iso ? formatDateTime(new Date(iso)) : t.panel.empty);

  return (
    <PageContainer
      title={alert.title}
      crumbs={[{ label: text.crumb, href: "/alarmy" }, { label: ruleName(alert.ruleId) }]}
      description={
        <span className="flex flex-wrap items-center gap-2">
          <SeverityBadge severity={alert.severity} />
          <AlertStateBadge state={alert.state} />
        </span>
      }
      actions={<AlertActions alertId={alert.id} state={alert.state} />}
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 content-start gap-5">
          <Panel title={text.reason}>
            <p className="m-0 text-[1.0625rem] leading-7 break-words">{alert.reason}</p>
          </Panel>
        </div>
        <div className="grid min-w-0 content-start gap-5">
          <Panel title={text.facts} flush>
            <PanelRows>
              <PanelFact label={text.rule} value={ruleName(alert.ruleId)} />
              <PanelFact label={text.groupKey} value={<span className="font-mono text-sm">{alert.groupKey}</span>} />
              <PanelFact label={text.firstSeen} value={<Time at={alert.firstSeenAt} short />} />
              <PanelFact label={text.lastSeen} value={<Time at={alert.lastSeenAt} short />} />
              <PanelFact label={text.eventCount} value={formatNumber(alert.eventCount)} />
              <PanelFact
                label={text.sources}
                value={
                  sourceNames.length > 0
                    ? sourceNames.map((s, i) => (
                        <span key={s.id}>
                          {i > 0 ? ", " : null}
                          <Link href={`/zrodla/${s.id}`} className="text-fg">
                            {s.name}
                          </Link>
                        </span>
                      ))
                    : t.panel.empty
                }
              />
              {alert.acknowledgedBy ? <PanelFact label={text.acknowledgedBy} value={who(alert.acknowledgedBy)} /> : null}
              {alert.closedBy ? <PanelFact label={text.closedBy} value={who(alert.closedBy)} /> : null}
            </PanelRows>
          </Panel>
          {alert.note ? (
            <Panel title={text.note}>
              <p className="m-0 whitespace-pre-wrap break-words">{alert.note}</p>
            </Panel>
          ) : null}
          {mutes.length > 0 ? (
            <Panel title={text.mutes} count={mutes.length} flush>
              <PanelRows>
                {mutes.map((m) => (
                  <PanelRow key={m.id} className="grid gap-1">
                    <span className="text-sm font-semibold">{m.until ? text.mutedUntil(formatDateTime(m.until)) : text.mutedForever}</span>
                    <span className="text-fg-2 text-sm break-words">{m.reason}</span>
                    <span className="text-fg-3 text-xs">{m.createdByName ?? m.createdBy}</span>
                  </PanelRow>
                ))}
              </PanelRows>
            </Panel>
          ) : null}
          {alert.state === "closed" ? <Alert variant="neutral">{t.alerts.detail.closeDescription}</Alert> : null}
        </div>
      </div>
      <div className="mt-5 grid gap-5">
          <Panel title={text.timeline} count={events.length} flush>
          {events.length > 0 && events.length < linkedCount ? (
            <p className="border-line text-fg-2 m-0 border-b px-[18px] py-2.5 text-sm">{text.timelineExpired(events.length, linkedCount)}</p>
          ) : null}
          {events.length > 0 ? (
            <EventTable rows={events} />
          ) : summary ? null : (
            <p className="text-fg-2 m-0 px-[18px] py-4">{text.timelineEmpty}</p>
          )}
        </Panel>
        {summary ? (
          <Panel title={text.summary} description={text.summaryRange(summaryDate(summary.firstAt), summaryDate(summary.lastAt))}>
            <div className="grid gap-5 sm:grid-cols-2">
              <div>
                <h3 className="text-fg-3 m-0 mb-2 text-xs font-bold tracking-[0.1em] uppercase">{text.summaryKinds}</h3>
                <ul className="m-0 grid list-none gap-1.5 p-0">
                  {Object.entries(summary.kinds)
                    .sort((a, b) => b[1] - a[1])
                    .map(([kind, count]) => (
                      <li key={kind} className="flex justify-between gap-3 text-sm">
                        <span className="font-mono break-all">{kind}</span>
                        <span className="tabular-nums">{formatNumber(count)}</span>
                      </li>
                    ))}
                </ul>
              </div>
              <div>
                <h3 className="text-fg-3 m-0 mb-2 text-xs font-bold tracking-[0.1em] uppercase">{text.summaryIps}</h3>
                <ul className="m-0 grid list-none gap-1.5 p-0">
                  {summary.ips.map((r) => (
                    <li key={r.ip} className="flex justify-between gap-3 text-sm">
                      <IpLink ip={r.ip} />
                      <span className="tabular-nums">{formatNumber(r.count)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </Panel>
        ) : null}
      </div>
    </PageContainer>
  );
}
