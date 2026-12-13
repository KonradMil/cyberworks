/**
 * Group keys – the one place their format is defined. The alerts service groups findings and matches mutes by
 * `(ruleId, groupKey)`, so these strings must stay stable.
 */

/** `account:<sub|key>` – `actorSub` when known, else the HMAC `actorKey`. */
export function accountKey(account: string): string {
  return `account:${account}`;
}

/** `ip:<normalised ip>`. */
export function ipKey(ip: string): string {
  return `ip:${ip}`;
}

/** `source:<sourceId>`. */
export function sourceKey(sourceId: string): string {
  return `source:${sourceId}`;
}

/** `account:<sub>|country:<CC>` (admin-new-country). */
export function accountCountryKey(actorSub: string, country: string): string {
  return `account:${actorSub}|country:${country.toUpperCase()}`;
}

/** The account an event is about: `actorSub`, else `actorKey`, else null (cannot be account-keyed). */
export function accountOf(event: { actorSub: string | null; actorKey: string | null }): string | null {
  return event.actorSub ?? event.actorKey ?? null;
}

/** `kind:<event kind>|target:<target>` (serverworks-reported); `kind:<event kind>` when the event has no target. */
export function kindTargetKey(kind: string, target: string | null): string {
  return target == null ? kindKey(kind) : `${kindKey(kind)}|target:${target}`;
}

/** `kind:<event kind>` (internal `engine-truncated` findings of the rules job). */
export function kindKey(kind: string): string {
  return `kind:${kind}`;
}
