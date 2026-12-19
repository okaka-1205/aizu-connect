import { sourceLabel } from "../../lib/sourceLabel";
import { PastAttendeePicker } from "./PastAttendeePicker";
import { OrganizerQuestionTemplates } from "./OrganizerQuestionTemplates";
import { registrationNumber } from "../organization/organizationDashboardLogic";
import { PollSaved } from "./PollSaved";
import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { applicationStatusLabel } from "./applicationStatus";
import type { AizuEvent, EventApplication } from "../../types/domain";
import { createPortal } from "react-dom";
import { useDialogAccessibility } from "../../hooks/useDialogAccessibility";
import { httpsCallable } from "firebase/functions";
import { functions } from "../../lib/firebase";
import { getFirebaseErrorMessage } from "../../lib/appLogic";
import { tokyoTime } from "../../lib/applicationForms";
import { csvEscape } from "../../lib/eventUtils";
import "../../styles/event-tools.css";

type Audience = "confirmed" | "applicants";
type AudiencePreview = Record<Audience, { count: number; revision: string }>;

type Input = Record<string, unknown>;
async function request<T>(action: string, data: Input = {}) {
  return (
    await httpsCallable<Input, T>(
      functions,
      "eventQuestionnaires",
    )({ action, ...data })
  ).data;
}
type Draft<T> = {value:T; revision:string|null};
type Recruitment = {
  revision:string|null;
  targets: string[];
  applied: number;
  notComing: number;
  missing: number;
  preview: string[];
  open: boolean;
};
type Access = {
  following?: boolean;
  organizer?: string;
  eligible: boolean;
  declined: boolean;
  open: boolean;
  applicationStatus: EventApplication["status"] | null;
};
type Query = {
  label: string;
  kind: "single" | "multiple" | "text" | "dates";
  options: string[];
};
type Poll = {
  reminderRevision?:string|null;
  pending?: boolean;
  reminderAt?: number | null;
  reminderSentAt?: number | null;
  reminderCount?: number | null;
  initialCount?: number | null;
  initialSent?: number | null;
  initialExpired?: boolean;
  reminderResult?: "expired" | "retrying" | "processed" | null;
  eventTitle: string;
  startAt: number | null;
  id: string;
  title: string;
  deadline: number;
  audience: string;
  questions: Query[];
};
type Value = string | string[];
type Responses = {
  count: number;
  responses: { studentId: string; name: string; answers: Value[] }[];
};
const pollTemplates = [
  { name: "日程調整", label: "参加できる日時を選んでください", kind: "dates", options: "" },
  { name: "送迎", label: "送迎を希望しますか？", kind: "single", options: "希望する\n希望しない" },
  { name: "弁当", label: "弁当を希望しますか？", kind: "single", options: "希望する\n希望しない" },
];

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
  return createPortal(
    <div className="report-backdrop" onClick={close}>
      <div ref={ref} className="report-dialog event-tool" role="dialog"
        aria-modal="true" aria-label="追加アンケート" tabIndex={-1}
        onClick={event=>event.stopPropagation()}>
        <div className="event-tool-row">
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
  useEffect(() => {
    let current = true;
    void request<Subscription[]>("recruitmentSubscriptions").then((rows) => {
      if (current) setSubscriptions(rows);
    }).catch(() => {
      if (current) setError("次回案内の希望一覧を読み込めませんでした。");
    });
    void request<{ enabled: boolean }>("preferences")
      .then((r) => {
        if (current) setEnabled(r.enabled);
      })
      .catch(() => {
        if (current) setError("募集案内の設定を読み込めませんでした。");
      });
    return () => {
      current = false;
    };
  }, [uid]);
  return (
    <div className="event-tool">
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

export function EventQuestionnaires({
  eventId,
  owner = false,
  previous = [],
  selectedId,
  selectionVisit,
  guard,
  onOpened,
}: {
  onOpened?:()=>void;
  guard?: {current:{busy:boolean; dirty:boolean}};
  eventId: string;
  owner?: boolean;
  previous?: Pick<AizuEvent, "id" | "title" | "startAt" | "endAt">[];
  selectedId?: string;
  selectionVisit?: number;
}) {
  const [settings, setSettings] = useState<Recruitment>();
  const [rosterVerified, setRosterVerified] = useState(false);
  const rosterRequest = useRef(0);
  const [access, setAccess] = useState<Access>();
  const [rosterDraft, setRosterDraft] = useState<Draft<string>>();
  const targetDraft = rosterDraft?.value;
  const setTargetDraft = (value?:string) => setRosterDraft(current => value === undefined
    ? undefined : {value, revision:current ? current.revision : settings?.revision ?? null});
  const rosterConflict = rosterDraft && rosterDraft.revision !== (settings?.revision ?? null);
  const targets = targetDraft ?? settings?.targets.join("\n") ?? "";
  const [followersDone, setFollowersDone] = useState(false);
  const rosterFull = new Set(targets.split(/\s+/).filter(Boolean)).size >= 100;
  const [followersCursor, setFollowersCursor] = useState<string | null>(null);
  const [unimportedFollowers, setUnimportedFollowers] = useState<string[]>([]);
  const [previousId, setPreviousId] = useState("");
  const previousSelection = useRef(0);
  const [previousRoster, setPreviousRoster] = useState<{sourceId: string; targets: string[]} | null>(null);
  const previousSource = previous.find(event => event.id === previousId);
  const previousTargets = previousSource && previousRoster?.sourceId === previousSource.id
    ? previousRoster.targets : undefined;
  const [polls, setPolls] = useState<Poll[]>([]);
  const [nextPollPage, setNextPollPage] = useState<string | null>(null);
  const [selectedPoll, setSelectedPoll] = useState<Poll>();
  const [loadingPolls, setLoadingPolls] = useState(false);
  const [selected, setSelected] = useState(selectedId ?? "");
  const [reminderDrafts, setReminderDrafts] = useState<Record<string, Draft<string>>>({});
  const formatReminderInput = (millis?: number | null) =>
    millis ? new Date(millis + 9 * 3600_000).toISOString().slice(0, 16) : "";
  const reminderInput = reminderDrafts[selected]?.value ?? formatReminderInput(
    selectedPoll?.id === selected ? selectedPoll.reminderAt : null,
  );
  const setReminderInput = (value: string) =>
    setReminderDrafts(drafts => ({...drafts, [selected]: {
      value, revision:drafts[selected] ? drafts[selected].revision : selectedPoll?.reminderRevision ?? null,
    }}));
  const [summary, setSummary] = useState<Responses>();
  const [storedAnswers, setStoredAnswers] = useState<Value[]>([]);
  const [answerRevision, setAnswerRevision] = useState<string|null>(null);
  const [answerDrafts, setAnswerDrafts] = useState<Record<string, Draft<Value[]>>>({});
  const answerConflict = answerDrafts[selected] && answerDrafts[selected].revision !== answerRevision;
  const answers = answerDrafts[selected]?.value ?? storedAnswers;
  const appliedSelection = useRef({selectedId, selectionVisit});
  const [ready, setReady] = useState(false);
  const [title, setTitle] = useState("");
  const [deadline, setDeadline] = useState("");
  const [audience, setAudience] = useState<Audience>("confirmed");
  const [questions, setQuestions] = useState([
    { label: "", kind: "dates", options: "" },
  ]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [version, refresh] = useState(0);
  const onSaved = useContext(PollSaved);
  const opened = useEffectEvent(() => onOpened?.());
  useEffect(() => {
    if (ready && selectedId && selected === selectedId && selectedPoll?.id === selected && selectedPoll.eventTitle) opened();
  }, [ready, selectedId, selected, selectedPoll]);
  useLayoutEffect(() => {
    if (guard) guard.current = {busy, dirty:Object.keys(answerDrafts).length > 0};
  }, [guard, busy, answerDrafts]);
  const [initialRetry, retryInitial] = useState(0);
  const [initialFailed, setInitialFailed] = useState(false);
  const [requestId, newRequestId] = useState(() => crypto.randomUUID());
  const [preview, setPreview] = useState<AudiencePreview>();
  const [confirmation, setConfirmation] = useState("");
  const recipientCount = preview?.[audience].count;
  const draft = JSON.stringify([title, deadline, audience, questions, requestId, preview?.[audience].revision]);
  const confirmed = confirmation === draft;
  const [previewOpen, setPreviewOpen] = useState(false);
  const previewDetails = useRef<HTMLDetailsElement>(null);
  const questionErrors = questions.map(question => {
    if (!question.label.trim()) return "設問を入力してください。";
    if (question.kind === "text") return "";
    const options = question.options.split("\n").map(value => value.trim()).filter(Boolean);
    if (options.length < 2 || options.length > 16) return "選択肢を2〜16件入力してください。";
    if (options.some(value => value.length > 80)) return "選択肢は1件80文字以内にしてください。";
    if (new Set(options).size !== options.length) return "重複する選択肢があります。";
    return "";
  });
  const templateRows = questions.filter(q => q.label.trim() || q.options.trim());
  const incomplete = questions.findIndex((q, i) =>
    (q.label.trim() || q.options.trim()) && questionErrors[i]);
  const deadlineMillis = deadline ? tokyoTime(deadline).getTime() : NaN;
  const deadlineInvalid = !Number.isFinite(deadlineMillis) || deadlineMillis <= Date.now() ||
    deadlineMillis > Date.now() + 365 * 86400_000;
  const invalidDraft = !title.trim() || deadlineInvalid || questionErrors.some(Boolean);
  const [rosterVersion, reloadRoster] = useState(0);
  const [publishedConflict, setPublishedConflict] = useState(false);
  const poll = selectedPoll?.id === selected ? selectedPoll : undefined;
  const incompleteDelivery = poll?.initialExpired || (poll?.pending && poll.deadline <= Date.now());
  const reminderConflict = reminderDrafts[selected] &&
    reminderDrafts[selected].revision !== (poll?.reminderRevision ?? null);
  const earliest = formatReminderInput(Date.now() + 60_000);
  const latest = formatReminderInput(poll ? poll.deadline - 15 * 60_000 - 1 : null);
  const canSchedule = earliest <= latest;
  const validReminder = !!reminderInput && reminderInput >= earliest && reminderInput <= latest;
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
    const options = { eventId };
    void request<{polls: Poll[]; next: string | null}>("pollPage", options)
      .then((r) => {
        if (active) {
          setPolls(r.polls);
          setNextPollPage(r.next);
        }
      })
      .catch(() => { if (active) setInitialFailed(true); });
    if (owner) void request<AudiencePreview>("pollPreview", options)
      .then(r => {if (active) setPreview(r);})
      .catch(() => {if (active) setInitialFailed(true);});
    return () => { active = false; };
  }, [eventId, owner, initialRetry]);

  useEffect(() => {
    let active = true;
    const options = {eventId};
    if (owner) {
      const requestId = ++rosterRequest.current;
      void request<Recruitment>("recruitmentList", options)
        .then((r) => {
          if (active && rosterRequest.current === requestId) {
            setSettings(r);
            setRosterVerified(true);
          }
        })
        .catch((e) => {
          if (active && rosterRequest.current === requestId) setError(getFirebaseErrorMessage(e));
        });
    } else {
      void request<Access>("recruitmentStatus", options)
        .then((r) => {
          if (active) setAccess(r);
        })
        .catch((e) => {
          if (active) setError(getFirebaseErrorMessage(e));
        });
    }
    return () => {
      active = false;
    };
  }, [eventId, owner, rosterVersion]);

  useEffect(() => {
    let active = true;
    setSummary(undefined);
    setStoredAnswers([]);
    setReady(false);
    if (!selected) return;
    const input = { eventId, pollId: selected };
    void request<Poll>("pollGet", input)
      .then((value) => { if (active) {
          setSelectedPoll(value);
          if (owner) setPolls((items) => items.some((item) => item.id === value.id)
            ? items.map((item) => item.id === value.id ? value : item)
            : [value, ...items]);
        } })
      .catch((e) => { if (active) setError(getFirebaseErrorMessage(e)); });
    if (owner) {
      void request<Responses>("pollSummary", input)
        .then((r) => {
          if (active) setSummary(r);
        })
        .catch((e) => {
          if (active) setError(getFirebaseErrorMessage(e));
        });
    } else {
      void request<{ answers: Value[] | null; revision:string|null }>("pollAnswer", input)
        .then((r) => {
          if (active) {
            setStoredAnswers(r.answers ?? []);
            setAnswerRevision(r.revision ?? null);
            setReady(true);
          }
        })
        .catch((e) => {
          if (active) setError(getFirebaseErrorMessage(e));
        });
    }
    return () => {
      active = false;
    };
  }, [eventId, owner, selected, version]);

  const run = async (fn: () => Promise<string>, reload = true) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setNotice(await fn());
      if (reload) reloadRoster(n => n + 1);
    } catch (e) {
      const code = (e as {code?:string}).code;
      if (code === "functions/aborted" || code === "functions/out-of-range") {
        refresh(n => n + 1);
        reloadRoster(n => n + 1);
        setError(code === "functions/aborted"
          ? "別の画面で更新されました。最新の保存内容を確認してください。"
          : "回答受付は終了しました。");
        return;
      }
      setError(code === "functions/resource-exhausted"
        ? "配信人数が上限を超えました。対象を5,000人以内にしてください。"
        : getFirebaseErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const scoped = <T,>(action: string, input: Input = {}) =>
    request<T>(action, { eventId, ...input });
  if (!owner && !access && !polls.length && !selected && !nextPollPage && !error && !initialFailed) return null;
  const loadOlderPolls = async () => {
    setLoadingPolls(true);
    setError("");
    try {
      const result = await scoped<{polls: Poll[]; next: string | null}>(
        "pollPage", {after: nextPollPage},
      );
      setPolls((previous) => {
        const ids = new Set(previous.map((item) => item.id));
        return [...previous, ...result.polls.filter((item) => !ids.has(item.id))];
      });
      setNextPollPage(result.next);
    } catch (error) {
      setError(getFirebaseErrorMessage(error));
    } finally {
      setLoadingPolls(false);
    }
  };
  function download(current: Poll, summary: Responses) {
    const rows = [
      ["受付番号", "参加者", ...current.questions.map((q, index) => `${index + 1}. ${q.label}`)],
      ...summary.responses.map((answer) => [
        registrationNumber(eventId, answer.studentId), answer.name,
        ...answer.answers.map((v) => (Array.isArray(v) ? JSON.stringify(v) : v)),
      ]),
    ];
    const url = URL.createObjectURL(
      new Blob(
        [
          "\uFEFF" +
            rows.map((row) => row.map(csvEscape).join(",")).join("\r\n"),
        ],
        { type: "text/csv;charset=utf-8" },
      ),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "追加アンケート.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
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
      {owner && (
        <details>
          <summary>募集対象と未回答者への案内</summary>
          <button type="button" disabled={busy || !settings?.open || rosterFull || followersDone} onClick={() => void run(async () => {
            const result = unimportedFollowers.length ?
              {targets: unimportedFollowers, next: followersCursor} :
              await scoped<{targets: string[]; next: string | null}>(
                "recruitmentFollowers", {after: followersCursor},
              );
            const existing = [...new Set(targets.split(/\s+/).filter(Boolean))];
            const available = result.targets.filter(id => !existing.includes(id));
            const capacity = Math.max(0, 100 - existing.length);
            const imported = available.slice(0, capacity);
            setTargetDraft([...existing, ...imported].join("\n"));
            setUnimportedFollowers(available.slice(capacity));
            setFollowersCursor(result.next);
            setFollowersDone(!result.next && available.length <= capacity);
            return `${imported.length}人のIDを取り込みました。${available.length > capacity || result.next ?
              "未取込の希望者がいます。対象を分けて確認してください。" : "対象を確認して保存してください。"}`;
          }, false)}>次回案内を希望した人を取り込む</button>
          {rosterFull && <p>上限の100人です。対象を減らすと続きから取り込めます。</p>}
          {!!unimportedFollowers.length && <p>このページの未取込 {unimportedFollowers.length}人</p>}
          {followersCursor && <p>次のページにも候補がいます。</p>}
          {followersDone && <p>最後のページまで確認しました。
            <button type="button" disabled={busy} onClick={() => {
              setFollowersDone(false);
              setFollowersCursor(null);
            }}>先頭から再確認する</button>
          </p>}
          <PastAttendeePicker eventId={eventId} events={previous} targets={targets}
            disabled={busy || !settings?.open} onAdd={setTargetDraft}/>
          <label>
            募集案内用ID（1行に1人、100人まで）
            <textarea
              value={targets}
              disabled={busy}
              onChange={(e) => setTargetDraft(e.target.value)}
            />
          </label>
          <div className="event-tool-row">
            <label>
              参照する前回のイベント
              <select
                value={previousId}
                onChange={(e) => {
                  previousSelection.current++;
                  setPreviousId(e.target.value);
                  setPreviousRoster(null);
                }}
              >
                <option value="">選択してください</option>
                {previous
                  .filter((e) => e.id !== eventId)
                  .map((e) => (
                    <option key={e.id} value={e.id}>
                      {sourceLabel(e, previous)}
                    </option>
                  ))}
              </select>
            </label>
            <button
              type="button"
              disabled={busy || !previousId || !settings?.open}
              onClick={() =>
                void run(async () => {
                  const sourceId = previousId;
                  const selection = previousSelection.current;
                  const r = await scoped<{ targets: string[] }>(
                    "recruitmentSave",
                    { previousEventId: sourceId },
                  ).catch(error => {
                    if (previousSelection.current === selection) throw error;
                  });
                  if (!r || previousSelection.current !== selection) return "";
                  setPreviousRoster({sourceId, targets: r.targets});
                  return "前回の対象を取得しました。追加または置き換えを選択してください。";
                }, false)
              }
            >
              前回の対象を読み込む
            </button>
          </div>
          {previousTargets && <div className="event-tool-row">
            <small>参照元「{previousSource && sourceLabel(previousSource, previous)}」・有効な対象 {previousTargets.length}人・新規 {
              previousTargets.filter(id => !targets.split(/\s+/).includes(id)).length
            }人</small>
            <button type="button" disabled={busy} onClick={() => void run(async () => {
              const merged = [...new Set([...targets.split(/\s+/).filter(Boolean), ...previousTargets])];
              if (merged.length > 100) throw new Error("現在の入力と合わせると100人を超えます。対象を確認してください。");
              setTargetDraft(merged.join("\n"));
              setPreviousRoster(null);
              return "前回の対象を追加しました。確認して保存してください。";
            }, false)}>現在の入力に追加</button>
            <button type="button" disabled={busy} onClick={() => {
              if (targetDraft !== undefined && !window.confirm("編集中の募集対象を置き換えますか？")) return;
              setTargetDraft(previousTargets.join("\n"));
              setPreviousRoster(null);
            }}>前回の対象で置き換え</button>
          </div>}
          {rosterConflict && <div role="alert">
            <p>保存済みの募集対象が変更されました。下の内容と入力を比較してください。</p>
            <textarea aria-label="最新の募集対象" readOnly value={settings?.targets.join("\n") ?? ""}/>
            <button type="button" disabled={busy} onClick={() =>
              setRosterDraft({value:targets, revision:settings?.revision ?? null})}>最新の対象を確認して編集を続ける</button>
          </div>}
          <button
            type="button"
            disabled={busy || !rosterVerified || !!rosterConflict || !settings?.open}
            onClick={() =>
              void run(async () => {
                const saved = await scoped<{targets: string[]; revision:string}>("recruitmentSave", {
                  revision: rosterDraft ? rosterDraft.revision : settings?.revision,
                  targets: targets.trim().split(/\s+/).filter(Boolean),
                }).catch(error => {
                  if (error.code === "functions/failed-precondition") {
                    setError("募集案内への同意がないか、無効なIDがあります。対象を確認してください。入力は残っています。");
                    return null;
                  }
                  throw error;
                });
                if (!saved) return "";
                rosterRequest.current++;
                setRosterVerified(false);
                setSettings(current => current && {...current, targets: saved.targets, revision:saved.revision});
                setTargetDraft(undefined);
                reloadRoster(n => n + 1);
                return "募集対象を保存しました。";
              }, false)
            }
          >
            募集対象を保存
          </button>
          {settings && !rosterVerified && <p role="status">最新の対象の集計結果を確認できるまで再案内できません。</p>}
          {settings && rosterVerified && (
            <p>
              申込済み {settings.applied}人・不参加 {settings.notComing}
              人・未回答 {settings.missing}人
            </p>
          )}
          <button
            type="button"
            disabled={busy || !rosterVerified || !settings?.open || !settings.missing ||
                targets !== settings.targets.join("\n")}
            onClick={() =>
              void run(async () => {
                const r = await scoped<{ sent: number }>("recruitmentRemind", {preview: settings?.preview});
                return r.sent + "人に案内しました。";
              })
            }
          >
            {rosterVerified ? `未回答 ${settings?.missing ?? 0} 人に再案内` : "未回答者に再案内"}
          </button>
          {settings && targets !== settings.targets.join("\n") &&
            <p>再案内の前に変更を保存するか、対象を再取得してください。</p>}
          <button type="button" disabled={busy} onClick={() => void run(async () => {
            if (targetDraft !== undefined && !window.confirm("編集中の募集対象を破棄しますか？")) return "";
            rosterRequest.current++;
            const updated = await scoped<Recruitment>("recruitmentList");
            setSettings(updated);
            setRosterVerified(true);
            setTargetDraft(undefined);
            return "保存済みの募集対象を再取得しました。";
          }, false)}>編集を破棄して対象を再取得</button>
        </details>
      )}
      {access?.eligible && (
        <div>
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
              disabled={busy || !access.open}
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
      {owner && (
        <details>
          <summary>追加アンケートを作成</summary>
          <form
            onChange={() => setConfirmation("")}
            onSubmit={(e) => {
              e.preventDefault();
              if (!confirmed || busy || publishedConflict || invalidDraft) return;
              void run(async () => {
                try {
                  const result = await scoped<{sent?: number}>("pollCreate", {
                    pollId: requestId,
                    title,
                    deadline: tokyoTime(deadline).getTime(),
                    audience,
                    audienceRevision: preview?.[audience].revision,
                    questions: questions.map((q) => ({
                      ...q,
                      options: q.options
                        .split("\n")
                        .map((v) => v.trim())
                        .filter(Boolean),
                    })),
                  });
                  setSelected(requestId);
                  setPublishedConflict(false);
                  newRequestId(crypto.randomUUID());
                  setConfirmation("");
                  setTitle("");
                  refresh(n => n + 1);
                  return result.sent ? `「${title.trim()}」の初回通知を${result.sent}人に送りました。` :
                    `「${title.trim()}」の初回通知が新たに届いた参加者はいません。配信状況をご確認ください。`;
                } catch (error) {
                  const saved = await scoped<Poll>("pollGet", {pollId: requestId}).catch(() => undefined);
                  if (saved || (error as {code?: string}).code === "functions/already-exists") {
                    setSelected(requestId);
                    setConfirmation("");
                    setPublishedConflict(true);
                    refresh(n => n + 1);
                    setError(saved?.pending
                      ? `「${saved.title}」を保存しました。未送信の通知から配信を再開してください。`
                      : `「${saved?.title ?? title.trim()}」の配信状況を確認してください。`);
                    return "";
                  }
                  const code = (error as {code?: string}).code;
                  if (code === "functions/aborted" || code === "functions/failed-precondition") {
                    setConfirmation("");
                    setPreview(undefined);
                    setPreview(await scoped<AudiencePreview>("pollPreview"));
                  }
                  throw error;
                }
              }, false);
            }}
          >
            <fieldset className="poll-create-fields" disabled={busy}>
              <label>
                タイトル
                <input
                  required
                  maxLength={100}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
              <label>
                対象
                <select
                  value={audience}
                  onChange={(e) => setAudience(e.target.value as Audience)}
                >
                  <option value="confirmed">参加確定・出席済み</option>
                  <option value="applicants">有効な申込者全員</option>
                </select>
              </label>
              <label>
                回答期限（日本時間）
                <input
                  type="datetime-local"
                  value={deadline}
                  onChange={(e) => setDeadline(e.target.value)}
                  required
                />
              </label>
              <fieldset>
                <legend>設問テンプレートを追加</legend>
                <div className="event-tool-row">
                  {pollTemplates.map(({name, ...question}) => (
                    <button key={name} type="button" disabled={questions.length >= 8}
                      onClick={() => setQuestions((current) => current.length === 1 && !current[0]?.label && !current[0]?.options
                        ? [question] : [...current, question])}>{name}</button>
                  ))}
                </div>
              </fieldset>
              <OrganizerQuestionTemplates
                kind="poll"
                validation={incomplete < 0 ? undefined : `設問${incomplete+1}：${questionErrors[incomplete]}`}
                questions={templateRows.map(question => ({
                  ...question,
                  options: question.options.split("\n").map(option => option.trim()).filter(Boolean),
                }))}
                apply={(saved, mode) => {
                  const copies = saved.map(question => ({ ...question, options: question.options.join("\n") }));
                  setConfirmation("");
                  setQuestions(current => mode === "replace" ? copies : [
                    ...current.filter(question => question.label.trim() || question.options.trim()),
                    ...copies,
                  ]);
                }}
              />
              {questions.map((q, i) => (
                <fieldset key={i}>
                  <legend>質問 {i + 1}</legend>
                  <label>
                    設問
                    <input
                      required
                      maxLength={120}
                      value={q.label}
                      onChange={(e) =>
                        setQuestions((list) =>
                          list.map((a, n) =>
                            n === i ? { ...a, label: e.target.value } : a,
                          ),
                        )
                      }
                    />
                  </label>
                  <label>
                    回答形式
                    <select
                      value={q.kind}
                      onChange={(e) =>
                        setQuestions((list) =>
                          list.map((a, n) =>
                            n === i ? { ...a, kind: e.target.value } : a,
                          ),
                        )
                      }
                    >
                      <option value="dates">参加可能な候補日</option>
                      <option value="single">単一選択</option>
                      <option value="multiple">複数選択</option>
                      <option value="text">自由記述</option>
                    </select>
                  </label>
                  {q.kind !== "text" && (
                    <label>
                      選択肢（1行に1件、2〜16件、各80文字まで）
                      <textarea
                        required
                        value={q.options}
                        onChange={(e) =>
                          setQuestions((list) =>
                            list.map((a, n) =>
                              n === i ? { ...a, options: e.target.value } : a,
                            ),
                          )
                        }
                      />
                    </label>
                  )}
                  {questionErrors[i] && <p>{questionErrors[i]}</p>}
                  {questions.length > 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmation("");
                        setQuestions(list => list.filter((_, n) => n !== i));
                      }}
                    >
                      この設問を削除
                    </button>
                  )}
                </fieldset>
              ))}
              <button
                type="button"
                disabled={questions.length >= 8}
                onClick={() => {
                  setConfirmation("");
                  setQuestions((list) => [
                    ...list,
                    { label: "", kind: "single", options: "" },
                  ]);
                }}
              >
                設問を追加
              </button>
              {deadline && deadlineInvalid && <p>回答期限を現在より後、365日以内にしてください。</p>}
              <p>配信対象 {recipientCount ?? "確認中"} 人（上限5,000人・送信時に再確認）</p>
              <button type="button" disabled={busy} onClick={() => void run(async () => {
                setConfirmation("");
                setPreview(await scoped<AudiencePreview>("pollPreview"));
                return "最新の配信対象を取得しました。";
              }, false)}>配信対象を更新</button>
              {recipientCount === 0 && <p>配信対象がいません。対象を変更するか、参加状況を確認してください。</p>}
              <details ref={previewDetails} open={previewOpen} onToggle={e => setPreviewOpen(e.currentTarget.open)}>
                <summary>配信内容をプレビュー</summary>
                <h3>{title || "タイトル未入力"}</h3>
                <p>すべての設問に回答が必要です。</p>
                <p>{audience === "confirmed" ? "参加確定・出席済み" : "有効な申込者全員"} · {recipientCount ?? "確認中"}人</p>
                <p>回答期限 {deadline ? Number.isFinite(deadlineMillis) ? format.format(deadlineMillis) : "日時を確認してください" : "未入力"}（日本時間）</p>
                <p>回答者の氏名と回答は主催者が確認できます。</p>
                <ol>
                  {questions.map((question, index) => (
                    <li key={index}>
                      <strong>{question.label || "設問未入力"}</strong>
                      {question.kind === "text" ? <p>自由記述</p> : (
                        <><p>{question.kind === "single" ? "単一選択" : question.kind === "dates" ? "参加可能な候補日（複数選択）" : "複数選択"}</p><ul>{question.options.split("\n").filter(line => line.trim()).map((line, n) => <li key={n}>{line.trim()}</li>)}</ul></>
                      )}
                    </li>
                  ))}
                </ol>
              </details>
              {busy ? <p>処理の完了をお待ちください。</p>
                : invalidDraft ? <p>タイトル・期限・設問を入力すると内容を確認できます。</p>
                : !previewOpen ? <button type="button" onClick={() => {
                  setPreviewOpen(true);
                  previewDetails.current?.querySelector("summary")?.focus();
                }}>内容を確認</button>
                : !confirmed ? <p>プレビューで内容を確認し、下の欄にチェックしてください。編集後は再確認が必要です。</p>
                : <p>配信内容を確認済みです。</p>}
              <label>
                  <input type="checkbox" required checked={confirmed} disabled={invalidDraft || busy || !previewOpen}
                    onChange={e => { e.stopPropagation(); setConfirmation(e.target.checked ? draft : ""); }} />
                  宛先・設問・締切を確認しました
              </label>
              <div className="poll-submit-actions">
                <button type="submit" className="primary-action"
                  disabled={busy || publishedConflict || invalidDraft || !confirmed || !recipientCount || recipientCount > 5000}>
                  配信
                </button>
              </div>
              {publishedConflict && (
                <button type="button" onClick={() => {
                  newRequestId(crypto.randomUUID());
                  setPublishedConflict(false);
                  setError("");
                }}>
                  入力内容を別のアンケートとして使う
                </button>
              )}
            </fieldset>
          </form>
        </details>
      )}
      {initialFailed && <div role="alert">
        アンケート一覧または対象人数を取得できませんでした。
        <button type="button" disabled={busy} onClick={() => {
          setInitialFailed(false);
          retryInitial(n => n + 1);
        }}>一覧と対象人数を再取得</button>
      </div>}
      {selected && <button type="button" disabled={busy}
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
      {nextPollPage && (
        <button type="button" disabled={loadingPolls || busy} onClick={() => void loadOlderPolls()}>
          過去のアンケートを読み込む
        </button>
      )}
      {poll && (
        <div className="event-tool-stack">
          <p>{poll.eventTitle} {poll.startAt ? format.format(poll.startAt) + " 開催" : ""}</p>
          <strong>{owner && (incompleteDelivery ? "配信未完了（締切）　" : poll.pending ? "配信処理中　" : "配信済み　")}{poll.title}</strong>
          {owner && poll.initialCount != null && <p>初回通知 {poll.initialSent ?? 0}人 / 配信開始時の対象 {poll.initialCount}人
            {incompleteDelivery ? "（締切到達）" : poll.pending ? "（配信が途中です）" : "（辞退・回答済みなどは送信対象外）"}</p>}
          {owner && poll.pending && poll.deadline > Date.now() &&
            <button type="button" disabled={busy} onClick={() => void run(async () => {
              const result = await scoped<{sent?: number}>("pollResume",{pollId:poll.id});
              refresh(n => n + 1);
              return result.sent ? `「${poll.title}」の初回通知を${result.sent}人に送りました。` :
                `「${poll.title}」の初回通知が新たに届いた参加者はいません。`;
            }, false)}>未送信の通知を再開</button>}
          <p>配信対象　{poll.audience === "confirmed" ? "参加確定・出席済み" : "有効な申込者全員"}</p>
          {poll.deadline <= Date.now() && <p>回答受付は終了しました。</p>}
          <p>回答期限 {format.format(poll.deadline)}（日本時間）</p>
          {owner && poll.reminderResult === "expired" && <p role="status">締切までに自動リマインドを完了できませんでした。通知 {poll.reminderCount ?? 0}人。</p>}
          {owner && poll.deadline > Date.now() && poll.reminderResult === "retrying" && <p role="status">自動リマインドを再試行します。</p>}
          {owner && poll.reminderSentAt && <p>前回処理 {format.format(poll.reminderSentAt)}（日本時間） · 通知 {poll.reminderCount ?? "不明"}人</p>}
          {owner && poll.deadline > Date.now() && (
            <details>
              <summary>締切前の自動リマインド</summary>
              {poll.reminderAt && <p>予約中 {format.format(poll.reminderAt)}（日本時間）</p>}
              <p>締切の15分より前に予約してください。予約時刻以降に、未回答の対象者へ通知します。</p>
              <label>通知予定（日本時間）
                <input type="datetime-local" value={reminderInput} disabled={busy || !canSchedule}
                  min={earliest} max={latest}
                  onChange={(e) => setReminderInput(e.target.value)} />
              </label>
              {!canSchedule ? <p>締切が近いため新しい予約はできません。</p> :
                reminderInput && !validReminder && <p>現在より後で締切の15分より前の時刻を選んでください。</p>}
              {reminderConflict && <p role="alert">
                予約が変更されました。{!poll.reminderAt && "現在は予約なしです。"}
                <button type="button" disabled={busy} onClick={() => setReminderDrafts(drafts => ({...drafts, [selected]: {value:reminderInput, revision:poll.reminderRevision ?? null}}))}>
                  最新の予約を確認して編集を続ける
                </button>
              </p>}
              {reminderDrafts[poll.id] !== undefined && <p>通知予定の変更は未保存です。</p>}
              <div className="event-tool-row">
                <button type="button" disabled={busy || !!reminderConflict || !validReminder} onClick={() => void run(async () => {
                  const at = tokyoTime(reminderInput).getTime();
                  if (at <= Date.now() || at + 15 * 60_000 >= poll.deadline) {
                    updateClock(n => n + 1);
                    return "予約可能な時間を確認してください。";
                  }
                  const saved = await scoped<{revision:string}>("pollSetReminder", {pollId: poll.id, at, revision:poll.reminderRevision ?? null});
                  setSelectedPoll(current => current?.id === poll.id
                    ? {...current, reminderRevision:saved.revision, reminderAt: at, reminderResult: undefined, reminderCount: undefined, reminderSentAt: undefined}
                    : current);
                  setReminderDrafts(drafts => {
                    const next = {...drafts};
                    delete next[poll.id];
                    return next;
                  });
                  refresh((n) => n + 1);
                  return "自動リマインドを予約しました。";
                }, false)}>予約を保存</button>
                {poll.reminderAt && <button type="button" disabled={busy} onClick={() => void run(async () => {
                  const saved = await scoped<{revision:string}>("pollSetReminder", {pollId: poll.id, at: null, revision:poll.reminderRevision ?? null});
                  setSelectedPoll(current => current?.id === poll.id ? {...current, reminderRevision:saved.revision, reminderAt: null, reminderResult:undefined} : current);
                  setReminderDrafts(drafts => {
                    const next = {...drafts};
                    delete next[poll.id];
                    return next;
                  });
                  refresh((n) => n + 1);
                  return "自動リマインドを解除しました。";
                }, false)}>予約を解除</button>}
              </div>
            </details>
          )}
          {owner && summary && (
            <>
              <p>
                回答済み {summary.responses.length} / {summary.count}人・未回答{" "}
                {summary.count - summary.responses.length}人
              </p>
              {summary.count > 0 && (
                <label className="poll-response-rate">
                  回答率 {Math.round(summary.responses.length / summary.count * 100)}%
                  <progress value={summary.responses.length} max={summary.count} />
                </label>
              )}
              {poll.questions.map((q, i) =>
                (
                  <section key={i}>
                    <h3>{i + 1}. {q.label}</h3>
                    {q.kind === "text" && <p>自由記述の内容は参加者別の回答CSVで確認できます。</p>}
                    {q.options.map((option) => (
                      <p key={option}>
                        {option}{" "}
                        {
                          summary.responses.filter((r) =>
                            r.answers[i]?.includes(option),
                          ).length
                        }
                        人
                      </p>
                    ))}
                  </section>
                ),
              )}
              <button type="button" onClick={() => download(poll, summary)}>
                参加者別の回答をCSV出力
              </button>
              <button
                type="button"
                disabled={
                  busy ||
                  poll.deadline <= Date.now() ||
                  poll.pending || summary.count === summary.responses.length
                }
                onClick={() =>
                  void run(async () => {
                    const r = await scoped<{ sent: number }>("pollRemind", {
                      pollId: poll.id,
                    });
                    refresh(n => n + 1);
                    return r.sent ? r.sent + "人に再通知しました。" : "今回、新たに通知した参加者はいません。";
                  }, false)
                }
              >
                未回答者に再通知
              </button>
            </>
          )}
          {!owner && ready && poll.eventTitle && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (busy || answerConflict || poll.deadline <= Date.now()) return;
                const invalidIndex = poll.questions.findIndex((q, i) => {
                  const answer = answers[i];
                  return q.kind === "text" ? !String(answer ?? "").trim() :
                    !Array.isArray(answer) || answer.length === 0;
                });
                if (invalidIndex >= 0) {
                  setError(`設問${invalidIndex + 1}「${poll.questions[invalidIndex]?.label}」に回答してください。`);
                  e.currentTarget.querySelectorAll("fieldset")[invalidIndex]
                    ?.querySelector<HTMLElement>("input, textarea")?.focus();
                  return;
                }
                void run(async () => {
                  await scoped("pollRespond", {
                    revision: answerRevision,
                    pollId: poll.id,
                    answers: poll.questions.map((_, i) => answers[i] ?? ""),
                  });
                  onSaved?.(eventId, poll.id);
                  setAnswerDrafts(drafts => {
                    const next = {...drafts};
                    delete next[poll.id];
                    return next;
                  });
                  refresh(n => n + 1);
                  return "回答を保存しました。";
                }, false);
              }}
            >
              <p>回答は主催者に届きます。締切前は修正できます。</p>
              {answerConflict && <div role="alert">
                <p>別の画面で保存された回答</p>
                <ol>{storedAnswers.map((value,index) => <li key={index}>
                  {poll.questions[index]?.label}　{Array.isArray(value) ? value.join("、") : value}
                </li>)}</ol>
                <button type="button" onClick={() => setAnswerDrafts(drafts => ({
                  ...drafts, [selected]:{value:answers, revision:answerRevision},
                }))}>最新の回答を確認して編集を続ける</button>
                <button type="button" onClick={() => setAnswerDrafts(drafts => {
                  const next = {...drafts};
                  delete next[selected];
                  return next;
                })}>入力を破棄して最新の回答を使用</button>
              </div>}
              {poll.questions.map((q, i) => {
                const update = (value: Value) =>
                  setAnswerDrafts(drafts => ({...drafts, [poll.id]: {
                    revision: drafts[selected] ? drafts[selected].revision : answerRevision,
                    value: Object.assign([...(drafts[poll.id]?.value ?? answers)], {[i]: value}),
                  }}));
                const current = answers[i];
                return (
                  <fieldset
                    key={i}
                    disabled={poll.deadline <= Date.now() || busy}
                  >
                    <legend>{i + 1}. {q.label}（必須）</legend>
                    {q.kind === "text" ? (
                      <textarea
                        aria-label={q.label}
                        required
                        maxLength={1000}
                        value={String(current ?? "")}
                        onChange={(e) => update(e.target.value)}
                      />
                    ) : (
                      q.options.map((option) => (
                        <label key={option}>
                          <input
                            type={q.kind === "single" ? "radio" : "checkbox"}
                            name={poll.id + i}
                            checked={
                              Array.isArray(current) && current.includes(option)
                            }
                            onChange={(e) =>
                              update(
                                q.kind === "single"
                                  ? [option]
                                  : e.target.checked
                                    ? [
                                        ...(Array.isArray(current)
                                          ? current
                                          : []),
                                        option,
                                      ]
                                    : (Array.isArray(current)
                                        ? current
                                        : []
                                      ).filter((o) => o !== option),
                              )
                            }
                          />
                          {option}
                        </label>
                      ))
                    )}
                  </fieldset>
                );
              })}
              <button
                type="submit"
                disabled={busy || !!answerConflict || poll.deadline <= Date.now()}
              >
                回答を保存
              </button>
            </form>
          )}
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
