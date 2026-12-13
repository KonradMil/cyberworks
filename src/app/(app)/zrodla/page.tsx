import Link from "next/link";
import { SourceStatusBadge } from "@/components/panel/badges";
import { Time } from "@/components/panel/time";
import { PageContainer } from "@/components/shell/app-shell";
import { AddSource } from "@/components/sources/add-source";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Panel } from "@/components/world/panel";
import { t } from "@/i18n";
import { formatNumber } from "@/lib/format";
import { requireOperator } from "@/server/auth/session";
import { ingestBaseUrl } from "@/server/panel/base-url";
import { listSources } from "@/server/queries/sources";

export const metadata = { title: t.sources.title };

const text = t.sources;

/** `/zrodla` – sources with status, last report, version and dropped events; „Dodaj źródło”. */
export default async function SourcesPage() {
  await requireOperator();
  const [rows, baseUrl] = await Promise.all([listSources(), ingestBaseUrl()]);
  return (
    <PageContainer title={text.title} description={text.lead} actions={<AddSource baseUrl={baseUrl} />}>
      <Panel title={text.title} count={rows.length} flush>
        {rows.length === 0 ? (
          <p className="text-fg-2 m-0 px-[18px] py-4">{text.empty}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{text.columns.name}</TableHead>
                <TableHead>{text.columns.status}</TableHead>
                <TableHead>{text.columns.lastSeen}</TableHead>
                <TableHead>{text.columns.version}</TableHead>
                <TableHead className="text-right">{text.columns.dropped}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((s) => (
                <TableRow key={s.id}>
                  <TableCell>
                    <Link href={`/zrodla/${s.id}`} className="text-fg font-semibold break-all no-underline hover:underline">
                      {s.name}
                    </Link>
                    <span className="text-fg-3 block text-sm">
                      {t.panel.sourceKind[s.kind]} · {s.environment}
                    </span>
                  </TableCell>
                  <TableCell>
                    <SourceStatusBadge status={s.status} />
                  </TableCell>
                  <TableCell className="text-fg-2 text-sm whitespace-nowrap">
                    <Time at={s.lastSeenAt} short />
                  </TableCell>
                  <TableCell className="text-fg-2 font-mono text-sm break-all">{s.agentVersion ?? t.panel.empty}</TableCell>
                  <TableCell className="text-right">{formatNumber(s.droppedTotal)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Panel>
    </PageContainer>
  );
}
