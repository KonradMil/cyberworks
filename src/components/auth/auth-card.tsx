import { BrandMark } from "@/components/shell/brand";
import { t } from "@/i18n";

/**
 * The signed-out pages (signed out, sign-in errors, no access) in Noc: the app's glowing mark and name above
 * one panel – the title, a lead, the content and the actions (full width on phones).
 */
export function AuthCard({
  title,
  description,
  children,
  footer,
}: {
  title: string;
  description?: React.ReactNode;
  children?: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <div className="flex w-full max-w-[440px] flex-col gap-6">
      <span className="flex items-center gap-2.5 px-1">
        <BrandMark />
        <b className="text-xl font-bold tracking-[-0.02em]">{t.app.name}</b>
      </span>
      <section className="bg-surface border-line-2 shadow-dialog flex flex-col gap-5 rounded-2xl border p-6 sm:p-7">
        <header className="flex flex-col gap-2">
          <h1 className="m-0 text-[1.75rem] leading-tight font-bold tracking-[-0.03em]">{title}</h1>
          {description ? <div className="text-fg-2 text-base">{description}</div> : null}
        </header>
        {children ? <div className="grid gap-3">{children}</div> : null}
        {footer ? <div className="flex flex-wrap items-center gap-3 [&>a[data-slot=button]]:max-sm:w-full [&>button]:max-sm:w-full">{footer}</div> : null}
      </section>
    </div>
  );
}
