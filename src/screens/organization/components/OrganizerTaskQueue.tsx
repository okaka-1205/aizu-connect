import { useEffect, useRef, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "../../../lib/firebase";
import { checkInPeriod, checkInWindow } from "../../../lib/entryLinks";
import { registrationNumber } from "../organizationDashboardLogic";
import type { AizuEvent } from "../../../types/domain";

type Cursor = { id: string; seconds: number; nanoseconds: number };
type Thread = { id: string; name: string; updatedAt: number };
type Page = { waiting: Thread[]; next: Cursor | null; checkInPending: number | null };
const date = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", dateStyle: "short", timeStyle: "short",
});
const request = httpsCallable<{ action: string; eventId: string; after?: Cursor }, Page>(
  functions, "eventContact",
);
const load = (eventId: string, after?: Cursor) => request({
  action: "organizationTasks", eventId, ...(after && {after}),
}).then(({data}) => data);

export function OrganizerTaskQueue({
  events, hasMoreEvents, onMoreEvents, refreshKey, onInquiry, onCheckIn,
}: {
  events: AizuEvent[];
  hasMoreEvents: boolean;
  onMoreEvents: () => void;
  refreshKey: number;
  onInquiry: (eventId: string, threadId: string) => void;
  onCheckIn: (eventId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(10);
  const checkInAvailable = (event: AizuEvent) => checkInWindow(
    event.startAt?.toMillis() ?? NaN, event.endAt?.toMillis(), Date.now(),
  );
  const selected = [...events].sort((first, second) =>
    Number(checkInAvailable(second)) - Number(checkInAvailable(first)),
  ).slice(0, limit);
  return (
    <details className="event-tool" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>未返信の問い合わせと受付待ち</summary>
      {open && (selected.length ? selected.map(event => (
        <EventTasks key={event.id} event={event} refreshKey={refreshKey}
          onInquiry={thread => onInquiry(event.id, thread)} onCheckIn={() => onCheckIn(event.id)}/>
      )) : <p>確認できる公開中イベントはありません。</p>)}
      {open && (events.length > limit || hasMoreEvents) && (
        <button type="button" onClick={() => {
          setLimit(value => value + 10);
          if (hasMoreEvents && events.length < limit + 10) onMoreEvents();
        }}>他のイベントの返信・受付を確認</button>
      )}
    </details>
  );
}

function EventTasks({ event, refreshKey, onInquiry, onCheckIn }: {
  event: AizuEvent;
  refreshKey: number;
  onInquiry: (threadId: string) => void;
  onCheckIn: () => void;
}) {
  const [page, setPage] = useState<Page>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [now, setNow] = useState(Date.now);
  const start = event.startAt?.toMillis() ?? NaN;
  const end = event.endAt?.toMillis();
  const period = checkInPeriod(start, end);
  const opensAt = period?.opensAt;
  const closesAt = period?.closesAt;
  const checkInOpen = checkInWindow(start, end, now);
  const requests = useRef({generation: 0});
  const busyRef = useRef(false);

  useEffect(() => {
    if (opensAt === undefined || closesAt === undefined) return;
    let timer: number;
    const update = () => {
      window.clearTimeout(timer);
      const clock = Date.now();
      setNow(clock);
      const boundary = clock < opensAt ? opensAt : closesAt + 1;
      if (boundary > clock) {
        timer = window.setTimeout(update, Math.min(boundary - clock, 2_147_483_647));
      }
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [opensAt, closesAt]);

  useEffect(() => {
    const cycle = requests.current;
    let current = true;
    const refresh = () => {
      if (document.hidden || busyRef.current) return;
      const revision = ++cycle.generation;
      busyRef.current = true;
      setBusy(true);
      setError(false);
      void load(event.id).then(result => {
        if (current && revision === cycle.generation) setPage(result);
      }).catch(() => {
        if (current && revision === cycle.generation) setError(true);
      }).finally(() => {
        if (current && revision === cycle.generation) {
          busyRef.current = false;
          setBusy(false);
        }
      });
    };
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      current = false;
      cycle.generation++;
      busyRef.current = false;
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [event.id, refreshKey, attempt, checkInOpen]);

  async function more(after: Cursor) {
    if (busyRef.current) return;
    const revision = ++requests.current.generation;
    busyRef.current = true;
    setBusy(true);
    setError(false);
    try {
      const result = await load(event.id, after);
      if (revision === requests.current.generation) setPage(previous => previous && ({
        ...previous, next: result.next,
        waiting: [...new Map([...previous.waiting, ...result.waiting]
          .map(thread => [thread.id, thread])).values()],
      }));
    } catch {
      if (revision === requests.current.generation) setError(true);
    } finally {
      if (revision === requests.current.generation) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }

  return (
    <section className="event-tool-stack" aria-label={`「${event.title}」の返信と受付`}>
      <h3>{event.title}</h3>
      {busy && <p role="status">返信・受付状況を読み込んでいます。</p>}
      {error && <p role="alert">返信・受付状況を取得できませんでした。{" "}
        <button type="button" onClick={() => setAttempt(value => value + 1)}>再取得</button>
      </p>}
      {page && (
        <>
          <p>取得分の未返信 {page.waiting.length}件{page.next ? "（さらに表示できます）" : ""}</p>
          {page.waiting.map(thread => (
            <button type="button" key={thread.id} onClick={() => onInquiry(thread.id)}>
              {thread.name} · {registrationNumber(event.id, thread.id)} · {date.format(thread.updatedAt)}
            </button>
          ))}
          {page.next && <button type="button" disabled={busy} onClick={() => void more(page.next!)}>
            このイベントの残りの問い合わせを読む
          </button>}
          {checkInOpen && page.checkInPending !== null && (
            <>
              {period && <p>受付終了 {date.format(period.closesAt)}（日本時間）</p>}
              <button type="button" onClick={onCheckIn}>受付待ち {page.checkInPending}人 · 受付を開く</button>
            </>
          )}
        </>
      )}
    </section>
  );
}
