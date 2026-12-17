import {FieldPath, Timestamp} from "firebase-admin/firestore";
import {HttpsError, onCall} from "firebase-functions/v2/https";
import {
  activeCallableOptions, activeCreator, verifiedUid,
} from "../lib/activeCallable";
import {requiredDocumentId} from "../lib/callableValidation";
import {db} from "../lib/firebaseAdmin";
import {deliveryHistory} from "../services/deliveryHistory";
import {hasStaffRole} from "../services/eventStaff";
import {readLiveEvent} from "../services/resourceLifecycle";

export const listEventDeliveryHistory = onCall(activeCallableOptions, (req) => {
  const uid = verifiedUid(req);
  const eventId = requiredDocumentId(req.data?.eventId);
  const after = req.data?.after;
  return db.runTransaction(async (tx) => {
    await activeCreator(tx, uid);
    const event = await readLiveEvent(tx, eventId);
    if (!event) throw new HttpsError("permission-denied", "参照できません。");
    const owner = event.get("createdBy") === uid;
    if (!owner && !(await hasStaffRole(tx, eventId, uid, "communication"))) {
      throw new HttpsError("permission-denied", "参照できません。");
    }
    const collection = deliveryHistory(eventId);
    let query = (owner ? collection : collection.where(
      "channel", "==", "notice",
    )).orderBy("createdAt", "desc")
      .orderBy(FieldPath.documentId(), "desc").limit(21);
    if (after) {
      const cursor = await tx.get(collection.doc(requiredDocumentId(after)));
      if (!cursor.exists || (!owner && cursor.get("channel") !== "notice")) {
        throw new HttpsError("invalid-argument", "一覧を再取得してください。");
      }
      query = query.startAfter(cursor);
    }
    const result = await tx.get(query);
    const page = result.docs.slice(0, 20);
    const notices = new Map<string, Promise<number | null>>();
    const items = await Promise.all(page.map(async (item) => {
      const data = item.data();
      let confirmed = null;
      if (data.requiresAck === true) {
        let count = notices.get(data.resourceId);
        if (!count) {
          const confirmations = db.doc(
            `events/${eventId}/contactNotices/${data.resourceId}`,
          ).collection("noticeConfirmations");
          count = tx.get(confirmations.count()).then((result) =>
            result.data().count,
          );
          notices.set(data.resourceId, count);
        }
        confirmed = await count;
      }
      return {
        id: item.id, kind: data.kind, audience: data.audience,
        resourceId: data.resourceId, planned: data.planned, sent: data.sent,
        state: data.state, createdAt: (data.createdAt as Timestamp).toMillis(),
        confirmed, title: data.title ?? null,
      };
    }));
    return {
      items, next: result.size > 20 ? page[19].id : null,
      canOpen: event.get("status") === "published",
    };
  });
});
