import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore, Timestamp } from "firebase-admin/firestore";

const projectId = "demo-aizu-connect-event-peak";
assert.equal(process.env.GCLOUD_PROJECT, projectId);
assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? "", /^127\.0\.0\.1:\d+$/);
const app = initializeApp({ projectId });
const db = getFirestore(app);
const leaseMs = 2_000;
const retryMs = 80;
const now = () => Timestamp.now();
const after = ms => Timestamp.fromMillis(Date.now() + ms);
const run = db.collection("chatCountFixtures").doc();

async function seed(room) {
  const batch = db.batch();
  batch.create(room, { memberCount: 1, status: "active" });
  batch.create(room.collection("members").doc("organizer"), { role: "organization" });
  await batch.commit();
  return (await room.get()).createTime;
}

// The unique job and membership mutation commit together, without writing the room.
async function changeMember(jobs, room, generation, id, memberId, add) {
  const job = jobs.doc(id);
  const member = room.collection("members").doc(memberId);
  return db.runTransaction(async tx => {
    if ((await tx.get(job)).exists) return false;
    if (add) tx.create(member, { role: "student" });
    else tx.delete(member);
    tx.create(job, { roomPath: room.path, generation, attempts: 0, runAfter: now() });
    return true;
  });
}

async function claim(job) {
  return db.runTransaction(async tx => {
    const snapshot = await tx.get(job);
    const data = snapshot.data();
    if (!data?.runAfter || data.runAfter.valueOf() > now().valueOf()) return null;
    const attempts = data.attempts + 1;
    tx.update(job, { attempts, runAfter: after(leaseMs) });
    return { ...data, attempts };
  });
}

function ownsAttempt(snapshot, attempt) {
  return snapshot.get("runAfter") && snapshot.get("attempts") === attempt.attempts;
}

async function defer(job, attempt) {
  await db.runTransaction(async tx => {
    const snapshot = await tx.get(job);
    if (ownsAttempt(snapshot, attempt)) tx.update(job, { runAfter: after(retryMs) });
  });
}

async function publish(job, attempt, room, tally) {
  return db.runTransaction(async tx => {
    const [jobSnapshot, current] = await tx.getAll(job, room);
    if (!ownsAttempt(jobSnapshot, attempt)) return "lost-lease";
    const alreadyApplied = current.get("memberCountReadTime");
    let outcome = "applied";
    if (!current.exists || !current.createTime.isEqual(attempt.generation)) {
      outcome = "room-replaced";
    } else if (alreadyApplied && alreadyApplied.valueOf() >= tally.readTime.valueOf()) {
      outcome = "stale-count";
    } else {
      tx.update(room, { memberCount: tally.data().count, memberCountReadTime: tally.readTime });
    }
    // The result and acknowledgement cannot disagree after a lost response.
    tx.update(job, { outcome, runAfter: FieldValue.delete() });
    return outcome;
  });
}

class TransientFailure extends Error {}

function startWorker(jobs, hooks) {
  const stop = new AbortController();
  const running = (async () => {
    while (!stop.signal.aborted) {
      const due = await jobs.where("runAfter", "<=", now()).orderBy("runAfter").limit(4).get();
      for (const { ref: job } of due.docs) {
        if (stop.signal.aborted) break;
        const attempt = await claim(job);
        if (!attempt) continue;
        try {
          if (await hooks.afterClaim?.(job.id, attempt) === "exit") return;
          const room = db.doc(attempt.roomPath);
          const tally = await room.collection("members").count().get();
          await hooks.afterCount?.(job.id, tally);
          const outcome = await publish(job, attempt, room, tally);
          await hooks.afterPublish?.(job.id, attempt, outcome);
        } catch (error) {
          if (!(error instanceof TransientFailure)) throw error;
          await defer(job, attempt);
        }
      }
      await delay(30);
    }
  })();
  running.catch(() => {}); // The scenario awaits the worker in its cleanup.
  return { running, stop: () => stop.abort() };
}

async function completed(job) {
  const deadline = performance.now() + 25_000;
  while (performance.now() < deadline) {
    const snapshot = await job.get();
    if (snapshot.get("outcome")) return snapshot.data();
    await delay(30);
  }
  assert.fail(`Timed out waiting for worker to complete ${job.id}`);
}

async function verifyCount(room, expected) {
  const [current, tally] = await Promise.all([
    room.get(), room.collection("members").count().get(),
  ]);
  assert.equal(tally.data().count, expected);
  assert.equal(current.get("memberCount"), expected);
}

async function verifyRetryAndOrdering(trial) {
  const room = run.collection("rooms").doc("retry-" + trial);
  const jobs = run.collection("queues").doc(room.id).collection("jobs");
  const generation = await seed(room);
  const oldRead = Promise.withResolvers();
  const resumeOld = Promise.withResolvers();
  const lostResponseSettled = Promise.withResolvers();
  const worker = startWorker(jobs, {
    afterClaim(id, attempt) {
      if (id === "transient" && attempt.attempts === 1) throw new TransientFailure();
    },
    async afterCount(id, tally) {
      if (id !== "delayed-count") return;
      assert.equal(tally.data().count, 2);
      oldRead.resolve();
      await resumeOld.promise;
    },
    afterPublish(id) {
      if (id === "lost-response") {
        lostResponseSettled.resolve();
        throw new TransientFailure();
      }
    },
  });
  let second;
  try {
    await changeMember(jobs, room, generation, "delayed-count", "former", true);
    assert.equal(await Promise.race([
      oldRead.promise.then(() => "counted"),
      worker.running,
      delay(10_000, "timeout", { ref: false }),
    ]), "counted");
    second = startWorker(jobs, {});
    await changeMember(jobs, room, generation, "newer-count", "former", false);
    assert.equal((await completed(jobs.doc("newer-count"))).outcome, "applied");
    await verifyCount(room, 1);
    resumeOld.resolve();
    assert.equal((await completed(jobs.doc("delayed-count"))).outcome, "stale-count");
    await verifyCount(room, 1);

    // Use one worker to make the injected failure independent of which poll wins.
    second.stop();
    await second.running;
    await changeMember(jobs, room, generation, "transient", "student-a", true);
    const retry = await completed(jobs.doc("transient"));
    assert.equal(retry.attempts, 2);
    assert.equal(retry.outcome, "applied");
    await verifyCount(room, 2);

    await changeMember(jobs, room, generation, "lost-response", "student-b", true);
    await completed(jobs.doc("lost-response"));
    await lostResponseSettled.promise;
    // A duplicate delivery of the membership mutation sees the committed job.
    assert.equal(await changeMember(jobs, room, generation, "lost-response", "student-b", true), false);
    await verifyCount(room, 3);
    const committed = await completed(jobs.doc("lost-response"));
    assert.equal(committed.attempts, 1);
    assert.equal(committed.runAfter, undefined);
    console.log("CHAT_COUNT_RETRY " + JSON.stringify({
      trial, delayedCount: "ignored", transientAttempts: retry.attempts,
      lostResponseAttempts: committed.attempts, memberCount: 3,
    }));
  } finally {
    resumeOld.resolve();
    worker.stop();
    second?.stop();
    await Promise.all([worker.running, second?.running]);
  }
}

async function verifyCrashAndRoomReplacement() {
  const room = run.collection("rooms").doc("crash");
  const jobs = run.collection("queues").doc(room.id).collection("jobs");
  const generation = await seed(room);
  const crashing = startWorker(jobs, { afterClaim: () => "exit" });
  try {
    await changeMember(jobs, room, generation, "crash", "student", true);
    await crashing.running;
  } finally {
    crashing.stop();
  }
  const abandoned = await jobs.doc("crash").get();
  assert.equal(abandoned.get("attempts"), 1);
  assert.equal(abandoned.get("outcome"), undefined);
  assert.equal((await room.get()).get("memberCount"), 1);

  const worker = startWorker(jobs, {});
  try {
    assert.equal((await completed(jobs.doc("crash"))).attempts, 2);
    await verifyCount(room, 2);
  } finally {
    worker.stop();
    await worker.running;
  }

  // Keep jobs from two old rooms: one stays deleted, and one is replaced at the same path.
  const replacedRoom = run.collection("rooms").doc("replacement");
  const oldGeneration = await seed(replacedRoom);
  await changeMember(jobs, room, generation, "missing", "student", false);
  await changeMember(jobs, replacedRoom, oldGeneration, "replacement", "student", true);
  const cleanup = db.batch();
  cleanup.delete(room.collection("members").doc("organizer"));
  cleanup.delete(replacedRoom.collection("members").doc("organizer"));
  cleanup.delete(replacedRoom.collection("members").doc("student"));
  cleanup.delete(room);
  cleanup.delete(replacedRoom);
  await cleanup.commit();
  const replacement = await seed(replacedRoom);
  assert(!replacement.isEqual(oldGeneration));
  const newWorker = startWorker(jobs, {});
  try {
    assert.equal((await completed(jobs.doc("missing"))).outcome, "room-replaced");
    assert.equal((await room.get()).exists, false);
    assert.equal((await completed(jobs.doc("replacement"))).outcome, "room-replaced");
    await changeMember(jobs, replacedRoom, replacement, "valid-new-room", "student", true);
    assert.equal((await completed(jobs.doc("valid-new-room"))).outcome, "applied");
    await verifyCount(replacedRoom, 2);
  } finally {
    newWorker.stop();
    await newWorker.running;
  }
  console.log("CHAT_COUNT_RETRY " + JSON.stringify({
    crashAttempts: 2, missingRoomRecreated: false, oldGenerationIgnored: true,
  }));
}

try {
  for (const trial of [1, 2, 3]) await verifyRetryAndOrdering(trial);
  await verifyCrashAndRoomReplacement();
} finally {
  await db.terminate();
  await deleteApp(app);
}
