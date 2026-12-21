import { useRef, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "../../lib/firebase";
import { getFirebaseErrorMessage } from "../../lib/appLogic";
import { EventContacts } from "./EventContacts";

const labels = {
  notice: "お知らせ",
  noticeReminder: "お知らせの再通知",
  poll: "追加アンケート",
  pollReminder: "アンケートの催促",
  recruitment: "募集案内の催促",
};
const states: Record<string, string> = {
  running: "処理中",
  cancelled: "予約解除", replaced: "予約変更",
  retrying: "送信処理でエラー",
  complete: "作成処理完了",
  expired: "締切到達",
};
const audiences: Record<string, string> = {
  confirmed: "参加確定・出席済み",
  applicants: "有効な申込者全員",
  unanswered: "募集対象の未回答者",
};
type Entry = {
  id: string;
  kind: keyof typeof labels;
  audience: string;
  resourceId: string;
  planned: number;
  sent: number;
  state: string;
  createdAt: number;
  confirmed: number | null;
  title: string | null;
};
const request = httpsCallable<
  { eventId: string; after?: string },
  { items: Entry[]; next: string | null; canOpen: boolean }
>(functions, "listEventDeliveryHistory");
const date = new Intl.DateTimeFormat("ja-JP", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tokyo",
});

export function EventDeliveryHistory({ eventId, onOpenPoll, onOpenRecruitment }: {
  eventId: string;
  onOpenPoll?: (id: string) => void;
  onOpenRecruitment?: () => void;
}) {
  const [items, setItems] = useState<Entry[]>();
  const [next, setNext] = useState<string | null>(null);
  const [canOpen, setCanOpen] = useState(false);
  const active = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [noticeId, setNoticeId] = useState<string>();
  async function load(after?: string) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError("");
    try {
      const { data } = await request({ eventId, ...(after && { after }) });
      setItems(previous => after
        ? [...new Map([...(previous ?? []), ...data.items].map(item => [item.id, item])).values()]
        : data.items);
      setNext(data.next);
      setCanOpen(data.canOpen);
    } catch (reason) {
      setError(getFirebaseErrorMessage(reason));
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  return (
    <details className="event-tool" onToggle={event => {
      if (event.currentTarget.open && !items) void load();
    }}>
      <summary>配信履歴</summary>
      <p>アプリ内通知の作成件数です。お知らせを確認した人数は別に表示します。</p>
      {busy && <p role="status">配信履歴を読み込んでいます。</p>}
      {error && <p role="alert">{error}</p>}
      {items?.length === 0 && <p>記録された配信はありません。</p>}
      {items?.map(item => {
        const notice = item.kind === "notice" || item.kind === "noticeReminder";
        const reference = notice ? "案内番号 " + item.resourceId.slice(0, 8) : "";
        const recruitment = item.kind === "recruitment";
        const action = !canOpen ? undefined : notice ? () => setNoticeId(item.resourceId)
          : recruitment ? onOpenRecruitment : onOpenPoll && (() => onOpenPoll(item.resourceId));
        return (
          <article key={item.id} className="event-tool-stack">
            <strong>{labels[item.kind]}{item.title && ` · ${item.title}`}</strong>
            {notice && <span>{reference}</span>}
            <p>{date.format(item.createdAt)} · {audiences[item.audience] ?? item.audience}</p>
            <p>通知作成 {item.sent}件 / 処理対象 {item.planned}人 · {states[item.state] ?? "状況不明"}</p>
            {item.confirmed !== null && <p>元のお知らせの確認 {item.confirmed}件</p>}
            {action && <button type="button" aria-label={notice ? "お知らせを開く · " + labels[item.kind] + " · " + reference + " · " + date.format(item.createdAt) : undefined} onClick={action}>
              {notice ? "お知らせを開く" : recruitment ? "募集案内を開く" : "アンケートを開く"}
            </button>}
          </article>
        );
      })}
      <div className="event-tool-row">
        <button type="button" disabled={busy} onClick={() => void load()}>配信履歴を更新</button>
        {next && <button type="button" disabled={busy} onClick={() => void load(next)}>過去の配信をさらに読む</button>}
      </div>
      {noticeId && <EventContacts eventId={eventId} manager noticeId={noticeId}
        onClose={() => setNoticeId(undefined)}/>}
    </details>
  );
}
