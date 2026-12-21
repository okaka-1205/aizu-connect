import {createHash, randomUUID} from "node:crypto";
import {logTransportOutcome, monitorDelivery} from "../lib/eventOperationLog";
import {FieldValue, Timestamp} from "firebase-admin/firestore";
import {onDocumentCreated} from "firebase-functions/v2/firestore";
import {HttpsError, onCall} from "firebase-functions/v2/https";
import {
  activeCallableOptions, activeCreator, verifiedUid,
} from "../lib/activeCallable";
import {adminAuth, db} from "../lib/firebaseAdmin";
import {readLiveEvent} from "../services/resourceLifecycle";

// Bind the provider secret only for deployments that opt into email.
const emailSecrets = process.env.EVENT_EMAIL_FROM &&
  process.env.FUNCTIONS_EMULATOR !== "true" ? ["RESEND_API_KEY"] : [];
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const preference = (uid: string) =>
  db.doc(`users/${uid}/eventEmail/settings`);
const maxAge = 12 * 60 * 60 * 1000;
const titles = {
  confirmed: "参加が確定しました",
  cancelled: "イベントが中止になりました",
};

const verifiedEmail = async (uid: string) => {
  try {
    const user = await adminAuth.getUser(uid);
    return user.emailVerified && !user.disabled && user.email ?
      user.email : null;
  } catch (e) {
    if ((e as {code?: string}).code === "auth/user-not-found") return null;
    throw e;
  }
};

export const configureEventEmail = onCall(activeCallableOptions, async (r) => {
  const uid = verifiedUid(r);
  const address = await verifiedEmail(uid);
  const available = Boolean(process.env.EVENT_EMAIL_FROM);
  const input = r.data ?? {};
  return db.runTransaction(async (tx) => {
    const user = await activeCreator(tx, uid);
    if (user.role !== "student") {
      throw new HttpsError("permission-denied", "この設定は利用できません。");
    }
    const ref = preference(uid);
    const prior = await tx.get(ref);
    const addressHash = address ? hash(address) : null;
    const currentAddress = addressHash !== null &&
      prior.get("addressHash") === addressHash;
    const revision = prior.get("revision") ?? (prior.exists ? "legacy" : null);
    const confirmed = currentAddress && prior.get("confirmed") === true;
    const cancelled = currentAddress && prior.get("cancelled") === true;
    if (input.action === "read") {
      return {
        available, address, revision, confirmed, cancelled,
      };
    }
    if (input.action !== "save" || typeof input.confirmed !== "boolean" ||
      typeof input.cancelled !== "boolean") {
      throw new HttpsError("invalid-argument", "通知設定を確認してください。");
    }
    if (revision !== input.revision || (address && input.address !== address)) {
      throw new HttpsError("aborted", "通知設定を再取得してください。");
    }
    const next = randomUUID();
    if (input.confirmed || input.cancelled) {
      const adding = (input.confirmed && !confirmed) ||
        (input.cancelled && !cancelled);
      if ((!available && adding) || !addressHash) {
        throw new HttpsError(
          "failed-precondition", "確認済みのメールアドレスを読み直してください。",
        );
      }
      tx.set(ref, {
        addressHash, confirmed: input.confirmed, cancelled: input.cancelled,
        revision: next,
        confirmedAt: input.confirmed ?
          consentTime(prior, "confirmed", confirmed) : null,
        cancelledAt: input.cancelled ?
          consentTime(prior, "cancelled", cancelled) : null,
      });
    } else {
      // Keep a version even when both switches are off (ABA protection).
      tx.set(ref, {revision: next});
    }
    return {
      available, address, revision: next,
      confirmed: input.confirmed, cancelled: input.cancelled,
    };
  });
});

const enabledSince = (
  doc: FirebaseFirestore.DocumentSnapshot, kind: keyof typeof titles,
) => doc.get(kind + "At") ?? doc.get("enabledAt");

const consentTime = (
  doc: FirebaseFirestore.DocumentSnapshot, kind: keyof typeof titles,
  continuous: boolean,
) => (continuous && enabledSince(doc, kind)) || FieldValue.serverTimestamp();

type Message = {to: string; subject: string; text: string; key: string};

/**
 * Claims a fresh notification for the opted-in email address.
 * @param {FirebaseFirestore.DocumentSnapshot} notification In-app notification.
 * @param {string} origin App origin used for the in-app notification link.
 * @param {Function} send Transactional email transport.
 * @return {Promise<void>} Delivery result is recorded without the address.
 */
export async function deliverEventEmail(
  notification: FirebaseFirestore.DocumentSnapshot,
  origin: string,
  send: (message: Message) => Promise<boolean | "rateLimited">,
) {
  const item = notification.data();
  if (!item || item.targetType !== "application") return;
  const kind = item.type === "event_cancelled" ? "cancelled" :
    item.type === "application_updated" &&
    item.applicationStatus === "confirmed" ? "confirmed" : null;
  const uid = item.recipientId;
  const applicationId = item.targetId;
  const createdAt = notification.createTime?.toMillis() ?? 0;
  if (!kind || Date.now() - createdAt >= maxAge ||
    typeof uid !== "string" || !uid || uid.includes("/") ||
    typeof applicationId !== "string" || !applicationId ||
    applicationId.includes("/")) return;

  const address = await verifiedEmail(uid);
  if (!address) return;
  const addressHash = hash(address);
  const link = new URL("/", origin);
  if (link.protocol !== "https:") throw new Error("HTTPS origin required");
  link.searchParams.set("push", notification.id);
  const key = hash(notification.id);
  const receipt = db.doc(`eventEmailReceipts/${key}`);
  const claimed = await db.runTransaction(async (tx) => {
    const [sent, settings, account, application, current] = await tx.getAll(
      receipt, preference(uid), db.doc(`users/${uid}`),
      db.doc(`eventApplications/${applicationId}`), notification.ref,
    );
    const attempts = sent.get("attempts") ?? 0;
    const retryable = ["rateLimited", "beforeSendFailed"]
      .includes(sent.get("state")) && attempts < 3;
    if ((sent.exists && !retryable) || !current.exists ||
      settings.get(kind) !== true ||
      settings.get("addressHash") !== addressHash ||
      (enabledSince(settings, kind)?.toMillis() ?? Infinity) > createdAt ||
      account.get("status") !== "active" || account.get("role") !== "student" ||
      application.get("studentId") !== uid ||
      (kind === "confirmed" && application.get("status") !== "confirmed")) {
      return false;
    }
    if (kind === "confirmed" &&
      (await tx.get(db.doc(`notificationPreferences/${uid}`)))
        .get("applicationUpdates") === false) return false;
    const eventId = application.get("eventId");
    if (typeof eventId !== "string" || !eventId || eventId.includes("/")) {
      return false;
    }
    const event = await readLiveEvent(
      tx, eventId, kind === "confirmed" ? "published" : "cancelled",
    );
    if (!event) return false;
    tx.set(receipt, {
      uid, state: "claimed", attempts: attempts + 1,
      claimedAt: FieldValue.serverTimestamp(),
      expiresAt: Timestamp.fromMillis(createdAt + maxAge + 86400_000),
    });
    return attempts + 1;
  });
  if (!claimed) return;
  const startedAt = Date.now();
  let startedSending = false;
  let state: "rateLimited" | "accepted" | "rejected" |
    "unconfirmed" | "skipped" = "skipped";
  try {
    // Recheck after the claim so changes made while claiming suppress delivery.
    const [currentAddress, currentSettings] = await Promise.all([
      verifiedEmail(uid), preference(uid).get(),
    ]);
    if (currentAddress === address &&
      currentSettings.get("addressHash") === addressHash &&
      currentSettings.get(kind) === true &&
      (enabledSince(currentSettings, kind)?.toMillis() ?? Infinity) <=
        createdAt) {
      await receipt.update({state: "sending"});
      startedSending = true;
      const accepted = await send({
        to: address, key, subject: titles[kind],
        text: `Aizu Connectで${titles[kind]}。\n\n` +
          `詳細・通知設定はアプリで確認できます。\n${link.href}`,
      });
      state = accepted === "rateLimited" ?
        "rateLimited" : accepted ? "accepted" : "rejected";
    }
  } catch {
    if (!startedSending) {
      await receipt.update({state: "beforeSendFailed"});
      if (claimed < 3) throw new Error("Event email preflight failed");
      logTransportOutcome("email_delivery", "preflightFailed", startedAt);
      return;
    }
    // An interrupted response might follow an accepted request.
    state = "unconfirmed";
  }
  await receipt.update({state});
  // The trigger logs retrying once. Only terminal failures count as failed.
  if (state === "rateLimited" && claimed < 3) {
    throw new Error("Event email rate limited");
  }
  logTransportOutcome("email_delivery",
    state === "rateLimited" ? "rejected" : state, startedAt);
}

export const dispatchEventEmail = onDocumentCreated({
  document: "notifications/{id}",
  region: "asia-northeast1",
  secrets: emailSecrets,
  retry: true,
}, async (event) => {
  const from = process.env.EVENT_EMAIL_FROM;
  if (process.env.FUNCTIONS_EMULATOR === "true" || !from || !event.data) return;
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("Email transport is not configured");
  const origin = process.env.WEB_PUSH_APP_ORIGIN ??
    "https://aizu-connect-prod.web.app";
  const notice = event.data;
  await monitorDelivery("email_delivery", () =>
    deliverEventEmail(notice, origin, async (message) => {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        signal: AbortSignal.timeout(15000),
        headers: {
          "Authorization": `Bearer ${key}`,
          "Content-Type": "application/json",
          "Idempotency-Key": message.key,
        },
        body: JSON.stringify({
          from, to: [message.to], subject: message.subject, text: message.text,
        }),
      });
      await response.body?.cancel();
      if (response.status >= 500) throw new Error("Email outcome unknown");
      return response.status === 429 ? "rateLimited" : response.ok;
    }));
});
