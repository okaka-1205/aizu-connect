import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";

const root = process.cwd();
const projectId = "demo-aizu-connect-review-fixes";
if (
  process.env.GCLOUD_PROJECT !== projectId ||
  process.env.FUNCTIONS_EMULATOR !== "true" ||
  !/^(localhost|127\.0\.0\.1):\d+$/.test(
    process.env.FIRESTORE_EMULATOR_HOST ?? "",
  )
) {
  throw new Error("Run only with the isolated local review-fixes emulator.");
}
const require = createRequire(`${root}/package.json`);
const requireFunctions = createRequire(`${root}/functions/package.json`);
const {
  initializeTestEnvironment,
  assertFails,
} = require("@firebase/rules-unit-testing");
const firebase = require("firebase/compat/app").default;
require("firebase/compat/firestore");
firebase.firestore.setLogLevel("silent");
const { db, adminAuth, adminStorage } = require(
  `${root}/functions/lib/lib/firebaseAdmin.js`,
);
const { adminManageResource } = require(
  `${root}/functions/lib/callables/adminManageResource.js`,
);
const { saveEventPlan, submitApplication, manageChatMessage } = require(
  `${root}/functions/lib/index.js`,
);
const { Timestamp } = requireFunctions("firebase-admin/firestore");
// These tests exercise Firestore workflows, not live Auth or Storage services.
adminAuth.deleteUser = async () => {};
adminStorage.bucket = () => ({ deleteFiles: async () => [] });
const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(":");
const env = await initializeTestEnvironment({
  projectId,
  firestore: {
    host,
    port: Number(port),
    rules: fs.readFileSync(`${root}/firestore.rules`, "utf8"),
  },
});
const originalTransaction = db.runTransaction.bind(db);
const originalDelete = db.recursiveDelete.bind(db);
const actor = (uid) => ({ uid, token: { email_verified: true } });
const version = (value) =>
  value ? { seconds: value.seconds, nanoseconds: value.nanoseconds } : null;
const request = (action, targetId, requestId, expectedUpdatedAt) => ({
  auth: actor("review-admin"),
  data: {
    action,
    targetId,
    requestId,
    reason: "Local regression verification",
    expectedUpdatedAt,
  },
});
let passed = 0;
const check = async (label, fn) => {
  await fn();
  passed++;
  console.log(`PASS ${label}`);
};
async function captureOperationLogs(run) {
  const entries = [];
  const streams = [process.stdout, process.stderr];
  const writes = streams.map(stream => stream.write);
  for (const [index, stream] of streams.entries()) {
    stream.write = function (chunk, ...args) {
      for (const line of String(chunk).split("\n")) {
        try {
          const value = JSON.parse(line);
          if (typeof value?.telemetry === "string") entries.push(value);
        } catch {
          // Other test output is not structured logging.
        }
      }
      return writes[index].call(this, chunk, ...args);
    };
  }
  try {
    await run();
    return entries;
  } finally {
    for (const [index, stream] of streams.entries()) stream.write = writes[index];
  }
}
const user = (uid, role = "student") =>
  db.doc(`users/${uid}`).set({
    uid,
    role,
    status: "active",
    displayName: uid,
    organizationName: uid,
  });
const event = (id, overrides = {}) =>
  db.doc(`events/${id}`).set({
    title: id,
    summary: "Reviewed content",
    feeType: "無料",
    status: "pending_review",
    createdBy: "review-organizer",
    organizationId: "review-organizer",
    organizationName: "review-organizer",
    capacity: 2,
    applicantCount: 0,
    startAt: Timestamp.fromMillis(Date.now() + 86400000),
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
    ...overrides,
  });
const plan = (title) => ({
  title,
  summary: "Changed content",
  category: "地域活動",
  location: "Local test",
  startAtMillis: Date.now() + 86400000,
  endAtMillis: Date.now() + 90000000,
  feeType: "無料",
  feeAmount: 0,
  eventFormat: "現地",
  meetingPoint: "Local meeting",
  accessInfo: "",
  bringItems: "Nothing",
  cancellationPolicy: "Local policy",
  weatherPolicy: "Local policy",
  accessibility: "Local policy",
  contactMethod: "Chat",
  capacity: 2,
  imageUrl: "https://example.invalid/test.png",
  templateKey: "交流会",
  beginnerLevel: "初参加歓迎",
  takeaways: ["Learning"],
  organizerDescription: "Local organizer",
  organizerExperience: "Local experience",
  applicationQuestions: [],
});

try {
  await user("review-admin", "admin");
  await user("review-organizer", "organization");
  await check("production smoke events limit applications and skip new-event broadcasts", async () => {
    const id = "dedicated-smoke-event";
    const student = "dedicated-smoke-student";
    const organizer = "dedicated-smoke-organizer";
    const regularStudent = "smoke-regression-regular-student";
    const settings = db.doc(`productionSmokeEvents/${id}`);
    const eventRef = db.doc(`events/${id}`);
    const { notifyEventPublished } = requireFunctions("./lib/triggers/notifications.js");
    await Promise.all([user(student), user(organizer, "organization"), user(regularStudent)]);
    await event(id, { createdBy: organizer, organizationId: organizer, smokeTestOnly: true });
    const before = await eventRef.get();
    await eventRef.update({ status: "published" });
    const after = await eventRef.get();
    const apply = (uid) => submitApplication.run({
      auth: actor(uid), data: { eventId: id, consentAccepted: true },
    });
    try {
      await notifyEventPublished.run({ params: { eventId: id }, data: { before, after } });
      assert.equal((await db.doc(`notifications/event_published_${id}`).get()).exists, true);
      assert.equal((await db.collection("notifications").where("targetId", "==", id)
        .where("type", "==", "new_event").get()).empty, true);
      await assert.rejects(apply(student), (error) => error.code === "permission-denied");
      await settings.set({ studentId: student, organizationId: organizer, expiresAt: Timestamp.now() });
      await assert.rejects(apply(student), (error) => error.code === "permission-denied");
      await settings.update({ expiresAt: Timestamp.fromMillis(Date.now() + 60_000) });
      await assert.rejects(apply(regularStudent), (error) => error.code === "permission-denied");
      assert.equal((await apply(student)).status, "pending");
    } finally {
      await settings.delete();
    }
  });

  await check(
    "rejects missing/stale review versions, including nanoseconds",
    async () => {
      await event("versioned");
      const before = (await db.doc("events/versioned").get()).data().updatedAt;
      await assert.rejects(
        adminManageResource.run(
          request("approve_event", "versioned", "missing_version_0001"),
        ),
        (e) => e.code === "invalid-argument",
      );
      await saveEventPlan.run({
        auth: actor("review-organizer"),
        data: {
          eventId: "versioned",
          mode: "update",
          expectedEdit: { status: "pending_review", revision: 0, proposal: false, updatedAt: version(before) },
          event: plan("New unreviewed content"),
        },
      });
      await assert.rejects(
        adminManageResource.run(
          request(
            "approve_event",
            "versioned",
            "stale_version_00001",
            version(before),
          ),
        ),
        (e) => e.code === "failed-precondition",
      );
      const current = (await db.doc("events/versioned").get()).data();
      const wrong = version(current.updatedAt);
      wrong.nanoseconds = (wrong.nanoseconds + 1) % 1000000000;
      await assert.rejects(
        adminManageResource.run(
          request("approve_event", "versioned", "wrong_nanos_0000001", wrong),
        ),
        (e) => e.code === "failed-precondition",
      );
      assert.equal(
        (await db.doc("events/versioned").get()).data().status,
        "pending_review",
      );
      await adminManageResource.run(
        request(
          "approve_event",
          "versioned",
          "fresh_version_00001",
          version(current.updatedAt),
        ),
      );
      assert.equal(
        (await db.doc("events/versioned").get()).data().status,
        "published",
      );
    },
  );

  await check(
    "concurrent creator edit cannot publish unseen content",
    async () => {
      await event("concurrent-review");
      const expected = version(
        (await db.doc("events/concurrent-review").get()).data().updatedAt,
      );
      let edit;
      let started = false;
      db.runTransaction = (fn, ...args) =>
        originalTransaction(
          async (transaction) => {
            const get = transaction.get.bind(transaction);
            transaction.get = async (ref, ...rest) => {
              const result = await get(ref, ...rest);
              if (ref.path === "events/concurrent-review" && !started) {
                started = true;
                edit = saveEventPlan.run({
                  auth: actor("review-organizer"),
                  data: {
                    eventId: "concurrent-review",
                    mode: "update",
                    expectedEdit: { status: "pending_review", revision: 0, proposal: false, updatedAt: expected },
                    event: plan("Concurrent new content"),
                  },
                });
              }
              return result;
            };
            return fn(transaction);
          },
          ...args,
        );
      let approved;
      try {
        approved = await adminManageResource.run(
          request(
            "approve_event",
            "concurrent-review",
            "concurrent_review_01",
            expected,
          ),
        ).then(
          () => true,
          (error) => {
            assert.equal(error.code, "failed-precondition");
            return false;
          },
        );
        if (approved) {
          await assert.rejects(edit, (error) => error.code === "aborted");
        } else {
          await edit;
        }
      } finally {
        db.runTransaction = originalTransaction;
      }
      const after = (await db.doc("events/concurrent-review").get()).data();
      const revision = await db.doc("eventRevisions/concurrent-review").get();
      if (!approved) {
        assert.equal(after.title, "Concurrent new content");
        assert.equal(after.status, "pending_review");
        assert.equal(revision.exists, false);
        return;
      }
      assert.equal(after.title, "concurrent-review");
      assert.equal(after.status, "published");
      assert.equal(revision.exists, false);
      await assert.rejects(
        adminManageResource.run(
          request(
            "approve_event",
            "concurrent-review",
            "concurrent_stale_01",
            version(after.updatedAt),
          ),
        ),
        (error) => error.code === "failed-precondition",
      );
    },
  );

  await check(
    "audit failure rolls back publication; retry is atomic and idempotent",
    async () => {
      await event("audit-retry");
      const expected = version(
        (await db.doc("events/audit-retry").get()).data().updatedAt,
      );
      const req = request(
        "approve_event",
        "audit-retry",
        "atomic_audit_retry_01",
        expected,
      );
      let fail = true;
      db.runTransaction = (fn, ...args) =>
        originalTransaction(
          async (transaction) => {
            const set = transaction.set.bind(transaction);
            transaction.set = (ref, ...rest) => {
              if (ref.path.startsWith("auditLogs/") && fail) {
                fail = false;
                throw new Error("Injected audit failure");
              }
              return set(ref, ...rest);
            };
            return fn(transaction);
          },
          ...args,
        );
      try {
        await assert.rejects(
          adminManageResource.run(req),
          /Injected audit failure/,
        );
      } finally {
        db.runTransaction = originalTransaction;
      }
      assert.equal(
        (await db.doc("events/audit-retry").get()).data().status,
        "pending_review",
      );
      const result = await adminManageResource.run(req);
      const completed = (
        await db.doc(`adminOperations/${result.operationId}`).get()
      ).data().completedAt;
      assert.equal(
        (await db.doc(`auditLogs/${result.operationId}`).get()).exists,
        true,
      );
      assert.equal(
        (await db.doc("events/audit-retry").get()).data().status,
        "published",
      );
      await adminManageResource.run(req);
      assert.equal(
        (await db.doc(`adminOperations/${result.operationId}`).get())
          .data()
          .completedAt.isEqual(completed),
        true,
      );
    },
  );

  await check(
    "lost commit acknowledgment preserves a completed operation",
    async () => {
      await event("lost-ack");
      const expected = version(
        (await db.doc("events/lost-ack").get()).data().updatedAt,
      );
      let loseAck = true;
      db.runTransaction = async (fn, ...args) => {
        let completes = false;
        const result = await originalTransaction(
          async (transaction) => {
            const set = transaction.set.bind(transaction);
            transaction.set = (ref, data, ...rest) => {
              if (
                ref.path.startsWith("adminOperations/") &&
                data.status === "completed"
              )
                completes = true;
              return set(ref, data, ...rest);
            };
            return fn(transaction);
          },
          ...args,
        );
        if (completes && loseAck) {
          loseAck = false;
          throw new Error("Injected lost commit acknowledgment");
        }
        return result;
      };
      try {
        const result = await adminManageResource.run(
          request(
            "approve_event",
            "lost-ack",
            "lost_acknowledgment_01",
            expected,
          ),
        );
        assert.equal(result.status, "published");
        assert.equal(
          (await db.doc(`adminOperations/${result.operationId}`).get()).data()
            .status,
          "completed",
        );
      } finally {
        db.runTransaction = originalTransaction;
      }
    },
  );

  await check(
    "deletion retry recovers the audit after the account is gone",
    async () => {
      await user("deleted-before-audit");
      const req = request(
        "delete_user",
        "deleted-before-audit",
        "delete_final_audit_01",
      );
      let fail = true;
      db.runTransaction = (fn, ...args) =>
        originalTransaction(
          async (transaction) => {
            const set = transaction.set.bind(transaction);
            transaction.set = (ref, ...rest) => {
              if (ref.path.startsWith("auditLogs/") && fail) {
                fail = false;
                throw new Error("Injected final deletion audit failure");
              }
              return set(ref, ...rest);
            };
            return fn(transaction);
          },
          ...args,
        );
      try {
        await assert.rejects(
          adminManageResource.run(req),
          /Injected final deletion audit failure/,
        );
      } finally {
        db.runTransaction = originalTransaction;
      }
      assert.equal(
        (await db.doc("users/deleted-before-audit").get()).exists,
        false,
      );
      const result = await adminManageResource.run(req);
      assert.equal(
        (await db.doc(`auditLogs/${result.operationId}`).get()).data()
          .targetTitle,
        "deleted-before-audit",
      );
      assert.equal(
        (await db.doc(`adminOperations/${result.operationId}`).get()).data()
          .status,
        "completed",
      );
    },
  );

  await check(
    "deletion retry releases capacity only once and cannot overbook",
    async () => {
      const uid = "deleted-student",
        id = "delete-retry",
        applicationId = `${id}_${uid}`;
      await user(uid);
      await event(id, { status: "published", applicantCount: 2 });
      await db.doc(`eventApplications/${applicationId}`).set({
        eventId: id,
        studentId: uid,
        organizationId: "review-organizer",
        status: "pending",
      });
      await db
        .doc(`eventApplications/${id}_remaining`)
        .set({ eventId: id, studentId: "remaining", status: "pending" });
      let fail = true;
      db.recursiveDelete = async (ref, ...args) => {
        if (ref.path === `eventApplications/${applicationId}` && fail) {
          fail = false;
          throw new Error("Injected deletion failure");
        }
        return originalDelete(ref, ...args);
      };
      const req = request("delete_user", uid, "delete_capacity_retry_01");
      try {
        await assert.rejects(
          adminManageResource.run(req),
          /Injected deletion failure/,
        );
        assert.equal(
          (await db.doc(`events/${id}`).get()).data().applicantCount,
          1,
        );
        await adminManageResource.run(req);
      } finally {
        db.recursiveDelete = originalDelete;
      }
      assert.equal(
        (await db.doc(`events/${id}`).get()).data().applicantCount,
        1,
      );
      const statuses = [];
      for (const newUid of ["new-student-1", "new-student-2"]) {
        await user(newUid);
        statuses.push(
          (
            await submitApplication.run({
              auth: actor(newUid),
              data: { eventId: id, consentAccepted: true },
            })
          ).status,
        );
      }
      assert.deepEqual(statuses, ["pending", "waitlisted"]);
      assert.equal(
        (
          await db
            .collection("eventApplications")
            .where("eventId", "==", id)
            .where("status", "==", "pending")
            .get()
        ).size,
        2,
      );
    },
  );

  await check(
    "account deletion promotes a waiting participant exactly once",
    async () => {
      const uid = "deleted-with-waitlist",
        id = "deletion-waitlist";
      await user(uid);
      await event(id, { status: "published", capacity: 1, applicantCount: 1 });
      await db
        .doc(`eventApplications/${id}_${uid}`)
        .set({ eventId: id, studentId: uid, status: "confirmed" });
      await db.doc(`eventApplications/${id}_waiting`).set({
        eventId: id,
        studentId: "waiting",
        status: "waitlisted",
        waitlistSequence: 1,
        createdAt: Timestamp.now(),
      });
      await adminManageResource.run(
        request("delete_user", uid, "delete_waitlist_0001"),
      );
      assert.equal(
        (await db.doc(`eventApplications/${id}_waiting`).get()).data().status,
        "pending",
      );
      assert.equal(
        (await db.doc(`events/${id}`).get()).data().applicantCount,
        1,
      );
    },
  );

  const uid = "chat-student";
  await user(uid);
  const client = env
    .authenticatedContext(uid, { email_verified: true })
    .firestore();
  const message = (roomId, text) => ({
    roomId,
    senderId: uid,
    senderName: uid,
    type: "text",
    text,
    createdAt: Timestamp.now(),
  });
  await check(
    "read-only chat blocks edits, permits owner deletion, clears legacy preview",
    async () => {
      await db.doc("chatRooms/closed").set({
        roomType: "event",
        status: "read_only",
        participantIds: [uid],
        lastMessageText: "private text",
      });
      await db
        .doc("chatRooms/closed/messages/latest")
        .set(message("closed", "private text"));
      const req = {
        auth: actor(uid),
        data: {
          roomId: "closed",
          messageId: "latest",
          action: "edit",
          text: "Changed",
        },
      };
      await assert.rejects(
        manageChatMessage.run(req),
        (e) => e.code === "failed-precondition",
      );
      await manageChatMessage.run({
        ...req,
        data: { ...req.data, action: "delete" },
      });
      assert.equal(
        (await db.doc("chatRooms/closed").get()).data().lastMessageText,
        "このメッセージは削除されました。",
      );
    },
  );

  await check(
    "editing/deleting an older message preserves the newest preview",
    async () => {
      await db.doc("chatRooms/active").set({
        roomType: "event",
        status: "active",
        participantIds: [uid],
        lastMessageId: "new",
        lastMessageText: "Newest",
      });
      await db
        .doc("chatRooms/active/messages/old")
        .set(message("active", "Old"));
      await db
        .doc("chatRooms/active/messages/new")
        .set(message("active", "Newest"));
      for (const action of ["edit", "delete"])
        await manageChatMessage.run({
          auth: actor(uid),
          data: {
            roomId: "active",
            messageId: "old",
            action,
            text: "Edited old",
          },
        });
      assert.equal(
        (await db.doc("chatRooms/active").get()).data().lastMessageText,
        "Newest",
      );
      await manageChatMessage.run({
        auth: actor(uid),
        data: {
          roomId: "active",
          messageId: "new",
          action: "edit",
          text: "Edited latest",
        },
      });
      assert.equal(
        (await db.doc("chatRooms/active").get()).data().lastMessageText,
        "Edited latest",
      );
    },
  );

  await check(
    "joining an existing room preserves its conversation and creation time",
    async () => {
      await user("joining-student");
      await event("join-event", { status: "published" });
      const createdAt = Timestamp.fromMillis(1000);
      await db.doc("chatRooms/event_join-event").set({
        roomType: "event",
        status: "active",
        memberCount: 1,
        lastMessageId: "last",
        lastMessageText: "Existing conversation",
        lastMessageAt: createdAt,
        createdAt,
      });
      await submitApplication.run({
        auth: actor("joining-student"),
        data: { eventId: "join-event", consentAccepted: true },
      });
      const after = (await db.doc("chatRooms/event_join-event").get()).data();
      assert.equal(after.lastMessageText, "Existing conversation");
      assert.equal(after.lastMessageId, "last");
      assert.equal(after.createdAt.toMillis(), 1000);
      assert.equal(after.memberCount, 2);
    },
  );

  await check(
    "bounded room queries fit the Rules budget and deny a mixed unauthorized ID",
    async () => {
      const ids = Array.from({ length: 8 }, (_, i) => `member-room-${i}`);
      for (const id of ids) {
        await db
          .doc(`chatRooms/${id}`)
          .set({ roomType: "event", status: "active" });
        await db.doc(`chatRooms/${id}/members/${uid}`).set({ userId: uid });
      }
      const get = (values) =>
        client
          .collection("chatRooms")
          .where(firebase.firestore.FieldPath.documentId(), "in", values)
          .limit(8)
          .get();
      assert.equal((await get(ids)).size, 8);
      await db
        .doc("chatRooms/not-a-member")
        .set({ roomType: "event", status: "active" });
      await assertFails(get([...ids.slice(0, 7), "not-a-member"]));
    },
  );

  await check(
    "server-side upcoming filters support popularity and newest pagination",
    async () => {
      const now = firebase.firestore.Timestamp.now();
      for (const [id, start, popularity] of [
        ["expired-popular", -10000, 100],
        ["future-lower", 20000, 1],
        ["future-higher", 10000, 2],
      ]) {
        await event(id, {
          status: "published",
          startAt: Timestamp.fromMillis(now.toMillis() + start),
          applicantCount: popularity,
        });
      }
      for (const field of ["applicantCount", "createdAt"]) {
        const lower =
          field === "applicantCount"
            ? 0
            : firebase.firestore.Timestamp.fromMillis(0);
        const page = await client
          .collection("events")
          .where("status", "==", "published")
          .where(field, ">=", lower)
          .where("startAt", ">=", now)
          .orderBy(field, "desc")
          .orderBy("startAt", "asc")
          .limit(30)
          .get();
        assert.equal(
          page.docs.some((doc) => doc.id === "expired-popular"),
          false,
        );
        assert.ok(page.docs.some((doc) => doc.id === "future-higher"));
      }
    },
  );
  const api = requireFunctions("./lib/index.js");
  const invoke = (name, uid, data) => api[name].run({auth: actor(uid), data});
  const owner = "review-organizer";
  const student = "followup-student";
  const deputy = "followup-deputy";
  await user(student);
  await user(deputy);
  const read = async (path) => (await db.doc(path).get()).data();
  const write = (path, data) => db.doc(path).set(data);
  const review = async (action, id, nonce, path = "events") =>
    adminManageResource.run(request(action, id, nonce, version((await read(`${path}/${id}`)).updatedAt)));
  const editVersion = async (id) => {
    const live = await read(`events/${id}`);
    const draft = await read(`eventRevisions/${id}`);
    return {
      status: live.status, revision: live.revision ?? 0, proposal: !!draft,
      updatedAt: version((draft ?? live).updatedAt),
    };
  };
  const submitPlan = async (id, uid, patch, expectedEdit) =>
    invoke("saveEventPlan", uid, {
      eventId: id, mode: "update",
      event: {...plan("Updated event"), ...patch},
      expectedEdit: expectedEdit ?? await editVersion(id),
    });
  const application = (eventId, studentId, status) => ({
    eventId, studentId, status, organizationId: owner, studentName: studentId,
  });

  await check("#98 suspended event keeps its approved version and validates the replacement", async () => {
    const id = "followup-republication";
    await event(id, {status: "published", applicantCount: 2, capacity: 2, revision: 4});
    await submitPlan(id, owner, {location: "Preserved proposal"});
    await review("unpublish_event", id, "followup_pause_01");
    await review("restore_event", id, "followup_restore_01");
    assert.equal((await read("events/" + id)).revision, 4);
    assert.equal((await read("eventRevisions/" + id)).location, "Preserved proposal");
    assert.equal((await db.collection("eventChanges").where("eventId", "==", id).get()).size, 0);
    await review("unpublish_event", id, "followup_pause_02");
    await submitPlan(id, owner, {capacity: 1, location: "Updated venue"});
    assert.equal((await read("events/" + id)).status, "unpublished");
    await assert.rejects(review("approve_event", id, "followup_invalid_01", "eventRevisions"),
      (err) => err.code === "failed-precondition");
    await submitPlan(id, owner, {capacity: 2, location: "Updated venue"});
    const reviewResult = await review("approve_event", id, "followup_approve_01", "eventRevisions");
    assert.equal((await read("events/" + id)).revision, 5);
    const change = await read("eventChanges/" + reviewResult.operationId);
    assert.equal(change.important, true);
    assert.equal(change.revision, 5);
  });

  await check("#99 owner and deputy can read the proposal and cannot overwrite newer edits", async () => {
    const id = "followup-deputy-event";
    await event(id, {status: "published"});
    await write(`eventStaff/${id}/operators/${deputy}`, {ownerId: owner, role: "deputy", status: "active"});
    const before = await editVersion(id);
    const ownerClient = env.authenticatedContext(owner, {email_verified: true}).firestore();
    const deputyClient = env.authenticatedContext(deputy, {email_verified: true}).firestore();
    const proposalPath = "eventRevisions/" + id;
    assert.equal((await ownerClient.doc(proposalPath).get()).exists, false);
    await submitPlan(id, owner, {location: "Owner venue"}, before);
    await assert.rejects(submitPlan(id, deputy, {title: "Stale edit"}, before), (err) => err.code === "aborted");
    assert.equal((await deputyClient.doc(proposalPath).get()).data().location, "Owner venue");
    await assertFails(env.authenticatedContext(student, {email_verified: true}).firestore().doc(proposalPath).get());
    const shared = await editVersion(id);
    await submitPlan(id, deputy, {title: "Deputy edited", location: "Owner venue"}, shared);
    await assert.rejects(submitPlan(id, owner, {}, shared), (err) => err.code === "aborted");
    const priorApproval = await editVersion(id);
    assert.equal((await read("events/" + id)).title, id);
    await review("approve_event", id, "followup_approve_02", "eventRevisions");
    await assert.rejects(submitPlan(id, owner, {}, priorApproval), (err) => err.code === "aborted");
    assert.equal((await read("events/" + id)).location, "Owner venue");
  });

  await check("#100 withdrawal stops at the start, and a late cancellation never promotes", async () => {
    for (const [description, offset] of [["future", 86400000], ["started", 0], ["past", -86400000]]) {
      const id = "followup-" + description;
      const start = Date.now() + offset;
      await event(id, {status: "published", applicantCount: 1, capacity: 1, revision: 1,
        latestImportantChangeRevision: 1, startAt: Timestamp.fromMillis(start),
        endAt: Timestamp.fromMillis(start + 3600000)});
      const self = `eventApplications/${id}_${student}`;
      const waiting = `eventApplications/${id}_${deputy}`;
      await write(self, {...application(id, student, "confirmed"), latestChangeImportant: true, latestChangeRevision: 1});
      await write(waiting, {...application(id, deputy, "waitlisted"), waitlistSequence: 1});
      const decline = invoke("respondToEventChange", student, {eventId: id, revision: 1, choice: "decline"});
      if (offset > 0) {
        await decline;
        assert.equal((await read(waiting)).status, "pending");
        assert.equal((await read("events/" + id)).applicantCount, 1);
      } else {
        await assert.rejects(decline, (err) => err.code === "failed-precondition");
        await assert.rejects(invoke("respondToEventChange", student, {eventId:id,revision:1,choice:"continue"}),
          err => err.code === "failed-precondition");
        assert.equal((await read(self)).status, "confirmed");
        const {releaseApplicationCapacity} = requireFunctions("./lib/services/applicationCapacity.js");
        await db.runTransaction((tx) => releaseApplicationCapacity(tx, db.doc("events/" + id)));
        assert.equal((await read(waiting)).status, "waitlisted");
        assert.equal((await read("events/" + id)).applicantCount, 0);
      }
    }
  });

  const questionnaireEvent = "followup-questionnaires";
  await event(questionnaireEvent, {status: "published"});
  const questionnaire = (uid, action, fields = {}) =>
    invoke("eventQuestionnaires", uid, {eventId: questionnaireEvent, action, ...fields});

  await check("#102 deletion clears recruitment data and copied lists keep active students", async () => {
    const deleted = "followup-deleted";
    await user(deleted);
    await questionnaire(deleted, "preferences", {enabled: true});
    await questionnaire(student, "preferences", {enabled: true});
    await questionnaire(owner, "recruitmentSave", {targets: [deleted, student]});
    await questionnaire(deleted, "recruitmentDecline");
    await adminManageResource.run(request("delete_user", deleted, "followup_delete_01"));
    const settings = `events/${questionnaireEvent}/recruitment/settings`;
    assert.deepEqual((await read(settings)).targets, [student]);
    assert.equal(await read(settings + "/declined/" + deleted), undefined);
    await db.doc(settings).update({targets: [deleted, student]});
    const copied = await questionnaire(owner, "recruitmentSave", {previousEventId: questionnaireEvent});
    assert.deepEqual(copied.targets, [student]);
    assert.equal((await questionnaire(owner, "recruitmentList")).missing, 1);
    assert.equal((await questionnaire(owner, "recruitmentRemind", {preview: [student]})).sent, 1);
    assert.equal((await questionnaire(owner, "recruitmentList")).available, 0);
    await questionnaire(student, "preferences", {enabled: false});
    assert.equal((await questionnaire(owner, "recruitmentRemind", {preview: [student]})).sent, 0);
  });

  await check("#104 a communication manager can acknowledge only their own eligible notice", async () => {
    const id = questionnaireEvent;
    const staff = (uid) => `eventStaff/${id}/operators/${uid}`;
    await write(staff(student), {ownerId: owner, status: "active", role: "communication"});
    await write(staff(deputy), {ownerId: owner, status: "active", role: "communication"});
    await write(`eventApplications/${id}_${student}`, application(id, student, "confirmed"));
    const contact = (uid, action, fields = {}) =>
      invoke("eventContact", uid, {eventId: id, action, ...fields});
    const {audiences} = await contact(owner, "list");
    const {noticeId} = await contact(owner, "publish", {
      requestId: "followup_notice_01", text: "Meeting notice", audience: "confirmed",
      important: true, requiresAck: true, token: audiences.confirmed.token,
    });
    assert.equal((await contact(student, "list")).history[0].canConfirm, true);
    await assert.rejects(contact(deputy, "confirm", {noticeId, targetId: student}),
      (err) => err.code === "permission-denied");
    await contact(student, "confirm", {noticeId});
    assert.deepEqual((await contact(owner, "list")).history[0].pending, []);
    assert.equal((await contact(owner, "remind", {noticeId})).count, 0);
    await db.doc(staff(student)).update({status: "revoked"});
    assert.equal((await contact(student, "list")).history[0].confirmed, true);
  });

  await check("#326 #328 direct notices and bounded confirmation pages", async () => {
    const eventId = "review-notice-pages";
    await event(eventId,{status:"published"});
    const batch = db.batch();
    for(let n=0;n<53;n++){
      const uid = "page-student-"+n;
      batch.set(db.doc("eventApplications/"+eventId+"_"+uid),
        {...application(eventId,uid,"confirmed"),studentName:uid});
    }
    for(let n=0;n<13;n++){
      batch.set(db.doc("events/"+eventId+"/contactNotices/item-"+n),{
        text:"notice-"+n,audience:"confirmed",requiresAck:true,important:false,
        createdAt:Timestamp.fromMillis(1700000000000),
      });
    }
    await batch.commit();
    const list = args => invoke("eventContact",owner,{eventId,action:"list",...args});
    const first = await list({});
    assert.equal(first.history.length,10);
    const next = await list({afterNotice:first.nextNotice});
    assert.equal(new Set([...first.history,...next.history].map(row=>row.id)).size,13);
    const noticeId = next.history[0].id;
    const direct = await list({noticeId});
    assert.deepEqual(direct.history.map(n=>n.id),[noticeId]);
    const row = direct.history[0];
    assert.equal(row.checked,50);
    const last = (await list({noticeId,afterPerson:row.nextPerson})).history[0];
    assert.equal(last.nextPerson,null);
    assert.equal(new Set([...row.pending,...last.pending]).size,53);
  });

  const poll = {
    pollId: "followup-poll", title: "Original", deadline: Date.now() + 86400000,
    audience: "applicants", questions: [{label: "Original question", kind: "text"}],
  };
  await check("#140 and #142 reject empty or changed poll recipients", async () => {
    const eventId = "ux-review-poll-audience";
    const call = (action, args = {}) => invoke("eventQuestionnaires", owner, {eventId, action, ...args});
    const studentPath = `eventApplications/${eventId}_${student}`;
    const deputyPath = `eventApplications/${eventId}_${deputy}`;
    const candidate = {...poll, pollId: "audience-check", audience: "confirmed"};
    await event(eventId, {status: "published"});
    const empty = (await call("pollPreview")).confirmed;
    assert.equal(empty.count, 0);
    await assert.rejects(call("pollCreate", {...candidate, audienceRevision: empty.revision}),
      (err) => err.code === "failed-precondition");

    await write(studentPath, application(eventId, student, "confirmed"));
    const first = (await call("pollPreview")).confirmed;
    await write(studentPath, application(eventId, student, "pending"));
    await write(deputyPath, application(eventId, deputy, "confirmed"));
    const replacement = (await call("pollPreview")).confirmed;
    assert.equal(first.count, 1);
    assert.equal(replacement.count, 1);
    await assert.rejects(call("pollCreate", {...candidate, audienceRevision: first.revision}),
      (err) => err.code === "aborted");
    assert.equal((await db.doc(`events/${eventId}/polls/${candidate.pollId}`).get()).exists, false);
  });

  await check("#146 recruitment follows are scoped to the organizer and revocable", async () => {
    const follower = "review-recruitment-follower";
    await user(follower);
    const eventId = "ux-review-recruitment-follow";
    await event(eventId, {status: "published", startAt: Timestamp.fromMillis(Date.now() + 86400000)});
    const call = (uid, action, args = {}) => invoke("eventQuestionnaires", uid, {eventId, action, ...args});
    await call(follower, "preferences", {enabled: false});
    await call(follower, "recruitmentFollow", {enabled: true});
    await call(follower, "recruitmentFollow", {enabled: true});
    assert.deepEqual((await call(owner, "recruitmentFollowers")).targets, [follower]);
    await assert.rejects(call(student, "recruitmentFollowers"), {code: "permission-denied"});
    await call(owner, "recruitmentSave", {targets: [follower]});
    assert.equal((await call(follower, "recruitmentStatus")).eligible, true);
    await call(follower, "recruitmentFollow", {enabled: false});
    assert.equal((await call(follower, "recruitmentStatus")).eligible, false);
    assert.deepEqual((await call(owner, "recruitmentFollowers")).targets, []);
  });

  await check("#147 and #151 pending polls and automatic reminders skip answered users", async () => {
    const eventId = "ux-review-reminder";
    const pollId = "scheduled";
    const now = Date.now();
    const scheduledAt = now + 120000;
    await event(eventId, {status: "published"});
    for (const uid of [student, deputy]) {
      await write(`eventApplications/${eventId}_${uid}`, application(eventId, uid, "confirmed"));
    }
    const call = (uid, action, fields = {}) => invoke("eventQuestionnaires", uid, {eventId, pollId, action, ...fields});
    const preview = await call(owner, "pollPreview");
    await call(owner, "pollCreate", {
      ...poll, pollId, deadline: now + 86400000, audienceRevision: preview.applicants.revision,
    });
    const pending = (uid) => call(uid, "pendingPolls", {eventIds:[eventId]});
    assert.deepEqual((await pending(deputy)).map(p => p.id), [pollId]);
    await call(student, "pollRespond", {answers: ["answered"]});
    assert.deepEqual(await pending(student), []);
    await call(owner, "pollSetReminder", {at: scheduledAt});
    const {runPollReminders} = requireFunctions("./lib/callables/eventQuestionnaires.js");
    await runPollReminders(Timestamp.fromMillis(scheduledAt - 1));
    const results = () => db.collection("notifications").where("targetId", "==", eventId).get();
    assert.equal((await results()).size, 2);
    // #321 Freeze publication precisely between the queue claim and dispatch.
    const run = db.runTransaction;
    let paused = false;
    try {
      db.runTransaction = async function(...args) {
        const result = await run.apply(this,args);
        if (result?.eventId === eventId && result?.recipients && !paused) {
          paused = true;
          await db.doc("events/"+eventId).update({status:"draft"});
        }
        return result;
      };
      await runPollReminders(Timestamp.fromMillis(scheduledAt));
    } finally {
      db.runTransaction = run;
      await db.doc("events/"+eventId).update({status:"published"});
    }
    assert.ok(paused);
    assert.ok((await call(owner,"pollGet")).reminderAt);
    assert.equal((await results()).size,2);
    await runPollReminders(Timestamp.fromMillis(scheduledAt+900000));
    await runPollReminders(Timestamp.fromMillis(scheduledAt+900000));
    const deliveries = await db.collection("events/"+eventId+"/deliveryHistory").get();
    const auto = deliveries.docs.find(row=>row.get("kind")==="pollReminder");
    assert.equal(auto.get("planned"),1); // #323 exclude answered students.
    assert.equal(auto.get("sent"),1);
    const reminders = (await results()).docs.filter(doc => doc.id.startsWith("poll_reminder_"));
    assert.deepEqual(reminders.map(doc => doc.get("recipientId")), [deputy]);
    assert.ok((await call(owner, "pollGet")).reminderSentAt);
  });

  await check("#217 Web Push uses current poll eligibility and preserves opt-in preferences", async () => {
    const eventId = "review-poll-web-push";
    const pollId = "poll";
    const path = `events/${eventId}/polls/${pollId}`;
    const applicant = `eventApplications/${eventId}_${student}`;
    const response = `${path}/pollResponses/${student}`;
    await event(eventId, {status:"published"});
    await write(path, {audience:"confirmed", deadline:Timestamp.fromMillis(Date.now() + 86_400_000)});
    await write(applicant, application(eventId, student, "confirmed"));
    const {pollPushDeadline} = requireFunctions("./lib/callables/eventQuestionnaires.js");
    const deadline = () => db.runTransaction(tx => pollPushDeadline(tx, eventId, pollId, student));
    const eligible = async () => (await deadline()) > 0;
    assert.equal(await deadline(), (await db.doc(path).get()).get("deadline").toMillis());
    assert.equal(await eligible(), true);
    await write(response, {answers:[]});
    assert.equal(await eligible(), false);
    await db.doc(response).delete();
    await db.doc(applicant).update({status:"cancelled"});
    assert.equal(await eligible(), false);
    await db.doc(applicant).update({status:"confirmed"});
    await db.doc(path).update({deadline:Timestamp.fromMillis(Date.now() - 1)});
    assert.equal(await eligible(), false);
    await db.doc(path).update({deadline:Timestamp.fromMillis(Date.now() + 86_400_000)});
    await db.doc(`events/${eventId}`).update({status:"unpublished"});
    assert.equal(await eligible(), false);

    const uid = "review-poll-push-opt-in";
    await user(uid);
    const {randomUUID} = require("node:crypto");
    const deviceId = randomUUID();
    const legacy = {confirmed:true, cancelled:true, important:true};
    const off = {...legacy,pollInitial:false,pollReminder:false};
    const on = {...off,pollInitial:true,pollReminder:true};
    const push = (action, args={}) => invoke("configureWebPush", uid, {deviceId, action, ...args});
    await push("register", {token:randomUUID(),preferences:legacy});
    await push("savePreferences", {base:off,preferences:on});
    await push("savePreferences", {base:legacy,preferences:{...legacy,important:false}});
    assert.deepEqual((await push("read")).preferences, {...on,important:false});
    await push("savePreferences", {base:{...on,important:false},preferences:{...on,important:false,pollReminder:false}});
    assert.equal((await push("read")).preferences.pollReminder, false);
    await db.doc(`events/${eventId}`).update({status:"published"});
    await db.doc(path).update({deadline:Timestamp.fromMillis(Date.now() + 86_400_000)});
    await write(`eventApplications/${eventId}_${uid}`, application(eventId, uid, "confirmed"));
    const notice = async (id, pollDelivery) => {
      const ref = db.doc("notifications/" + id);
      await ref.set({type:"event_poll",targetType:"event_poll",targetId:eventId,
        noticeId:pollId,recipientId:uid,pollDelivery,isRead:false});
      return ref.get();
    };
    const {deliverWebPush} = requireFunctions("./lib/callables/pushNotifications.js");
    const messages = [];
    const send = async message => { messages.push(message); };
    const initial = await notice("poll-push-initial", "initial");
    const reminder = await notice("poll-push-reminder", "reminder");
    await Promise.all([deliverWebPush(initial, send), deliverWebPush(initial, send)]);
    await deliverWebPush(reminder, send);
    assert.equal(messages.length, 1);
    assert.equal(new URL(messages[0].data.url).searchParams.get("push"), initial.id);
    assert.equal(messages[0].data.title, "イベントの追加アンケートが届きました");
    assert.deepEqual(Object.keys(messages[0].data).sort(), ["tag", "title", "url"]);
    await push("savePreferences", {base:{...on,important:false,pollReminder:false},preferences:{...on,important:false}});
    let attempts = 0;
    assert.equal(messages[0].webpush.headers.TTL, "3600");
    await db.doc(path).update({deadline:Timestamp.fromMillis(Date.now() + 120000)});
    const interrupted = async message => {
      const seconds = Number(message.webpush.headers.TTL);
      assert.ok(seconds > 0 && seconds <= 120);
      attempts++;
      throw new Error("FCM timeout");
    };
    await deliverWebPush(reminder, interrupted);
    await deliverWebPush(reminder, interrupted);
    assert.equal(attempts, 1);
    assert.equal((await reminder.ref.get()).get("isRead"), false);
    await push("remove");
    assert.equal((await push("read")).available, false);
    assert.equal((await push("read")).registered, false);
  });

  await check("#105 questionnaire retries compare all published content", async () => {
    await questionnaire(owner, "pollCreate", {
      ...poll, audienceRevision: (await questionnaire(owner, "pollPreview")).applicants.revision,
    });
    await questionnaire(owner, "pollCreate", poll);
    for (const patch of [
      {title: "New title"}, {audience: "confirmed"}, {deadline: poll.deadline + 1000},
      {questions: [{label: "New question", kind: "text"}]},
    ]) {
      await assert.rejects(questionnaire(owner, "pollCreate", {...poll, ...patch}),
        (err) => err.code === "already-exists");
    }
    assert.equal((await questionnaire(owner, "pollGet", poll)).title, poll.title);
    assert.equal((await db.collection("notifications").where("targetId", "==", questionnaireEvent).where("targetType", "==", "event_poll").get()).size, 1);
  });

  await check("#106 targeted poll opens directly and after a page with no eligible polls", async () => {
    await db.doc(`eventApplications/${questionnaireEvent}_${student}`).update({status: "pending"});
    const polls = db.collection(`events/${questionnaireEvent}/polls`);
    const original = (await polls.doc(poll.pollId).get()).data();
    const batch = db.batch();
    for (let i = 0; i < 50; i++) {
      batch.create(polls.doc(), {...original, audience: "confirmed",
        createdAt: Timestamp.fromMillis(original.createdAt.toMillis() + i + 1)});
    }
    await batch.commit();
    const first = await questionnaire(student, "pollPage");
    assert.equal(first.polls.length, 0);
    assert.ok(first.next);
    const second = await questionnaire(student, "pollPage", {after: first.next});
    assert.deepEqual(second.polls.map((item) => item.id), [poll.pollId]);
    assert.equal(second.next, null);
    assert.equal((await questionnaire(student, "pollGet", poll)).title, poll.title);
    await polls.doc(poll.pollId).update({deadline: Timestamp.fromMillis(Date.now() - 1000)});
    assert.equal((await questionnaire(student, "pollAnswer", poll)).open, false);
    await db.doc(`eventApplications/${questionnaireEvent}_${student}`).update({status: "cancelled"});
    await assert.rejects(questionnaire(student, "pollGet", poll),
      (err) => err.code === "permission-denied");
  });

  await check("#107 adding and removing devices preserves saved preferences", async () => {
    const {randomUUID} = require("node:crypto");
    const push = (action, data = {}) => invoke("configureWebPush", student, {action, ...data});
    const a = randomUUID();
    const b = randomUUID();
    const preferences = {confirmed: true, cancelled: true, important: false};
    await push("register", {deviceId: a, token: randomUUID(), preferences});
    assert.deepEqual((await push("read")).preferences, preferences);
    await push("register", {deviceId: b, token: randomUUID(), preferences: {...preferences, important: true}});
    assert.deepEqual((await push("read", {deviceId: a})).preferences, preferences);
    await push("savePreferences", {deviceId: b, base: preferences, preferences: {...preferences, cancelled: false}});
    await push("remove", {deviceId: b});
    assert.equal((await push("read", {deviceId: b})).registered, false);
    assert.deepEqual((await push("read", {deviceId: a})).preferences, {...preferences, cancelled: false});
  });
  const contact = (uid, eventId, action, data = {}) =>
    invoke("eventContact", uid, { eventId, action, ...data });
  const apply = (eventId, uid, opts = {}) =>
    invoke("submitApplication", uid, {
      eventId,
      consentAccepted: true,
      answers: [],
      ...opts,
    });
  const live = (id) => event(id, { status: "published" });
  await check("#113 allow edits during sign-up", async () => {
    const id = "conflict-field";
    await live(id);
    const before = await editVersion(id);
    await apply(id, student);
    await submitPlan(id, owner, {}, before);
  });
  await check("#111 recover changes on restoration", async () => {
    const id = "suspended-change";
    await live(id);
    await apply(id, student);
    await submitPlan(id, owner, { location: "New location" });
    const { operationId } = await review(
      "approve_event",
      id,
      "probe_review_001",
      "eventRevisions",
    );
    await review("unpublish_event", id, "probe_pause_test_001");
    await api.syncApprovedEventChange.run({
      params: { changeId: operationId },
      data: await db.doc("eventChanges/" + operationId).get(),
    });
    const before = await db.doc("events/" + id).get();
    await review("restore_event", id, "probe_restore_001");
    const after = await db.doc("events/" + id).get();
    for (let i = 0; i < 2; i++)
      await api.notifyEventPublished.run({
        params: { eventId: id },
        data: { before, after },
      });
    assert.equal((await read("events/" + id)).revision, 1);
    assert.equal(
      (await read("eventApplications/" + id + "_" + student)).eventRevision,
      1,
    );
    assert.ok(
      await read("notifications/event_change_" + operationId + "_" + student),
    );
  });
  await check("#110 stale approval cannot override moderation", async () => {
    const id = "moderated-change";
    await live(id);
    await submitPlan(id, owner, {});
    const prior = version((await read("eventRevisions/" + id)).updatedAt);
    await review("unpublish_event", id, "probe_pause_test_002");
    await assert.rejects(
      adminManageResource.run(
        request("approve_event", id, "probe_approve_002", prior),
      ),
      (e) => e.code === "failed-precondition",
    );
    assert.equal((await read("events/" + id)).status, "unpublished");
  });
  await check(
    "#116 #117 clean notifications and migrate legacy declines",
    async () => {
      const id = "inquiry-deletion";
      await live(id);
      const sender = "deleted-sender";
      await user(sender);
      await contact(sender, id, "inquirySend", {
        text: "Question",
        requestId: "inquiry_message_001",
      });
      const old = "events/" + id + "/recruitment/settings/declined/" + sender;
      await write(old, { at: Timestamp.now() });
      await adminManageResource.run(
        request("delete_user", sender, "probe_delete_001"),
      );
      assert.equal(
        (
          await db
            .collection("notifications")
            .where("inquiryThreadId", "==", sender)
            .where("isRead", "==", false)
            .get()
        ).size,
        0,
      );
      await assert.rejects(
        contact(owner, id, "inquiryHistory", { targetId: sender }),
        (e) => e.code === "not-found",
      );
      const { execFileSync } = require("node:child_process");
      const script = "functions/scripts/migrate-event-review.mjs";
      const migrate = (...args) =>
        execFileSync(process.execPath, [script, projectId, ...args]);
      const kept = old.replace(sender, student);
      await write(kept, { at: Timestamp.now() });
      migrate();
      assert.ok(await read(old));
      migrate("--apply");
      migrate("--apply");
      assert.equal(await read(old), undefined);
      assert.equal((await read(kept)).studentId, student);
    },
  );
  await check("#122 communication manager can ask personally", async () => {
    const id = "manager-inquiry";
    await live(id);
    await apply(id, student);
    await write("eventStaff/" + id + "/operators/" + student, {
      ownerId: owner,
      status: "active",
      role: "communication",
    });
    await contact(student, id, "inquirySend", {
      personal: true,
      targetId: deputy,
      requestId: "probe_manager_001",
      text: "Question",
    });
    const page = await contact(student, id, "inquiryPage", {
      personal: true,
      targetId: deputy,
    });
    assert.equal(page.replies[0].fromOrganizer, false);
    assert.equal(page.title, id);
    const readThread = () => contact(owner,id,"inquiryPage",{targetId:student});
    const stale = await readThread();
    await contact(student,id,"inquirySend",{personal:true, text:"New", requestId:"probe_manager_002"});
    const resolve = revision => contact(owner,id,"resolve",{targetId:student,resolved:true,revision});
    await assert.rejects(resolve(stale.revision),{code:"aborted"});
    assert.equal((await readThread()).thread.resolved,false);
    await resolve((await readThread()).revision);
    assert.equal((await readThread()).thread.resolved,true);
  });
  await check("#128 merge stale preference edits", async () => {
    const { randomUUID } = require("node:crypto");
    const a = randomUUID(),
      b = randomUUID();
    const push = (action, deviceId, preferences) =>
      invoke("configureWebPush", student, {
        action,
        deviceId,
        token: randomUUID(),
        base: prefs,
        preferences,
      });
    const prefs = { confirmed: true, cancelled: true, important: true };
    await write("users/" + student + "/webPush/preferences", prefs);
    await push("register", a, prefs);
    await push("register", b, prefs);
    await push("savePreferences", a, { ...prefs, important: false });
    await push("savePreferences", b, { ...prefs, confirmed: false });
    assert.equal((await push("read", a)).preferences.important, false);
  });
  await check("#114 recheck preview after consent change", async () => {
    const id = "recipient-change";
    await live(id);
    const q = (uid, action, data = {}) =>
      invoke("eventQuestionnaires", uid, { eventId: id, action, ...data });
    for (const uid of [student, deputy])
      await q(uid, "preferences", { enabled: true });
    await q(owner, "recruitmentSave", { targets: [student, deputy] });
    await q(deputy, "preferences", { enabled: false });
    assert.equal((await q(owner, "recruitmentList")).missing, 1);
    await q(deputy, "preferences", { enabled: true });
    await assert.rejects(
      q(owner, "recruitmentRemind", { preview: [student] }),
      (e) => e.code === "aborted",
    );
    assert.equal(
      (await q(owner, "recruitmentRemind", { preview: [student, deputy] }))
        .sent,
      2,
    );
  });
  await check("#231 counts same-name event rounds and excludes other owners", async () => {
    const first = "counts-round-1";
    const second = "counts-round-2";
    const outsider = "counts-foreign";
    await event(first,{title:"Same event",status:"published"});
    await event(second,{title:"Same event",status:"cancelled"});
    await event(outsider,{title:"Same event",status:"published",createdBy:deputy});
    await write(`eventApplications/${first}_${student}`,application(first,student,"confirmed"));
    await write(`eventApplications/${first}_${deputy}`,application(first,deputy,"attended"));
    await write(`eventApplications/${second}_${student}`,application(second,student,"pending"));
    await write(`eventApplications/${second}_other`,{...application(second,"other","pending"),organizationId:deputy});
    const get = (uid,eventIds) => invoke("getOrganizerEventCounts",uid,{eventIds});
    assert.deepEqual(await get(owner,[first,second,outsider,first]),[
      {id:first,confirmed:2,pending:0},{id:second,confirmed:0,pending:1},
    ]);
    assert.deepEqual(await get(student,[first,second]),[]);
    await assert.rejects(get(owner,Array(11).fill(first)),{code:"invalid-argument"});
  });

  await check("#230 organizer tasks distinguish unread, unanswered and check-in", async () => {
    const id = "organizer-task-due";
    await event(id,{status:"published",startAt:Timestamp.fromMillis(Date.now()+600_000)});
    await write(`eventApplications/${id}_${student}`,application(id,student,"confirmed"));
    const tasks = (uid,after) => contact(uid,id,"organizationTasks",{after});
    const base = `events/${id}/contactInquiries/`;
    const batch = db.batch();
    for (let i=0;i<31;i++) {
      batch.set(db.doc(base+"answered-"+i),{
        awaitingOrganizer:false,resolved:false,updatedAt:Timestamp.now(),
      });
    }
    batch.set(db.doc(base+"legacy"),{
      name:"Previous inquiry",resolved:false,updatedAt:Timestamp.fromMillis(Date.now()-1000),
    });
    batch.set(db.doc(base+"legacy/messages/legacy-first"),{fromOrganizer:false,createdAt:Timestamp.now()});
    await batch.commit();
    const first = await tasks(owner);
    assert.deepEqual(first.waiting,[]);
    assert.ok(first.next);
    assert.equal(first.checkInPending,1);
    const older = await tasks(owner,first.next);
    assert.equal(older.checkInPending,null);
    assert.deepEqual(older.waiting.map(thread=>thread.id),["legacy"]);
    await assert.rejects(tasks(student),{code:"permission-denied"});

    await contact(student,id,"inquirySend",{requestId:"organizer_task_question",text:"Question"});
    const notifications = await db.collection("notifications").where("targetId","==",id).get();
    await notifications.docs[0].ref.update({isRead:true});
    assert.ok((await tasks(owner)).waiting.some(thread=>thread.id === student));
    await contact(owner,id,"inquirySend",{targetId:student,requestId:"organizer_task_reply",text:"Reply"});
    assert.ok(!(await tasks(owner)).waiting.some(thread=>thread.id === student));
    await db.doc(`eventApplications/${id}_${student}`).update({status:"attended"});
    assert.equal((await tasks(owner)).checkInPending,0);
  });

  await check("#228 history counts created notifications without exposing private content", async () => {
    const id = "delivery-history-event";
    await live(id);
    const helper = "delivery-history-contact";
    await user(helper);
    await write(`eventStaff/${id}/operators/${helper}`,{ownerId:owner,status:"active",role:"communication"});
    await write(`eventApplications/${id}_${student}`,application(id,student,"confirmed"));
    const history = (uid, after) => invoke("listEventDeliveryHistory",uid,{eventId:id,after});
    const {audiences} = await contact(owner,id,"list");
    const {noticeId} = await contact(owner,id,"publish",{
      requestId:"delivery_history_notice",text:"Private body",audience:"confirmed",
      important:true,requiresAck:true,token:audiences.confirmed.token,
    });
    const queued = (await history(owner)).items[0];
    assert.deepEqual([queued.kind,queued.sent,queued.confirmed,queued.state],["notice",0,0,"running"]);
    const {dispatchNotice} = requireFunctions("./lib/services/eventContacts.js");
    await Promise.all([
      dispatchNotice(id,noticeId,"initial_0"),
      dispatchNotice(id,noticeId,"initial_0"),
    ]);
    await contact(student,id,"confirm",{noticeId});
    const send = (action,data = {}) => invoke("eventQuestionnaires",owner,{eventId:id,action,...data});
    const pollId = "delivery-log-poll";
    const preview = await send("pollPreview");
    await send("pollCreate",{
      pollId,title:"Private questions",audience:"confirmed",
      audienceRevision:preview.confirmed.revision,deadline:Date.now()+86400000,
      questions:[{label:"Sensitive question",kind:"text"}],
    });
    await send("pollRemind",{pollId});
    const items = (await history(owner)).items;
    assert.deepEqual(items.map(item => item.kind).sort(),["notice","poll","pollReminder"]);
    for (const item of items) assert.deepEqual([item.sent,item.state],[1,"complete"]);
    assert.equal(items.find(item => item.kind === "notice").confirmed,1);
    assert.doesNotMatch(JSON.stringify(items),/Private body|Sensitive question/);
    assert.deepEqual((await history(helper)).items.map(item => item.kind),["notice"]);
    await assert.rejects(history(student),{code:"permission-denied"});
    await assert.rejects(history(helper,items.find(item => item.kind === "poll").id),
      {code:"invalid-argument"});
  });

  await check("#227 imports only currently consenting past attendees", async () => {
    const id = "past-attendees-destination";
    const source = "past-attendees-source";
    const second = "past-attendees-second";
    const foreign = "past-attendees-foreign";
    const endAt = Timestamp.fromMillis(Date.now() - 86_400_000);
    await live(id);
    await event(source,{status:"published",startAt:endAt});
    await event(second,{status:"published",startAt:endAt,endAt});
    await event(foreign,{status:"published",startAt:endAt,createdBy:deputy});
    await user(deputy);
    const roster = Array.from({length:105},(_, index) => "alum-" + String(index).padStart(3,"0"));
    const batch = db.batch();
    for (const uid of roster) {
      batch.set(db.doc("users/" + uid),{uid,status:"active",role:"student"});
      batch.set(db.doc(`users/${uid}/eventInvitationSettings/consent`),{enabled:uid !== roster[4]});
      batch.set(db.doc(`eventApplications/${source}_${uid}`),{
        ...application(source,uid,uid === roster[5] ? "confirmed" : "attended"),
        organizationId:owner,
      });
    }
    batch.set(db.doc(`eventApplications/${second}_${roster[0]}`),{
      ...application(second,roster[0],"attended"),organizationId:owner,
    });
    await batch.commit();
    const call = (uid, action, data={}) => invoke("eventQuestionnaires",uid,{eventId:id,action,...data});
    await call(roster[2],"recruitmentUnfollow",{ownerId:owner});
    const list = (sourceId, after) => call(owner,"recruitmentPastAttendees",{sourceId,after});
    const first = await list(source);
    assert.equal(first.sourceId,source);
    assert.equal(first.excluded,3);
    const middle = await list(source,first.next);
    const last = await list(source,middle.next);
    assert.equal(last.next,null);
    const candidates = [...first.candidates,...middle.candidates,...last.candidates].map(person => person.id);
    assert.deepEqual(candidates,roster.filter(uid => ![roster[2],roster[4],roster[5]].includes(uid)));
    assert.equal((await list(second)).candidates[0].id,roster[0]);
    await assert.rejects(list(foreign),{code:"permission-denied"});
    await assert.rejects(list(id),{code:"permission-denied"});
    await assert.rejects(call(roster[0],"recruitmentPastAttendees",{sourceId:source}),{code:"permission-denied"});
    await assert.rejects(call(owner,"recruitmentSave",{targets:candidates}),{code:"invalid-argument"});
    await call(roster[1],"recruitmentUnfollow",{ownerId:owner});
    await assert.rejects(call(owner,"recruitmentSave",{targets:[roster[0],roster[1]]}),{code:"failed-precondition"});
    await call(owner,"recruitmentSave",{targets:[roster[0],roster[3]]});
    await call(roster[3],"recruitmentUnfollow",{ownerId:owner});
    assert.equal((await call(owner,"recruitmentRemind",{preview:[roster[0],roster[3]]})).sent,1);
    const notifications = await db.collection("notifications").where("targetId","==",id).get();
    assert.deepEqual(notifications.docs.map(doc => doc.get("recipientId")),[roster[0]]);
  });

  await check("#226 organizer templates copy only question schemas", async () => {
    const call = (uid, kind, data) =>
      invoke("manageQuestionTemplates",uid,{kind,...data});
    const a = "review-template-owner";
    const b = "review-template-other";
    await user(a,"organization");
    await user(b,"organization");
    const app = "application";
    const question = {id:"q",label:"参加希望",type:"select",required:true,
      containsSensitiveInfo:true,options:["午前","午後"]};
    const first = await call(a,app,{action:"save",name:"申込",questions:[
      {...question,answer:"private",deadline:123},
    ],roster:["private"]});
    assert.deepEqual(first.questions,[question]);
    assert.deepEqual(await call(b,app,{action:"list"}),[]);
    await assert.rejects(call(b,app,{action:"delete",id:first.id}),{code:"not-found"});
    await assert.rejects(call(a,"poll",{action:"delete",id:first.id}),{code:"not-found"});
    await assert.rejects(call(a,app,{action:"save",name:"申込",questions:[question]}),
      {code:"already-exists"});
    const renamed = await call(a,app,{
      action:"save",name:"申込用",id:first.id,revision:first.revision,questions:[{...question,label:"希望時間"}],
    });
    assert.equal(renamed.questions[0].label,"希望時間");
    assert.equal(first.questions[0].label,"参加希望");
    const poll = {label:"候補",kind:"dates",options:["1日","2日"]};
    await call(a,"poll",{action:"save",name:"日程",questions:[poll]});
    assert.deepEqual((await call(a,"poll",{action:"list"}))[0].questions,[poll]);
    for (const action of ["save","delete"]) {
      await assert.rejects(call(a,app,{action,id:first.id,revision:first.revision,
        name:"古い内容",questions:[question]}),{code:"aborted"});
    }
    assert.equal((await call(a,app,{action:"list"}))[0].revision,renamed.revision);
    await call(a,app,{action:"delete",id:first.id,revision:renamed.revision});
    assert.deepEqual(await call(a,app,{action:"list"}),[]);
    assert.equal((await call(a,"poll",{action:"list"})).length,1);
  });

  await check("#223 transactional email checks verified address and delivery state", async () => {
    const id = "email-notification";
    const uid = "review-event-email-student";
    const appId = `${id}_${uid}`;
    await user(uid);
    await live(id);
    await write(`eventApplications/${appId}`, application(id, uid, "confirmed"));
    const oldLookup = adminAuth.getUser;
    const oldFrom = process.env.EVENT_EMAIL_FROM;
    let address = "verified@example.test";
    let verified = true;
    adminAuth.getUser = async () => ({email:address,emailVerified:verified});
    process.env.EVENT_EMAIL_FROM = "notify@example.test";
    try {
      const {deliverEventEmail} = requireFunctions("./lib/callables/emailNotifications.js");
      const context = "https://app.example.test";
      const configure = (data) => invoke("configureEventEmail",uid,data);
      const opts = async (confirmed, cancelled) =>
        configure({action:"save",address,confirmed,cancelled,
          revision:(await configure({action:"read"})).revision});
      const notice = async (tag, type="application_updated") => {
        const ref = db.doc("notifications/mail-test-" + tag);
        await ref.set({type,targetType:"application",targetId:appId,
          recipientId:uid,applicationStatus:"confirmed",isRead:false,body:"Private answer"});
        return ref.get();
      };
      const sent = [];
      const send = async (message) => { sent.push(message); return true; };
      const before = await notice("before-opt-in");
      await deliverEventEmail(before,context,send);
      verified = false;
      await assert.rejects(opts(true,true), {code:"failed-precondition"});
      verified = true;
      await opts(true,true);
      await deliverEventEmail(before,context,send);
      const stale = await configure({action:"read"});
      await opts(false,false);
      await assert.rejects(configure({...stale,action:"save",cancelled:false}),{code:"aborted"});
      await opts(true,false);
      const stopped = await notice("stopped-before-dispatch");
      const preferences = db.doc(`notificationPreferences/${uid}`);
      await preferences.set({applicationUpdates:false});
      await deliverEventEmail(stopped,context,send);
      assert.equal(sent.length,0);
      await preferences.delete();
      const first = await notice("first");
      await opts(true,true);
      delete process.env.EVENT_EMAIL_FROM;
      await opts(true,false);
      await assert.rejects(opts(true,true),{code:"failed-precondition"});
      process.env.EVENT_EMAIL_FROM = "notify@example.test";
      await Promise.all([deliverEventEmail(first,context,send),deliverEventEmail(first,context,send)]);
      assert.equal(sent.length,1);
      assert.equal(sent[0].to, address);
      assert.equal(sent[0].subject,"参加が確定しました");
      assert.doesNotMatch(sent[0].text,/Private answer/);
      assert.equal(new URL(sent[0].text.split("\n").at(-1)).searchParams.get("push"),first.id);
      await opts(false,false);
      await deliverEventEmail(await notice("opt-out"),context,send);
      await opts(true,true);
      const oldAddress = await notice("changed-address");
      address = "new-address@example.test";
      await deliverEventEmail(oldAddress,context,send);
      assert.equal((await configure({action:"read"})).confirmed,false);
      assert.equal(sent.length,1);
      await opts(true,true);
      await db.doc(`events/${id}`).update({status:"cancelled"});
      const cancelled = await notice("rejected", "event_cancelled");
      let attempts = 0;
      await deliverEventEmail(cancelled,context,async message => {
        attempts++;
        assert.equal(message.to,address);
        assert.equal(message.subject,"イベントが中止になりました");
        return false;
      });
      await deliverEventEmail(cancelled,context,send);
      assert.equal(attempts,1);
      assert.equal(sent.length,1);
      assert.equal((await cancelled.ref.get()).get("isRead"),false);
      const receipts = await db.collection("eventEmailReceipts").where("uid","==",uid).get();
      assert.deepEqual(receipts.docs.map(doc => doc.get("state")).sort(),["accepted","rejected"]);
      const transient = await notice("preflight","event_cancelled");
      const {adminAuth} = requireFunctions("./lib/lib/firebaseAdmin.js");
      const originalGetUser = adminAuth.getUser;
      let reads = 0, sends = 0;
      try {
        adminAuth.getUser = async function(...args) {
          if (++reads === 2) throw new Error("temporary preflight failure");
          return originalGetUser.apply(this,args);
        };
        const accept = async () => { sends++; return true; };
        await assert.rejects(deliverEventEmail(transient,context,accept), /preflight/);
        assert.equal(sends,0);
        await deliverEventEmail(transient,context,accept);
        await deliverEventEmail(transient,context,accept);
        assert.equal(sends,1);
      } finally {
        adminAuth.getUser = originalGetUser;
      }
      const limited = await notice("rate-limited","event_cancelled");
      let retries = 0;
      const throttle = async () => { retries++; return "rateLimited"; };
      for(let i=0;i<2;i++) await assert.rejects(deliverEventEmail(limited,context,throttle),/rate limited/);
      await deliverEventEmail(limited,context,throttle);
      await deliverEventEmail(limited,context,throttle);
      assert.equal(retries,3);
      const unknown = await notice("unknown","event_cancelled");
      await deliverEventEmail(unknown,context,async () => {throw new Error("timeout");});
      await deliverEventEmail(unknown,context,send);
      const revoked = await notice("revoked","event_cancelled");
      await assert.rejects(deliverEventEmail(revoked,context,throttle),/rate limited/);
      await opts(false,false);
      await deliverEventEmail(revoked,context,send);
      assert.equal(sent.length,1);
    } finally {
      adminAuth.getUser = oldLookup;
      if (oldFrom === undefined) delete process.env.EVENT_EMAIL_FROM;
      else process.env.EVENT_EMAIL_FROM = oldFrom;
    }
  });

  await check("#222 inquiry reply push respects account ownership, preferences and blocks", async () => {
    const id = "inquiry-reply-push";
    const uid = "review-inquiry-push-student";
    const otherUid = "review-inquiry-push-other";
    await user(uid);
    await user(otherUid);
    await live(id);
    await contact(uid, id, "inquirySend", {text:"Question",requestId:"inquiry_push_question"});
    const reply = async (requestId) => {
      await contact(owner, id, "inquirySend", {targetId:uid,text:"Private reply",requestId});
      const rows = await db.collection("notifications").where("targetId","==",id).get();
      const {createHash} = require("node:crypto");
      const messageId = createHash("sha256").update(JSON.stringify([owner, requestId])).digest("hex").slice(0,48);
      return rows.docs.find(row => row.get("inquiryMessageId") === messageId);
    };
    const {randomUUID} = require("node:crypto");
    const deviceId = randomUUID();
    const token = randomUUID();
    const prefs = {confirmed:true,cancelled:true,important:true,inquiryReply:true};
    const configure = (userId, action, args) =>
      invoke("configureWebPush", userId, {deviceId,action,...args});
    const {deliverWebPush} = requireFunctions("./lib/callables/pushNotifications.js");
    const sent = [];
    const send = async message => { sent.push(message); };
    await configure(uid,"register",{token,preferences:prefs});
    const first = await reply("inquiry_push_first_reply");
    assert.equal(first.get("inquiryReply"), true);
    await Promise.all([deliverWebPush(first,send),deliverWebPush(first,send)]);
    assert.equal(sent.length,1);
    assert.equal(sent[0].data.title,"個別の問い合わせに返信が届きました");
    assert.equal(new URL(sent[0].data.url).searchParams.get("push"),first.id);
    assert.doesNotMatch(JSON.stringify(sent[0].data),/Private reply/);
    const next = await reply("inquiry_push_next_reply");
    for (const key of [uid + "_" + owner, owner + "_" + uid]) {
      const block = db.doc("userBlocks/" + key);
      await block.set({});
      await deliverWebPush(next,send);
      await block.delete();
    }
    const muted = {...prefs,inquiryReply:false};
    await configure(uid,"savePreferences",{base:prefs,preferences:muted});
    await deliverWebPush(next,send);
    await configure(uid,"savePreferences",{base:muted,preferences:prefs});
    await configure(otherUid,"register",{token,preferences:prefs});
    await deliverWebPush(next,send);
    await configure(uid,"register",{token,preferences:prefs});
    await db.doc(`events/${id}/contactInquiries/${uid}/messages/${next.get("inquiryMessageId")}`).delete();
    await deliverWebPush(next,send);
    assert.equal(sent.length,1);
    assert.equal((await next.ref.get()).get("isRead"),false);
  });

  await check(
    "#123 #209 navigate inquiry history in both directions from a notification",
    async () => {
      const id = "old-message";
      await live(id);
      await contact(student, id, "inquirySend", {
        text: "Question",
        requestId: "inquiry_message_002",
      });
      const page = (input = {}) => contact(owner, id, "inquiryPage", {
        targetId: student, ...input,
      });
      assert.equal((await page()).canBlock,true);
      assert.equal((await contact(student,id,"inquiryPage",{})).canBlock,true);
      await write("eventStaff/"+id+"/operators/"+deputy, {
        ownerId: owner, status:"active",role:"communication",
      });
      assert.equal((await contact(deputy,id,"inquiryPage",{targetId:student})).canBlock,false);
      await assert.rejects(contact(deputy,id,"blockInquiry",{targetId:student}),{code:"permission-denied"});
      const questionId = (await page()).replies[0].id;
      const batch = db.batch();
      const createdAt = Timestamp.fromMillis(Date.now() - 1000);
      batch.update(db.doc(`events/${id}/contactInquiries/${student}/messages/${questionId}`), {
        createdAt: Timestamp.fromMillis(createdAt.toMillis() - 1),
      });
      const messageIds = Array.from({length: 160}, (_, i) => "message-" + String(i).padStart(3, "0"));
      for (const messageId of messageIds) {
        batch.set(db.doc(`events/${id}/contactInquiries/${student}/messages/${messageId}`), {
          text: "more",
          fromOrganizer: true,
          createdAt,
        });
      }
      await batch.commit();
      const expected = [questionId, ...messageIds];
      const ids = (rows) => rows.map(row => row.id);
      const latest = await page();
      assert.deepEqual(ids(latest.replies), expected.slice(-100));
      assert.equal(latest.nextNewer, null);
      for (const messageId of [questionId, messageIds[79], messageIds.at(-1)]) {
        const focus = await page({messageId});
        assert.equal(focus.focus.id, messageId);
        assert.ok(focus.replies.some(row => row.id === messageId));
        assert.equal(Boolean(focus.nextNewer), messageId !== messageIds.at(-1));
        let rows = focus.replies;
        for (let before = focus.next; before;) {
          const previous = await page({before});
          rows = [...previous.replies, ...rows];
          before = previous.next;
        }
        for (let after = focus.nextNewer; after;) {
          const newer = await page({after});
          rows = [...rows, ...newer.replies];
          after = newer.nextNewer;
        }
        assert.deepEqual(ids(rows), expected);
      }
      await contact(owner, id, "inquirySend", {
        targetId: student, text: "New reply", requestId: "new_reply_request",
      });
      const afterReply = await page();
      assert.ok(afterReply.replies.some(row => row.text === "New reply"));
    },
  );
  await check(
    "#109 #133 protect and archive reclassified answers",
    async () => {
      const id = "sensitive-response";
      const q = {
        id: "q",
        label: "配慮",
        type: "text",
        options: [],
        required: false,
        containsSensitiveInfo: true,
      };
      await event(id, { status: "published", applicationQuestions: [q] });
      const answers = [{ questionId: "q", label: "配慮", value: "sample" }];
      await apply(id, student, { answers, sensitiveInfoConsent: true });
      const path = "eventApplications/" + id + "_" + student;
      assert.equal((await read(path)).answers[0].containsSensitiveInfo, true);
      await submitPlan(id, owner, {
        applicationQuestions: [{ ...q, containsSensitiveInfo: false }],
      });
      await review("approve_event", id, "probe_approve_003", "eventRevisions");
      await assert.rejects(
        apply(id, student, {
          answers,
          eventRevision: 1,
          editVersion: 1,
          sensitiveInfoConsent: false,
        }),
        (e) => e.code === "invalid-argument",
      );
      await apply(id, student, {
        answers: [],
        eventRevision: 1,
        editVersion: 1,
      });
      assert.equal(
        (await read(path)).historicalAnswers[0].containsSensitiveInfo,
        true,
      );
      assert.equal(
        (await read(path)).answers[0].containsSensitiveInfo,
        undefined,
      );
    },
  );
  const { releaseApplicationCapacity } = requireFunctions(
    "./lib/services/applicationCapacity.js",
  );
  await check("#118 mixed waitlist", async () => {
    const id = "mixed-waitlist";
    await event(id, { status: "published", capacity: 1, applicantCount: 1 });
    const path = "eventApplications/" + id + "_";
    await write(path + student, {
      ...application(id, student, "waitlisted"),
      createdAt: Timestamp.fromMillis(Date.now() - 5000),
      waitlistPosition: 1,
    });
    await write(path + deputy, {
      ...application(id, deputy, "waitlisted"),
      createdAt: Timestamp.now(),
      waitlistSequence: 2,
    });
    await db.runTransaction((tx) =>
      releaseApplicationCapacity(tx, db.doc("events/" + id)),
    );
    assert.equal((await read(path + student)).status, "pending");
    assert.equal((await read(path + deputy)).status, "waitlisted");
  });
  await check("#112 rescheduling fills free seats", async () => {
    const id = "delayed-event";
    await event(id, {
      status: "published",
      capacity: 1,
      applicantCount: 1,
      startAt: Timestamp.fromMillis(Date.now() - 10000),
    });
    const path = "eventApplications/" + id + "_";
    await write(path + student, {
      ...application(id, student, "waitlisted"),
      createdAt: Timestamp.now(),
      waitlistSequence: 1,
    });
    await db.runTransaction((tx) =>
      releaseApplicationCapacity(tx, db.doc("events/" + id)),
    );
    await submitPlan(id, owner, { capacity: 1 });
    const { operationId } = await review(
      "approve_event",
      id,
      "probe_reapproval_01",
      "eventRevisions",
    );
    await api.syncApprovedEventChange.run({
      params: { changeId: operationId },
      data: await db.doc("eventChanges/" + operationId).get(),
    });
    await apply(id, deputy, { eventRevision: 1 });
    assert.equal((await read("events/" + id)).applicantCount, 1);
    assert.equal((await read(path + student)).status, "pending");
    assert.equal((await read(path + deputy)).status, "waitlisted");
  });
  await check("#119 no promotion on hold", async () => {
    const id = "hidden-event";
    await event(id, { status: "unpublished", applicantCount: 1, capacity: 1 });
    const path = "eventApplications/" + id + "_" + student;
    await write(path, {
      ...application(id, student, "waitlisted"),
      waitlistSequence: 1,
    });
    await db.runTransaction((tx) =>
      releaseApplicationCapacity(tx, db.doc("events/" + id)),
    );
    assert.equal((await read(path)).status, "waitlisted");
  });
  await check("#120 repeated pause creates a new notice", async () => {
    const { processUnavailableApplication } = requireFunctions(
      "./lib/services/eventAvailability.js",
    );
    const id = "pause-cycle";
    await live(id);
    await apply(id, student);
    const app = id + "_" + student;
    await review("unpublish_event", id, "first_pause_probe");
    await processUnavailableApplication(app, id, "unpublished");
    const ref = (
      await db.collection("notifications").where("targetId", "==", app).get()
    ).docs[0].ref;
    await ref.update({ isRead: true });
    await review("restore_event", id, "first_restore_probe");
    await review("unpublish_event", id, "second_pause_probe");
    await processUnavailableApplication(app, id, "unpublished");
    assert.equal((await ref.get()).get("isRead"), true);
    assert.equal(
      (
        await db
          .collection("notifications")
          .where("targetId", "==", app)
          .where("type", "==", "event_temporarily_unpublished")
          .get()
      ).size,
      2,
    );
  });
  await check("#241 operation and backlog logs exclude submitted information", async () => {
    const id = "event-operations-monitoring";
    const uid = "operations-monitoring-student";
    const code = "698431";
    const privateAnswer = "CONFIDENTIAL_FREE_FORM_241";
    const privateContact = "private-contact-241@example.test";
    const { readEventDeliveryBacklog } = requireFunctions("./lib/scheduled/eventDeliveryBacklog.js");
    await user(uid);
    await event(id, {status: "published", startAt: Timestamp.fromMillis(Date.now() + 30 * 60_000)});
    const before = await readEventDeliveryBacklog(Timestamp.now());
    await Promise.all([
      db.doc(`events/${id}/deliveryHistory/stuck`).set({
        state: "retrying", createdAt: Timestamp.fromMillis(Date.now() - 31 * 60_000), title: privateAnswer,
      }),
      db.doc(`events/${id}/deliveryHistory/recent`).set({state: "running", createdAt: Timestamp.now()}),
      db.doc(`pollReminderJobs/${id}`).set({plannedAt: Timestamp.fromMillis(Date.now() - 31 * 60_000)}),
      db.doc(`eventCheckIns/${id}`).set({code}),
    ]);
    const log = await captureOperationLogs(async () => {
      const submit = () => invoke("submitApplication", uid, {
        eventId: id, consentAccepted: true, participantMessage: privateAnswer,
        emergencyContact: privateContact, emergencyContactAuthorityConfirmed: true,
        sensitiveInfoConsent: true,
      });
      db.runTransaction = async () => {
        throw new Error(`${privateAnswer} ${privateContact} ${code}`);
      };
      try {
        await assert.rejects(submit, {code: "internal"});
      } finally {
        db.runTransaction = originalTransaction;
      }
      await submit();
      const applicationId = `${id}_${uid}`;
      const row = db.doc(`eventApplications/${applicationId}`);
      assert.equal((await row.get()).get("participantMessage"), privateAnswer);
      await row.update({status: "confirmed"});
      await assert.rejects(invoke("checkInToEvent", uid, {eventId: id, code: "111111"}), {code: "permission-denied"});
      assert.equal((await invoke("checkInToEvent", uid, {eventId: id, code})).status, "attended");
      await invoke("reportClientError", uid, {
        errorId: "241FADB2E8FF", name: privateAnswer, message: privateContact,
        path: "/" + code, componentStack: privateAnswer,
      });
      const backlog = await readEventDeliveryBacklog(Timestamp.now());
      assert.equal(backlog.retrying, before.retrying + 1);
      assert.equal(backlog.running, before.running);
      assert.equal(backlog.overdueReminders, before.overdueReminders + 1);
      await invoke("monitorEventDeliveryBacklog", owner, {});
    });
    assert.deepEqual(log.filter(entry => entry.operation === "application_submit").map(entry => entry.outcome),
      ["failed", "succeeded"]);
    assert.deepEqual(log.filter(entry => entry.operation === "check_in").map(entry => entry.outcome),
      ["rejected", "succeeded"]);
    assert.ok(log.some(entry => entry.telemetry === "client_render_v1" && entry.errorId === "241FADB2E8FF"));
    assert.ok(log.some(entry => entry.telemetry === "event_delivery_backlog_v1" && entry.outcome === "backlogged"));
    const encoded = JSON.stringify(log);
    for (const value of [privateAnswer, privateContact, code, uid]) assert.ok(!encoded.includes(value));
    await db.doc(`pollReminderJobs/${id}`).delete();
  });

  await check("#294 expired initial deliveries leave backlog and preserve counts", async () => {
    const { readEventDeliveryBacklog } = requireFunctions("./lib/scheduled/eventDeliveryBacklog.js");
    const eventRef = db.doc("events/expired-initial-delivery");
    const poll = eventRef.collection("polls").doc("interrupted");
    const history = eventRef.collection("deliveryHistory").doc("interrupted");
    const notice = db.doc("notifications/expired-initial-delivery-existing");
    const now = Timestamp.now();
    const before = await readEventDeliveryBacklog(now);
    const deadline = Timestamp.fromMillis(now.toMillis() - 1000);
    const old = Timestamp.fromMillis(now.toMillis() - 60 * 60_000);
    await Promise.all([
      poll.set({deadline, pendingDelivery: ["remaining"], initialCount: 2, initialSent: 1}),
      history.set({
        state: "retrying", kind: "poll", resourceId: poll.id,
        createdAt: old, planned: 2, sent: 1,
      }),
      notice.set({type: "event_poll", targetId: eventRef.id}),
    ]);
    try {
      assert.equal((await readEventDeliveryBacklog(now)).retrying, before.retrying + 1);
      await invoke("monitorEventDeliveryBacklog", owner, {});
      await invoke("monitorEventDeliveryBacklog", owner, {});
      const [current, row, backlog, notifications] = await Promise.all([
        poll.get(), history.get(), readEventDeliveryBacklog(now),
        db.collection("notifications").where("targetId", "==", eventRef.id).get(),
      ]);
      assert.equal(current.get("pendingDelivery"), undefined);
      assert.equal(current.get("initialExpired"), true);
      assert.equal(current.get("initialSent"), 1);
      assert.equal(row.get("state"), "expired");
      assert.equal(row.get("planned"), 2);
      assert.equal(row.get("sent"), 1);
      assert.equal(backlog.retrying, before.retrying);
      assert.deepEqual(notifications.docs.map(doc => doc.id), [notice.id]);
    } finally {
      await Promise.all([poll.delete(), history.delete(), notice.delete()]);
    }
  });

  await check(
    "#125 #126 1000 recipients, same name, retry and reminders",
    async () => {
      const id = "large-poll";
      await event(id, {
        status: "published",
        capacity: 1000,
        applicantCount: 1000,
      });
      for (let offset = 0; offset < 1000; offset += 400) {
        const batch = db.batch();
        for (let i = offset; i < Math.min(offset + 400, 1000); i++) {
          const uid = i == 0 ? student : i == 1 ? deputy : "member" + i;
          batch.create(db.doc("eventApplications/" + id + "_" + uid), {
            ...application(id, uid, i < 2 ? "confirmed" : "pending"),
            studentName: "同名",
          });
        }
        await batch.commit();
      }
      const q = (uid, action, data = {}) =>
        invoke("eventQuestionnaires", uid, {
          eventId: id,
          pollId: "test-poll",
          action,
          ...data,
        });
      const input = {
        title: "test",
        questions: [{ label: "choice", kind: "text" }],
        deadline: Date.now() + 3600000,
        audience: "applicants",
      };
      input.audienceRevision = (await q(owner, "pollPreview")).applicants.revision;
      // Interrupt the second notification batch independently of bookkeeping transactions.
      let batches = 0;
      db.runTransaction = (callback, ...args) => originalTransaction(async tx => {
        const create = tx.create.bind(tx);
        let started = false;
        tx.create = (ref, data) => {
          if (!started && ref.parent.id === "notifications" && data.targetId === id) {
            started = true;
            if (++batches === 2) throw new Error("interrupted delivery");
          }
          return create(ref,data);
        };
        return callback(tx);
      }, ...args);
      const failed = await captureOperationLogs(async () => {
        try {
          await assert.rejects(q(owner, "pollCreate", input), {code: "internal"});
        } finally {
          db.runTransaction = originalTransaction;
        }
      });
      assert.ok(failed.some(entry => entry.operation === "poll_publish" && entry.outcome === "failed"));
      assert.ok(!JSON.stringify(failed).includes("interrupted delivery"));
      const history = () => invoke("listEventDeliveryHistory",owner,{eventId:id});
      assert.equal((await q(owner,"pollGet")).pending, true);
      assert.deepEqual((await history()).items.map(row => [row.sent,row.state]),[[150,"retrying"]]);
      const recovered = await captureOperationLogs(async () => {
        assert.equal((await q(owner,"pollResume")).sent, 850);
      });
      assert.ok(recovered.some(entry => entry.operation === "poll_resume" && entry.outcome === "succeeded"));
      assert.deepEqual((await history()).items.map(row => [row.sent,row.state]),[[1000,"complete"]]);
      assert.equal((await q(owner,"pollGet")).pending, false);
      await q(owner, "pollCreate", input);
      for (const uid of [student, deputy])
        await q(uid, "pollRespond", { answers: [uid === student ? "A" : "B"] });
      const summary = await q(owner, "pollSummary");
      assert.equal(new Set(summary.responses.map((r) => r.studentId)).size, 2);
      assert.equal((await q(owner, "pollRemind")).sent, 998);
      assert.equal((await q(owner, "pollRemind")).sent, 0);
      assert.equal(
        (await db.collection("notifications").where("targetId", "==", id).get())
          .size,
        1998,
      );
    },
  );
  console.log(`Review regressions: ${passed} passed.`);
} finally {
  db.runTransaction = originalTransaction;
  db.recursiveDelete = originalDelete;
  await env.cleanup();
  await db.terminate();
}
