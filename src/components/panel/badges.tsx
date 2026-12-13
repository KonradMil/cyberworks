/** Status pills of the panel: alert severity and state, source status. Labels from `t.panel`. */
import { Badge } from "@/components/ui/badge";
import type { AlertState, Severity } from "@/db/schema";
import { t } from "@/i18n";
import type { SourceStatus } from "@/server/queries/sources";

const SEVERITY_VARIANT = { info: "info", notice: "default", warning: "warn", critical: "err" } as const;

export function SeverityBadge({ severity }: { severity: Severity }) {
  return (
    <Badge variant={SEVERITY_VARIANT[severity]} dot>
      {t.panel.severity[severity]}
    </Badge>
  );
}

const STATE_VARIANT = { open: "signal", acknowledged: "info", closed: "default" } as const;

export function AlertStateBadge({ state }: { state: AlertState }) {
  return <Badge variant={STATE_VARIANT[state]}>{t.panel.alertState[state]}</Badge>;
}

const STATUS_VARIANT = { alive: "ok", silent: "err", dropping: "warn", internal: "default", disabled: "outline" } as const;

export function SourceStatusBadge({ status }: { status: SourceStatus }) {
  return (
    <Badge variant={STATUS_VARIANT[status]} dot>
      {t.panel.sourceStatus[status]}
    </Badge>
  );
}
