/**
 * The app's action registry (contract §3.5, manifest §4): lookup by name and the manifest `actions` items, generated
 * from the SAME Zod schemas that validate the requests (`io: "input"`, so defaults are optional as the endpoint
 * accepts them). Action names are never renamed or reused; an incompatible input change is a new action.
 */
import { z } from "zod";
import type { JsonSchema, ManifestAction } from "../manifest";
import { typeOf } from "../refs";
import { actionName, type ActionDef } from "./types";
import { closeObjects } from "./validation";

export interface SchemaDocs {
  /**
   * `override` of `z.toJSONSchema` – add Polish `title` / `description` to properties by Zod instance (annotations
   * only; validation is unchanged).
   */
  override?: (ctx: { zodSchema: z.core.$ZodType; jsonSchema: Record<string, unknown> }) => void;
  /** Polish title / description of top-level input properties (by name) that have none of their own. */
  inputProps?: Record<string, { title: string; description?: string }>;
  /** Post-generation hook over every action's input schema (a deep copy), after `inputProps` and `annotateInput`. */
  postProcess?: (name: string, schema: JsonSchema) => JsonSchema | void;
}

export interface RegistryOptions {
  /** Default of `ActionDef.refuseUnknownProperties` for every action of the registry. */
  refuseUnknownProperties?: boolean;
}

export interface ActionRegistry<AC> {
  app: string;
  actions: readonly ActionDef<AC>[];
  byName(name: string): ActionDef<AC> | undefined;
  nameOf(def: ActionDef<AC>): string;
  inputJsonSchema(def: ActionDef<AC>): JsonSchema;
  manifestActions(): ManifestAction[];
  /** Resource NAME of the object the action returns (`result` ?? `resource`), null when it returns none. */
  resultResource?(def: ActionDef<AC>): string | null;
  /** Does the action refuse unknown properties at every depth? */
  refusesUnknown?(def: ActionDef<AC>): boolean;
}

/** What `createActionRegistry` returns (the optional methods are always there). */
export type BuiltActionRegistry<AC> = ActionRegistry<AC> & Required<Pick<ActionRegistry<AC>, "resultResource" | "refusesUnknown">>;

export function createActionRegistry<AC>(app: string, actions: readonly ActionDef<AC>[], docs: SchemaDocs = {}, options: RegistryOptions = {}): BuiltActionRegistry<AC> {
  const byName = new Map(actions.map((a) => [actionName(app, a), a]));
  if (byName.size !== actions.length) throw new Error("duplicate action names");

  const refusesUnknown = (def: ActionDef<AC>) => def.refuseUnknownProperties ?? options.refuseUnknownProperties ?? false;
  const resultResource = (def: ActionDef<AC>): string | null => {
    if (def.output || def.returnsObject === false) return null;
    const r = def.result ?? def.resource;
    return r.startsWith(`${app}.`) ? r.slice(app.length + 1) : r;
  };

  const inputJsonSchema = (def: ActionDef<AC>): JsonSchema => {
    let schema = z.toJSONSchema(def.input, {
      io: "input",
      ...(docs.override ? { override: (ctx) => docs.override!(ctx as never) } : {}),
    }) as JsonSchema;
    for (const [name, prop] of Object.entries((schema.properties ?? {}) as Record<string, Record<string, unknown>>)) {
      const doc = docs.inputProps?.[name];
      if (doc && typeof prop === "object" && prop.title === undefined) Object.assign(prop, doc);
    }
    if (refusesUnknown(def)) schema = closeObjects(schema);
    // Generated fresh per call, but zod may share sub-objects between properties: hooks get a deep copy.
    if (def.annotateInput) {
      schema = structuredClone(schema);
      schema = (def.annotateInput(schema) ?? schema) as JsonSchema;
    }
    if (docs.postProcess) {
      schema = structuredClone(schema);
      schema = docs.postProcess(actionName(app, def), schema) ?? schema;
    }
    return schema;
  };

  return {
    app,
    actions,
    byName: (name) => byName.get(name),
    nameOf: (def) => actionName(app, def),
    inputJsonSchema,
    resultResource,
    refusesUnknown,
    manifestActions: () =>
      actions.map((def) => ({
        name: actionName(app, def),
        title: def.title,
        description: def.description,
        effect: def.effect,
        scope: def.scope,
        input: inputJsonSchema(def),
        ...(def.output ? { output: z.toJSONSchema(def.output, { io: "output" }) as JsonSchema } : {}),
        ...(resultResource(def) ? { resource: typeOf(app, resultResource(def)!) } : {}),
      })),
  };
}
