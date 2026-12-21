/**
 * Declarative panels ("panele") – pure core (no I/O, no app imports besides zod). Candidate for the shared `app-kit`
 * package: every micro-app declares where panels may appear (manifest `extensionPoints`, kind `panel`), stores
 * definitions per company and renders them; the editor, the API and the AI assistant all write the same JSON.
 *
 * ## Panel definition, format version 1 (public – names never change; an incompatible change = version 2)
 *
 * ```json
 * {
 *   "version": 1,
 *   "placement": "bookworks.customer",
 *   "title": "Pojazdy",
 *   "kind": "linked_list",
 *   "source": {
 *     "app": "tableworks",
 *     "type": "tableworks.record",
 *     "scope": { "property": "table", "ref": "mikroapps://tableworks/table/9b1c…", "label": "Pojazdy" }
 *   },
 *   "columns": [
 *     { "path": "values.fld_rej", "label": "Numer rejestracyjny", "format": "text" },
 *     { "path": "values.fld_przeglad", "label": "Następny przegląd", "format": "date" }
 *   ],
 *   "sort": { "path": "values.fld_przeglad", "direction": "asc" },
 *   "limit": 10,
 *   "actions": { "link": true, "create": { "action": "tableworks.record.create" } }
 * }
 * ```
 *
 * - `placement` – the `target` of a `panel` extension point the HOST app declares (Bookworks: `bookworks.customer` =
 *   the customer card, `bookworks.booking` = the booking details page). The panel appears on every object of that
 *   type. (One slot per target in v1; a host needing several would add an optional `slot` – a compatible change.)
 * - `kind` – `linked_list`: the objects of another app LINKED to the viewed object (portal link registry, contract
 *   §5a.2). Planned kinds, each a new member of the union with its own fields: `details` (one linked object's
 *   fields), `form` (create/edit one object), `chart` (aggregate of linked objects). Readers skip unknown kinds.
 * - `source` – which linked objects: `app` and its resource `type` (`kanbanworks.card`, `signworks.envelope`,
 *   `tableworks.record`); optional `scope` keeps only objects whose `{property}.ref` equals `ref` (records of ONE
 *   TableWorks table: `"property": "table"`; cards of one board: `"property": "board"`). `label` is display only.
 * - `columns` – up to 8, in order: a dot `path` into the other app's object as its API returns it (§3.1) –
 *   `values.<field id>` for TableWorks records, `list.name` for cards, `status`, `updatedAt` – a `label`, and a
 *   `format` (`auto` | `text` | `number` | `percent` | `date` | `datetime` | `boolean`). The object's title is always
 *   the first column and opens the object in its app. A path missing on an object (deleted field) shows as empty.
 * - `sort` – `{ path, direction }` or `null` = the order the objects were linked (oldest first). Empty values last.
 * - `limit` – rows shown before "show all" (1–50, default 10).
 * - `actions.link` – people who may edit the host object can link existing objects (picker limited to the source);
 *   `actions.create` – a create action of the source app (`{app}.{resource}.create`, returning the source type):
 *   "add new" opens a form generated from the container's field definitions (TableWorks tables) or the action's
 *   input schema, creates the object ON BEHALF OF the person and links it.
 *
 * Every object is read from its app with a token on behalf of the person looking (contract §2): a panel never shows
 * what the person could not see there. Readers are lenient (`readPanelDefinition`): a broken column / sort is left
 * out and the panel keeps working; problems with the company's apps (`panelProblems`: app disabled, resource or action
 * gone) degrade the panel instead of breaking the page. Writers are strict (`validatePanelDefinition`).
 *
 * The panel itself (stored by the host app): `{ id, placement, position, definition }` per company.
 */
export * from "./definition";
export * from "./sources";
export * from "./validate";
export * from "./values";
