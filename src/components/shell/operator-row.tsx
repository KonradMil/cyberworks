import { t } from "@/i18n";
import { Avatar } from "./avatar";

export interface ShellOperator {
  id: string;
  name: string;
}

/** The rail's foot (docs/design/noc.html `.rail-foot`): avatar, name and role of the signed-in operator. */
export function OperatorRow({ operator }: { operator: ShellOperator }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5 px-1">
      <Avatar name={operator.name} seed={operator.id} className="size-[34px]" />
      <span className="min-w-0 flex-1 leading-tight">
        <b className="block truncate font-semibold">{operator.name}</b>
        <span className="text-fg-3 block truncate text-xs">{t.shellUi.operator.role}</span>
      </span>
    </div>
  );
}
