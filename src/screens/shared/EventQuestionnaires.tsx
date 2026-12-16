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
  open: boolean;
};
type Access = {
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
  id: string;
  title: string;
  deadline: number;
  audience: string;
  questions: Query[];
};
type Value = string | string[];
type Responses = {
  count: number;
  responses: { name: string; answers: Value[] }[];
};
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
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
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
  const [summary, setSummary] = useState<Responses>();
  const [answers, setAnswers] = useState<Value[]>([]);
  const [ready, setReady] = useState(false);
  const [title, setTitle] = useState("");
  const [deadline, setDeadline] = useState("");
  const [audience, setAudience] = useState("confirmed");
  const [questions, setQuestions] = useState([
    { label: "", kind: "dates", options: "" },
  ]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [version, refresh] = useState(0);
  const [requestId, newRequestId] = useState(() => crypto.randomUUID());
  const [publishedConflict, setPublishedConflict] = useState(false);
  const poll = selectedPoll?.id === selected ? selectedPoll : undefined;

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
  }, [eventId, owner, version]);

  useEffect(() => {
    let active = true;
    setSummary(undefined);
    setAnswers([]);
    setReady(false);
    if (!selected) return;
    const input = { eventId, pollId: selected };
    setSelectedPoll(undefined);
    void request<Poll>("pollGet", input)
      .then((value) => { if (active) setSelectedPoll(value); })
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
      if (reload) refresh((n) => n + 1);
    } catch (e) {
      setError(getFirebaseErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const scoped = <T,>(action: string, input: Input = {}) =>
    request<T>(action, { eventId, ...input });
  if (!owner && !access?.eligible && !polls.length && !selected && !nextPollPage && !error) return null;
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
      ["参加者", ...current.questions.map((q) => q.label)],
      ...summary.responses.map((answer) => [
        answer.name,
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
      {owner && (
        <details>
          <summary>募集対象と未回答者への案内</summary>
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
            disabled={busy || !settings?.open || !settings.missing}
            onClick={() =>
              void run(async () => {
                const r = await scoped<{ sent: number }>("recruitmentRemind");
                return r.sent + "人に案内しました。";
              })
            }
          >
            未回答 {settings?.missing ?? 0} 人に再案内
          </button>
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
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                try {
                  await scoped("pollCreate", {
                    pollId: requestId,
                    title,
                    deadline: tokyoTime(deadline).getTime(),
                    audience,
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
                    setPublishedConflict(true);
                    setError("前回の内容は配信済みです。表示されたアンケートを確認してください。");
                    return "";
                  }
                  throw error;
                }
                setSelected(requestId);
                setPublishedConflict(false);
                newRequestId(crypto.randomUUID());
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
                onChange={(e) => setAudience(e.target.value)}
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
                    onClick={() =>
                      setQuestions((list) => list.filter((_, n) => n !== i))
                    }
                  >
                    この設問を削除
                  </button>
                )}
              </fieldset>
            ))}
            <button
              type="button"
              disabled={questions.length >= 8}
              onClick={() =>
                setQuestions((list) => [
                  ...list,
                  { label: "", kind: "single", options: "" },
                ])
              }
            >
              設問を追加
            </button>
            <p>回答者の氏名と回答は主催者が確認できます。</p>
            <label>
              <input type="checkbox" required />
              宛先・設問・締切を確認しました
            </label>
            <button type="submit" disabled={busy || publishedConflict}>
              配信
            </button>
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
      {(polls.length > 0 || poll) && (
        <label>
          追加アンケート
          <select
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
          <strong>{poll.title}</strong>
          {poll.deadline <= Date.now() && <p>回答受付は終了しました。</p>}
          <p>回答期限 {format.format(poll.deadline)}（日本時間）</p>
          {owner && summary && (
            <>
              <p>
                回答済み {summary.responses.length} / {summary.count}人・未回答{" "}
                {summary.count - summary.responses.length}人
              </p>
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
                  summary.count === summary.responses.length
                }
                onClick={() =>
                  void run(async () => {
                    const r = await scoped<{ sent: number }>("pollRemind", {
                      pollId: poll.id,
                    });
                    return r.sent + "人に再通知しました。";
                  })
                }
              >
                未回答者に再通知
              </button>
            </>
          )}
          {!owner && ready && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  await scoped("pollRespond", {
                    pollId: poll.id,
                    answers: poll.questions.map((_, i) => answers[i] ?? ""),
                  });
                  return "回答を保存しました。";
                });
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
