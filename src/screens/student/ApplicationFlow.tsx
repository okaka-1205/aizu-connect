import { doc, onSnapshot } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { useEffect, useRef, useState } from "react";
import { auth, db, functions } from "../../lib/firebase";
import { getApplicationSubmissionError } from "../../lib/appLogic";
import { applicationClosed } from "../../lib/applicationForms";
import { hasRequiredCommerceDisclosure } from "../../lib/eventUtils";
import type {
  AizuEvent,
  ApplicationDetails,
  EventApplication,
} from "../../types/domain";
import { ApplicationDialog } from "./ApplicationDialog";

type Result = "pending" | "waitlisted" | "updated" | "received";

// A failed POST may have committed. Check only this account's server record,
// never a cached result or a different user's classroom/session.
async function findReceipt(eventId: string) {
  const call = httpsCallable<{eventId:string},Pick<EventApplication,"status"|"lastAnswerRequest">|null>(
    functions,"getApplicationReceipt",
  );
  return (await call({eventId})).data;
}

export function ApplicationFlow({
  initialEvent,
  userId,
  editing,
  onClose,
  onSuccess,
}: {
  initialEvent: AizuEvent;
  userId: string;
  editing?: EventApplication;
  onClose: () => void;
  onSuccess: (result: Result) => void;
}) {
  const [event, setEvent] = useState(initialEvent);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const pending = useRef(false);
  const uncertain = useRef<string | null>(null);
  const mounted = useRef(false);
  const id = initialEvent.id;
  useEffect(() => {
    mounted.current = true;
    const unsubscribe = onSnapshot(
      doc(db, "events", id),
      (snapshot) => {
        if (!snapshot.exists() || snapshot.data().status !== "published") {
          setUnavailable(true);
          return;
        }
        setEvent({ ...snapshot.data(), id } as AizuEvent);
        setUnavailable(false);
      },
      () => setUnavailable(true),
    );
    return () => {
      mounted.current = false;
      unsubscribe();
    };
  }, [id]);
  const submit = async (details: ApplicationDetails) => {
    if (pending.current || auth.currentUser?.uid !== userId) return;
    pending.current = true;
    setBusy(true);
    setError("");
    const active = () => mounted.current && auth.currentUser?.uid === userId;
    const recover = async () => {
      const record = await findReceipt(id);
      if (!active()) return true;
      if (
        record &&
        (!editing || record.lastAnswerRequest === uncertain.current)
      ) {
        onSuccess(editing ? "updated" : "received");
        return true;
      }
      uncertain.current = null;
      return false;
    };
    try {
      if (uncertain.current && (await recover())) return;
      if (
        applicationClosed(event) ||
        unavailable ||
        !hasRequiredCommerceDisclosure(event)
      ) {
        setError("現在、この募集には申込・訂正ができません。");
        return;
      }
      const requestId = crypto.randomUUID();
      const send = httpsCallable<unknown, { status: Result }>(
        functions,
        "submitApplication",
      );
      try {
        const result = await send({
          ...details,
          eventId: id,
          eventRevision: event.revision ?? 0,
          requestId,
          ...(editing ? { editVersion: editing.answerVersion ?? 0 } : {}),
        });
        if (active()) onSuccess(result.data.status);
      } catch (failure) {
        if (!active()) return;
        const recovery = getApplicationSubmissionError(failure);
        if (recovery.showActivity) {
          uncertain.current = requestId;
          if (await recover()) return;
          setError(
            "受付記録を確認できません。入力内容はそのままです。通信を確認して再送してください。",
          );
        } else if (
          (failure as { code?: string })?.code === "functions/aborted"
        ) {
          setError(
            "別の画面で回答が変更されました。閉じて最新の回答を確認してください。",
          );
        } else {
          setError(recovery.message);
        }
      }
    } catch {
      if (active())
        setError(
          "通信エラーのため、申込が完了したか確認できません。再試行時に受付状況を確認します。",
        );
    } finally {
      pending.current = false;
      if (active()) setBusy(false);
    }
  };
  return (
    <ApplicationDialog
      event={event}
      editing={editing}
      onClose={onClose}
      onSubmit={submit}
      isSubmitting={busy}
      error={
        unavailable
          ? "募集内容を確認できません。公開状況を確認してください。"
          : error
      }
    />
  );
}
