import { PageContainer } from "@/components/shell/app-shell";
import { DeleteRecipient } from "@/components/settings/delete-recipient";
import { IpListForm } from "@/components/settings/ip-list-form";
import { RecipientDialog } from "@/components/settings/recipient-dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Panel } from "@/components/world/panel";
import { t } from "@/i18n";
import { requireOperator } from "@/server/auth/session";
import { getIpLists, listRecipients } from "@/server/queries/settings";

export const metadata = { title: t.settings.title };

const text = t.settings;
const CHANNELS = ["emailAll", "smsCritical", "digest"] as const;

/** `/ustawienia` – notification recipients, the tunnel server's and the allowed addresses. */
export default async function SettingsPage() {
  await requireOperator();
  const [recipients, ipLists] = await Promise.all([listRecipients(), getIpLists()]);
  return (
    <PageContainer title={text.title} description={text.lead}>
      <Panel title={text.recipients.title} description={text.recipients.description} count={recipients.length} flush aside={<RecipientDialog />}>
        {recipients.length === 0 ? (
          <p className="text-fg-2 m-0 px-[18px] py-4">{text.recipients.empty}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{text.recipients.columns.name}</TableHead>
                <TableHead>{text.recipients.columns.email}</TableHead>
                <TableHead>{text.recipients.columns.phone}</TableHead>
                <TableHead>{text.recipients.columns.channels}</TableHead>
                <TableHead>
                  <span className="sr-only">{text.recipients.edit}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {recipients.map((r) => {
                const channels = CHANNELS.filter((c) => r[c]).map((c) => text.recipients.channels[c]);
                return (
                  <TableRow key={r.id}>
                    <TableCell className="font-semibold break-words">{r.name}</TableCell>
                    <TableCell className="text-fg-2 text-sm break-all">{r.email ?? t.panel.empty}</TableCell>
                    <TableCell className="text-fg-2 text-sm whitespace-nowrap">{r.phone ?? t.panel.empty}</TableCell>
                    <TableCell className="text-fg-2 text-sm">{channels.length > 0 ? channels.join(", ") : text.recipients.noChannels}</TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      <RecipientDialog recipient={r} />
                      <DeleteRecipient id={r.id} name={r.name} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Panel>
      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <IpListForm setting="tunnelIps" entries={ipLists.tunnelIps} />
        <IpListForm setting="allowedIps" entries={ipLists.allowedIps} />
      </div>
    </PageContainer>
  );
}
