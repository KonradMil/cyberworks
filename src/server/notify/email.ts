/**
 * Sending e-mail (port of KanbanWorks `src/server/email/*`: transport contract, SMTP transport over nodemailer,
 * AppMailer HTTP API transport, in-memory transport for tests). Plain mail only: text + minimal HTML, no tracking
 * pixels, no remote assets.
 *
 * Transport selection – one place, {@link selectMailTransport}, used by {@link getEmailTransport} and by the worker's
 * start-up check (config.ts):
 * - `APPMAILER_API_URL` + `APPMAILER_API_KEY` both set → AppMailer HTTP API (production: Railway blocks outbound
 *   SMTP); `SMTP_*` are then not needed anywhere;
 * - neither set → SMTP: `SMTP_HOST`, `SMTP_PORT` (default 587), `SMTP_USER` / `SMTP_PASS` (optional) – local Mailpit;
 * - exactly one set → configuration error naming the missing variable.
 * `MAIL_FROM` (e.g. `CyberWorks <no-reply@…>`) is the sender for both. Tests inject a transport
 * (`setEmailTransport(createMemoryTransport())`). Secrets (SMTP password, AppMailer key) never reach a log or an
 * error message: only the SMTP server's error text, or the AppMailer status and error code, are kept.
 */
import { createTransport } from "nodemailer";

export interface EmailAddress {
  name?: string;
  address: string;
}

export type EmailRecipient = string | EmailAddress;

export interface EmailMessage {
  from: EmailRecipient;
  to: EmailRecipient | EmailRecipient[];
  subject: string;
  html: string;
  text: string;
  /**
   * Stable id of this one mail (e.g. alert + severity + recipient), ≤ 200 chars. The AppMailer API uses it to drop a
   * resend of a mail that already went out; SMTP ignores it.
   */
  idempotencyKey?: string;
}

export interface EmailSendResult {
  /** Provider message id (SMTP `Message-ID`, AppMailer message id). */
  messageId: string;
}

export interface EmailTransport {
  send(message: EmailMessage): Promise<EmailSendResult>;
}

export class EmailTransportError extends Error {
  /** Whether retrying later can succeed (temporary SMTP 4xx, AppMailer 409/429/5xx, connection problems). */
  readonly retryable: boolean;
  /** SMTP response code or AppMailer HTTP status, when available. */
  readonly responseCode?: number;

  constructor(message: string, options: { retryable: boolean; responseCode?: number; cause?: unknown }) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "EmailTransportError";
    this.retryable = options.retryable;
    this.responseCode = options.responseCode;
  }
}

/** Format a recipient as `"Name" <address>` (with quotes escaped). */
export function formatAddress(r: EmailRecipient): string {
  if (typeof r === "string") return r;
  if (!r.name) return r.address;
  return `"${r.name.replace(/["\\]/g, "\\$&").replace(/[\r\n]/g, " ")}" <${r.address}>`;
}

/** Basic validation shared by transports: recipients present, no header injection. */
export function assertValidEmailMessage(message: EmailMessage): void {
  const to = Array.isArray(message.to) ? message.to : [message.to];
  if (to.length === 0) throw new EmailTransportError("Email has no recipients", { retryable: false });
  const addresses = [message.from, ...to].map((r) => (typeof r === "string" ? r : r.address));
  for (const a of addresses) {
    if (!a || /[\r\n]/.test(a)) throw new EmailTransportError("Invalid email address", { retryable: false });
  }
  if (/[\r\n]/.test(message.subject)) {
    throw new EmailTransportError("Email subject must not contain line breaks", { retryable: false });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// In-memory transport (tests)

export interface SentEmail extends EmailMessage {
  messageId: string;
  sentAt: Date;
}

export interface MemoryEmailTransport extends EmailTransport {
  /** Messages sent so far, oldest first. */
  readonly sent: readonly SentEmail[];
  /** Messages sent to the given address. */
  sentTo(address: string): SentEmail[];
  /** Make the next `send` call reject with this error (default: retryable failure). */
  failNext(error?: Error): void;
  clear(): void;
}

export function createMemoryTransport(): MemoryEmailTransport {
  const sent: SentEmail[] = [];
  const failures: Error[] = [];
  let counter = 0;
  return {
    get sent() {
      return sent;
    },
    async send(message) {
      const failure = failures.shift();
      if (failure) throw failure;
      assertValidEmailMessage(message);
      counter += 1;
      const messageId = `<${counter}.${Date.now()}@memory.local>`;
      sent.push({ ...message, messageId, sentAt: new Date() });
      return { messageId };
    },
    sentTo(address) {
      const needle = address.toLowerCase();
      return sent.filter((m) =>
        (Array.isArray(m.to) ? m.to : [m.to]).some((r) => (typeof r === "string" ? r : r.address).toLowerCase() === needle),
      );
    },
    failNext(error) {
      failures.push(error ?? new EmailTransportError("Simulated transport failure", { retryable: true }));
    },
    clear() {
      sent.length = 0;
      failures.length = 0;
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// SMTP transport (nodemailer)

export interface SmtpTransportOptions {
  host: string;
  port: number;
  /** Implicit TLS (port 465). For STARTTLS on 587 leave false (the upgrade happens automatically). */
  secure?: boolean;
  auth?: { user: string; pass: string };
}

/** Subset of a nodemailer transporter used here; lets tests inject a fake. */
export interface MailerLike {
  sendMail(mail: { from: string; to: string; subject: string; html: string; text: string }): Promise<{
    messageId?: string;
  }>;
}

function classifySmtpError(err: unknown): { retryable: boolean; responseCode?: number } {
  const e = err as { responseCode?: unknown; code?: unknown };
  const responseCode = typeof e?.responseCode === "number" ? e.responseCode : undefined;
  if (responseCode !== undefined) return { retryable: responseCode >= 400 && responseCode < 500, responseCode };
  const code = typeof e?.code === "string" ? e.code : "";
  // Connection / timeout / DNS problems are temporary; auth / envelope / message errors are not.
  return { retryable: !new Set(["EAUTH", "EENVELOPE", "EMESSAGE"]).has(code) };
}

export function createSmtpTransport(options: SmtpTransportOptions | { mailer: MailerLike }): EmailTransport {
  const mailer: MailerLike =
    "mailer" in options
      ? options.mailer
      : (createTransport({
          host: options.host,
          port: options.port,
          secure: options.secure ?? options.port === 465,
          auth: options.auth,
          connectionTimeout: 10_000,
          greetingTimeout: 10_000,
          socketTimeout: 30_000,
        }) as unknown as MailerLike);

  return {
    async send(message) {
      assertValidEmailMessage(message);
      const to = (Array.isArray(message.to) ? message.to : [message.to]).map(formatAddress).join(", ");
      try {
        const info = await mailer.sendMail({
          from: formatAddress(message.from),
          to,
          subject: message.subject,
          html: message.html,
          text: message.text,
        });
        if (!info.messageId) {
          throw new EmailTransportError("SMTP server accepted the message but returned no Message-ID", {
            retryable: false,
          });
        }
        return { messageId: info.messageId };
      } catch (err) {
        if (err instanceof EmailTransportError) throw err;
        const { retryable, responseCode } = classifySmtpError(err);
        // Only the SMTP error text is used; it never contains the password.
        const reason = err instanceof Error ? err.message : "unknown error";
        throw new EmailTransportError(`SMTP send failed: ${reason}`, { retryable, responseCode, cause: err });
      }
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// AppMailer HTTP API transport

export const APPMAILER_TIMEOUT_MS = 15_000;

export interface AppMailerTransportOptions {
  /** AppMailer origin, e.g. `https://appmailer.example` (a trailing slash is stripped). */
  url: string;
  /** `am_live_…` – sent only in the `Authorization` header, never logged or put in an error. */
  key: string;
  /** Defaults to the global `fetch` (Node 22); tests inject a stub. */
  fetch?: typeof fetch;
}

/** HTTP statuses worth retrying: mailbox not active yet (409), rate limit (429), server errors. */
function appMailerRetryable(status: number): boolean {
  return status === 409 || status === 429 || status >= 500;
}

export function createAppMailerTransport(options: AppMailerTransportOptions): EmailTransport {
  const endpoint = `${options.url.replace(/\/+$/, "")}/api/v1/messages`;
  const key = options.key;
  const doFetch = options.fetch ?? globalThis.fetch;

  return {
    async send(message) {
      assertValidEmailMessage(message);
      const from = typeof message.from === "string" ? { address: message.from } : message.from;
      const to = (Array.isArray(message.to) ? message.to : [message.to]).map((r) => (typeof r === "string" ? r : r.address));
      const body = {
        from: { email: from.address, ...(from.name ? { name: from.name } : {}) },
        to,
        subject: message.subject,
        html: message.html,
        text: message.text,
        ...(message.idempotencyKey ? { idempotencyKey: message.idempotencyKey.slice(0, 200) } : {}),
        trackOpens: false,
        trackClicks: false,
      };

      let res: Response;
      try {
        res = await doFetch(endpoint, {
          method: "POST",
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(APPMAILER_TIMEOUT_MS),
        });
      } catch (err) {
        // No `cause`: the fetch error is not needed and nothing request-related should travel with the error.
        const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
        throw new EmailTransportError(`AppMailer API ${timeout ? "timeout" : "network error"}`, { retryable: true });
      }

      const payload = (await res.json().catch(() => null)) as { id?: unknown; code?: unknown } | null;
      if (res.status === 200 || res.status === 202) {
        if (typeof payload?.id !== "string" || payload.id === "") {
          throw new EmailTransportError("AppMailer API accepted the message but returned no id", {
            retryable: false,
            responseCode: res.status,
          });
        }
        return { messageId: payload.id };
      }
      // Only the status and AppMailer's machine-readable code – never its message, the key or the mail itself.
      const code = typeof payload?.code === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(payload.code) ? payload.code : "";
      throw new EmailTransportError(`AppMailer API ${res.status}${code ? ` ${code}` : ""}`, {
        retryable: appMailerRetryable(res.status),
        responseCode: res.status,
      });
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Transport selection and the process-wide transport

export type MailTransportSelection =
  | {
      kind: "api";
      url: string;
      key: string;
      /** Names of missing or invalid variables (empty = usable). Never values. */
      problems: string[];
    }
  | {
      kind: "smtp";
      host: string;
      port: number;
      auth?: { user: string; pass: string };
      /** Names of missing variables (empty = complete). Never values. */
      problems: string[];
    };

const filled = (v: string | undefined) => (v !== undefined && v.trim() !== "" ? v.trim() : undefined);

/** `https:` anywhere, plain `http:` only for local development and tests. */
function validAppMailerUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1"));
  } catch {
    return false;
  }
}

/**
 * The one place that decides how e-mail is sent: AppMailer API when either `APPMAILER_*` variable is set (both
 * required), SMTP otherwise. `problems` lists variable names that are missing or invalid for the selected transport.
 */
export function selectMailTransport(env: Record<string, string | undefined>): MailTransportSelection {
  const apiUrl = filled(env.APPMAILER_API_URL);
  const apiKey = filled(env.APPMAILER_API_KEY);
  if (apiUrl || apiKey) {
    const problems: string[] = [];
    if (!apiUrl || !validAppMailerUrl(apiUrl)) problems.push("APPMAILER_API_URL");
    if (!apiKey) problems.push("APPMAILER_API_KEY");
    return { kind: "api", url: (apiUrl ?? "").replace(/\/+$/, ""), key: apiKey ?? "", problems };
  }
  const host = filled(env.SMTP_HOST);
  const port = filled(env.SMTP_PORT);
  const user = filled(env.SMTP_USER);
  const problems: string[] = [];
  if (!host) problems.push("SMTP_HOST");
  if (!port) problems.push("SMTP_PORT");
  if (user && !filled(env.SMTP_PASS)) problems.push("SMTP_PASS");
  return {
    kind: "smtp",
    host: host ?? "",
    port: Number(port ?? 587),
    ...(user ? { auth: { user, pass: env.SMTP_PASS ?? "" } } : {}),
    problems,
  };
}

/** E-mail is not configured: a permanent condition until the environment changes. Names variables only. */
export class EmailNotConfiguredError extends EmailTransportError {
  constructor(names: readonly string[] = ["SMTP_HOST"]) {
    super(`E-mail is not configured: ${names.join(", ")} missing or invalid`, { retryable: false });
    this.name = "EmailNotConfiguredError";
  }
}

const g = globalThis as unknown as { __cyberworksMailer?: EmailTransport };

export function setEmailTransport(transport: EmailTransport | undefined): void {
  g.__cyberworksMailer = transport;
}

/** Builds the transport from {@link selectMailTransport}. */
export function createEmailTransport(env: Record<string, string | undefined> = process.env): EmailTransport {
  const selection = selectMailTransport(env);
  if (selection.kind === "api") {
    if (selection.problems.length > 0) throw new EmailNotConfiguredError(selection.problems);
    return createAppMailerTransport({ url: selection.url, key: selection.key });
  }
  // As before: SMTP needs a host; a missing port falls back to 587 (the worker's start-up check still asks for it).
  if (!selection.host) throw new EmailNotConfiguredError(["SMTP_HOST"]);
  return createSmtpTransport({
    host: selection.host,
    port: selection.port,
    ...(selection.auth ? { auth: selection.auth } : {}),
  });
}

export function getEmailTransport(env: NodeJS.ProcessEnv = process.env): EmailTransport {
  g.__cyberworksMailer ??= createEmailTransport(env);
  return g.__cyberworksMailer;
}

/** `MAIL_FROM` parsed (`Name <address>` or a bare address). */
export function mailFrom(env: NodeJS.ProcessEnv = process.env): EmailAddress {
  const raw = env.MAIL_FROM?.trim() || "CyberWorks <no-reply@cyberworks.local>";
  const m = /^(.*)<([^>]+)>\s*$/.exec(raw);
  return m ? { name: m[1]!.trim().replace(/^"|"$/g, "") || undefined, address: m[2]!.trim() } : { address: raw };
}

/** Sends one message from {@link mailFrom}. Throws {@link EmailTransportError} (check `retryable`). */
export async function sendEmail(
  mail: { to: EmailRecipient; subject: string; html: string; text: string; idempotencyKey?: string },
  transport?: EmailTransport,
): Promise<EmailSendResult> {
  return (transport ?? getEmailTransport()).send({ from: mailFrom(), ...mail });
}

// ---------------------------------------------------------------------------------------------------------------
// Minimal HTML

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/**
 * Minimal HTML version of a plain-text mail: every line escaped, blank lines split paragraphs. Only URLs inside our
 * own panel (`linkBase`, i.e. CYBERWORKS_PUBLIC_URL) become links; any other URL – which may come from an attacker
 * through an alert title, reason or source name – stays plain, escaped text. No images, no tracking.
 */
export function textToHtml(text: string, linkBase?: string): string {
  const base = linkBase?.replace(/\/+$/, "");
  const ours = (url: string) =>
    !!base && /^https?:\/\//.test(base) && (url === base || url.startsWith(`${base}/`) || url.startsWith(`${base}?`));
  const linkify = (line: string) => {
    let out = "";
    let last = 0;
    for (const m of line.matchAll(/https?:\/\/[^\s<>"']+/g)) {
      const url = m[0].replace(/[.,;:)]+$/, "");
      out += escapeHtml(line.slice(last, m.index));
      out += ours(url) ? `<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>` : escapeHtml(url);
      last = m.index + url.length;
    }
    return out + escapeHtml(line.slice(last));
  };
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => `<p>${p.split("\n").map(linkify).join("<br>")}</p>`)
    .join("\n");
  return (
    `<!DOCTYPE html>\n<html lang="pl"><head><meta charset="utf-8"></head>` +
    `<body style="font-family: system-ui, sans-serif; line-height: 1.5;">\n${paragraphs}\n</body></html>`
  );
}
