import { ruleName } from "@/components/panel/rule-name";
import { Time } from "@/components/panel/time";
import { DeleteMute } from "@/components/rules/delete-mute";
import { RuleForm } from "@/components/rules/rule-form";
import { PageContainer } from "@/components/shell/app-shell";
import { PageSection } from "@/components/shell/page-header";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Panel } from "@/components/world/panel";
import { t } from "@/i18n";
import { requireOperator } from "@/server/auth/session";
import { listActiveMutes, listRules } from "@/server/queries/rules";

export const metadata = { title: t.rules.panel.title };

const text = t.rules.panel;

/** `/reguly` – each rule's switch and thresholds; the active mutes with delete. */
export default async function RulesPage() {
  await requireOperator();
  const [rules, mutes] = await Promise.all([listRules(), listActiveMutes()]);
  return (
    <PageContainer title={text.title} description={text.lead}>
      <Panel id="mutes" title={text.mutes} count={mutes.length} flush className="mb-11">
          {mutes.length === 0 ? (
            <p className="text-fg-2 m-0 px-[18px] py-4">{text.mutesEmpty}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{text.muteColumns.rule}</TableHead>
                  <TableHead>{text.muteColumns.key}</TableHead>
                  <TableHead>{text.muteColumns.until}</TableHead>
                  <TableHead>{text.muteColumns.reason}</TableHead>
                  <TableHead>{text.muteColumns.by}</TableHead>
                  <TableHead>
                    <span className="sr-only">{text.muteDelete}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {mutes.map((m) => (
                  <TableRow key={m.id}>
                    <TableCell className="text-sm">{ruleName(m.ruleId)}</TableCell>
                    <TableCell className="max-w-[220px] font-mono text-sm break-all">{m.groupKey}</TableCell>
                    <TableCell className="text-fg-2 text-sm whitespace-nowrap">{m.until ? <Time at={m.until} short /> : text.muteForever}</TableCell>
                    <TableCell className="max-w-[280px] text-sm break-words">{m.reason}</TableCell>
                    <TableCell className="text-fg-2 text-sm">{m.createdByName ?? m.createdBy}</TableCell>
                    <TableCell className="text-right">
                      <DeleteMute muteId={m.id} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
      </Panel>
      <PageSection id="rules" title={text.title} count={rules.length}>
        <div className="grid gap-4">
          {rules.map((r) => (
            <RuleForm key={r.id} rule={r} name={ruleName(r.id)} />
          ))}
        </div>
      </PageSection>
    </PageContainer>
  );
}
