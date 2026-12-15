import {FieldValue} from "firebase-admin/firestore";
import {HttpsError} from "firebase-functions/v2/https";
import {db} from "../lib/firebaseAdmin";
import {deletionLockRef} from "./resourceLifecycle";

export type StaffRole = "deputy" | "reception" | "communication";

export const operatorRef = (eventId: string, uid: string) =>
  db.doc(`eventStaff/${eventId}/operators/${uid}`);

export const hasStaffRole = async (
  tx: FirebaseFirestore.Transaction,
  eventId: string,
  uid: string,
  role: StaffRole,
) => {
  const assignment = (await tx.get(operatorRef(eventId, uid))).data();
  return assignment?.status === "active" && assignment.role === role;
};

export const liveStaffContext = async (
  tx: FirebaseFirestore.Transaction,
  eventId: string,
  uid: string,
) => {
  const [user, event, userLock, eventLock, assignment] = await tx.getAll(
    db.doc(`users/${uid}`),
    db.doc(`events/${eventId}`),
    deletionLockRef("user", uid),
    deletionLockRef("event", eventId),
    operatorRef(eventId, uid),
  );
  const account = user.data();
  const data = event.data();
  if (
    !account ||
    account.status !== "active" ||
    userLock.exists ||
    !["organization", "student"].includes(account.role) ||
    !data ||
    data.status === "deleting" ||
    eventLock.exists
  ) {
    throw new HttpsError("permission-denied", "この企画を操作できません。");
  }
  const member = assignment.data();
  const role =
    data.createdBy === uid ?
      "owner" :
      member?.status === "active" && member.ownerId === data.createdBy ?
        member.role :
        null;
  return {account, event: data, role};
};

export const recordStaffOperation = (
  tx: FirebaseFirestore.Transaction,
  eventId: string,
  actorId: string,
  action: string,
  targetId: string,
  role: string,
  actorName: string,
  targetName: string,
) => {
  tx.create(db.collection(`eventStaff/${eventId}/history`).doc(), {
    actorId,
    actorName,
    action,
    targetId,
    targetName,
    role,
    at: FieldValue.serverTimestamp(),
  });
};

// A student who already belongs to the chat keeps that independent membership.
export const syncStaffChat = async (
  tx: FirebaseFirestore.Transaction,
  eventId: string,
  uid: string,
  name: string,
  enabled: boolean,
) => {
  const room = db.doc(`chatRooms/event_${eventId}`);
  const ref = room.collection("members").doc(uid);
  const [chat, existing] = await tx.getAll(room, ref);
  if (enabled && !chat.exists) {
    throw new HttpsError(
      "failed-precondition",
      "全体チャットを準備中です。",
    );
  }
  if (enabled && !existing.exists) {
    tx.set(ref, {
      userId: uid,
      role: "communication",
      displayName: name,
      joinedAt: FieldValue.serverTimestamp(),
    });
    tx.update(room, {memberCount: FieldValue.increment(1)});
  } else if (!enabled && existing.data()?.role === "communication") {
    tx.delete(ref);
    if (chat.exists) {
      tx.update(room, {memberCount: FieldValue.increment(-1)});
    }
  }
};
