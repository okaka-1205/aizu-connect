import {Timestamp} from "firebase-admin/firestore";
import {logger} from "firebase-functions";
import {onSchedule} from "firebase-functions/v2/scheduler";
import {db} from "../lib/firebaseAdmin";
import {finishExpiredInitialDelivery} from "../services/deliveryHistory";

const graceMinutes = 30;

const finishExpiredInitialDeliveries = async (now: Timestamp) => {
  const pageSize = 50;
  const unfinished = db.collectionGroup("deliveryHistory")
    .where("state", "in", ["running", "retrying"])
    .where("createdAt", "<=", now).limit(pageSize);
  let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  for (;;) {
    const after = cursor;
    const page = await db.runTransaction(async (tx) => {
      const result = await tx.get(after ? unfinished.startAfter(after) :
        unfinished);
      const deliveries = result.docs.filter((row) =>
        row.get("kind") === "poll");
      const polls = deliveries.length ? await tx.getAll(...deliveries.map(
        (row) => row.ref.parent.parent!.collection("polls")
          .doc(row.get("resourceId")),
      )) : [];
      deliveries.forEach((row, i) => {
        const poll = polls[i];
        const deadline = poll.get("deadline");
        if (!poll.exists || (deadline instanceof Timestamp &&
          deadline.toMillis() <= now.toMillis())) {
          finishExpiredInitialDelivery(tx, row, poll);
        }
      });
      return result;
    });
    if (page.size < pageSize) return;
    cursor = page.docs[page.size - 1];
  }
};

export const readEventDeliveryBacklog = async (now: Timestamp) => {
  const cutoff = Timestamp.fromMillis(now.toMillis() - graceMinutes * 60_000);
  const deliveries = db.collectionGroup("deliveryHistory")
    .where("createdAt", "<=", cutoff);
  const count = async (query: FirebaseFirestore.Query) =>
    (await query.count().get()).data().count;
  const [running, retrying, overdueReminders] = await Promise.all([
    count(deliveries.where("state", "==", "running")),
    count(deliveries.where("state", "==", "retrying")),
    count(db.collection("pollReminderJobs").where("plannedAt", "<=", cutoff)),
  ]);
  return {running, retrying, overdueReminders, graceMinutes};
};

export const monitorEventDeliveryBacklog = onSchedule(
  {region: "asia-northeast1", schedule: "every 15 minutes",
    timeZone: "Asia/Tokyo", timeoutSeconds: 60},
  async () => {
    const telemetry = "event_delivery_backlog_v1";
    try {
      const now = Timestamp.now();
      await finishExpiredInitialDeliveries(now);
      const backlog = await readEventDeliveryBacklog(now);
      const outcome = backlog.running + backlog.retrying +
        backlog.overdueReminders ? "backlogged" : "clear";
      const fields = {telemetry, outcome, ...backlog};
      if (outcome === "backlogged") {
        logger.warn("Event delivery backlog", fields);
      } else {
        logger.info("Event delivery backlog", fields);
      }
    } catch {
      logger.error("Unable to measure event delivery backlog", {
        telemetry, outcome: "failed",
      });
      throw new Error("Unable to measure event delivery backlog.");
    }
  },
);
