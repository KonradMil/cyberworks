import { describe, expect, it } from "vitest";
import { smsWorksEnvWarning } from "./config";
import {
  fallsBackToDirect,
  missingSmsWorksEnv,
  smsOrganizationId,
  smsTransport,
  smsWorksKey,
  SMSWORKS_ATTEMPTS,
} from "./smsworks";

const FULL = {
  SMS_TRANSPORT: "smsworks",
  OIDC_ISSUER: "https://mikroapps.pl/oidc",
  OIDC_CLIENT_ID: "cyberworks",
  OIDC_CLIENT_SECRET: "secret",
  CYBERWORKS_ORGANIZATION_ID: "00000000-0000-4000-8000-00000000a11c",
};

describe("SMS transport flag", () => {
  it("defaults to direct; only SMS_TRANSPORT=smsworks switches", () => {
    expect(smsTransport({})).toBe("direct");
    expect(smsTransport({ SMS_TRANSPORT: "direct" })).toBe("direct");
    expect(smsTransport({ SMS_TRANSPORT: "smsapi" })).toBe("direct");
    expect(smsTransport({ SMS_TRANSPORT: "smsworks" })).toBe("smsworks");
  });
});

describe("smsOrganizationId", () => {
  it("CYBERWORKS_SMS_ORGANIZATION_ID, else the panel's CYBERWORKS_ORGANIZATION_ID, else null", () => {
    expect(smsOrganizationId({ CYBERWORKS_SMS_ORGANIZATION_ID: " a ", CYBERWORKS_ORGANIZATION_ID: "b" })).toBe("a");
    expect(smsOrganizationId({ CYBERWORKS_SMS_ORGANIZATION_ID: "", CYBERWORKS_ORGANIZATION_ID: "b" })).toBe("b");
    expect(smsOrganizationId({})).toBeNull();
  });
});

describe("fallsBackToDirect (retry policy of an urgent alert)", () => {
  it("retries with the same key until attempt SMSWORKS_ATTEMPTS, then goes direct", () => {
    expect(SMSWORKS_ATTEMPTS).toBe(3);
    expect(fallsBackToDirect("server_error", 1)).toBe(false);
    expect(fallsBackToDirect("rate_limited", 2)).toBe(false);
    expect(fallsBackToDirect("transport", 3)).toBe(true);
    expect(fallsBackToDirect("transport", 7)).toBe(true);
  });

  it("goes direct at once when SmsWorks was certainly never called (no token)", () => {
    expect(fallsBackToDirect("token_unavailable", 1)).toBe(true);
  });
});

describe("smsWorksKey", () => {
  it("is a valid platform idempotency key (≤ 128 of [A-Za-z0-9_-])", () => {
    const key = smsWorksKey("0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e", "critical", "6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f");
    expect(key).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
  });
});

describe("start-up check of the SmsWorks setup", () => {
  it("names what is missing (names only)", () => {
    expect(missingSmsWorksEnv(FULL)).toEqual([]);
    expect(missingSmsWorksEnv({ SMS_TRANSPORT: "smsworks" })).toEqual([
      "OIDC_ISSUER",
      "OIDC_CLIENT_ID",
      "OIDC_CLIENT_SECRET",
      "CYBERWORKS_SMS_ORGANIZATION_ID",
    ]);
  });

  it("warns (does not refuse to start) only with SMS_TRANSPORT=smsworks and SMS recipients", () => {
    const { OIDC_CLIENT_SECRET: _s, ...partial } = FULL;
    expect(smsWorksEnvWarning(partial, { sms: true })).toMatch(/OIDC_CLIENT_SECRET missing – alert SMS go directly through SMSAPI/);
    expect(smsWorksEnvWarning(partial, { sms: false })).toBeNull();
    expect(smsWorksEnvWarning({ ...partial, SMS_TRANSPORT: "direct" }, { sms: true })).toBeNull();
    expect(smsWorksEnvWarning(FULL, { sms: true })).toBeNull();
    expect(smsWorksEnvWarning(partial, { sms: true })).not.toContain("secret");
  });
});
