import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { initializeApp } from "firebase-admin/app";
import { Timestamp } from "firebase-admin/firestore";

const projectId = "demo-aizu-connect-event-peak";
assert.equal(process.env.GCLOUD_PROJECT, projectId);
assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? "", /^127\.0\.0\.1:\d+$/);
initializeApp({ projectId });
const { db } = await import("../lib/lib/firebaseAdmin.js");
const { submitApplication } = await import("../lib/index.js");

const scope = new AsyncLocalStorage();
const runTransaction = db.runTransaction.bind(db);
db.runTransaction = (work, options) => {
  const observed = scope.getStore();
  if (!observed) return runTransaction(work, options);
  return runTransaction(async tx => {
    observed.attempts++;
    const value = await work(tx);
    observed.finishedCallbacks++;
    return value;
  }, options);
};

async function probe(target, index, holdMs) {
  const eventId = `lock-probe-${target}-${index}`;
  const student = `${eventId}-student`;
  const organizer = `${eventId}-organizer`;
  const event = db.doc(`events/${eventId}`);
  const room = db.doc(`chatRooms/event_${eventId}`);
  const organizerMember = room.collection("members").doc(organizer);
  const unrelated = db.doc(`lockProbeControls/${eventId}`);
  const application = db.doc(`eventApplications/${eventId}_${student}`);
  const seed = db.batch();
  seed.set(db.doc(`users/${student}`), { role: "student", status: "active" });
  seed.set(db.doc(`users/${organizer}`), { role: "organization", status: "active" });
  seed.set(event, {
    status: "published", title: "Fixture", createdBy: organizer,
    organizationName: "Fixture organizer", capacity: 20, applicantCount: 0,
    startAt: Timestamp.fromMillis(Date.now() + 86_400_000),
  });
  seed.set(room, { memberCount: 1, status: "active" });
  seed.set(organizerMember, { userId: organizer, role: "organization" });
  seed.set(unrelated, { fixture: true });
  await seed.commit();

  const ref = {event, room, organizerMember, unrelated}[target];
  const locked = Promise.withResolvers();
  const release = Promise.withResolvers();
  const holder = runTransaction(async tx => {
    await tx.get(ref);
    locked.resolve();
    await release.promise;
    tx.set(ref, { lockProbe: true }, { merge: true });
  }, { maxAttempts: 1 });
  // If the probe cannot acquire its lock, fail instead of waiting for the signal.
  await Promise.race([locked.promise, holder]);

  const metrics = { attempts: 0, finishedCallbacks: 0 };
  const start = performance.now();
  let settled = false;
  let submissionMs;
  const finish = outcome => {
    settled = true;
    submissionMs = Math.round(performance.now() - start);
    return outcome;
  };
  const submission = scope.run(metrics, () => submitApplication.run({
    auth: { uid: student, token: { email_verified: true } },
    data: { eventId, consentAccepted: true },
  })).then(
    () => finish("success"),
    error => finish(error.code ?? "unknown"),
  );
  await delay(holdMs);
  const settledWhileLocked = settled;
  const callbacksBeforeRelease = metrics.finishedCallbacks;
  release.resolve();
  await holder;
  const outcome = await submission;
  const [saved, updatedEvent] = await Promise.all([application.get(), event.get()]);
  assert.equal(saved.exists, outcome === "success");
  assert.equal(updatedEvent.get("applicantCount"), Number(saved.exists));
  console.log("LOCK_PROBE " + JSON.stringify({
    target, holdMs, settledWhileLocked, outcome, attempts: metrics.attempts,
    callbacksBeforeRelease, submissionMs,
  }));
}

try {
  for (let index = 0; index < 3; index++) {
    for (const target of ["unrelated", "event", "room", "organizerMember"]) {
      await probe(target, index, 1_500);
    }
  }
  if (process.env.LONG_LOCK_PROBE === "true") {
    for (const target of ["event", "room"]) {
      await probe(target, 3, 24_000);
    }
    await probe("organizerMember", 3, 9_000);
  }
} finally {
  await db.terminate();
}
