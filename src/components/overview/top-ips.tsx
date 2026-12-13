/** The most active addresses of the last 24 h; each address opens „Zdarzenia” filtered by it. */
import { IpLink } from "@/components/events/ip-link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { t } from "@/i18n";
import { formatNumber } from "@/lib/format";
import type { ActiveIp } from "@/server/queries/overview";

const text = t.overview.topIps;

export function TopIps({ rows }: { rows: ActiveIp[] }) {
  if (rows.length === 0) return <p className="text-fg-2 m-0 px-[18px] py-4">{text.empty}</p>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{text.ip}</TableHead>
          <TableHead className="text-right">{text.requests}</TableHead>
          <TableHead className="text-right">{text.errors4xx}</TableHead>
          <TableHead className="text-right">{text.events}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.ip}>
            <TableCell>
              <IpLink ip={r.ip} />
            </TableCell>
            <TableCell className="text-right">{formatNumber(r.requests)}</TableCell>
            <TableCell className="text-right">{formatNumber(r.errors4xx)}</TableCell>
            <TableCell className="text-right">{formatNumber(r.events)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
