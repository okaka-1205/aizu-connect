import { useEffect, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "../../lib/firebase";
import { getFirebaseErrorMessage } from "../../lib/appLogic";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import type { EventApplication } from "../../types/domain";

export function EventChange({
  application,
  startAt,
}: {
  application: EventApplication;
  startAt?: EventApplication["eventStartAt"];
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [now, setNow] = useState(Date.now);
  const deadline = startAt?.toMillis() ?? 0;
  useEffect(() => {
    if (deadline <= now) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(deadline - now, 2147483647));
    return () => window.clearTimeout(timer);
  }, [deadline, now]);
  if (!application.latestChangeSummary?.length) return null;
  const send = async (choice: "continue" | "decline") => {
    setBusy(true);
    setError("");
    setConfirm(false);
    try {
      await httpsCallable(
        functions,
        "respondToEventChange",
      )({
        eventId: application.eventId,
        revision: application.latestChangeRevision ?? application.eventRevision,
        choice,
      });
    } catch (e) {
      setError(getFirebaseErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="event-tool">
      <strong>開催情報の変更</strong>
      <ul>
        {application.latestChangeSummary.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
      {application.changeResponse === "continue" && (
        <p>参加継続で回答済みです。</p>
      )}
      {application.changeResponse === "decline" && <p>辞退しました。</p>}
      {application.latestChangeImportant && now >= deadline && !application.changeResponse && <p>変更への回答受付は終了しました。</p>}
      {application.latestChangeImportant && now < deadline &&
        ["pending", "waitlisted", "confirmed"].includes(application.status) && (
          <>
            <button
              type="button"
              disabled={busy || application.changeResponse === "continue"}
              onClick={() => void send("continue")}
            >
              参加を継続
            </button>
            {startAt && Date.now() < startAt.toMillis() && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirm(true)}
              >
                日程・会場変更のため辞退
              </button>
            )}
          </>
        )}
      {error && <p role="alert">{error}</p>}
      {confirm && now < deadline && (
        <ConfirmDialog
          title="参加を辞退しますか？"
          description="このイベントの参加申請を取り消します。"
          confirmLabel="辞退する"
          danger
          onConfirm={() => void send("decline")}
          onClose={() => setConfirm(false)}
        />
      )}
    </div>
  );
}
