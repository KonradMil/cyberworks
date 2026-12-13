import Link from "next/link";
import { AlertStateBadge, SeverityBadge } from "@/components/panel/badges";
import { Field, NATIVE_SELECT } from "@/components/panel/field";
import { FilterBar } from "@/components/panel/filter-bar";
import { ruleName } from "@/components/panel/rule-name";
import { Time } from "@/components/panel/time";
import { PageContainer } from "@/components/shell/app-shell";
import { Alert } from "@/components/ui/alert";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Panel } from "@/components/world/panel";
import type { AlertState, Severity } from "@/db/schema";
import { t } from "@/i18n";
import { formatNumber } from "@/lib/format";
import { requireOperator } from "@/server/auth/session";
import { SEVERITIES } from "@/server/ingest/contract";
import { ALERT_STATES, ALERTS_LIST_LIMIT, listAlerts } from "@/server/queries/alerts";

export const metadata = { title: t.alerts.list.title };

const text = t.alerts.list;
type StateFilter = AlertState | "active" | "all";
const STATE_FILTERS: readonly StateFilter[] = ["active", ...ALERT_STATES, "all"];

function one(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/** `/alarmy` – alerts filtered by state (`?stan=`) and severity (`?waga=`). */
export default async function AlertsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireOperator();
  const params = await searchParams;
  const stateParam = one(params.stan);
  const severityParam = one(params.waga);
  const state = (STATE_FILTERS as readonly string[]).includes(stateParam ?? "") ? (stateParam as StateFilter) : "active";
  const severity = (SEVERITIES as readonly string[]).includes(severityParam ?? "") ? (severityParam as Severity) : undefined;
  const rows = await listAlerts({ state, severity });
  const stateLabel = (s: StateFilter) => (s === "active" ? text.stateActive : s === "all" ? text.stateAll : t.panel.alertState[s]);

  return (
    <PageContainer title={text.title} description={text.lead}>
      <FilterBar action="/alarmy" label={text.title} applyLabel={text.apply}>
        <Field id="f-state" label={text.filterState} className="w-full sm:w-56">
          <select id="f-state" name="stan" defaultValue={state} className={NATIVE_SELECT}>
            {STATE_FILTERS.map((s) => (
              <option key={s} value={s}>
                {stateLabel(s)}
              </option>
            ))}
          </select>
        </Field>
        <Field id="f-severity" label={text.filterSeverity} className="w-full sm:w-56">
          <select id="f-severity" name="waga" defaultValue={severity ?? ""} className={NATIVE_SELECT}>
            <option value="">{text.severityAll}</option>
            {[...SEVERITIES].reverse().map((s) => (
              <option key={s} value={s}>
                {t.panel.severity[s]}
              </option>
            ))}
          </select>
        </Field>
      </FilterBar>
      <Panel title={text.title} count={rows.length} flush>
        {rows.length === 0 ? (
          <p className="text-fg-2 m-0 px-[18px] py-4">{text.empty}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{text.columns.title}</TableHead>
                <TableHead>{text.columns.severity}</TableHead>
                <TableHead>{text.columns.state}</TableHead>
                <TableHead className="text-right">{text.columns.events}</TableHead>
                <TableHead>{text.columns.lastSeen}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((a) => (
                <TableRow key={a.id}>
                  <TableCell className="max-w-[460px]">
                    <Link href={`/alarmy/${a.id}`} className="text-fg font-semibold break-words no-underline hover:underline">
                      {a.title}
                    </Link>
                    <span className="text-fg-3 block text-sm">
                      {ruleName(a.ruleId)}
                    </span>
                  </TableCell>
                  <TableCell>
                    <SeverityBadge severity={a.severity} />
                  </TableCell>
                  <TableCell>
                    <AlertStateBadge state={a.state} />
                  </TableCell>
                  <TableCell className="text-right">{formatNumber(a.eventCount)}</TableCell>
                  <TableCell className="text-fg-2 text-sm whitespace-nowrap">
                    <Time at={a.lastSeenAt} short />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Panel>
      {rows.length >= ALERTS_LIST_LIMIT ? (
        <Alert variant="info" className="mt-4">
          {text.limited(ALERTS_LIST_LIMIT)}
        </Alert>
      ) : null}
    </PageContainer>
  );
}
