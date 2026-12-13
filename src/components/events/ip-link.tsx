/** An address as a link to „Zdarzenia” filtered by it (spec §10: „wszystko od tego adresu”). Text only. */
import Link from "next/link";
import { t } from "@/i18n";

export function IpLink({ ip }: { ip: string }) {
  return (
    <Link
      href={`/zdarzenia?ip=${encodeURIComponent(ip)}`}
      title={t.events.filterByIp(ip)}
      className="text-fg font-mono text-sm whitespace-nowrap underline decoration-line-2 underline-offset-4 hover:decoration-current"
    >
      {ip}
    </Link>
  );
}
