import { describe, expect, it } from "vitest";
import type { HistoryReader } from "../types";
import { ev, expectWellFormed, noHistory, run } from "./fixtures";
import { adminNewCountry as rule } from "./admin-new-country";

const firstFromDE: HistoryReader = {
  ...noHistory,
  countryFirstSeen: (sub, country) => sub === "sub-1" && country === "DE",
};

function login(overrides = {}) {
  return ev({ kind: "auth.login.success", actorSub: "sub-1", actorRole: "owner", country: "DE", ...overrides });
}

describe("admin-new-country", () => {
  it("known country → no finding", () => {
    expect(run(rule, { events: [login({ country: "PL" })], history: firstFromDE })).toEqual([]);
  });

  it("owner/admin from a country first seen → one finding keyed by account and country", () => {
    const findings = run(rule, { events: [login(), login({ actorRole: "admin" })], history: firstFromDE });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ groupKey: "account:sub-1|country:DE", severity: "warning", eventCount: 2 });
    expectWellFormed(findings);
  });

  it("members, logins without country or sub are ignored", () => {
    const events = [login({ actorRole: "member" }), login({ country: null }), login({ actorSub: null, actorKey: "a".repeat(64) })];
    expect(run(rule, { events, history: { ...noHistory, countryFirstSeen: () => true } })).toEqual([]);
  });

  it("passes the event time and declares a 90-day look-back", () => {
    const seen: Date[] = [];
    const event = login();
    run(rule, { events: [event], history: { ...noHistory, countryFirstSeen: (_s, _c, at) => (seen.push(at), false) } });
    expect(seen).toEqual([event.occurredAt]);
    expect(rule.needs?.(rule.defaults).countryLookbackDays).toBe(90);
  });
});
