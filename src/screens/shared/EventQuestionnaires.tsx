import { useDeadline } from "../../hooks/useDeadline";
import { ReadFeedback, type ReadPhase } from "../../components/ui/ReadFeedback";
import { RecruitmentRoster } from "./RecruitmentRoster";
import { requestQuestionnaire as request, type QuestionnaireInput, type QuestionnairePoll as Poll } from "../../repositories/questionnaireRepository";
import { QuestionnaireCreate } from "./QuestionnaireCreate";
import { QuestionnaireDelivery, QuestionnaireAnswer } from "./QuestionnaireResponses";
import { useEffect, useRef, useState } from "react";
import { applicationStatusLabel } from "./applicationStatus";
import type { AizuEvent, EventApplication } from "../../types/domain";
import { createPortal } from "react-dom";
import { useStudentDialogViewport } from "../../hooks/useStudentDialogViewport";
import { useDialogAccessibility } from "../../hooks/useDialogAccessibility";
import { getFirebaseErrorMessage } from "../../lib/appLogic";
import "../../styles/event-tools.css";

type Access = {
  following?: boolean;
  organizer?: string;
  eligible: boolean;
  declined: boolean;
  open: boolean; closesAt?: number;
  applicationStatus: EventApplication["status"] | null;
};
const format = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  dateStyle: "medium",
  timeStyle: "short",
});

export function QuestionnaireNotification({eventId,selectedId,onOpened,close:finish}:{
  eventId:string;selectedId?:string;onOpened?:()=>void;close:()=>void
}){
  const guard = useRef({busy:false, dirty:false});
  const close = () => {
    if (!guard.current.busy && (!guard.current.dirty ||
      window.confirm("未保存の回答を破棄して閉じますか？"))) finish();
  };
  const ref=useDialogAccessibility<HTMLDivElement>(close);
  const backdrop = useStudentDialogViewport();
  return createPortal(
    <div ref={backdrop} className="report-backdrop student-task-backdrop" onClick={close}>
      <div ref={ref} className="report-dialog event-tool student-questionnaire-dialog" role="dialog"
        aria-modal="true" aria-label="追加アンケート" tabIndex={-1}
        onClick={event=>event.stopPropagation()}>
        <div className="event-tool-row student-questionnaire-head">
          <h2>追加アンケート</h2>
          <button type="button" onClick={close}>閉じる</button>
        </div>
        <EventQuestionnaires eventId={eventId} selectedId={selectedId} onOpened={onOpened} guard={guard}/>
      </div>
    </div>,document.body,
  );
}

export function InvitationPreference({ uid }: { uid: string }) {
  const [enabled, setEnabled] = useState<boolean>();
  type Subscription = {ownerId: string; name: string};
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [prefAttempt, retryPref] = useState(0);
  const [listAttempt, retryList] = useState(0);
  const [prefFailed, setPrefFailed] = useState(false);
  const [listPhase, setListPhase] = useState<"loading"|"failed"|"ready">("loading");
  useEffect(() => {
    let current = true;
    void request<Subscription[]>("recruitmentSubscriptions").then(rows => {
      if (current) { setSubscriptions(rows); setListPhase("ready"); }
    }).catch(() => { if (current) setListPhase("failed"); });
    return () => {current = false;};
  }, [uid, listAttempt]);
  useEffect(() => {
    let current = true;
    void request<{enabled:boolean}>("preferences")
      .then(r => {if (current) setEnabled(r.enabled);})
      .catch(() => {if (current) setPrefFailed(true);});
    return () => {current = false;};
  }, [uid, prefAttempt]);
  return (
    <div className="event-tool">
      {prefFailed ? <p role="alert">募集案内の設定を読み込めませんでした。
        <button type="button" onClick={() => {setPrefFailed(false); retryPref(n => n+1);}}>募集案内の設定を再取得</button>
      </p> : enabled === undefined && <p role="status">募集案内の設定を確認中です。</p>}
      <label>
        <input
          type="checkbox"
          disabled={enabled === undefined || busy}
          checked={enabled ?? false}
          onChange={(e) => {
            setBusy(true);
            setError("");
            void request<{ enabled: boolean }>("preferences", {
              enabled: e.target.checked,
            })
              .then((response) => setEnabled(response.enabled))
              .catch((error) => setError(getFirebaseErrorMessage(error)))
              .finally(() => setBusy(false));
          }}
        />
        募集案内用IDを共有した主催者から案内を受け取る
      </label>
      <p>イベントで個別に希望した次回案内は、主催者ごとに解除できます。</p>
      {enabled && (
        <label>
          募集案内用ID
          <input
            readOnly
            value={uid}
            onFocus={(e) => e.currentTarget.select()}
          />
        </label>
      )}
      {enabled && <p>案内を受け取りたい主催者にIDを共有してください。</p>}
      {listPhase === "loading" && <p role="status">次回案内の希望先を確認中です。</p>}
      {listPhase === "failed" && <p role="alert">次回案内の希望一覧を読み込めませんでした。
        <button type="button" onClick={() => {setListPhase("loading"); retryList(n => n+1);}}>希望一覧を再取得</button>
      </p>}
      {listPhase === "ready" && !subscriptions.length && <p>次回案内を希望している主催者はありません。</p>}
      {subscriptions.length > 0 && (
        <div className="event-tool-stack">
          <strong>次回案内を希望している主催者</strong>
          {subscriptions.map(({ownerId, name}) => (
            <div className="event-tool-row" key={ownerId}>
              <span>{name || "主催者"}</span>
              <button type="button" disabled={busy} onClick={() => {
                setBusy(true);
                setError("");
                void request("recruitmentUnfollow", {ownerId})
                  .then(() => setSubscriptions(items => items.filter(item => item.ownerId !== ownerId)))
                  .catch((error) => setError(getFirebaseErrorMessage(error)))
                  .finally(() => setBusy(false));
              }}>次回案内の希望を解除</button>
            </div>
          ))}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

type EventQuestionnaireProps = {
  eventId: string;
  owner?: boolean;
  previous?: Pick<AizuEvent, "id" | "title" | "startAt" | "endAt">[];
  selectedId?: string;
  selectionVisit?: number;
  guard?: {current:{busy:boolean; dirty:boolean}};
  onOpened?:()=>void;
};

export function EventQuestionnaires(props: EventQuestionnaireProps) {
  return <Questionnaires key={`${props.eventId}:${Boolean(props.owner)}`} {...props} />;
}

function Questionnaires({
  eventId, owner = false, previous = [], selectedId, selectionVisit, guard, onOpened,
}: EventQuestionnaireProps) {
  const [access, setAccess] = useState<Access>();
  const closed = useDeadline(access?.closesAt);
  const [polls, setPolls] = useState<Poll[]>([]);
  const [nextPollPage, setNextPollPage] = useState<string | null>(null);
  const [selectedPoll, setSelectedPoll] = useState<Poll>();
  const [listPhase, setListPhase] = useState<ReadPhase>("loading");
  const [detailPhase, setDetailPhase] = useState<ReadPhase>("loading");
  const [retryList, refreshList] = useState(0);
  const [failedOlderPage, setFailedOlderPage] = useState(false);
  const [selected, setSelected] = useState(selectedId ?? "");
  const appliedSelection = useRef({selectedId, selectionVisit});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [version, refresh] = useState(0);
  const [accessVersion, refreshAccess] = useState(0);
  const poll = selectedPoll?.id === selected ? selectedPoll : undefined;

  const incompleteDelivery = poll?.initialExpired || (poll?.pending && poll.deadline <= Date.now());
  const [, updateClock] = useState(0);
  useEffect(() => {
    if (!poll?.deadline) return;
    let timer: number;
    const check = () => {
      window.clearTimeout(timer);
      const left = poll.deadline - Date.now();
      updateClock(n => n + 1);
      if (left > 0) timer = window.setTimeout(check, Math.min(left, 60000 - Date.now() % 60000));
    };
    timer = window.setTimeout(check, 0);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [poll?.deadline]);

  useEffect(() => {
    if (selectedId && (appliedSelection.current.selectedId !== selectedId ||
      appliedSelection.current.selectionVisit !== selectionVisit)) setSelected(selectedId);
    appliedSelection.current = {selectedId, selectionVisit};
  }, [selectedId, selectionVisit]);

  useEffect(() => {
    let active = true;
    setListPhase("loading");
    const options = { eventId };
    void request<{polls: Poll[]; next: string | null}>("pollPage", options)
      .then((r) => {
        if (active) {
          setPolls(r.polls);
          setNextPollPage(r.next);
          setListPhase("ready");
        }
      })
      .catch(() => {
        if (active) setListPhase("error");
      });
    return () => { active = false; };
  }, [eventId, owner, retryList]);

  useEffect(() => {
    if (owner) return;
    let active = true;
    void request<Access>("recruitmentStatus", { eventId })
      .then(access => { if (active) setAccess(access); })
      .catch(error => { if (active) setError(getFirebaseErrorMessage(error)); });
    return () => { active = false; };
  }, [eventId, owner, accessVersion]);

  useEffect(() => {
    let active = true;
    if (!selected) return;
    setDetailPhase("loading");
    const input = { eventId, pollId: selected };
    void request<Poll>("pollGet", input)
      .then((value) => { if (active) {
          setSelectedPoll(value);
          setDetailPhase("ready");
          if (owner) setPolls((items) => items.some((item) => item.id === value.id)
            ? items.map((item) => item.id === value.id ? value : item)
            : [value, ...items]);
        } })
      .catch(() => { if (active) setDetailPhase("error"); });
    return () => {
      active = false;
    };
  }, [eventId, owner, selected, version]);

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setNotice(await fn());
      refreshAccess(n => n + 1);
    } catch (e) {
      setError((e as {code?:string}).code === "functions/resource-exhausted"
        ? "配信人数が上限を超えました。対象を5,000人以内にしてください。"
        : getFirebaseErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const scoped = <T,>(action: string, input: QuestionnaireInput = {}) =>
    request<T>(action, { eventId, ...input });
  const loadOlderPolls = async () => {
    if (listPhase === "loading" || !nextPollPage) return;
    setListPhase("loading");
    setFailedOlderPage(false);
    try {
      const result = await scoped<{polls: Poll[]; next: string | null}>(
        "pollPage", {after: nextPollPage},
      );
      setPolls((previous) => {
        const ids = new Set(previous.map((item) => item.id));
        return [...previous, ...result.polls.filter((item) => !ids.has(item.id))];
      });
      setNextPollPage(result.next);
      setListPhase("ready");
    } catch {
      setFailedOlderPage(true);
      setListPhase("error");
    }
  };
  return (
    <section className="event-tool" aria-label="募集案内と追加アンケート">
      {!owner && access && (
        <details>
          <summary>次回の募集案内</summary>
          <p>{access.organizer || "この主催者"}の次回の募集案内を受け取ります。イベントへの申込とは別に設定できます。</p>
          <button type="button" disabled={busy} onClick={() => void run(async () => {
            const result = await scoped<{following: boolean}>(
              "recruitmentFollow", {enabled: !access.following},
            );
            setAccess((current) => current && {...current, following: result.following});
            return result.following ? "次回の募集案内を希望しました。" : "この主催者への希望を解除しました。";
          })}>{access.following ? "次回案内の希望を解除" : "次回案内を希望"}</button>
        </details>
      )}
      {owner && <RecruitmentRoster eventId={eventId} previous={previous} />}
      {access?.eligible && (
        <div>
          {(closed || !access.open) && <p role="status">募集受付は終了しました。</p>}
          {access.applicationStatus ? (
            <p>
              {applicationStatusLabel(access.applicationStatus)}。
              参加状況の確認・キャンセルは活動ページから行えます。
            </p>
          ) : access.declined ? (
            <p>今回は不参加と回答済みです。</p>
          ) : (
            <button
              type="button"
              disabled={busy || closed || !access.open}
              onClick={() =>
                void run(async () => {
                  await scoped("recruitmentDecline");
                  return "今回は不参加と回答しました。";
                })
              }
            >
              今回は不参加と回答
            </button>
          )}
        </div>
      )}
      {owner && <QuestionnaireCreate eventId={eventId} onSelect={id => {
        setSelected(id);
        refresh(n => n + 1);
      }} />}
      {selected && detailPhase !== "error" && <button type="button" disabled={busy}
        onClick={() => {setError(""); refresh(n => n+1);}}>選択中のアンケートを再取得</button>}
      {(polls.length > 0 || poll) && (
        <label>
          追加アンケート
          <select
            aria-label="追加アンケート"
            value={selected}
            disabled={busy}
            onChange={(e) => setSelected(e.target.value)}
          >
            <option value="">選択してください</option>
            {poll && !polls.some((item) => item.id === poll.id) && (
              <option value={poll.id}>{poll.title}</option>
            )}
            {polls.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title} · {format.format(item.deadline)} · {item.deadline <= Date.now() ? "終了" : item.pending ? "配信中" : "受付中"} · {item.id.slice(0, 8)}
              </option>
            ))}
          </select>
        </label>
      )}
      <ReadFeedback phase={listPhase}
        loading={polls.length ? "追加のアンケートを読み込み中です。" : "アンケート一覧を読み込み中です。"}
        error={failedOlderPage ? "追加のアンケートを取得できませんでした。" : "アンケート一覧を取得できませんでした。"}
        empty={!polls.length && !poll ? (nextPollPage
          ? "読み込んだ範囲に表示できるアンケートはありません。" : "表示できるアンケートはありません。") : undefined}
        onRetry={() => { if (failedOlderPage) void loadOlderPolls(); else refreshList(n => n + 1); }} />
      {nextPollPage && listPhase !== "error" && (
        <button type="button" disabled={listPhase === "loading" || busy} onClick={() => void loadOlderPolls()}>
          過去のアンケートを読み込む
        </button>
      )}
      {selected && <ReadFeedback phase={detailPhase}
        loading="選択中のアンケートを読み込み中です。"
        error="選択中のアンケートを取得できませんでした。"
        onRetry={() => refresh(n => n + 1)} />}
      {poll && (
        <div className="event-tool-stack">
          <p>{poll.eventTitle} {poll.startAt ? format.format(poll.startAt) + " 開催" : ""}</p>
          <strong>{owner && (incompleteDelivery ? "配信未完了（締切）　" : poll.pending ? "配信処理中　" : "配信済み　")}{poll.title}</strong>
          <p>配信対象　{poll.audience === "confirmed" ? "参加確定・出席済み" : "有効な申込者全員"}</p>
          {poll.deadline <= Date.now() && <p>回答受付は終了しました。</p>}
          <p>回答期限 {format.format(poll.deadline)}（日本時間）</p>
        </div>
      )}
      {owner
        ? <QuestionnaireDelivery eventId={eventId} poll={poll} version={version}
            onRefresh={() => refresh(n => n + 1)} setSelectedPoll={setSelectedPoll} />
        : <QuestionnaireAnswer guard={guard} onOpened={onOpened} selectedId={selectedId} eventId={eventId} poll={poll} version={version}
            onRefresh={() => refresh(n => n + 1)} />}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
