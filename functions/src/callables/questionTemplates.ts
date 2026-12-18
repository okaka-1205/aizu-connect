import {randomUUID} from "node:crypto";
import {FieldValue} from "firebase-admin/firestore";
import {HttpsError, onCall} from "firebase-functions/v2/https";
import {
  activeCallableOptions, activeCreator, verifiedUid,
} from "../lib/activeCallable";
import {
  normalizeApplicationQuestions, validApplicationQuestions,
} from "../applicationLogic";
import {requiredDocumentId} from "../lib/callableValidation";
import {db} from "../lib/firebaseAdmin";
import {prepareQuestions} from "./eventQuestionnaires";

const limit = 30;
const invalid = () => new HttpsError(
  "invalid-argument", "テンプレート名と設問を確認してください。",
);

export const manageQuestionTemplates = onCall(activeCallableOptions, (req) => {
  const uid = verifiedUid(req);
  const input = req.data ?? {};
  const kind = input.kind;
  if (kind !== "application" && kind !== "poll") throw invalid();
  const collection = db.collection(`users/${uid}/questionTemplates`);
  const templates = collection.where("kind", "==", kind).limit(limit);
  return db.runTransaction(async (tx) => {
    await activeCreator(tx, uid);
    if (input.action === "list") {
      const rows = await tx.get(templates);
      return rows.docs.map((doc) => ({
        revision: doc.get("revision") ?? "legacy",
        id: doc.id, name: doc.get("name"), questions: doc.get("questions"),
      })).sort((a, b) => a.name.localeCompare(b.name, "ja"));
    }
    const ref = input.id === undefined ?
      collection.doc() : collection.doc(requiredDocumentId(input.id));
    const current = input.id === undefined ? null : await tx.get(ref);
    if (current && (!current.exists || current.get("kind") !== kind)) {
      throw new HttpsError("not-found", "テンプレートが見つかりません。");
    }
    if (current && input.revision !== (current.get("revision") ?? "legacy")) {
      throw new HttpsError("aborted", "テンプレートが変更されました。");
    }
    if (input.action === "delete" && current) {
      tx.delete(ref);
      return {ok: true};
    }
    const name = typeof input.name === "string" ? input.name.trim() : "";
    const submitted = input.questions;
    if (input.action !== "save" || !name || name.length > 60 ||
      !Array.isArray(submitted) || !submitted.length) throw invalid();
    if (kind === "application" && !validApplicationQuestions(submitted)) {
      throw invalid();
    }
    const questions = kind === "application" ?
      normalizeApplicationQuestions(submitted) : prepareQuestions(submitted);
    const saved = await tx.get(templates);
    if (!current && saved.size >= limit) {
      throw new HttpsError(
        "resource-exhausted", "テンプレートは各種類30件まで保存できます。",
      );
    }
    const duplicate = saved.docs.some((doc) =>
      doc.id !== ref.id && doc.get("name") === name,
    );
    if (duplicate) {
      throw new HttpsError(
        "already-exists", "同じ名前のテンプレートがあります。",
      );
    }
    const revision = randomUUID();
    tx.set(ref, {name, kind, questions, revision,
      updatedAt: FieldValue.serverTimestamp()});
    return {id: ref.id, name, questions, revision};
  });
});
