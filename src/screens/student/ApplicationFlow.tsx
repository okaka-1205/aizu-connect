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
  const call = httpsCallable<{eventId:string},Pick<EventApplication,"status"|"lastAnswerRequest"|"answerVersion">|null>(
    functions,"getApplicationReceipt",
  );
  return (await call({eventId})).data;
}

export function ApplicationFlow({
  initialEvent,
  userId,
  applicantName,
  editing,
  onClose,
  onSuccess,
}: {
  initialEvent: AizuEvent;
  userId: string;
  applicantName: string;
  editing?: EventApplication;
  onClose: () => void;
  onSuccess: (result: Result) => void;
}) {
  const [event, setEvent] = useState(initialEvent);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const pending = useRef(false);
  const uncertain = useRef<{id:string; payload:string} | null>(null);
  const [recoveredVersion, setRecoveredVersion] = useState<number>();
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
    const payload = JSON.stringify([event.revision ?? 0, details]);
    const recover = async () => {
      const record = await findReceipt(id);
      if (!active()) return true;
      if (
        record &&
        (!editing || record.lastAnswerRequest === uncertain.current?.id)
      ) {
        if (payload !== uncertain.current?.payload ||
          (record.lastAnswerRequest && record.lastAnswerRequest !== uncertain.current?.id)) {
          if (record.lastAnswerRequest === uncertain.current?.id && record.answerVersion) {
            setRecoveredVersion(record.answerVersion);
            uncertain.current = null;
            setError("前回分は保存済みです。現在の入力は未送信です。内容を確認し、もう一度送信すると訂正できます。");
          } else {
            setError("別の申込が保存されています。現在の入力は未送信です。活動ページで保存内容を確認してください。");
          }
          return true;
        }
        onSuccess(editing || recoveredVersion ? "updated" : "received");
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
          ...(editing || recoveredVersion ? { editVersion: recoveredVersion ?? editing?.answerVersion ?? 0 } : {}),
        });
        if (active()) onSuccess(recoveredVersion && !editing ? "received" : result.data.status);
      } catch (failure) {
        if (!active()) return;
        const recovery = getApplicationSubmissionError(failure);
        if (recovery.showActivity) {
          uncertain.current = {id: requestId, payload};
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
      applicantName={applicantName}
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
