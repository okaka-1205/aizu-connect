import {logTransportOutcome, monitorDelivery} from "../lib/eventOperationLog";
import {createHash} from "node:crypto";
import {FieldValue, Timestamp} from "firebase-admin/firestore";
import {defineSecret} from "firebase-functions/params";
import {onDocumentCreated} from "firebase-functions/v2/firestore";
import {HttpsError, onCall} from "firebase-functions/v2/https";
import {
  activeCallableOptions, activeCreator, verifiedUid,
} from "../lib/activeCallable";
import {adminAuth, db} from "../lib/firebaseAdmin";
import {readLiveEvent} from "../services/resourceLifecycle";

const emailKey = defineSecret("RESEND_API_KEY");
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
    if (input.action === "read") {
      return {
        available, address,
        confirmed: currentAddress && prior.get("confirmed") === true,
        cancelled: currentAddress && prior.get("cancelled") === true,
      };
    }
    if (input.action !== "save" || typeof input.confirmed !== "boolean" ||
      typeof input.cancelled !== "boolean") {
      throw new HttpsError("invalid-argument", "通知設定を確認してください。");
    }
    if (input.confirmed || input.cancelled) {
      if (!available || !addressHash || input.address !== address) {
        throw new HttpsError(
          "failed-precondition", "確認済みのメールアドレスを読み直してください。",
        );
      }
      tx.set(ref, {
        addressHash, confirmed: input.confirmed, cancelled: input.cancelled,
        enabledAt: FieldValue.serverTimestamp(),
      });
    } else {
      tx.delete(ref);
    }
    return {
      available, address,
      confirmed: input.confirmed, cancelled: input.cancelled,
    };
  });
});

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
  send: (message: Message) => Promise<boolean>,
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
    if (sent.exists || !current.exists || settings.get(kind) !== true ||
      settings.get("addressHash") !== addressHash ||
      (settings.get("enabledAt")?.toMillis() ?? Infinity) > createdAt ||
      account.get("status") !== "active" || account.get("role") !== "student" ||
      application.get("studentId") !== uid ||
      (kind === "confirmed" && application.get("status") !== "confirmed")) {
      return false;
    }
    const eventId = application.get("eventId");
    if (typeof eventId !== "string" || !eventId || eventId.includes("/")) {
      return false;
    }
    const event = await readLiveEvent(
      tx, eventId, kind === "confirmed" ? "published" : "cancelled",
    );
    if (!event) return false;
    tx.create(receipt, {
      uid, state: "claimed",
      expiresAt: Timestamp.fromMillis(createdAt + maxAge + 86400_000),
    });
    return true;
  });
  if (!claimed) return;
  const startedAt = Date.now();
  let state: "accepted" | "rejected" | "unconfirmed" | "skipped" = "skipped";
  try {
    // Recheck after the claim so changes made while claiming suppress delivery.
    const [currentAddress, currentSettings] = await Promise.all([
      verifiedEmail(uid), preference(uid).get(),
    ]);
    if (currentAddress === address &&
      currentSettings.get("addressHash") === addressHash &&
      currentSettings.get(kind) === true &&
      (currentSettings.get("enabledAt")?.toMillis() ?? Infinity) <= createdAt) {
      const accepted = await send({
        to: address, key, subject: titles[kind],
        text: `Aizu Connectで${titles[kind]}。\n\n` +
          `詳細・通知設定はアプリで確認できます。\n${link.href}`,
      });
      state = accepted ? "accepted" : "rejected";
    }
  } catch {
    // An interrupted response might follow an accepted request.
    state = "unconfirmed";
  }
  await receipt.update({state});
  logTransportOutcome("email_delivery", state, startedAt);
}

export const dispatchEventEmail = onDocumentCreated({
  document: "notifications/{id}",
  region: "asia-northeast1",
  secrets: process.env.FUNCTIONS_EMULATOR === "true" ? [] : [emailKey],
  retry: true,
}, async (event) => {
  const from = process.env.EVENT_EMAIL_FROM;
  if (process.env.FUNCTIONS_EMULATOR === "true" || !from || !event.data) return;
  const origin = process.env.WEB_PUSH_APP_ORIGIN ??
    "https://aizu-connect-prod.web.app";
  const notice = event.data;
  await monitorDelivery("email_delivery", () =>
    deliverEventEmail(notice, origin, async (message) => {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        signal: AbortSignal.timeout(15000),
        headers: {
          "Authorization": `Bearer ${emailKey.value()}`,
          "Content-Type": "application/json",
          "Idempotency-Key": message.key,
        },
        body: JSON.stringify({
          from, to: [message.to], subject: message.subject, text: message.text,
        }),
      });
      await response.body?.cancel();
      return response.ok;
    }));
});
