import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import { t } from "@/i18n";
import type { NotifyState } from "@/server/ops/notify-state";

const LINK = "text-fg font-semibold underline underline-offset-2 hover:no-underline";

/** „Przegląd” banner when alerts are not reaching anyone (same conditions as `notify` in `GET /api/health`). */
export function NotifyBanner({ state }: { state: NotifyState }) {
  const text = t.overview.notifyProblem;
  if (state.staleAlertIds.length === 0 && !state.noEmailRecipient) return null;
  return (
    <Alert variant="err" className="mb-6">
      <p className="text-fg font-semibold">{text.title}</p>
      <ul className="mt-1 flex flex-col gap-1">
        {state.staleAlertIds.length > 0 ? (
          <li>
            {text.stale(state.staleAlertIds.length)}{" "}
            <Link href="/alarmy" className={LINK}>
              {text.staleLink}
            </Link>
          </li>
        ) : null}
        {state.noEmailRecipient ? (
          <li>
            {text.noEmailRecipient}{" "}
            <Link href="/ustawienia" className={LINK}>
              {text.noEmailRecipientLink}
            </Link>
          </li>
        ) : null}
      </ul>
    </Alert>
  );
}
