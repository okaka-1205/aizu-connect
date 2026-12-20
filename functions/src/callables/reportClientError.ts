import {logger} from "firebase-functions";
import {FieldValue} from "firebase-admin/firestore";
import {onCall} from "firebase-functions/v2/https";
import {utcDateKey} from "../lib/adminMetrics";
import {db} from "../lib/firebaseAdmin";

const isFunctionsEmulator = process.env.FUNCTIONS_EMULATOR === "true";
const enforceCallableAppCheck =
  !isFunctionsEmulator &&
  (process.env.ENFORCE_CALLABLE_APP_CHECK ??
    process.env.ENFORCE_ADMIN_APP_CHECK) === "true";

const clientErrorId = (value: unknown) => {
  const normalized = typeof value === "string" ? value.toUpperCase() : "";
  return /^[0-9A-F]{12}$/.test(normalized) ? normalized : "UNKNOWN";
};

const clientErrorTypes = new Set([
  "Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError",
  "FirebaseError",
]);

export const reportClientError = onCall(
  {
    region: "asia-northeast1",
    enforceAppCheck: enforceCallableAppCheck,
    timeoutSeconds: 15,
    memory: "256MiB",
    maxInstances: 3,
  },
  async (request) => {
    const errorId = clientErrorId(request.data?.errorId);
    const name = request.data?.name;
    logger.write({
      severity: "ERROR",
      message: "Client render error",
      telemetry: "client_render_v1",
      errorId,
      name: clientErrorTypes.has(name) ? name : "Other",
      signedIn: Boolean(request.auth),
    });
    const metricDate = utcDateKey(new Date());
    await db
      .doc(`operationalMetrics/clientErrors_${metricDate}`)
      .set(
        {
          kind: "client_errors",
          date: metricDate,
          count: FieldValue.increment(1),
          updatedAt: FieldValue.serverTimestamp(),
        },
        {merge: true},
      )
      .catch(() => {
        logger.warn("Unable to update client error metrics", {errorId});
      });
    return {accepted: true, errorId};
  },
);
