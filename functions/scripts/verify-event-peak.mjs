import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { initializeApp } from "firebase-admin/app";
import { Timestamp } from "firebase-admin/firestore";
import { observeTransactions } from "./transaction-metrics.mjs";

const project = "demo-aizu-connect-event-peak";
if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "") ||
    process.env.GCLOUD_PROJECT !== project) {
  throw new Error("Run against the loopback Firestore Emulator with the demo event-peak project.");
}
initializeApp({ projectId: project });
const { db } = await import("../lib/lib/firebaseAdmin.js");
const { submitApplication, checkInToEvent, notifyApplicationUpdated } = await import("../lib/index.js");
const { eventQuestionnaires } = await import("../lib/callables/eventQuestionnaires.js");

const studentCount = Number(process.env.PEAK_STUDENTS ?? 36);
const concurrency = Number(process.env.PEAK_CONCURRENCY ?? 8);
assert.ok(Number.isInteger(studentCount) && studentCount >= 12 && studentCount <= 120);
assert.ok(Number.isInteger(concurrency) && concurrency >= 2 && concurrency <= studentCount);

// The event and its users belong only to the isolated load-test emulator.
const owner = "peak-organizer";
const eventId = "peak-event";
const pollId = "peak-poll";
const capacity = Math.floor(studentCount * 2 / 3);
const students = Array.from({ length: studentCount }, (_, i) => `peak-student-${i}`);
const now = Date.now();
const event = db.doc(`events/${eventId}`);
const apps = db.collection("eventApplications");
const roster = () => apps.where("eventId", "==", eventId).get();
const batch = db.batch();
batch.set(event, {
  status: "published", title: "Peak event", createdBy: owner, organizationName: "Fixture organizer",
  capacity, applicantCount: 0, waitlistNextSequence: 1, startAt: Timestamp.fromMillis(now + 86_400_000),
});
batch.set(db.doc(`users/${owner}`), { role: "organization", status: "active", displayName: "Fixture organizer" });
for (const uid of students) batch.set(db.doc(`users/${uid}`), { role: "student", status: "active", displayName: uid });
await batch.commit();

const scope = new AsyncLocalStorage();
observeTransactions(db, () => scope.getStore());
const invoke = (fn, uid, data) => fn.run({ auth: { uid, token: { email_verified: true } }, data });
const poll = (uid, action, extra = {}) => invoke(eventQuestionnaires, uid, { eventId, pollId, action, ...extra });
const fingerprint = rows => rows.map(row => row.id + ":" + row.get("status")).sort();

async function wave(name, jobs, acceptedCode) {
  const timing = [];
  const counters = {
    documents: 0, emptyQueries: 0, stagedWrites: 0, fixtureWrites: 0,
    transactionAttempts: 0, retriedTransactions: 0, abortedTransactions: 0,
  };
  const outcomes = [];
  let next = 0;
  const started = performance.now();
  await Promise.all(Array.from({ length: Math.min(jobs.length, concurrency) }, async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      const t0 = performance.now();
      try {
        const result = await scope.run(counters, job);
        outcomes.push({ ok: !acceptedCode, result });
      } catch (error) {
        outcomes.push({ ok: error.code === acceptedCode && Boolean(acceptedCode), error });
      } finally {
        timing.push(performance.now() - t0);
      }
    }
  }));
  timing.sort((a, b) => a - b);
  const failures = outcomes.filter(value => !value.ok);
  console.log("PEAK_RUN " + JSON.stringify({
    phase: name, operations: jobs.length, workers: Math.min(jobs.length, concurrency),
    p95Ms: Math.round(timing[Math.ceil(timing.length * 0.95) - 1]),
    elapsedMs: Math.round(performance.now() - started),
    failureRate: failures.length / jobs.length,
    ...counters,
  }));
  assert.equal(failures.length, 0, failures[0]?.error?.message ?? "Unexpected success");
}

// Same request volume and worker count, distributed across independent events.
const spread = Array.from({length:concurrency}, (_, i) => eventId + "-spread-" + i);
const template = (await event.get()).data();
await Promise.all(spread.map(id => db.doc("events/" + id).set(template)));
console.log("PEAK_SCENARIO " + JSON.stringify({ studentCount, concurrency, capacity }));
await wave("application-distributed", students.map((uid,i) => () =>
  invoke(submitApplication, uid, { eventId: spread[i % concurrency], consentAccepted: true })));
await wave("application", students.map(uid => () =>
  invoke(submitApplication, uid, { eventId, consentAccepted: true })));
const initial = (await roster()).docs;
assert.equal(initial.length, studentCount);
const confirmedSlots = initial.filter(row => row.get("status") === "pending");
const waiters = initial.filter(row => row.get("status") === "waitlisted")
  .sort((a, b) => a.get("waitlistSequence") - b.get("waitlistSequence"));
assert.equal(confirmedSlots.length, capacity);
assert.equal(waiters.length, studentCount - capacity);
assert.equal(new Set(waiters.map(row => row.get("waitlistSequence"))).size, waiters.length);
assert.equal((await event.get()).get("applicantCount"), capacity);

const withdrawals = confirmedSlots.slice(0, Math.min(4, waiters.length));
const replay = withdrawals.map(row => {
  const before = row.data();
  const after = { ...before, status: "cancelled" };
  return {
    row, event: { params: { applicationId: row.id }, data: {
      before: { data: () => before }, after: { data: () => after },
    } },
  };
});
await wave("promote", replay.map(({ row, event: change }) => async () => {
  await row.ref.update({ status: "cancelled" });
  scope.getStore().fixtureWrites++;
  await notifyApplicationUpdated.run(change);
}));
const after = (await roster()).docs;
assert.equal(after.filter(row => row.get("status") === "pending").length, capacity);
assert.equal((await event.get()).get("applicantCount"), capacity);
assert.deepEqual(after.filter(row => row.get("promotedFromWaitlist")).map(row => row.id).sort(),
  waiters.slice(0, withdrawals.length).map(row => row.id).sort());
await wave("promotion-replay", replay.map(({ event: change }) => () => notifyApplicationUpdated.run(change)));
assert.deepEqual(fingerprint((await roster()).docs), fingerprint(after));

const eligible = after.filter(row => row.get("status") === "pending");
const prepare = db.batch();
for (const row of eligible) prepare.update(row.ref, { status: "confirmed" });
await prepare.commit();
const preview = await poll(owner, "pollPreview");
const question = {
  title: "Peak poll", audience: "confirmed", audienceRevision: preview.confirmed.revision,
  deadline: now + 172_800_000, questions: [{ label: "Fixture response", kind: "text", options: [] }],
};
// Two deliveries may overlap. Stable IDs must deduplicate per recipient.
await wave("initial-notification", Array.from({ length: 2 }, () => () => poll(owner, "pollCreate", question)));
const answered = eligible.filter((_, index) => index % 2 === 0);
const due = eligible.filter((_, index) => index % 2 !== 0);
await wave("response", answered.map(row => () =>
  poll(row.get("studentId"), "pollRespond", { answers: [row.id] })));
const responseRows = (await event.collection("polls").doc(pollId).collection("pollResponses").get()).docs;
assert.deepEqual(responseRows.map(row => row.id).sort(), answered.map(row => row.get("studentId")).sort());
for (const row of responseRows) {
  assert.equal(row.get("answers")[0].value, `${eventId}_${row.id}`);
}
await wave("reminder", Array.from({ length: 2 }, () => () => poll(owner, "pollRemind")));
const notifications = (await db.collection("notifications").where("targetId", "==", eventId).get()).docs
  .filter(row => row.get("noticeId") === pollId);
for (const [kind, expected] of [["initial", eligible], ["reminder", due]]) {
  assert.deepEqual(
    notifications.filter(row => row.get("pollDelivery") === kind).map(row => row.get("recipientId")).sort(),
    expected.map(row => row.get("studentId")).sort(),
  );
}

const checkInCode = "657132";
await event.update({ startAt: Timestamp.fromMillis(Date.now() + 600_000) });
await db.doc(`eventCheckIns/${eventId}`).set({ code: checkInCode });
const checkIn = uid => () => invoke(checkInToEvent, uid, { eventId, code: checkInCode });
await wave("check-in", eligible.map(row => checkIn(row.get("studentId"))));
await wave("check-in-duplicate", eligible.map(row => checkIn(row.get("studentId"))), "failed-precondition");
const final = (await roster()).docs;
assert.deepEqual(final.filter(row => row.get("status") === "attended").map(row => row.id).sort(),
  eligible.map(row => row.id).sort());
assert.equal(final.length, studentCount);
assert.equal((await event.get()).get("applicantCount"), capacity);
console.log("PEAK_VERIFIED capacity, FIFO, duplicate notifications and check-ins, and saved responses");
await db.terminate();
