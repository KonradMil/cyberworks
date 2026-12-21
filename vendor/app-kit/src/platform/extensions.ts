/**
 * Building tools (contract §3.9): who may read and change a company's CONFIGURATION (custom field definitions, saved
 * views, automation rules, panels, forms' drafts…) through the platform API.
 *
 * Effective rights = the token's `{app}:extensions:*` scopes ∩ the panel's own rules (§2.1):
 *
 * | principal            | read                                | write                                             |
 * |----------------------|-------------------------------------|---------------------------------------------------|
 * | `user`               | the panel's rule (app callback)     | the panel's rule (app callback)                   |
 * | `service` (API key)  | as the owner                        | as the owner WITHOUT a person: no private objects |
 * | `app` (another app)  | as the owner                        | never – `403 forbidden` + `userMessage`           |
 *
 * And an app's own automations never hold its extensions write scope (a rule cannot rewrite rules):
 * `automationScopes(...)` drops them.
 *
 * Generic over the app's role model: the app passes its owner role and the panel callbacks (the same functions its
 * settings screens use). Unify the five apps' `extensions.ts` (Bookworks, SignWorks, TableWorks, FormWorks) and
 * KanbanWorks' `rights: "configuration"`.
 */
import { failures } from "./actions/types";
import type { BasePrincipal } from "./principal";
import { EXTENSION_TEXTS } from "./texts";

export const extensionScopes = (app: string) => ({ read: `${app}:extensions:read`, write: `${app}:extensions:write` }) as const;

export { EXTENSION_TEXTS };

export interface ExtensionRightsOptions<P extends BasePrincipal, Area extends string> {
  app: string;
  /** The local role whose rules a company-level principal gets ("owner" in Bookworks/TableWorks/FormWorks, "admin" in SignWorks/KanbanWorks). */
  ownerRole: string;
  /** May this PERSON (role ≠ null) read the area in the panel? */
  canPanelRead(principal: P, area: Area): boolean;
  /** May this PERSON change the area in the panel? */
  canPanelWrite(principal: P, area: Area): boolean;
  texts?: Partial<typeof EXTENSION_TEXTS>;
}

export function createExtensionRights<P extends BasePrincipal, Area extends string = string>(opts: ExtensionRightsOptions<P, Area>) {
  const t = { ...EXTENSION_TEXTS, ...opts.texts };
  const scopes = extensionScopes(opts.app);
  const isPerson = (p: P) => p.subjectType === "user";

  /** The local role whose panel rules apply: the person's own; company-level principals act as the owner. */
  const effectiveRole = (p: P): string => p.role ?? opts.ownerRole;

  function canRead(p: P, area: Area): boolean {
    if (!isPerson(p)) return true;
    return opts.canPanelRead(p, area);
  }

  function canWrite(p: P, area: Area): boolean {
    if (p.subjectType === "app") return false;
    if (!isPerson(p)) return true;
    return opts.canPanelWrite(p, area);
  }

  /** Throws the contract 403 for a configuration write the principal may not make (inside an action's `run`). */
  function requireWrite(p: P, area: Area): void {
    if (p.subjectType === "app") throw failures.forbidden(`apps may not change ${opts.app} configuration`, t.appForbidden);
    if (!canWrite(p, area)) throw failures.forbidden(`the role may not change ${area}`, t.roleForbidden);
  }

  /** For read ACTIONS of configuration (lists simply filter with `canRead`). */
  function requireRead(p: P, area: Area): void {
    if (!canRead(p, area)) throw failures.forbidden(`the role may not read ${area}`, t.readForbidden);
  }

  /**
   * Private, per-person objects (a personal view): only a person has them. A `service` acts as the owner without a
   * person – it neither sees nor creates other people's private objects.
   */
  function requirePerson(p: P): void {
    if (!isPerson(p)) throw failures.forbidden("private objects belong to a person", t.personRequired);
  }

  /** Is this private object visible to the principal (its owner's `sub` compared with the token's)? */
  const seesPrivate = (p: P, ownerSub: string | null | undefined) => isPerson(p) && !!ownerSub && ownerSub === p.subject;

  /** The scopes an automation of this app acts with: never its own extensions scopes. */
  const automationScopes = (all: readonly string[]) => all.filter((s) => s !== scopes.write && s !== scopes.read);

  return { scopes, effectiveRole, canRead, canWrite, requireRead, requireWrite, requirePerson, seesPrivate, automationScopes, texts: t };
}

export type ExtensionRights<P extends BasePrincipal, Area extends string = string> = ReturnType<typeof createExtensionRights<P, Area>>;
