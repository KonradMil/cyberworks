/**
 * Events as a table: time (Warsaw), kind, severity, source, address (→ everything from it), account, target, and the
 * rest under a `<details>` per row. Everything a source sent is untrusted and rendered as plain text only.
 */
import { SeverityBadge } from "@/components/panel/badges";
import { Time } from "@/components/panel/time";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { t } from "@/i18n";
import type { EventListRow } from "@/server/queries/events";
import { IpLink } from "./ip-link";

const text = t.events;

/** A known operator by name (the subject stays under „Szczegóły”); otherwise the raw subject, key or system account. */
function actorOf(e: EventListRow): string | null {
  return e.operatorName ?? e.actorSub ?? (e.actorKey ? `${e.actorKey.slice(0, 12)}…` : null) ?? e.actorName;
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5">
      <dt className="text-fg-3 text-xs font-bold tracking-[0.08em] uppercase">{label}</dt>
      <dd className="m-0 min-w-0 text-sm break-all">{children}</dd>
    </div>
  );
}

export function EventTable({ rows, showSource = true }: { rows: EventListRow[]; showSource?: boolean }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{text.columns.time}</TableHead>
          <TableHead>{text.columns.kind}</TableHead>
          <TableHead>{text.columns.severity}</TableHead>
          {showSource ? <TableHead>{text.columns.source}</TableHead> : null}
          <TableHead>{text.columns.ip}</TableHead>
          <TableHead>{text.columns.actor}</TableHead>
          <TableHead>{text.columns.target}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((e) => (
          <TableRow key={`${e.sourceId}/${e.id}`} className="align-top">
            <TableCell className="text-sm whitespace-nowrap">
              <Time at={e.occurredAt} />
              <details className="mt-1">
                <summary className="text-fg-3 hover:text-fg cursor-pointer text-xs font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal">
                  {text.details}
                </summary>
                <dl className="mt-2 grid w-[min(360px,70vw)] gap-2 whitespace-normal">
                  <Detail label={text.detailLabels.received}>
                    <Time at={e.receivedAt} />
                  </Detail>
                  <Detail label={text.detailLabels.id}>{e.id}</Detail>
                  {e.country ? <Detail label={text.detailLabels.country}>{e.country}</Detail> : null}
                  {e.operatorName && e.actorSub ? <Detail label={text.detailLabels.subject}>{e.actorSub}</Detail> : null}
                  {e.actorKey ? <Detail label={text.columns.actor}>{e.actorKey}</Detail> : null}
                  {e.actorRole ? <Detail label={text.detailLabels.role}>{e.actorRole}</Detail> : null}
                  {e.actorName ? <Detail label={text.detailLabels.name}>{e.actorName}</Detail> : null}
                  {e.userAgent ? <Detail label={text.detailLabels.userAgent}>{e.userAgent}</Detail> : null}
                  {Object.keys(e.attributes).length > 0 ? (
                    <Detail label={text.detailLabels.attributes}>
                      <pre className="bg-canvas border-line m-0 max-h-60 overflow-auto rounded-sm border p-2 font-mono text-xs whitespace-pre-wrap">
                        {JSON.stringify(e.attributes, null, 2)}
                      </pre>
                    </Detail>
                  ) : null}
                </dl>
              </details>
            </TableCell>
            <TableCell className="font-mono text-sm">{e.kind}</TableCell>
            <TableCell>
              <SeverityBadge severity={e.severity} />
            </TableCell>
            {showSource ? <TableCell className="text-sm">{e.sourceName}</TableCell> : null}
            <TableCell>{e.ip ? <IpLink ip={e.ip} /> : <span className="text-fg-3">{t.panel.empty}</span>}</TableCell>
            <TableCell className="max-w-[200px] text-sm break-all">{actorOf(e) ?? <span className="text-fg-3">{t.panel.empty}</span>}</TableCell>
            <TableCell className="max-w-[260px] text-sm break-all">{e.target ?? <span className="text-fg-3">{t.panel.empty}</span>}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
