import { doc, getDoc } from "firebase/firestore";
import { Link } from "lucide-react";
import { useEffect, useState } from "react";
import { CheckInQrCode } from "../../../components/CheckInQrCode";
import { checkInPeriod, checkInWindow } from "../../../lib/entryLinks";
import { timestampMillis } from "../../../lib/eventUtils";
import { db } from "../../../lib/firebase";
import type { AizuEvent, SetNotice } from "../../../types/domain";

const formatTime = (value: number) =>
  new Date(value).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });

export function OrganizerCheckIn({
  event,
  now,
  onClockChange,
  onManageAttendance,
  setNotice,
}: {
  event: AizuEvent;
  now: number;
  onClockChange: () => void;
  onManageAttendance: () => void;
  setNotice: SetNotice;
}) {
  const [code, setCode] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const start = event.startAt ? timestampMillis(event.startAt) : NaN;
  const end = event.endAt ? timestampMillis(event.endAt) : undefined;
  const period = checkInPeriod(start, end);
  const published = event.status === "published";
  const available = published && checkInWindow(start, end, now);
  const eventId = event.id;

  useEffect(() => {
    setCode(undefined);
    setFailed(false);
    if (!available) return;
    let current = true;
    void getDoc(doc(db, "eventCheckIns", eventId))
      .then((snapshot) => {
        if (current) setCode(String(snapshot.data()?.code ?? ""));
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [available, attempt, eventId]);

  const copy = () => {
    if (!code || !checkInWindow(start, end, Date.now())) {
      onClockChange();
      return;
    }
    void navigator.clipboard
      .writeText(code)
      .then(() => setNotice("受付コードをコピーしました。", "success"))
      .catch(() => setNotice("受付コードをコピーできませんでした。", "error"));
  };

  return (
    <>
      {!published && <p>イベントの公開中にQR・コード受付を利用できます。</p>}
      {published && !period && (
        <p>開催日時が未設定のため、QR・コード受付は利用できません。</p>
      )}
      {published && period && (
        <>
          <p>
            QR・コード受付（日本時間） {formatTime(period.opensAt)} 〜{" "}
            {formatTime(period.closesAt)}
          </p>
          {now < period.opensAt && (
            <p>受付開始時刻になるとQRと受付コードを配布できます。</p>
          )}
          {now > period.closesAt && <p>QR・コード受付は終了しました。</p>}
        </>
      )}
      {available && code && (
        <div className="check-in-panel">
          <CheckInQrCode eventId={eventId} code={code} />
          <span>
            <small>QR受付・6桁受付コード</small>
            <strong>{code}</strong>
          </span>
          <button type="button" onClick={copy}>
            <Link size={14} />
            コピー
          </button>
        </div>
      )}
      {available && !failed && code === undefined && (
        <p role="status">受付コードを読み込んでいます。</p>
      )}
      {available && failed && (
        <p role="alert">
          受付コードを取得できませんでした。{" "}
          <button type="button" onClick={() => setAttempt((n) => n + 1)}>
            再試行
          </button>
        </p>
      )}
      {available && code === "" && (
        <p>このイベントの受付コードはまだありません。</p>
      )}
      <button type="button" onClick={onManageAttendance}>
        参加者の出欠を管理
      </button>
    </>
  );
}
