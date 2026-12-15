import { useEffect, useState } from "react";
import { app } from "../../lib/firebase";
import { getFirebaseErrorMessage } from "../../lib/appLogic";
import {
  configurePush as call,
  defaultPushPreferences as defaults,
  detachWebPush,
  localPushDevice as device,
  savePushDevice,
} from "../../lib/webPushDevice";
const configured = import.meta.env.VITE_FIREBASE_WEB_PUSH_VAPID_KEY as
  string | undefined;

export function WebPushSettings() {
  const [available, setAvailable] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [registered, setRegistered] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preferences, setPreferences] = useState(defaults);
  useEffect(() => {
    let active = true;
    if (
      !configured ||
      !("Notification" in window) ||
      !("serviceWorker" in navigator)
    )
      return;
    void import("firebase/messaging")
      .then(async (sdk) => {
        const supported = await sdk.isSupported();
        if (!active || !supported) return;
        setAvailable(true);
        const id = device();
        if (!id) return;
        const result = await call({ action: "read", deviceId: id });
        if (!active) return;
        setRegistered(result.data.registered);
        setPreferences(result.data.preferences ?? defaults);
      })
      .catch((e) => {
        if (active) setError(getFirebaseErrorMessage(e));
      });
    return () => {
      active = false;
    };
  }, []);
  const register = async () => {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      if ((await Notification.requestPermission()) !== "granted") {
        setError(
          "ブラウザーの通知が許可されていません。アプリ内で通知を確認できます。",
        );
        return;
      }
      const api = await import("firebase/messaging");
      const worker = await navigator.serviceWorker.register(
        "/aizu-push-sw.js",
        { scope: "/aizu-push/" },
      );
      const token = await api.getToken(api.getMessaging(app), {
        vapidKey: configured,
        serviceWorkerRegistration: worker,
      });
      const id = device() ?? crypto.randomUUID();
      savePushDevice(id);
      await call({ action: "register", deviceId: id, token, preferences });
      setRegistered(true);
      setStatus("ブラウザー通知の設定を保存しました。");
    } catch (e) {
      setError(getFirebaseErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="event-tool">
      <h3>ブラウザー通知</h3>
      {!available ? (
        <p>この環境ではアプリ内で通知を確認できます。</p>
      ) : (
        <>
          {(
            [
              ["confirmed", "参加確定"],
              ["cancelled", "イベント中止"],
              ["important", "主催者からの重要連絡"],
            ] as const
          ).map(([id, label]) => (
            <label key={id}>
              <input
                type="checkbox"
                checked={preferences[id]}
                onChange={(e) =>
                  setPreferences((old) => ({ ...old, [id]: e.target.checked }))
                }
              />
              {label}
            </label>
          ))}
          <div className="event-tool-row">
            <button
              type="button"
              disabled={busy}
              onClick={() => void register()}
            >
              {registered
                ? "通知設定を保存"
                : "この端末でブラウザー通知を受け取る"}
            </button>
            {registered && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  setError("");
                  void detachWebPush()
                    .then(() => {
                      setRegistered(false);
                      setStatus("この端末の通知を解除しました。");
                    })
                    .catch((e) => setError(getFirebaseErrorMessage(e)))
                    .finally(() => setBusy(false));
                }}
              >
                この端末の通知を解除
              </button>
            )}
          </div>
        </>
      )}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
