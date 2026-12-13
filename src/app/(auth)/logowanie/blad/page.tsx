import type { Metadata } from "next";
import { AuthCard } from "@/components/auth/auth-card";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { portalLink } from "@/server/auth/config";
import { SIGN_IN_ERROR_CODES, type SignInErrorCode } from "@/server/auth/sign-in";

export const metadata: Metadata = { title: t.auth.signInError.title };

/** Friendly page for every sign-in error (codes from `completeSignIn`; details only in the server log). */
export default async function SignInErrorPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { kod } = await searchParams;
  const code: SignInErrorCode = SIGN_IN_ERROR_CODES.includes(kod as SignInErrorCode) ? (kod as SignInErrorCode) : "failed";
  const m = t.auth.signInError;
  return (
    <AuthCard
      title={m.title}
      description={m[code]}
      footer={
        <>
          {/* Plain links: protocol endpoints must not be prefetched. */}
          <Button asChild>
            <a href="/api/auth/login">{m.retry}</a>
          </Button>
          <Button asChild variant="outline">
            <a href={portalLink("home")}>{m.toPortal}</a>
          </Button>
        </>
      }
    />
  );
}
