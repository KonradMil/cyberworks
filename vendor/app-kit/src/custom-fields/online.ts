/**
 * Custom fields in PUBLIC forms (Bookworks: the online booking widget / public booking API) – pure.
 *
 * A definition is asked from the end customer when `online.ask` is on; the public form then uses its own flags:
 * `online.required` instead of `required` (the staff rule), `online.label` / `online.description` instead of the
 * internal label (staff jargon) and the internal help text (never shown). `online.serviceIds` limits the question to
 * some contexts (services); empty = always.
 *
 * Validation of public input reuses `validateValues` on the definitions that are asked in that context, with the
 * public `required` – so a key that is not asked (internal field, other service, archived) is `unknown_field`.
 */
import { activeDefinitions } from "./definitions";
import { isSelectType, LIMITS, ONLINE_OFF, type FieldDefinition, type FieldErrorCode, type FieldType, type OnlineSettings } from "./types";

export function onlineSettings(def: Pick<FieldDefinition, "online">): OnlineSettings {
  return def.online ?? ONLINE_OFF;
}

/** Whether the field is asked in the public form for `contextId` (null = no context chosen: unrestricted fields only). */
export function isAskedOnline(def: FieldDefinition, contextId: string | null): boolean {
  const o = onlineSettings(def);
  if (def.archived || !o.ask) return false;
  if (o.serviceIds.length === 0) return true;
  return contextId !== null && o.serviceIds.includes(contextId.toLowerCase());
}

/**
 * The definitions asked in the public form for `contextId`, in display order, with `required` replaced by the public
 * flag – ready for `validateValues(…, { mode: "replace" })`.
 */
export function onlineDefinitions(defs: readonly FieldDefinition[], contextId: string | null): FieldDefinition[] {
  return activeDefinitions(defs)
    .filter((d) => isAskedOnline(d, contextId))
    .map((d) => ({ ...d, required: onlineSettings(d).required }));
}

/** Maximum length of a text value of `type` (null = not a text type). */
export function maxLengthOf(type: FieldType): number | null {
  switch (type) {
    case "text":
      return LIMITS.text;
    case "long_text":
      return LIMITS.longText;
    case "email":
      return LIMITS.email;
    case "phone":
      return LIMITS.phone;
    case "url":
      return LIMITS.url;
    default:
      return null;
  }
}

/** What a public form gets to know about a field – nothing internal (no internal label/help, ids, panel flags). */
export interface PublicFieldDescriptor {
  key: string;
  type: FieldType;
  label: string;
  description: string | null;
  required: boolean;
  /** Select types only: the options offered for new input (archived ones left out). */
  options?: Array<{ id: string; label: string }>;
  /** Text types only. */
  maxLength?: number;
  /** Asked only for these contexts (services); null = always. */
  serviceIds: string[] | null;
}

/**
 * Public descriptor of an asked field. `liveContextIds` = the contexts that exist publicly (active services): ids
 * outside it are dropped from the restriction; when none is left the field is not asked anywhere → `null`
 * (a restriction must never widen to "always").
 */
export function publicField(def: FieldDefinition, liveContextIds?: ReadonlySet<string>): PublicFieldDescriptor | null {
  const o = onlineSettings(def);
  if (def.archived || !o.ask) return null;
  let serviceIds: string[] | null = null;
  if (o.serviceIds.length > 0) {
    serviceIds = liveContextIds ? o.serviceIds.filter((id) => liveContextIds.has(id)) : [...o.serviceIds];
    if (serviceIds.length === 0) return null;
  }
  const maxLength = maxLengthOf(def.type);
  return {
    key: def.key,
    type: def.type,
    label: o.label ?? def.label,
    description: o.description,
    required: o.required,
    ...(isSelectType(def.type) ? { options: def.options.filter((x) => !x.archived).map((x) => ({ id: x.id, label: x.label })) } : {}),
    ...(maxLength !== null ? { maxLength } : {}),
    serviceIds,
  };
}

/** Public API validation codes (docs/public-api.md "Validation field codes"). */
export type PublicFieldCode = "required" | "invalid" | "too_long" | "not_allowed";

/** Core value error → public code: unknown / not-asked field = `not_allowed`, every format problem = `invalid`. */
export function publicFieldCode(code: FieldErrorCode): PublicFieldCode {
  switch (code) {
    case "required":
      return "required";
    case "too_long":
      return "too_long";
    case "unknown_field":
      return "not_allowed";
    default:
      return "invalid";
  }
}
