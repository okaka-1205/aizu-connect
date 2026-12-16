import {createHash} from "node:crypto";
import {FieldValue, Timestamp} from "firebase-admin/firestore";
import {HttpsError, onCall} from "firebase-functions/v2/https";
import {
  activeCallableOptions,
  activeCreator,
  verifiedUid,
} from "../lib/activeCallable";
import {requiredDocumentId} from "../lib/callableValidation";
import {db} from "../lib/firebaseAdmin";
import {readLiveEvent} from "../services/resourceLifecycle";

const label = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  weekday: "short",
  hour: "numeric",
  minute: "2-digit",
});
const hour = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  hour: "numeric",
  minute: "2-digit",
});
const invalid = () =>
  new HttpsError(
    "invalid-argument",
    "開催日時・回数・締切を確認してください。",
  );
const permitted = [
  "title",
  "summary",
  "category",
  "location",
  "feeType",
  "feeAmount",
  "tags",
  "commercialSellerName",
  "commercialSellerAddress",
  "commercialSellerPhone",
  "commercialResponsiblePerson",
  "paymentMethod",
  "paymentTiming",
  "additionalFees",
  "eventFormat",
  "meetingPoint",
  "accessInfo",
  "bringItems",
  "cancellationPolicy",
  "weatherPolicy",
  "accessibility",
  "contactMethod",
  "capacity",
  "templateKey",
  "beginnerLevel",
  "takeaways",
  "organizerDescription",
  "organizerExperience",
  "applicationQuestions",
  "organizationId",
  "organizationName",
  "organizationVerified",
  "createdBy",
  "imageUrl",
];

export const manageEventSeries = onCall(
  activeCallableOptions,
  (request) => {
    const uid = verifiedUid(request);
    const data = request.data ?? {};
    const eventId = requiredDocumentId(data.eventId);
    return db.runTransaction(async (tx) => {
      await activeCreator(tx, uid);
      const source = await readLiveEvent(tx, eventId);
      if (!source || source.get("createdBy") !== uid) {
        throw new HttpsError(
          "permission-denied",
          "自分の企画を選んでください。",
        );
      }
      if (data.action === "cancel" || data.action === "shift") {
        const series = source.get("seriesId");
        if (typeof series !== "string") throw invalid();
        const shiftReceipt = data.action === "shift" && data.requestId ?
          db.collection("functionReceipts").doc("series_shift_" +
            createHash("sha256").update(JSON.stringify([
              uid, eventId, requiredDocumentId(data.requestId),
            ])).digest("hex")) : null;
        const previousShift = shiftReceipt ? await tx.get(shiftReceipt) : null;
        if (previousShift?.exists) {
          if (previousShift.get("start") !== data.newStart ||
            previousShift.get("future") !== (data.future === true)) {
            throw invalid();
          }
          return {count: previousShift.get("count")};
        }
        const selected = (
          await tx.get(
            db.collection("events").where("seriesId", "==", series),
          )
        ).docs.filter(
          (d) =>
            d.get("createdBy") === uid &&
            [
              "published",
              "pending_review",
              "revision_required",
            ].includes(d.get("status")) &&
            d.get("startAt")?.toMillis() > Date.now() &&
            (data.future === true ?
              d.get("seriesNumber") >= source.get("seriesNumber") :
              d.id === eventId),
        );
        if (data.action === "shift") {
          const start = data.newStart;
          const anchor = source.get("startAt")?.toMillis();
          if (
            !Number.isSafeInteger(start) ||
            !Number.isFinite(anchor) ||
            Math.abs(start - anchor) > 366 * 86400_000
          ) {
            throw invalid();
          }
          const shift = start - anchor;
          const published = selected.filter(
            (item) => item.get("status") === "published",
          );
          const drafts = published.length ? await tx.getAll(
            ...published.map((item) => db.doc(`eventRevisions/${item.id}`)),
          ) : [];
          const draftById = new Map(
            drafts.map((draft) => [draft.id, draft.data()]),
          );
          for (const item of selected) {
            const old = item.data();
            const draft = draftById.get(item.id);
            if (draft && draft.baseRevision !== (old.revision ?? 0)) {
              throw new HttpsError(
                "failed-precondition",
                `「${old.title}」の変更案を確認してから日時を変更してください。`,
              );
            }
            const plan = draft ?? old;
            const millis = old.startAt.toMillis() + shift;
            const planShift = millis - plan.startAt.toMillis();
            const end = plan.endAt.toMillis() + planShift;
            const apply = plan.applicationDeadline?.toMillis() + planShift;
            const cancel =
              plan.cancellationDeadline?.toMillis() + planShift;
            if (
              millis <= Date.now() ||
              (Number.isFinite(apply) && apply <= Date.now()) ||
              (Number.isFinite(cancel) && cancel <= Date.now())
            ) {
              throw invalid();
            }
            const changes = {
              startAt: Timestamp.fromMillis(millis),
              endAt: Timestamp.fromMillis(end),
              applicationDeadline: Number.isFinite(apply) ?
                Timestamp.fromMillis(apply) :
                null,
              cancellationDeadline: Number.isFinite(cancel) ?
                Timestamp.fromMillis(cancel) :
                null,
              startAtLabel: label.format(millis),
              endAtLabel: hour.format(end),
              status: "pending_review",
              updatedAt: FieldValue.serverTimestamp(),
            };
            if (old.status === "published") {
              const fields = Object.fromEntries(
                permitted
                  .filter((key) => plan[key] !== undefined)
                  .map((key) => [key, plan[key]]),
              );
              tx.set(db.doc(`eventRevisions/${item.id}`), {
                ...fields,
                ...changes,
                baseRevision: old.revision ?? 0,
                createdAt: draft?.createdAt ??
                  FieldValue.serverTimestamp(),
              });
            } else tx.update(item.ref, changes);
          }
          if (shiftReceipt) {
            tx.create(shiftReceipt, {
              start, future: data.future === true, count: selected.length,
              processedAt: FieldValue.serverTimestamp(),
            });
          }
          return {count: selected.length};
        }
        if (
          typeof data.reason !== "string" ||
          !data.reason.trim() ||
          data.reason.length > 500
        ) {
          throw invalid();
        }
        for (const doc of selected) {
          tx.update(doc.ref, {
            status: "cancelled",
            cancellationReason: data.reason.trim(),
            cancelledAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
        return {count: selected.length};
      }
      if (data.action !== "create") throw invalid();
      const key = requiredDocumentId(data.requestId);
      const dates: unknown = data.startTimes;
      if (
        !Array.isArray(dates) ||
        dates.length < 1 ||
        dates.length > 24 ||
        dates.some(
          (time) =>
            !Number.isSafeInteger(time) ||
            time <= Date.now() ||
            time > Date.now() + 2 * 366 * 86400_000,
        ) ||
        new Set(dates).size !== dates.length
      ) {
        throw invalid();
      }
      const {applicationHours, cancellationHours} = data;
      for (const value of [applicationHours, cancellationHours]) {
        if (
          value !== null &&
          (!Number.isInteger(value) || value < 1 || value > 744)
        ) {
          throw invalid();
        }
      }
      const {imageUrl} = data;
      const graphic = new RegExp(
        "^https?://[^?#]+/[^?#]*event-(community|learning|volunteer)" +
          "(-[\\w-]+)?\\.svg(?:\\?no-inline)?$",
      );
      if (
        typeof imageUrl !== "string" ||
        imageUrl.length > 500 ||
        !graphic.test(imageUrl)
      ) {
        throw invalid();
      }
      const seriesId = createHash("sha256")
        .update(uid + "_" + key)
        .digest("hex")
        .slice(0, 32);
      const plan = db.doc(`eventSeries/${seriesId}`);
      const previous = await tx.get(plan);
      if (previous.exists) {
        if (previous.get("eventId") !== eventId) throw invalid();
        return {count: previous.get("count")};
      }
      const duration =
        source.get("endAt")?.toMillis() -
        source.get("startAt")?.toMillis();
      if (!Number.isFinite(duration) || duration <= 0) {
        throw invalid();
      }
      const base = Object.fromEntries(
        permitted
          .filter((key) => source.get(key) !== undefined)
          .map((key) => [key, source.get(key)]),
      );
      dates.sort((a, b) => a - b);
      dates.forEach((start, index) => {
        const end = start + duration;
        const apply =
          applicationHours === null ?
            null :
            start - applicationHours * 3600_000;
        const cancel =
          cancellationHours === null ?
            null :
            start - cancellationHours * 3600_000;
        if (
          (apply !== null && apply <= Date.now()) ||
          (cancel !== null && cancel <= Date.now())
        ) {
          throw invalid();
        }
        const startAt = Timestamp.fromMillis(start);
        const endAt = Timestamp.fromMillis(end);
        tx.create(db.doc(`events/${seriesId}_${index + 1}`), {
          ...base,
          title: `${String(base.title).slice(0, 67)}（第${index + 1}回）`,
          imageUrl,
          seriesId,
          seriesNumber: index + 1,
          startAt,
          endAt,
          startAtLabel: label.format(start),
          endAtLabel: hour.format(end),
          applicationDeadline:
            apply === null ? null : Timestamp.fromMillis(apply),
          cancellationDeadline:
            cancel === null ? null : Timestamp.fromMillis(cancel),
          status: "pending_review",
          applicantCount: 0,
          popularityScore: 0,
          waitlistNextSequence: 1,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
      });
      tx.create(plan, {
        eventId,
        ownerId: uid,
        count: dates.length,
        createdAt: FieldValue.serverTimestamp(),
      });
      return {count: dates.length};
    });
  },
);
