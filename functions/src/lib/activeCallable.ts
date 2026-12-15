import {CallableRequest, HttpsError} from "firebase-functions/v2/https";
import {db} from "./firebaseAdmin";

export const activeCallableOptions = {
  region: "asia-northeast1",
  enforceAppCheck:
    process.env.FUNCTIONS_EMULATOR !== "true" &&
    (process.env.ENFORCE_CALLABLE_APP_CHECK ??
      process.env.ENFORCE_ADMIN_APP_CHECK) === "true",
};

/**
 * Requires a verified Firebase account before opening a transaction.
 * @param {CallableRequest} request The authenticated request.
 * @return {string} The verified user ID.
 */
export function verifiedUid(request: CallableRequest) {
  if (!request.auth || request.auth.token.email_verified !== true) {
    throw new HttpsError(
      "unauthenticated",
      "メール認証済みのログインが必要です。",
    );
  }
  return request.auth.uid;
}

/**
 * Resolves the active application role for the current transaction.
 * @param {FirebaseFirestore.Transaction} tx The Firestore transaction.
 * @param {string} uid The verified caller ID.
 */
export async function activeCreator(
  tx: FirebaseFirestore.Transaction,
  uid: string,
) {
  const account = (await tx.get(db.doc(`users/${uid}`))).data();
  if (
    account?.status !== "active" ||
    !["student", "organization"].includes(account.role)
  ) {
    throw new HttpsError("permission-denied", "この操作を実行できません。");
  }
  return account;
}
