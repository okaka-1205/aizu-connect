import {HttpsError, onCall} from "firebase-functions/v2/https";
import {
  activeCallableOptions, activeCreator, verifiedUid,
} from "../lib/activeCallable";
import {requiredDocumentId} from "../lib/callableValidation";
import {db} from "../lib/firebaseAdmin";
import {readLiveEvent} from "../services/resourceLifecycle";

export const getOrganizerEventCounts = onCall(activeCallableOptions, (req) => {
  const uid = verifiedUid(req);
  const ids = req.data?.eventIds;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 10) {
    throw new HttpsError("invalid-argument", "イベントを選んでください。");
  }
  const eventIds = [...new Set(ids.map(requiredDocumentId))];
  return db.runTransaction(async (tx) => {
    await activeCreator(tx, uid);
    const result = await Promise.all(eventIds.map(async (eventId) => {
      const event = await readLiveEvent(tx, eventId);
      if (event?.get("createdBy") !== uid) return null;
      const registrations = db.collection("eventApplications")
        .where("organizationId", "==", uid).where("eventId", "==", eventId);
      const [confirmed, pending] = await Promise.all([
        tx.get(registrations.where(
          "status", "in", ["confirmed", "attended", "absent"],
        ).count()),
        tx.get(registrations.where("status", "==", "pending").count()),
      ]);
      return {
        id: eventId,
        confirmed: confirmed.data().count,
        pending: pending.data().count,
      };
    }));
    return result.filter((item) => item !== null);
  });
});
