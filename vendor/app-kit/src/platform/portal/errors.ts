/** Errors of the portal client and of calls to other apps – all branded (cross-graph safe `instanceof` / `is`). */
import { brandClass, isNamedError } from "../cross-graph";

export type PortalErrorCode =
  | "unreachable" // transport error, timeout, 429, 5xx – try again later (see `retryAfterMs`)
  | "unauthorized" // 401: wrong app credentials (operator problem)
  | "organization_unavailable" // 403: company not live / this app not enabled for it
  | "validation_failed" // 422
  | "not_billable" // 422 not_billable: the metric has no price this month (usage/consume)
  | "budget_exceeded" // 402: the company's monthly budget is used up (usage/consume); see `scope`, `retryAt`
  | "conflict" // 409 (e.g. 200 links per object)
  | "not_found" // 404
  | "invalid_request" // 400
  | "invalid_response"; // the portal answered something the contract does not describe

export class PortalError extends Error {
  constructor(
    readonly code: PortalErrorCode,
    readonly status: number | null,
    message: string,
    readonly extra: { error?: string; retryAfterMs?: number | null; cause?: unknown; scope?: string; retryAt?: string | null } = {},
  ) {
    super(message, extra.cause !== undefined ? { cause: extra.cause } : undefined);
    this.name = "PortalError";
  }
  /** The `error` code of the portal's answer, when there was one. */
  get error(): string | null {
    return this.extra.error ?? null;
  }
  /** `budget_exceeded`: which budget was hit – `"total"` (the company total) or the metric key with its own budget. */
  get scope(): string | null {
    return this.extra.scope ?? null;
  }
  /** `budget_exceeded`: ISO time the budget renews (start of the next UTC month); null when the portal gave none. */
  get retryAt(): string | null {
    return this.extra.retryAt ?? null;
  }
  get retryAfterMs(): number | null {
    return this.extra.retryAfterMs ?? null;
  }
  /** Worth retrying later (transport, 429, 5xx). */
  get retryable(): boolean {
    return this.code === "unreachable";
  }
  static is(e: unknown): e is PortalError {
    return e instanceof PortalError || (isNamedError(e, "PortalError") && "code" in (e as object));
  }
}
brandClass(PortalError, "PortalError");

export type AppApiErrorCode =
  | "no_access" // 403 no_access: the person has no access to that app in this company
  | "forbidden" // other 403 (insufficient_scope, organization_unavailable)
  | "not_found" // 404 of a single object
  | "unreachable" // transport error, timeout, 429, 5xx
  | "invalid_response";

export class AppApiError extends Error {
  constructor(
    readonly code: AppApiErrorCode,
    readonly status: number | null,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "AppApiError";
  }
  static is(e: unknown): e is AppApiError {
    return e instanceof AppApiError || (isNamedError(e, "AppApiError") && "code" in (e as object));
  }
}
brandClass(AppApiError, "AppApiError");

export type PlatformCallErrorCode = "not_configured" | "app_unavailable" | "no_scope" | "token_failed" | "causation_too_deep" | "transport";

export class PlatformCallError extends Error {
  /** `token_failed` from the token endpoint: its HTTP status (4xx = final, e.g. `invalid_target`; 5xx = retry later). */
  readonly status: number | null;
  /** The token endpoint's `error` code (`invalid_target`, `invalid_client`, …), when it sent one. */
  readonly error: string | null;
  constructor(
    readonly code: PlatformCallErrorCode,
    message: string,
    options?: { cause?: unknown; status?: number | null; error?: string | null },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "PlatformCallError";
    this.status = options?.status ?? null;
    this.error = options?.error ?? null;
  }
  /** Worth retrying later: transport problems and a token endpoint answering 429 / 5xx. */
  get retryable(): boolean {
    return this.code === "transport" || (this.code === "token_failed" && this.status !== null && (this.status === 429 || this.status >= 500));
  }
  static is(e: unknown): e is PlatformCallError {
    return e instanceof PlatformCallError || (isNamedError(e, "PlatformCallError") && "code" in (e as object));
  }
}
brandClass(PlatformCallError, "PlatformCallError");
