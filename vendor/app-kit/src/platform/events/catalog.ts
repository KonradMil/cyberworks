/**
 * The app's event catalogue (contract §4–5): one definition per event type, published in the manifest `events`, and
 * the strict schema every emitted `fields` object is validated against – the manifest cannot drift from what is sent.
 *
 * Events are THIN: ids, statuses and instants only. Never names, e-mails, phones or other free text.
 * Event types and versions are never renamed or reused; an incompatible change of `fields` is a new `version`.
 */
import { z } from "zod";
import type { ManifestEvent } from "../manifest";
import { typeOf } from "../refs";

export interface EventDef {
  version: number;
  /** Resource name (`booking`) – the event's `subject` is a ref of this resource. */
  resource: string;
  scope: string;
  /** Polish, user-facing. */
  title: string;
  /** Strict object (unknown fields throw on emit). */
  fields: z.ZodObject;
}

export interface EventCatalog<T extends string = string> {
  app: string;
  defs: Readonly<Record<T, EventDef>>;
  types: readonly T[];
  get(type: string): EventDef | undefined;
  manifestEvents(): ManifestEvent[];
}

export function defineEventCatalog<T extends string>(app: string, defs: Record<T, EventDef>): EventCatalog<T> {
  for (const type of Object.keys(defs)) {
    if (!type.startsWith(`${app}.`)) throw new Error(`event ${type} does not belong to ${app}`);
  }
  const types = Object.keys(defs) as T[];
  return {
    app,
    defs,
    types,
    get: (type) => (Object.hasOwn(defs, type) ? defs[type as T] : undefined),
    manifestEvents: () =>
      types.map((type) => {
        const d = defs[type];
        return {
          type,
          version: d.version,
          title: d.title,
          resource: typeOf(app, d.resource),
          fields: z.toJSONSchema(d.fields.strict(), { io: "input" }) as Record<string, unknown>,
          scope: d.scope,
        };
      }),
  };
}

/** The `fields` type of one event of a catalogue. */
export type EventFields<C extends EventCatalog, T extends keyof C["defs"]> = C["defs"][T] extends EventDef
  ? z.input<C["defs"][T]["fields"]>
  : never;
