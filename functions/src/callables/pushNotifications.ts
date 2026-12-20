import {logTransportOutcome, monitorDelivery} from "../lib/eventOperationLog";
import {createHash} from "node:crypto";
import {FieldValue, Timestamp} from "firebase-admin/firestore";
import {getMessaging, type Message} from "firebase-admin/messaging";
import {onDocumentCreated} from "firebase-functions/v2/firestore";
import {onCall, HttpsError} from "firebase-functions/v2/https";
import {
  activeCallableOptions,
  activeCreator,
  verifiedUid,
} from "../lib/activeCallable";
import {db} from "../lib/firebaseAdmin";
import {
  canReceiveInquiryReplyPush, canReceiveNotice,
} from "../services/eventContacts";

import {pollPushDeadline} from "./eventQuestionnaires";

const originalKinds = ["confirmed", "cancelled", "important"] as const;
const optInKinds = ["pollInitial", "pollReminder", "inquiryReply"] as const;
const kinds = [...originalKinds, ...optInKinds] as const;
type Kind = (typeof kinds)[number];
const titles = {
  confirmed: "参加が確定しました",
  cancelled: "イベントが中止になりました",
  important: "主催者から重要連絡が届きました",
  pollInitial: "イベントの追加アンケートが届きました",
  pollReminder: "未回答のアンケートがあります",
  inquiryReply: "個別の問い合わせに返信が届きました",
};
/**
 * Filters in-app notification types accepted for Web Push.
 * @param {FirebaseFirestore.DocumentData} item The notification record.
 * @return {Kind|null} The notification preference, when supported.
 */
export function externalNotificationKind(
  item: FirebaseFirestore.DocumentData,
): Kind | null {
  if (item.type === "event_cancelled") return "cancelled";
  if (item.type === "important_notice") return "important";
  if (item.type === "event_poll" && item.targetType === "event_poll") {
    if (item.pollDelivery === "initial") return "pollInitial";
    if (item.pollDelivery === "reminder") return "pollReminder";
  }
  if (item.type === "event_inquiry" && item.targetType === "event_inquiry" &&
    item.inquiryReply === true) return "inquiryReply";
  return item.type === "application_updated" &&
    item.applicationStatus === "confirmed" ?
    "confirmed" :
    null;
}
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

export const configureWebPush = onCall(activeCallableOptions, (request) => {
  const uid = verifiedUid(request);
  const {action, deviceId, token, preferences} = request.data ?? {};
  if (
    !(action === "read" && deviceId == null) &&
    (typeof deviceId !== "string" || !/^[a-f\d-]{36}$/i.test(deviceId))
  ) {
    throw new HttpsError("invalid-argument", "端末IDが不正です。");
  }
  return db.runTransaction(async (tx) => {
    await activeCreator(tx, uid);
    const available = process.env.ENABLE_WEB_PUSH === "true" &&
      process.env.FUNCTIONS_EMULATOR !== "true";
    const pref = db.doc(`users/${uid}/webPush/preferences`);
    const previous = await tx.get(pref);
    if (action === "read" && deviceId == null) {
      return {available, registered: false,
        preferences: previous.data() ?? null};
    }
    const device = db.doc(`pushDevices/${deviceId}`);
    const snapshot = await tx.get(device);
    if (action === "read") {
      return {
        available, registered: snapshot.get("uid") === uid,
        preferences: previous.data() ?? null,
      };
    }
    if (action === "remove") {
      if (snapshot.get("uid") === uid) tx.delete(device);
      return {registered: false};
    }
    const validPreferences = originalKinds.every(
      (kind) => typeof preferences?.[kind] === "boolean",
    ) && optInKinds.every((kind) =>
      preferences?.[kind] === undefined ||
      typeof preferences[kind] === "boolean",
    );
    const newPreferences = () => Object.fromEntries(
      kinds.filter((kind) => preferences[kind] !== undefined)
        .map((kind) => [kind, preferences[kind]]),
    );
    if (action === "savePreferences") {
      if (!validPreferences) {
        throw new HttpsError("invalid-argument", "通知設定を確認してください。");
      }
      if (snapshot.get("uid") !== uid) {
        throw new HttpsError("failed-precondition", "この端末を登録し直してください。");
      }
      const base = request.data?.base;
      if (!originalKinds.every((kind) => typeof base?.[kind] === "boolean") ||
        !optInKinds.every((kind) => (preferences[kind] === undefined &&
          base[kind] === undefined) ||
          (typeof preferences[kind] === "boolean" &&
          typeof base[kind] === "boolean"))) {
        throw new HttpsError("aborted", "設定を再読み込みしてください。");
      }
      const value = Object.fromEntries(kinds.flatMap((kind) => {
        const edit = preferences[kind];
        const current = previous.get(kind);
        const effective = edit === undefined || edit === base[kind] ?
          current ?? base[kind] : edit;
        return effective === undefined ? [] : [[kind, effective]];
      }));
      tx.set(pref, value);
      return {available, registered: true, preferences: value};
    }
    if (
      action !== "register" ||
      typeof token !== "string" ||
      !/^[A-Za-z0-9_:\-.]{20,4096}$/.test(token) ||
      (!previous.exists && !validPreferences)
    ) {
      throw new HttpsError(
        "invalid-argument",
        "通知設定を確認してください。",
      );
    }
    const same = (
      await tx.get(
        db
          .collection("pushDevices")
          .where("tokenHash", "==", hash(token))
          .limit(10),
      )
    ).docs;
    const all = (
      await tx.get(
        db.collection("pushDevices").where("uid", "==", uid).limit(11),
      )
    ).docs;
    if (all.length >= 10 && !all.some((d) => d.id === deviceId)) {
      throw new HttpsError(
        "resource-exhausted",
        "登録済み端末を解除してから設定してください。",
      );
    }
    for (const previous of same) {
      if (previous.id !== deviceId) tx.delete(previous.ref);
    }
    tx.set(device, {
      uid,
      token,
      tokenHash: hash(token),
      updatedAt: FieldValue.serverTimestamp(),
    });
    const value = previous.exists ? previous.data() : newPreferences();
    if (!previous.exists) tx.set(pref, value!);
    return {available, registered: true, preferences: value};
  });
});

/**
 * Delivers an in-app notification to opted-in devices.
 * @param {FirebaseFirestore.DocumentSnapshot} notification Notification.
 * @param {Function} send Sends a message through the current FCM transport.
 * @return {Promise<void>} Delivery and receipt processing.
 */
export async function deliverWebPush(
  notification: FirebaseFirestore.DocumentSnapshot,
  send: (message: Message) => Promise<unknown>,
) {
  const item = notification.data();
  const kind = item && externalNotificationKind(item);
  if (!item || !kind || typeof item.recipientId !== "string") return;
  const uid = item.recipientId;
  const devices = await db
    .collection("pushDevices")
    .where("uid", "==", uid)
    .limit(10)
    .get();
  const origin =
    process.env.WEB_PUSH_APP_ORIGIN ??
    "https://aizu-connect-prod.web.app";
  const url = new URL("/", origin);
  if (url.protocol !== "https:") {
    throw new Error("HTTPS Web Push origin required");
  }
  url.searchParams.set("push", notification.id);
  for (const device of devices.docs) {
    if (
      kind === "important" &&
      !(await canReceiveNotice(
        item.targetId,
        item.noticeId,
        uid,
        item.reminder === true,
      ))
    ) {
      continue;
    }
    const delivery = db.doc(
      `pushReceipts/${hash(notification.id + "_" + device.id)}`,
    );
    const claim = await db.runTransaction(async (tx) => {
      let deadline = Infinity;
      const [done, account, pref, registered, currentNotice] =
        await tx.getAll(
          delivery,
          db.doc(`users/${uid}`),
          db.doc(`users/${uid}/webPush/preferences`),
          device.ref,
          notification.ref,
        );
      if (
        done.exists ||
        currentNotice.get("isRead") !== false ||
        account.get("status") !== "active" ||
        pref.get(kind) !== true ||
        registered.get("uid") !== uid
      ) {
        return null;
      }
      if (kind === "pollInitial" || kind === "pollReminder") {
        deadline = await pollPushDeadline(
          tx, item.targetId, item.noticeId, uid,
        );
        if (!deadline) {
          return null;
        }
      } else if (kind === "inquiryReply") {
        const eligible = account.get("role") === "student" &&
          await canReceiveInquiryReplyPush(
            tx, item.targetId, item.inquiryMessageId, uid,
          );
        if (!eligible) return null;
      } else if (kind !== "important") {
        const application = (
          await tx.get(db.doc(`eventApplications/${item.targetId}`))
        ).data();
        if (!application || application.studentId !== uid) return null;
        const event = (
          await tx.get(db.doc(`events/${application.eventId}`))
        ).data();
        if (
          kind === "confirmed" &&
          (application.status !== "confirmed" ||
            event?.status !== "published" ||
            (await tx.get(db.doc(`notificationPreferences/${uid}`))).get(
              "applicationUpdates",
            ) === false)
        ) {
          return null;
        }
        if (kind === "cancelled" && event?.status !== "cancelled") {
          return null;
        }
      }
      tx.create(delivery, {
        state: "claimed",
        uid,
        expiresAt: Timestamp.fromMillis(Date.now() + 7 * 86400_000),
      });
      return {token: String(registered.get("token")), deadline};
    });
    if (!claim) continue;
    const startedAt = Date.now();
    const {token, deadline} = claim;
    const ttl = Math.min(3600, Math.floor((deadline - Date.now()) / 1000));
    if (ttl < 1) {
      await delivery.update({state: "expired"});
      logTransportOutcome("push_delivery", "expired", startedAt);
      continue;
    }
    try {
      await send({
        token,
        data: {title: titles[kind], url: url.href, tag: notification.id},
        webpush: {headers: {TTL: String(ttl)}},
      });
      await delivery.update({state: "sent"});
      logTransportOutcome("push_delivery", "accepted", startedAt);
    } catch (error) {
      const code = (error as {code?: string}).code;
      if (
        code === "messaging/registration-token-not-registered" ||
        code === "messaging/invalid-registration-token"
      ) {
        await db.runTransaction(async (tx) => {
          if ((await tx.get(device.ref)).get("token") === token) {
            tx.delete(device.ref);
          }
          tx.update(delivery, {state: "expired"});
        });
        logTransportOutcome("push_delivery", "expired", startedAt);
      } else {
        // FCM may have accepted the interrupted request. Avoid duplicates.
        // for the same device and leave the in-app notification available.
        await delivery.update({state: "unconfirmed"});
        logTransportOutcome("push_delivery", "unconfirmed", startedAt);
      }
    }
  }
}

export const dispatchWebPush = onDocumentCreated(
  {
    document: "notifications/{id}",
    region: "asia-northeast1",
    retry: true,
  },
  async (event) => {
    // FCM has no emulator. Integration tests exercise the selection policy
    // without dispatching device notifications.
    if (
      process.env.FUNCTIONS_EMULATOR === "true" ||
      process.env.ENABLE_WEB_PUSH !== "true"
    ) {
      return;
    }
    const notification = event.data;
    if (notification) {
      await monitorDelivery("push_delivery", () => deliverWebPush(
        notification, (message) => getMessaging().send(message),
      ));
    }
  },
);
