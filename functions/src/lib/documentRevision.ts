import {HttpsError} from "firebase-functions/v2/https";

// Keep nanoseconds: two updates can share a millisecond.
export const revisionOf = (doc: FirebaseFirestore.DocumentSnapshot) => {
  const time = doc.updateTime;
  return time ? time.seconds + ":" + time.nanoseconds : null;
};

export const requireRevision = (
  doc: FirebaseFirestore.DocumentSnapshot, expected: unknown,
) => {
  if ((expected ?? null) !== revisionOf(doc)) {
    throw new HttpsError("aborted", "更新があります。最新の内容を確認してください。");
  }
};
