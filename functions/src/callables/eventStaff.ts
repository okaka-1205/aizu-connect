import {randomUUID} from "node:crypto";
import {FieldPath, FieldValue, Timestamp} from "firebase-admin/firestore";
import {
  CallableRequest,
  HttpsError,
  onCall,
} from "firebase-functions/v2/https";
import {requiredDocumentId} from "../lib/callableValidation";
import {db} from "../lib/firebaseAdmin";
import {
  liveStaffContext,
  operatorRef,
  recordStaffOperation,
  syncStaffChat,
} from "../services/eventStaff";
import {deletionLockRef} from "../services/resourceLifecycle";

const config = {
  region: "asia-northeast1",
  invoker: "public" as const,
  enforceAppCheck:
    process.env.FUNCTIONS_EMULATOR !== "true" &&
    (process.env.ENFORCE_CALLABLE_APP_CHECK ??
      process.env.ENFORCE_ADMIN_APP_CHECK) === "true",
};
const requestScope = (request: CallableRequest) => {
  if (!request.auth || request.auth.token.email_verified !== true) {
    throw new HttpsError("unauthenticated", "メール認証が必要です。");
  }
  return {
    uid: request.auth.uid,
    eventId: requiredDocumentId(request.data?.eventId),
  };
};

export const manageEventStaff = onCall(config, async (request) => {
  const {uid, eventId} = requestScope(request);
  const {action, role, invitationId} = request.data;
  const targetId = requiredDocumentId(request.data?.targetId);
  const self = action === "accept" || action === "decline";
  const granting = action === "invite" || action === "change";
  if (
    (!self && !granting && action !== "revoke") ||
    (granting && !["deputy", "reception", "communication"].includes(role))
  ) {
    throw new HttpsError("invalid-argument", "操作を確認してください。");
  }
  await db.runTransaction(async (tx) => {
    const ctx = await liveStaffContext(tx, eventId, uid);
    const ownerId = ctx.event.createdBy;
    if (
      ownerId === targetId ||
      (self ? targetId !== uid : ownerId !== uid)
    ) {
      throw new HttpsError(
        "permission-denied",
        "操作する権限がありません。",
      );
    }
    const ref = operatorRef(eventId, targetId);
    const [assignment, account, lock] = await tx.getAll(
      ref,
      db.doc(`users/${targetId}`),
      deletionLockRef("user", targetId),
    );
    const member = assignment.data();
    const target = account.data();
    if (
      action !== "revoke" &&
      (target?.status !== "active" ||
        lock.exists ||
        !["student", "organization"].includes(target.role))
    ) {
      throw new HttpsError(
        "failed-precondition",
        "このIDは利用できません。",
      );
    }
    if (
      action === "invite" ?
        member && member.status !== "revoked" :
        !member ||
          member.ownerId !== ownerId ||
          member.invitationId !== invitationId ||
          member.status === "revoked" ||
          (self && member.status !== "invited")
    ) {
      throw new HttpsError(
        "failed-precondition",
        "招待状況が変わりました。",
      );
    }
    // Replacing a role drops all old rights until the new role is accepted.
    const nextRole = granting ? role : member?.role;
    const status = granting ?
      "invited" :
      action === "accept" ?
        "active" :
        "revoked";
    const name =
      status === "active" ? String(target?.displayName ?? "") : "";
    if (member?.role === "communication" || nextRole === "communication") {
      await syncStaffChat(
        tx,
        eventId,
        targetId,
        name,
        status === "active" && nextRole === "communication",
      );
    }
    tx.set(ref, {
      uid: targetId,
      eventId,
      ownerId,
      status,
      role: nextRole,
      eventTitle: ctx.event.title,
      organizationName: ctx.event.organizationName,
      name,
      invitationId: granting ? randomUUID() : invitationId,
      updatedAt: FieldValue.serverTimestamp(),
    });
    recordStaffOperation(
      tx,
      eventId,
      uid,
      action,
      targetId,
      nextRole,
      ctx.account.displayName,
      name || member?.name || targetId,
    );
  });
  return {ok: true};
});

export const getStaffRoster = onCall(config, async (request) => {
  const {uid, eventId} = requestScope(request);
  const cursor = request.data.after;
  return db.runTransaction(async (tx) => {
    const {role, event} = await liveStaffContext(tx, eventId, uid);
    if (!["deputy", "reception"].includes(role)) {
      throw new HttpsError("permission-denied", "名簿を確認できません。");
    }
    let roster = db
      .collection("eventApplications")
      .where("eventId", "==", eventId)
      .orderBy(FieldPath.documentId())
      .limit(51);
    if (cursor) roster = roster.startAfter(applicationId(cursor));
    const page = await tx.get(roster);
    const rows = page.docs.slice(0, 50).map((doc) => {
      const data = doc.data();
      // Do not spread application documents. Reception never receives answers.
      const basic = {
        id: doc.id,
        studentName: data.studentName,
        status: data.status,
      };
      if (role === "reception") return basic;
      const allowed = new Set<string>(
        (event.applicationQuestions ?? [])
          .filter(
            (q: {containsSensitiveInfo?: boolean}) =>
              !q.containsSensitiveInfo,
          )
          .map((q: {id: string}) => q.id),
      );
      const answers = (data.answers ?? []).filter(
        (a: {questionId: string; containsSensitiveInfo?: boolean}) =>
          !a.containsSensitiveInfo && allowed.has(a.questionId),
      );
      return {...basic, answers};
    });
    return {rows, hasMore: page.size > 50, role};
  });
});

const applicationId = (value: unknown) => {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,330}$/.test(value)) {
    throw new HttpsError("invalid-argument", "申込IDを確認してください。");
  }
  return value;
};

export const updateEventParticipants = onCall(config, async (request) => {
  const {uid, eventId} = requestScope(request);
  const {ids, status} = request.data;
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > 75 ||
    !["confirmed", "rejected", "attended", "absent"].includes(status)
  ) {
    throw new HttpsError("invalid-argument", "対象を確認してください。");
  }
  const unique = [...new Set(ids.map(applicationId))];
  const attendance = status === "attended" || status === "absent";
  return db.runTransaction(async (tx) => {
    const {event, account, role} = await liveStaffContext(tx, eventId, uid);
    if (
      role !== "owner" &&
      role !== (attendance ? "reception" : "deputy")
    ) {
      throw new HttpsError(
        "permission-denied",
        "変更する権限がありません。",
      );
    }
    if (
      event.status === "cancelled" ||
      (attendance &&
        (event.status !== "published" ||
          !(event.startAt instanceof Timestamp) ||
          event.startAt.toMillis() > Date.now() + 3 * 3600_000))
    ) {
      throw new HttpsError("failed-precondition", "現在は変更できません。");
    }
    const applications = await tx.getAll(
      ...unique.map((id) => db.doc(`eventApplications/${id}`)),
    );
    let updated = 0;
    for (const application of applications) {
      const data = application.data();
      if (
        !data ||
        data.eventId !== eventId ||
        data.organizationId !== event.createdBy
      ) {
        continue;
      }
      const allowed = attendance ?
        data.status === "confirmed" :
        data.status === "pending" ||
          (status === "rejected" && data.status === "waitlisted");
      if (!allowed) continue;
      tx.update(application.ref, {status});
      recordStaffOperation(
        tx,
        eventId,
        uid,
        status,
        application.id,
        role,
        account.displayName,
        data.studentName,
      );
      updated++;
    }
    return {updated, skipped: unique.length - updated};
  });
});
