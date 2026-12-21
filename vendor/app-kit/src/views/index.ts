/**
 * Saved views ("zapisane widoki") – pure core (no I/O, no app imports besides zod). Candidate for the shared
 * `app-kit` package: every micro-app describes its lists (`ListSpec`) and stores definitions; editors, the API and
 * the AI assistant all write the same JSON.
 *
 * ## View definition, format version 1 (public – names never change; an incompatible change = version 2)
 *
 * ```json
 * {
 *   "version": 1,
 *   "filters": [
 *     { "field": "status", "value": "confirmed" },
 *     { "field": "service", "value": "0b7d4c1e-…" },
 *     { "field": "from", "value": "today" },
 *     { "field": "to", "value": "today" },
 *     { "field": "cf.numer_rejestracyjny", "value": "__filled" }
 *   ],
 *   "columns": ["when", "customer", "service", "cf.numer_rejestracyjny", "status", "price"],
 *   "sort": { "field": "start", "direction": "asc" }
 * }
 * ```
 *
 * - `filters` – conditions combined with AND, each field at most once. `field` is a filter of the list (its
 *   manifest/URL name) or `cf.<key>` for a custom field. `value` is a string:
 *   - enum filters: one of the listed values; reference filters: the object id;
 *   - date filters: `YYYY-MM-DD` (company's local date) or relative `today`, `today+N`, `today-N`;
 *   - custom fields: as in list filters – the value (option id, number, `true`/`false`, `YYYY-MM-DD`, exact text)
 *     or `__filled` / `__empty`.
 * - `columns` – shown columns in order (built-in ids and `cf.<key>`), or `null` for the list's default (which
 *   includes the custom fields marked "show in list"). The list's opening column is always shown.
 * - `sort` – `{ field, direction: "asc" | "desc" }` among the list's sorts, or `null` for its default. Lists only
 *   offer sorts they can serve efficiently; custom fields are not sortable.
 *
 * Readers are lenient (`readDefinition`, `normalizeDefinition`): an unknown or removed field, a deleted object id,
 * an option that no longer exists – the item is left out and the view keeps working. Writers are strict
 * (`viewDefinitionSchema`, `validateForList`).
 *
 * The view itself (stored by the app): `{ id, target, name, visibility: "private" | "shared", position,
 * definition }` plus a per-person "default view" marker.
 */
export * from "./dates";
export * from "./definition";
export * from "./list";
export * from "./url";
