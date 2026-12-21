import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { initializeApp } from "firebase-admin/app";
import { Timestamp } from "firebase-admin/firestore";

const projectId = "demo-aizu-connect-event-peak";
assert.equal(process.env.GCLOUD_PROJECT, projectId);
assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? "", /^127\.0\.0\.1:\d+$/);
initializeApp({ projectId });
const { db } = await import("../lib/lib/firebaseAdmin.js");
const { submitApplication, notifyApplicationUpdated } = await import("../lib/index.js");
const { fillAvailableCapacity } = await import("../lib/services/applicationCapacity.js");

const scope = new AsyncLocalStorage();
const runTransaction = db.runTransaction.bind(db);
const allocationFields = new Set([
  "applicantCount", "popularityScore", "waitlistNextSequence", "capacityUpdatedAt",
]);

// Emulate the split on the real Functions, without changing their deployed code.
db.runTransaction = (work, options) => {
  const context = scope.getStore();
  if (!context) return runTransaction(work, options);
  const { event, allocation, room, ownerMember } = context.fixture;
  return runTransaction(async tx => {
    const { get, getAll, set, update } = tx;
    async function withAllocation(snapshot) {
      const state = await get.call(tx, allocation);
      assert(state.exists);
      const fields = { ...snapshot.data(), ...state.data() };
      return {
        ref: snapshot.ref, exists: snapshot.exists,
        data: () => fields, get: field => fields[field],
      };
    }
    tx.get = async target => {
      const snapshot = await get.call(tx, target);
      return target.path === event.path ? withAllocation(snapshot) : snapshot;
    };
    tx.getAll = async (...refs) => {
      const omitRoom = context.submission && refs.some(ref => ref.path === room.path);
      const targets = omitRoom ? refs.filter(ref => ref.path !== room.path) : refs;
      const snapshots = await getAll.call(tx, ...targets);
      const eventIndex = targets.findIndex(ref => ref.path === event.path);
      if (eventIndex !== -1) snapshots[eventIndex] = await withAllocation(snapshots[eventIndex]);
      if (omitRoom) {
        snapshots.splice(refs.findIndex(ref => ref.path === room.path), 0, { exists: true });
      }
      return snapshots;
    };
    tx.set = (ref, ...args) => {
      if (context.submission && (ref.path === room.path || ref.path === ownerMember.path)) {
        return tx;
      }
      return set.call(tx, ref, ...args);
    };
    tx.update = (ref, data, ...args) => {
      if (ref.path !== event.path) return update.call(tx, ref, data, ...args);
      assert(Object.keys(data).every(field => allocationFields.has(field)));
      return update.call(tx, allocation, data, ...args);
    };
    try {
      return await work(tx);
    } finally {
      Object.assign(tx, { get, getAll, set, update });
    }
  }, options);
};

const runId = "split-lifecycle-" + Date.now();

async function seed(label, capacity, studentCount) {
  const eventId = runId + "-" + label;
  const owner = eventId + "-owner";
  const studentIds = Array.from({ length: studentCount }, (_, index) => eventId + "-s" + index);
  const event = db.doc(`events/${eventId}`);
  const allocation = event.collection("lockComparison").doc("allocation");
  const room = db.doc(`chatRooms/event_${eventId}`);
  const ownerMember = room.collection("members").doc(owner);
  const batch = db.batch();
  batch.set(event, {
    status: "published", title: "Fixture", createdBy: owner, organizationName: "Fixture",
    capacity, applicantCount: 0, startAt: Timestamp.fromMillis(Date.now() + 86_400_000),
  });
  batch.set(allocation, { applicantCount: 0, popularityScore: 0, waitlistNextSequence: 1 });
  batch.set(room, { memberCount: 1, status: "active" });
  batch.set(ownerMember, { userId: owner, role: "organization" });
  batch.set(db.doc(`users/${owner}`), { role: "organization", status: "active" });
  for (const uid of studentIds) {
    batch.set(db.doc(`users/${uid}`), { role: "student", status: "active" });
  }
  await batch.commit();
  return { eventId, event, allocation, room, ownerMember, studentIds };
}

const submit = (fixture, index) => scope.run({ fixture, submission: true }, () =>
  submitApplication.run({
    auth: { uid: fixture.studentIds[index], token: { email_verified: true } },
    data: { eventId: fixture.eventId, consentAccepted: true },
  }));

const roster = async fixture => (await db.collection("eventApplications")
  .where("eventId", "==", fixture.eventId).get()).docs;

const waiters = rows => rows.filter(row => row.get("status") === "waitlisted")
  .sort((a, b) => a.get("waitlistSequence") - b.get("waitlistSequence"));

function cancel(fixture, row, splitCapacity = true) {
  const before = row.data();
  const after = { ...before, status: "cancelled" };
  const change = {
    params: { applicationId: row.id },
    data: { before: { data: () => before }, after: { data: () => after } },
  };
  const notify = () => notifyApplicationUpdated.run(change);
  return {
    save: () => row.ref.update({ status: "cancelled" }),
    deliver: () => splitCapacity ? scope.run({ fixture }, notify) : notify(),
  };
}

async function verifyCapacity(fixture, occupied) {
  const [allocation, rows] = await Promise.all([fixture.allocation.get(), roster(fixture)]);
  assert.equal(allocation.get("applicantCount"), occupied);
  assert.equal(rows.filter(row => row.get("capacityHeld") === true).length, occupied);
  const queue = waiters(rows).map(row => row.get("waitlistSequence"));
  assert.equal(new Set(queue).size, queue.length);
  assert(queue.every(sequence => sequence < allocation.get("waitlistNextSequence")));
  return rows;
}

// Members are the source of truth. An older count must not replace a newer one.
async function publishMemberCount(room, tally) {
  return runTransaction(async tx => {
    const current = await tx.get(room);
    const applied = current.get("memberCountReadTime");
    if (!current.exists || (applied && applied.valueOf() >= tally.readTime.valueOf())) return false;
    tx.update(room, { memberCount: tally.data().count, memberCountReadTime: tally.readTime });
    return true;
  });
}

async function verifyMembers(fixture, rows) {
  const members = await fixture.room.collection("members").get();
  const expected = [fixture.ownerMember.id, ...rows.map(row => row.get("studentId"))].sort();
  assert.deepEqual(members.docs.map(doc => doc.id).sort(), expected);
  const tally = await fixture.room.collection("members").count().get();
  assert.equal(tally.data().count, expected.length);
  assert.equal(await publishMemberCount(fixture.room, tally), true);
  assert.equal(await publishMemberCount(fixture.room, tally), false);
  assert.equal((await fixture.room.get()).get("memberCount"), expected.length);
  return tally;
}

async function reproducePartialSplit() {
  const fixture = await seed("submit-only", 1, 2);
  await submit(fixture, 0);
  // Represent a root count that matched the new allocator at cutover.
  await fixture.event.update({ applicantCount: 1 });
  const [first] = await roster(fixture);
  const withdrawal = cancel(fixture, first, false);
  await withdrawal.save();
  await withdrawal.deliver();
  assert.equal((await fixture.event.get()).get("applicantCount"), 0);
  assert.equal((await fixture.allocation.get()).get("applicantCount"), 1);
  assert.equal((await submit(fixture, 1)).status, "waitlisted");
  const rows = await roster(fixture);
  assert.equal(rows.filter(row => row.get("capacityHeld") === true).length, 0);
  console.log("SPLIT_LIFECYCLE " + JSON.stringify({
    scenario: "submit-only", occupiedRows: 0, allocationCount: 1,
    nextApplicant: "waitlisted", materializedMemberCount: (await fixture.room.get()).get("memberCount"),
  }));
}

async function verifyFullSplit(trial) {
  const fixture = await seed("full-" + trial, 4, 16);
  for (let index = 0; index < 10; index++) await submit(fixture, index);
  const before = await verifyCapacity(fixture, 4);
  const waitingBefore = waiters(before);
  const earlyCount = await fixture.room.collection("members").count().get();
  assert.equal(earlyCount.data().count, 11);
  assert.equal((await fixture.room.get()).get("memberCount"), 1);

  const withdrawals = before.filter(row => row.get("status") === "pending").slice(0, 2)
    .map(row => cancel(fixture, row));
  withdrawals.push(cancel(fixture, waitingBefore.at(-1)));
  await Promise.all(withdrawals.map(change => change.save()));
  await Promise.all([
    ...withdrawals.map(change => change.deliver()),
    ...[10, 11, 12, 13].map(index => submit(fixture, index)),
  ]);
  const after = await verifyCapacity(fixture, 4);
  const promoted = after.filter(row => row.get("promotedFromWaitlist")).map(row => row.id).sort();
  assert.deepEqual(promoted, waitingBefore.slice(0, 2).map(row => row.id).sort());
  await Promise.all(withdrawals.map(change => change.deliver()));
  const afterReplay = await verifyCapacity(fixture, 4);
  const statuses = rows => rows.map(row => [row.id, row.get("status")]).sort();
  assert.deepEqual(statuses(afterReplay), statuses(after));

  // An older aggregation snapshot must not overwrite the published newer count.
  await verifyMembers(fixture, afterReplay);
  assert.equal(await publishMemberCount(fixture.room, earlyCount), false);
  assert.equal((await fixture.room.get()).get("memberCount"), 15);

  const waitingWithdrawals = waiters(afterReplay).map(row => cancel(fixture, row));
  await Promise.all(waitingWithdrawals.map(change => change.save()));
  await Promise.all(waitingWithdrawals.map(change => change.deliver()));
  const [held] = (await roster(fixture)).filter(row => row.get("status") === "pending");
  const last = cancel(fixture, held);
  await last.save();
  await last.deliver();
  await last.deliver();
  await verifyCapacity(fixture, 3);
  assert.equal((await submit(fixture, 14)).status, "pending");
  assert.equal((await submit(fixture, 15)).status, "waitlisted");
  await fixture.event.update({ capacity: 5 });
  await scope.run({ fixture }, () => fillAvailableCapacity(fixture.eventId));
  const final = await verifyCapacity(fixture, 5);
  assert.equal(waiters(final).length, 0);
  const beforeRemoval = await verifyMembers(fixture, final);
  await fixture.room.collection("members").doc(fixture.studentIds[0]).delete();
  const afterRemoval = await fixture.room.collection("members").count().get();
  assert.equal(await publishMemberCount(fixture.room, afterRemoval), true);
  assert.equal(await publishMemberCount(fixture.room, beforeRemoval), false);
  assert.equal(afterRemoval.data().count, beforeRemoval.data().count - 1);
  assert.equal((await fixture.room.get()).get("memberCount"), afterRemoval.data().count);

  await fixture.room.delete();
  assert.equal(await publishMemberCount(fixture.room, afterRemoval), false);
  assert.equal((await fixture.room.get()).exists, false);
  console.log("SPLIT_LIFECYCLE " + JSON.stringify({
    scenario: "full", trial, promoted: promoted.length, replayStable: true,
    occupiedAfterEmptyQueueCancellation: 3, occupiedAfterCapacityIncrease: 5,
    materializedMemberCount: beforeRemoval.data().count,
    memberCountAfterRemovingOne: afterRemoval.data().count,
    rejectedStaleCount: true, roomRecreated: false,
  }));
}

try {
  await reproducePartialSplit();
  for (const trial of [1, 2, 3]) await verifyFullSplit(trial);
} finally {
  await db.terminate();
}
