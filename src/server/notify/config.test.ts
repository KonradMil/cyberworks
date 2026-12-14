import { describe, expect, it } from "vitest";
import { missingNotifyEnv, notifyEnvError } from "./config";

const complete = {
  CYBERWORKS_PUBLIC_URL: "https://cyberworks.example.pl",
  SMTP_HOST: "smtp.example.pl",
  SMTP_PORT: "587",
  MAIL_FROM: "CyberWorks <no-reply@example.pl>",
};

describe("missingNotifyEnv", () => {
  it("accepts a complete configuration (APP_URL may stand in for the public URL)", () => {
    expect(missingNotifyEnv(complete, { sms: false })).toEqual([]);
    const { CYBERWORKS_PUBLIC_URL: _, ...rest } = complete;
    expect(missingNotifyEnv({ ...rest, APP_URL: "https://cyberworks.example.pl" }, { sms: false })).toEqual([]);
  });

  it("names every missing variable, blank counts as missing", () => {
    expect(missingNotifyEnv({ SMTP_HOST: "  " }, { sms: false })).toEqual([
      "CYBERWORKS_PUBLIC_URL",
      "SMTP_HOST",
      "SMTP_PORT",
      "MAIL_FROM",
    ]);
    expect(missingNotifyEnv({ ...complete, SMTP_USER: "user" }, { sms: false })).toEqual(["SMTP_PASS"]);
  });

  it("requires SMSAPI_TOKEN only when some recipient gets SMS", () => {
    expect(missingNotifyEnv(complete, { sms: true })).toEqual(["SMSAPI_TOKEN"]);
    expect(missingNotifyEnv({ ...complete, SMSAPI_TOKEN: "t" }, { sms: true })).toEqual([]);
  });

  it("AppMailer API instead of SMTP: no SMTP_* needed; exactly one APPMAILER_* is an error", () => {
    const api = {
      CYBERWORKS_PUBLIC_URL: complete.CYBERWORKS_PUBLIC_URL,
      MAIL_FROM: "CyberWorks <no-reply@mailworks.pl>",
      APPMAILER_API_URL: "https://appmailer.example.pl",
      APPMAILER_API_KEY: "am_live_secret",
    };
    expect(missingNotifyEnv(api, { sms: false })).toEqual([]);
    const { APPMAILER_API_KEY: _key, ...noKey } = api;
    expect(missingNotifyEnv(noKey, { sms: false })).toEqual(["APPMAILER_API_KEY"]);
    const { APPMAILER_API_URL: _url, MAIL_FROM: _from, ...noUrl } = api;
    const message = notifyEnvError(missingNotifyEnv(noUrl, { sms: false }))!;
    expect(message).toContain("APPMAILER_API_URL, MAIL_FROM");
    expect(message).not.toContain("am_live_secret");
  });

  it("the start-up message names the variables but never a value", () => {
    const message = notifyEnvError(missingNotifyEnv({ ...complete, SMTP_USER: "secret-user" }, { sms: true }))!;
    expect(message).toContain("SMTP_PASS, SMSAPI_TOKEN");
    expect(message).not.toContain("secret-user");
    expect(message).not.toContain("smtp.example.pl");
    expect(notifyEnvError([])).toBeNull();
    expect(notifyEnvError(["SMTP_HOST"])).toContain("APPMAILER_API_URL and APPMAILER_API_KEY");
  });
});
