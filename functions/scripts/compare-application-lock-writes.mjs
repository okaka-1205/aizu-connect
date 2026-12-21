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

// Only the emulator fixture uses these alternatives. The callable stays unchanged.
const modes = {
  baseline: { skipChatWrites: false, moveAllocation: false },
  chat: { skipChatWrites: true, moveAllocation: false },
  event: { skipChatWrites: false, moveAllocation: true },
  both: { skipChatWrites: true, moveAllocation: true },
};
const scope = new AsyncLocalStorage();
const runTransaction = db.runTransaction.bind(db);
db.runTransaction = (work, options) => {
  const request = scope.getStore();
  if (!request) return runTransaction(work, options);

  const { mode, fixture } = request;
  const { skipChatWrites, moveAllocation } = modes[mode];
  const { event, room, organizerMember, allocation } = fixture;
  return runTransaction(async tx => {
    request.attempts++;
    const { getAll, set, update } = tx;
    tx.getAll = async (...refs) => {
      assert.equal(refs.length, 4);
      assert.equal(refs[1].path, event.path);
      assert.equal(refs[3].path, room.path);
      const targets = skipChatWrites ? refs.slice(0, 3) : refs.slice();
      if (moveAllocation) targets.push(allocation);
      const snapshots = await getAll.call(tx, ...targets);
      const state = moveAllocation ? snapshots.pop().data() : null;
      if (state) {
        const eventSnapshot = snapshots[1];
        snapshots[1] = { exists: eventSnapshot.exists, data: () => ({
          ...eventSnapshot.data(), ...state,
        }) };
      }
      // The fixture pre-creates both the room and its organizer member.
      if (skipChatWrites) snapshots.push({ exists: true });
      return snapshots;
    };
    tx.set = (ref, ...args) => {
      if (skipChatWrites && [room.path, organizerMember.path].includes(ref.path)) {
        return tx;
      }
      return set.call(tx, ref, ...args);
    };
    tx.update = (ref, ...args) =>
      update.call(tx, moveAllocation && ref.path === event.path ? allocation : ref, ...args);
    try {
      return await work(tx);
    } finally {
      // The SDK can reuse the same transaction object when retrying.
      Object.assign(tx, { getAll, set, update });
    }
  }, options).catch(error => {
    request.transactionCode = error.code;
    throw error;
  });
};

const prefix = `lock-write-${Date.now()}`;

async function seed(label, students, capacity) {
  const eventId = `${prefix}-${label}`;
  const organizerId = `${eventId}-owner`;
  const event = db.doc(`events/${eventId}`);
  const allocation = event.collection("lockComparison").doc("allocation");
  const room = db.doc(`chatRooms/event_${eventId}`);
  const organizerMember = room.collection("members").doc(organizerId);
  const batch = db.batch();
  batch.set(db.doc(`users/${organizerId}`), { role: "organization", status: "active" });
  const studentIds = Array.from({ length: students }, (_, index) => `${eventId}-s${index}`);
  for (const id of studentIds) {
    batch.set(db.doc(`users/${id}`), { role: "student", status: "active" });
  }
  batch.set(event, {
    status: "published", title: "Lock comparison", createdBy: organizerId,
    organizationName: "Fixture organizer", capacity, applicantCount: 0,
    startAt: Timestamp.fromMillis(Date.now() + 86_400_000),
  });
  batch.set(allocation, { applicantCount: 0, popularityScore: 0, waitlistNextSequence: 1 });
  batch.set(room, { memberCount: 1, status: "active" });
  batch.set(organizerMember, { userId: organizerId, role: "organization" });
  await batch.commit();
  return { eventId, event, allocation, room, organizerMember, studentIds, capacity };
}

async function submit(mode, fixture, uid) {
  const request = { mode, fixture, attempts: 0 };
  const start = performance.now();
  let outcome;
  try {
    const result = await scope.run(request, () => submitApplication.run({
      auth: { uid, token: { email_verified: true } },
      data: { eventId: fixture.eventId, consentAccepted: true },
    }));
    outcome = result.status;
  } catch (error) {
    outcome = error.code ?? "unknown";
  }
  return {
    outcome,
    attempts: request.attempts,
    transactionCode: request.transactionCode,
    elapsedMs: Math.round(performance.now() - start),
  };
}

async function verify(mode, fixture, results) {
  const { skipChatWrites, moveAllocation } = modes[mode];
  const [event, allocation, room, members, applications] = await Promise.all([
    fixture.event.get(),
    fixture.allocation.get(),
    fixture.room.get(),
    fixture.room.collection("members").get(),
    db.collection("eventApplications").where("eventId", "==", fixture.eventId).get(),
  ]);
  const pending = results.filter(result => result.outcome === "pending").length;
  const waitlisted = results.filter(result => result.outcome === "waitlisted").length;
  const saved = pending + waitlisted;
  const statuses = applications.docs.map(doc => doc.data());
  assert.equal(applications.size, saved);
  assert.equal(statuses.filter(data => data.status === "pending" && data.capacityHeld).length, pending);
  assert.equal(pending, Math.min(fixture.capacity, saved));
  const sequences = statuses.filter(data => data.status === "waitlisted" && !data.capacityHeld)
    .map(data => data.waitlistSequence).sort((a, b) => a - b);
  assert.deepEqual(sequences, Array.from({ length: waitlisted }, (_, index) => index + 1));
  assert.equal((moveAllocation ? allocation : event).get("applicantCount"), pending);
  assert.equal(room.get("memberCount"), skipChatWrites ? 1 : saved + 1);
  assert.deepEqual(
    members.docs.filter(doc => doc.id !== fixture.organizerMember.id).map(doc => doc.id).sort(),
    statuses.map(data => data.studentId).sort(),
  );
  return { pending, waitlisted, failures: results.length - saved };
}

async function probe(mode, target, trial) {
  const fixture = await seed(`probe-${mode}-${target}-${trial}`, 1, 60);
  const locked = Promise.withResolvers();
  const release = Promise.withResolvers();
  const ref = fixture[target];
  const holder = runTransaction(async tx => {
    await tx.get(ref);
    locked.resolve();
    await release.promise;
    tx.set(ref, { lockProbe: true }, { merge: true });
  }, { maxAttempts: 1 });
  await Promise.race([locked.promise, holder]);
  let settled = false;
  const result = submit(mode, fixture, fixture.studentIds[0]).then(value => {
    settled = true;
    return value;
  });
  await delay(1_500);
  const settledWhileLocked = settled;
  release.resolve();
  await holder;
  const outcome = await result;
  const counts = await verify(mode, fixture, [outcome]);
  assert.equal(counts.pending, 1);
  console.log("LOCK_COMPARISON " + JSON.stringify({ mode, target, trial, settledWhileLocked, ...outcome }));
}

async function wave(mode, trial) {
  const fixture = await seed(`wave-${mode}-${trial}`, 90, 60);
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (next < fixture.studentIds.length) {
      const index = next++;
      results[index] = await submit(mode, fixture, fixture.studentIds[index]);
    }
  }));
  const counts = await verify(mode, fixture, results);
  const durations = results.map(result => result.elapsedMs).sort((a, b) => a - b);
  console.log("WAVE_COMPARISON " + JSON.stringify({
    mode, trial, ...counts,
    transactionAttempts: results.reduce((sum, result) => sum + result.attempts, 0),
    retried: results.filter(result => result.attempts > 1).length,
    aborted: results.filter(result => result.transactionCode === 10).length,
    p95Ms: durations[Math.ceil(durations.length * 0.95) - 1],
  }));
}

try {
  for (const trial of [1, 2]) {
    await probe("baseline", "room", trial);
    await probe("chat", "room", trial);
    await probe("baseline", "organizerMember", trial);
    await probe("chat", "organizerMember", trial);
    await probe("baseline", "event", trial);
    await probe("event", "event", trial);
    await probe("event", "allocation", trial);
  }
  // Reverse the order on the second pass to vary when each configuration runs.
  for (const mode of Object.keys(modes)) await wave(mode, 1);
  for (const mode of Object.keys(modes).reverse()) await wave(mode, 2);
} finally {
  await db.terminate();
}
