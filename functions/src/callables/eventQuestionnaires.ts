import {createHash} from "node:crypto";
import {FieldPath, FieldValue, Timestamp} from "firebase-admin/firestore";
import {HttpsError, onCall} from "firebase-functions/v2/https";
import {
  activeCallableOptions,
  activeCreator,
  verifiedUid,
} from "../lib/activeCallable";
import {requiredDocumentId} from "../lib/callableValidation";
import {db} from "../lib/firebaseAdmin";
import {readLiveEvent} from "../services/resourceLifecycle";

const countsAsApplicant = [
  "pending",
  "waitlisted",
  "confirmed",
  "attended",
  "absent",
];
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
function prepareQuestions(value: unknown): Question[] {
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

const consentingStudents = async (tx: Tx, targets: string[]) => {
  if (!targets.length) return [];
  const checks = await tx.getAll(
    ...targets.map(optIn),
    ...targets.map((id) => db.doc(`users/${id}`)),
  );
  return targets.filter((_, i) => {
    const account = checks[i + targets.length];
    return checks[i].get("enabled") === true &&
      account.get("status") === "active" && account.get("role") === "student";
  });
};

export const eventQuestionnaires = onCall(
  activeCallableOptions,
  (request) => {
    const uid = verifiedUid(request);
    const input = request.data ?? {};
    return db.runTransaction(async (tx) => {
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
      return managePoll(tx, uid, eventId, owner, input);
    });
  },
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
  const targets: string[] = snap.get("targets") ?? [];
  const open =
    Date.now() <
    Math.min(
      event.startAt?.toMillis() ?? 0,
      event.applicationDeadline?.toMillis() ?? Infinity,
    );
  const action = input.action;
  if (!owner) {
    const eligible =
      targets.includes(uid) &&
      (await tx.get(optIn(uid))).get("enabled") === true;
    const application = eligible ? await tx.get(
      db.doc(`eventApplications/${eventId}_${uid}`),
    ) : null;
    const applicationStatus = application?.get("status") ?? null;
    if (action === "recruitmentStatus") {
      const response = eligible && !applicationStatus ?
        await tx.get(ref.collection("declined").doc(uid)) :
        null;
      return {
        eligible, declined: response?.exists === true, open, applicationStatus,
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
  if (action === "recruitmentSave") {
    if (!open) return deny();
    let next: unknown = input.targets;
    if (input.previousEventId) {
      const previous = requiredDocumentId(input.previousEventId);
      const source = await tx.get(db.doc(`events/${previous}`));
      if (source.data()?.createdBy !== uid) return deny();
      const previousTargets =
        (await tx.get(recruitment(previous))).get("targets") ?? [];
      return {targets: await consentingStudents(tx, previousTargets)};
    }
    if (!Array.isArray(next) || next.length > 100) return invalid();
    next = [...new Set(next.map(requiredDocumentId))];
    const requested = next as string[];
    const valid = (await consentingStudents(tx, requested))
      .filter((id) => id !== uid);
    if (valid.length !== requested.length) {
      throw new HttpsError(
        "failed-precondition",
        "募集案内を許可していないID、または無効なIDが含まれています。",
      );
    }
    tx.set(ref, {targets: valid, updatedAt: stamp()});
    return {targets: valid};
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
  const eligible = await consentingStudents(tx, targets);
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
  if (action === "recruitmentList") {
    return {
      targets: eligible,
      applied,
      notComing,
      missing: missing.length,
      open,
    };
  }
  if (!open) return deny();
  const day = new Date(Date.now() + 9 * 3600_000)
    .toISOString()
    .slice(0, 10);
  const delivery = missing.map((id) => ({
    id,
    ref: db.doc(
      `notifications/recruitment_${notificationId(eventId, id, day)}`,
    ),
  }));
  const old = delivery.length ?
    await tx.getAll(...delivery.map((d) => d.ref)) :
    [];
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
  return {sent};
}

/**
 * Manages poll visibility and responses for the current event.
 * @param {FirebaseFirestore.Transaction} tx The Firestore transaction.
 * @param {string} uid The verified caller ID.
 * @param {string} eventId The event document ID.
 * @param {boolean} owner Whether the caller owns the event.
 * @param {object} input The operation and its parameters.
 */
async function managePoll(
  tx: Tx,
  uid: string,
  eventId: string,
  owner: boolean,
  input: Data,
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
  const canRead = (audience: string, status: string) =>
    audience === "confirmed" ?
      ["confirmed", "attended"].includes(status) :
      countsAsApplicant.includes(status);
  const toPoll = (doc: FirebaseFirestore.DocumentSnapshot) => ({
    id: doc.id,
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
      .filter((doc) => owner || canRead(doc.get("audience"), currentStatus))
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
        .filter((doc) => owner || canRead(doc.get("audience"), currentStatus))
        .map(toPoll),
      next: list.size > 50 ? list.docs[49].id : null,
    };
  }
  const id = requiredDocumentId(input.pollId);
  const ref = collection.doc(id);
  const current = await tx.get(ref);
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
        return {ok: true};
      }
      throw new HttpsError(
        "already-exists",
        "前回の内容は配信済みです。配信済みアンケートを確認してください。",
      );
    }
    if (deadline <= Date.now()) return invalid();
    const targets = (await roster(tx, eventId)).filter((app) =>
      canRead(audience, app.status),
    );
    if (targets.length > 400) {
      throw new HttpsError(
        "resource-exhausted",
        "配信対象は400人以内にしてください。",
      );
    }
    tx.create(ref, {
      title,
      deadline: Timestamp.fromMillis(deadline),
      audience,
      questions,
      createdAt: stamp(),
    });
    for (const app of targets) {
      tx.create(
        db.doc(
          `notifications/poll_${notificationId(eventId, id, app.uid)}`,
        ),
        {
          recipientId: app.uid,
          targetId: eventId,
          targetType: "event_poll",
          noticeId: id,
          type: "event_poll",
          title: "イベントの追加アンケート",
          body: "アプリ内で内容をご確認ください。",
          isRead: false,
          createdAt: stamp(),
        },
      );
    }
    return {ok: true};
  }
  const poll = current.data();
  if (!poll || (!owner && !canRead(poll.audience, currentStatus))) {
    return deny();
  }
  if (input.action === "pollGet") return toPoll(current);
  const responses = ref.collection("pollResponses");
  const answer = responses.doc(uid);
  const open = Date.now() < poll.deadline.toMillis();
  if (!owner && input.action === "pollAnswer") {
    return {
      answers: restoreAnswers((await tx.get(answer)).get("answers")),
      open,
    };
  }
  if (!owner && input.action === "pollRespond" && open) {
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
  const active = all.filter((a) => canRead(poll.audience, a.status));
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
          [{name: app.name, answers: data.get(app.uid)}] :
          [],
      ),
    };
  }
  if (!open) return deny();
  const day = new Date(Date.now() + 9 * 3600_000)
    .toISOString()
    .slice(0, 10);
  const targets = active.filter((app) => !data.has(app.uid));
  const paths = targets.map((app) =>
    db.doc(
      "notifications/poll_reminder_" +
        notificationId(eventId, id, app.uid, day),
    ),
  );
  if (paths.length > 400) {
    throw new HttpsError(
      "resource-exhausted",
      "配信対象は400人以内にしてください。",
    );
  }
  const previous = paths.length ? await tx.getAll(...paths) : [];
  let sent = 0;
  paths.forEach((path, i) => {
    if (previous[i]?.exists) return;
    sent++;
    tx.create(path, {
      recipientId: targets[i].uid,
      targetType: "event_poll",
      targetId: eventId,
      noticeId: id,
      type: "event_poll",
      title: "未回答のアンケートがあります",
      body: "アプリ内で内容をご確認ください。",
      isRead: false,
      createdAt: stamp(),
    });
  });
  return {sent};
}
