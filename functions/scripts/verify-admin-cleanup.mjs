import assert from "node:assert/strict";
import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldPath, getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";

if (
  !process.env.FIREBASE_AUTH_EMULATOR_HOST ||
  !process.env.FIRESTORE_EMULATOR_HOST ||
  !process.env.FIREBASE_STORAGE_EMULATOR_HOST
) {
  console.error("verify-admin-cleanup.mjs requires Firebase emulators.");
  process.exit(1);
}

const projectId =
  process.env.GCLOUD_PROJECT ??
  process.env.GOOGLE_CLOUD_PROJECT ??
  "demo-aizu-connect-e2e";
const storageBucket = `${projectId}.appspot.com`;

initializeApp({ projectId, storageBucket });

const auth = getAuth();
const db = getFirestore();
const bucket = getStorage().bucket();

const findCompletedOperation = async (action, targetId) => {
  const operations = await db
    .collection("adminOperations")
    .where("targetId", "==", targetId)
    .get();
  return operations.docs.find(
    (operation) =>
      operation.data().action === action &&
      operation.data().status === "completed",
  );
};

const projects = process.env.AIZU_E2E_PROJECTS?.split(",") ??
  ["chromium", "mobile", "tablet", "firefox", "webkit"];
for (const project of projects) {
  const variant = project === "chromium" ? "desktop" : project;
  const userId = `admin-delete-user-${variant}`;
  const eventId = `admin-delete-event-${variant}`;
  const reportPrefix = `admin-delete-report-${variant}`;
  const reports = await db.collection("reports").orderBy(FieldPath.documentId())
    .startAt(reportPrefix).endAt(reportPrefix + "\uf8ff").get();
  const candidates = reports.docs.filter(report => report.get("status") === "resolved");
  let eventOperation;
  let reportedEventId;
  for (const report of candidates) {
    const suffix = report.id.slice("admin-delete-report-".length);
    const directOperation = await findCompletedOperation("delete_event", `admin-direct-event-${suffix}`);
    if (!directOperation) continue;
    reportedEventId = report.get("targetId");
    eventOperation = await findCompletedOperation("delete_event", reportedEventId);
    if (eventOperation) break;
  }
  assert.ok(reportedEventId && eventOperation, `No completed event deletion pair for ${variant}`);
  const roomId = `${eventId}_${userId}`;

  assert.equal((await db.doc(`users/${userId}`).get()).exists, false);
  await assert.rejects(
    auth.getUser(userId),
    (error) => error?.code === "auth/user-not-found",
  );
  assert.equal((await db.doc(`events/${reportedEventId}`).get()).exists, false);
  assert.equal(
    (await db.doc(`eventApplications/${roomId}`).get()).exists,
    false,
  );
  assert.equal((await db.doc(`chatRooms/${roomId}`).get()).exists, false);
  assert.equal(
    (await db.doc(`accountDeletionRequests/${userId}`).get()).exists,
    false,
  );
  const remainingSavedEvents = await db
    .collection("savedEvents")
    .where("userId", "==", userId)
    .get();
  assert.equal(remainingSavedEvents.size, 0);

  const anonymizedReport = await db
    .doc(`reports/admin-user-report-${variant}`)
    .get();
  assert.equal(anonymizedReport.data()?.reporterId, "deleted_user");
  assert.ok(anonymizedReport.data()?.reporterDeletedAt);

  const userOperation = await findCompletedOperation("delete_user", userId);
  assert.ok(eventOperation);
  assert.ok(userOperation);

  const deletionNotices = await db
    .collection("notifications")
    .where("targetId", "==", eventOperation.id)
    .get();
  assert.ok(deletionNotices.size >= 1);

  for (const prefix of [
    `profile-images/${userId}/`,
    `event-images/org-e2e/${reportedEventId}/`,
    `chat-attachments/${roomId}/`,
  ]) {
    const [files] = await bucket.getFiles({ prefix });
    assert.equal(files.length, 0, `Storage prefix was not deleted: ${prefix}`);
  }
}

console.log("Admin cleanup verification complete.");
