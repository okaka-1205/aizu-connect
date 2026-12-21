const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const { initializeApp } = require("firebase-admin/app");
const { FieldValue, getFirestore } = require("firebase-admin/firestore");
const { getFunctions } = require("firebase-admin/functions");
const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { onTaskDispatched } = require("firebase-functions/v2/tasks");
const { onRequest } = require("firebase-functions/v2/https");

const projectId = "demo-aizu-connect-chat-count";
const region = "us-central1";
const jobsCollection = "chatCountDispatchJobs";
const app = initializeApp({ projectId });
const db = getFirestore(app);

function assertEmulator() {
  assert.equal(process.env.GCLOUD_PROJECT, projectId);
  assert.equal(process.env.FUNCTIONS_EMULATOR, "true");
  assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? "", /^127\.0\.0\.1:\d+$/);
  assert.match(process.env.CLOUD_TASKS_EMULATOR_HOST ?? "", /^127\.0\.0\.1:\d+$/);
}

const enqueue = job => getFunctions(app)
  .taskQueue(`locations/${region}/functions/aggregateChatCount`).enqueue({ path: job.path });

exports.enqueueChatCount = onDocumentCreated({
  document: `chatCountDispatchFixtures/{run}/${jobsCollection}/{job}`,
  region,
  retry: true,
}, async event => {
  assertEmulator();
  const job = event.data.ref;
  const mode = event.data.get("mode");
  if (mode === "enqueue-failure") {
    await job.update({ enqueueFailureObserved: true });
    throw new Error("Injected enqueue failure before creating the task");
  }
  await enqueue(job);
  if (mode === "duplicate") await enqueue(job);
});

// Local HTTP entry point for exercising the recovery that a scheduler would invoke.
exports.sweepChatCounts = onRequest({ region }, async (request, response) => {
  assertEmulator();
  assert.equal(request.method, "POST");
  const outstanding = await db.collectionGroup(jobsCollection)
    .where("pending", "==", true).limit(20).get();
  await Promise.all(outstanding.docs.map(({ ref }) => enqueue(ref)));
  response.status(200).json({ enqueued: outstanding.size });
});

async function countMembers(job, room, mode) {
  const tally = await room.collection("members").count().get();
  if (mode === "delayed") {
    await job.update({ counted: tally.data().count });
    const deadline = Date.now() + 20_000;
    for (;;) {
      if ((await job.get()).get("release")) break;
      if (Date.now() > deadline) throw new Error("Timed out waiting for the newer tally");
      await delay(40);
    }
  }
  return tally;
}

async function publish(job, room, tally) {
  return db.runTransaction(async tx => {
    const [record, current] = await tx.getAll(job, room);
    if (record.get("pending") !== true) return false;
    const lastRead = current.get("memberCountReadTime");
    let outcome;
    if (!current.exists || !current.createTime.isEqual(record.get("generation"))) {
      outcome = "room-replaced";
    } else if (lastRead && lastRead.valueOf() >= tally.readTime.valueOf()) {
      outcome = "stale-count";
    } else {
      outcome = "applied";
      tx.update(room, { memberCount: tally.data().count, memberCountReadTime: tally.readTime });
    }
    tx.update(job, { pending: false, outcome, completions: FieldValue.increment(1) });
    return true;
  });
}

exports.aggregateChatCount = onTaskDispatched({
  region,
  retryConfig: { maxAttempts: 3, minBackoffSeconds: 1, maxBackoffSeconds: 2 },
  rateLimits: { maxConcurrentDispatches: 4, maxDispatchesPerSecond: 10 },
}, async request => {
  assertEmulator();
  const job = db.doc(request.data.path);
  const record = await job.get();
  if (!record.exists) return;
  const retryCount = request.retryCount ?? 0;
  await job.update({
    dispatches: FieldValue.increment(1),
    maxRetryCount: FieldValue.maximum(retryCount),
  });
  if (record.get("pending") !== true) return;
  const mode = record.get("mode");
  if (mode === "exhaust" && !record.get("recovered")) {
    await job.update({ failedAttempts: FieldValue.increment(1) });
    throw new Error("Injected outage that lasts beyond the task retry limit");
  }
  if (mode === "fail-before-commit" && retryCount === 0) {
    throw new Error("Injected worker failure before publishing");
  }
  const room = db.doc(record.get("roomPath"));
  const tally = await countMembers(job, room, mode);
  const committed = await publish(job, room, tally);
  if (committed && mode === "fail-after-commit" && retryCount === 0) {
    throw new Error("Injected failure after publishing and acknowledging the job");
  }
});
