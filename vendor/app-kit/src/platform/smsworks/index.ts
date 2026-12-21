/**
 * Sending an SMS through SmsWorks (`smsworks.message.send`, contract §3.5) instead of the app's own SMS provider, so
 * the message is priced, limited and billed in ONE place (SmsWorks, which consumes the company's mikroapps budget).
 *
 *   const sms = createSmsWorksClient({ portal });                  // the process-wide PortalClient
 *   if (smsTransport() === "smsworks") {
 *     const r = await sms.send({ organizationId, to, text, idempotencyKey: `notif-${notification.id}` });
 *     switch (r.status) {
 *       case "queued":      // done – SmsWorks sends it and bills it; keep r.messageId
 *       case "unavailable": // SmsWorks is not usable for this company → the app MAY send directly (old path)
 *       case "refused":     // final (budget, limit, bad number / text) → do NOT send another way
 *       case "retry":       // try again later with the SAME idempotencyKey → never switch to direct sending
 *     }
 *   }
 *
 * The rule behind the four outcomes: `unavailable` is returned only when SmsWorks certainly did not accept the
 * message (no token, not enabled, action unknown), so sending directly cannot send it twice. `retry` covers every
 * case where SmsWorks may or may not have queued it (transport errors, timeouts, 429, 5xx, unexpected answers); a
 * retry with the same key is answered from SmsWorks' idempotency store and never sends twice.
 *
 * The app's manifest must declare `requires: ["smsworks:messages:write"]` (SMSWORKS_WRITE_SCOPE); without it every
 * send is `unavailable` (`no_scope`). Calls are company-level (no person): a background job sends them.
 *
 * `confidential: true` (OTP codes) is sent only when true. SmsWorks versions without that field reject unknown input
 * with `422` naming `/confidential`; that answer maps to `unavailable` (`confidential_unsupported`), so the caller
 * falls back to its direct path instead of sending a one-time code that SmsWorks would keep readable.
 *
 * The client never logs, and never copies the message text into a result.
 */
import type { PlatformEventCausation } from "../events/causation";
import { PlatformCallError } from "../portal/errors";
import type { CallResult, PortalClient } from "../portal";

export const SMSWORKS_APP = "smsworks";
export const SMSWORKS_SEND_ACTION = "smsworks.message.send";
export const SMSWORKS_WRITE_SCOPE = "smsworks:messages:write";
/** The environment variable read by `smsTransport`. */
export const SMS_TRANSPORT_ENV = "SMS_TRANSPORT";

/** Idempotency keys accepted by the platform (contract §3.5). */
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{1,128}$/;

export interface SmsWorksSendInput {
  organizationId: string;
  /** The recipient's number as the app has it; SmsWorks normalizes and validates it (`invalid_recipient`). */
  to: string;
  text: string;
  /** 1–128 characters of [A-Za-z0-9_-], stable for the message (e.g. `notif-<id>`): reuse it on every retry. */
  idempotencyKey: string;
  /** The text is not kept readable in SmsWorks after sending (one-time codes). Sent only when true. */
  confidential?: boolean;
  /** SmsWorks' optional `stripDiacritics` (fewer parts at the cost of Polish letters). Sent only when given. */
  stripDiacritics?: boolean;
  /**
   * The causation of the platform event being handled, as received; the call carries `depth + 1` in
   * `Mikroapps-Causation` (above 8 the send is `refused` with `causation_too_deep`).
   */
  causation?: PlatformEventCausation | null;
}

export type SmsWorksSendResult =
  | { status: "queued"; messageId: string }
  /** SmsWorks did not take the message and cannot for this company now → the direct path is allowed. */
  | { status: "unavailable"; reason: string }
  /** Final – do NOT send the message another way. `message`: SmsWorks' `userMessage` (Polish) when it gave one. */
  | { status: "refused"; reason: "budget_exceeded" | "limit_exceeded" | "invalid_recipient" | "invalid_text" | (string & {}); message: string }
  /** Try again later with the SAME idempotency key; never switch to direct sending. */
  | { status: "retry"; reason: string; retryAfterMs?: number };

export interface SmsWorksClient {
  send(input: SmsWorksSendInput): Promise<SmsWorksSendResult>;
}

export type SmsTransport = "smsworks" | "direct";

/** `SMS_TRANSPORT`: `smsworks` | `direct`; default and anything else `direct` (never throws). */
export function smsTransport(env: Readonly<Record<string, string | undefined>> = process.env): SmsTransport {
  return env[SMS_TRANSPORT_ENV]?.trim().toLowerCase() === "smsworks" ? "smsworks" : "direct";
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" && v ? v : null);

/** The SmsWorks action input (strict schema: to, text, stripDiacritics?, confidential?). */
export function smsWorksSendInput(input: SmsWorksSendInput): Record<string, unknown> {
  return {
    to: input.to,
    text: input.text,
    ...(input.stripDiacritics !== undefined ? { stripDiacritics: input.stripDiacritics } : {}),
    ...(input.confidential === true ? { confidential: true } : {}),
  };
}

function detailPaths(body: unknown): string[] {
  const details = isRecord(body) ? body.details : null;
  return Array.isArray(details) ? details.flatMap((d) => (isRecord(d) && typeof d.path === "string" ? [d.path] : [])) : [];
}

const refused = (reason: string, body: unknown): SmsWorksSendResult => ({
  status: "refused",
  reason,
  message: (isRecord(body) && (str(body.userMessage) ?? str(body.message))) || reason,
});

/** Maps one answer of `POST /actions/smsworks.message.send` to the four outcomes. */
export function mapSmsWorksAnswer(r: CallResult): SmsWorksSendResult {
  const { status, body } = r;
  const error = isRecord(body) ? str(body.error) : null;
  const retryAfter = r.retryAfterMs !== null ? { retryAfterMs: r.retryAfterMs } : {};
  if (status === 200) {
    const data = isRecord(body) && isRecord(body.data) ? body.data : null;
    const id = data ? str(data.id) : null;
    // Queued or not – unknown; the replay of the same key tells.
    return id ? { status: "queued", messageId: id } : { status: "retry", reason: "invalid_response" };
  }
  if (status === 429) return { status: "retry", reason: "rate_limited", ...retryAfter };
  if (status >= 500) return { status: "retry", reason: "server_error", ...retryAfter };
  // 401 after the client's fresh-token retry, 403 (insufficient_scope, organization_unavailable): not accepted.
  if (status === 401) return { status: "unavailable", reason: "unauthorized" };
  if (status === 403) return { status: "unavailable", reason: error ?? "forbidden" };
  // An SmsWorks without the action.
  if (status === 404) return { status: "unavailable", reason: "action_not_found" };
  if (status === 409) {
    if (error === "idempotency_in_progress") return { status: "retry", reason: "idempotency_in_progress", ...retryAfter };
    if (error === "idempotency_conflict") return refused("idempotency_conflict", body);
    // `conflict`: a business rule refused it synchronously – the company budget (`details.reason`) or SmsWorks' own
    // monthly limit (no reason).
    const details = isRecord(body) ? body.details : null;
    return refused((isRecord(details) && str(details.reason)) || "limit_exceeded", body);
  }
  if (status === 422) {
    const paths = detailPaths(body);
    // An SmsWorks older than `confidential` rejects the unknown property: do not let it keep a one-time code.
    if (paths.includes("/confidential")) return { status: "unavailable", reason: "confidential_unsupported" };
    if (paths.includes("/to")) return refused("invalid_recipient", body);
    if (paths.includes("/text")) return refused("invalid_text", body);
    return refused(error ?? "validation_failed", body);
  }
  if (status === 400) return refused(error ?? "invalid_request", body);
  return { status: "retry", reason: "invalid_response", ...retryAfter };
}

/** Maps what `callAction` throws (token, catalogue, transport problems). */
export function mapSmsWorksError(e: unknown): SmsWorksSendResult {
  if (!PlatformCallError.is(e)) return { status: "retry", reason: "transport" };
  switch (e.code) {
    case "app_unavailable":
      return { status: "unavailable", reason: "not_enabled" };
    case "no_scope":
      return { status: "unavailable", reason: "no_scope" };
    case "not_configured":
      return { status: "unavailable", reason: "not_configured" };
    case "causation_too_deep":
      return { status: "refused", reason: "causation_too_deep", message: e.message };
    case "token_failed":
      // 429 / 5xx / discovery trouble = the portal is busy; a 4xx (`invalid_target`: SmsWorks not enabled for the
      // company, `invalid_client`, …) = no token for SmsWorks.
      if (e.retryable || e.status === null) return { status: "retry", reason: "token_unavailable" };
      return { status: "unavailable", reason: e.error ?? "token_refused" };
    default:
      return { status: "retry", reason: "transport" };
  }
}

export function createSmsWorksClient(opts: { portal: Pick<PortalClient, "callAction"> }): SmsWorksClient {
  const { portal } = opts;
  return {
    async send(input) {
      if (!input.organizationId) throw new TypeError("smsworks send: organizationId is required");
      if (!IDEMPOTENCY_KEY_RE.test(input.idempotencyKey)) throw new TypeError("smsworks send: idempotencyKey must be 1–128 characters of [A-Za-z0-9_-]");
      let answer: CallResult;
      try {
        answer = await portal.callAction(SMSWORKS_APP, SMSWORKS_SEND_ACTION, smsWorksSendInput(input), {
          organizationId: input.organizationId,
          idempotencyKey: input.idempotencyKey,
          scopes: [SMSWORKS_WRITE_SCOPE],
          ...(input.causation ? { causedBy: input.causation } : {}),
        });
      } catch (e) {
        return mapSmsWorksError(e);
      }
      return mapSmsWorksAnswer(answer);
    },
  };
}
