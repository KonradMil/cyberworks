/**
 * Sending e-mail (port of KanbanWorks `src/server/email/*`: transport contract, SMTP transport over nodemailer,
 * in-memory transport for tests). Plain mail only: text + minimal HTML, no tracking pixels, no remote assets.
 *
 * Environment: `SMTP_HOST`, `SMTP_PORT` (default 587), `SMTP_USER` / `SMTP_PASS` (optional), `MAIL_FROM`
 * (e.g. `CyberWorks <no-reply@…>`). Tests inject a transport (`setEmailTransport(createMemoryTransport())`).
 * The SMTP password is never logged: only the SMTP server's error text is kept.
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
}

export interface EmailSendResult {
  /** Provider message id (SMTP `Message-ID`). */
  messageId: string;
}

export interface EmailTransport {
  send(message: EmailMessage): Promise<EmailSendResult>;
}

export class EmailTransportError extends Error {
  /** Whether retrying later can succeed (temporary SMTP 4xx, connection problems). */
  readonly retryable: boolean;
  /** SMTP response code, when available. */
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
// Process-wide transport

/** E-mail is not configured (no `SMTP_HOST`): a permanent condition until the environment changes. */
export class EmailNotConfiguredError extends EmailTransportError {
  constructor() {
    super("SMTP_HOST is not set", { retryable: false });
    this.name = "EmailNotConfiguredError";
  }
}

const g = globalThis as unknown as { __cyberworksMailer?: EmailTransport };

export function setEmailTransport(transport: EmailTransport | undefined): void {
  g.__cyberworksMailer = transport;
}

export function getEmailTransport(env: NodeJS.ProcessEnv = process.env): EmailTransport {
  if (!g.__cyberworksMailer) {
    const host = env.SMTP_HOST?.trim();
    if (!host) throw new EmailNotConfiguredError();
    const user = env.SMTP_USER?.trim();
    g.__cyberworksMailer = createSmtpTransport({
      host,
      port: Number(env.SMTP_PORT ?? 587),
      ...(user ? { auth: { user, pass: env.SMTP_PASS ?? "" } } : {}),
    });
  }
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
  mail: { to: EmailRecipient; subject: string; html: string; text: string },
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
