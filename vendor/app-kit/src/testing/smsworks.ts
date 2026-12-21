/**
 * A fake SmsWorks for the fake portal: serves `smsworks.message.send` with SmsWorks' answers (strict input schema,
 * idempotent keys, 409 / 422 / 429 / 5xx) so apps can test their SMS path end to end through `createSmsWorksClient`.
 *
 *   const smsworks = createFakeSmsWorks();
 *   const portal = createFakePortal({ apps: [smsworks], ownApp: "bookworks" });
 *   smsworks.outcome = "budget_exceeded";            // or queue one-off outcomes: smsworks.next.push("server_error")
 *   expect(smsworks.messages).toHaveLength(1);
 */
import type { FakeActionCall, FakeApp } from "./index";

/**
 * - `queued` (default): 200 with the message.
 * - `refused` / `limit_exceeded`: 409 `conflict` (SmsWorks' monthly limit, no reason).
 * - `budget_exceeded`: 409 `conflict` with `details.reason = "budget_exceeded"` and a Polish `userMessage`.
 * - `invalid_recipient` / `invalid_text`: 422 with a detail at `/to` / `/text`.
 * - `rate_limited`: 429 with `Retry-After: 30`; `server_error`: 503 (neither is stored for the key).
 * - `not_enabled`: SmsWorks is not enabled for the company – as `outcome` it leaves the catalogue and the token
 *   endpoint answers `invalid_target`; a request with an earlier token gets 403 `organization_unavailable`.
 * - `no_confidential`: an SmsWorks older than `confidential` – that property is rejected as unknown (422).
 */
export type FakeSmsWorksOutcome =
  | "queued"
  | "refused"
  | "limit_exceeded"
  | "budget_exceeded"
  | "invalid_recipient"
  | "invalid_text"
  | "rate_limited"
  | "server_error"
  | "not_enabled"
  | "no_confidential";

export interface FakeSmsMessage {
  id: string;
  organizationId: string;
  to: string;
  text: string;
  confidential: boolean;
  stripDiacritics: boolean | null;
  idempotencyKey: string | null;
  causation: string | null;
}

export interface FakeSmsWorks extends FakeApp {
  /** The outcome of every call (change it between calls); `not_enabled` also hides the app. */
  outcome: FakeSmsWorksOutcome;
  /** One-off outcomes taken before `outcome`, first in first out (`not_enabled` here answers 403 only). */
  next: FakeSmsWorksOutcome[];
  /** Queued messages (one per accepted idempotency key). */
  messages: FakeSmsMessage[];
}

const KNOWN = ["to", "text", "stripDiacritics", "confidential"] as const;

export function createFakeSmsWorks(opts: { apiBase?: string; outcome?: FakeSmsWorksOutcome } = {}): FakeSmsWorks {
  const stored = new Map<string, { body: string; status: number; answer: unknown }>();
  const fail = (status: number, body: unknown, headers?: Record<string, string>) => ({ status, body, ...(headers ? { headers } : {}) });

  function answer(call: FakeActionCall, outcome: FakeSmsWorksOutcome) {
    if (call.action !== "smsworks.message.send") return fail(404, { error: "not_found", message: "unknown action" });
    if (outcome === "not_enabled") return fail(403, { error: "organization_unavailable" });
    if (!call.token.scope.split(" ").includes("smsworks:messages:write")) return fail(403, { error: "insufficient_scope" });
    if (outcome === "rate_limited") return fail(429, { error: "rate_limited", message: "too many messages in a short time – retry later" }, { "Retry-After": "30" });
    if (outcome === "server_error") return fail(503, { error: "unavailable" });

    const input = call.input;
    const allowed: readonly string[] = outcome === "no_confidential" ? KNOWN.filter((k) => k !== "confidential") : KNOWN;
    const details: Array<{ path: string; message: string }> = [];
    for (const k of Object.keys(input)) if (!allowed.includes(k)) details.push({ path: `/${k}`, message: "unknown property" });
    if (typeof input.to !== "string" || input.to.length < 1 || input.to.length > 64) details.push({ path: "/to", message: "Podaj numer odbiorcy." });
    if (typeof input.text !== "string" || input.text.length < 1 || input.text.length > 2000) details.push({ path: "/text", message: "Wpisz treść wiadomości." });
    for (const k of ["stripDiacritics", "confidential"]) if (input[k] !== undefined && typeof input[k] !== "boolean") details.push({ path: `/${k}`, message: "expected boolean" });
    if (details.length) return fail(422, { error: "validation_failed", message: "input does not match the action's schema", details });

    if (outcome === "invalid_recipient") return fail(422, { error: "validation_failed", message: "input does not satisfy the action's rules", details: [{ path: "/to", message: "Nieprawidłowy numer telefonu." }] });
    if (outcome === "invalid_text") return fail(422, { error: "validation_failed", message: "input does not satisfy the action's rules", details: [{ path: "/text", message: "Wiadomość jest za długa." }] });
    if (outcome === "refused" || outcome === "limit_exceeded") return fail(409, { error: "conflict", message: "monthly SMS limit reached" });
    if (outcome === "budget_exceeded") {
      return fail(409, { error: "conflict", message: "the company's mikroapps budget is used up", userMessage: "Wyczerpano miesięczny budżet firmy w mikroapps.", details: { reason: "budget_exceeded" } });
    }
    const message: FakeSmsMessage = {
      id: crypto.randomUUID(),
      organizationId: call.token.organizationId,
      to: input.to as string,
      text: input.text as string,
      confidential: input.confidential === true,
      stripDiacritics: typeof input.stripDiacritics === "boolean" ? input.stripDiacritics : null,
      idempotencyKey: call.idempotencyKey,
      causation: call.causation,
    };
    app.messages.push(message);
    return fail(200, { data: { id: message.id, ref: `mikroapps://smsworks/message/${message.id}`, type: "smsworks.message", status: "queued" } });
  }

  const app: FakeSmsWorks = {
    app: "smsworks",
    name: "SmsWorks",
    apiBase: opts.apiBase ?? "https://smsworks.test/api/v1",
    scopes: [
      { name: "smsworks:messages:read", access: "read" },
      { name: "smsworks:messages:write", access: "write" },
    ],
    resources: [{ type: "smsworks.message", name: "message", collection: "messages", readScope: "smsworks:messages:read" }],
    actions: [{ name: "smsworks.message.send", title: "Wyślij SMS", effect: "irreversible", scope: "smsworks:messages:write", resource: "message" }],
    outcome: opts.outcome ?? "queued",
    next: [],
    messages: [],
    get enabled() {
      return app.outcome !== "not_enabled";
    },
    onAction(call) {
      const outcome = app.next.shift() ?? app.outcome;
      // SmsWorks' idempotency (contract §3.5): a replayed key answers the stored outcome; another body is a conflict.
      const key = call.idempotencyKey ? `${call.token.organizationId}|${call.idempotencyKey}` : null;
      const bodyText = JSON.stringify(call.input);
      const prior = key ? stored.get(key) : undefined;
      if (prior) {
        if (prior.body !== bodyText) return fail(409, { error: "idempotency_conflict", message: "this Idempotency-Key was used with a different request body" });
        return { status: prior.status, body: prior.answer, headers: { "Idempotent-Replay": "true" } };
      }
      const r = answer(call, outcome);
      // 429, 5xx and 403 are not stored for the key (the same request may be retried).
      if (key && r.status !== 429 && r.status < 500 && r.status !== 403) stored.set(key, { body: bodyText, status: r.status, answer: r.body });
      return r;
    },
  };
  return app;
}
