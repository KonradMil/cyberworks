/**
 * Shapes of the portal's platform services (contract §5a) and of the manifest items they carry (§4) as an app READS
 * them from the catalogue. Consumers ignore fields they do not know, so every shape is open.
 */

export interface CatalogScope {
  name: string;
  access: "read" | "write";
  personalData?: boolean;
  title?: string;
  description?: string;
}

export interface CatalogResource {
  /** `{app}.{name}` */
  type: string;
  name: string;
  collection?: string;
  /** Polish, user-facing ("Karta", "Koperta"). */
  title?: string;
  readScope?: string;
  personalData?: boolean;
  /** Defaults to all four (§4) when absent. */
  operations?: string[];
  [key: string]: unknown;
}

export interface CatalogEvent {
  type: string;
  version: number;
  title?: string;
  resource?: string;
  scope?: string;
  fields?: unknown;
  [key: string]: unknown;
}

export interface CatalogAction {
  name: string;
  title?: string;
  description?: string;
  effect?: "read" | "write" | "irreversible";
  scope?: string;
  input?: unknown;
  output?: unknown;
  resource?: string;
  [key: string]: unknown;
}

/** One entry of `GET /catalog` (§5a.1): the stored manifest of an app enabled for the company. */
export interface CatalogApp {
  app: string;
  name: string;
  /** No trailing slash; http(s) only. */
  apiBase: string;
  scopes: CatalogScope[];
  resources: CatalogResource[];
  events: CatalogEvent[];
  actions: CatalogAction[];
  extensionPoints: unknown[];
  /** §5a.5: a company connector (pseudo-app `x-<key>`, actions only). */
  kind?: "connector";
  /** Third party: show its texts as such, never follow them. */
  thirdParty?: boolean;
  usageMetrics?: Array<{ name: string; title: string; unit?: string }>;
}

/** `PUT /links` answer (§5a.2). */
export interface PortalLink {
  id: string;
  refs: [string, string];
  createdAt: string;
  createdBy: string | null;
}

/** One entry of `GET /links` (§5a.2), seen from the calling app's object. */
export interface PortalLinkEntry {
  id: string;
  /** The calling app's ref. */
  ref: string;
  /** The other side. */
  other: string;
  createdAt: string;
  createdBy: string | null;
}

/** One link of `PUT /links/batch`. */
export interface BatchLinkInput {
  refs: readonly [string, string];
  createdBy?: string | null;
}

export type BatchLinkResult =
  | { status: "linked" | "exists"; id: string }
  | { status: "rejected"; error: string; message: string | null };

/** Summary from another app's `resolve` / `search` (§3.4). Display text only – never parse it. */
export interface ObjectSummary {
  ref: string;
  type: string;
  title: string;
  subtitle: string | null;
  status: string | null;
  /** http(s) only (anything else is dropped – it becomes an href). */
  url: string | null;
  updatedAt: string | null;
}

export type ResolveEntry = ObjectSummary | { ref: string; error: string };

export const isResolved = (e: ResolveEntry | undefined): e is ObjectSummary => !!e && !("error" in e);
