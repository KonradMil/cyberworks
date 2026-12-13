import Link from "next/link";
import { notFound } from "next/navigation";
import { SourceStatusBadge } from "@/components/panel/badges";
import { Time } from "@/components/panel/time";
import { PageContainer } from "@/components/shell/app-shell";
import { RevokeKey, RotateKey } from "@/components/sources/key-actions";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Panel, PanelFact, PanelFoot, PanelRows } from "@/components/world/panel";
import { t } from "@/i18n";
import { formatNumber } from "@/lib/format";
import { requireOperator } from "@/server/auth/session";
import { ingestBaseUrl } from "@/server/panel/base-url";
import { getSource, type SourceKeyView } from "@/server/queries/sources";

export const metadata = { title: t.sources.title };

const text = t.sources.detail;

function keyState(k: SourceKeyView): keyof typeof text.keyState {
  if (k.revokedAt) return "revoked";
  if (!k.active) return "expired";
  return k.expiresAt ? "expiring" : "active";
}
const KEY_VARIANT = { active: "ok", expiring: "warn", expired: "default", revoked: "outline" } as const;

/** `/zrodla/<id>` – status facts, keys (prefix only) with rotate / revoke. */
export default async function SourcePage({ params }: { params: Promise<{ id: string }> }) {
  await requireOperator();
  const { id } = await params;
  const now = new Date();
  const source = await getSource(id, now);
  if (!source) notFound();
  const internal = source.status === "internal";
  const baseUrl = await ingestBaseUrl();

  return (
    <PageContainer
      title={source.name}
      crumbs={[{ label: text.crumb, href: "/zrodla" }, { label: source.name }]}
      description={<SourceStatusBadge status={source.status} />}
      actions={internal ? null : <RotateKey sourceId={source.id} sourceName={source.name} baseUrl={baseUrl} />}
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Panel title={text.facts} flush>
          <PanelRows>
            <PanelFact label={t.sources.columns.kind} value={t.panel.sourceKind[source.kind]} />
            <PanelFact label={t.sources.columns.environment} value={source.environment} />
            <PanelFact label={t.sources.columns.lastSeen} value={<Time at={source.lastSeenAt} short />} />
            <PanelFact label={text.expectedInterval} value={text.intervalValue(source.expectedIntervalSeconds)} />
            <PanelFact label={t.sources.columns.version} value={source.agentVersion ?? t.panel.empty} />
            <PanelFact label={t.sources.columns.dropped} value={formatNumber(source.droppedTotal)} />
            <PanelFact label={text.createdAt} value={<Time at={source.createdAt} short />} />
          </PanelRows>
          <PanelFoot>
            <Link href={`/zdarzenia?zrodlo=${source.id}`} className="text-fg-2 hover:text-fg no-underline hover:underline">
              {text.events}
            </Link>
          </PanelFoot>
        </Panel>
        <Panel title={text.keys} count={source.keys.length} flush>
          {internal ? (
            <div className="p-[18px]">
              <Alert variant="info">{text.internal}</Alert>
            </div>
          ) : source.keys.length === 0 ? (
            <p className="text-fg-2 m-0 px-[18px] py-4">{text.keysEmpty}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{text.keyColumns.prefix}</TableHead>
                  <TableHead>{text.keyColumns.created}</TableHead>
                  <TableHead>{text.keyColumns.expires}</TableHead>
                  <TableHead>{text.keyColumns.state}</TableHead>
                  <TableHead>
                    <span className="sr-only">{text.revoke}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {source.keys.map((k) => {
                  const state = keyState(k);
                  return (
                    <TableRow key={k.id}>
                      <TableCell className="font-mono text-sm">{k.prefix}…</TableCell>
                      <TableCell className="text-fg-2 text-sm whitespace-nowrap">
                        <Time at={k.createdAt} short />
                      </TableCell>
                      <TableCell className="text-fg-2 text-sm whitespace-nowrap">
                        {k.expiresAt ? <Time at={k.expiresAt} short /> : t.panel.empty}
                      </TableCell>
                      <TableCell>
                        <Badge variant={KEY_VARIANT[state]}>{text.keyState[state]}</Badge>
                      </TableCell>
                      <TableCell className="text-right">{k.revokedAt ? null : <RevokeKey keyId={k.id} prefix={k.prefix} />}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </Panel>
      </div>
    </PageContainer>
  );
}
