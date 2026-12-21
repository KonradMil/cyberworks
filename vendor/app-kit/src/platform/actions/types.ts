/**
 * Shape of a platform action (contract §3.5, manifest §4) and the failures its `run` may raise.
 *
 * An action declares ONE input schema (a strict Zod object): it validates the request body and is published as the
 * manifest's JSON Schema (`z.toJSONSchema(input, { io: "input" })`), so the two cannot drift. `run` only translates
 * the input to the SAME service the panel calls – no business rules live in the platform layer.
 */
import { z } from "zod";
import { brandClass, isNamedError } from "../cross-graph";
import type { ErrorDetail } from "../http";
import { RESOURCE_HINT } from "../manifest";
import type { BasePrincipal } from "../principal";
import { pointer } from "./validation";

/** What the kit passes to the app's `createActionContext`. */
export interface ActionBaseCtx<P extends BasePrincipal, Tx> {
  principal: P;
  /** The action's savepoint (inside the request transaction): every read and write of the action goes here. */
  tx: Tx;
  now: Date;
  /** Runs `fn` after the request transaction committed (mail, realtime pushes); failures are logged only. */
  afterCommit(fn: () => Promise<void> | void): void;
  /**
   * Names the object the action changed when it returns none (a delete) – for the audit hook's `subjectRef`
   * (`onActionSucceeded`). An id of `def.resource`, or a full ref.
   */
  setSubject(idOrRef: string): void;
}

export type ActionEffect = "read" | "write" | "irreversible";

export interface ActionDef<AC, S extends z.ZodObject = z.ZodObject> {
  /** Resource name of the action's object (`booking`); the action is `{app}.{resource}.{verb}`. */
  resource: string;
  verb: string;
  /** A `write` scope; for `effect: "read"` (changes nothing – a dry run) a `read` scope (contract §4). */
  scope: string;
  /** `irreversible`: cannot be undone by another action – gateways ask the person first (§4). */
  effect: ActionEffect;
  /** Polish, user-facing. */
  title: string;
  description: string;
  input: S;
  /**
   * For an action that returns a RESULT rather than an object of `resource` (a dry run): the schema of `data`,
   * published as `output` (the manifest then omits `resource`). `run` returns `{ data }`.
   */
  output?: z.ZodType;
  /** False: the action never returns an object (e.g. only deletes) – the manifest omits `resource`. Default true. */
  returnsObject?: boolean;
  /**
   * The resource of the returned object when it is not `resource` (the action name's middle segment) – e.g.
   * `tableworks.field.create` returns the table: `result: "table"` (a resource name, or its full type
   * `tableworks.table`). Used to read the result, for the manifest `resource` and by `lintManifest`.
   */
  result?: string;
  /**
   * Refuse input properties the schema does not know at ANY depth, also where a shared non-strict schema would drop
   * them silently: every dropped key is a 422 detail at its own path, and the published input schema says
   * `additionalProperties: false` on every object. Default: the registry's option (false).
   */
  refuseUnknownProperties?: boolean;
  /**
   * Post-generation hook over this action's published input JSON Schema (a deep copy – annotate in place or return a
   * new object). For hints that must land on ONE property: zod's `override` runs per zod instance, and instances are
   * shared between properties built from one schema. Validation is unchanged.
   */
  annotateInput?(schema: Record<string, unknown>): Record<string, unknown> | void;
  /**
   * Local roles allowed to run the action (checked before anything else for a `user` principal; company-level
   * principals have `role: null` and pass). Omit to decide in `run` (per object) with `failures.forbidden`.
   */
  roles?: readonly string[];
  /**
   * A building-tools action (§3.9): `app` principals may run it only when `effect` is `read`; a write is
   * `403 forbidden` (+ userMessage), checked centrally before anything else and never stored.
   */
  configuration?: boolean;
  /** Makes the change; returns the id of the resulting object, null for none, or `{ data }` for an `output` action. */
  run(ctx: AC, input: z.output<S>): Promise<string | null | ActionData>;
}

/** The result of an action with `output` (no object of the resource). */
export interface ActionData {
  data: Record<string, unknown> | unknown[] | null;
}

export const isActionData = (v: unknown): v is ActionData => typeof v === "object" && v !== null && "data" in v;

/** Keeps the input type of `run` tied to the schema while the registry holds plain `ActionDef`s. */
export function defineAction<AC, S extends z.ZodObject>(def: ActionDef<AC, S>): ActionDef<AC> {
  return def as unknown as ActionDef<AC>;
}

export const actionName = (app: string, def: Pick<ActionDef<unknown>, "resource" | "verb">) => `${app}.${def.resource}.${def.verb}`;

/** An outcome other than 200, raised from `run` (or validation). The action's savepoint is rolled back. */
export class ActionFailure extends Error {
  constructor(
    readonly status: number,
    readonly body: Record<string, unknown>,
    readonly headers: Record<string, string> = {},
  ) {
    super(String(body.error));
    this.name = "ActionFailure";
  }

  static is(e: unknown): e is ActionFailure {
    return e instanceof ActionFailure || (isNamedError(e, "ActionFailure") && "status" in (e as object) && "body" in (e as object));
  }
}
brandClass(ActionFailure, "ActionFailure");

export const failures = {
  /** The action's TARGET does not exist for this principal (§3.5 rule of thumb: 404). */
  notFound: (message?: string) => new ActionFailure(404, message ? { error: "not_found", message } : { error: "not_found" }),
  /**
   * The current state does not allow the action. `message`: English, for developers; `userMessage`: one Polish
   * sentence for the person (§3.6) – required, every 409 carries one. `details` allowed when stored state is the cause.
   */
  conflict: (message: string, userMessage: string, extra: { details?: ErrorDetail[] } & Record<string, unknown> = {}) =>
    new ActionFailure(409, { error: "conflict", message, userMessage, ...extra }),
  /** Fix the input and it can succeed (422). */
  validation: (details: ErrorDetail[], message = "input does not match the schema or a business rule") =>
    new ActionFailure(422, { error: "validation_failed", message, details }),
  /** The person's role does not allow the action on this object (§2.1). Not stored for the idempotency key. */
  forbidden: (message: string, userMessage: string) => new ActionFailure(403, { error: "forbidden", message, userMessage }),
};

/** One 422 detail at a path of the input. */
export const detail = (path: ReadonlyArray<PropertyKey>, message: string, allowed?: string[]): ErrorDetail => ({
  path: pointer(path),
  message,
  ...(allowed?.length ? { allowed } : {}),
});

/**
 * The id of one of this app's objects in an action input, with the picker hint `x-mikroapps-resource` (§4): editors
 * and gateways offer a picker fed by search / resolve instead of a raw id field. Validation is a plain uuid.
 */
export const objectId = (resourceType: string, doc?: { title?: string; description?: string }) =>
  z.uuid().meta({ ...doc, [RESOURCE_HINT]: resourceType });

/**
 * Optional custom field values `{ key: value }` of an input (extension point `custom_fields`). Keys and types are per
 * company, so the manifest only says "object"; the app validates the values in the action, errors at
 * `/customFields/<key>` (use `customFieldDetails`).
 */
export const customFieldsInput = () => z.record(z.string(), z.unknown()).optional();

export function customFieldDetails(errors: ReadonlyArray<{ path: string; message: string }>): ErrorDetail[] {
  return errors.map((e) => ({ path: e.path ? `/customFields${pointer([e.path])}` : "/customFields", message: e.message }));
}
