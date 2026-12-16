import {FieldValue} from "firebase-admin/firestore";
import {onDocumentCreated} from "firebase-functions/v2/firestore";
import {HttpsError, onCall} from "firebase-functions/v2/https";
import {
  activeCallableOptions,
  activeCreator,
  verifiedUid,
} from "../lib/activeCallable";
import {requiredDocumentId} from "../lib/callableValidation";
import {db} from "../lib/firebaseAdmin";
import {readLiveApplication} from "../services/resourceLifecycle";
import {
  fillAvailableCapacity,
  releaseApplicationCapacity,
} from "../services/applicationCapacity";

const audience = ["pending", "waitlisted", "confirmed"];
export const syncApprovedEventChange = onDocumentCreated(
  {
    document: "eventChanges/{changeId}",
    retry: true,
    region: "asia-northeast1",
    timeoutSeconds: 540,
  },
  async (message) => {
    const change = message.data?.data();
    if (!change) return;
    const changeId = message.params.changeId;
    if (change.fillWaitlist === true) {
      await fillAvailableCapacity(change.eventId);
    }
    const applications = await db
      .collection("eventApplications")
      .where("eventId", "==", change.eventId)
      .select()
      .get();
    for (let offset = 0; offset < applications.size; offset += 12) {
      await Promise.all(
        applications.docs.slice(offset, offset + 12).map((application) =>
          db.runTransaction(async (tx) => {
            const context = await readLiveApplication(tx, application.id);
            const record = context?.application.data();
            const event = context?.event.data();
            if (
              !context ||
              !record ||
              !event ||
              event.status !== "published" ||
              event.revision < change.revision ||
              (record.submittedEventRevision ?? 0) >= change.revision ||
              (record.createdAt && change.createdAt &&
                record.createdAt.toMillis() > change.createdAt.toMillis()) ||
              !audience.includes(record.status)
            ) {
              return;
            }
            const ref = db.doc(
              `notifications/event_change_${changeId}_${record.studentId}`,
            );
            if ((await tx.get(ref)).exists) return;
            const displayedRevision = record.eventRevision ?? 0;
            const lastImportantRevision = record.latestChangeImportant ?
              record.latestChangeRevision ?? displayedRevision : 0;
            const update: FirebaseFirestore.UpdateData<
              FirebaseFirestore.DocumentData
            > = {};
            if (change.revision > displayedRevision) {
              Object.assign(update, {
                eventTitle: change.title,
                eventStartAt: change.startAt,
                eventEndAt: change.endAt,
                eventRevision: change.revision,
              });
            }
            if (change.important ? change.revision > lastImportantRevision :
              !lastImportantRevision && change.revision > displayedRevision) {
              Object.assign(update, {
                latestChangeId: changeId,
                latestChangeRevision: change.revision,
                latestChangeSummary: change.changes,
                latestChangeImportant: change.important,
                changeResponse: FieldValue.delete(),
                changeRespondedAt: FieldValue.delete(),
              });
            }
            if (Object.keys(update).length) {
              tx.update(context.application.ref, update);
            }
            tx.create(ref, {
              recipientId: record.studentId,
              type: "event_changed",
              targetType: "application",
              targetId: application.id,
              title: "イベントの開催情報が変更されました",
              body: change.changes.join("。").slice(0, 800),
              isRead: false,
              createdAt: FieldValue.serverTimestamp(),
            });
          }),
        ),
      );
    }
  },
);

export const respondToEventChange = onCall(
  activeCallableOptions,
  (request) => {
    const uid = verifiedUid(request);
    const eventId = requiredDocumentId(request.data?.eventId);
    const {choice, revision} = request.data ?? {};
    if (
      !["continue", "decline"].includes(choice) ||
      !Number.isSafeInteger(revision)
    ) {
      throw new HttpsError(
        "invalid-argument",
        "回答内容を確認してください。",
      );
    }
    return db.runTransaction(async (tx) => {
      const account = await activeCreator(tx, uid);
      const result = await readLiveApplication(tx, `${eventId}_${uid}`);
      const application = result?.application.data();
      if (
        account.role !== "student" ||
        !result ||
        application?.studentId !== uid ||
        !audience.includes(application.status) ||
        !application.latestChangeImportant ||
        result.event.get("status") !== "published" ||
        (result.event.get("latestImportantChangeRevision") ??
          result.event.get("revision")) !== revision ||
        (application.latestChangeRevision ?? application.eventRevision) !==
          revision
      ) {
        throw new HttpsError(
          "failed-precondition",
          "最新の参加予定から回答してください。",
        );
      }
      if (
        choice === "decline" &&
        !(result.event.get("startAt")?.toMillis() > Date.now())
      ) {
        throw new HttpsError("failed-precondition", "開催開始後は辞退できません。");
      }
      if (
        choice === "decline" &&
        ["pending", "confirmed"].includes(application.status)
      ) {
        await releaseApplicationCapacity(tx, result.event.ref);
      }
      tx.update(result.application.ref, {
        changeResponse: choice,
        changeRespondedAt: FieldValue.serverTimestamp(),
        ...(choice === "decline" ?
          {
            status: "cancelled",
            cancellationReason: "開催情報の変更に伴う辞退",
            cancelledAt: FieldValue.serverTimestamp(),
            capacityHeld: false,
            capacityReleased: true,
          } :
          {}),
      });
      return {ok: true};
    });
  },
);
