import {createHash} from "node:crypto";
import {FieldValue} from "firebase-admin/firestore";
import {db} from "../lib/firebaseAdmin";

export type DeliveryKind =
  "notice" | "noticeReminder" | "poll" | "pollReminder" | "recruitment";

export const deliveryHistory = (eventId: string) =>
  db.collection(`events/${eventId}/deliveryHistory`);

export const deliveryRecord = (
  eventId: string, kind: DeliveryKind, resourceId: string, round: string,
) => deliveryHistory(eventId).doc(createHash("sha256")
  .update(JSON.stringify([kind, resourceId, round])).digest("hex"));

export const deliveryStart = (
  kind: DeliveryKind, resourceId: string, audience: string, planned: number,
) => ({
  kind, resourceId, audience, planned, sent: 0,
  channel: kind === "notice" || kind === "noticeReminder" ? "notice" : "owner",
  createdAt: FieldValue.serverTimestamp(),
  state: "running",
});

export const finishExpiredInitialDelivery = (
  tx: FirebaseFirestore.Transaction,
  history: FirebaseFirestore.DocumentSnapshot,
  poll: FirebaseFirestore.DocumentSnapshot,
) => {
  if (history.get("kind") !== "poll" ||
      !["running", "retrying"].includes(history.get("state"))) return;
  const pending = poll.get("pendingDelivery") != null;
  const incomplete = !poll.exists || pending || poll.get("initialExpired");
  tx.update(history.ref, {state: incomplete ? "expired" : "complete"});
  if (pending) {
    tx.update(poll.ref, {
      initialExpired: true,
      pendingDelivery: FieldValue.delete(),
    });
  }
};
