/**
 * Contract of the CyberWorks manifest: the portal must accept it (the kit's `validateManifest` is the portal's own
 * `parseManifest` rules), it offers nothing, and it requires exactly SmsWorks' write scope.
 */
import { describe, expect, it } from "vitest";
import { validateManifest } from "@mikroapps/app-kit/platform/manifest";
import { SMSWORKS_WRITE_SCOPE } from "@mikroapps/app-kit/platform/smsworks";
import { GET } from "@/app/api/v1/manifest/route";
import { APP_KEY, cyberworksManifest, PLATFORM_REQUIRES } from "./manifest";

const ENV = { APP_URL: "https://cyberworks.mikroapps.pl/", OIDC_ISSUER: "https://mikroapps.pl/oidc" };

describe("cyberworksManifest", () => {
  it("is a manifest the portal stores for apiBase {APP_URL}/api/v1", () => {
    const m = cyberworksManifest(ENV);
    expect(m.apiBase).toBe("https://cyberworks.mikroapps.pl/api/v1");
    const stored = validateManifest(m, { key: "cyberworks", apiBaseUrl: "https://cyberworks.mikroapps.pl/api/v1" });
    expect(stored.requires).toEqual([SMSWORKS_WRITE_SCOPE]);
  });

  it("offers nothing to other apps and requires only smsworks:messages:write", () => {
    const m = cyberworksManifest(ENV);
    expect(m).toMatchObject({
      manifestVersion: 1,
      app: APP_KEY,
      name: "CyberWorks",
      scopes: [],
      resources: [],
      events: [],
      actions: [],
      subscriptions: [],
      extensionPoints: [],
      usageMetrics: [],
      requires: ["smsworks:messages:write"],
    });
    expect(PLATFORM_REQUIRES).toEqual(["smsworks:messages:write"]);
  });

  it("follows PLATFORM_API_AUDIENCE when the registered API base differs", () => {
    const m = cyberworksManifest({ ...ENV, PLATFORM_API_AUDIENCE: "https://cw.example/api/v1" });
    expect(() => validateManifest(m, { key: "cyberworks", apiBaseUrl: "https://cw.example/api/v1" })).not.toThrow();
    expect(() => validateManifest(m, { key: "cyberworks", apiBaseUrl: "https://cyberworks.mikroapps.pl/api/v1" })).toThrow(/apiBase/);
  });
});

describe("GET /api/v1/manifest", () => {
  it("serves the manifest as JSON", async () => {
    const saved = { APP_URL: process.env.APP_URL, OIDC_ISSUER: process.env.OIDC_ISSUER };
    Object.assign(process.env, ENV);
    try {
      const res = GET();
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/application\/json/);
      expect(await res.json()).toEqual(cyberworksManifest(ENV));
    } finally {
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("answers 503 without APP_URL instead of a half manifest", async () => {
    const saved = process.env.APP_URL;
    delete process.env.APP_URL;
    try {
      const res = GET();
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "not_configured" });
    } finally {
      if (saved !== undefined) process.env.APP_URL = saved;
    }
  });
});
