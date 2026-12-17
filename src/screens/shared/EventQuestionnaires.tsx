import { registrationNumber } from "../organization/organizationDashboardLogic";
import { useEffect, useState } from "react";
import { applicationStatusLabel } from "./applicationStatus";
import type { EventApplication } from "../../types/domain";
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
type Recruitment = {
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
  pending?: boolean;
  reminderAt?: number | null;
  reminderSentAt?: number | null;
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

export function QuestionnaireNotification({eventId,selectedId,close}:{
  eventId:string;selectedId?:string;close:()=>void
}){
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
        <EventQuestionnaires eventId={eventId} selectedId={selectedId}/>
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
        主催者から個別の募集案内を受け取る
      </label>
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
}: {
  eventId: string;
  owner?: boolean;
  previous?: { id: string; title: string }[];
  selectedId?: string;
}) {
  const [settings, setSettings] = useState<Recruitment>();
  const [access, setAccess] = useState<Access>();
  const [targets, setTargets] = useState("");
  const [previousId, setPreviousId] = useState("");
  const [polls, setPolls] = useState<Poll[]>([]);
  const [nextPollPage, setNextPollPage] = useState<string | null>(null);
  const [selectedPoll, setSelectedPoll] = useState<Poll>();
  const [loadingPolls, setLoadingPolls] = useState(false);
  const [selected, setSelected] = useState(selectedId ?? "");
  const [reminderInput, setReminderInput] = useState("");
  const [summary, setSummary] = useState<Responses>();
  const [answers, setAnswers] = useState<Value[]>([]);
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
  const [requestId, newRequestId] = useState(() => crypto.randomUUID());
  const [preview, setPreview] = useState<AudiencePreview>();
  const [confirmation, setConfirmation] = useState("");
  const recipientCount = preview?.[audience].count;
  const draft = JSON.stringify([title, deadline, audience, questions, requestId, preview?.[audience].revision]);
  const confirmed = confirmation === draft;
  const [rosterVersion, reloadRoster] = useState(0);
  const [publishedConflict, setPublishedConflict] = useState(false);
  const poll = selectedPoll?.id === selected ? selectedPoll : undefined;

  useEffect(() => {
    if (selectedId) setSelected(selectedId);
  }, [selectedId]);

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
      .catch((e) => {
        if (active) setError(getFirebaseErrorMessage(e));
      });
    if (owner) void request<AudiencePreview>("pollPreview", options)
      .then(r => {if (active) setPreview(r);})
      .catch(e => {if (active) setError(getFirebaseErrorMessage(e));});
    return () => { active = false; };
  }, [eventId, owner]);

  useEffect(() => {
    let active = true;
    const options = {eventId};
    if (owner) {
      void request<Recruitment>("recruitmentList", options)
        .then((r) => {
          if (active) {
            setSettings(r);
            setTargets(r.targets.join("\n"));
          }
        })
        .catch((e) => {
          if (active) setError(getFirebaseErrorMessage(e));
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
    setReminderInput("");
    setAnswers([]);
    setReady(false);
    if (!selected) return;
    const input = { eventId, pollId: selected };
    setSelectedPoll(undefined);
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
      void request<{ answers: Value[] | null }>("pollAnswer", input)
        .then((r) => {
          if (active) {
            setAnswers(r.answers ?? []);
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
      setError((e as {code?:string}).code === "functions/resource-exhausted"
        ? "配信人数が上限を超えました。対象を5,000人以内にしてください。"
        : getFirebaseErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const scoped = <T,>(action: string, input: Input = {}) =>
    request<T>(action, { eventId, ...input });
  if (!owner && !access && !polls.length && !selected && !nextPollPage && !error) return null;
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
      ["受付番号", "参加者", ...current.questions.map((q) => q.label)],
      ...summary.responses.map((answer) => [
        registrationNumber(eventId, answer.studentId), answer.name,
        ...answer.answers.map((v) => (Array.isArray(v) ? v.join("・") : v)),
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
          }, false)}>{access.following ? "次回案内の希望を解除" : "次回案内を希望"}</button>
        </details>
      )}
      {owner && (
        <details>
          <summary>募集対象と未回答者への案内</summary>
          <button type="button" disabled={busy || !settings?.open} onClick={() => void run(async () => {
            const result = await scoped<{targets: string[]; hasMore: boolean}>("recruitmentFollowers");
            const ids = [...new Set([...targets.split(/\s+/).filter(Boolean), ...result.targets])];
            if (ids.length > 100 || result.hasMore) {
              throw new Error("案内の希望者を含めると100人を超えます。対象を分けてください。");
            }
            setTargets(ids.join("\n"));
            return `希望者のIDを取り込みました。対象${ids.length}人を確認して保存してください。`;
          }, false)}>次回案内を希望した人を取り込む</button>
          <label>
            募集案内用ID（1行に1人、100人まで）
            <textarea
              value={targets}
              onChange={(e) => setTargets(e.target.value)}
            />
          </label>
          <div className="event-tool-row">
            <label>
              参照する前回のイベント
              <select
                value={previousId}
                onChange={(e) => setPreviousId(e.target.value)}
              >
                <option value="">選択してください</option>
                {previous
                  .filter((e) => e.id !== eventId)
                  .map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.title}
                    </option>
                  ))}
              </select>
            </label>
            <button
              type="button"
              disabled={busy || !previousId || !settings?.open}
              onClick={() =>
                void run(async () => {
                  const r = await scoped<{ targets: string[] }>(
                    "recruitmentSave",
                    { previousEventId: previousId },
                  );
                  setTargets(r.targets.join("\n"));
                  return "前回の対象を読み込みました。範囲を確認して保存してください。";
                }, false)
              }
            >
              前回の対象を読み込む
            </button>
          </div>
          <button
            type="button"
            disabled={busy || !settings?.open}
            onClick={() =>
              void run(async () => {
                await scoped("recruitmentSave", {
                  targets: targets.trim().split(/\s+/).filter(Boolean),
                });
                return "募集対象を保存しました。";
              })
            }
          >
            募集対象を保存
          </button>
          {settings && (
            <p>
              申込済み {settings.applied}人・不参加 {settings.notComing}
              人・未回答 {settings.missing}人
            </p>
          )}
          <button
            type="button"
            disabled={busy || !settings?.open || !settings.missing ||
                targets !== settings.targets.join("\n")}
            onClick={() =>
              void run(async () => {
                const r = await scoped<{ sent: number }>("recruitmentRemind", {preview: settings?.preview});
                return r.sent + "人に案内しました。";
              })
            }
          >
            未回答 {settings?.missing ?? 0} 人に再案内
          </button>
          {settings && targets !== settings.targets.join("\n") &&
            <p>再案内の前に変更を保存するか、対象を再取得してください。</p>}
          <button type="button" disabled={busy} onClick={() => void run(async () => {
            const updated = await scoped<Recruitment>("recruitmentList");
            setSettings(updated);
            setTargets(updated.targets.join("\n"));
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
              if (!confirmed || busy || publishedConflict) return;
              void run(async () => {
                try {
                  await scoped("pollCreate", {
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
                } catch (error) {
                  if ((error as {code?: string}).code === "functions/already-exists") {
                    setSelected(requestId);
                    setConfirmation("");
                    setPublishedConflict(true);
                    setError("前回の内容は配信済みです。表示されたアンケートを確認してください。");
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
                setSelected(requestId);
                setPublishedConflict(false);
                newRequestId(crypto.randomUUID());
                setConfirmation("");
                setTitle("");
                refresh((n) => n + 1);
                return "アンケートを配信しました。";
              }, false);
            }}
          >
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
                    選択肢（1行に1件）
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
            <p>配信対象 {recipientCount ?? "確認中"} 人（上限5,000人・送信時に再確認）</p>
            <button type="button" disabled={busy} onClick={() => void run(async () => {
              setConfirmation("");
              setPreview(await scoped<AudiencePreview>("pollPreview"));
              return "最新の配信対象を取得しました。";
            }, false)}>配信対象を更新</button>
            {recipientCount === 0 && <p>配信対象がいません。対象を変更するか、参加状況を確認してください。</p>}
            <details>
              <summary>配信内容をプレビュー</summary>
              <h3>{title || "タイトル未入力"}</h3>
              <p>{audience === "confirmed" ? "参加確定・出席済み" : "有効な申込者全員"} · {recipientCount ?? "確認中"}人</p>
              <p>回答期限 {deadline ? format.format(tokyoTime(deadline)) : "未入力"}（日本時間）</p>
              <p>回答者の氏名と回答は主催者が確認できます。</p>
              <ol>
                {questions.map((question, index) => (
                  <li key={index}>
                    <strong>{question.label || "設問未入力"}</strong>
                    {question.kind === "text" ? <p>自由記述</p> : (
                      <ul>{question.options.split("\n").filter(line => line.trim()).map((line, n) => <li key={n}>{line.trim()}</li>)}</ul>
                    )}
                  </li>
                ))}
              </ol>
              <label>
                <input type="checkbox" required checked={confirmed}
                  onChange={e => { e.stopPropagation(); setConfirmation(e.target.checked ? draft : ""); }} />
                宛先・設問・締切を確認しました
              </label>
            </details>
            <div className="poll-submit-actions">
              <button type="submit" className="primary-action"
                disabled={busy || publishedConflict || !confirmed || !recipientCount || recipientCount > 5000}>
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
          </form>
        </details>
      )}
      {selected && <button type="button" disabled={busy}
        onClick={() => {setError(""); refresh(n => n+1);}}>選択中のアンケートを再取得</button>}
      {(polls.length > 0 || poll) && (
        <label>
          追加アンケート
          <select
            aria-label="追加アンケート"
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
          >
            <option value="">選択してください</option>
            {poll && !polls.some((item) => item.id === poll.id) && (
              <option value={poll.id}>{poll.title}</option>
            )}
            {polls.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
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
          <strong>{owner && (poll.pending ? "配信処理中　" : "配信済み　")}{poll.title}</strong>
          {owner && poll.pending && poll.deadline > Date.now() &&
            <button type="button" disabled={busy} onClick={() => void run(async () => {
              await scoped("pollResume",{pollId:poll.id});
              refresh(n => n + 1);
              return "初回通知の配信を確認しました。";
            }, false)}>未送信の通知を再開</button>}
          <p>配信対象　{poll.audience === "confirmed" ? "参加確定・出席済み" : "有効な申込者全員"}</p>
          {poll.deadline <= Date.now() && <p>回答受付は終了しました。</p>}
          <p>回答期限 {format.format(poll.deadline)}（日本時間）</p>
          {owner && poll.deadline > Date.now() && (
            <details>
              <summary>締切前の自動リマインド</summary>
              {poll.reminderAt && <p>予約中 {format.format(poll.reminderAt)}（日本時間）</p>}
              {poll.reminderSentAt && <p>前回処理 {format.format(poll.reminderSentAt)}（日本時間）</p>}
              <p>予約時刻以降に、まだ回答していない対象者へ通知します。</p>
              <label>通知予定（日本時間）
                <input type="datetime-local" value={reminderInput}
                  onChange={(e) => setReminderInput(e.target.value)} />
              </label>
              <div className="event-tool-row">
                <button type="button" disabled={busy || !reminderInput} onClick={() => void run(async () => {
                  await scoped("pollSetReminder", {pollId: poll.id, at: tokyoTime(reminderInput).getTime()});
                  refresh((n) => n + 1);
                  return "自動リマインドを予約しました。";
                }, false)}>予約を保存</button>
                {poll.reminderAt && <button type="button" disabled={busy} onClick={() => void run(async () => {
                  await scoped("pollSetReminder", {pollId: poll.id, at: null});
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
                    <h3>{q.label}</h3>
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
                    return r.sent + "人に再通知しました。";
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
                void run(async () => {
                  await scoped("pollRespond", {
                    pollId: poll.id,
                    answers: poll.questions.map((_, i) => answers[i] ?? ""),
                  });
                  refresh(n => n + 1);
                  return "回答を保存しました。";
                }, false);
              }}
            >
              <p>回答は主催者に届きます。締切前は修正できます。</p>
              {poll.questions.map((q, i) => {
                const update = (value: Value) =>
                  setAnswers((old) => Object.assign([...old], { [i]: value }));
                const current = answers[i];
                return (
                  <fieldset
                    key={i}
                    disabled={poll.deadline <= Date.now() || busy}
                  >
                    <legend>{q.label}</legend>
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
                disabled={busy || poll.deadline <= Date.now()}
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
