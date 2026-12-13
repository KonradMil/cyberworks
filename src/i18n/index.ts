/**
 * Single typed entry point for all UI text (Polish only for now; never hard-code UI text in components).
 *
 *   import { t } from "@/i18n";
 *   t.app.name                    // shared strings (src/i18n/pl.ts)
 *   t.shellUi.rail.nav.alerts     // module strings (src/i18n/modules/<module>.ts), under the module key
 *
 * Convention: shared/app-wide strings live in `pl.ts`; every feature module keeps its strings in its own file
 * `modules/<module>.ts` exporting one `as const` object, registered below under a module key (one line per module).
 * When a second locale arrives, `Messages` is the contract it must satisfy.
 */
import { pl } from "./pl";
import { shellUi } from "./modules/shell-ui";
import { overview } from "./modules/overview";
import { rules } from "./modules/rules";
import { alerts } from "./modules/alerts";
import { notify } from "./modules/notify";
import { panel } from "./modules/panel";
import { events } from "./modules/events";
import { sources } from "./modules/sources";
import { settings } from "./modules/settings";

/** Module texts by module key (keys must not collide with the top-level keys of `pl`). */
export const moduleMessages = {
  shellUi,
  overview,
  rules,
  alerts,
  notify,
  panel,
  events,
  sources,
  settings,
} as const;

type Collisions = keyof typeof pl & keyof typeof moduleMessages;
// Compile-time guard: a module key shadowing a shared section would silently hide strings.
const noCollisions: [Collisions] extends [never] ? true : never = true;
void noCollisions;

export const messages = { ...pl, ...moduleMessages } as const;
export type Messages = typeof messages;
export type ModuleKey = keyof typeof moduleMessages;

/** All UI strings: `t.<shared section>.…` or `t.<module>.…`. */
export const t: Messages = messages;
