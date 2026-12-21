import {requireRevision, revisionOf} from "../lib/documentRevision";
import {createHash, randomUUID} from "node:crypto";
import {FieldPath, FieldValue, Timestamp} from "firebase-admin/firestore";
import {HttpsError, onCall} from "firebase-functions/v2/https";
import {onSchedule} from "firebase-functions/v2/scheduler";
import {
  activeCallableOptions,
  activeCreator,
  verifiedUid,
} from "../lib/activeCallable";
import {
  logScheduledDelivery, monitorEventCallable, questionnaireOperation,
} from "../lib/eventOperationLog";
import {requiredDocumentId} from "../lib/callableValidation";
import {db} from "../lib/firebaseAdmin";
import {readLiveEvent} from "../services/resourceLifecycle";
import {
  deliveryRecord, deliveryStart, finishExpiredInitialDelivery,
} from "../services/deliveryHistory";

const countsAsApplicant = [
  "pending",
  "waitlisted",
  "confirmed",
  "attended",
  "absent",
];
const canReadPoll = (audience: string, status: string) =>
  audience === "confirmed" ?
    ["confirmed", "attended"].includes(status) :
    countsAsApplicant.includes(status);

/**
 * Checks whether a queued poll notification is still relevant at delivery.
 * @param {FirebaseFirestore.Transaction} tx Notification claim transaction.
 * @param {unknown} eventId Event ID stored on the notification.
 * @param {unknown} pollId Poll ID stored on the notification.
 * @param {string} uid Recipient of the notification.
 * @return {Promise<boolean>} Whether the current poll still needs a response.
 */
export async function pollPushDeadline(
  tx: FirebaseFirestore.Transaction, eventId: unknown, pollId: unknown,
  uid: string,
): Promise<number> {
  if (typeof eventId !== "string" || typeof pollId !== "string" ||
      !eventId || !pollId || eventId.includes("/") || pollId.includes("/")) {
    return 0;
  }
  const poll = db.doc(`events/${eventId}/polls/${pollId}`);
  const [event, [current, application, response]] = await Promise.all([
    readLiveEvent(tx, eventId, "published"),
    tx.getAll(
      poll,
      db.doc(`eventApplications/${eventId}_${uid}`),
      poll.collection("pollResponses").doc(uid),
    ),
  ]);
  return (event && current.exists &&
    current.get("deadline")?.toMillis() > Date.now() &&
    !response.exists && application.get("studentId") === uid &&
    application.get("eventId") === eventId &&
    canReadPoll(current.get("audience"), application.get("status"))) ?
    current.get("deadline").toMillis() : 0;
}

const stamp = () => FieldValue.serverTimestamp();
const invalid = (): never => {
  throw new HttpsError(
    "invalid-argument",
    "入力内容を確認してください。",
  );
};
const deny = (): never => {
  throw new HttpsError(
    "permission-denied",
    "この操作は利用できません。",
  );
};
const requiredText = (value: unknown, max: number) => {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.trim().length > max
  ) {
    return invalid();
  }
  return value.trim();
};
type Question = {
  label: string;
  kind: "single" | "multiple" | "text" | "dates";
  options: string[];
};
type StoredAnswer = {value: string | string[]};
const restoreAnswers = (values: StoredAnswer[] | undefined) =>
  values?.map((answer) => answer.value) ?? null;

/**
 * Validates the question schema before an organizer publishes it.
 * @param {unknown} value The proposed questions.
 * @return {Question[]} The validated questions.
 */
export function prepareQuestions(value: unknown): Question[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 8) {
    return invalid();
  }
  return value.map((question) => {
    const label = requiredText(question?.label, 120);
    const kind = question.kind;
    if (!["single", "multiple", "text", "dates"].includes(kind)) {
      return invalid();
    }
    if (kind === "text") return {label, kind, options: []};
    if (
      !Array.isArray(question.options) ||
      question.options.length < 2 ||
      question.options.length > 16
    ) {
      return invalid();
    }
    const options = question.options.map((item: unknown) =>
      requiredText(item, 80),
    );
    if (new Set(options).size !== options.length) return invalid();
    return {label, kind, options};
  });
}
const notificationId = (...parts: string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");
type Tx = FirebaseFirestore.Transaction;
type Data = FirebaseFirestore.DocumentData;
type Application = {uid: string; name: string; status: string};
/**
 * Fetches the fields needed for recipients and counts.
 * @param {FirebaseFirestore.Transaction} tx The Firestore transaction.
 * @param {string} eventId The event document ID.
 */
async function roster(
  tx: Tx,
  eventId: string,
): Promise<Application[]> {
  const response = await tx.get(
    db
      .collection("eventApplications")
      .where("eventId", "==", eventId)
      .select("studentId", "studentName", "status"),
  );
  return response.docs.map((d) => ({
    uid: d.get("studentId"),
    name: d.get("studentName"),
    status: d.get("status"),
  }));
}
const recruitment = (eventId: string) =>
  db.doc(`events/${eventId}/recruitment/settings`);
const optIn = (uid: string) =>
  db.doc(`users/${uid}/eventInvitationSettings/consent`);

const followRef = (ownerId: string, studentId: string) =>
  db.collection("recruitmentFollowers")
    .doc(notificationId(ownerId, studentId, "follow"));

const recruitmentConsent = (
  follow: FirebaseFirestore.DocumentSnapshot, global: boolean,
) => follow.exists ? follow.get("enabled") !== false : global;

const consentingStudents = async (
  tx: Tx, targets: string[], ownerId: string,
) => {
  if (!targets.length) return [];
  const checks = await tx.getAll(
    ...targets.map(optIn),
    ...targets.map((id) => db.doc(`users/${id}`)),
    ...targets.map((id) => followRef(ownerId, id)),
  );
  return targets.filter((_, i) => {
    const account = checks[i + targets.length];
    const consent = recruitmentConsent(
      checks[i + 2 * targets.length], checks[i].get("enabled") === true,
    );
    return consent &&
      account.get("status") === "active" && account.get("role") === "student";
  });
};

export const eventQuestionnaires = onCall(
  {...activeCallableOptions, timeoutSeconds: 300},
  monitorEventCallable(questionnaireOperation, async (request) => {
    const uid = verifiedUid(request);
    const input = request.data ?? {};
    const result = await db.runTransaction(async (tx) => {
      const actor = await activeCreator(tx, uid);
      if (input.action === "preferences") {
        const ref = optIn(uid);
        if (typeof input.enabled === "boolean") {
          tx.set(ref, {enabled: input.enabled, updatedAt: stamp()});
        } else {
          return {
            enabled: (await tx.get(ref)).get("enabled") === true,
          };
        }
        return {enabled: input.enabled};
      }
      if (input.action === "recruitmentSubscriptions") {
        if (actor.role !== "student") return deny();
        const subscriptions = await tx.get(db.collection("recruitmentFollowers")
          .where("studentId", "==", uid));
        return subscriptions.docs.filter((doc) => doc.get("enabled") !== false)
          .map((doc) => ({
            ownerId: doc.get("ownerId") as string,
            name: doc.get("organizer") as string,
          }));
      }
      if (input.action === "recruitmentUnfollow") {
        if (actor.role !== "student") return deny();
        const ownerId = requiredDocumentId(input.ownerId);
        tx.set(followRef(ownerId, uid), {
          ownerId, studentId: uid, enabled: false,
        });
        return {ok: true};
      }
      if (input.action === "pendingPolls") {
        if (actor.role !== "student") return deny();
        const ids = input.eventIds;
        if (!Array.isArray(ids) || ids.length > 30) return invalid();
        const eventIds = [...new Set(ids.map((id) => requiredDocumentId(id)))];
        const results = await Promise.all(eventIds.map(async (eventId) => {
          const appRef = db.doc(`eventApplications/${eventId}_${uid}`);
          const app = await tx.get(appRef);
          if (app.get("studentId") !== uid || app.get("eventId") !== eventId ||
              !countsAsApplicant.includes(app.get("status"))) return [];
          const event = await readLiveEvent(tx, eventId, "published");
          if (!event) return [];
          const activePolls = event.ref.collection("polls")
            .where("deadline", ">", Timestamp.now())
            .orderBy("deadline").orderBy(FieldPath.documentId()).limit(30);
          const items = [];
          let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
          do {
            const page = await tx.get(cursor ?
              activePolls.startAfter(cursor) : activePolls);
            const eligible = page.docs.filter((poll) =>
              poll.get("audience") === "applicants" ||
              ["confirmed", "attended"].includes(app.get("status")));
            const answers = eligible.length ? await tx.getAll(
              ...eligible.map((poll) =>
                poll.ref.collection("pollResponses").doc(uid)),
            ) : [];
            items.push(...eligible.flatMap((poll, index) =>
              answers[index]?.exists ? [] : [{
                eventId, id: poll.id, title: poll.get("title") as string,
                eventTitle: event.get("title") as string,
                deadline: poll.get("deadline").toMillis() as number,
              }]));
            cursor = page.size === 30 ? page.docs[page.size - 1] : undefined;
          } while (cursor);
          return items;
        }));
        return results.flat().sort((a, b) => a.deadline - b.deadline);
      }
      const eventId = requiredDocumentId(input.eventId);
      const event = (
        await readLiveEvent(tx, eventId, "published")
      )?.data();
      if (!event) return deny();
      const owner = event.createdBy === uid;
      if (!owner && actor.role !== "student") return deny();
      if (String(input.action).startsWith("recruitment")) {
        return manageRecruitment(
          tx,
          uid,
          eventId,
          event,
          owner,
          input,
        );
      }
      return managePoll(tx, uid, eventId, owner, input, event);
    });
    if (result && "delivery" in result && result.delivery) {
      const sent = await deliverPoll(result.delivery);
      return {ok: true, sent};
    }
    return result;
  }),
);

/**
 * Changes the invitation roster and dispatches in-app reminders.
 * @param {FirebaseFirestore.Transaction} tx The Firestore transaction.
 * @param {string} uid The verified caller ID.
 * @param {string} eventId The event document ID.
 * @param {object} event The event record.
 * @param {boolean} owner Whether the caller owns the event.
 * @param {object} input The operation and its parameters.
 */
async function manageRecruitment(
  tx: Tx,
  uid: string,
  eventId: string,
  event: Data,
  owner: boolean,
  input: Data,
) {
  const ref = recruitment(eventId);
  const snap = await tx.get(ref);
  const rosterRevision = snap.get("revision") ?? revisionOf(snap);
  const targets: string[] = snap.get("targets") ?? [];
  const closesAt = Math.min(
    event.startAt?.toMillis() ?? 0,
    event.applicationDeadline?.toMillis() ?? Infinity,
  );
  const open = Date.now() < closesAt;
  const action = input.action;
  if (!owner) {
    const ownerId = event.createdBy as string;
    const follow = followRef(ownerId, uid);
    if (action === "recruitmentFollow" && typeof input.enabled === "boolean") {
      if (input.enabled) {
        tx.set(follow, {
          ownerId, studentId: uid, enabled: true,
          organizer: event.organizationName ?? event.title,
          updatedAt: stamp(),
        });
      } else {
        tx.set(follow, {ownerId, studentId: uid, enabled: false});
      }
      return {following: input.enabled};
    }
    const subscription = await tx.get(follow);
    const following = subscription.exists &&
      subscription.get("enabled") !== false;
    const eligible = targets.includes(uid) && recruitmentConsent(
      subscription, (await tx.get(optIn(uid))).get("enabled") === true,
    );
    const application = eligible ? await tx.get(
      db.doc(`eventApplications/${eventId}_${uid}`),
    ) : null;
    const applicationStatus = application?.get("status") ?? null;
    if (action === "recruitmentStatus") {
      const response = eligible && !applicationStatus ?
        await tx.get(ref.collection("declined").doc(uid)) :
        null;
      return {
        eligible, following, open, closesAt, applicationStatus,
        declined: response?.exists === true,
        organizer: event.organizationName ?? event.title,

      };
    }
    if (action !== "recruitmentDecline" || !eligible || !open) {
      return deny();
    }
    if (applicationStatus) {
      throw new HttpsError(
        "failed-precondition",
        "申込が記録されています。活動ページから参加状況を確認してください。",
      );
    }
    tx.set(ref.collection("declined").doc(uid), {studentId: uid, at: stamp()});
    return {ok: true};
  }
  if (action === "recruitmentPastAttendees") {
    if (!open) return deny();
    const sourceId = requiredDocumentId(input.sourceId);
    const source = await readLiveEvent(tx, sourceId);
    if (sourceId === eventId || source?.get("createdBy") !== uid) {
      return deny();
    }
    const end = (source.get("endAt") ?? source.get("startAt"))?.toMillis();
    if (!Number.isFinite(end) || end > Date.now()) {
      throw new HttpsError(
        "failed-precondition", "開催が終了した企画を選んでください。",
      );
    }
    let query = db.collection("eventApplications")
      .where("eventId", "==", sourceId)
      .orderBy(FieldPath.documentId()).limit(51)
      .select("status", "studentId", "organizationId", "studentName");
    if (input.after) query = query.startAfter(requiredDocumentId(input.after));
    const result = await tx.get(query);
    const page = result.docs.slice(0, 50);
    const candidates = new Map<string, string>();
    for (const document of page) {
      const id = document.get("studentId");
      if (document.get("status") === "attended" &&
        document.get("organizationId") === uid &&
        typeof id === "string" && id && !id.includes("/") && id !== uid) {
        candidates.set(id, String(document.get("studentName") ?? "学生"));
      }
    }
    const ids = await consentingStudents(tx, [...candidates.keys()], uid);
    return {
      sourceId,
      candidates: ids.map((id) => ({id, name: candidates.get(id)})),
      excluded: page.length - ids.length,
      next: result.size > 50 ? page[page.length - 1].id : null,
    };
  }
  if (action === "recruitmentFollowers") {
    if (!open) return deny();
    let query = db.collection("recruitmentFollowers")
      .where("ownerId", "==", uid).orderBy(FieldPath.documentId()).limit(101);
    if (input.after) query = query.startAfter(requiredDocumentId(input.after));
    const rows = await tx.get(query);
    const page = rows.docs.slice(0, 100);
    const candidates = page.filter((doc) => doc.get("enabled") !== false)
      .map((doc) => doc.get("studentId") as string);
    const members = await consentingStudents(tx, candidates, uid);
    return {targets: members, hasMore: rows.size > 100,
      next: rows.size > 100 ? page[page.length - 1].id : null};
  }
  if (action === "recruitmentSave") {
    if (!open) return deny();
    let next: unknown = input.targets;
    if (input.previousEventId) {
      const previous = requiredDocumentId(input.previousEventId);
      const source = await tx.get(db.doc(`events/${previous}`));
      if (source.data()?.createdBy !== uid) return deny();
      const previousTargets =
        (await tx.get(recruitment(previous))).get("targets") ?? [];
      return {targets: await consentingStudents(tx, previousTargets, uid)};
    }
    if (!Array.isArray(next) || next.length > 1000) return invalid();
    next = [...new Set(next.map(requiredDocumentId))];
    const requested = next as string[];
    if (requested.length > 100) return invalid();
    const valid = (await consentingStudents(tx, requested, uid))
      .filter((id) => id !== uid);
    if (valid.length !== requested.length) {
      throw new HttpsError(
        "failed-precondition",
        "募集案内を許可していないID、または無効なIDが含まれています。",
      );
    }
    if ((input.revision ?? null) !== rosterRevision) {
      throw new HttpsError("aborted", "最新の名簿を確認してください。");
    }
    const revision = randomUUID();
    tx.set(ref, {targets: valid, updatedAt: stamp(), revision});
    return {targets: valid, revision};
  }
  if (!["recruitmentList", "recruitmentRemind"].includes(action)) {
    return invalid();
  }
  const [applications, declined] = await Promise.all([
    roster(tx, eventId),
    tx.get(ref.collection("declined")),
  ]);
  const byPerson = new Map(
    applications.map((app) => [app.uid, app.status]),
  );
  const declines = new Set(declined.docs.map((d) => d.id));
  const eligible = await consentingStudents(tx, targets, uid);
  const applied = eligible.filter((id) =>
    countsAsApplicant.includes(byPerson.get(id) ?? ""),
  ).length;
  const notComing = eligible.filter(
    (id) =>
      !countsAsApplicant.includes(byPerson.get(id) ?? "") &&
      (declines.has(id) ||
        ["rejected", "cancelled"].includes(byPerson.get(id) ?? "")),
  ).length;
  const missing = eligible.filter(
    (id) => !byPerson.has(id) && !declines.has(id),
  );
  const day = tokyoDay(Date.now());
  const delivery = missing.map((id) => ({
    id,
    ref: db.doc(
      `notifications/recruitment_${notificationId(eventId, id, day)}`,
    ),
  }));
  const old = delivery.length ?
    await tx.getAll(...delivery.map((d) => d.ref)) :
    [];
  if (action === "recruitmentList") {
    const tomorrow = Date.parse(day + "T00:00:00+09:00") + 86400_000;
    return {
      revision: rosterRevision, targets: eligible,
      applied,
      notComing,
      missing: missing.length,
      preview: missing, closesAt, tomorrow,
      available: old.filter((d) => !d.exists).length,
      open,
    };
  }
  if (!open) return deny();
  if (!Array.isArray(input.preview) ||
    missing.some((id) => !input.preview.includes(id))) {
    throw new HttpsError(
      "aborted", "再案内の対象が増えました。対象を再取得して確認してください。",
    );
  }
  const history = deliveryRecord(eventId, "recruitment", eventId, day);
  const original = delivery.length ? await tx.get(history) : null;
  let sent = 0;
  delivery.forEach((item, i) => {
    if (old[i]?.exists) return;
    sent++;
    tx.create(item.ref, {
      recipientId: item.id,
      targetId: eventId,
      targetType: "event",
      type: "recruitment_reminder",
      title: "イベントへの参加案内",
      body: "募集ページで参加可否をお知らせください。",
      isRead: false,
      createdAt: stamp(),
    });
  });
  if (sent > 0) {
    if (original?.exists) {
      tx.update(history, {sent: FieldValue.increment(sent),
        planned: FieldValue.increment(sent)});
    } else {
      tx.create(history, {
        ...deliveryStart("recruitment", eventId, "unanswered", sent),
        sent, state: "complete",
      });
    }
  }
  return {sent};
}

/**
 * Manages poll visibility and responses for the current event.
 * @param {FirebaseFirestore.Transaction} tx The Firestore transaction.
 * @param {string} uid The verified caller ID.
 * @param {string} eventId The event document ID.
 * @param {boolean} owner Whether the caller owns the event.
 * @param {object} input The operation and its parameters.
 * @param {object} event The current published event.
 */
async function managePoll(
  tx: Tx,
  uid: string,
  eventId: string,
  owner: boolean,
  input: Data,
  event: Data,
) {
  const collection = db.collection(`events/${eventId}/polls`);
  const application = owner ?
    null :
    (
      await tx.get(db.doc(`eventApplications/${eventId}_${uid}`))
    ).data();
  const currentStatus =
    application?.studentId === uid && application.eventId === eventId ?
      application.status :
      "";
  const audienceRevision = (apps: Application[]) => createHash("sha256")
    .update(JSON.stringify(apps.map((app) => app.uid).sort()))
    .digest("hex");
  if (input.action === "pollPreview") {
    if (!owner) return deny();
    const apps = await roster(tx, eventId);
    const confirmed = apps.filter((a) => canReadPoll("confirmed", a.status));
    const applicants = apps.filter((a) => canReadPoll("applicants", a.status));
    return {
      confirmed: {
        count: confirmed.length, revision: audienceRevision(confirmed),
      },
      applicants: {
        count: applicants.length, revision: audienceRevision(applicants),
      },
    };
  }
  if (["pollWorkload", "pollWorkloadPage"].includes(input.action)) {
    if (!owner) return deny();
    const activePolls = collection.where("deadline", ">", Timestamp.now())
      .orderBy("deadline").orderBy(FieldPath.documentId()).limit(21);
    const cursor = input.after ?
      await tx.get(collection.doc(requiredDocumentId(input.after))) : null;
    const polls = await tx.get(cursor?.exists ?
      activePolls.startAfter(cursor) : activePolls);
    if (polls.empty) {
      return input.action === "pollWorkload" ? [] :
        {items: [], next: null};
    }
    const members = await roster(tx, eventId);
    const page = polls.docs.slice(0, 20);
    const items = await Promise.all(page.map(async (poll) => {
      const eligible = new Set(members
        .filter((app) => canReadPoll(poll.get("audience"), app.status))
        .map((app) => app.uid));
      const answers = await tx.get(
        poll.ref.collection("pollResponses").select(),
      );
      const answered = answers.docs.filter((doc) =>
        eligible.has(doc.id)).length;
      return {
        id: poll.id, title: poll.get("title") as string,
        deadline: poll.get("deadline").toMillis() as number,
        answered, total: eligible.size,
      };
    }));
    return input.action === "pollWorkload" ? items :
      {items, next: polls.size > 20 ? polls.docs[19].id : null};
  }
  const toPoll = (doc: FirebaseFirestore.DocumentSnapshot) => ({
    id: doc.id,
    eventTitle: event.title,
    ...(owner ? {
      reminderRevision: doc.get("reminderRevision") ??
        (doc.get("reminderAt") ? "legacy" : null),
      pending: Boolean(doc.get("pendingDelivery")) &&
        doc.get("deadline").toMillis() > Date.now(),
      reminderAt: doc.get("reminderAt")?.toMillis() ?? null,
      reminderSentAt: doc.get("reminderSentAt")?.toMillis() ?? null,
      reminderResult: doc.get("reminderResult") ?? null,
      reminderCount: doc.get("reminderCount") ?? null,
      initialCount: doc.get("initialCount") ?? null,
      initialSent: doc.get("initialSent") ?? null,
      initialExpired: doc.get("initialExpired") === true ||
        (!!doc.get("pendingDelivery") &&
        doc.get("deadline").toMillis() <= Date.now()),
    } : {}),
    startAt: event.startAt?.toMillis() ?? null,
    title: doc.get("title"),
    deadline: doc.get("deadline").toMillis(),
    audience: doc.get("audience"),
    questions: doc.get("questions"),
  });
  if (input.action === "pollList") {
    const list = await tx.get(
      collection.orderBy("createdAt", "desc").limit(50),
    );
    return list.docs
      .filter((doc) => owner || canReadPoll(doc.get("audience"), currentStatus))
      .map(toPoll);
  }
  if (input.action === "pollPage") {
    if (!owner && !countsAsApplicant.includes(currentStatus)) {
      return {polls: [], next: null};
    }
    let query = collection.orderBy("createdAt", "desc")
      .orderBy(FieldPath.documentId(), "desc").limit(51);
    if (input.after) {
      const cursor = await tx.get(
        collection.doc(requiredDocumentId(input.after)),
      );
      if (!cursor.exists) return invalid();
      query = query.startAfter(cursor);
    }
    const list = await tx.get(query);
    return {
      polls: list.docs.slice(0, 50)
        .filter((doc) =>
          owner || canReadPoll(doc.get("audience"), currentStatus))
        .map(toPoll),
      next: list.size > 50 ? list.docs[49].id : null,
    };
  }
  const id = requiredDocumentId(input.pollId);
  const ref = collection.doc(id);
  const current = await tx.get(ref);
  const delivery = (members: Application[], day = "") => ({
    delivery: {eventId, pollId: id, ownerId: uid, day,
      recipients: members.map((member) => member.uid)},
  });
  const resume = async () => {
    if (!owner || !current.exists) return deny();
    if (!current.get("pendingDelivery")) return {ok: true};
    const pending = new Set(current.get("pendingDelivery") as string[]);
    return delivery((await roster(tx, eventId)).filter((a) =>
      pending.has(notificationId(eventId, id, a.uid))));
  };
  if (input.action === "pollResume") return resume();
  if (input.action === "pollCreate") {
    if (!owner) return deny();
    const {deadline, audience} = input;
    if (
      typeof deadline !== "number" ||
      !Number.isSafeInteger(deadline) ||
      deadline > Date.now() + 365 * 86400_000 ||
      !["confirmed", "applicants"].includes(audience)
    ) {
      return invalid();
    }
    const title = requiredText(input.title, 100);
    const questions = prepareQuestions(input.questions);
    if (current.exists) {
      if (
        current.get("title") === title &&
        current.get("audience") === audience &&
        current.get("deadline").toMillis() === deadline &&
        JSON.stringify(prepareQuestions(current.get("questions"))) ===
          JSON.stringify(questions)
      ) {
        return resume();
      }
      throw new HttpsError(
        "already-exists",
        "前回の内容は配信済みです。配信済みアンケートを確認してください。",
      );
    }
    if (deadline <= Date.now()) return invalid();
    const targets = (await roster(tx, eventId)).filter((app) =>
      canReadPoll(audience, app.status),
    );
    if (!targets.length) {
      throw new HttpsError(
        "failed-precondition",
        "配信対象がいません。対象の設定や参加状況をご確認ください。",
      );
    }
    if (input.audienceRevision !== audienceRevision(targets)) {
      throw new HttpsError("aborted", "配信対象が変わりました。対象を再確認してください。");
    }
    if (targets.length > 5000) {
      throw new HttpsError("resource-exhausted", "配信対象は5,000人以内です。");
    }
    tx.create(ref, {
      title, deadline: Timestamp.fromMillis(deadline),
      audience, questions, createdAt: stamp(),
      pendingDelivery: targets.map((a) => notificationId(eventId, id, a.uid)),
      initialCount: targets.length, initialSent: 0,
    });
    tx.create(deliveryRecord(eventId, "poll", id, "initial"), {
      ...deliveryStart("poll", id, audience, targets.length), title,
    });
    return delivery(targets);
  }
  const poll = current.data();
  if (!poll || (!owner && !canReadPoll(poll.audience, currentStatus))) {
    return deny();
  }
  if (input.action === "pollGet") return toPoll(current);
  const responses = ref.collection("pollResponses");
  const answer = responses.doc(uid);
  const open = Date.now() < poll.deadline.toMillis();
  if (!owner && input.action === "pollAnswer") {
    const saved = await tx.get(answer);
    return {
      revision: revisionOf(saved),
      answers: restoreAnswers(saved.get("answers")),
      open,
    };
  }
  if (!owner && input.action === "pollRespond") {
    if (!open) throw new HttpsError("out-of-range", "回答受付は終了しました。");
    requireRevision(await tx.get(answer), input.revision);
    const questions = poll.questions as Question[];
    if (
      !Array.isArray(input.answers) ||
      input.answers.length !== questions.length
    ) {
      return invalid();
    }
    const answers = questions.map((question, i) => {
      const value = input.answers[i];
      if (question.kind === "text") return requiredText(value, 1000);
      if (
        !Array.isArray(value) ||
        !value.length ||
        value.length > question.options.length ||
        new Set(value).size !== value.length ||
        value.some((option) => !question.options.includes(option)) ||
        (question.kind === "single" && value.length !== 1)
      ) {
        return invalid();
      }
      return value;
    });
    tx.set(answer, {
      userId: uid,
      answers: answers.map((value) => ({value})),
      updatedAt: stamp(),
    });
    return {ok: true};
  }
  if (input.action === "pollSetReminder") {
    if (!owner || !open) return deny();
    const job = reminderJob(eventId, id);
    const at = input.at;
    const previous = poll.reminderRevision ??
      (poll.reminderAt ? "legacy" : null);
    if ((input.revision ?? null) !== previous) {
      throw new HttpsError("aborted", "予約が変更されました。再取得してください。");
    }
    const reservation = randomUUID();
    const previousJob = await tx.get(job);
    const oldId = previousJob.get("reservation");
    const prior = oldId ? await tx.get(deliveryRecord(
      eventId, "pollReminder", id, "auto:" + oldId,
    )) : null;
    const finishPrevious = () => {
      if (prior?.exists &&
          ["running", "retrying"].includes(prior.get("state"))) {
        tx.update(prior.ref, {state: at === null ? "cancelled" : "replaced"});
      }
    };
    if (at === null) {
      finishPrevious();
      tx.update(ref, {
        reminderAt: FieldValue.delete(), reminderRevision: reservation,
        reminderResult: FieldValue.delete(),
      });
      tx.delete(job);
      return {ok: true, revision: reservation};
    }
    if (typeof at !== "number" || !Number.isSafeInteger(at) ||
        at <= Date.now()) return invalid();
    if (at + reminderInterval >= poll.deadline.toMillis()) {
      throw new HttpsError(
        "invalid-argument", "回答期限の15分より前に通知を予約してください。",
      );
    }
    finishPrevious();
    const scheduledAt = Timestamp.fromMillis(at);
    tx.update(ref, {
      reminderAt: scheduledAt, reminderRevision: reservation,
      reminderResult: FieldValue.delete(),
      reminderCount: FieldValue.delete(),
      reminderSentAt: FieldValue.delete(),
    });
    tx.set(job, {
      eventId, pollId: id, scheduledAt, plannedAt: scheduledAt,
      reservation,
    });
    return {ok: true, revision: reservation};
  }
  if (
    !owner ||
    !["pollSummary", "pollRemind"].includes(input.action)
  ) {
    return deny();
  }
  const [all, submitted] = await Promise.all([
    roster(tx, eventId),
    tx.get(responses),
  ]);
  const active = all.filter((a) => canReadPoll(poll.audience, a.status));
  const data = new Map(
    submitted.docs.map((d) => [
      d.id,
      restoreAnswers(d.get("answers")),
    ]),
  );
  if (input.action === "pollSummary") {
    return {
      count: active.length,
      responses: active.flatMap((app) =>
        data.has(app.uid) ?
          [{name: app.name, studentId: app.uid, answers: data.get(app.uid)}] :
          [],
      ),
    };
  }
  if (!open) return deny();
  if (poll.pendingDelivery) {
    throw new HttpsError("aborted", "初回通知の配信を完了してください。");
  }
  const day = tokyoDay(Date.now());
  const targets = active.filter((app) => !data.has(app.uid));
  return delivery(targets, day);
}

const tokyoDay = (ms: number) =>
  new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);
const reminderInterval = 15 * 60_000;
const reminderJob = (eventId: string, pollId: string) =>
  db.doc("pollReminderJobs/" + notificationId(eventId, pollId, "schedule"));

export const runPollReminders = async (now = Timestamp.now()) => {
  const startedAt = Date.now();
  const due = db.collection("pollReminderJobs")
    .where("scheduledAt", "<=", now).orderBy("scheduledAt");
  let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  while (Date.now() - startedAt < 420_000) {
    const page = await (cursor ? due.startAfter(cursor) : due).limit(25).get();
    if (page.empty) break;
    cursor = page.docs[page.size - 1];
    for (const job of page.docs) {
      if (Date.now() - startedAt >= 420_000) return;
      await processPollReminder(job, now);
    }
    if (page.size < 25) break;
  }
};

const processPollReminder = async (
  job: FirebaseFirestore.QueryDocumentSnapshot, now: Timestamp,
) => {
  const startedAt = Date.now();
  const {eventId, pollId, scheduledAt, reservation} = job.data();
  const ref = db.doc(`events/${eventId}/polls/${pollId}`);
  const nextAttempt = Timestamp.fromMillis(now.toMillis() + reminderInterval);
  try {
    const result = await db.runTransaction(async (tx) => {
      const [queued, poll, event] = await Promise.all([
        tx.get(job.ref), tx.get(ref), readLiveEvent(tx, eventId, "published"),
      ]);
      if (queued.get("reservation") !== reservation ||
          !queued.get("scheduledAt")?.isEqual(scheduledAt)) return null;
      if (!poll.exists || !poll.get("reminderAt")) {
        tx.delete(job.ref);
        return null;
      }
      if (poll.get("deadline").toMillis() <=
          Math.max(now.toMillis(), Date.now())) {
        const history = deliveryRecord(
          eventId, "pollReminder", pollId, "auto:" + reservation,
        );
        const previous = await tx.get(history);
        const sent = queued.get("sent") ?? 0;
        if (previous.exists) {
          tx.update(history, {state: "expired"});
        } else {
          tx.create(history, {
            ...deliveryStart(
              "pollReminder", pollId, poll.get("audience"), sent,
            ),
            title: poll.get("title") ?? null, state: "expired", sent,
          });
        }
        tx.update(ref, {
          reminderAt: FieldValue.delete(), reminderRevision: randomUUID(),
          reminderResult: "expired",
          reminderCount: queued.get("sent") ?? 0,
        });
        tx.delete(job.ref);
        return "expired" as const;
      }
      if (!event || poll.get("pendingDelivery")) {
        tx.update(job.ref, {
          scheduledAt: nextAttempt, plannedAt: poll.get("reminderAt"),
        });
        return "deferred" as const;
      }
      const answered = new Set((await tx.get(
        ref.collection("pollResponses").select(),
      )).docs.map((d) => d.id));
      const recipients = (await roster(tx, eventId))
        .filter((app) => !answered.has(app.uid))
        .filter((app) => canReadPoll(poll.get("audience"), app.status))
        .map((app) => app.uid);
      tx.update(job.ref, {
        scheduledAt: nextAttempt, plannedAt: poll.get("reminderAt"),
      });
      return {
        eventId, pollId, ownerId: event.get("createdBy") as string,
        day: tokyoDay(now.toMillis()), recipients, reservation,
        plannedAt: poll.get("reminderAt") as Timestamp,
      };
    });
    if (!result) return;
    if (result === "expired" || result === "deferred") {
      logScheduledDelivery(result === "expired" ? "expired" : "retrying",
        startedAt);
      return;
    }
    // A skipped reservation has not completed, even when nobody was sent a
    // notification. Keep its nextAttempt and let the next run check expiry.
    if (await deliverPoll(result) === null) {
      logScheduledDelivery("skipped", startedAt);
      return;
    }
    await db.runTransaction(async (tx) => {
      const [queued, poll] = await Promise.all([tx.get(job.ref), tx.get(ref)]);
      if (queued.get("reservation") === reservation &&
          queued.get("scheduledAt")?.isEqual(nextAttempt) &&
          poll.get("reminderAt")?.isEqual(result.plannedAt)) {
        const expired = poll.get("deadline").toMillis() <= Date.now();
        tx.update(ref, {
          reminderAt: FieldValue.delete(), reminderRevision: randomUUID(),
          reminderSentAt: expired ? FieldValue.delete() : stamp(),
          reminderResult: expired ? "expired" : "processed",
          reminderCount: queued.get("sent") ?? 0,
        });
        tx.delete(job.ref);
      }
    });
    logScheduledDelivery("succeeded", startedAt);
  } catch (error) {
    logScheduledDelivery("retrying", startedAt, error);
    await db.runTransaction(async (tx) => {
      const [queued, poll] = await Promise.all([tx.get(job.ref), tx.get(ref)]);
      if (!poll.exists || !queued.exists ||
          queued.get("reservation") !== reservation ||
          !poll.get("reminderAt")?.isEqual(job.get("plannedAt") ?? scheduledAt)
      ) {
        return;
      }
      if (!queued.get("scheduledAt")?.isEqual(scheduledAt) &&
          !queued.get("scheduledAt")?.isEqual(nextAttempt)) return;
      tx.update(job.ref, {
        scheduledAt: nextAttempt,
        plannedAt: poll.get("reminderAt"),
        attempts: FieldValue.increment(1),
      });
      tx.update(ref, {reminderResult: "retrying"});
    }).catch((retryError) => {
      logScheduledDelivery("failed", startedAt, retryError);
    });
  }
};

export const sendPollReminders = onSchedule(
  {
    schedule: "every 15 minutes",
    timeZone: "Asia/Tokyo",
    timeoutSeconds: 540,
  },
  async () => runPollReminders(),
);

// A failed call can resume the same poll. Each batch re-reads current
// eligibility, responses and deterministic notification IDs before writing.
type PollDelivery = {
  eventId: string; pollId: string; ownerId: string;
  day: string; recipients: string[];
  plannedAt?: Timestamp; reservation?: string;
};

const deliverPoll = async (delivery: PollDelivery) => {
  const {eventId, pollId, ownerId, day, recipients, plannedAt, reservation} =
    delivery;
  const kind = day ? "pollReminder" : "poll";
  const history = deliveryRecord(
    eventId, kind, pollId, plannedAt ? "auto:" + reservation : day || "initial",
  );
  const poll = db.doc(`events/${eventId}/polls/${pollId}`);
  const open = await db.runTransaction(async (tx) => {
    await activeCreator(tx, ownerId);
    const event = await readLiveEvent(tx, eventId, "published");
    if (event?.get("createdBy") !== ownerId) return false;
    const [current, previous] = await tx.getAll(poll, history);
    if (!current.exists || current.get("deadline").toMillis() <= Date.now()) {
      if (!day && previous.exists) {
        finishExpiredInitialDelivery(tx, previous, current);
      }
      return false;
    }
    if (plannedAt) {
      const job = await tx.get(reminderJob(eventId, pollId));
      if (job.get("reservation") !== reservation ||
        !current.get("reminderAt")?.isEqual(plannedAt)) return false;
    }
    if (previous.exists && previous.get("state") !== "complete") {
      tx.update(history, {state: "running"});
    } else if (!previous.exists) {
      tx.create(history, {
        ...deliveryStart(kind, pollId, current.get("audience"),
          day ? recipients.length : current.get("initialCount") ??
            recipients.length),
        sent: day ? 0 : current.get("initialSent") ?? 0,
        title: current.get("title"),
      });
    }
    return true;
  });
  if (!open) return plannedAt ? null : 0;
  let sent: number;
  try {
    sent = await deliverPollBatches(delivery, history);
  } catch (error) {
    await db.runTransaction(async (tx) => {
      const current = await tx.get(history);
      if (current.exists && current.get("state") === "running") {
        tx.update(history, {state: "retrying"});
      }
    });
    throw error;
  }
  await db.runTransaction(async (tx) => {
    const [current, row] = await tx.getAll(poll, history);
    if (!row.exists || ["cancelled", "replaced"].includes(row.get("state"))) {
      return;
    }
    const deadline = current.get("deadline")?.toMillis() ?? 0;
    tx.update(history, {
      state: deadline <= Date.now() ? "expired" : "complete",
    });
  });
  return sent;
};

const deliverPollBatches = async ({
  eventId, pollId, ownerId, day, recipients, plannedAt, reservation,
}: PollDelivery, history: FirebaseFirestore.DocumentReference) => {
  const poll = db.doc(`events/${eventId}/polls/${pollId}`);
  let sent = 0;
  for (let offset = 0; offset < recipients.length; offset += 150) {
    const ids = recipients.slice(offset, offset + 150);
    sent += await db.runTransaction(async (tx) => {
      await activeCreator(tx, ownerId);
      const event = await readLiveEvent(tx, eventId, "published");
      if (event?.get("createdBy") !== ownerId) return deny();
      const [current, row] = await tx.getAll(poll, history);
      if (!current.exists || current.get("deadline").toMillis() <= Date.now()) {
        return 0;
      }
      const job = reminderJob(eventId, pollId);
      const queued = plannedAt ? await tx.get(job) : null;
      if (plannedAt && (!current.get("reminderAt")?.isEqual(plannedAt) ||
          !queued?.exists || queued.get("reservation") !== reservation)) {
        return 0;
      }
      const processed = new Set<string>(queued?.get("processed") ?? []);
      const recipientKeys = ids.map((uid) => notificationId(uid));
      const dedupDay = plannedAt ? tokyoDay(Date.now()) : day;
      const paths = ids.map((uid) => db.doc("notifications/" + (dedupDay ?
        "poll_reminder_" + notificationId(eventId, pollId, uid, dedupDay) :
        "poll_" + notificationId(eventId, pollId, uid))));
      const [apps, previous, answers] = await Promise.all([
        tx.getAll(...ids.map((id) =>
          db.doc(`eventApplications/${eventId}_${id}`))),
        tx.getAll(...paths),
        tx.getAll(...ids.map((id) => poll.collection("pollResponses").doc(id))),
      ]);
      const completed: string[] = [];
      let count = 0;
      const audience = current.get("audience");
      ids.forEach((uid, i) => {
        if (processed.has(recipientKeys[i]) || answers[i].exists ||
          apps[i].get("studentId") !== uid ||
          apps[i].get("eventId") !== eventId ||
          !canReadPoll(audience, apps[i].get("status"))) return;
        if (queued) completed.push(recipientKeys[i]);
        if (previous[i].exists) return;
        tx.create(paths[i], {
          recipientId: uid, targetId: eventId, targetType: "event_poll",
          noticeId: pollId, type: "event_poll",
          pollDelivery: day ? "reminder" : "initial",
          title: day ? "未回答のアンケートがあります" : "イベントの追加アンケート",
          body: "アプリ内で内容をご確認ください。",
          isRead: false, createdAt: stamp(),
        });
        count++;
      });
      if (completed.length) {
        tx.update(job, {
          processed: FieldValue.arrayUnion(...completed),
          sent: FieldValue.increment(count),
        });
      }
      if (count) {
        tx.update(history, {
          sent: FieldValue.increment(count),
          planned: Math.max(row.get("planned"), row.get("sent") + count),
        });
        if (!day && current.get("initialCount") != null) {
          tx.update(poll, {initialSent: FieldValue.increment(count)});
        }
      }
      return count;
    });
  }
  if (!day) {
    await db.runTransaction(async (tx) => {
      const current = await tx.get(poll);
      if (!current.get("pendingDelivery")) return;
      tx.update(poll, {
        pendingDelivery: FieldValue.delete(),
        initialExpired: current.get("deadline").toMillis() <= Date.now(),
      });
    });
  }
  return sent;
};
