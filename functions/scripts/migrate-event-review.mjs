// Run once after deploying the deletion changes. No writes without --apply.
import { initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
const projectId = process.argv[2];
if (!projectId || !/^[a-z][a-z0-9-]+$/.test(projectId)) {
  throw Error(
    "Usage: node functions/scripts/migrate-event-review.mjs PROJECT_ID [--apply]",
  );
}
const apply = process.argv[3] === "--apply";
const db = getFirestore(initializeApp({ projectId }));
const stats = {
  apply,
  backfill: 0,
  removedDeclines: 0,
  removedNotices: 0,
  holds: 0,
  skipped: 0,
};
async function scan(query, visit) {
  let cursor;
  do {
    const page = await (cursor ? query.startAfter(cursor) : query)
      .limit(200)
      .get();
    for (const row of page.docs) {
      const key = await db.runTransaction(async (tx) =>
        visit(tx, await tx.get(row.ref)),
      );
      if (key) stats[key]++;
    }
    cursor = page.size === 200 && page.docs.at(-1);
  } while (cursor);
}
try {
  await scan(db.collectionGroup("declined"), async (tx, doc) => {
    if (
      !doc.exists ||
      !/^events\/[^/]+\/recruitment\/settings\/declined\/[^/]+$/.test(
        doc.ref.path,
      )
    )
      return;
    const [user, lock] = await tx.getAll(
      db.doc("users/" + doc.id),
      db.doc("deletionLocks/user_" + doc.id),
    );
    if (!user.exists && lock.get("state") === "completed") {
      if (apply) tx.delete(doc.ref);
      return "removedDeclines";
    }
    if (!user.exists || user.get("status") === "deleting") return "skipped";
    if (!doc.get("studentId")) {
      if (apply) tx.update(doc.ref, { studentId: doc.id });
      return "backfill";
    }
  });
  await scan(
    db.collection("notifications").where("targetType", "==", "event_inquiry"),
    async (tx, doc) => {
      const uid = doc.get("inquiryThreadId");
      if (!uid || !/^[A-Za-z0-9_-]+$/.test(uid)) return;
      const [user, lock] = await tx.getAll(
        db.doc("users/" + uid),
        db.doc("deletionLocks/user_" + uid),
      );
      if (!user.exists && lock.get("state") === "completed") {
        if (apply) tx.delete(doc.ref);
        return "removedNotices";
      }
    },
  );
  await scan(db.collection("eventRevisions"), async (tx, doc) => {
    if (!doc.exists || doc.get("publicationHold")) return;
    const event = await tx.get(db.doc("events/" + doc.id));
    if (event.get("status") === "unpublished") {
      if (apply)
        tx.update(doc.ref, {
          publicationHold: event.get("moderationReason") || "公開停止中",
          updatedAt: FieldValue.serverTimestamp(),
        });
      return "holds";
    }
  });
  console.log(JSON.stringify(stats));
} finally {
  await db.terminate();
}
