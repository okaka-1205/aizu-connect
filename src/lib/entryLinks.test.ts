import { describe, expect, it } from "vitest";
import { checkInWindow } from "./entryLinks";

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
