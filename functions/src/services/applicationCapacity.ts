import {FieldValue} from "firebase-admin/firestore";
import {db} from "../lib/firebaseAdmin";
import {readLiveEvent} from "./resourceLifecycle";

export const waitlistBatchSize = 50;

export const readWaitingApplications = async (
  tx: FirebaseFirestore.Transaction,
  eventId: string,
  limit: number,
) => {
  if (limit <= 0) return [];
  const waiting = db.collection("eventApplications")
    .where("eventId", "==", eventId)
    .where("status", "==", "waitlisted");
  const ordered = await tx.get(
    waiting.orderBy("waitlistSequence").select().limit(limit),
  );
  if (ordered.size === limit) return ordered.docs;
  // Some applications predate the sequence field.
  const oldest = await tx.get(
    waiting.orderBy("createdAt").select().limit(limit),
  );
  const seen = new Set(ordered.docs.map((doc) => doc.id));
  return ordered.docs.concat(oldest.docs.filter((doc) => !seen.has(doc.id)))
    .slice(0, limit);
};

export const promoteWaitingApplication = (
  tx: FirebaseFirestore.Transaction,
  application: FirebaseFirestore.DocumentSnapshot,
) => tx.update(application.ref, {
  status: "pending",
  waitlistPosition: FieldValue.delete(),
  waitlistSequence: FieldValue.delete(),
  promotedFromWaitlist: true,
  capacityHeld: true,
});

export const fillAvailableCapacity = async (eventId: string) => {
  // The event counter and waitlist are read together on every batch.
  let more: boolean;
  do {
    more = await db.runTransaction(async (tx) => {
      const event = await readLiveEvent(tx, eventId, "published");
      if (!event || event.get("startAt")?.toMillis() <= Date.now()) {
        return false;
      }
      const occupied = Number(event.get("applicantCount") ?? 0);
      const slots = Number(event.get("capacity") ?? 0) - occupied;
      const waiting = await readWaitingApplications(
        tx, eventId, Math.min(waitlistBatchSize, slots),
      );
      if (waiting.length === 0) return false;
      for (const application of waiting) {
        promoteWaitingApplication(tx, application);
      }
      tx.update(event.ref, {
        applicantCount: occupied + waiting.length,
        updatedAt: FieldValue.serverTimestamp(),
      });
      return slots > waiting.length && waiting.length === waitlistBatchSize;
    });
  } while (more);
};

// Call before any other transaction writes: the next waitlisted application
// must be read in the same transaction as the capacity change.
export const releaseApplicationCapacity = async (
  transaction: FirebaseFirestore.Transaction,
  eventRef: FirebaseFirestore.DocumentReference,
) => {
  const event = await transaction.get(eventRef);
  if (!event.exists || event.data()?.status === "cancelled") return;
  const start = event.get("startAt")?.toMillis();
  const [next] = start > Date.now() ?
    await readWaitingApplications(transaction, eventRef.id, 1) : [];
  if (next) {
    promoteWaitingApplication(transaction, next);
  } else {
    transaction.update(eventRef, {
      applicantCount: Math.max(
        0,
        Number(event.data()?.applicantCount ?? 0) - 1,
      ),
      updatedAt: FieldValue.serverTimestamp(),
    });
  }
};

// A cancellation trigger may still be queued when account deletion starts.
// Settle that reservation here, using legacy receipts when no marker exists.
export const releaseDeletedApplicationCapacity = async (
  transaction: FirebaseFirestore.Transaction,
  application: FirebaseFirestore.DocumentSnapshot,
) => {
  const data = application.data();
  if (!data || data.capacityReleased === true) return;
  const terminal = ["cancelled", "rejected"].includes(data.status);
  const reserved = data.capacityHeld === true ||
    (data.capacityHeld !== false && !data.waitlistSequence &&
      !data.waitlistPosition);
  let alreadyReleased = false;
  if (terminal && reserved) {
    const receipts = await transaction.getAll(...["pending", "confirmed"]
      .map((before) => db.doc("functionReceipts/" +
        ["application", application.id, before, data.status].join("_"))));
    alreadyReleased = receipts.some((receipt) => receipt.exists);
  }
  const pending = ["pending", "confirmed"].includes(data.status);
  if (typeof data.eventId === "string" && !alreadyReleased &&
    (pending || (terminal && reserved))) {
    await releaseApplicationCapacity(
      transaction, db.doc(`events/${data.eventId}`),
    );
  }
  transaction.update(application.ref, {
    capacityReleased: true,
    capacityHeld: false,
  });
};
