/**
 * The identity CyberWorks takes from a (validated) mikroapps ID token: `sub`, `sid`, display name and the company of
 * this sign-in. Everything else (e-mail included) is ignored – CyberWorks never stores e-mails.
 */
import { z } from "zod";
import { ORGANIZATION_CLAIM } from "./oidc";

export const ORG_ROLES = ["owner", "admin", "member"] as const;

const organizationSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(200),
  slug: z.string().trim().min(1).max(100),
  role: z.enum(ORG_ROLES),
});

const identitySchema = z.object({
  sub: z.string().min(1).max(255),
  sid: z.string().min(1).max(255),
  name: z.string().trim().min(1).max(200),
  [ORGANIZATION_CLAIM]: organizationSchema,
});

export interface Identity {
  sub: string;
  sid: string;
  name: string;
  organization: z.infer<typeof organizationSchema>;
}

export class MissingOrganizationError extends Error {
  constructor() {
    super("ID token has no (valid) organization claim");
    this.name = "MissingOrganizationError";
  }
}

export class InvalidIdentityError extends Error {
  constructor(detail: string) {
    super(`ID token claims are incomplete: ${detail}`);
    this.name = "InvalidIdentityError";
  }
}

export function identityFromClaims(claims: Record<string, unknown> | undefined): Identity {
  if (!claims) throw new InvalidIdentityError("no ID token");
  if (!organizationSchema.safeParse(claims[ORGANIZATION_CLAIM]).success) throw new MissingOrganizationError();
  const parsed = identitySchema.safeParse(claims);
  if (!parsed.success) throw new InvalidIdentityError(parsed.error.issues.map((i) => i.path.join(".")).join(", "));
  const c = parsed.data;
  return { sub: c.sub, sid: c.sid, name: c.name, organization: c[ORGANIZATION_CLAIM] };
}
