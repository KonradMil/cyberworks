/** A GET filter form in one row above a list (works without JavaScript): fields, then „apply” and „reset”. */
import Link from "next/link";
import { Button } from "@/components/ui/button";

export function FilterBar({
  action,
  label,
  applyLabel,
  resetLabel,
  children,
}: {
  action: string;
  label: string;
  applyLabel: string;
  resetLabel?: string;
  children: React.ReactNode;
}) {
  return (
    <form method="get" action={action} aria-label={label} className="bg-surface border-line mb-5 flex flex-wrap items-end gap-3 rounded-xl border p-[18px]">
      {children}
      <div className="flex gap-2">
        <Button type="submit">{applyLabel}</Button>
        {resetLabel ? (
          <Button asChild variant="ghost">
            <Link href={action}>{resetLabel}</Link>
          </Button>
        ) : null}
      </div>
    </form>
  );
}
