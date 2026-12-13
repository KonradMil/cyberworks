import type { Metadata } from "next";
import { AuthCard } from "@/components/auth/auth-card";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { portalLink } from "@/server/auth/config";

export const metadata: Metadata = { title: t.auth.signedOut.title };

/** After logout (the portal returns to `/?state=wylogowano`, see `unauthenticatedRedirect`): no automatic re-entry. */
export default function SignedOutPage() {
  const m = t.auth.signedOut;
  return (
    <AuthCard
      title={m.title}
      description={m.description}
      footer={
        <>
          {/* Plain link: protocol endpoints must not be prefetched. */}
          <Button asChild>
            <a href="/api/auth/login">{m.signIn}</a>
          </Button>
          <Button asChild variant="ghost">
            <a href={portalLink("home")}>{t.auth.backToPortal}</a>
          </Button>
        </>
      }
    />
  );
}
