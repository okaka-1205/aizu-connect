const day = 86400_000;
const offset = 9 * 3600_000;

export function seriesDates(
  start: number,
  cadence: "weekly" | "monthly",
  count: number,
) {
  if (
    !Number.isFinite(start) ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 24
  )
    return [];
  if (cadence === "weekly")
    return Array.from({ length: count }, (_, n) => start + n * 7 * day);
  const anchor = new Date(start + offset);
  const ordinal = Math.floor((anchor.getUTCDate() - 1) / 7);
  const weekday = anchor.getUTCDay();
  const dates: number[] = [];
  for (let jump = 0; dates.length < count && jump < 400; jump++) {
    const first = new Date(
      Date.UTC(
        anchor.getUTCFullYear(),
        anchor.getUTCMonth() + jump,
        1,
        anchor.getUTCHours(),
        anchor.getUTCMinutes(),
      ),
    );
    const next = 1 + ((weekday - first.getUTCDay() + 7) % 7) + 7 * ordinal;
    const month = first.getUTCMonth();
    first.setUTCDate(next);
    if (first.getUTCMonth() === month) dates.push(first.getTime() - offset);
  }
  return dates;
}
