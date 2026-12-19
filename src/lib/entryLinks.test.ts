import { describe, expect, it } from "vitest";
import { checkInWindow, parseEntry, retryableEntryError } from "./entryLinks";

describe("check-in distribution window", () => {
  const hour = 3_600_000;
  const start = 100 * hour;

  it.each([
    {endAt: start + 2 * hour, closesAt: start + 26 * hour},
    {endAt: undefined, closesAt: start + 36 * hour},
    {endAt: start - hour, closesAt: start + 24 * hour},
    {endAt: NaN, closesAt: start + 36 * hour},
  ])("matches the server at both boundaries with end=$endAt", ({endAt, closesAt}) => {
    const opensAt = start - 3 * hour;
    expect(checkInWindow(start, endAt, opensAt - 1)).toBe(false);
    expect(checkInWindow(start, endAt, opensAt)).toBe(true);
    expect(checkInWindow(start, endAt, closesAt)).toBe(true);
    expect(checkInWindow(start, endAt, closesAt + 1)).toBe(false);
  });
});

describe("incoming links", () => {
  it.each([
    ["join=event_1", {kind:"join", eventId:"event_1"}],
    ["checkInEvent=event_1&checkInCode=012345", {kind:"checkIn", eventId:"event_1", code:"012345"}],
    ["push=notification_1", {kind:"notification", id:"notification_1"}],
    ["checkInEvent=event_1&checkInCode=12345", {kind:"invalid"}],
  ])("preserves the parsed destination for %s", (query, target) => {
    const params = new URLSearchParams(query);
    const entry = parseEntry(params);
    for (const key of [...params.keys()]) params.delete(key);
    expect(entry).toEqual(target);
    expect(parseEntry(params)).toBeNull();
  });

  it("distinguishes a transient read failure from missing or forbidden data", () => {
    for (const code of ["unavailable", "deadline-exceeded", "aborted"]) {
      expect(retryableEntryError({code}, true)).toBe(true);
    }
    expect(retryableEntryError(new TypeError(), false)).toBe(true);
    for (const code of ["permission-denied", "not-found", "invalid-argument"]) {
      expect(retryableEntryError({code}, false)).toBe(false);
    }
    expect(retryableEntryError(new Error(), false)).toBe(false);
  });
});
