/**
 * SMS through SMSAPI.pl – port of Bookworks `packages/notifications/src/smsapi/{client,phone,errors}.ts` and
 * `sms/encoding.ts`, reduced to what `sendSms` needs. The typed errors are kept so the caller can tell permanent
 * failures (bad number, bad token, no points) from retryable ones (`retryable`).
 *
 * Environment: `SMSAPI_TOKEN` (OAuth token, never logged – it is redacted from every error text), `SMSAPI_SENDER`
 * (registered sender name; empty = the account default).
 */

// ---------------------------------------------------------------------------------------------------------------
// Errors

export type SmsApiErrorKind =
  | "auth"
  | "insufficient_funds"
  | "invalid_number"
  | "invalid_sender"
  | "duplicate"
  | "invalid_request"
  | "not_configured"
  | "rate_limited"
  | "server"
  | "timeout"
  | "network";

export interface SmsApiErrorInit {
  apiCode?: number | string;
  httpStatus?: number;
  /** Message returned by the API (already redacted). */
  apiMessage?: string;
  cause?: unknown;
}

export class SmsApiError extends Error {
  readonly kind: SmsApiErrorKind;
  /** Whether retrying the same request later can succeed. */
  readonly retryable: boolean;
  readonly apiCode?: number | string;
  readonly httpStatus?: number;
  readonly apiMessage?: string;

  constructor(kind: SmsApiErrorKind, message: string, retryable: boolean, init: SmsApiErrorInit = {}) {
    super(message, init.cause !== undefined ? { cause: init.cause } : undefined);
    this.name = "SmsApiError";
    this.kind = kind;
    this.retryable = retryable;
    this.apiCode = init.apiCode;
    this.httpStatus = init.httpStatus;
    this.apiMessage = init.apiMessage;
  }
}

/** Invalid/expired token, missing permission or IP not allowed (codes 101, 102, 105, 401, 1000). */
export class SmsApiAuthError extends SmsApiError {
  constructor(message: string, init?: SmsApiErrorInit) {
    super("auth", message, false, init);
    this.name = "SmsApiAuthError";
  }
}

/** Not enough points on the account (code 103). */
export class SmsApiInsufficientFundsError extends SmsApiError {
  constructor(message: string, init?: SmsApiErrorInit) {
    super("insufficient_funds", message, false, init);
    this.name = "SmsApiInsufficientFundsError";
  }
}

/** No valid recipient (code 13, or rejected locally before calling the API). */
export class SmsApiInvalidNumberError extends SmsApiError {
  constructor(message: string, init?: SmsApiErrorInit) {
    super("invalid_number", message, false, init);
    this.name = "SmsApiInvalidNumberError";
  }
}

/** Sender name not registered/active on the account (code 14). */
export class SmsApiInvalidSenderError extends SmsApiError {
  constructor(message: string, init?: SmsApiErrorInit) {
    super("invalid_sender", message, false, init);
    this.name = "SmsApiInvalidSenderError";
  }
}

/** A message with the same `idx` was sent in the last 24 h (code 53, with `check_idx`) – i.e. already delivered. */
export class SmsApiDuplicateError extends SmsApiError {
  constructor(message: string, init?: SmsApiErrorInit) {
    super("duplicate", message, false, init);
    this.name = "SmsApiDuplicateError";
  }
}

/** Rate limited (HTTP 429, codes 52, 203), server failure (HTTP 5xx, codes 8, 201), timeouts, network. */
export class SmsApiRetryableError extends SmsApiError {
  constructor(kind: "rate_limited" | "server" | "timeout" | "network", message: string, init?: SmsApiErrorInit) {
    super(kind, message, true, init);
    this.name = "SmsApiRetryableError";
  }
}

/** Any other rejected request (bad parameters, message too long, …). Not retryable. */
export class SmsApiRequestError extends SmsApiError {
  constructor(message: string, init?: SmsApiErrorInit) {
    super("invalid_request", message, false, init);
    this.name = "SmsApiRequestError";
  }
}

/** `SMSAPI_TOKEN` is not set: permanent until the environment changes. */
export class SmsNotConfiguredError extends SmsApiError {
  constructor() {
    super("not_configured", "SMSAPI_TOKEN is not set", false);
    this.name = "SmsNotConfiguredError";
  }
}

const AUTH_CODES = new Set([101, 102, 105, 401, 1000]);
const SERVER_CODES = new Set([8, 201]);
const RATE_CODES = new Set([52, 203]);

/** Map an SMSAPI error response to a typed error. */
export function mapSmsApiError(
  httpStatus: number,
  body: { error?: unknown; message?: unknown } | undefined,
  redact: (s: string) => string,
): SmsApiError {
  const rawCode = body?.error;
  const numeric =
    typeof rawCode === "number" ? rawCode : typeof rawCode === "string" && /^\d+$/.test(rawCode) ? Number(rawCode) : undefined;
  const apiCode = numeric ?? (typeof rawCode === "string" ? rawCode : undefined);
  const apiMessage = typeof body?.message === "string" ? redact(body.message) : undefined;
  const init: SmsApiErrorInit = { apiCode, httpStatus, apiMessage };
  const detail = apiCode !== undefined ? `SMSAPI error ${apiCode}` : `HTTP ${httpStatus}`;
  const suffix = ` (${detail}${apiMessage ? `: ${apiMessage}` : ""})`;

  if (
    (numeric !== undefined && AUTH_CODES.has(numeric)) ||
    apiCode === "authorization_failed" ||
    httpStatus === 401 ||
    httpStatus === 403
  ) {
    return new SmsApiAuthError(`SMSAPI authorization failed${suffix}`, init);
  }
  if (numeric === 103) return new SmsApiInsufficientFundsError(`Not enough SMSAPI points${suffix}`, init);
  if (numeric === 13) return new SmsApiInvalidNumberError(`No valid recipient phone number${suffix}`, init);
  if (numeric === 14) return new SmsApiInvalidSenderError(`Invalid sender name${suffix}`, init);
  if (numeric === 53) return new SmsApiDuplicateError(`Duplicate message idx${suffix}`, init);
  if ((numeric !== undefined && RATE_CODES.has(numeric)) || httpStatus === 429) {
    return new SmsApiRetryableError("rate_limited", `SMSAPI rate limit exceeded${suffix}`, init);
  }
  if ((numeric !== undefined && SERVER_CODES.has(numeric)) || httpStatus >= 500) {
    return new SmsApiRetryableError("server", `SMSAPI server error${suffix}`, init);
  }
  return new SmsApiRequestError(`SMSAPI rejected the request${suffix}`, init);
}

// ---------------------------------------------------------------------------------------------------------------
// Phone numbers

export type PhoneNormalizationResult =
  | { ok: true; /** Digits with country code, no `+` (SMSAPI format). */ msisdn: string }
  | { ok: false; reason: string };

/**
 * Normalizes a phone number to SMSAPI's `48xxxxxxxxx` form. Accepts E.164 (`+48600100200`), `0048…`, bare 9-digit
 * Polish numbers and international numbers with `+`.
 */
export function normalizePhone(input: string): PhoneNormalizationResult {
  const trimmed = (input ?? "").trim();
  if (trimmed === "") return { ok: false, reason: "empty" };
  if (!/^[+\d\s\-().\/]+$/.test(trimmed) || (trimmed.match(/\+/g)?.length ?? 0) > 1) {
    return { ok: false, reason: "invalid_characters" };
  }
  if (trimmed.includes("+") && !/^\(?\+/.test(trimmed)) return { ok: false, reason: "invalid_characters" };
  let digits = trimmed.replace(/\D/g, "");
  let international = trimmed.includes("+");
  if (!international && digits.startsWith("00")) {
    digits = digits.slice(2);
    international = true;
  }
  let national: string;
  if (international) {
    if (!digits.startsWith("48")) {
      if (digits.length < 8 || digits.length > 15 || digits.startsWith("0")) return { ok: false, reason: "invalid_length" };
      return { ok: true, msisdn: digits };
    }
    national = digits.slice(2);
  } else if (digits.length === 9) {
    national = digits;
  } else if (digits.length === 11 && digits.startsWith("48")) {
    national = digits.slice(2);
  } else {
    return { ok: false, reason: "invalid_length" };
  }
  if (national.length !== 9) return { ok: false, reason: "invalid_length" };
  if (national.startsWith("0")) return { ok: false, reason: "invalid_polish_number" };
  return { ok: true, msisdn: `48${national}` };
}

// ---------------------------------------------------------------------------------------------------------------
// GSM-7 text

// Basic GSM 03.38 character set (default alphabet), excluding ESC.
const GSM_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?" +
  "¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
// Extension table characters (ESC + char: 2 septets each).
const GSM_EXTENDED = "\f^{}\\[~]|€";
const BASIC_SET = new Set(Array.from(GSM_BASIC));
const EXTENDED_SET = new Set(Array.from(GSM_EXTENDED));

/** One SMS in GSM-7: 160 septets. */
export const GSM7_SINGLE_SMS = 160;

export function isGsm7Char(ch: string): boolean {
  return BASIC_SET.has(ch) || EXTENDED_SET.has(ch);
}

/** Length in GSM-7 septets (extension characters count 2). Assumes `text` is GSM-7 (see {@link toGsm7}). */
export function gsm7Length(text: string): number {
  let n = 0;
  for (const ch of text) n += EXTENDED_SET.has(ch) ? 2 : 1;
  return n;
}

const POLISH: Record<string, string> = {
  ą: "a", ć: "c", ę: "e", ł: "l", ń: "n", ó: "o", ś: "s", ź: "z", ż: "z",
  Ą: "A", Ć: "C", Ę: "E", Ł: "L", Ń: "N", Ó: "O", Ś: "S", Ź: "Z", Ż: "Z",
};
const TYPOGRAPHY: Record<string, string> = {
  "„": '"', "”": '"', "“": '"', "«": '"', "»": '"', "‘": "'", "’": "'", "‚": "'",
  "–": "-", "—": "-", "−": "-", "…": "...", " ": " ", " ": " ", " ": " ",
};

/**
 * Pure GSM-7 text: Polish diacritics transliterated (ą→a, Ł→L), typographic quotes/dashes/ellipsis replaced,
 * other accented Latin letters stripped of their accent, and anything still outside GSM-7 (emoji, Cyrillic…)
 * replaced by `?` – so the message never falls back to UCS-2 (70 characters).
 */
export function toGsm7(text: string): string {
  return Array.from(text)
    .map((ch) => {
      const mapped = POLISH[ch] ?? TYPOGRAPHY[ch] ?? ch;
      if (Array.from(mapped).every(isGsm7Char)) return mapped;
      const base = ch.normalize("NFD").replace(/[̀-ͯ]/g, "");
      return base !== ch && Array.from(base).every(isGsm7Char) ? base : "?";
    })
    .join("");
}

/** Cuts `text` (GSM-7) to at most `max` septets, ending with `...` when it had to cut. */
export function truncateGsm7(text: string, max: number): string {
  if (gsm7Length(text) <= max) return text;
  const ellipsis = "...";
  const budget = Math.max(0, max - ellipsis.length);
  let out = "";
  let used = 0;
  for (const ch of text) {
    const w = EXTENDED_SET.has(ch) ? 2 : 1;
    if (used + w > budget) break;
    out += ch;
    used += w;
  }
  return out.trimEnd() + ellipsis;
}

// ---------------------------------------------------------------------------------------------------------------
// SMSAPI client (sendSms only)

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const SMSAPI_BASE_URL = "https://api.smsapi.pl";

export interface SmsApiClientOptions {
  /** OAuth token generated in the SMSAPI panel. Never logged. */
  token: string;
  fetch?: FetchLike;
  baseUrl?: string;
  /** Per-request timeout in milliseconds. Default 15 000. */
  timeoutMs?: number;
}

export interface SendSmsInput {
  /** Recipient, e.g. E.164 `+48600100200`. */
  to: string;
  message: string;
  /** Sender name registered in SMSAPI; omit for the account default. */
  from?: string;
  /**
   * Own message id (`[0-9a-zA-Z]`, ≤ 255). Sent with `check_idx`, so a retry of an already delivered message is
   * rejected by SMSAPI as {@link SmsApiDuplicateError} instead of being sent twice.
   */
  idx?: string;
}

export interface SendSmsResult {
  ids: string[];
  points: number;
}

export interface SmsSender {
  sendSms(input: SendSmsInput): Promise<SendSmsResult>;
}

const IDX_RE = /^[0-9a-zA-Z]{1,255}$/;

export function createSmsApiClient(options: SmsApiClientOptions): SmsSender {
  const token = options.token?.trim();
  if (!token) throw new SmsNotConfiguredError();
  const fetchImpl: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const baseUrl = (options.baseUrl ?? SMSAPI_BASE_URL).replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? 15_000;
  const redact = (s: string) => (s.includes(token) ? s.split(token).join("[redacted]") : s);

  async function post(path: string, body: URLSearchParams): Promise<{ status: number; json: unknown; text: string }> {
    const timeout = AbortSignal.timeout(timeoutMs);
    let res: Response;
    try {
      res = await fetchImpl(`${baseUrl}${path}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
        },
        body: body.toString(),
        signal: timeout,
      });
    } catch (err) {
      if (timeout.aborted) throw new SmsApiRetryableError("timeout", `SMSAPI request timed out after ${timeoutMs} ms`);
      const reason = err instanceof Error ? redact(err.message) : "unknown error";
      throw new SmsApiRetryableError("network", `SMSAPI request failed: ${reason}`);
    }
    let text: string;
    try {
      text = await res.text();
    } catch {
      throw new SmsApiRetryableError("network", "SMSAPI response could not be read", { httpStatus: res.status });
    }
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { status: res.status, json, text };
  }

  function check(res: { status: number; json: unknown; text: string }): Record<string, unknown> {
    const obj = res.json && typeof res.json === "object" ? (res.json as Record<string, unknown>) : undefined;
    if (obj && obj.error !== undefined && obj.error !== null) throw mapSmsApiError(res.status, obj, redact);
    if (!obj) {
      const m = /^ERROR:(\d+)/.exec(res.text.trim());
      if (m) throw mapSmsApiError(res.status, { error: Number(m[1]) }, redact);
    }
    if (res.status < 200 || res.status >= 300) throw mapSmsApiError(res.status, obj, redact);
    if (!obj) {
      throw new SmsApiRetryableError("server", `SMSAPI returned an unexpected response (HTTP ${res.status})`, {
        httpStatus: res.status,
      });
    }
    return obj;
  }

  return {
    async sendSms(input) {
      const phone = normalizePhone(input.to);
      if (!phone.ok) throw new SmsApiInvalidNumberError(`Invalid recipient phone number: ${phone.reason}`);
      if (input.message.trim() === "") throw new SmsApiRequestError("SMS message is empty");
      if (input.idx !== undefined && !IDX_RE.test(input.idx)) {
        throw new SmsApiRequestError("idx must be 1-255 characters [0-9a-zA-Z]");
      }
      const params = new URLSearchParams();
      params.set("to", phone.msisdn);
      params.set("message", input.message);
      params.set("format", "json");
      params.set("encoding", "utf-8");
      // One part only: a longer text is a bug here, never a reason to pay for several SMS.
      params.set("max_parts", "1");
      if (input.from?.trim()) params.set("from", input.from.trim());
      if (input.idx !== undefined) {
        params.set("idx", input.idx);
        params.set("check_idx", "1");
      }
      const obj = check(await post("/sms.do", params));
      const list = Array.isArray(obj.list) ? (obj.list as Record<string, unknown>[]) : [];
      for (const item of list) {
        if (item.error !== undefined && item.error !== null) throw mapSmsApiError(200, item, redact);
      }
      return {
        ids: list.map((item) => String(item.id ?? "")),
        points: list.reduce((sum, item) => sum + (Number(item.points) || 0), 0),
      };
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Process-wide sender

const g = globalThis as unknown as { __cyberworksSms?: SmsSender };

export function setSmsSender(sender: SmsSender | undefined): void {
  g.__cyberworksSms = sender;
}

/** The configured sender; throws {@link SmsNotConfiguredError} without `SMSAPI_TOKEN`. */
export function getSmsSender(env: NodeJS.ProcessEnv = process.env): SmsSender {
  g.__cyberworksSms ??= createSmsApiClient({ token: env.SMSAPI_TOKEN ?? "" });
  return g.__cyberworksSms;
}

/** `SMSAPI_SENDER` (empty = account default). */
export function smsSenderName(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.SMSAPI_SENDER?.trim() || undefined;
}
