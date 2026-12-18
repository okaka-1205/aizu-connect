import assert from "node:assert/strict";
import { initializeApp } from "firebase-admin/app";
import { Timestamp } from "firebase-admin/firestore";
import { PollReadCache } from "../../src/lib/pollReadCache.ts";

const project = "demo-aizu-connect-poll-reads";
if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "") ||
    process.env.GCLOUD_PROJECT !== project) {
  throw new Error("Run against the loopback Firestore Emulator with the demo poll-read project.");
}
initializeApp({ projectId: project });
const { db } = await import("../lib/lib/firebaseAdmin.js");
const { eventQuestionnaires } = await import("../lib/callables/eventQuestionnaires.js");

const owner = "poll-measure-organizer";
const student = "poll-measure-student";
const pending = "poll-measure-pending";
const canceled = "poll-measure-canceled";
const outsider = "poll-measure-outsider";
const events = Array.from({ length: 31 }, (_, index) => `read-measure-${index}`);
const start = Date.now();
const pollCount = 31;
let batch = db.batch();
let queued = 0;
async function seed(path, value) {
  batch.set(db.doc(path), value);
  if (++queued < 400) return;
  await batch.commit();
  batch = db.batch();
  queued = 0;
}

for (const [uid, role] of [
  [owner, "organization"], [student, "student"], [pending, "student"], [outsider, "student"],
]) {
  await seed(`users/${uid}`, { role, status: "active" });
}
for (const [index, eventId] of events.entries()) {
  await seed(`events/${eventId}`, { status: "published", createdBy: owner, title: eventId });
  for (const [uid, status] of [
    [student, index === 30 ? "pending" : "confirmed"],
    [pending, "pending"],
    [canceled, "cancelled"],
  ]) {
    await seed(`eventApplications/${eventId}_${uid}`, { eventId, studentId: uid, studentName: uid, status });
  }
  for (let i = 0; i < pollCount; i++) {
    const ref = `events/${eventId}/polls/poll-${i}`;
    await seed(ref, {
      title: `Poll ${i}`,
      audience: i % 2 ? "applicants" : "confirmed",
      deadline: Timestamp.fromMillis(start + 86_400_000 + i * 1_000),
    });
    if (i % 3 === 0) await seed(`${ref}/pollResponses/${student}`, { answers: [] });
    if (i % 5 === 0) await seed(`${ref}/pollResponses/${pending}`, { answers: [] });
    if (i % 7 === 0) await seed(`${ref}/pollResponses/${canceled}`, { answers: [] });
  }
}
await batch.commit();

let sample;
const runTransaction = db.runTransaction.bind(db);
db.runTransaction = (work, options) => runTransaction(async tx => {
  const counters = sample;
  const get = tx.get.bind(tx);
  const getAll = tx.getAll.bind(tx);
  tx.get = async ref => {
    const result = await get(ref);
    if (counters) {
      if (typeof result.size === "number") {
        counters.documents += result.size;
        counters.emptyQueries += Number(result.empty);
      } else {
        counters.documents++;
      }
    }
    return result;
  };
  tx.getAll = async (...args) => {
    const selected = await getAll(...args);
    if (counters) counters.documents += selected.length;
    return selected;
  };
  return work(tx);
}, options);

const call = (uid, data) => {
  if (sample) sample.calls++;
  return eventQuestionnaires.run({ auth: { uid, token: { email_verified: true } }, data });
};
assert.deepEqual(await call(outsider, { action: "pendingPolls", eventIds: [events[0]] }), []);
await assert.rejects(() => call(outsider, { action: "pollWorkloadPage", eventId: events[0] }),
  error => error.code === "permission-denied");
await assert.rejects(() => call(owner, { action: "pendingPolls", eventIds: [events[0]] }),
  error => error.code === "permission-denied");

async function studentReads(ids) {
  const byEvent = new Map(ids.map(id => [id, []]));
  await Promise.all(Array.from({ length: Math.ceil(ids.length / 30) }, async (_, index) => {
    const eventIds = ids.slice(index * 30, (index + 1) * 30);
    const items = await call(student, { action: "pendingPolls", eventIds });
    for (const item of items) byEvent.get(item.eventId).push(item);
  }));
  return byEvent;
}
async function organizerReads(ids) {
  return new Map(await Promise.all(ids.map(async eventId => {
    const polls = [];
    let after;
    do {
      const page = await call(owner, { action: "pollWorkloadPage", eventId, ...(after ? { after } : {}) });
      polls.push(...page.items.map(poll => ({ ...poll, eventId })));
      after = page.next ?? undefined;
    } while (after);
    return [eventId, polls];
  })));
}

function verifyStudent(items, eventIds) {
  const expected = eventIds.flatMap(id => Array.from({ length: pollCount }, (_, i) => i)
    .filter(i => i % 3 !== 0 && (id !== events.at(-1) || i % 2))
    .map(i => `${id}:poll-${i}`));
  assert.deepEqual(items.map(({ eventId, id }) => `${eventId}:${id}`).sort(), expected.sort());
}
function verifyOrganizer(items, eventIds) {
  assert.equal(items.length, eventIds.length * pollCount);
  for (const { eventId, id, total, answered } of items) {
    assert.ok(eventIds.includes(eventId));
    const i = Number(id.slice(5));
    const eligibleStudent = eventId !== events.at(-1) || i % 2 === 1;
    assert.equal(total, (eligibleStudent ? 1 : 0) + i % 2);
    assert.equal(answered,
      Number(eligibleStudent && i % 3 === 0) + Number(i % 2 === 1 && i % 5 === 0));
  }
}

for (const [role, load, verify, expansions] of [
  ["student", studentReads, verifyStudent, [30, 31]],
  ["organizer", organizerReads, verifyOrganizer, [10, 20, 30, 31]],
]) {
  const phases = [
    ["initial", expansions.slice(0, 1), 0],
    ["expand", expansions.slice(1), 5_000],
    ["revisit", [31], 15_000],
    ["one-minute", [31], 60_000],
    ["expired", [31], 95_000],
  ];
  for (const mode of ["baseline", "cached"]) {
    const cache = new PollReadCache(role);
    for (const [phase, counts, elapsed] of phases) {
      sample = { calls: 0, documents: 0, emptyQueries: 0 };
      const t0 = performance.now();
      const now = start + elapsed;
      for (const count of counts) {
        const ids = events.slice(0, count);
        const stale = mode === "cached" ? cache.stale(ids, now) : ids;
        if (stale.length) cache.record(stale, await load(stale), now);
        verify(cache.read(ids, now).items, ids);
      }
      console.log("POLL_READS " + JSON.stringify({
        role, mode, phase, ...sample, ms: Math.round(performance.now() - t0),
      }));
      if (mode === "cached" && (phase === "revisit" || phase === "one-minute")) {
        assert.equal(sample.documents, 0);
      }
    }
  }
}
sample = undefined;
await db.terminate();
