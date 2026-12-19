import { useEffect, useState, type ReactNode } from "react";
import type { NotificationPreferences } from "../../types/domain";
import { EventEmailSettings } from "./EventEmailSettings";
import { WebPushSettings } from "./WebPushSettings";
import type { defaultPushPreferences } from "../../lib/webPushDevice";
import "../../styles/notification-channels.css";

export type PushSetting = keyof typeof defaultPushPreferences;
export type EmailSetting = "confirmed" | "cancelled";
export type ChannelState<Key extends string> = {
  state: string;
  enabled?: Record<Key, boolean>;
};

const rows = [
  { label: "参加確定", app: "applicationUpdates", push: "confirmed", email: "confirmed" },
  { label: "イベント中止", push: "cancelled", email: "cancelled" },
  { label: "主催者からの重要連絡", app: "chatMessages", push: "important" },
  { label: "追加アンケートの配信", push: "pollInitial" },
  { label: "未回答アンケートの催促", push: "pollReminder" },
  { label: "個別の問い合わせへの返信", push: "inquiryReply" },
  { label: "新着イベント", app: "newEvents" },
  { label: "申請状況の更新", app: "applicationUpdates" },
  { label: "メッセージ", app: "chatMessages" },
  { label: "開催前のリマインド", app: "eventReminders" },
] satisfies {
  label: string;
  app?: keyof NotificationPreferences;
  push?: PushSetting;
  email?: EmailSetting;
}[];

function status<Key extends string>(
  channel: ChannelState<Key> | undefined,
  key: Key | undefined,
  inAppEnabled: boolean,
) {
  if (!key) return "対象外";
  if (!channel) return "確認中";
  if (!channel.enabled) return channel.state;
  if (!channel.enabled[key]) return "オフ";
  return inAppEnabled ? "オン" : "アプリ内通知がオフ";
}

export function NotificationChannels({
  preferences, children, onDirty,
}: {
  preferences: NotificationPreferences;
  children: ReactNode;
  onDirty: (dirty:boolean) => void;
}) {
  const [pushDirty, setPushDirty] = useState(false);
  const [emailDirty, setEmailDirty] = useState(false);
  useEffect(() => onDirty(pushDirty || emailDirty), [pushDirty, emailDirty, onDirty]);
  const [push, setPush] = useState<ChannelState<PushSetting>>();
  const [email, setEmail] = useState<ChannelState<EmailSetting>>();
  return (
    <>
      <section className="event-tool" aria-labelledby="student-notification-channels-title">
        <h3 id="student-notification-channels-title">通知の受け取り状況</h3>
        <table className="notification-channels">
          <thead>
            <tr><th scope="col">通知</th><th scope="col">アプリ内</th><th scope="col">ブラウザー</th><th scope="col">メール</th></tr>
          </thead>
          <tbody>
            {rows.map(({ label, app, push: pushKey, email: emailKey }) => {
              const inAppEnabled = !app || preferences[app] !== false;
              return (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  <td>{inAppEnabled ? "オン" : "オフ"}</td>
                  <td>{status(push, pushKey, inAppEnabled)}</td>
                  <td>{status(email, emailKey, inAppEnabled)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      <p>アプリ内通知は変更するとすぐ保存されます。ブラウザーとメールはそれぞれ保存ボタンで確定します。</p>
      {children}
      <WebPushSettings onDirty={setPushDirty} onChannelChange={setPush}/>
      <EventEmailSettings onDirty={setEmailDirty} onChannelChange={setEmail}/>
    </>
  );
}
