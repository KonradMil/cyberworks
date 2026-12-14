import { describe, expect, it, vi } from "vitest";
import {
  APPMAILER_TIMEOUT_MS,
  createAppMailerTransport,
  createEmailTransport,
  EmailNotConfiguredError,
  EmailTransportError,
  selectMailTransport,
  type EmailMessage,
} from "./email";

const KEY = "am_live_supersecretkey123";
const URL_ = "https://appmailer.example.pl";

const message: EmailMessage = {
  from: { name: "CyberWorks", address: "no-reply@mailworks.pl" },
  to: { name: "Ala", address: "ala@example.pl" },
  subject: "Alarm: secret subject",
  html: "<p>secret body</p>",
  text: "secret body",
  idempotencyKey: "cyberworks:alert:a1:high:r1",
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function stub(response: Response | Error) {
  return vi.fn<typeof fetch>(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
}

async function failure(fetchStub: typeof fetch): Promise<EmailTransportError> {
  const err = await createAppMailerTransport({ url: URL_, key: KEY, fetch: fetchStub })
    .send(message)
    .catch((e: unknown) => e);
  expect(err).toBeInstanceOf(EmailTransportError);
  const e = err as EmailTransportError;
  for (const secret of [KEY, "ala@example.pl", "secret subject", "secret body"]) {
    expect(e.message).not.toContain(secret);
    expect(JSON.stringify(e)).not.toContain(secret);
    expect(String(e.stack)).not.toContain(secret);
  }
  return e;
}

describe("AppMailer API transport", () => {
  it("POSTs the contract body with the bearer key and returns the AppMailer id", async () => {
    const fetchStub = stub(json(202, { id: "msg_123", status: "queued" }));
    const transport = createAppMailerTransport({ url: `${URL_}/`, key: KEY, fetch: fetchStub });
    await expect(transport.send(message)).resolves.toEqual({ messageId: "msg_123" });

    expect(fetchStub).toHaveBeenCalledOnce();
    const [url, init] = fetchStub.mock.calls[0]!;
    expect(url).toBe(`${URL_}/api/v1/messages`);
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({ Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init?.body))).toEqual({
      from: { email: "no-reply@mailworks.pl", name: "CyberWorks" },
      to: ["ala@example.pl"],
      subject: message.subject,
      html: message.html,
      text: message.text,
      idempotencyKey: "cyberworks:alert:a1:high:r1",
      trackOpens: false,
      trackClicks: false,
    });
  });

  it("accepts 200, omits optional fields it does not have", async () => {
    const fetchStub = stub(json(200, { id: "msg_1", status: "sent" }));
    const { idempotencyKey: _, ...plain } = message;
    await createAppMailerTransport({ url: URL_, key: KEY, fetch: fetchStub }).send({
      ...plain,
      from: "no-reply@mailworks.pl",
      to: ["a@example.pl", { address: "b@example.pl" }],
    });
    const body = JSON.parse(String(fetchStub.mock.calls[0]![1]?.body));
    expect(body.from).toEqual({ email: "no-reply@mailworks.pl" });
    expect(body.to).toEqual(["a@example.pl", "b@example.pl"]);
    expect(body).not.toHaveProperty("idempotencyKey");
    expect(body).not.toHaveProperty("replyTo");
    expect(body).not.toHaveProperty("attachments");
  });

  it("keeps the header-injection checks before sending", async () => {
    const fetchStub = stub(json(202, { id: "x" }));
    const transport = createAppMailerTransport({ url: URL_, key: KEY, fetch: fetchStub });
    await expect(transport.send({ ...message, subject: "a\r\nBcc: x@y.pl" })).rejects.toMatchObject({ retryable: false });
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it.each([409, 429, 500, 502, 503])("%i is retryable", async (status) => {
    const e = await failure(stub(json(status, { message: `leak ${KEY} ala@example.pl`, code: "mailbox_inactive" })));
    expect(e.retryable).toBe(true);
    expect(e.responseCode).toBe(status);
    expect(e.message).toBe(`AppMailer API ${status} mailbox_inactive`);
  });

  it.each([400, 401, 403, 404, 413, 422])("%i is not retryable", async (status) => {
    const e = await failure(stub(json(status, { message: "nope", code: "suppressed" })));
    expect(e.retryable).toBe(false);
    expect(e.responseCode).toBe(status);
    expect(e.message).toBe(`AppMailer API ${status} suppressed`);
  });

  it("drops a non-JSON error body and an odd code", async () => {
    const html = await failure(stub(new Response("<html>bad gateway</html>", { status: 502 })));
    expect(html.message).toBe("AppMailer API 502");
    const odd = await failure(stub(json(400, { code: `x ${KEY}` })));
    expect(odd.message).toBe("AppMailer API 400");
  });

  it("network errors and timeouts are retryable", async () => {
    const network = await failure(stub(new TypeError(`fetch failed ${KEY}`)));
    expect(network.retryable).toBe(true);
    expect(network.message).toBe("AppMailer API network error");
    expect(network.cause).toBeUndefined();

    const timeout = await failure(stub(new DOMException("The operation was aborted due to timeout", "TimeoutError")));
    expect(timeout.retryable).toBe(true);
    expect(timeout.message).toBe("AppMailer API timeout");
  });

  it("aborts a request after 15 s", async () => {
    vi.useFakeTimers();
    try {
      const hanging = vi.fn<typeof fetch>(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
          }),
      );
      const sending = createAppMailerTransport({ url: URL_, key: KEY, fetch: hanging }).send(message);
      const result = expect(sending).rejects.toMatchObject({ retryable: true, message: "AppMailer API timeout" });
      await vi.advanceTimersByTimeAsync(APPMAILER_TIMEOUT_MS);
      await result;
    } finally {
      vi.useRealTimers();
    }
  });

  it("a success without an id is a permanent failure", async () => {
    const e = await failure(stub(json(202, { status: "queued" })));
    expect(e.retryable).toBe(false);
  });
});

describe("selectMailTransport", () => {
  const smtp = { SMTP_HOST: "localhost", SMTP_PORT: "54325" };

  it("both APPMAILER_* set → API, SMTP_* not needed", () => {
    const s = selectMailTransport({ APPMAILER_API_URL: `${URL_}/`, APPMAILER_API_KEY: KEY });
    expect(s).toMatchObject({ kind: "api", url: URL_, problems: [] });
    expect(createEmailTransport({ APPMAILER_API_URL: URL_, APPMAILER_API_KEY: KEY })).toBeDefined();
  });

  it("API wins over SMTP when both are configured", () => {
    expect(selectMailTransport({ ...smtp, APPMAILER_API_URL: URL_, APPMAILER_API_KEY: KEY }).kind).toBe("api");
  });

  it("neither set → SMTP as before (Mailpit), including its missing-variable names", () => {
    expect(selectMailTransport(smtp)).toMatchObject({ kind: "smtp", host: "localhost", port: 54325, problems: [] });
    expect(selectMailTransport({ APPMAILER_API_URL: " ", APPMAILER_API_KEY: "" })).toMatchObject({
      kind: "smtp",
      problems: ["SMTP_HOST", "SMTP_PORT"],
    });
    expect(selectMailTransport({ ...smtp, SMTP_USER: "u" }).problems).toEqual(["SMTP_PASS"]);
    expect(() => createEmailTransport({})).toThrow(EmailNotConfiguredError);
  });

  it("exactly one APPMAILER_* set → configuration error naming the other, never a value", () => {
    expect(selectMailTransport({ ...smtp, APPMAILER_API_URL: URL_ }).problems).toEqual(["APPMAILER_API_KEY"]);
    expect(selectMailTransport({ ...smtp, APPMAILER_API_KEY: KEY }).problems).toEqual(["APPMAILER_API_URL"]);
    const err = (() => {
      try {
        createEmailTransport({ ...smtp, APPMAILER_API_KEY: KEY });
      } catch (e) {
        return e as Error;
      }
    })();
    expect(err).toBeInstanceOf(EmailNotConfiguredError);
    expect(err!.message).toContain("APPMAILER_API_URL");
    expect(err!.message).not.toContain(KEY);
  });

  it("the API URL must be https (plain http only on localhost)", () => {
    const withUrl = (url: string) => selectMailTransport({ APPMAILER_API_URL: url, APPMAILER_API_KEY: KEY }).problems;
    expect(withUrl("http://appmailer.example.pl")).toEqual(["APPMAILER_API_URL"]);
    expect(withUrl("not a url")).toEqual(["APPMAILER_API_URL"]);
    expect(withUrl("http://localhost:4000")).toEqual([]);
    expect(withUrl("http://127.0.0.1:4000")).toEqual([]);
  });
});
