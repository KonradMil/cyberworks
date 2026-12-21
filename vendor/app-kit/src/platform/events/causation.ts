/**
 * Causation of the change being made (contract §3.5 / §5). A platform action called with `Mikroapps-Causation` runs
 * inside `withCausation(…)`, and every event emitted while it runs – by whichever service makes the change – carries
 * that causation. Services stay unaware of it (the panel, widgets and jobs never set one).
 *
 * The store is a process-wide singleton (cross-graph.ts rule 2): a module-level AsyncLocalStorage would be a
 * different store in each Next dev module graph and causation would silently get lost.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { globalSingleton } from "../cross-graph";
import type { PlatformEventCausation } from "../db";

export type { PlatformEventCausation } from "../db";

/** The hub drops chains deeper than this; apps neither emit nor call beyond it. */
export const MAX_CAUSATION_DEPTH = 8;
export const CAUSATION_HEADER = "Mikroapps-Causation";

const storage = globalSingleton("causation", () => new AsyncLocalStorage<PlatformEventCausation | null>());

export function withCausation<R>(causation: PlatformEventCausation | null, fn: () => Promise<R>): Promise<R> {
  return storage.run(causation, fn);
}

/** The causation of the surrounding `withCausation`, or null. */
export function currentCausation(): PlatformEventCausation | null {
  return storage.getStore() ?? null;
}

const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const HEADER_RE = new RegExp(`^\\s*(${UUID})\\s*;\\s*(\\d{1,3})\\s*$`);

/**
 * `Mikroapps-Causation: <root uuid>;<depth>` with depth 1–8 (spaces around `;` tolerated).
 * `undefined` = header absent, `null` = malformed (answer 400 – nothing is stored or changed).
 */
export function parseCausationHeader(value: string | null | undefined): PlatformEventCausation | null | undefined {
  if (value === null || value === undefined) return undefined;
  const m = HEADER_RE.exec(value);
  if (!m) return null;
  const depth = Number(m[2]);
  if (!Number.isInteger(depth) || depth < 1 || depth > MAX_CAUSATION_DEPTH) return null;
  return { root: m[1]!.toLowerCase(), depth };
}

/** The header value a caller sends when acting on an event with `causedBy` (depth + 1); null when too deep. */
export function nextCausationHeader(causedBy: PlatformEventCausation): string | null {
  const depth = causedBy.depth + 1;
  return depth > MAX_CAUSATION_DEPTH ? null : `${causedBy.root};${depth}`;
}

/**
 * The causation a reaction to an event works under (§5): the event's chain one level deeper; the root of an event
 * without causation is its own id. Null when the chain would exceed depth 8 (do not react).
 */
export function causationAfter(event: { id: string; causation?: PlatformEventCausation | null }): PlatformEventCausation | null {
  const depth = (event.causation?.depth ?? 0) + 1;
  if (depth > MAX_CAUSATION_DEPTH) return null;
  return { root: event.causation?.root ?? event.id, depth };
}

/**
 * §3.5: a rule started WITHOUT an event – on a schedule or by a person pressing a button – starts a new chain
 * `<run id>;1`; a press made through an action that itself carries causation continues that chain one level deeper
 * (null = refused, depth 8 reached).
 */
export function chainForRun(runId: string, pressedUnder: PlatformEventCausation | null = currentCausation()): PlatformEventCausation | null {
  if (!pressedUnder) return { root: runId, depth: 1 };
  const depth = pressedUnder.depth + 1;
  return depth > MAX_CAUSATION_DEPTH ? null : { root: pressedUnder.root, depth };
}
