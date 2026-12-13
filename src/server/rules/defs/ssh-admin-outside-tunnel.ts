/**
 * Spec §7b/§8: a successful admin SSH login (`ssh.login.success`; client SFTP is `ssh.sftp.login.*`) from an address
 * outside `tunnelIps` is critical. Off while `tunnelIps` is empty (the tunnel is not set up yet). Logins without an
 * IP cannot be judged and are skipped. `allowedIps` does not exempt anything here: admin SSH must come through the
 * tunnel, even from an address trusted by the other rules.
 */
import { z } from "zod";
import { t } from "@/i18n";
import { compileIpList } from "../ip-list";
import { ipKey } from "../keys";
import type { Finding, RuleDef } from "../types";
import { groupBy, refsOf, sourceIdsOf, windowMinutesSchema } from "../util";

const paramsSchema = z.object({ windowMinutes: windowMinutesSchema });
type Params = z.infer<typeof paramsSchema>;
const text = t.rules.defs["ssh-admin-outside-tunnel"];

export const sshAdminOutsideTunnel: RuleDef<Params> = {
  id: "ssh-admin-outside-tunnel",
  severity: "critical",
  defaults: { windowMinutes: 10 },
  paramsSchema,
  kinds: ["ssh.login.success"],
  windowMinutes: (p) => p.windowMinutes,
  evaluate({ events, settings }) {
    if (settings.tunnelIps.length === 0) return [];
    const tunnel = compileIpList(settings.tunnelIps);
    const outside = events.filter((e) => e.ip && !tunnel(e.ip));
    const findings: Finding[] = [];
    for (const [ip, group] of groupBy(outside, (e) => e.ip)) {
      const v = { ip, account: group.at(-1)!.actorName ?? t.rules.unknownAccount };
      findings.push({
        groupKey: ipKey(ip),
        title: text.title(v),
        reason: text.reason(v),
        severity: "critical",
        eventRefs: refsOf(group),
        eventCount: group.length,
        sourceIds: sourceIdsOf(group),
      });
    }
    return findings;
  },
};
