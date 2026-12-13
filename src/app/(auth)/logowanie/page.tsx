import { redirect } from "next/navigation";
import { signInUrl } from "@/server/auth/session";

/** `/logowanie`: a stable entry point that starts the sign-in through mikroapps (OIDC). */
export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { returnTo } = await searchParams;
  redirect(signInUrl(typeof returnTo === "string" ? returnTo : undefined));
}
