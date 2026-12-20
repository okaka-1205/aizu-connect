import {Timestamp} from "firebase-admin/firestore";
import {logger} from "firebase-functions";
import {onSchedule} from "firebase-functions/v2/scheduler";
import {db} from "../lib/firebaseAdmin";

const graceMinutes = 30;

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
  {schedule: "every 15 minutes", timeZone: "Asia/Tokyo", timeoutSeconds: 60},
  async () => {
    const telemetry = "event_delivery_backlog_v1";
    try {
      const backlog = await readEventDeliveryBacklog(Timestamp.now());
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
