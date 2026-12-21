/**
 * Custom fields ("pola własne") – shared vocabulary of the pure core. No app imports: this folder is meant to move
 * as-is into a shared package (`app-kit`) used by every micro-app.
 *
 * Model:
 * - a DEFINITION belongs to one company and one TARGET (a resource type, e.g. `bookworks.booking`); its `key` is
 *   stable forever (`[a-z][a-z0-9_]*`), everything else can be edited except the `type`;
 * - VALUES of one object are a JSON object `{ "<key>": value }` stored with the object (see `values.ts` for the
 *   exact form per type). Empty values are never stored – a missing key means "empty";
 * - select OPTIONS have stable ids, so renaming an option label never touches stored values; an option removed in
 *   the editor is archived (kept for stored values, hidden for new input);
 * - an ARCHIVED definition is hidden everywhere (forms, lists, API) but its values stay stored until the definition
 *   is deleted explicitly.
 */

export const FIELD_TYPES = [
  "text",
  "long_text",
  "number",
  "checkbox",
  "date",
  "single_select",
  "multi_select",
  "email",
  "phone",
  "url",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const SELECT_TYPES: readonly FieldType[] = ["single_select", "multi_select"];
export const isSelectType = (type: FieldType) => SELECT_TYPES.includes(type);
/** Types whose value is free text (filtering matches the whole value, see `filters.ts`). */
export const TEXT_TYPES: readonly FieldType[] = ["text", "long_text", "email", "phone", "url"];

export interface FieldOption {
  /** Stable id (`[a-z0-9][a-z0-9_]*`), generated from the first label; what values store. */
  id: string;
  label: string;
  /** Removed in the editor: still valid for values that already hold it, not offered for new input. */
  archived: boolean;
}

export interface FieldDefinition {
  id: string;
  /** Resource type, e.g. `bookworks.booking`. */
  target: string;
  /** Stable, immutable: `[a-z][a-z0-9_]*`, unique per company and target (archived definitions included). */
  key: string;
  label: string;
  /** Short help text shown under the input and given to API consumers. */
  description: string | null;
  type: FieldType;
  /** Must be filled when the object is created or edited as a whole (checkbox: must be ticked). */
  required: boolean;
  /** Select types only; order = display order. */
  options: FieldOption[];
  /** Shown as a column in the object list. */
  showInList: boolean;
  position: number;
  archived: boolean;
  /**
   * Asking the END CUSTOMER for the value in a public form (Bookworks: the online booking widget). Omitted = not
   * asked (definitions created before the setting existed). See `online.ts`.
   */
  online?: OnlineSettings;
}

/**
 * Public-form settings of a definition. Independent of `required` (which applies to staff forms): a field can be
 * optional for staff and required from the customer, or the other way round.
 */
export interface OnlineSettings {
  /** Ask the customer in the public form. */
  ask: boolean;
  /** The customer must fill it in (checkbox: tick it). Only meaningful with `ask`. */
  required: boolean;
  /** Customer-facing label; null = the definition's `label`. */
  label: string | null;
  /** Customer-facing help text; null = none (the definition's `description` is for staff and is never shown). */
  description: string | null;
  /**
   * Ask only in these contexts (Bookworks: service ids of `bookworks.booking` fields). Empty = always. Ids are
   * opaque to the core; the app checks that they exist and whether its target allows a restriction.
   */
  serviceIds: string[];
}

export const ONLINE_OFF: OnlineSettings = { ask: false, required: false, label: null, description: null, serviceIds: [] };

/** A stored / API value: text types, date and single select → string; number; checkbox → boolean; multi select → ids. */
export type FieldValue = string | number | boolean | string[];
export type FieldValues = Record<string, FieldValue>;

export const LIMITS = {
  /** Non-archived definitions per company and target. */
  activePerTarget: 30,
  /** All definitions (archived too) per company and target – bounds the stored JSON. */
  totalPerTarget: 50,
  keyLength: 40,
  labelLength: 60,
  descriptionLength: 200,
  optionsPerField: 50,
  optionLabelLength: 60,
  /** Contexts (services) a public-form question can be restricted to. */
  onlineServiceIds: 100,
  text: 500,
  longText: 5000,
  email: 254,
  phone: 40,
  url: 2000,
  /** |number| upper bound (safe for JSON consumers and Postgres numeric casts). */
  number: 1e15,
  minYear: 1900,
  maxYear: 2200,
} as const;

export const KEY_RE = /^[a-z][a-z0-9_]*$/;
export const OPTION_ID_RE = /^[a-z0-9][a-z0-9_]*$/;

/** Machine-readable problem; `path` is a field key (values) or a definition property (`label`, `options/2/label`). */
export interface FieldError {
  path: string;
  code: FieldErrorCode;
  params?: Record<string, number | string>;
}

export type FieldErrorCode =
  // values
  | "required"
  | "unknown_field"
  | "invalid_type"
  | "too_long"
  | "invalid_number"
  | "out_of_range"
  | "invalid_date"
  | "invalid_email"
  | "invalid_phone"
  | "invalid_url"
  | "unknown_option"
  | "not_an_object"
  // definitions
  | "invalid_key"
  | "key_taken"
  | "key_immutable"
  | "type_immutable"
  | "invalid_field_type"
  | "limit_reached"
  | "options_required"
  | "options_not_allowed"
  | "duplicate_option"
  | "too_many_options"
  /** `online.serviceIds`: malformed, unknown or too many ids. */
  | "invalid_restriction"
  /** `online.serviceIds` on a target that cannot be restricted (Bookworks: customer fields). */
  | "restriction_not_allowed";

export type Result<T> = { ok: true; value: T } | { ok: false; errors: FieldError[] };
