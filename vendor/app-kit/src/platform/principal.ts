/**
 * Who an API request acts for (contract §2.1): token → operational tenant → local rights.
 *
 * The kit verifies the token and checks scopes; mapping the organization to the app's tenant and the person to a
 * local role is the app's (its tenancy rules and role model differ: owner/employee/reception, owner/member,
 * admin/member…). The app's resolver returns an object extending `BasePrincipal` and throws
 * `new ApiProblem(organizationUnavailable())` / `new ApiProblem(noAccess())` as the contract says.
 *
 * Effective rights = token scopes ∩ local role: a `user` token never sees more than the same person sees in the
 * panel; `service` (company API key) and `app` tokens act at company level, limited by their scopes only.
 */
import { ApiProblem, insufficientScope, invalidToken } from "./http";
import { InvalidTokenError, type AccessToken, type SubjectType, type TokenVerifier } from "./token";

export interface BasePrincipal {
  /** The app's own tenant / workspace id of the token's organization (operational – checked by the resolver). */
  tenantId: string;
  organizationId: string;
  subject: string;
  subjectType: SubjectType;
  clientId: string;
  scopes: ReadonlySet<string>;
  /** Local role of a `user`; null = company-level access (`service` / `app`). */
  role: string | null;
}

/** The app's mapping from a verified token to its principal (tenant lookup + local role). */
export type PrincipalResolver<P extends BasePrincipal> = (token: AccessToken) => Promise<P>;

const BEARER_RE = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/;
const JWT_BEARER_RE = /^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export function bearerToken(req: Request): string | null {
  const m = BEARER_RE.exec(req.headers.get("authorization") ?? "");
  return m ? m[1]! : null;
}

/**
 * Does the request carry a JWT (a platform token) rather than an app's own API key? For apps whose `/api/v1` is
 * shared with their own public API (KanbanWorks, SignWorks, TableWorks).
 */
export function hasPlatformBearer(req: Request): boolean {
  return JWT_BEARER_RE.test(req.headers.get("authorization") ?? "");
}

/** The verified token, or `ApiProblem(401 invalid_token)`; key outages propagate (answered as 500). */
export async function verifyRequestToken(req: Request, verifier: TokenVerifier): Promise<AccessToken> {
  const raw = bearerToken(req);
  if (!raw) throw new ApiProblem(invalidToken());
  try {
    return await verifier.verify(raw);
  } catch (e) {
    if (InvalidTokenError.is(e)) throw new ApiProblem(invalidToken());
    throw e;
  }
}

export const hasScope = (principal: Pick<BasePrincipal, "scopes">, scope: string) => principal.scopes.has(scope);

export function requireScope(principal: Pick<BasePrincipal, "scopes">, scope: string): void {
  if (!principal.scopes.has(scope)) throw new ApiProblem(insufficientScope(scope));
}

/** The common part of every principal, from the token and the resolved tenant. */
export function principalBase(token: AccessToken, tenantId: string): Omit<BasePrincipal, "role"> {
  return {
    tenantId,
    organizationId: token.organizationId,
    subject: token.subject,
    subjectType: token.subjectType,
    clientId: token.clientId,
    scopes: token.scopes,
  };
}
