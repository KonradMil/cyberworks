/**
 * JSON responses of the platform API (contract §3, §3.6): never cached, errors as
 * `{ error, message?, userMessage?, details? }` – `message` English for developers, `userMessage` one Polish sentence
 * for the person, `details` the 422 shape `[{ path, message, allowed? }]`.
 */
import { brandClass, isNamedError } from "./cross-graph";

export type ApiErrorCode =
  | "invalid_request"
  | "invalid_token"
  | "insufficient_scope"
  | "organization_unavailable"
  | "no_access"
  | "not_found"
  | "rate_limited"
  | "conflict"
  | "validation_failed"
  | "idempotency_conflict"
  | "idempotency_in_progress"
  | "forbidden"
  | "server_error";

/** One problem of a 422 (contract §3.5); also allowed on a 409 caused by stored state (§3.9). */
export interface ErrorDetail {
  /** JSON Pointer into the request body: `/start`, `/customer/email`; `""` = the body itself. */
  path: string;
  message: string;
  /** For a name that does not exist: the valid names closest to it, closest first. */
  allowed?: string[];
}

const BASE_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
} as const;

export function apiJson(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...BASE_HEADERS, ...headers } });
}

export interface ApiErrorExtras {
  headers?: Record<string, string>;
  userMessage?: string;
  details?: ErrorDetail[];
}

export function apiError(status: number, error: ApiErrorCode, message?: string, extras: ApiErrorExtras = {}): Response {
  return apiJson(
    {
      error,
      ...(message ? { message } : {}),
      ...(extras.userMessage ? { userMessage: extras.userMessage } : {}),
      ...(extras.details ? { details: extras.details } : {}),
    },
    status,
    extras.headers,
  );
}

/** Echoed parameter names and values are cut, so an error never reflects a huge input. */
export const clip = (s: string, max = 100) => (s.length > max ? `${s.slice(0, max)}…` : s);

export const invalidRequest = (message: string) => apiError(400, "invalid_request", message);
export const notFound = () => apiError(404, "not_found");
export const serverError = () => apiError(500, "server_error");

export function invalidToken(): Response {
  return apiError(401, "invalid_token", undefined, { headers: { "WWW-Authenticate": 'Bearer error="invalid_token"' } });
}

export function insufficientScope(scope: string): Response {
  return apiError(403, "insufficient_scope", `required scope: ${scope}`, {
    headers: { "WWW-Authenticate": `Bearer error="insufficient_scope", scope="${scope}"` },
  });
}

export const organizationUnavailable = () => apiError(403, "organization_unavailable");
export const noAccess = () => apiError(403, "no_access");

/** `429` with `Retry-After` of at least one second. */
export function rateLimited(retryAfterSec: number): Response {
  return apiError(429, "rate_limited", undefined, { headers: { "Retry-After": String(Math.max(1, Math.ceil(retryAfterSec))) } });
}

/** Thrown anywhere inside a handler to answer with a contract error (caught by the kit's handlers). */
export class ApiProblem extends Error {
  constructor(readonly response: Response) {
    super(`api problem ${response.status}`);
    this.name = "ApiProblem";
  }

  /** Cross-graph safe (see cross-graph.ts) – also matches a duck-typed `{ name: "ApiProblem", response }`. */
  static is(e: unknown): e is ApiProblem {
    return e instanceof ApiProblem || (isNamedError(e, "ApiProblem") && "response" in (e as object));
  }
}
brandClass(ApiProblem, "ApiProblem");

/** Runs a handler: `ApiProblem` → its response, anything else → logged 500 `server_error` (no details leak). */
export async function guarded(fn: () => Promise<Response>, log: (msg: string, err: unknown) => void = defaultLog): Promise<Response> {
  try {
    return await fn();
  } catch (e) {
    if (ApiProblem.is(e)) return e.response;
    log("[platform.api] unexpected error", e);
    return serverError();
  }
}

function defaultLog(msg: string, err: unknown) {
  console.error(msg, err instanceof Error ? err.message : err);
}
