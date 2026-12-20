import { useQuestionnaireOperation } from "../../hooks/useQuestionnaireOperation";
import { useEffect, useRef, useState } from "react";
import { OrganizerQuestionTemplates } from "./OrganizerQuestionTemplates";
import { getFirebaseErrorMessage } from "../../lib/appLogic";
import { tokyoTime } from "../../lib/applicationForms";
import {
  requestQuestionnaire,
  type QuestionnaireInput,
  type QuestionnairePoll as Poll,
} from "../../repositories/questionnaireRepository";

type Audience = "confirmed" | "applicants";
type AudiencePreview = Record<Audience, { count: number; revision: string }>;

const pollTemplates = [
  {
    name: "日程調整",
    label: "参加できる日時を選んでください",
    kind: "dates",
    options: "",
  },
  {
    name: "送迎",
    label: "送迎を希望しますか？",
    kind: "single",
    options: "希望する\n希望しない",
  },
  {
    name: "弁当",
    label: "弁当を希望しますか？",
    kind: "single",
    options: "希望する\n希望しない",
  },
];

const format = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  dateStyle: "medium",
  timeStyle: "short",
});

export function QuestionnaireCreate({
  eventId,
  onSelect,
}: {
  eventId: string;
  onSelect: (id: string) => void;
}) {
  const { busy, error, notice, setError, run } = useQuestionnaireOperation();
  const [title, setTitle] = useState("");
  const [deadline, setDeadline] = useState("");
  const [audience, setAudience] = useState<Audience>("confirmed");
  const [questions, setQuestions] = useState([
    { label: "", kind: "dates", options: "" },
  ]);
  const [requestId, newRequestId] = useState(() => crypto.randomUUID());
  const [preview, setPreview] = useState<AudiencePreview>();
  const [previewRetry, retryPreview] = useState(0);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const recipientCount = preview?.[audience].count;
  const draft = JSON.stringify([
    title,
    deadline,
    audience,
    questions,
    requestId,
    preview?.[audience].revision,
  ]);
  const confirmed = confirmation === draft;
  const [previewOpen, setPreviewOpen] = useState(false);
  const previewDetails = useRef<HTMLDetailsElement>(null);
  const questionErrors = questions.map((question) => {
    if (!question.label.trim()) return "設問を入力してください。";
    if (question.kind === "text") return "";
    const options = question.options
      .split("\n")
      .map((value) => value.trim())
      .filter(Boolean);
    if (options.length < 2 || options.length > 16)
      return "選択肢を2〜16件入力してください。";
    if (options.some((value) => value.length > 80))
      return "選択肢は1件80文字以内にしてください。";
    if (new Set(options).size !== options.length)
      return "重複する選択肢があります。";
    return "";
  });
  const templateRows = questions.filter(question => question.label.trim() || question.options.trim());
  const incomplete = questions.findIndex((question, i) =>
    (question.label.trim() || question.options.trim()) && questionErrors[i]);
  const deadlineMillis = deadline ? tokyoTime(deadline).getTime() : NaN;
  const deadlineInvalid =
    !Number.isFinite(deadlineMillis) ||
    deadlineMillis <= Date.now() ||
    deadlineMillis > Date.now() + 365 * 86400_000;
  const invalidDraft =
    !title.trim() || deadlineInvalid || questionErrors.some(Boolean);
  const [publishedConflict, setPublishedConflict] = useState(false);

  useEffect(() => {
    let active = true;
    void requestQuestionnaire<AudiencePreview>("pollPreview", { eventId })
      .then((preview) => {
        if (active) { setPreview(preview); setPreviewFailed(false); }
      })
      .catch((error) => {
        if (active) { setPreviewFailed(true); setError(getFirebaseErrorMessage(error)); }
      });
    return () => {
      active = false;
    };
  }, [eventId, previewRetry, setError]);

  const scoped = <T,>(action: string, data: QuestionnaireInput = {}) =>
    requestQuestionnaire<T>(action, { eventId, ...data });

  return (
    <details>
      <summary>追加アンケートを作成</summary>
      {previewFailed && <p role="alert">
        送信対象の人数を取得できませんでした。{" "}
        <button type="button" disabled={busy} onClick={() => retryPreview(n => n + 1)}>対象人数を再取得</button>
      </p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <form
        onChange={() => setConfirmation("")}
        onSubmit={(e) => {
          e.preventDefault();
          if (!confirmed || busy || publishedConflict || invalidDraft) return;
          void run(async () => {
            try {
              const result = await scoped<{ sent?: number }>("pollCreate", {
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
              onSelect(requestId);
              setPublishedConflict(false);
              newRequestId(crypto.randomUUID());
              setConfirmation("");
              setTitle("");
              return result.sent
                ? `「${title.trim()}」の初回通知を${result.sent}人に送りました。`
                : `「${title.trim()}」の初回通知が新たに届いた参加者はいません。配信状況をご確認ください。`;
            } catch (error) {
              const saved = await scoped<Poll>("pollGet", {
                pollId: requestId,
              }).catch(() => undefined);
              if (
                saved ||
                (error as { code?: string }).code === "functions/already-exists"
              ) {
                onSelect(requestId);
                setConfirmation("");
                setPublishedConflict(true);
                setError(
                  saved?.pending
                    ? `「${saved.title}」を保存しました。未送信の通知から配信を再開してください。`
                    : `「${saved?.title ?? title.trim()}」の配信状況を確認してください。`,
                );
                return "";
              }
              const code = (error as { code?: string }).code;
              if (
                code === "functions/aborted" ||
                code === "functions/failed-precondition"
              ) {
                setConfirmation("");
                setPreview(undefined);
                setPreview(await scoped<AudiencePreview>("pollPreview"));
              }
              throw error;
            }
          });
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
              {pollTemplates.map(({ name, ...question }) => (
                <button
                  key={name}
                  type="button"
                  disabled={questions.length >= 8}
                  onClick={() =>
                    setQuestions((current) =>
                      current.length === 1 &&
                      !current[0]?.label &&
                      !current[0]?.options
                        ? [question]
                        : [...current, question],
                    )
                  }
                >
                  {name}
                </button>
              ))}
            </div>
          </fieldset>
          <OrganizerQuestionTemplates
            kind="poll"
            validation={incomplete < 0 ? undefined : `設問${incomplete + 1}：${questionErrors[incomplete]}`}
            questions={templateRows.map((question) => ({
              ...question,
              options: question.options
                .split("\n")
                .map((option) => option.trim())
                .filter(Boolean),
            }))}
            apply={(saved, mode) => {
              const copies = saved.map((question) => ({
                ...question,
                options: question.options.join("\n"),
              }));
              setConfirmation("");
              setQuestions((current) =>
                mode === "replace"
                  ? copies
                  : [
                      ...current.filter(
                        (question) =>
                          question.label.trim() || question.options.trim(),
                      ),
                      ...copies,
                    ],
              );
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
                    setQuestions((list) => list.filter((_, n) => n !== i));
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
          {deadline && deadlineInvalid && (
            <p>回答期限を現在より後、365日以内にしてください。</p>
          )}
          <p>
            配信対象 {recipientCount ?? "確認中"}{" "}
            人（上限5,000人・送信時に再確認）
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                setConfirmation("");
                setPreview(await scoped<AudiencePreview>("pollPreview"));
                return "最新の配信対象を取得しました。";
              })
            }
          >
            配信対象を更新
          </button>
          {recipientCount === 0 && (
            <p>
              配信対象がいません。対象を変更するか、参加状況を確認してください。
            </p>
          )}
          <details
            ref={previewDetails}
            open={previewOpen}
            onToggle={(e) => setPreviewOpen(e.currentTarget.open)}
          >
            <summary>配信内容をプレビュー</summary>
            <h3>{title || "タイトル未入力"}</h3>
            <p>すべての設問に回答が必要です。</p>
            <p>
              {audience === "confirmed"
                ? "参加確定・出席済み"
                : "有効な申込者全員"}{" "}
              · {recipientCount ?? "確認中"}人
            </p>
            <p>
              回答期限{" "}
              {deadline
                ? Number.isFinite(deadlineMillis)
                  ? format.format(deadlineMillis)
                  : "日時を確認してください"
                : "未入力"}
              （日本時間）
            </p>
            <p>回答者の氏名と回答は主催者が確認できます。</p>
            <ol>
              {questions.map((question, index) => (
                <li key={index}>
                  <strong>{question.label || "設問未入力"}</strong>
                  {question.kind === "text" ? (
                    <p>自由記述</p>
                  ) : (
                    <>
                      <p>
                        {question.kind === "single"
                          ? "単一選択"
                          : question.kind === "dates"
                            ? "参加可能な候補日（複数選択）"
                            : "複数選択"}
                      </p>
                      <ul>
                        {question.options
                          .split("\n")
                          .filter((line) => line.trim())
                          .map((line, n) => (
                            <li key={n}>{line.trim()}</li>
                          ))}
                      </ul>
                    </>
                  )}
                </li>
              ))}
            </ol>
          </details>
          {busy ? (
            <p>処理の完了をお待ちください。</p>
          ) : invalidDraft ? (
            <p>タイトル・期限・設問を入力すると内容を確認できます。</p>
          ) : !previewOpen ? (
            <button
              type="button"
              onClick={() => {
                setPreviewOpen(true);
                previewDetails.current?.querySelector("summary")?.focus();
              }}
            >
              内容を確認
            </button>
          ) : !confirmed ? (
            <p>
              プレビューで内容を確認し、下の欄にチェックしてください。編集後は再確認が必要です。
            </p>
          ) : (
            <p>配信内容を確認済みです。</p>
          )}
          <label>
            <input
              type="checkbox"
              required
              checked={confirmed}
              disabled={invalidDraft || busy || !previewOpen}
              onChange={(e) => {
                e.stopPropagation();
                setConfirmation(e.target.checked ? draft : "");
              }}
            />
            宛先・設問・締切を確認しました
          </label>
          <div className="poll-submit-actions">
            <button
              type="submit"
              className="primary-action"
              disabled={
                busy ||
                publishedConflict ||
                invalidDraft ||
                !confirmed ||
                !recipientCount ||
                recipientCount > 5000
              }
            >
              配信
            </button>
          </div>
          {publishedConflict && (
            <button
              type="button"
              onClick={() => {
                newRequestId(crypto.randomUUID());
                setPublishedConflict(false);
                setError("");
              }}
            >
              入力内容を別のアンケートとして使う
            </button>
          )}
        </fieldset>
      </form>
    </details>
  );
}
