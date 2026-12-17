import { useEffect, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "../../lib/firebase";
import { getFirebaseErrorMessage } from "../../lib/appLogic";

import type { ChannelState, EmailSetting } from "./NotificationChannels";

type Settings = {
  available: boolean;
  address: string | null;
  confirmed: boolean;
  cancelled: boolean;
};
const configure = httpsCallable<Record<string, unknown>, Settings>(
  functions, "configureEventEmail",
);

export function EventEmailSettings({ onChannelChange }: {
  onChannelChange: (state: ChannelState<EmailSetting>) => void;
}) {
  const [settings, setSettings] = useState<Settings>();
  const [draft, setDraft] = useState({ confirmed: false, cancelled: false });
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
    });
    return () => { active = false; };
  }, [loadAttempt]);
  useEffect(() => {
    onChannelChange(!settings ? { state: error ? "取得できません" : "確認中" }
      : !settings.available ? { state: "利用不可" }
      : !settings.address ? { state: "メール認証が必要" }
      : { state: "設定済み", enabled: { confirmed: settings.confirmed, cancelled: settings.cancelled } });
  }, [settings, error, onChannelChange]);
  const changed = settings && (
    settings.confirmed !== draft.confirmed || settings.cancelled !== draft.cancelled
  );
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
          <form onSubmit={(event) => {
            event.preventDefault();
            setBusy(true);
            setError("");
            setNotice("");
            void configure({ action: "save", address: settings.address, ...draft })
              .then(({ data }) => {
                setSettings(data);
                setDraft({ confirmed: data.confirmed, cancelled: data.cancelled });
                setNotice("メール通知設定を保存しました。");
              }).catch((reason) => setError(getFirebaseErrorMessage(reason)))
              .finally(() => setBusy(false));
          }}>
            {([
              ["confirmed", "参加が確定したとき"],
              ["cancelled", "イベントが中止になったとき"],
            ] as const).map(([key, label]) => (
              <label key={key}>
                <input
                  type="checkbox" checked={draft[key]}
                  disabled={busy || (!canReceive && !draft[key])}
                  onChange={(event) => setDraft({ ...draft, [key]: event.target.checked })}
                />
                {label}
              </label>
            ))}
            <button type="submit" disabled={busy || !changed}>メール通知設定を保存</button>
          </form>
        </>
      ) : !error && <p role="status">メール通知設定を読み込み中です。</p>}
      {error && <p role="alert">{error}{" "}
        <button type="button" onClick={() => {
          setError("");
          setLoadAttempt(n => n + 1);
        }}>設定を再取得</button>
      </p>}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
