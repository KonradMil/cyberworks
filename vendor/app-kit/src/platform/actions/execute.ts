/**
 * `POST /api/v1/actions/{action}` (contract §3.5) once the token, rate limit and principal are known.
 *
 * Order: unknown action → 404; missing scope → 403 `insufficient_scope`; declarative `roles` → 403 `forbidden`;
 * query parameters, malformed `Idempotency-Key` or `Mikroapps-Causation`, body too large → 400 (none of these is
 * stored – they are about the request envelope, not the input). Then ONE transaction: idempotency lock + lookup
 * (replay / conflict / in progress), body = JSON object, input validation (422 with Polish details), the action in a
 * savepoint (rolled back on any failure), the resulting object, and the idempotency record. After commit, the
 * action's `afterCommit` callbacks run.
 *
 * `effect: "read"` actions change nothing: no key (one that is sent is ignored), no record, and the transaction is
 * always rolled back – "changes nothing" holds even if a service writes on the way.
 */
import type { z } from "zod";
import type { AnyPgDatabase } from "../db";
import { apiError, apiJson, ApiProblem, insufficientScope, invalidRequest, notFound } from "../http";
import type { BasePrincipal } from "../principal";
import { CAUSATION_HEADER, parseCausationHeader, withCausation, type PlatformEventCausation } from "../events/causation";
import { formatRef, parseRef } from "../refs";
import { readBodyCapped } from "../request";
import { EXTENSION_TEXTS, PL_TEXTS, type PlatformTexts } from "../texts";
import { IDEMPOTENCY_KEY_HEADER, IDEMPOTENCY_KEY_RE, isStorable, REPLAY_HEADER, requestHash, type IdempotencyStore, type StoredResponse } from "./idempotency";
import type { ActionRegistry } from "./registry";
import { ActionFailure, failures, isActionData, type ActionBaseCtx, type ActionDef } from "./types";
import { droppedKeys, zodDetails } from "./validation";

/** Default largest body. Apps whose inputs carry answers or documents raise it (FormWorks: 1 MiB). */
export const DEFAULT_MAX_BODY_BYTES = 256 * 1024;

/** What `onActionSucceeded` learns about a successful write / irreversible action. */
export interface ActionSucceeded<P extends BasePrincipal, AC> {
  /** `{app}.{resource}.{verb}` */
  name: string;
  def: ActionDef<AC>;
  principal: P;
  /** A savepoint of the request transaction: rows written here commit (or roll back) with the change. */
  tx: AnyPgDatabase;
  /** Ref of the object the action changed: the returned object, or what `run` named with `setSubject`; else null. */
  subjectRef: string | null;
  effect: "write" | "irreversible";
  /** `Mikroapps-Causation` of the request (null without it). */
  causation: PlatformEventCausation | null;
  now: Date;
  /** The validated input. */
  input: unknown;
}

export interface ExecuteDeps<P extends BasePrincipal, AC> {
  registry: ActionRegistry<AC>;
  /** The root database handle; the kit opens the request transaction on it. */
  db: AnyPgDatabase;
  idempotency: IdempotencyStore<AnyPgDatabase>;
  /** The app's action context from the kit's base context (wrap `tx` in the tenant-scoped handle here). */
  createActionContext(base: ActionBaseCtx<P, AnyPgDatabase>): AC;
  /**
   * The object after the action (§3.5): the full object when the token holds the resource's read scope, otherwise the
   * envelope fields. Built by `createPlatformApi` from the resource registry; null = no such resource / object.
   */
  readResult?(base: ActionBaseCtx<P, AnyPgDatabase>, def: ActionDef<AC>, id: string): Promise<Record<string, unknown> | null>;
  now?: () => Date;
  texts?: PlatformTexts;
  maxBodyBytes?: number;
  log?: (msg: string, err?: unknown) => void;
  /**
   * Called inside the request transaction after a successful non-read action (not for replays or failures), in a
   * savepoint: an error is logged and rolled back alone – it never breaks the business change. The kit's audit hook
   * (and any app bookkeeping) goes here.
   */
  onActionSucceeded?(info: ActionSucceeded<P, AC>): Promise<void> | void;
}

type ParsedBody = { ok: true; value: unknown } | { ok: false };
type Outcome = StoredResponse & { headers: Record<string, string> };

async function readBody(req: Request, max: number): Promise<{ raw: string; parsed: ParsedBody }> {
  // Capped while streaming: a chunked request has no Content-Length, so `req.arrayBuffer()` would buffer any size.
  // The contract (§3) answers an oversized body with 400 `invalid_request`.
  const bytes = await readBodyCapped(req, max);
  if (bytes === null) throw new ApiProblem(invalidRequest(`body: larger than ${max} bytes`));
  let raw: string;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { raw: `base64:${Buffer.from(bytes).toString("base64")}`, parsed: { ok: false } };
  }
  try {
    return { raw, parsed: { ok: true, value: JSON.parse(raw) as unknown } };
  } catch {
    return { raw, parsed: { ok: false } };
  }
}

const isJsonObject = (p: ParsedBody): p is { ok: true; value: Record<string, unknown> } =>
  p.ok && !!p.value && typeof p.value === "object" && !Array.isArray(p.value);

const notAnObject = () => new ActionFailure(400, { error: "invalid_request", message: "body: expected a JSON object" });

function validate<AC>(def: ActionDef<AC>, parsed: ParsedBody, texts: PlatformTexts, refuseUnknown: boolean): z.output<z.ZodObject> {
  if (!isJsonObject(parsed)) throw notAnObject();
  const input = def.input.safeParse(parsed.value);
  if (!input.success) throw failures.validation(zodDetails(input.error, parsed.value, texts));
  if (refuseUnknown) {
    const dropped = droppedKeys(parsed.value, input.data, texts);
    if (dropped.length > 0) throw failures.validation(dropped.slice(0, 50));
  }
  return input.data;
}

/** Runs the action body: returns the response data (object, envelope, result or null). */
async function runAction<P extends BasePrincipal, AC>(deps: ExecuteDeps<P, AC>, def: ActionDef<AC>, base: ActionBaseCtx<P, AnyPgDatabase>, input: unknown) {
  const result = await def.run(deps.createActionContext(base), input as never);
  if (isActionData(result)) return result.data;
  if (result === null) return null;
  return deps.readResult ? deps.readResult(base, def, result) : null;
}

export async function executeAction<P extends BasePrincipal, AC>(req: Request, name: string, principal: P, deps: ExecuteDeps<P, AC>): Promise<Response> {
  const def = deps.registry.byName(name);
  if (!def) return notFound();
  if (!principal.scopes.has(def.scope)) return insufficientScope(def.scope);
  const texts = deps.texts ?? PL_TEXTS;
  if (def.configuration && def.effect !== "read" && principal.subjectType === "app") {
    return apiError(403, "forbidden", `apps may not change ${deps.registry.app} configuration`, { userMessage: texts.extensions?.appForbidden ?? EXTENSION_TEXTS.appForbidden });
  }
  if (def.roles && principal.role !== null && !def.roles.includes(principal.role)) {
    return apiError(403, "forbidden", `role ${principal.role} may not run ${name}`, { userMessage: texts.errors.roleForbidden });
  }
  const url = new URL(req.url);
  const firstParam = url.searchParams.keys().next();
  if (!firstParam.done) return invalidRequest(`unknown parameter: ${firstParam.value.slice(0, 100)}`);
  const maxBody = deps.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const now = () => deps.now?.() ?? new Date();

  if (def.effect === "read") return executeRead(req, def, principal, deps, maxBody, texts, now);

  const key = req.headers.get(IDEMPOTENCY_KEY_HEADER);
  if (key === null || !IDEMPOTENCY_KEY_RE.test(key)) return invalidRequest("Idempotency-Key: expected 1–128 characters of [A-Za-z0-9_-]");
  const causation = parseCausationHeader(req.headers.get(CAUSATION_HEADER));
  if (causation === null) return invalidRequest(`${CAUSATION_HEADER}: expected "<root uuid>;<depth>" with depth 1–8`);
  const { raw, parsed } = await readBody(req, maxBody);
  const hash = requestHash(raw, parsed);
  const scope = { tenantId: principal.tenantId, clientId: principal.clientId, subject: principal.subject, action: name, key };
  const afterCommit: Array<() => Promise<void> | void> = [];

  const outcome = await deps.db.transaction(async (tx): Promise<Outcome> => {
    if (!(await deps.idempotency.tryLock(tx, scope))) {
      return {
        status: 409,
        body: { error: "idempotency_in_progress", message: "a request with this key is still running", userMessage: texts.errors.idempotencyInProgress },
        headers: {},
      };
    }
    const at = now();
    const stored = await deps.idempotency.find(tx, scope, at);
    if (stored) {
      if (stored.requestHash !== hash) {
        return {
          status: 409,
          body: { error: "idempotency_conflict", message: "this key was used with another body", userMessage: texts.errors.idempotencyConflict },
          headers: {},
        };
      }
      return { status: stored.status, body: stored.body, headers: { [REPLAY_HEADER]: "true" } };
    }

    let out: Outcome;
    const pending: Array<() => Promise<void> | void> = [];
    try {
      const input = validate(def, parsed, texts, deps.registry.refusesUnknown?.(def) ?? def.refuseUnknownProperties ?? false);
      let named: string | null = null;
      const data = await tx.transaction((sp) =>
        withCausation(causation ?? null, () =>
          runAction(deps, def, { principal, tx: sp, now: at, afterCommit: (fn) => void pending.push(fn), setSubject: (x) => void (named = x) }, input),
        ),
      );
      out = { status: 200, body: { data }, headers: {} };
      afterCommit.push(...pending);
      if (deps.onActionSucceeded) {
        const returned = data && typeof data === "object" && !Array.isArray(data) && typeof (data as { ref?: unknown }).ref === "string" ? ((data as { ref: string }).ref) : null;
        const subjectRef = returned ?? (named ? (parseRef(named) ? named : formatRef(deps.registry.app, def.resource, named)) : null);
        const hook = deps.onActionSucceeded;
        try {
          await tx.transaction(async (sp) => {
            await hook({ name, def, principal, tx: sp, subjectRef, effect: def.effect as "write" | "irreversible", causation: causation ?? null, now: at, input });
          });
        } catch (e) {
          (deps.log ?? defaultLog)(`[platform.actions] ${name}: onActionSucceeded failed (the change is kept)`, e);
        }
      }
    } catch (e) {
      if (!ActionFailure.is(e)) throw e;
      out = { status: e.status, body: e.body, headers: e.headers };
    }
    if (isStorable(out.status)) await deps.idempotency.store(tx, scope, hash, out, at);
    return out;
  });

  for (const fn of afterCommit) {
    try {
      await fn();
    } catch (e) {
      (deps.log ?? defaultLog)(`[platform.actions] ${name}: after-commit step failed`, e);
    }
  }
  return apiJson(outcome.body, outcome.status, outcome.headers);
}

/** Thrown to roll back the transaction of a read action after its answer is known. */
class ReadRollback extends Error {
  constructor(readonly response: Outcome) {
    super("read action rollback");
  }
}

async function executeRead<P extends BasePrincipal, AC>(
  req: Request,
  def: ActionDef<AC>,
  principal: P,
  deps: ExecuteDeps<P, AC>,
  maxBody: number,
  texts: PlatformTexts,
  now: () => Date,
): Promise<Response> {
  const { parsed } = await readBody(req, maxBody);
  let input: unknown;
  try {
    input = validate(def, parsed, texts, deps.registry.refusesUnknown?.(def) ?? def.refuseUnknownProperties ?? false);
  } catch (e) {
    if (!ActionFailure.is(e)) throw e;
    return apiJson(e.body, e.status, e.headers);
  }
  try {
    await deps.db.transaction(async (tx) => {
      let response: Outcome;
      try {
        const data = await runAction(deps, def, { principal, tx, now: now(), afterCommit: () => {}, setSubject: () => {} }, input);
        response = { status: 200, body: { data }, headers: {} };
      } catch (e) {
        if (!ActionFailure.is(e)) throw e;
        response = { status: e.status, body: e.body, headers: e.headers };
      }
      throw new ReadRollback(response);
    });
  } catch (e) {
    if (e instanceof ReadRollback) return apiJson(e.response.body, e.response.status, e.response.headers);
    throw e;
  }
  throw new Error("unreachable");
}

function defaultLog(msg: string, err?: unknown) {
  console.warn(msg, err instanceof Error ? err.message : (err ?? ""));
}
