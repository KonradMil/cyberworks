/** A labelled form field: label, control, optional hint and error (linked through `aria-describedby`). */
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

export function Field({
  id,
  label,
  hint,
  error,
  className,
  children,
}: {
  id: string;
  label: string;
  hint?: React.ReactNode;
  error?: string | null;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("grid min-w-0 gap-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? (
        <p id={`${id}-hint`} className="text-fg-3 m-0 text-sm">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="text-err-text m-0 text-sm font-semibold">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** `aria-describedby` for a field's hint and error ids. */
export function describedBy(id: string, hint: boolean, error: boolean): string | undefined {
  const ids = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean);
  return ids.length > 0 ? ids.join(" ") : undefined;
}

/** Native `<select>` in the Noc field face (GET filter forms work without JavaScript). */
export const NATIVE_SELECT =
  "bg-canvas border-line-2 text-fg h-11 w-full min-w-0 cursor-pointer rounded-lg border px-3 text-base font-medium outline-none transition-[border-color,box-shadow] duration-150 focus-visible:border-[color-mix(in_srgb,var(--signal),transparent_30%)] focus-visible:shadow-[0_0_0_4px_color-mix(in_srgb,var(--signal),transparent_88%)]";
