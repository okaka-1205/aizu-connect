import {requireRevision, revisionOf} from "../lib/documentRevision";
import {createHash} from "node:crypto";
import {FieldPath, FieldValue, Timestamp} from "firebase-admin/firestore";
import {HttpsError} from "firebase-functions/v2/https";
import {requiredDocumentId} from "../lib/callableValidation";
import {parseChatAttachment} from "../lib/chatAttachmentValidation";
import {db} from "../lib/firebaseAdmin";
import {hasStaffRole} from "./eventStaff";
import {readLiveEvent} from "./resourceLifecycle";
import {isCheckInWindowOpen} from "../applicationLogic";
import {
  deliveryHistory, deliveryRecord, deliveryStart,
} from "./deliveryHistory";

type Tx = FirebaseFirestore.Transaction;
type Data = FirebaseFirestore.DocumentData;
type Audience = "confirmed" | "applicants";
type Person = {uid: string; name: string; status: string};
type Context = {
  tx: Tx;
  uid: string;
  actor: Data;
  eventId: string;
  owner: string;
  title: string;
  manager: boolean;
  status: string;
  input: Record<string, unknown>;
};

const denied = () =>
  new HttpsError("permission-denied", "この連絡は利用できません。");
const invalid = () =>
  new HttpsError("invalid-argument", "連絡内容を確認してください。");
const now = () => FieldValue.serverTimestamp();
const notices = (eventId: string) =>
  db.collection(`events/${eventId}/contactNotices`);
const inquiries = (eventId: string) =>
  db.collection(`events/${eventId}/contactInquiries`);
const hash = (...values: unknown[]) =>
  createHash("sha256").update(JSON.stringify(values)).digest("hex");

export const inAudience = (audience: unknown, status: unknown) => {
  if (audience !== "confirmed" && audience !== "applicants") {
    return false;
  }
  return (
    status === "confirmed" ||
    status === "attended" ||
    (audience === "applicants" &&
      (status === "pending" || status === "waitlisted"))
  );
};

const messageText = (value: unknown) => {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.trim().length > 2000
  ) {
    throw invalid();
  }
  return value.trim();
};

const people = async ({
  tx,
  eventId,
  owner,
}: Context): Promise<Person[]> => {
  const snapshot = await tx.get(
    db
      .collection("eventApplications")
      .where("eventId", "==", eventId)
      .select("studentId", "studentName", "status", "organizationId"),
  );
  return snapshot.docs.flatMap((doc) => {
    const item = doc.data();
    if (
      item.organizationId !== owner ||
      doc.id !== `${eventId}_${item.studentId}` ||
      !inAudience("applicants", item.status)
    ) {
      return [];
    }
    return [
      {
        uid: String(item.studentId),
        name: String(item.studentName || "参加者"),
        status: String(item.status),
      },
    ];
  });
};

const audienceInfo = (audience: Audience, participants: Person[]) => {
  const ids = participants
    .filter((p) => inAudience(audience, p.status))
    .map((p) => p.uid)
    .sort();
  return {count: ids.length, token: hash(audience, ids)};
};

const context = async (
  tx: Tx,
  uid: string,
  input: Record<string, unknown>,
): Promise<Context> => {
  const eventId = requiredDocumentId(input.eventId);
  const event = await readLiveEvent(tx, eventId, "published");
  const actor = (await tx.get(db.doc(`users/${uid}`))).data();
  if (
    !event ||
    !actor ||
    actor.status !== "active" ||
    !["student", "organization"].includes(actor.role)
  ) {
    throw denied();
  }
  const owner = String(event.get("createdBy"));
  const manager =
    owner === uid ||
    (await hasStaffRole(tx, eventId, uid, "communication"));
  if (!manager && actor.role !== "student") throw denied();
  const app = actor.role !== "student" ?
    null :
    (
      await tx.get(db.doc(`eventApplications/${eventId}_${uid}`))
    ).data();
  const status =
    app?.studentId === uid &&
    app.eventId === eventId &&
    app.organizationId === owner ?
      String(app.status) :
      "";
  return {
    tx,
    uid,
    input,
    eventId,
    owner,
    actor,
    manager,
    status,
    title: String(event.get("title")),
  };
};

const organizationTasks = async (ctx: Context) => {
  const {tx, uid, owner, eventId, input} = ctx;
  if (uid !== owner) throw denied();
  const event = await tx.get(db.doc(`events/${eventId}`));
  const first = !input.after;
  let query = inquiries(eventId).orderBy("updatedAt", "desc")
    .orderBy(FieldPath.documentId(), "desc").limit(31);
  if (!first) {
    const {seconds, nanoseconds, id} = Object(input.after);
    if (!Number.isSafeInteger(seconds) || seconds < -62135596800 ||
        seconds > 253402300799 || !Number.isInteger(nanoseconds) ||
        nanoseconds < 0 || nanoseconds >= 1e9) throw invalid();
    query = query.startAfter(
      new Timestamp(seconds, nanoseconds), requiredDocumentId(id),
    );
  }
  const inWindow = first && isCheckInWindowOpen(
    event.get("status"), event.get("startAt")?.toMillis(),
    event.get("endAt")?.toMillis(), Date.now(),
  );
  const [page, count] = await Promise.all([
    tx.get(query),
    inWindow ? tx.get(db.collection("eventApplications")
      .where("eventId", "==", eventId)
      .where("organizationId", "==", uid)
      .where("status", "==", "confirmed").count()) : null,
  ]);
  const rows = page.docs.slice(0, 30);
  const waiting = await Promise.all(rows.map(async (thread) => {
    const status = thread.get("awaitingOrganizer");
    if (thread.get("resolved") === true || status === false) return null;
    if (status !== true) {
      const last = await tx.get(thread.ref.collection("messages")
        .orderBy("createdAt", "desc").orderBy(FieldPath.documentId(), "desc")
        .limit(1).select("fromOrganizer"));
      if (last.docs[0]?.get("fromOrganizer") !== false) return null;
    }
    const [byStudent, byOwner] = await tx.getAll(
      db.doc(`userBlocks/${thread.id}_${owner}`),
      db.doc(`userBlocks/${owner}_${thread.id}`),
    );
    if (byStudent.exists || byOwner.exists) return null;
    return {
      id: thread.id, name: thread.get("name"),
      updatedAt: thread.get("updatedAt").toMillis(),
    };
  }));
  const last = rows[rows.length - 1];
  const timestamp = last?.get("updatedAt") as Timestamp | undefined;
  return {
    waiting: waiting.filter((item) => item !== null),
    next: page.size > 30 && timestamp ?
      {
        id: last.id, seconds: timestamp.seconds,
        nanoseconds: timestamp.nanoseconds,
      } :
      null,
    checkInPending: count?.data().count ?? null,
  };
};

const inquiry = async (ctx: Context, action: string) => {
  const {tx, uid, eventId, owner, actor, input} = ctx;
  const personal = input.personal === true;
  if (personal && (actor.role !== "student" || owner === uid)) throw denied();
  const manager = ctx.manager && !personal;
  const own = inquiries(eventId).doc(uid);
  if (action === "inquiries") {
    const toThread = (doc: FirebaseFirestore.DocumentSnapshot) => ({
      id: doc.id,
      name: doc.get("name"),
      resolved: doc.get("resolved") === true,
      updatedAt: doc.get("updatedAt")?.toMillis() ?? null,
    });
    if (!manager) {
      const thread = await tx.get(own);
      return {threads: thread.exists ? [toThread(thread)] : [], next: null};
    }
    const search = typeof input.search === "string" ?
      input.search.normalize("NFKC").trim().toLocaleLowerCase("ja") : "";
    if (search.length > 120) throw invalid();
    const list = inquiries(eventId).orderBy("updatedAt", "desc")
      .orderBy(FieldPath.documentId(), "desc").limit(101);
    let page = list;
    if (input.after != null) {
      const {seconds, nanoseconds, id} = Object(input.after);
      if (!Number.isSafeInteger(seconds) || seconds < -62135596800 ||
        seconds > 253402300799 || !Number.isInteger(nanoseconds) ||
        nanoseconds < 0 || nanoseconds >= 1e9) {
        throw invalid();
      }
      page = page.startAfter(
        new Timestamp(seconds, nanoseconds), requiredDocumentId(id),
      );
    }
    const result = await tx.get(page);
    const last = result.docs[99];
    const date = last?.get("updatedAt") as Timestamp | undefined;
    return {
      threads: result.docs.slice(0, 100).map(toThread).filter((thread) =>
        (!input.unresolved || !thread.resolved) &&
        String(thread.name).normalize("NFKC").toLocaleLowerCase("ja")
          .includes(search),
      ),
      next: result.size > 100 && date ? {
        seconds: date.seconds, nanoseconds: date.nanoseconds, id: last.id,
      } : null,
    };
  }
  const target = manager ? requiredDocumentId(input.targetId) : uid;
  const ref = inquiries(eventId).doc(target);
  const [thread, blockedByStudent, blockedByOrganizer] =
    await tx.getAll(
      ref,
      db.doc(`userBlocks/${target}_${owner}`),
      db.doc(`userBlocks/${owner}_${target}`),
    );
  if (manager && !thread.exists) {
    throw new HttpsError("not-found", "この問い合わせは削除されました。");
  }
  const messages = ref.collection("messages");
  if (action === "inquiryPage") {
    const ordered = messages.orderBy("createdAt", "desc")
      .orderBy(FieldPath.documentId(), "desc");
    const direction = input.after ? "newer" : "older";
    if (input.after && (input.before || input.messageId)) throw invalid();
    const cursorId = input.after || input.before;
    const cursor = cursorId ?
      await tx.get(messages.doc(requiredDocumentId(cursorId))) : null;
    if (cursor && !cursor.exists) throw invalid();
    const focus = !cursor && input.messageId ?
      await tx.get(messages.doc(requiredDocumentId(input.messageId))) : null;
    const olderLimit = focus?.exists ? 50 : 100;
    const newerLimit = focus?.exists ? 50 : 100;
    const olderPage = direction === "newer" ? null : await tx.get((
      cursor ? ordered.startAfter(cursor) :
        focus?.exists ? ordered.startAt(focus) : ordered
    ).limit(olderLimit + 1));
    const newerCursor = direction === "newer" ? cursor : focus;
    const newerPage = newerCursor?.exists ?
      await tx.get(ordered.endBefore(newerCursor).limitToLast(newerLimit + 1)) :
      null;
    const older = olderPage?.docs.slice(0, olderLimit).reverse() ?? [];
    const newer = newerPage?.docs.slice(-newerLimit).reverse() ?? [];
    const toReply = (d: FirebaseFirestore.DocumentSnapshot) => ({
      id: d.id, text: d.get("text"), fromOrganizer: d.get("fromOrganizer"),
      createdAt: d.get("createdAt")?.toMillis() ?? null,
    });
    return {
      title: ctx.title,
      thread: manager ? {id: thread.id, name: thread.get("name"),
        resolved: thread.get("resolved") === true,
        updatedAt: thread.get("updatedAt")?.toMillis() ?? null} : null,
      startAt: (await tx.get(db.doc("events/" + eventId)))
        .get("startAt")?.toMillis() ?? null,
      revision: revisionOf(thread),
      canBlock: !manager || uid === owner,
      replies: [...older, ...newer].map(toReply),
      next: olderPage && olderPage.size > olderLimit ? older[0].id : null,
      nextNewer: newerPage && newerPage.size > newerLimit ?
        newer[newer.length - 1].id : null,
      focus: focus?.exists ? toReply(focus) : null,
    };
  }
  if (action === "inquiryHistory") {
    const page = await tx.get(
      messages.orderBy("createdAt", "desc").limit(100),
    );
    return page.docs.reverse().map((d) => ({
      id: d.id,
      text: d.get("text"),
      fromOrganizer: d.get("fromOrganizer"),
    }));
  }
  if (action === "resolve") {
    if (!manager || typeof input.resolved !== "boolean") throw denied();
    requireRevision(thread, input.revision);
    tx.update(ref, {resolved: input.resolved, updatedAt: now()});
    return {ok: true};
  }
  if (action === "blockInquiry") {
    if (!thread.exists) throw denied();
    const blockedId = manager ? target : owner;
    const blockerId = manager ? owner : uid;
    if (manager && uid !== owner) throw denied();
    const block = db.doc(`userBlocks/${blockerId}_${blockedId}`);
    tx.set(block, {blockerId, blockedId, createdAt: now()});
    return {ok: true};
  }
  if (action === "reportInquiry") {
    const message = await tx.get(
      messages.doc(requiredDocumentId(input.messageId)),
    );
    if (
      !thread.exists ||
      !message.exists ||
      message.get("senderId") === uid
    ) {
      throw denied();
    }
    const id = hash(eventId, target, message.id, uid);
    const report = db.doc(`reports/inquiry_${id}`);
    if ((await tx.get(report)).exists) return {ok: true};
    tx.create(report, {
      reporterId: uid,
      targetType: "message",
      targetId: message.id,
      targetTitle: `イベント「${ctx.title}」の個別連絡`.slice(0, 200),
      reason: "迷惑行為・スパム",
      description: messageText(input.reason).slice(0, 1000),
      sourceEventId: eventId,
      sourceInquiryId: target,
      status: "submitted",
      createdAt: now(),
    });
    return {ok: true};
  }
  if (
    action !== "inquirySend" ||
    blockedByStudent.exists ||
    blockedByOrganizer.exists
  ) {
    throw denied();
  }
  const text = messageText(input.text);
  const messageId = hash(
    uid,
    requiredDocumentId(input.requestId),
  ).slice(0, 48);
  const message = messages.doc(messageId);
  const notification = db.doc(`notifications/inquiry_${messageId}`);
  const [previous, delivered] = await tx.getAll(message, notification);
  if (previous.exists && previous.get("text") === text) return {ok: true};
  if (previous.exists || delivered.exists) {
    throw new HttpsError(
      "failed-precondition",
      "先ほどの内容は送信済みです。履歴を確認してから変更後の内容を送信してください。",
    );
  }
  tx.set(
    ref,
    {
      studentId: target,
      name: thread.get("name") ?? String(actor.displayName),
      resolved: false,
      awaitingOrganizer: !manager,
      updatedAt: now(),
    },
    {merge: true},
  );
  tx.create(message, {
    text,
    fromOrganizer: manager,
    createdAt: now(),
    senderId: uid,
  });
  tx.create(notification, {
    recipientId: manager ? target : owner,
    type: "event_inquiry",
    targetType: "event_inquiry",
    targetId: eventId,
    inquiryMessageId: messageId,
    ...(manager ? {inquiryReply: true} :
      {inquiryThreadId: target, eventTitle: ctx.title}),
    title: manager ?
      "主催者から返信が届きました" :
      "イベントへの問い合わせ",
    body: "アプリ内で内容を確認できます。",
    isRead: false,
    createdAt: now(),
  });
  return {ok: true};
};

/**
 * Runs event contact operations after resolving the caller’s role.
 * @param {string} uid The verified caller ID.
 * @param {object} input The operation and its parameters.
 */
export async function handleEventContact(
  uid: string,
  input: Record<string, unknown>,
) {
  return db.runTransaction(async (tx) => {
    const resolved = await context(tx, uid, input);
    const ctx = input.personal === true && ["list", "attachment", "confirm",
      "publish", "remind"].includes(String(input.action)) ?
      {...resolved, manager: false} : resolved;
    switch (input.action) {
    case "list":
      return readNotices(ctx);
    case "publishStatus": {
      if (!ctx.manager) throw denied();
      const key = requiredDocumentId(input.requestId);
      const saved = await tx.get(notices(ctx.eventId).doc(hash(uid, key)));
      return saved.exists ? {
        text: saved.get("text"), count: saved.get("count"),
        audience: saved.get("audience"),
        fileName: saved.get("attachment")?.name ?? null,
      } : null;
    }
    case "publish":
      return publish(ctx);
    case "attachment":
    case "confirm":
    case "remind":
      return updateNotice(ctx, input.action);
    case "organizationTasks":
      return organizationTasks(ctx);
    case "inquiries":
    case "inquiryPage":
    case "inquiryHistory":
    case "inquirySend":
    case "reportInquiry":
    case "blockInquiry":
    case "resolve":
      return inquiry(ctx, input.action);
    default:
      throw invalid();
    }
  });
}

const selectedNotice = async (ctx: Context) => {
  const id = requiredDocumentId(ctx.input.noticeId);
  const doc = await ctx.tx.get(notices(ctx.eventId).doc(id));
  if (
    !doc.exists ||
    (!ctx.manager && !inAudience(doc.get("audience"), ctx.status))
  ) {
    throw denied();
  }
  return doc;
};

const readNotices = async (ctx: Context) => {
  const {tx, uid, manager, eventId, status, input} = ctx;
  const roster = manager ? await people(ctx) : [];
  const collection = notices(eventId);
  let query = collection.orderBy("createdAt", "desc")
    .orderBy(FieldPath.documentId(), "desc").limit(11);
  if (input.afterNotice) {
    const cursor = await tx.get(
      collection.doc(requiredDocumentId(input.afterNotice)),
    );
    if (!cursor.exists) throw invalid();
    query = query.startAfter(cursor);
  }
  const direct = input.noticeId ? await selectedNotice(ctx) : null;
  const docs = direct ? [direct] : (await tx.get(query)).docs;
  const nextNotice = docs.length > 10 ? docs[9].id : null;
  const visible = docs.slice(0, 10).filter(
    (item) => manager || inAudience(item.get("audience"), status),
  );
  const history = await Promise.all(
    visible.map(async (doc) => {
      const post = doc.data()!;
      const item = {
        id: doc.id,
        text: post.text,
        audience: post.audience,
        important: post.important,
        requiresAck: post.requiresAck,
        canConfirm: inAudience(post.audience, status),
        attachment: post.attachment ?? null,
        createdAt: post.createdAt.toMillis(),
      };
      if (!post.requiresAck) return item;
      const confirmations = doc.ref.collection("noticeConfirmations");
      if (!manager) {
        const receipt = await tx.get(confirmations.doc(uid));
        return {...item, confirmed: receipt.exists};
      }
      const targets = roster.filter((p) =>
        inAudience(post.audience, p.status),
      ).sort((a, b) => a.uid < b.uid ? -1 : a.uid === b.uid ? 0 : 1);
      const after = direct && input.afterPerson ?
        requiredDocumentId(input.afterPerson) : "";
      const remaining = targets.filter((p) => p.uid > after);
      const page = remaining.slice(0, 50);
      const receipts = page.length ? await tx.getAll(
        ...page.map((person) => confirmations.doc(person.uid)),
      ) : [];
      const own = receipts.find((r) => r.id === uid);
      const confirmed = own?.exists ?? (item.canConfirm &&
        (await tx.get(confirmations.doc(uid))).exists);
      const pending = page.filter((_, i) => !receipts[i].exists)
        .map((p) => p.name);
      return {
        ...item, pending, checked: page.length,
        nextPerson: remaining.length > page.length ? page[49].uid : null,
        confirmed,
        count: targets.length,
        remindedToday: post.remindedDay === dayKey(),
      };
    }),
  );
  return {
    title: ctx.title,
    manager,
    history, nextNotice,
    audiences: manager ?
      {
        confirmed: audienceInfo("confirmed", roster),
        applicants: audienceInfo("applicants", roster),
      } :
      null,
  };
};

const dayKey = () =>
  new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);

const queueDelivery = (
  ctx: Context,
  ref: FirebaseFirestore.DocumentReference,
  roster: Person[],
  reminder: boolean,
  audience: Audience,
  requiresAck: boolean,
) => {
  const round = reminder ? dayKey() : "initial";
  const kind = reminder ? "noticeReminder" : "notice";
  const history = deliveryRecord(ctx.eventId, kind, ref.id, round);
  ctx.tx.create(history, {
    ...deliveryStart(kind, ref.id, audience, roster.length),
    remainingJobs: Math.ceil(roster.length / 100), requiresAck,
  });
  for (let i = 0; i < roster.length; i += 100) {
    const job = ref.collection("noticeDeliveries").doc(`${round}_${i}`);
    ctx.tx.create(job, {
      recipients: roster.slice(i, i + 100).map((p) => p.uid),
      historyId: history.id,
      reminder,
      createdAt: now(),
    });
  }
};

const publish = async (ctx: Context) => {
  const {tx, eventId, uid, input} = ctx;
  if (!ctx.manager) throw denied();
  const {audience, important, requiresAck} = input;
  if (
    (audience !== "confirmed" && audience !== "applicants") ||
    typeof important !== "boolean" ||
    typeof requiresAck !== "boolean" ||
    (requiresAck && !important)
  ) {
    throw invalid();
  }
  const text = messageText(input.text);
  const requestId = requiredDocumentId(input.requestId);
  const ref = notices(eventId).doc(hash(uid, requestId));
  const file =
    input.file == null ?
      null :
      parseChatAttachment({
        ...Object(input.file),
        requestId,
        roomId: eventId,
        expectedUserId: uid,
      });
  // Separate private binary document, retrieved with a fresh access check.
  if (file && file.bytes.length > 900 * 1024) {
    throw new HttpsError("invalid-argument", "添付は900KB以内です。");
  }
  const signature = hash(
    text,
    audience,
    important,
    requiresAck,
    file?.fingerprint,
  );
  const existing = await tx.get(ref);
  if (existing.exists) {
    if (existing.get("signature") !== signature) {
      throw new HttpsError("already-exists", "別の内容で送信済みです。");
    }
    return {noticeId: ref.id, count: existing.get("count")};
  }
  const targets = (await people(ctx)).filter((p) =>
    inAudience(audience, p.status),
  );
  if (
    !targets.length ||
    audienceInfo(audience, targets).token !== input.token
  ) {
    throw new HttpsError(
      "failed-precondition",
      "送信先が変わりました。再読込して人数を確認してください。",
    );
  }
  tx.create(ref, {
    text,
    audience,
    important,
    requiresAck,
    signature,
    count: targets.length,
    createdAt: now(),
    attachment: file ? {name: file.name, type: file.contentType} : null,
  });
  if (file) {
    tx.create(ref.collection("files").doc("attachment"), {
      bytes: file.bytes,
    });
  }
  queueDelivery(ctx, ref, targets, false, audience, requiresAck);
  return {noticeId: ref.id, count: targets.length};
};

const updateNotice = async (ctx: Context, action: string) => {
  const {tx, uid, manager} = ctx;
  const post = await selectedNotice(ctx);
  if (action === "attachment") {
    const file = await tx.get(
      post.ref.collection("files").doc("attachment"),
    );
    if (!file.exists) throw denied();
    return {content: file.get("bytes").toString("base64")};
  }
  if (!post.get("requiresAck")) throw denied();
  const receipts = post.ref.collection("noticeConfirmations");
  if (action === "confirm" && inAudience(post.get("audience"), ctx.status)) {
    const receipt = await tx.get(receipts.doc(uid));
    if (!receipt.exists) {
      tx.create(receipt.ref, {userId: uid, confirmedAt: now()});
    }
    return {confirmed: true};
  }
  if (action !== "remind" || !manager) throw denied();
  if (post.get("remindedDay") === dayKey()) return {count: 0};
  const done = new Set(
    (await tx.get(receipts.select())).docs.map((d) => d.id),
  );
  const targets = (await people(ctx)).filter(
    (p) =>
      inAudience(post.get("audience"), p.status) && !done.has(p.uid),
  );
  if (targets.length) {
    tx.update(post.ref, {remindedDay: dayKey()});
    queueDelivery(ctx, post.ref, targets, true, post.get("audience"), true);
  }
  return {count: targets.length};
};

const noticeRecipient = async (
  tx: Tx,
  eventId: string,
  noticeId: string,
  userId: string,
  reminder: boolean,
) => {
  const event = await readLiveEvent(tx, eventId, "published");
  if (!event) return null;
  const post = notices(eventId).doc(noticeId);
  const [notice, app, actor, preferences, mute, block, receipt] =
    await tx.getAll(
      post,
      db.doc(`eventApplications/${eventId}_${userId}`),
      db.doc(`users/${userId}`),
      db.doc(`notificationPreferences/${userId}`),
      db.doc(`chatPreferences/event_${eventId}_${userId}`),
      db.doc(`userBlocks/${userId}_${event.get("createdBy")}`),
      post.collection("noticeConfirmations").doc(userId),
    );
  if (
    !notice.exists ||
    !app.exists ||
    !inAudience(notice.get("audience"), app.get("status")) ||
    app.get("studentId") !== userId ||
    app.get("eventId") !== eventId ||
    app.get("organizationId") !== event.get("createdBy") ||
    actor.data()?.status !== "active" ||
    actor.data()?.role !== "student" ||
    preferences.data()?.chatMessages === false ||
    mute.data()?.muted ||
    block.exists ||
    (reminder && receipt.exists)
  ) {
    return null;
  }
  return notice;
};

/**
 * Rechecks the private thread and block status before sending a reply push.
 * @param {FirebaseFirestore.Transaction} tx Notification claim transaction.
 * @param {unknown} eventId Event ID.
 * @param {unknown} messageId Reply ID.
 * @param {string} uid Reply recipient.
 * @return {Promise<boolean>} Whether the reply is still available to the user.
 */
export async function canReceiveInquiryReplyPush(
  tx: Tx, eventId: unknown, messageId: unknown, uid: string,
): Promise<boolean> {
  if (typeof eventId !== "string" || typeof messageId !== "string" ||
    !eventId || !messageId ||
    eventId.includes("/") || messageId.includes("/")) {
    return false;
  }
  const event = await readLiveEvent(tx, eventId, "published");
  const owner = event?.get("createdBy");
  if (typeof owner !== "string" || owner === uid) return false;
  const thread = inquiries(eventId).doc(uid);
  const [current, reply, blockedByStudent, blockedByOrganizer] =
    await tx.getAll(
      thread,
      thread.collection("messages").doc(messageId),
      db.doc(`userBlocks/${uid}_${owner}`),
      db.doc(`userBlocks/${owner}_${uid}`),
    );
  return current.get("studentId") === uid &&
    reply.get("fromOrganizer") === true &&
    !blockedByStudent.exists && !blockedByOrganizer.exists;
}

export const canReceiveNotice = (
  eventId: string,
  noticeId: string,
  userId: string,
  reminder = false,
): Promise<boolean> =>
  db.runTransaction(async (tx) => {
    const notice = await noticeRecipient(
      tx,
      eventId,
      noticeId,
      userId,
      reminder,
    );
    return notice?.get("important") === true;
  });

export const dispatchNotice = async (
  eventId: string,
  noticeId: string,
  jobId: string,
) => {
  const ref = notices(eventId)
    .doc(noticeId)
    .collection("noticeDeliveries")
    .doc(jobId);
  const job = (await ref.get()).data();
  if (!job || !Array.isArray(job.recipients)) return false;
  const reminder = job.reminder === true;
  const history = typeof job.historyId === "string" ?
    deliveryHistory(eventId).doc(job.historyId) : null;
  const deliver = async (recipientId: string) =>
    db.runTransaction(async (tx) => {
      const id = hash(eventId, noticeId, jobId, recipientId);
      const target = db.doc(`notifications/notice_${id}`);
      if ((await tx.get(target)).exists) return;
      const post = await noticeRecipient(
        tx,
        eventId,
        noticeId,
        recipientId,
        reminder,
      );
      if (!post) return;
      const important = post.get("important") === true;
      if (history) tx.update(history, {sent: FieldValue.increment(1)});
      tx.create(target, {
        recipientId,
        type: important ? "important_notice" : "event_notice",
        targetType: "event_notice",
        targetId: eventId,
        noticeId,
        reminder,
        title: important ? "主催者からの重要連絡" : "主催者からの連絡",
        body: reminder ?
          "未確認の案内をご確認ください。" :
          "イベントの案内が届きました。",
        isRead: false,
        createdAt: now(),
      });
    });
  try {
    for (let i = 0; i < job.recipients.length; i += 10) {
      await Promise.all(job.recipients.slice(i, i + 10).map(deliver));
    }
  } catch (error) {
    if (history) {
      await db.runTransaction(async (tx) => {
        if ((await tx.get(ref)).exists) {
          tx.update(history, {state: "retrying"});
        }
      });
    }
    throw error;
  }
  await db.runTransaction(async (tx) => {
    if (!(await tx.get(ref)).exists) return;
    if (history) {
      const row = await tx.get(history);
      const remainingJobs = Math.max(0, (row.get("remainingJobs") ?? 1) - 1);
      tx.update(history, {
        remainingJobs, ...(remainingJobs === 0 && {state: "complete"}),
      });
    }
    tx.delete(ref);
  });
  return true;
};
