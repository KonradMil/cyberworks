/**
 * Built-in steps: platform services a rule can use next to the apps' actions, under the reserved app key
 * `mikroapps` (no format change within version 1). The kit ships
 *
 * - `mikroapps.link.create` "Powiąż obiekty": a link in the portal registry (§5a.2) between two refs (idempotent);
 * - `mikroapps.link.find` "Znajdź powiązany obiekt": objects of OTHER apps linked to a ref – output
 *   `{ count, first, items }`; nothing found + `skipIfNone` ends the run as skipped (`stop`).
 *
 * More built-ins plug in through `registerBuiltinStep` (process-wide, e.g. the sandboxed script step) or the host's
 * `builtinSteps` option. A built-in gets the organization, the portal client and the run's identity; its `info`
 * describes it to the editor and the validator.
 */
import type { ActionInfo, InvokeResult, JsonSchema } from "../../automations";
import { globalSingleton } from "../cross-graph";
import { PortalError, type PortalClient } from "../portal";
import type { AutomationTexts } from "./messages";

export const BUILTIN_APP = "mikroapps";
export const LINK_ACTION = "mikroapps.link.create";
export const FIND_ACTION = "mikroapps.link.find";
export const linkStepInput = (stepId: string) => ({ from: "{{object.ref}}", to: `{{steps.${stepId}.ref}}` });
export const findStepInput = () => ({ ref: "{{object.ref}}" });

export const isBuiltin = (action: string) => action.startsWith(`${BUILTIN_APP}.`);

export interface BuiltinInfoContext {
  texts: AutomationTexts;
  /** Other apps' resource types an object of this app can be linked with (from the catalogue). */
  linkTypes: readonly string[];
}

export interface BuiltinInvokeContext {
  organizationId: string;
  tenantId: string;
  ruleId: string;
  runId: string;
  idempotencyKey: string;
  /** Portal client (links registry); null when not configured. */
  portal: Pick<PortalClient, "putLink" | "listLinks"> | null;
  texts: AutomationTexts;
  timeZone: string;
}

export interface BuiltinStep {
  /** `mikroapps.<resource>.<verb>`. */
  name: string;
  info(ctx: BuiltinInfoContext): ActionInfo;
  invoke(input: Record<string, unknown>, ctx: BuiltinInvokeContext): Promise<InvokeResult>;
}

const REF_PATTERN = "^mikroapps://[a-z][a-z0-9_-]*/[a-z][a-z0-9_]*/[A-Za-z0-9_-]{1,128}$";
const REF_RE = /^mikroapps:\/\/([a-z][a-z0-9_-]*)\/([a-z][a-z0-9_]*)\/([A-Za-z0-9_-]{1,128})$/;
const TYPE_PATTERN = "^[a-z][a-z0-9_-]*\\.[a-z][a-z0-9_]*$";

const portalFailure = (e: unknown): InvokeResult => {
  if (PortalError.is(e)) return { ok: false, retryable: e.code === "unreachable", status: e.status, error: e.code, message: e.message };
  throw e;
};
const unavailable = (): InvokeResult => ({ ok: false, retryable: false, status: null, error: "unavailable", message: "the links registry is not configured" });

export const linkCreateStep: BuiltinStep = {
  name: LINK_ACTION,
  info: ({ texts }) => {
    const l = texts.builtin.link;
    const input: JsonSchema = {
      type: "object",
      properties: {
        from: { type: "string", pattern: REF_PATTERN, title: l.from, description: l.fromHint },
        to: { type: "string", pattern: REF_PATTERN, title: l.to, description: l.toHint },
      },
      required: ["from", "to"],
      additionalProperties: false,
    };
    return { name: LINK_ACTION, app: BUILTIN_APP, appName: texts.builtin.appName, title: l.title, description: l.description, effect: "write", input, output: [{ path: "id", kind: "id" }] };
  },
  async invoke(input, ctx) {
    if (!ctx.portal) return unavailable();
    try {
      const link = await ctx.portal.putLink(ctx.organizationId, [String(input.from), String(input.to)]);
      return { ok: true, status: 200, output: { id: link.id, refs: link.refs }, replayed: false };
    } catch (e) {
      return portalFailure(e);
    }
  },
};

export const linkFindStep: BuiltinStep = {
  name: FIND_ACTION,
  info: ({ texts, linkTypes }) => {
    const f = texts.builtin.find;
    const types = [...new Set(linkTypes)].sort();
    const input: JsonSchema = {
      type: "object",
      properties: {
        ref: { type: "string", pattern: REF_PATTERN, title: f.ref, description: f.refHint },
        type: types.length > 0 ? { type: "string", enum: types, title: f.type, description: f.typeHint } : { type: "string", pattern: TYPE_PATTERN, title: f.type, description: f.typeHint },
        skipIfNone: { type: "boolean", title: f.skipIfNone, description: f.skipIfNoneHint },
      },
      required: ["ref"],
      additionalProperties: false,
    };
    return {
      name: FIND_ACTION,
      app: BUILTIN_APP,
      appName: texts.builtin.appName,
      title: f.title,
      description: f.description,
      effect: "write",
      input,
      output: [
        { path: "count", kind: "number", label: f.count },
        { path: "first.id", kind: "string", nullable: true, label: f.firstId },
        { path: "first.ref", kind: "string", nullable: true, label: f.firstRef },
        { path: "first.type", kind: "string", nullable: true, label: f.firstType },
        { path: "items", kind: "array", label: f.items },
      ],
    };
  },
  async invoke(input, ctx) {
    if (!ctx.portal) return unavailable();
    const ref = String(input.ref);
    const own = REF_RE.exec(ref);
    if (!own) return { ok: false, retryable: false, status: null, error: "input_invalid", message: "ref is not an object address" };
    const type = typeof input.type === "string" && input.type ? input.type : null;
    try {
      const entries = await ctx.portal.listLinks(ctx.organizationId, [ref]);
      const items = entries
        .filter((e) => e.ref === ref)
        .map((e) => REF_RE.exec(e.other))
        .filter((x): x is RegExpExecArray => x !== null && x[1] !== own[1])
        .map((x) => ({ id: x[3]!, ref: x[0], type: `${x[1]}.${x[2]}` }))
        .filter((x) => !type || x.type === type);
      return { ok: true, status: 200, output: { count: items.length, first: items[0] ?? null, items }, replayed: false, ...(items.length === 0 && input.skipIfNone === true ? { stop: true } : {}) };
    } catch (e) {
      return portalFailure(e);
    }
  },
};

/** Process-wide registry of extra built-ins (cross-graph safe). */
const registry = globalSingleton("automations.builtinSteps", () => new Map<string, BuiltinStep>());

/** Registers a built-in step for every host in the process (e.g. `mikroapps.script.run`). */
export function registerBuiltinStep(step: BuiltinStep): void {
  if (!isBuiltin(step.name)) throw new Error(`a built-in step's name starts with "${BUILTIN_APP}.": ${step.name}`);
  registry.set(step.name, step);
}

export function unregisterBuiltinStep(name: string): void {
  registry.delete(name);
}

/** The built-ins of a host: the kit's two, the registered ones, then the host's own (later names win). */
export function builtinSteps(extra: readonly BuiltinStep[] = []): BuiltinStep[] {
  const all = new Map<string, BuiltinStep>([
    [LINK_ACTION, linkCreateStep],
    [FIND_ACTION, linkFindStep],
  ]);
  for (const s of registry.values()) all.set(s.name, s);
  for (const s of extra) all.set(s.name, s);
  return [...all.values()];
}
