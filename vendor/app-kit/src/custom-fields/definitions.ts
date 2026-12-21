/**
 * Validation and normalisation of field DEFINITIONS (pure). The repository persists what `normalizeDefinition`
 * returns; every rule about keys, types, options and limits lives here so each app enforces the same model.
 */
import {
  FIELD_TYPES,
  isSelectType,
  KEY_RE,
  LIMITS,
  OPTION_ID_RE,
  type FieldDefinition,
  type FieldError,
  type FieldOption,
  type FieldType,
  type OnlineSettings,
  type Result,
} from "./types";
import { ONLINE_OFF } from "./types";

export interface DefinitionInput {
  /** Create only; derived from the label when omitted. Must equal the stored key on edit (immutable). */
  key?: string | null;
  label: string;
  description?: string | null;
  /** Create only; must equal the stored type on edit (immutable). */
  type: string;
  required?: boolean;
  showInList?: boolean;
  /** Select types: the options in display order. `id` = an existing option (rename / reorder); no id = a new option. */
  options?: Array<{ id?: string | null; label: string }>;
  /**
   * Public-form settings (see `OnlineSettings`). Omitted/null on an edit = unchanged; on a create = not asked.
   * Omitted properties inside default to "off" / empty.
   */
  online?: OnlineInput | null;
}

export interface OnlineInput {
  ask?: boolean;
  required?: boolean;
  label?: string | null;
  description?: string | null;
  serviceIds?: readonly string[] | null;
}

/** What gets stored (position and archived state are managed separately). */
export interface NormalizedDefinition {
  key: string;
  label: string;
  description: string | null;
  type: FieldType;
  required: boolean;
  showInList: boolean;
  options: FieldOption[];
  online: OnlineSettings;
}

/** Opaque context id (Bookworks: a service uuid). */
const CONTEXT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Validates public-form settings; `errors` get paths `online/label`, `online/description`, `online/serviceIds`. */
export function normalizeOnline(input: OnlineInput, errors: FieldError[]): OnlineSettings {
  const label = str(input.label) || null;
  if (label && label.length > LIMITS.labelLength) errors.push({ path: "online/label", code: "too_long", params: { max: LIMITS.labelLength } });
  const description = str(input.description) || null;
  if (description && description.length > LIMITS.descriptionLength) {
    errors.push({ path: "online/description", code: "too_long", params: { max: LIMITS.descriptionLength } });
  }
  const raw = input.serviceIds ?? [];
  const serviceIds: string[] = [];
  if (!Array.isArray(raw) || raw.length > LIMITS.onlineServiceIds) {
    errors.push({ path: "online/serviceIds", code: "invalid_restriction", params: { max: LIMITS.onlineServiceIds } });
  } else {
    for (const id of raw) {
      if (typeof id !== "string" || !CONTEXT_ID_RE.test(id)) {
        errors.push({ path: "online/serviceIds", code: "invalid_restriction", params: { max: LIMITS.onlineServiceIds } });
        break;
      }
      const lower = id.toLowerCase();
      if (!serviceIds.includes(lower)) serviceIds.push(lower);
    }
  }
  return { ask: input.ask === true, required: input.required === true, label, description, serviceIds };
}

const POLISH: Record<string, string> = { ą: "a", ć: "c", ę: "e", ł: "l", ń: "n", ó: "o", ś: "s", ź: "z", ż: "z" };

/** `"Numer rejestracyjny"` → `"numer_rejestracyjny"`: lower-case ASCII, `_` separators, at most `max` characters. */
export function slugify(text: string, max: number = LIMITS.keyLength): string {
  const ascii = text
    .toLowerCase()
    .replace(/[ąćęłńóśźż]/g, (c) => POLISH[c] ?? c)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "");
  return ascii
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, max)
    .replace(/_+$/g, "");
}

/** A valid key suggested from a label (`f_…` when the label does not start with a letter). */
export function suggestKey(label: string): string {
  const slug = slugify(label);
  if (!slug) return "field";
  return /^[a-z]/.test(slug) ? slug : `f_${slug}`.slice(0, LIMITS.keyLength).replace(/_+$/g, "");
}

function uniqueId(base: string, taken: Set<string>): string {
  const root = (base || "opt").slice(0, LIMITS.keyLength - 4);
  if (!taken.has(root)) return root;
  for (let n = 2; ; n++) {
    const candidate = `${root}_${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/**
 * Validates a create (`existing` undefined) or an edit of one definition. `siblings` = every OTHER definition of
 * the same company and target (archived too) – used for key uniqueness and limits.
 *
 * Options: existing options keep their ids (labels and order may change); options of `existing` missing from the
 * input are kept as archived (stored values stay readable); new options get an id slugged from their label.
 */
export function normalizeDefinition(
  input: DefinitionInput,
  ctx: { existing?: FieldDefinition; siblings: readonly FieldDefinition[] },
): Result<NormalizedDefinition> {
  const errors: FieldError[] = [];
  const { existing, siblings } = ctx;

  const label = str(input.label);
  if (!label) errors.push({ path: "label", code: "required" });
  else if (label.length > LIMITS.labelLength) errors.push({ path: "label", code: "too_long", params: { max: LIMITS.labelLength } });

  const description = str(input.description) || null;
  if (description && description.length > LIMITS.descriptionLength) {
    errors.push({ path: "description", code: "too_long", params: { max: LIMITS.descriptionLength } });
  }

  // Type: chosen at creation, immutable afterwards (stored values would no longer match).
  let type: FieldType | null = null;
  if (existing) {
    if (input.type !== existing.type) errors.push({ path: "type", code: "type_immutable" });
    type = existing.type;
  } else if ((FIELD_TYPES as readonly string[]).includes(input.type)) {
    type = input.type as FieldType;
  } else {
    errors.push({ path: "type", code: "invalid_field_type" });
  }

  // Key: immutable; unique among all definitions of the target (archived ones too – their values are stored).
  let key: string;
  if (existing) {
    key = existing.key;
    if (input.key != null && str(input.key) !== "" && str(input.key) !== existing.key) errors.push({ path: "key", code: "key_immutable" });
  } else {
    key = str(input.key) || suggestKey(label);
    if (!KEY_RE.test(key) || key.length > LIMITS.keyLength) {
      errors.push({ path: "key", code: "invalid_key", params: { max: LIMITS.keyLength } });
    } else if (siblings.some((s) => s.key === key)) {
      errors.push({ path: "key", code: "key_taken" });
    }
    if (siblings.length >= LIMITS.totalPerTarget) {
      errors.push({ path: "", code: "limit_reached", params: { max: LIMITS.totalPerTarget } });
    } else if (siblings.filter((s) => !s.archived).length >= LIMITS.activePerTarget) {
      errors.push({ path: "", code: "limit_reached", params: { max: LIMITS.activePerTarget } });
    }
  }

  let options: FieldOption[] = [];
  const rawOptions = Array.isArray(input.options) ? input.options : [];
  if (type && isSelectType(type)) {
    const previous = existing?.options ?? [];
    const taken = new Set(previous.map((o) => o.id));
    const seenLabels = new Set<string>();
    const kept = new Set<string>();
    if (rawOptions.length === 0) errors.push({ path: "options", code: "options_required" });
    if (rawOptions.length > LIMITS.optionsPerField) {
      errors.push({ path: "options", code: "too_many_options", params: { max: LIMITS.optionsPerField } });
    }
    rawOptions.slice(0, LIMITS.optionsPerField).forEach((o, i) => {
      const optLabel = str(o?.label);
      const path = `options/${i}/label`;
      if (!optLabel) errors.push({ path, code: "required" });
      else if (optLabel.length > LIMITS.optionLabelLength) errors.push({ path, code: "too_long", params: { max: LIMITS.optionLabelLength } });
      else if (seenLabels.has(optLabel.toLowerCase())) errors.push({ path, code: "duplicate_option" });
      seenLabels.add(optLabel.toLowerCase());

      const wantedId = str(o?.id);
      let id: string;
      if (wantedId && previous.some((p) => p.id === wantedId) && !kept.has(wantedId)) {
        id = wantedId;
      } else {
        id = uniqueId(slugify(optLabel), taken);
        taken.add(id);
      }
      kept.add(id);
      options.push({ id, label: optLabel, archived: false });
    });
    // Removed options stay (archived) so values that hold them remain interpretable.
    for (const p of previous) if (!kept.has(p.id)) options.push({ ...p, archived: true });
    options = options.filter((o) => OPTION_ID_RE.test(o.id));
  } else if (rawOptions.length > 0) {
    errors.push({ path: "options", code: "options_not_allowed" });
  }

  const online =
    input.online !== undefined && input.online !== null ? normalizeOnline(input.online, errors) : (existing?.online ?? { ...ONLINE_OFF });

  if (errors.length > 0 || !type) return { ok: false, errors };
  return {
    ok: true,
    value: {
      key,
      label,
      description,
      type,
      required: input.required === true,
      showInList: input.showInList === true,
      options,
      online,
    },
  };
}

/** Whether restoring an archived definition fits the active limit. */
export function canRestore(siblings: readonly FieldDefinition[]): boolean {
  return siblings.filter((s) => !s.archived).length < LIMITS.activePerTarget;
}

/** Active definitions in display order. */
export function activeDefinitions(defs: readonly FieldDefinition[]): FieldDefinition[] {
  return defs.filter((d) => !d.archived).sort((a, b) => a.position - b.position || a.key.localeCompare(b.key));
}
