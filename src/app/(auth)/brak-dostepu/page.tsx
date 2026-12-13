import type { Metadata } from "next";
import { AuthCard } from "@/components/auth/auth-card";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { portalLink } from "@/server/auth/config";

export const metadata: Metadata = { title: t.auth.noAccess.title };

/**
 * Signed in to mikroapps, but not admitted to the panel (other company or not on the operator list – no local session
 * was created). Deliberately generic: the page does not say which check failed. "Wyloguj" ends the portal session
 * too (the logout route takes the ID token from the short-lived denied cookie), so another account can be used.
 */
export default function NoAccessPage() {
  const m = t.auth.noAccess;
  return (
    <AuthCard
      title={m.title}
      description={m.description}
      footer={
        <>
          <form action="/api/auth/logout" method="post">
            <Button type="submit">{m.logout}</Button>
          </form>
          <Button asChild variant="ghost">
            <a href={portalLink("home")}>{t.auth.backToPortal}</a>
          </Button>
        </>
      }
    />
  );
}
