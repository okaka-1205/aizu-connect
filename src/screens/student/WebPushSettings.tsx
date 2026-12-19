import { useEffect, useState } from "react";
import { retainPushEdits } from "../../lib/retainPushEdits";
import { app } from "../../lib/firebase";
import { getFirebaseErrorMessage } from "../../lib/appLogic";
import {
  configurePush as call,
  defaultPushPreferences as defaults,
  detachWebPush,
  localPushDevice as device,
  savePushDevice,
} from "../../lib/webPushDevice";
import type { ChannelState, PushSetting } from "./NotificationChannels";

const configured = import.meta.env.VITE_FIREBASE_WEB_PUSH_VAPID_KEY as
  string | undefined;

export function WebPushSettings({ onChannelChange, onDirty }: {
  onDirty: (changed:boolean) => void;
  onChannelChange: (state: ChannelState<PushSetting>) => void;
}) {
  const [delivery, setDelivery] = useState(false);
  const [available, setAvailable] = useState<boolean>();
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [registrationFailed, setRegistrationFailed] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [registered, setRegistered] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [hasPreferences, setHasPreferences] = useState(false);
  const [base, setBase] = useState(defaults);
  const [permission, setPermission] = useState<NotificationPermission>("default");
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [preferences, setPreferences] = useState(defaults);
  const dirty = (Object.keys(base) as PushSetting[]).some(key => preferences[key] !== base[key]);
  useEffect(() => onDirty(dirty || busy), [onDirty, dirty, busy]);
  useEffect(() => {
    let active = true;
    if (
      !configured ||
      !("Notification" in window) ||
      !("serviceWorker" in navigator)
    ) {
      setAvailable(false);
      return;
    }
    const check = () => {
      setPermission(Notification.permission);
      if (Notification.permission !== "granted") {
        setStatus("");
        setNeedsRefresh(true);
      }
    };
    check();
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    void import("firebase/messaging")
      .then(async (sdk) => {
        const supported = await sdk.isSupported();
        if (!active) return;
        setAvailable(supported);
        if (!supported) return;
        const result = await call({ action: "read", deviceId: device() });
        if (!active) return;
        setDelivery(result.data.available);
        setRegistered(result.data.registered);
        setBase({...defaults, ...result.data.preferences});
        setPreferences({...defaults, ...result.data.preferences});
        setHasPreferences(Boolean(result.data.preferences));
        setLoaded(true);
      })
      .catch((e) => {
        if (active) setError(getFirebaseErrorMessage(e));
      });
    return () => {
      active = false;
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [loadAttempt]);
  useEffect(() => {
    onChannelChange(available === false ? { state: "非対応" }
      : registrationFailed ? { state: "登録失敗" }
      : !loaded ? { state: error ? "取得できません" : "確認中" }
      : !delivery ? { state: "配信休止中" }
      : permission === "denied" ? { state: "端末で拒否" }
      : permission !== "granted" ? { state: "端末で未許可" }
      : !registered || needsRefresh ? { state: "端末未登録" }
      : { state: "登録済み", enabled: base });
  }, [available, delivery, base, error, loaded, needsRefresh, onChannelChange, permission, registered, registrationFailed]);
  const register = async () => {
    if (!loaded) return;
    setBusy(true);
    setError("");
    setStatus("");
    setRegistrationFailed(false);
    try {
      const allowed = await Notification.requestPermission();
      setPermission(allowed);
      if (allowed !== "granted") {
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
      const result = await call({ action: "register", deviceId: id, token, preferences });
      const saved = {...defaults, ...result.data.preferences};
      const draft = retainPushEdits(base, preferences, saved);
      setDelivery(result.data.available);
      setPreferences(draft);
      setBase(saved);
      setNeedsRefresh(false);
      setHasPreferences(true);
      setRegistered(true);
      setStatus((Object.keys(saved) as PushSetting[]).some(key => draft[key] !== saved[key])
        ? "端末を登録しました。種類の変更は「通知設定を保存」で確定してください。"
        : "この端末を登録しました。");
    } catch (e) {
      if (!registered || needsRefresh) {
        setRegistrationFailed(true);
        setNeedsRefresh(true);
      }
      setError(getFirebaseErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="event-tool">
      <h3>ブラウザー通知</h3>
      {loaded && !delivery && <p>ブラウザー通知の配信は休止中です。画面上部の通知でご確認ください。設定は保持されます。</p>}
      {available && delivery && !registered && (
        <p>参加確定や開催中止などを、このアプリを開いていないときも受け取れます。「この端末でブラウザー通知を受け取る」を押し、ブラウザーで許可してください。後から設定する場合は、画面上部の通知からお知らせを確認できます。</p>
      )}
      {available === undefined ? (
        <p>{error ? "対応状況を確認できませんでした。" : "ブラウザーの対応状況を確認中です。"}</p>
      ) : !available ? (
        <p>この環境ではブラウザー通知を利用できません。</p>
      ) : (
        <>
          {registered && <p>端末登録済み · {permission === "granted" && !needsRefresh ? "ブラウザー通知許可済み" :
            "ブラウザーのサイト設定で通知を許可し、この端末を再登録してください。"}</p>}
          <p>通知の種類は、同じアカウントで登録したすべての端末に適用されます。</p>
          {(
            [
              ["confirmed", "参加確定"],
              ["cancelled", "イベント中止"],
              ["important", "主催者からの重要連絡"],
              ["pollInitial", "追加アンケートの配信"],
              ["pollReminder", "未回答アンケートの催促"],
              ["inquiryReply", "個別の問い合わせへの返信"],
            ] as const
          ).map(([id, label]) => (
            <label key={id}>
              <input
                type="checkbox"
                checked={preferences[id]}
                disabled={!loaded || busy || (hasPreferences && (!registered || permission !== "granted" || needsRefresh))}
                onChange={(e) => {
                  setStatus("");
                  setPreferences({...preferences, [id]: e.target.checked});
                }}
              />
              {label}
            </label>
          ))}
          <div className="event-tool-row">
            <button
              type="button"
              disabled={!loaded || busy}
              onClick={() => {
                if (!registered || needsRefresh || Notification.permission !== "granted") {
                  void register();
                  return;
                }
                setBusy(true);
                setError("");
                setStatus("");
                void call({ action: "savePreferences", deviceId: device(), preferences, base })
                  .then(({data}) => {
                    setDelivery(data.available);
                    setPreferences({...defaults, ...data.preferences});
                    setBase({...defaults, ...data.preferences});
                    setStatus("通知の種類を保存しました。");
                  })
                  .catch(error => {
                    if (error.code === "functions/failed-precondition") {
                      setRegistered(false);
                      setRegistrationFailed(true);
                      setNeedsRefresh(true);
                      setError("端末登録が失効しました。「この端末を再登録」を押してください。");
                    } else setError(getFirebaseErrorMessage(error));
                  })
                  .finally(() => setBusy(false));
              }}
            >
              {registrationFailed || (registered && (needsRefresh || permission !== "granted"))
                ? "この端末を再登録" : registered
                ? "通知設定を保存"
                : "この端末でブラウザー通知を受け取る"}
            </button>
            {registered && !needsRefresh && permission === "granted" &&
              <button type="button" disabled={busy} onClick={() => void register()}>通知の登録を更新</button>}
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
                      setRegistrationFailed(false);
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
      {dirty && <p>ブラウザー通知に未保存の変更があります。</p>}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}{" "}
        {!loaded && <button type="button" onClick={() => {
          setError("");
          setLoadAttempt(n => n + 1);
        }}>登録状況を再取得</button>}
      </p>}
    </section>
  );
}
