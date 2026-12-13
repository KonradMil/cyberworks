import { describe, expect, it } from "vitest";
import { formatDateTime, formatHour, fromLocalInput, toLocalInput } from "./format";

describe("panel formatting (Europe/Warsaw)", () => {
  it("shows winter and summer time correctly", () => {
    expect(formatDateTime(new Date("2027-01-15T12:00:00Z"))).toBe("15.01.2027, 13:00:00");
    expect(formatDateTime(new Date("2027-07-15T12:00:00Z"))).toBe("15.07.2027, 14:00:00");
    // Last Sunday of March 2027: 01:00 UTC is 03:00 CEST.
    expect(formatHour(new Date("2027-03-28T01:00:00Z"))).toBe("03:00");
  });

  it("reads datetime-local values as Warsaw wall time", () => {
    expect(fromLocalInput("2027-07-15T14:00")).toEqual(new Date("2027-07-15T12:00:00Z"));
    expect(fromLocalInput("2027-01-15T13:00")).toEqual(new Date("2027-01-15T12:00:00Z"));
    expect(fromLocalInput("garbage")).toBeNull();
    expect(fromLocalInput("")).toBeNull();
    expect(toLocalInput(new Date("2027-07-15T12:00:00Z"))).toBe("2027-07-15T14:00");
  });
});
