import { describe, expect, it } from "vitest";
import { seriesDates } from "./eventSeries";

describe("event series dates in Japan", () => {
  it("keeps the time and weekday for ten consecutive weeks", () => {
    const first = Date.parse("2027-01-06T18:30:00+09:00");
    const dates = seriesDates(first, "weekly", 10);
    expect(dates).toHaveLength(10);
    expect(dates[9]).toBe(Date.parse("2027-03-10T18:30:00+09:00"));
  });
  it("uses the second Saturday when rolling across months", () => {
    const first = Date.parse("2027-01-09T09:00:00+09:00");
    const dates = seriesDates(first, "monthly", 3);
    expect(dates[1]).toBe(Date.parse("2027-02-13T09:00:00+09:00"));
    expect(dates[2]).toBe(Date.parse("2027-03-13T09:00:00+09:00"));
  });
  it("skips months that do not have the fifth weekday", () => {
    const first = Date.parse("2027-01-30T09:00:00+09:00");
    expect(seriesDates(first, "monthly", 2)[1]).toBe(
      Date.parse("2027-05-29T09:00:00+09:00"),
    );
  });
});
