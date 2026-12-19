export function recruitmentUrl(eventId: string, origin: string) {
  const url = new URL("/", origin);
  url.searchParams.set("join", eventId);
  return url.href;
}

export type Entry =
  | { kind: "join"; eventId: string }
  | { kind: "checkIn"; eventId: string; code: string }
  | { kind: "notification"; id: string }
  | { kind: "invalid" };

export function retryableEntryError(error: unknown, online: boolean) {
  const code = error && typeof error === "object" && "code" in error ? error.code : null;
  return (typeof code === "string" && [
    "unavailable", "deadline-exceeded", "aborted", "internal", "unknown", "resource-exhausted",
  ].includes(code)) || (error instanceof TypeError && !online);
}

const validId = /^[A-Za-z0-9_-]{1,200}$/;
export function parseEntry(params: URLSearchParams): Entry | null {
  if (params.has("checkInEvent") || params.has("checkInCode")) {
    const eventId = params.get("checkInEvent") ?? "";
    const code = params.get("checkInCode") ?? "";
    return validId.test(eventId) && /^[0-9]{6}$/.test(code)
      ? { kind: "checkIn", eventId, code }
      : { kind: "invalid" };
  }
  if (params.has("push")) {
    const id = params.get("push") ?? "";
    return /^[A-Za-z0-9_-]{1,1000}$/.test(id)
      ? { kind: "notification", id }
      : { kind: "invalid" };
  }
  if (params.has("join") || params.has("event")) {
    const eventId = params.get("join") ?? params.get("event") ?? "";
    return validId.test(eventId)
      ? { kind: "join", eventId }
      : { kind: "invalid" };
  }
  return null;
}

// Keep an incoming invitation separate from the in-app dialog history during authentication.
export function prepareEntry() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("event")) return;
  if (!url.searchParams.has("join"))
    url.searchParams.set("join", url.searchParams.get("event")!);
  url.searchParams.delete("event");
  window.history.replaceState(window.history.state, "", url);
}

export function clearEntry() {
  const url = new URL(window.location.href);
  for (const key of ["join", "checkInEvent", "checkInCode", "push"])
    url.searchParams.delete(key);
  window.history.replaceState(window.history.state, "", url);
}

export function checkInPeriod(start: number, end: number | undefined) {
  if (!Number.isFinite(start)) return null;
  const hour = 3_600_000;
  const effectiveEnd = end !== undefined && Number.isFinite(end)
    ? Math.max(start, end) : start + 12 * hour;
  return {opensAt: start - 3 * hour, closesAt: effectiveEnd + 24 * hour};
}

export function checkInWindow(
  start: number,
  end: number | undefined,
  now: number,
) {
  const period = checkInPeriod(start, end);
  return period !== null && now >= period.opensAt && now <= period.closesAt;
}
