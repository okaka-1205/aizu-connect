import { useState } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "../../../lib/firebase";
import {
  getFirebaseErrorMessage,
  toDateTimeLocalValue,
} from "../../../lib/appLogic";
import { seriesDates } from "../../../lib/eventSeries";
import { tokyoTime } from "../../../lib/applicationForms";
import { eventTemplates } from "../../../config/events";
import type { AizuEvent } from "../../../types/domain";
import "../../../styles/event-tools.css";

const format = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  dateStyle: "medium",
  timeStyle: "short",
});
const manage = (input: Record<string, unknown>) =>
  httpsCallable<Record<string, unknown>, { count: number }>(
    functions,
    "manageEventSeries",
  )(input).then((r) => r.data);
export function EventSeries({ event }: { event: AizuEvent }) {
  const [begin, setBegin] = useState("");
  const [count, setCount] = useState(4);
  const [cadence, setCadence] = useState<"weekly" | "monthly">("weekly");
  const [application, setApplication] = useState("");
  const [cancellation, setCancellation] = useState("");
  const [dates, setDates] = useState<{ value: string; active: boolean }[]>([]);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [reason, setReason] = useState("");
  const [future, setFuture] = useState(false);
  const [shiftRequestId, setShiftRequestId] = useState(() => crypto.randomUUID());
  const [newStart,setNewStart]=useState("");
  const [busy, setBusy] = useState(false);
  const reset = () => {
    setDates([]);
    setRequestId(crypto.randomUUID());
  };
  const run = async (data: Record<string, unknown>, word: string) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await manage({ eventId: event.id, ...data });
      setNotice(`${result.count}件を${word}しました。`);
    } catch (e) {
      setError(getFirebaseErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="event-tool">
      <summary>
        {event.seriesId
          ? "定期イベントの作成・中止"
          : "この企画をもとに定期イベントを一括作成"}
      </summary>
      <label>
        初回の日時（日本時間）
        <input
          type="datetime-local"
          value={begin}
          onChange={(e) => {
            reset();
            setBegin(e.target.value);
          }}
        />
      </label>
      <label>
        繰り返し
        <select
          value={cadence}
          onChange={(e) => {
            reset();
            setCadence(e.target.value as typeof cadence);
          }}
        >
          <option value="weekly">毎週同じ曜日</option>
          <option value="monthly">毎月同じ週・曜日</option>
        </select>
      </label>
      <label>
        開催回数
        <input
          type="number"
          min={1}
          max={24}
          value={count}
          onChange={(e) => {
            reset();
            setCount(e.target.valueAsNumber);
          }}
        />
      </label>
      <label>
        申込締切（開始の何時間前か）
        <input
          type="number"
          min={1}
          max={744}
          value={application}
          onChange={(e) => {
            setApplication(e.target.value);
            setRequestId(crypto.randomUUID());
          }}
        />
      </label>
      <label>
        キャンセル期限（開始の何時間前か）
        <input
          type="number"
          min={1}
          max={744}
          value={cancellation}
          onChange={(e) => {
            setCancellation(e.target.value);
            setRequestId(crypto.randomUUID());
          }}
        />
      </label>
      <button
        type="button"
        onClick={() => {
          setDates(
            seriesDates(tokyoTime(begin).getTime(), cadence, count).map(
              (ms) => ({
                value: toDateTimeLocalValue(new Date(ms)),
                active: true,
              }),
            ),
          );
          setRequestId(crypto.randomUUID());
        }}
        disabled={
          busy || !begin || !Number.isInteger(count) || count < 1 || count > 24
        }
      >
        各回の日程を確認する
      </button>
      {dates.map((entry, i) => {
        const start = tokyoTime(entry.value).getTime();
        const deadlines = [
          ["申込", application],
          ["キャンセル", cancellation],
        ].flatMap(([name, value]) =>
          value && Number.isFinite(start) && Number(value) > 0
            ? [name + " " + format.format(start - Number(value) * 3600_000)]
            : [],
        );
        const warn =
          !Number.isFinite(start) ||
          start <= Date.now() ||
          [application, cancellation].some(
            (value) => value && start - Number(value) * 3600_000 <= Date.now(),
          );
        return (
          <fieldset key={i}>
            <legend>第{i + 1}回</legend>
            <label>
              <input
                type="checkbox"
                checked={entry.active}
                onChange={(e) => {
                  setDates((old) =>
                    old.map((value, index) =>
                      index === i
                        ? { ...value, active: e.target.checked }
                        : value,
                    ),
                  );
                  setRequestId(crypto.randomUUID());
                }}
              />
              開催する
            </label>
            {entry.active && (
              <>
                <input
                  aria-label={`第${i + 1}回の日時`}
                  type="datetime-local"
                  value={entry.value}
                  onChange={(e) => {
                    setDates((old) =>
                      old.map((value, index) =>
                        index === i
                          ? { ...value, value: e.target.value }
                          : value,
                      ),
                    );
                    setRequestId(crypto.randomUUID());
                  }}
                />
                {deadlines.map((d) => (
                  <small key={d}>{d}</small>
                ))}
                {warn && <p role="alert">日時または期限が過去です。</p>}
              </>
            )}
          </fieldset>
        );
      })}
      {dates.length > 0 && (
        <button
          type="button"
          disabled={busy || !dates.some((row) => row.active)}
          onClick={() =>
            void run(
              {
                action: "create",
                requestId,
                startTimes: dates
                  .filter((row) => row.active)
                  .map((row) => tokyoTime(row.value).getTime()),
                applicationHours: application ? Number(application) : null,
                cancellationHours: cancellation ? Number(cancellation) : null,
                imageUrl: new URL(
                  (
                    eventTemplates.find(
                      (template) => template.key === event.templateKey,
                    ) ?? eventTemplates[0]
                  ).imageUrl,
                  location.origin,
                ).href,
              },
              "審査申請",
            )
          }
        >
          選んだ {dates.filter((row) => row.active).length} 回をまとめて審査申請
        </button>
      )}
      {event.seriesId && (
        <form onSubmit={e=>{
          e.preventDefault();
          if(window.confirm(future?"今回以降の開催日時を同じ時間だけ移動しますか？":"今回の開催日時を変更しますか？"))
            void run({
              action: "shift", newStart: tokyoTime(newStart).getTime(),
              future, requestId: shiftRequestId,
            }, "変更申請");
        }}>
          <label>
            <input type="checkbox" checked={future} disabled={busy} onChange={(e) => {
              setFuture(e.target.checked);
              setShiftRequestId(crypto.randomUUID());
            }} />
            今回以降をまとめて変更
          </label>
          <label>
            今回の新しい開始日時（日本時間）
            <input required type="datetime-local" value={newStart} disabled={busy} onChange={(e) => {
              setNewStart(e.target.value);
              setShiftRequestId(crypto.randomUUID());
            }} />
          </label>
          <button type="submit" disabled={busy}>この範囲の日時変更を申請する</button>
        </form>
      )}
      {event.seriesId && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (window.confirm("選んだ回の開催を中止しますか？"))
              void run({ action: "cancel", future, reason }, "中止");
          }}
        >
          <label>
            <input
              type="checkbox"
              checked={future}
                onChange={(e) => {
                  setFuture(e.target.checked);
                  setShiftRequestId(crypto.randomUUID());
                }}
            />
            今回以降の開催回を中止する
          </label>
          <label>
            中止理由
            <input
              required
              value={reason}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <button type="submit" disabled={busy}>
            {future ? "今回以降を中止" : "今回のみ中止"}
          </button>
        </form>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
