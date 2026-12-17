import {onCall} from "firebase-functions/v2/https";
import {
  activeCallableOptions,
  activeCreator,
  verifiedUid,
} from "../lib/activeCallable";
import {requiredDocumentId} from "../lib/callableValidation";
import {db} from "../lib/firebaseAdmin";

export const getApplicationReceipt = onCall(
  activeCallableOptions,
  (request) => {
    const uid = verifiedUid(request);
    const eventId = requiredDocumentId(request.data?.eventId);
    return db.runTransaction(async (transaction) => {
      await activeCreator(transaction, uid);
      const record = (
        await transaction.get(
          db.doc(`eventApplications/${eventId}_${uid}`),
        )
      ).data();
      return record?.studentId === uid && record.eventId === eventId ?
        {
          status: record.status,
          answerVersion: record.answerVersion ?? 0,
          lastAnswerRequest: record.lastAnswerRequest ?? null,
        } :
        null;
    });
  },
);
