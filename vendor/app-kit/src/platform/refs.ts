/** Object references (contract §1): `mikroapps://{app}/{name}/{id}`. The organization always comes from the token. */

export const REF_RE = /^mikroapps:\/\/([a-z][a-z0-9_-]*)\/([a-z][a-z0-9_]*)\/([A-Za-z0-9_-]{1,128})$/;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** App key = portal key = OIDC `client_id` of the app. */
export const APP_KEY_RE = /^[a-z][a-z0-9_-]*$/;
/** Resource name (singular, used in refs and types). */
export const RESOURCE_NAME_RE = /^[a-z][a-z0-9_]*$/;

export interface ParsedRef {
  app: string;
  name: string;
  id: string;
}

export function parseRef(ref: string): ParsedRef | null {
  const m = REF_RE.exec(ref);
  return m ? { app: m[1]!, name: m[2]!, id: m[3]! } : null;
}

export function formatRef(app: string, name: string, id: string): string {
  return `mikroapps://${app}/${name}/${id}`;
}

/** `{app}.{name}` */
export const typeOf = (app: string, name: string) => `${app}.${name}`;

/** Helpers bound to one app key. */
export function appRefs(app: string) {
  if (!APP_KEY_RE.test(app)) throw new Error(`invalid app key: ${app}`);
  return {
    app,
    formatRef: (name: string, id: string) => formatRef(app, name, id),
    typeOf: (name: string) => typeOf(app, name),
    /** The ref parsed, when it is one of THIS app's refs. */
    parseOwn: (ref: string): ParsedRef | null => {
      const p = parseRef(ref);
      return p && p.app === app ? p : null;
    },
    isOwn: (ref: string) => parseRef(ref)?.app === app,
  };
}

export type AppRefs = ReturnType<typeof appRefs>;
