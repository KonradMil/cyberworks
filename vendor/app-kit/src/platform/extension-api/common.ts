/** Shared pieces of the configuration APIs (views, panels). */
import { brandClass, isNamedError } from "../cross-graph";
import type { AnyPgDatabase } from "../db";
import type { BasePrincipal } from "../principal";

/** What the kit needs from the app's resource context. `db` is already the tenant's handle or the root handle. */
export interface ExtensionCtx<P extends BasePrincipal> {
  principal: P;
  db: AnyPgDatabase;
  /** No trailing slash. */
  appUrl: string;
}

/** What the kit needs from the app's action context (`db` = the action's savepoint). */
export interface ExtensionActionCtx<P extends BasePrincipal> {
  principal: P;
  db: AnyPgDatabase;
  now: Date;
}

export type ExtensionStoreErrorCode = "not_found" | "forbidden" | "limit_reached" | "invalid";

/** Thrown by a view / panel store; the kit maps it to 404 / 403 / 409 / 422. */
export class ExtensionStoreError extends Error {
  constructor(
    readonly code: ExtensionStoreErrorCode,
    readonly details: ReadonlyArray<{ path?: string; message: string }> = [],
  ) {
    super(`extension store: ${code}`);
    this.name = "ExtensionStoreError";
  }
  static is(e: unknown): e is ExtensionStoreError {
    return e instanceof ExtensionStoreError || (isNamedError(e, "ExtensionStoreError") && "code" in (e as object));
  }
}
brandClass(ExtensionStoreError, "ExtensionStoreError");
