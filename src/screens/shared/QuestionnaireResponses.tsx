import { ReadFeedback } from "../../components/ui/ReadFeedback";
import { useRetainedRead } from "../../hooks/useRetainedRead";
import { PollSaved } from "./PollSaved";
import {
  useCallback,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useEffect,
  useId,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useQuestionnaireOperation } from "../../hooks/useQuestionnaireOperation";
import { tokyoTime } from "../../lib/applicationForms";
import { csvEscape } from "../../lib/eventUtils";
import {
  requestQuestionnaire,
  type QuestionnaireInput,
  type QuestionnairePoll as Poll,
} from "../../repositories/questionnaireRepository";
import { registrationNumber } from "../organization/organizationDashboardLogic";

type Draft<T> = { value: T; revision: string | null };
type Value = string | string[];
type Responses = {
  count: number;
  responses: { studentId: string; name: string; answers: Value[] }[];
};
const format = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  dateStyle: "medium",
  timeStyle: "short",
});

type PollSection = {
  eventId: string;
  poll?: Poll;
  version: number;
  onRefresh: () => void;
  guard?: { current: { busy: boolean; dirty: boolean } };
  selectedId?: string;
  onOpened?: () => void;
};

export function QuestionnaireDelivery({
  eventId,
  poll,
  version,
  onRefresh,
  setSelectedPoll,
}: PollSection & {
  setSelectedPoll: Dispatch<SetStateAction<Poll | undefined>>;
}) {
  const pollId = poll?.id ?? "";
  const { busy, error, notice, run } = useQuestionnaireOperation(
    pollId,
    onRefresh,
  );
  const [reminderDrafts, setReminderDrafts] = useState<
    Record<string, Draft<string>>
  >({});
  const formatReminderInput = (millis?: number | null) =>
    millis ? new Date(millis + 9 * 3600_000).toISOString().slice(0, 16) : "";
  const reminderInput =
    reminderDrafts[pollId]?.value ?? formatReminderInput(poll?.reminderAt);
  const setReminderInput = (value: string) =>
    setReminderDrafts((drafts) => ({
      ...drafts,
      [pollId]: {
        value,
        revision: drafts[pollId]
          ? drafts[pollId].revision
          : (poll?.reminderRevision ?? null),
      },
    }));
  const reminderConflict =
    reminderDrafts[pollId] &&
    reminderDrafts[pollId].revision !== (poll?.reminderRevision ?? null);
  const earliest = formatReminderInput(Date.now() + 60_000);
  const latest = formatReminderInput(
    poll ? poll.deadline - 15 * 60_000 - 1 : null,
  );
  const canSchedule = earliest <= latest;
  const validReminder =
    !!reminderInput && reminderInput >= earliest && reminderInput <= latest;
  const [, updateClock] = useState(0);
  const loadSummary = useCallback(() =>
    requestQuestionnaire<Responses>("pollSummary", { eventId, pollId }), [eventId, pollId]);
  const summaryRead = useRetainedRead(pollId || null, loadSummary, version);
  const summary = summaryRead.value;

  const scoped = <T,>(action: string, input: QuestionnaireInput) =>
    requestQuestionnaire<T>(action, { eventId, ...input });
  function download(current: Poll, summary: Responses) {
    const rows = [
      [
        "受付番号",
        "参加者",
        ...current.questions.map((q, index) => `${index + 1}. ${q.label}`),
      ],
      ...summary.responses.map((answer) => [
        registrationNumber(eventId, answer.studentId),
        answer.name,
        ...answer.answers.map((v) =>
          Array.isArray(v) ? JSON.stringify(v) : v,
        ),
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
    const date = current.startAt
      ? new Date(current.startAt + 9 * 3600000).toISOString().slice(0, 10)
      : "日付未定";
    const safeTitle = Array.from(current.title.normalize("NFKC")
      .replace(/[\\/:*?"<>|]|\p{C}/gu, "_").trim()).slice(0, 32).join("");
    link.download = [date, safeTitle || "追加アンケート",
      current.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 8)].join("_") + ".csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  if (!poll) return null;
  return (
    <div
      className="event-tool-stack"
      role="region"
      aria-label="アンケートの集計とリマインド"
    >
      {poll.initialCount != null && (
        <p>
          初回通知 {poll.initialSent ?? 0}人 / 配信開始時の対象{" "}
          {poll.initialCount}人
          {poll.initialExpired
            ? "（締切到達）"
            : poll.pending
              ? "（配信が途中です）"
              : "（辞退・回答済みなどは送信対象外）"}
        </p>
      )}
      {poll.pending && poll.deadline > Date.now() && (
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const result = await scoped<{ sent?: number }>("pollResume", {
                pollId: poll.id,
              });
              onRefresh();
              return result.sent
                ? `「${poll.title}」の初回通知を${result.sent}人に送りました。`
                : `「${poll.title}」の初回通知が新たに届いた参加者はいません。`;
            })
          }
        >
          未送信の通知を再開
        </button>
      )}
      {poll.reminderResult === "expired" && (
        <p role="status">
          締切までに自動リマインドを完了できませんでした。通知{" "}
          {poll.reminderCount ?? 0}人。
        </p>
      )}
      {poll.deadline > Date.now() && poll.reminderResult === "retrying" && (
        <p role="status">自動リマインドを再試行します。</p>
      )}
      {poll.reminderSentAt && (
        <p>
          前回処理 {format.format(poll.reminderSentAt)}（日本時間） · 通知{" "}
          {poll.reminderCount ?? "不明"}人
        </p>
      )}
      {poll.deadline > Date.now() && (
        <details>
          <summary>締切前の自動リマインド</summary>
          {poll.reminderAt && (
            <p>予約中 {format.format(poll.reminderAt)}（日本時間）</p>
          )}
          <p>
            締切の15分より前に予約してください。予約時刻以降に、未回答の対象者へ通知します。
          </p>
          <label>
            通知予定（日本時間）
            <input
              type="datetime-local"
              value={reminderInput}
              disabled={busy || !canSchedule}
              min={earliest}
              max={latest}
              onChange={(e) => setReminderInput(e.target.value)}
            />
          </label>
          {!canSchedule ? (
            <p>締切が近いため新しい予約はできません。</p>
          ) : (
            reminderInput &&
            !validReminder && (
              <p>現在より後で締切の15分より前の時刻を選んでください。</p>
            )
          )}
          {reminderConflict && (
            <p role="alert">
              予約が変更されました。{!poll.reminderAt && "現在は予約なしです。"}
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  setReminderDrafts((drafts) => ({
                    ...drafts,
                    [pollId]: {
                      value: reminderInput,
                      revision: poll.reminderRevision ?? null,
                    },
                  }))
                }
              >
                最新の予約を確認して編集を続ける
              </button>
            </p>
          )}
          {reminderDrafts[poll.id] !== undefined && (
            <p>通知予定の変更は未保存です。</p>
          )}
          <div className="event-tool-row">
            <button
              type="button"
              disabled={busy || !!reminderConflict || !validReminder}
              onClick={() =>
                void run(async () => {
                  const at = tokyoTime(reminderInput).getTime();
                  if (at <= Date.now() || at + 15 * 60_000 >= poll.deadline) {
                    updateClock((n) => n + 1);
                    return "予約可能な時間を確認してください。";
                  }
                  const saved = await scoped<{ revision: string }>(
                    "pollSetReminder",
                    {
                      pollId: poll.id,
                      at,
                      revision: poll.reminderRevision ?? null,
                    },
                  );
                  setSelectedPoll((current) =>
                    current?.id === poll.id
                      ? {
                          ...current,
                          reminderRevision: saved.revision,
                          reminderAt: at,
                          reminderResult: undefined,
                          reminderCount: undefined,
                          reminderSentAt: undefined,
                        }
                      : current,
                  );
                  setReminderDrafts((drafts) => {
                    const next = { ...drafts };
                    delete next[poll.id];
                    return next;
                  });
                  onRefresh();
                  return "自動リマインドを予約しました。";
                })
              }
            >
              予約を保存
            </button>
            {poll.reminderAt && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const saved = await scoped<{ revision: string }>(
                      "pollSetReminder",
                      {
                        pollId: poll.id,
                        at: null,
                        revision: poll.reminderRevision ?? null,
                      },
                    );
                    setSelectedPoll((current) =>
                      current?.id === poll.id
                        ? {
                            ...current,
                            reminderRevision: saved.revision,
                            reminderAt: null,
                            reminderResult: undefined,
                          }
                        : current,
                    );
                    setReminderDrafts((drafts) => {
                      const next = { ...drafts };
                      delete next[poll.id];
                      return next;
                    });
                    onRefresh();
                    return "自動リマインドを解除しました。";
                  })
                }
              >
                予約を解除
              </button>
            )}
          </div>
        </details>
      )}
      <ReadFeedback phase={summaryRead.phase}
        loading="回答状況を読み込み中です。"
        error="回答状況を取得できませんでした。"
        empty={summary && !summary.responses.length ? "まだ回答はありません。" : undefined}
        onRetry={summaryRead.retry} />
      {summary && (
        <>
          <p>
            回答済み {summary.responses.length} / {summary.count}人・未回答{" "}
            {summary.count - summary.responses.length}人
          </p>
          {summary.count > 0 && (
            <label className="poll-response-rate">
              回答率{" "}
              {Math.round((summary.responses.length / summary.count) * 100)}%
              <progress value={summary.responses.length} max={summary.count} />
            </label>
          )}
          {poll.questions.map((q, i) => (
            <section key={i}>
              <h3>
                {i + 1}. {q.label}
              </h3>
              {q.kind === "text" && (
                <p>自由記述の内容は参加者別の回答CSVで確認できます。</p>
              )}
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
          ))}
          <button type="button" onClick={() => download(poll, summary)}>
            参加者別の回答をCSV出力
          </button>
          <button
            type="button"
            disabled={
              busy ||
              poll.deadline <= Date.now() ||
              poll.pending ||
              summary.count === summary.responses.length
            }
            onClick={() =>
              void run(async () => {
                const r = await scoped<{ sent: number }>("pollRemind", {
                  pollId: poll.id,
                });
                onRefresh();
                return r.sent
                  ? r.sent + "人に再通知しました。"
                  : "今回、新たに通知した参加者はいません。";
              })
            }
          >
            未回答者に再通知
          </button>
        </>
      )}

      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function QuestionnaireAnswer({
  guard,
  selectedId,
  onOpened,
  eventId,
  poll,
  version,
  onRefresh,
}: PollSection) {
  const pollId = poll?.id ?? "";
  const { busy, error, notice, setError, run } = useQuestionnaireOperation(
    pollId,
    onRefresh,
  );
  const [answerDrafts, setAnswerDrafts] = useState<
    Record<string, Draft<Value[]>>
  >({});
  const errorId = useId();
  const [invalidQuestion, setInvalidQuestion] = useState<{
    pollId: string;
    index: number;
  }>();
  const invalidIndex =
    invalidQuestion?.pollId === pollId ? invalidQuestion.index : -1;
  const loadAnswer = useCallback(() =>
    requestQuestionnaire<{ answers: Value[] | null; revision: string | null; syncing?: boolean }>(
      "pollAnswer", { eventId, pollId },
    ), [eventId, pollId]);
  const answerRead = useRetainedRead(pollId || null, loadAnswer, version);
  const syncing = !!answerRead.value?.syncing;
  const answersReady = answerRead.value !== undefined;
  const storedAnswers = answerRead.value?.answers ?? [];
  const answerRevision = answerRead.value?.revision ?? null;
  const answers = answerDrafts[pollId]?.value ?? storedAnswers;
  const answerConflict =
    answerDrafts[pollId] && answerDrafts[pollId].revision !== answerRevision;
  const onSaved = useContext(PollSaved);
  const opened = useEffectEvent(() => onOpened?.());
  useEffect(() => {
    if (answersReady && selectedId === pollId && poll?.eventTitle) opened();
  }, [answersReady, pollId, selectedId, poll?.eventTitle]);
  useLayoutEffect(() => {
    if (guard)
      guard.current = { busy, dirty: Object.keys(answerDrafts).length > 0 };
  }, [guard, busy, answerDrafts]);

  const scoped = <T,>(action: string, input: QuestionnaireInput) =>
    requestQuestionnaire<T>(action, { eventId, ...input });
  if (!poll) return null;
  return (
    <div className="event-tool-stack">
      <ReadFeedback phase={answerRead.phase}
        loading="保存済みの回答を読み込み中です。"
        error="保存済みの回答を取得できませんでした。"
        onRetry={answerRead.retry} />
      {syncing && <p role="status">保存済みです。最新の回答を取得すると再編集できます。</p>}
      {answerRead.value && poll.eventTitle && (
        <form
          className="questionnaire-answer-form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (busy || syncing || answerConflict || poll.deadline <= Date.now()) return;
            const firstUnanswered = poll.questions.findIndex((q, i) => {
              const answer = answers[i];
              return q.kind === "text"
                ? !String(answer ?? "").trim()
                : !Array.isArray(answer) || answer.length === 0;
            });
            if (firstUnanswered >= 0) {
              setInvalidQuestion({ pollId, index: firstUnanswered });
              setError(
                `設問${firstUnanswered + 1}「${poll.questions[firstUnanswered]?.label}」に回答してください。`,
              );
              const field = e.currentTarget
                .querySelectorAll("fieldset")
                [firstUnanswered]?.querySelector<HTMLElement>(
                  "input, textarea",
                );
              field?.focus({ preventScroll: true });
              field?.scrollIntoView({ block: "center" });
              return;
            }
            setInvalidQuestion(undefined);
            void run(async () => {
              await scoped("pollRespond", {
                revision: answerRevision,
                pollId: poll.id,
                answers: poll.questions.map((_, i) => answers[i] ?? ""),
              });
              answerRead.committed({ answers, revision: null, syncing: true });
              onSaved?.(eventId, poll.id);
              setAnswerDrafts((drafts) => {
                const next = { ...drafts };
                delete next[poll.id];
                return next;
              });
              onRefresh();
              return "回答を保存しました。";
            });
          }}
        >
          <p>回答は主催者に届きます。締切前は修正できます。</p>
          {answerConflict && (
            <div role="alert">
              <p>別の画面で保存された回答</p>
              <ol>
                {storedAnswers.map((value, index) => (
                  <li key={index}>
                    {poll.questions[index]?.label}　
                    {Array.isArray(value) ? value.join("、") : value}
                  </li>
                ))}
              </ol>
              <button
                type="button"
                onClick={() =>
                  setAnswerDrafts((drafts) => ({
                    ...drafts,
                    [pollId]: { value: answers, revision: answerRevision },
                  }))
                }
              >
                最新の回答を確認して編集を続ける
              </button>
              <button
                type="button"
                onClick={() =>
                  setAnswerDrafts((drafts) => {
                    const next = { ...drafts };
                    delete next[pollId];
                    return next;
                  })
                }
              >
                入力を破棄して最新の回答を使用
              </button>
            </div>
          )}
          {poll.questions.map((q, i) => {
            const update = (value: Value) => {
              if (invalidIndex === i) {
                setInvalidQuestion(undefined);
                setError("");
              }
              setAnswerDrafts((drafts) => ({
                ...drafts,
                [poll.id]: {
                  revision: drafts[pollId]
                    ? drafts[pollId].revision
                    : answerRevision,
                  value: Object.assign(
                    [...(drafts[poll.id]?.value ?? answers)],
                    { [i]: value },
                  ),
                },
              }));
            };
            const current = answers[i];
            return (
              <fieldset key={i} disabled={poll.deadline <= Date.now() || busy || syncing}>
                <legend>
                  {i + 1}. {q.label}（必須）
                </legend>
                {q.kind === "text" ? (
                  <textarea
                    aria-label={q.label}
                    aria-invalid={i === invalidIndex}
                    aria-describedby={i === invalidIndex ? errorId : undefined}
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
                        aria-invalid={i === invalidIndex}
                        aria-describedby={
                          i === invalidIndex ? errorId : undefined
                        }
                        checked={
                          Array.isArray(current) && current.includes(option)
                        }
                        onChange={(e) =>
                          update(
                            q.kind === "single"
                              ? [option]
                              : e.target.checked
                                ? [
                                    ...(Array.isArray(current) ? current : []),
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
          <div className="questionnaire-answer-actions">
            {notice && <p role="status">{notice}</p>}
            {error && (
              <p id={errorId} role="alert">
                {error}
              </p>
            )}
            <button
              className="primary-action"
              type="submit"
              disabled={busy || syncing || !!answerConflict || poll.deadline <= Date.now()}
            >
              回答を保存
            </button>
          </div>
        </form>
      )}

    </div>
  );
}
