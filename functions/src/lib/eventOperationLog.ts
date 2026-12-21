import {logger} from "firebase-functions";
import {CallableRequest, HttpsError} from "firebase-functions/v2/https";

type Operation =
  "application_submit" | "check_in" | "notice_delivery" |
  "poll_publish" | "poll_resume" | "poll_remind" | "poll_scheduled" |
  "email_delivery" | "push_delivery";
type Outcome =
  "succeeded" | "rejected" | "failed" | "retrying" |
  "accepted" | "unconfirmed" | "expired" | "skipped";

const expectedRejections = new Set([
  "invalid-argument", "already-exists", "failed-precondition", "not-found",
  "permission-denied", "unauthenticated", "resource-exhausted", "aborted",
]);
const serviceCodes = new Set([
  "aborted", "deadline-exceeded", "internal", "unavailable", "unknown",
]);
const firestoreCodes: Record<number, string> = {
  4: "deadline-exceeded", 10: "aborted", 13: "internal", 14: "unavailable",
};

const logResult = (
  operation: Operation, outcome: Outcome, startedAt: number, code?: string,
) => {
  const fields = {
    telemetry: "event_operation_v1",
    operation, outcome, durationMs: Math.max(0, Date.now() - startedAt),
    ...(code ? {code} : {}),
  };
  if (["failed", "retrying", "unconfirmed"].includes(outcome)) {
    logger.warn("Event operation result", fields);
  } else {
    logger.info("Event operation result", fields);
  }
};

const safeServiceCode = (error: unknown) => {
  const code = (error as {code?: unknown} | null)?.code;
  if (typeof code === "number") return firestoreCodes[code] ?? "unknown";
  return typeof code === "string" && serviceCodes.has(code) ? code : "unknown";
};

export const monitorEventCallable = <T>(
  operation: Operation | ((request: CallableRequest) => Operation | undefined),
  handler: (request: CallableRequest) => Promise<T>,
) => async (request: CallableRequest): Promise<T> => {
    const name = typeof operation === "function" ?
      operation(request) : operation;
    if (!name) return handler(request);
    const startedAt = Date.now();
    try {
      const result = await handler(request);
      logResult(name, "succeeded", startedAt);
      return result;
    } catch (error) {
      if (error instanceof HttpsError) {
        const expected = expectedRejections.has(error.code);
        logResult(name, expected ? "rejected" : "failed", startedAt,
          expected ? error.code : safeServiceCode(error));
        throw error;
      }
      logResult(name, "failed", startedAt, safeServiceCode(error));
      // Callers already receive an internal error for an unexpected exception.
      // Discard its message and stack before the runtime can log either.
      throw new HttpsError("internal", "処理を完了できませんでした。");
    }
  };

export const monitorDelivery = async (
  operation: "notice_delivery" | "email_delivery" | "push_delivery",
  deliver: () => Promise<void | boolean>,
) => {
  const startedAt = Date.now();
  try {
    const delivered = await deliver();
    // Email and push log outcomes per claimed delivery, not per trigger.
    if (operation === "notice_delivery") {
      logResult(operation, delivered === false ? "skipped" : "succeeded",
        startedAt);
    }
  } catch (error) {
    logResult(operation, "retrying", startedAt, safeServiceCode(error));
    throw new Error("Event delivery needs retry.");
  }
};

export const logScheduledDelivery = (
  outcome: "succeeded" | "retrying" | "failed" | "expired" | "skipped",
  startedAt: number, error?: unknown,
) => logResult("poll_scheduled", outcome, startedAt,
  error === undefined ? undefined : safeServiceCode(error));

export const logTransportOutcome = (
  operation: "email_delivery" | "push_delivery",
  outcome: "preflightFailed" |
    "accepted" | "rejected" | "unconfirmed" | "expired" | "skipped",
  startedAt: number,
) => {
  if (outcome === "preflightFailed") {
    logResult(operation, "failed", startedAt, "preflight-failed");
    return;
  }
  logResult(operation, outcome === "rejected" ? "failed" : outcome,
    startedAt, outcome === "rejected" ? "provider-rejected" : undefined);
};

export const questionnaireOperation = (request: CallableRequest) => {
  switch (request.data?.action) {
  case "pollCreate": return "poll_publish";
  case "pollResume": return "poll_resume";
  case "pollRemind": return "poll_remind";
  default: return undefined;
  }
};
