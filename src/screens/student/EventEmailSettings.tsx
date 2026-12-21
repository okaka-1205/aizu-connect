import { useEffect, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "../../lib/firebase";
import { getFirebaseErrorMessage } from "../../lib/appLogic";

import type { ChannelState, EmailSetting } from "./NotificationChannels";

type Settings = {
  revision: string | null;
  available: boolean;
  address: string | null;
  confirmed: boolean;
  cancelled: boolean;
};
const configure = httpsCallable<Record<string, unknown>, Settings>(
  functions, "configureEventEmail",
);

export function EventEmailSettings({ onChannelChange, onDirty }: {
  onDirty: (changed:boolean) => void;
  onChannelChange: (state: ChannelState<EmailSetting>) => void;
}) {
  const [settings, setSettings] = useState<Settings>();
  const [draft, setDraft] = useState({ confirmed: false, cancelled: false });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void configure({ action: "read" }).then(({ data }) => {
      if (!active) return;
      setSettings(data);
      setDraft({ confirmed: data.confirmed, cancelled: data.cancelled });
    }).catch((reason) => {
      if (active) setError(getFirebaseErrorMessage(reason));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [loadAttempt]);
  useEffect(() => {
    onChannelChange(loading ? { state: "確認中" }
      : error || !settings ? { state: "取得できません" }
      : !settings.available ? { state: "利用不可" }
      : !settings.address ? { state: "メール認証が必要" }
      : { state: "設定済み", enabled: { confirmed: settings.confirmed, cancelled: settings.cancelled } });
  }, [settings, loading, error, onChannelChange]);
  const changed = settings && (
    settings.confirmed !== draft.confirmed || settings.cancelled !== draft.cancelled
  );
  useEffect(() => onDirty(!!changed || busy), [onDirty, changed, busy]);
  const canReceive = Boolean(settings?.available && settings.address);
  return (
    <section className="event-tool" aria-labelledby="student-event-email-title">
      <h3 id="student-event-email-title">イベントのメール通知</h3>
      {settings ? (
        <>
          {settings.address && <p>確認済みの宛先 {settings.address}</p>}
          {!settings.available && <p>現在、メール通知は利用できません。</p>}
          {settings.available && !settings.address && <p>先にメール認証を完了してください。</p>}
          <p>メールアドレスを変更した場合は、新しい宛先で受信を設定し直してください。</p>
          <p>有効にすると配信サービスのResendに宛先と通知の種類、アプリへのリンクを送信します。イベント名、回答、個別連絡の本文は送りません。停止するにはチェックを外して保存してください。</p>
          <form onSubmit={(event) => {
            event.preventDefault();
            if (loading || busy || !changed) return;
            setBusy(true);
            setError("");
            setNotice("");
            void configure({ action: "save", address: settings.address, revision: settings.revision, ...draft })
              .then(({ data }) => {
                setSettings(data);
                setDraft({ confirmed: data.confirmed, cancelled: data.cancelled });
                setNotice("メール通知設定を保存しました。");
              }).catch((reason) => setError(reason.code === "functions/aborted" || reason.code === "functions/failed-precondition"
                ? "通知設定や宛先が変更されたか、配信が休止中です。設定を再取得して確認してください。"
                : getFirebaseErrorMessage(reason)))
              .finally(() => setBusy(false));
          }}>
            {([
              ["confirmed", "参加が確定したとき"],
              ["cancelled", "イベントが中止になったとき"],
            ] as const).map(([key, label]) => (
              <label key={key}>
                <input
                  type="checkbox" checked={draft[key]}
                  disabled={loading || busy || (!canReceive && !settings[key])}
                  onChange={(event) => { setNotice(""); setDraft({ ...draft, [key]: event.target.checked }); }}
                />
                {label}
              </label>
            ))}
            {changed && <p>メール通知に未保存の変更があります。</p>}
            <button type="submit" disabled={loading || busy || !changed}>メール通知設定を保存</button>
          </form>
        </>
      ) : !error && <p role="status">メール通知設定を読み込み中です。</p>}
      {loading && settings && <p role="status">メール通知設定を再取得中です。</p>}
      {error && <p role="alert">{error}{" "}
        <button type="button" onClick={() => {
          if (changed && !window.confirm("未保存のメール通知設定を破棄して最新の設定を取得しますか？")) return;
          setLoading(true);
          setNotice("");
          setError("");
          setLoadAttempt(n => n + 1);
        }}>設定を再取得</button>
      </p>}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
