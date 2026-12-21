import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

const projectId = "demo-aizu-connect-chat-count";
assert.equal(process.env.GCLOUD_PROJECT, projectId);
assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? "", /^127\.0\.0\.1:\d+$/);
assert.match(process.env.FUNCTIONS_EMULATOR_HOST ?? "", /^127\.0\.0\.1:\d+$/);
const db = getFirestore(initializeApp({ projectId }));
const run = db.collection("chatCountDispatchFixtures").doc();

async function waitFor(ref, predicate) {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const data = (await ref.get()).data();
    if (predicate(data)) return data;
    await delay(50);
  }
  assert.fail(`Timed out for ${ref.path}: ${JSON.stringify((await ref.get()).data())}`);
}

async function seed(label) {
  const room = run.collection("rooms").doc(label);
  const batch = db.batch();
  batch.set(room, { memberCount: 1 });
  batch.set(room.collection("members").doc("organizer"), { role: "organization" });
  await batch.commit();
  return room;
}

async function change(room, id, { mode = "normal", add = true, memberId = id } = {}) {
  const job = run.collection("chatCountDispatchJobs").doc(id);
  const member = room.collection("members").doc(memberId);
  const generation = (await room.get()).createTime;
  const batch = db.batch();
  if (add) batch.create(member, { role: "student" });
  else batch.delete(member);
  batch.create(job, { roomPath: room.path, generation, pending: true, mode });
  await batch.commit();
  return job;
}

async function verifyCount(room, expected) {
  const [snapshot, tally] = await Promise.all([
    room.get(), room.collection("members").count().get(),
  ]);
  assert.equal(snapshot.get("memberCount"), expected);
  assert.equal(tally.data().count, expected);
}

async function verifyTask(mode, dispatches, retryCount) {
  const room = await seed(mode);
  const job = await change(room, mode, { mode });
  const result = await waitFor(job, data => data?.outcome && data.dispatches >= dispatches);
  assert.equal(result.outcome, "applied");
  assert.equal(result.dispatches, dispatches);
  assert.equal(result.maxRetryCount, retryCount);
  assert.equal(result.completions, 1);
  await verifyCount(room, 2);
  console.log("COUNT_FUNCTIONS " + JSON.stringify({ mode, dispatches, retryCount, memberCount: 2 }));
}

async function verifyOrder() {
  const room = await seed("order");
  const older = await change(room, "delayed", { mode: "delayed", memberId: "student" });
  assert.equal((await waitFor(older, data => data?.counted != null)).counted, 2);
  const newer = await change(room, "removed", { add: false, memberId: "student" });
  try {
    assert.equal((await waitFor(newer, data => data?.outcome)).outcome, "applied");
    await verifyCount(room, 1);
  } finally {
    await older.update({ release: true });
  }
  assert.equal((await waitFor(older, data => data?.outcome)).outcome, "stale-count");
  await verifyCount(room, 1);
  console.log("COUNT_FUNCTIONS " + JSON.stringify({ mode: "out-of-order", memberCount: 1 }));
}

async function verifySweep() {
  const neverEnqueued = await seed("failed-enqueue");
  const exhausted = await seed("exhausted");
  const exhaustedJob = await change(exhausted, "exhausted", { mode: "exhaust" });
  const interrupted = await waitFor(exhaustedJob, data => data?.failedAttempts === 3);
  const failedJob = await change(neverEnqueued, "failed-enqueue", { mode: "enqueue-failure" });
  const failed = await waitFor(failedJob, data => data?.enqueueFailureObserved);
  assert.equal(failed.pending, true);
  assert.equal(failed.dispatches, undefined);
  assert.equal(interrupted.pending, true);
  assert.equal(interrupted.maxRetryCount, 2);
  assert.equal((await neverEnqueued.get()).get("memberCount"), 1);
  assert.equal((await exhausted.get()).get("memberCount"), 1);
  await exhaustedJob.update({ recovered: true });

  // Invoke the local recovery HTTP handler; this does not run Cloud Scheduler.
  const url = `http://${process.env.FUNCTIONS_EMULATOR_HOST}/${projectId}/us-central1/sweepChatCounts`;
  const response = await fetch(url, { method: "POST" });
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  assert.deepEqual(result, { enqueued: 2 });
  for (const [job, room] of [[failedJob, neverEnqueued], [exhaustedJob, exhausted]]) {
    const completed = await waitFor(job, data => data?.outcome);
    assert.equal(completed.outcome, "applied");
    assert.equal(completed.completions, 1);
    await verifyCount(room, 2);
  }
  console.log("COUNT_FUNCTIONS " + JSON.stringify({
    mode: "sweep", recoveredAfterEnqueueFailure: true, recoveredAfterRetryLimit: true,
  }));
}

try {
  await verifyTask("normal", 1, 0);
  await verifyTask("fail-before-commit", 2, 1);
  await verifyTask("fail-after-commit", 2, 1);
  await verifyTask("duplicate", 2, 0);
  await verifyOrder();
  await verifySweep();
} finally {
  await db.terminate();
}
